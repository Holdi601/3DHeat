/**
 * Who drives the playhead while it plays. A session's shared clock (`session/viewSlices.ts`, the play slice)
 * sets `session` while its line drives this viewer's playback: then the stores' own reactions leave the
 * playhead alone (the line says where it is), instead of putting it back to a start for a frame.
 *
 * `retime` moves the line this viewer set on by `dt` seconds, eased, and says the new line to everyone at once
 * (`ViewSync.retime`): the host keeping the live edge (`live/live.ts`) does it so, since a playhead that plays
 * from a line takes no catching up of its own. False (or null) when this viewer plays from no line of its own.
 *
 * `lead` makes this viewer's play the session's line when it may own it (a session's host, in sync, its load
 * settled; `ViewSync.lead`): true when the line is its own.
 */
export const playbackDriver: { session: boolean; retime: ((dt: number) => boolean) | null; lead: (() => boolean) | null } = { session: false, retime: null, lead: null };
