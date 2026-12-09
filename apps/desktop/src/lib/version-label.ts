/**
 * The one short form every surface names a version by: `<release>+<distance>`
 * (`0.21.5+1913`). A commit suffix is build metadata the expanded version
 * details show in full, so it is normally dropped — except at distance 0,
 * where it is the ONLY thing distinguishing one commit from the next
 * (`1.0.0+0.gabc1234` -> `1.0.0+abc1234`) and dropping it would freeze the
 * label for every update. Callers own the `v` prefix.
 */
export function shortVersion(version: string): string {
  const trimmed = version.replace(/^v/, '')

  // Distance 0: keep the commit as the identity, and say so compactly (+0.g<sha> -> +<sha>).
  if (/\+0\.g[0-9a-f]+(?:\.dirty)?$/i.test(trimmed)) {
    return trimmed.replace(/\+0\.g([0-9a-f]+)/i, '+$1')
  }

  return trimmed.replace(/(\+\d+)\.g[0-9a-f]+(?:\.dirty)?$/i, '$1')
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
