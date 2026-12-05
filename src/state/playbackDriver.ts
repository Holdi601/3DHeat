/**
 * Who drives the playhead while it plays. A session's shared clock (`session/viewSlices.ts`, the play slice)
 * sets `session` while its line drives this viewer's playback: then the stores' own reactions leave the
 * playhead alone (the line says where it is), instead of putting it back to a start for a frame.
 */
export const playbackDriver = { session: false };
