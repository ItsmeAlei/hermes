/**
 * Write the desktop artifact stamp for source, bundled and Light builds.
 * bundle-electron-main.mjs bakes it into the running code. The packaged
 * sidecar exists only to detect replacement of that artifact by an update.
 * PM's bundle builder supplies relative launch paths for bundled artifacts.
 * Provenance comes from CI, local git, or an explicit unknown-source stamp.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "fs"
import { resolve, join, relative, posix } from "path"
import productIdentity from "../product-identity.cjs"
import { COMMIT_TAG_RE, STABLE_TAG_RE, channelBuildRequest, releaseVersion } from "../../../scripts/msix-shared.mjs"
import { validateBundleEnvironment } from "./bundle-env.mjs"
import { execFileSync } from "child_process"

import { isMain } from "./utils.mjs"

const STAMP_SCHEMA_VERSION = 1

/** All-zero placeholder used when no real commit can be resolved. */
export const FALLBACK_COMMIT = "0000000000000000000000000000000000000000"
export const FALLBACK_BRANCH = "main"

const DESKTOP_ROOT = resolve(import.meta.dirname, "..")
const REPO_ROOT = resolve(DESKTOP_ROOT, "..", "..")
const OUT_DIR = join(DESKTOP_ROOT, "build")
const OUT_FILE = join(OUT_DIR, "install-stamp.json")
/** Patch counter: the build's own release, independent of git tags.
 *  `{ base, seq }` — seq resets to 0 when the tag under HEAD changes, so a
 *  tagged release reads exactly as tagged (`1.0.1`) and every rebuild of it
 *  moves one patch on (`1.0.2`, `1.0.3`). */
const SEQ_FILE = join(OUT_DIR, "version-seq.json")

function tryExec(argv, opts) {
  try {
    return execFileSync(argv[0], argv.slice(1), { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000, ...opts }).trim()
  } catch {
    return null
  }
}

export function fromCI(env = process.env) {
  const sha = env.GITHUB_SHA
  if (!sha) return null
  const branch = env.GITHUB_REF_NAME || env.GITHUB_HEAD_REF || null
  return {
    commit: sha,
    branch: branch,
    dirty: false, // CI builds from a checkout-of-ref by definition
    source: "ci"
  }
}

export function fromLocalGit(repoRoot = REPO_ROOT, execFn = tryExec) {
  const sha = execFn(["git", "rev-parse", "HEAD"], { cwd: repoRoot })
  if (!sha) return null
  const branch = execFn(["git", "rev-parse", "--abbrev-ref", "HEAD"], { cwd: repoRoot })
  // `git status --porcelain -uno` is empty iff tracked files match HEAD.
  // We exclude untracked files (-uno) intentionally: a developer who's
  // checked out an installer scratch dir alongside the repo shouldn't
  // poison every local build with a [DIRTY] stamp.  We DO care about
  // tracked-but-modified files because those mean the .exe content
  // differs from the commit being pinned.
  const status = execFn(["git", "status", "--porcelain", "-uno"], { cwd: repoRoot })
  const dirty = status !== null && status.length > 0
  return {
    commit: sha,
    branch: branch === "HEAD" ? null : branch, // detached HEAD -> null
    dirty: dirty,
    source: "local"
  }
}

/**
 * The release the checkout sits on, and how many commits past it HEAD is.
 *
 * A plain local pack sets no HERMES_PAYLOAD_VERSION/TAG, so without this the
 * stamp ships `baseVersion`/`displayVersion`/`distance` all null and the badge
 * can only report whatever the running backend happens to say — a frozen
 * process version that never moves with the tree. Mirrors `_git_version_info`
 * in hermes_cli/version_info.py, and labels in the `shortVersion` form
 * (`<release>+<n>`), so the stamp names its own release.
 */
export function fromGitVersion(repoRoot = REPO_ROOT, execFn = tryExec) {
  const listed = execFn(["git", "tag", "--merged", "HEAD", "--list", "v[0-9]*"], { cwd: repoRoot })
  const releases = (listed || "")
    .split("\n")
    .map(tag => tag.trim())
    .filter(tag => STABLE_TAG_RE.test(tag))
    .map(tag => tag.slice(1))
  if (releases.length === 0) return {}
  // Highest release wins: compare numerically, never lexically (0.9.0 < 0.10.0).
  const base = releases.reduce((best, tag) => {
    const a = tag.split(".").map(Number)
    const b = best.split(".").map(Number)
    for (let i = 0; i < 3; i += 1) {
      if (a[i] !== b[i]) return a[i] > b[i] ? tag : best
    }
    return best
  })
  const count = execFn(["git", "rev-list", "--count", `v${base}..HEAD`], { cwd: repoRoot })
  // The artifact's own release moves one patch per build; the tag under HEAD
  // only decides where the count starts.
  const version = nextPatchVersion(base)
  if (count === null || !/^\d+$/.test(count)) return { baseVersion: version }
  const distance = Number(count)
  // `+0` still says HEAD sits on this release; the distance is the identity.
  return { baseVersion: version, distance, displayVersion: `${version}+${distance}` }
}

/**
 * Bump the patch of `base` by one per build, so each change carries its own
 * version. The first build on a tag renders the tag itself.
 */
export function nextPatchVersion(base) {
  const parts = base.split(".").map(Number)
  if (parts.length !== 3 || parts.some(part => !Number.isInteger(part))) return base
  let seq = 0
  try {
    const previous = JSON.parse(readFileSync(SEQ_FILE, "utf8"))
    if (previous?.base === base && Number.isInteger(previous?.seq)) seq = previous.seq
  } catch {
    // No counter yet (or a corrupt one): this build is the tag's first.
  }
  const next = [`${parts[0]}.${parts[1]}.${parts[2] + seq}`]
  try {
    mkdirSync(OUT_DIR, { recursive: true })
    writeFileSync(SEQ_FILE, JSON.stringify({ base, seq: seq + 1 }, null, 2) + "\n")
  } catch {
    // An unwritable build dir still packages; the version just stops moving.
  }
  return next[0]
}

export function fromFallback(branch = FALLBACK_BRANCH) {
  // Non-git builds (ZIP download, bootstrap installer without a resolvable
  // HEAD) cannot determine a real commit.  Use a placeholder so local /
  // personal builds can still complete.  The desktop bootstrap treats the
  // all-zero commit as "unknown" and falls back to an unpinned branch
  // bootstrap instead of trying to fetch a non-existent GitHub commit.
  return {
    commit: FALLBACK_COMMIT,
    branch: branch || FALLBACK_BRANCH,
    dirty: false,
    source: "fallback"
  }
}

/**
 * Resolve the install stamp without writing it.  Pure enough for unit tests:
 * inject env / execFn / repoRoot to simulate CI, local git, or no-git trees.
 */
export function resolveStamp({
  env = process.env,
  repoRoot = REPO_ROOT,
  execFn = tryExec,
  fallbackBranch = FALLBACK_BRANCH
} = {}) {
  const channelBuild = channelBuildRequest(env)
  if (channelBuild) {
    const local = fromLocalGit(repoRoot, execFn)
    if (!local || local.commit !== channelBuild.commit || local.dirty) throw new Error('Channel build identity does not match clean checkout HEAD')
    return { ...local, branch: null, source: 'channel-build', baseVersion: channelBuild.sourceVersion, channelBuild }
  }
  if (env.HERMES_BUILD_COMMIT) {
    // A commit build carries no release tag, or only its own claim tag (commit.<stamp>-vX.Y.Z).
    if (!/^[a-f0-9]{40}$/.test(env.HERMES_BUILD_COMMIT)
        || (env.HERMES_PAYLOAD_TAG && !COMMIT_TAG_RE.test(env.HERMES_PAYLOAD_TAG))) {
      throw new Error('Commit builds require an exact full SHA and no release tag but their own claim')
    }
    const local = fromLocalGit(repoRoot, execFn)
    if (!local || local.commit !== env.HERMES_BUILD_COMMIT) {
      throw new Error('Commit build identity does not match the checkout HEAD')
    }
    return { ...local, branch: null, source: 'commit-build' }
  }
  const local = fromCI(env) || fromLocalGit(repoRoot, execFn) || fromFallback(fallbackBranch)
  // A plain local pack names no version in the environment, so take the release
  // from git: otherwise the stamp ships null version fields and the badge falls
  // through to a backend process version that never moves with the tree.
  if (local.source === "local" && !env.HERMES_PAYLOAD_VERSION && !env.HERMES_PAYLOAD_TAG) {
    Object.assign(local, fromGitVersion(repoRoot, execFn))
  }
  return local
}

export function isFallbackCommit(commit) {
  return typeof commit === "string" && /^0{7,40}$/.test(commit)
}

/** Qualify desktop CLI files before the immutable runtime paths are baked.
 * Canonical command keys remain stable for backend consumers; public aliases
 * come from the declared filenames, never those internal keys. The canonical
 * files stay beside them: the agent's own terminal puts <payload>/bin first on
 * PATH (pm.environments.activate_dependencies) and runs bare `hermes`, while
 * only the qualified names are published (MSIX aliases, ~/.local/bin links).
 */
export function stageDesktopLaunchers(root, identity = productIdentity) {
  const file = join(root, 'manifest.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  const windows = manifest.target.startsWith('win32')
  const commands = {}
  const launchers = []
  for (const [name, source] of Object.entries(manifest.runtime.commands)) {
    const alias = name.replace(/^hermes(?=-|$)/, identity.cliName)
    const destination = posix.join(posix.dirname(source), `${alias}${windows ? '.exe' : ''}`)
    if (source !== destination && existsSync(join(root, source))) {
      copyFileSync(join(root, source), join(root, destination))
    }
    if (!existsSync(join(root, destination))) throw new Error(`Missing desktop launcher: ${destination}`)
    commands[name] = destination
    launchers.push(alias)
  }
  manifest.runtime.commands = commands
  manifest.launchers = launchers
  writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n')
  return manifest
}

/** Electron and the embedded CLI must see the same immutable provenance. */
export function writeDesktopStamp(outDir, built) {
  const json = JSON.stringify(built, null, 2) + "\n"
  mkdirSync(outDir, { recursive: true })
  if (built.payload === 'bundled') {
    writeFileSync(join(outDir, 'agent-payload', built.runtime.repoDir, 'install-stamp.json'), json, 'utf8')
  }
  writeFileSync(join(outDir, 'install-stamp.json'), json, 'utf8')
}

function main() {
  const stamp = resolveStamp()
  if (!stamp || !stamp.commit) {
    // Should not happen — fromFallback() always provides a commit.
    console.error(
      "[write-build-stamp] ERROR: could not determine git commit.\n" +
        "  - $GITHUB_SHA not set\n" +
        "  - `git rev-parse HEAD` failed at " +
        REPO_ROOT +
        "\n" +
        "Packaged builds require a git ref to pin first-launch install.ps1\n" +
        "against. Run from a git checkout or set $GITHUB_SHA explicitly."
    )
    process.exit(1)
  }

  if (isFallbackCommit(stamp.commit)) {
    console.warn(
      "[write-build-stamp] WARNING: no git commit found (non-git checkout?).\n" +
        "  Using placeholder commit — the packaged app will fall back to the\n" +
        "  default branch for first-launch bootstrap.  For production builds,\n" +
        "  run from a git checkout or set $GITHUB_SHA."
    )
  }

  if (stamp.dirty) {
    console.warn(
      "[write-build-stamp] WARNING: working tree is dirty.\n" +
        "  Pinning to " +
        stamp.commit.slice(0, 12) +
        " but the packaged code may differ from that commit.\n" +
        "  Commit your changes before publishing this build."
    )
  }

  const bundled = ['bundled', 'store'].includes(process.env.HERMES_DESKTOP_VARIANT)
  const payload = bundled
    ? stageDesktopLaunchers(join(OUT_DIR, 'agent-payload'))
    : null
  const built = buildStampPayload(stamp, process.env, process.platform, payload)
  writeDesktopStamp(OUT_DIR, built)
  console.log(
    "[write-build-stamp] wrote " +
      relative(REPO_ROOT, OUT_FILE) +
      " -> " +
      stamp.commit.slice(0, 12) +
      (stamp.branch ? " (" + stamp.branch + ")" : "") +
      (stamp.dirty ? " [DIRTY]" : "") +
      (stamp.source === "fallback" ? " [FALLBACK]" : "")
  )
}

/** One artifact schema for source, bundled and Light builds.
 * The PM bundle builder supplies launch paths only for bundled artifacts.
 */
export function buildStampPayload(stamp, env = process.env, platform = process.platform, payload = null) {
  const variant = (env.HERMES_DESKTOP_VARIANT || "").trim()
  const channelBuild = channelBuildRequest(env)
  if (channelBuild && (stamp.commit !== channelBuild.commit || stamp.dirty)) throw new Error('Channel build identity does not match stamp')
  const commitBuild = env.HERMES_BUILD_COMMIT || null
  if (commitBuild && (!/^[a-f0-9]{40}$/.test(commitBuild) || commitBuild !== stamp.commit)) {
    throw new Error('Commit build identity does not match the stamp commit')
  }
  if (commitBuild && env.HERMES_PAYLOAD_TAG && !COMMIT_TAG_RE.test(env.HERMES_PAYLOAD_TAG)) {
    throw new Error('Commit builds cannot also set a release tag')
  }
  if (!commitBuild && COMMIT_TAG_RE.test(env.HERMES_PAYLOAD_TAG || '')) {
    throw new Error('A commit build tag requires HERMES_BUILD_COMMIT (the commit identity)')
  }
  const version = env.HERMES_PAYLOAD_VERSION || releaseVersion(env.HERMES_PAYLOAD_TAG) || null
  // The bundle's baked runtime defaults/clears, recorded as data so the smoke
  // driver can predict the app's resolved Hermes home without reimplementing
  // the banner. Only commit bundles carry one, but the field is harmless when
  // absent elsewhere.
  const bundleEnv = env.HERMES_BUNDLE_ENV_JSON ? validateBundleEnvironment(JSON.parse(env.HERMES_BUNDLE_ENV_JSON)) : undefined
  const base = {
    schemaVersion: STAMP_SCHEMA_VERSION,
    commit: stamp.commit,
    branch: commitBuild || channelBuild ? null : stamp.branch,
    builtAt: new Date().toISOString(),
    dirty: stamp.dirty,
    source: channelBuild ? 'channel-build' : commitBuild ? 'commit-build' : stamp.source,
    commitDate: stamp.commitDate ?? null,
    baseVersion: channelBuild?.sourceVersion ?? stamp.baseVersion ?? version?.split('-')[0] ?? null,
    displayVersion: channelBuild
      ? `${channelBuild.sourceVersion} (${channelBuild.channel} #${channelBuild.sequence}, ${channelBuild.commit.slice(0, 7)})`
      : stamp.displayVersion ?? version,
    distance: stamp.distance ?? null
  }

  if (channelBuild) base.channelBuild = channelBuild
  // Rehearsal receivers use the real stable update path, never preview resolution.
  if (channelBuild?.receiverCandidate) {
    delete base.channelBuild
    base.source = 'build'
    base.displayVersion = channelBuild.version
  }
  if (variant === 'bundled') base.receiverProtocol = 1
  if (variant === 'bundled' && platform === 'darwin') base.signedDmg = true

  const updateMechanism = {
    '': 'self',
    bootstrap: 'self',
    store: 'microsoft-store',
    // Linux bundles ship only an AppImage; the app falls back to external when it runs as anything else.
    bundled: { win32: 'app-installer', darwin: 'electron-updater', linux: 'electron-updater' }[platform] || 'external',
    light: platform === 'darwin' ? 'electron-updater' : 'external'
  }[variant]
  if (!updateMechanism) throw new Error(`Unknown desktop variant: ${variant}`)
  if (channelBuild && (updateMechanism === 'external' || platform === 'linux')) throw new Error('Channel builds require a supported native update owner')
  const bundled = variant === 'bundled' || variant === 'store'
  if (bundled && !payload?.runtime?.commands?.hermes) {
    throw new Error('PM payload has no completed launch contract; stage the bundle before packaging')
  }
  return {
    ...base,
    payload: variant === "store" ? "bundled" : variant || "bootstrap",
    distribution: "desktop-app",

    updateMechanism: commitBuild ? 'external' : updateMechanism,
    tag: channelBuild?.receiverCandidate ? channelBuild.releaseTag : env.HERMES_PAYLOAD_TAG || null,
    ...(bundleEnv ? { bundleEnv } : {}),
    ...(bundled ? { runtime: payload.runtime } : {})
  }
}

if (isMain(import.meta.url)) {
  main()
}

