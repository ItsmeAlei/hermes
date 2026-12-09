# Claude setup notes

Quick start for working on `apps/desktop` on a fresh machine. The project rules live in
`AGENTS.md` (repository root) and `apps/desktop/AGENTS.md`. Read those before editing.

## Toolchain

The repo needs Node `>=26` and pnpm `^12`. Fresh machines usually have older versions, so
install both in a scratch dir and put them first on PATH:

```sh
mkdir -p /tmp/tc && cd /tmp/tc && npm init -y >/dev/null
npm install node@26 pnpm@12 --no-save
export PATH=/tmp/tc/node_modules/node/bin:/tmp/tc/node_modules/.bin:$PATH
node -v && pnpm -v   # expect v26.x and 12.x
```

Then, from the repository root:

```sh
pnpm install --frozen-lockfile --ignore-scripts
```

`--ignore-scripts` skips the `preinstall` pin check, which expects the exact pnpm version
in `pm/lock.json`.

## Verify a change (run in `apps/desktop`)

```sh
pnpm exec vitest run src/lib/version-label.test.ts src/lib/version-status.test.ts
pnpm exec vitest run <test files next to your change>
pnpm exec oxlint <changed files>
pnpm run typecheck   # desktop only, about 5s
```

- For small UI tweaks, run only the tests next to the change. Don't run the full
  `ui`/`ui-node` suite (thousands of tests, about 7 minutes) unless the change is broad
  or someone asks for it.
- Don't use `vitest related` for this: one shared file can pull in more than 300 test
  files.
- The formatter is oxfmt, not prettier. It reflows untouched lines, so format only your
  own hunks.

## Known failures (not yours)

- `src/app/shell/hooks/use-statusbar-items.test.tsx`: "falls back to
  desktopVersion.backendVersion" expects `vgit.<sha>` and gets `v+0`.
- Repo-wide typecheck has failed on a missing `zod` in `tests-js` and `tests/install`
  after a partial install. With the full install above, `pnpm -r run typecheck` passes.
  If you see that error, don't chase it.

## Branch rules for this fork

Work on the branch named in the task, never `main`. Use conventional-commit messages
(`feat(desktop):`, `fix(desktop):`, `docs:`), one concern per commit. Never force-push.
Don't touch `package.json` versions, `.env` or `config.yaml`. Other sessions push to the
same branch, so `git pull --rebase` right before you push.
