/** This page load's own name: the app starts a viewport for it, and lets go what the load before it held in the core. */
export const PAGE_LOAD = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
