/**
 * The one short form every surface names a version by: `<release>+<number>`.
 *
 * `1.0.1+3` is the third commit since release 1.0.1. The commit sha is build
 * metadata the expanded version details show in full, so a label never repeats
 * it — a reader wants to know WHICH release, not which 40 hex characters, and
 * the `+<number>` already moves on every build. This replaced a scheme that
 * kept the sha at distance 0, which made every label read `v1.0.0+386e9b8`.
 * Callers own the `v` prefix.
 */
export function shortVersion(version: string): string {
  return (
    version
      .replace(/^v/, '')
      // `<release>+<n>.g<sha>` -> `<release>+<n>`: the distance is the identity, the sha is noise.
      .replace(/(\+\d+)\.g[0-9a-f]+(?:\.dirty)?$/i, '$1')
      // `<release>+0.g<sha>` sat exactly on the release; `+0` still says how far past tag HEAD is.
      .replace(/\+0\.g[0-9a-f]+(?:\.dirty)?$/i, '+0')
      // A tagless checkout (`git.<sha>`) has no release to be three commits past.
      .replace(/^git\.[0-9a-f]+(?:\.dirty)?$/i, '+0')
  )
}

/** The release alone: `1.0.1+3.g8421f` -> `1.0.1`.
 *
 * A badge names the release it is; the distance is detail. The tooltip and the
 * expanded version details keep `+<n>` — only the label sheds it, so `+0` on a
 * build sitting on its own tag never reads as a second version. */
// Badge label only.
export function releaseOnly(version: string): string {
  const short = shortVersion(version)
  // `+0` with no release in front of it is the whole label ("v+0"); keep it.
  return short.replace(/\+.*$/, '') || short
}

/** Two names for the same release (`0.22.0`, `0.22.0+19.gabc`, `0.22.0 (stable #4, abc)`)
 *  describe one build; a caller naming participants uses this to avoid repeating it. */
export function sameVersionLine(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) {
    return false
  }

  const core = /\d+\.\d+\.\d+/
  return (a.match(core)?.[0] ?? shortVersion(a)) === (b.match(core)?.[0] ?? shortVersion(b))
}
