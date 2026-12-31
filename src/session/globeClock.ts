/**
 * The server's clock, for what others do on the World map (`globeLive.ts`). A file of its own, importing nothing: the
 * session's client sets it while the files load, and those that load each other in a circle may not be through yet.
 */
export const globeClock = { now: (): number => Date.now() };
