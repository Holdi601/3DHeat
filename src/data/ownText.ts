/**
 * A text of its own: a piece cut from a longer one keeps that whole text alive as long as it lives (V8 makes it a
 * view of it from 13 characters on), so a name kept from a file read in pieces of megabytes would keep its piece.
 * No imports: Node runs it as it is (tools/acmi-to-parquet.mjs).
 */
export function ownText(s: string): string {
  return s.length < 13 ? s : (' ' + s).slice(1);
}
