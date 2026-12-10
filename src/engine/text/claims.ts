/**
 * Stretches of source a transform has already rewritten, so that no two of its rewrites overlap:
 * edits that overlap cannot both be applied.
 */
export class Claims {
  readonly #claimed: { start: number; end: number }[] = [];

  /**
   * Whether nothing claimed overlaps the stretch. An empty stretch is a point, which overlaps a
   * claim it falls strictly inside.
   */
  free(start: number, end = start): boolean {
    return this.#claimed.every((other) => !(start < other.end && other.start < end));
  }

  /** Claims the stretch if it is free, and says whether it was. */
  take(start: number, end = start): boolean {
    if (!this.free(start, end)) return false;
    this.#claimed.push({ start, end });
    return true;
  }
}
