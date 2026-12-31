/**
 * Connecting an assistant without a form: pick where it runs, and 3DHeat finds
 * the address and the model itself. A service needs its key and nothing else;
 * a model server of the user's own needs nothing. Nothing is set before the
 * place has answered, so a wrong key never replaces a connection that works.
 */

import { appLine } from './appLine';
import { AiError, ANTHROPIC_MODELS, listModels, PRESETS, type AiConfig } from './provider';
import { keepKey, lookHere, useAi } from './settings';

/** The ready choices; everything else is under "Advanced". */
export const PLACES = ['own', 'anthropic', 'openai'] as const;
export type Place = (typeof PLACES)[number];

/** Model servers that people run on their own computer, at their usual address. */
const LOCAL = PRESETS.filter((p) => /^http:\/\/localhost\b/.test(p.baseUrl));
const PROBE_MS = 4000;

const presetOf = (place: Place) => PRESETS.find((p) => p.id === place)!;

/** A model that answers questions, of all a place lists: not one for sound, pictures or search. */
export function pickModel(place: Place, models: string[]): string {
  if (place === 'anthropic') return ANTHROPIC_MODELS.find((m) => models.includes(m)) ?? models[0] ?? ANTHROPIC_MODELS[0];
  const talks = models.filter((m) => !/embed|audio|realtime|image|vision-only|tts|whisper|transcribe|search|moderation|rerank|instruct|codex/i.test(m));
  if (place === 'own') return talks[0] ?? '';
  const version = (m: string) => Number(/^gpt-(\d+(?:\.\d+)?)/.exec(m)?.[1] ?? 0);
  // The newest, and of it the plain name: the shortest, without a size or a date.
  return [...talks].sort((a, b) => version(b) - version(a) || a.length - b.length)[0] ?? '';
}

/** Whether the app keeps a key for this service already. */
export async function keyKept(place: Place): Promise<boolean> {
  return place !== 'own' && !!(await appLine()?.here(presetOf(place).baseUrl))?.kept;
}

interface Found {
  preset: string;
  cfg: AiConfig;
  models: string[];
}

async function probe(signal: AbortSignal): Promise<Found | null> {
  const all = await Promise.all(
    LOCAL.map(async (p): Promise<Found | null> => {
      try {
        const cfg = { kind: p.kind, baseUrl: p.baseUrl, model: '', key: '' };
        const models = await listModels(cfg, AbortSignal.any([signal, AbortSignal.timeout(PROBE_MS)]));
        return { preset: p.id, cfg, models };
      } catch {
        return null;
      }
    }),
  );
  signal.throwIfAborted();
  return all.find((f) => f && pickModel('own', f.models)) ?? null;
}

/** Asks the place for its models - with a service, the key's test - and only then sets it. Throws an `AiError`. */
export async function connect(place: Place, key: string, remember: boolean, signal: AbortSignal): Promise<void> {
  const { local } = useAi.getState();
  let found: Found | null;
  if (place !== 'own') {
    const p = presetOf(place);
    const cfg = { kind: p.kind, baseUrl: p.baseUrl, model: p.model, key: key.trim() };
    found = { preset: p.id, cfg, models: await listModels(cfg, signal) };
  } else if (local) {
    const cfg: AiConfig = { kind: 'openai', baseUrl: local[0], model: local[1], key: '' };
    found = { preset: 'computer', cfg, models: await listModels(cfg, signal) };
  } else found = await probe(signal);
  if (!found) throw new AiError('noneHere', { origin: appLine() || typeof location === 'undefined' ? '' : location.origin });
  const model = (place === 'own' && found.cfg.model) || pickModel(place, found.models);
  if (!model) throw new AiError('noModel');
  const { kind, baseUrl } = found.cfg;
  useAi.getState().set({ preset: found.preset, kind, baseUrl, model, models: found.models });
  if (key.trim() && place !== 'own') {
    useAi.getState().set({ key: key.trim(), remember });
    await keepKey();
  }
  await lookHere();
  useAi.getState().set({ enabled: true });
}

/** Which of the ready choices the settings are, if one. */
export const placeOf = (preset: string): Place | null => (preset === 'computer' || LOCAL.some((p) => p.id === preset) ? 'own' : preset === 'anthropic' || preset === 'openai' ? preset : null);
