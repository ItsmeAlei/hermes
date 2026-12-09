/**
 * The one form every surface names a version by: the release with the commits
 * since it folded into the patch.
 *
 * `1.0.1+3.g8421f` -> `1.0.4`. Every change past a release tag adds one, so the
 * label moves on every update and reads the same on every machine; a build on
 * its own tag (`+0`) reads exactly as tagged. The status-bar badge, About, the
 * version details and the backend's own label (`_short_label` in
 * hermes_cli/version_info.py) all use this rule, so they agree. The commit sha
 * is build metadata the expanded version details show in full. Callers own the
 * `v` prefix.
 */
export function shortVersion(version: string): string {
  const bare = version.replace(/^v/, '')

  // A tagless checkout (`git.<sha>`) has no release to be past.
  if (/^git\.[0-9a-f]+(?:\.dirty)?$/i.test(bare)) {
    return '+0'
  }

  const parts = bare.match(/^(\d+)\.(\d+)\.(\d+)\+(\d+)(?:\.g[0-9a-f]+)?(?:\.dirty)?$/i)

  if (parts) {
    return `${parts[1]}.${parts[2]}.${Number(parts[3]) + Number(parts[4])}`
  }

  // Any other shape (a channel build's `(stable #4, abc)`) only sheds the sha.
  return bare.replace(/(\+\d+)\.g[0-9a-f]+(?:\.dirty)?$/i, '$1')
}

/** Two names for the same build (`0.22.19`, `0.22.0+19.gabc`; `0.22.0`, `0.22.0 (stable #4, abc)`)
 *  describe one version; a caller naming participants uses this to avoid repeating it. */
export function sameVersionLine(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) {
    return false
  }

  const core = /\d+\.\d+\.\d+/
  const name = (value: string): string => {
    const short = shortVersion(value)

    return short.match(core)?.[0] ?? short
  }

  return name(a) === name(b)
}
