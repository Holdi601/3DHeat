/**
 * Whether the Games page or the first-start welcome is open, and the plugins
 * state they share, read from the manager while one of them is open.
 */

import { useEffect } from 'react';
import { create } from 'zustand';
import type { Route } from '../extractors/manager';
import { findPlugins, isPluginsState, pluginStatus, type PluginsState } from './plugins';
import { ask } from '../extractors/manager';

interface Games {
  page: boolean;
  welcome: boolean;
  /** The manager was asked once: `route` is null where there is none (a plain web build). */
  looked: boolean;
  route: Route | null;
  state: PluginsState | null;
  error: string | null;
  /** The games whose new maps wait for their turn (GameLines.tsx): one is read at a time. */
  queue: readonly string[];
  setPage: (v: boolean) => void;
  setWelcome: (v: boolean) => void;
  /** Asks the manager for the plugins again. */
  reload: () => Promise<PluginsState | null>;
  /** One request to the manager; the plugins read again after it. */
  act: (method: 'GET' | 'POST', path: string, json?: unknown) => Promise<unknown>;
}

export const useGames = create<Games>((set, get) => ({
  page: false,
  welcome: false,
  looked: false,
  route: null,
  state: null,
  error: null,
  queue: [],
  setPage: (page) => set({ page }),
  setWelcome: (welcome) => set({ welcome }),
  reload: async () => {
    const { route } = get();
    if (!route) {
      const found = await findPlugins();
      set({
        looked: true,
        route: found?.route ?? null,
        state: found?.state ?? null,
      });
      return found?.state ?? null;
    }
    try {
      const s = await ask(route, 'GET', '/plugins');
      if (isPluginsState(s)) set({ state: s, error: null });
      return isPluginsState(s) ? s : null;
    } catch (e) {
      set({ error: String((e as Error).message ?? e) });
      return null;
    }
  },
  act: async (method, path, json) => {
    const { route } = get();
    if (!route) throw new Error('no manager');
    try {
      const answer = await ask(route, method, path, json);
      set({ error: null });
      if (isPluginsState(answer)) set({ state: answer });
      else void get().reload();
      return answer;
    } catch (e) {
      const msg = String((e as Error).message ?? e);
      set({ error: msg });
      void get().reload();
      throw e;
    }
  },
}));

/** Opens the Games page. */
export const openGames = () => useGames.getState().setPage(true);

/** Reads the plugins while `on`: often while something is being installed or extracted, else now and then. */
export function usePluginsPoll(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      const s = await useGames.getState().reload();
      if (stop) return;
      const busy = s?.plugins.some((p) => ['busy', 'extracting'].includes(pluginStatus(p)));
      timer = setTimeout(() => void tick(), busy ? 1000 : 5000);
    };
    void tick();
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
  }, [on]);
}
