/**
 * The external AI as the user set it up. Off until the user turns it on. The
 * provider, base URL and model are remembered in this browser. The key:
 * - in the app it goes into the system's key store as soon as it is typed
 *   (`keepKey`), one for each address, and the page forgets it;
 * - in a browser it is kept in memory, gone with the tab, unless the user asks
 *   for it to be remembered (`remember`).
 * Nothing here is part of a saved view or an export: the store is its own,
 * read by what talks to the model alone.
 */

import { create } from 'zustand';
import { appLine } from './appLine';
import { PRESETS, type AiConfig, type ProviderKind } from './provider';

const SETTINGS = 'heat3d.ai';
const KEY = 'heat3d.ai.key';

export interface AiSettings {
  enabled: boolean;
  preset: string;
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  key: string;
  /** Keep the key in this browser's storage. */
  remember: boolean;
  /** Send player names; off sends them as P1, P2... */
  names: boolean;
  /** The models the endpoint listed, for the picker. */
  models: string[];
  /** The app: the system's key store can be used, and holds a key for `baseUrl`. */
  vault: boolean;
  kept: boolean;
  /** The app: the model server set up for this computer, address and model. */
  local: [string, string] | null;
  set: (p: Partial<Omit<AiSettings, 'set'>>) => void;
}

function load(): Partial<AiSettings> {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS) ?? '{}') as Partial<AiSettings>;
    const key = localStorage.getItem(KEY);
    return { ...s, ...(key ? { key, remember: true } : {}) };
  } catch {
    return {};
  }
}

function save(s: AiSettings): void {
  try {
    const { enabled, preset, kind, baseUrl, model, names } = s;
    localStorage.setItem(SETTINGS, JSON.stringify({ enabled, preset, kind, baseUrl, model, names }));
    if (s.remember && s.key && !s.vault) localStorage.setItem(KEY, s.key);
    else localStorage.removeItem(KEY);
  } catch {
    /* storage off: the settings last as long as the tab */
  }
}

const first = PRESETS[0];

export const useAi = create<AiSettings>((set, get) => ({
  enabled: false,
  preset: first.id,
  kind: first.kind,
  baseUrl: first.baseUrl,
  model: first.model,
  key: '',
  remember: false,
  names: false,
  models: [],
  vault: false,
  kept: false,
  local: null,
  ...load(),
  set: (p) => {
    // A key belongs to the service it was typed for: another one never gets it.
    const moved = p.baseUrl !== undefined && host(p.baseUrl) !== host(get().baseUrl);
    set({ ...(moved ? { key: '', kept: false } : {}), ...p });
    save(get());
    if (moved) void lookHere();
  },
}));

function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/** The app: what the system's key store holds for the address set, and the computer's own model server. */
export async function lookHere(): Promise<void> {
  const line = appLine();
  if (!line) return;
  const { baseUrl } = useAi.getState();
  const h = await line.here(baseUrl);
  if (useAi.getState().baseUrl !== baseUrl) return;
  useAi.setState({ vault: h.store, kept: h.kept, local: h.local });
  // A key remembered by an earlier version in the page's own storage: into the key store, and out of there.
  if (h.store && useAi.getState().key) await keepKey();
}

/** The app: the typed key into the system's key store, and out of the page. False: it could not be kept, and stays typed. */
export async function keepKey(): Promise<boolean> {
  const line = appLine();
  const { key, baseUrl, vault } = useAi.getState();
  if (!line || !vault || !key.trim()) return false;
  try {
    await line.keep(baseUrl, key.trim());
  } catch {
    return false;
  }
  if (useAi.getState().key === key) useAi.getState().set({ key: '', kept: true });
  return true;
}

export async function forgetKey(): Promise<void> {
  useAi.getState().set({ key: '' });
  await appLine()?.forget(useAi.getState().baseUrl);
  await lookHere();
}

void lookHere();

/** An address, a model and, where the service wants one, a key: a question can go out. */
export const aiReady = (s: AiSettings): boolean => !!s.baseUrl.trim() && !!s.model.trim() && (!!s.key || s.kept || !PRESETS.find((p) => p.id === s.preset)?.key);

export function aiConfig(s: AiSettings = useAi.getState()): AiConfig {
  return { kind: s.kind, baseUrl: s.baseUrl, model: s.model, key: s.key };
}
