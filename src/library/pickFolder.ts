interface Tauri {
  invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown>;
}
const tauri = () => (globalThis as unknown as { __TAURI_INTERNALS__?: Tauri }).__TAURI_INTERNALS__ ?? null;

/** The app has a folder picker; in a browser the path is typed. */
export const canPickFolder = (): boolean => tauri() !== null;

/** The folder picker of the app (a path), or none in a browser. */
export async function pickFolder(title?: string): Promise<string | null> {
  const p = (await tauri()?.invoke('pick_folder', { title }).catch(() => null)) as string | null | undefined;
  return p || null;
}
