/** The `.ts` and `.tsx` files under `dir` (else `src`) with their text; `rel` from there, with forward slashes. */
export function sourceFiles(o?: { dir?: string; kept?: string; tests?: boolean }): { rel: string; text: string }[];
