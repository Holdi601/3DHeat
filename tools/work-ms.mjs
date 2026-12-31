/**
 * The milliseconds this thread itself has worked, for the tests that say how long something may take. The wall clock
 * also counts the time in which other programs had the core: on a busy PC such a test failed without anything being
 * slow. Windows counts in steps of 16 ms, so measure things that are allowed well over that, or many turns of them.
 */
export function workMs() {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}
