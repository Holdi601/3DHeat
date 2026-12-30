/**
 * The parameters of a command, as the small part of JSON Schema both kinds of
 * model service take as a tool's input - and the check of what comes back.
 * Strict: unknown keys, wrong types, values out of range and texts too long
 * are refused, because the values may come from a model that read text out of
 * a file.
 */

import { CommandError, type Args, type Json } from './types';

export type Prop =
  | { type: 'number' | 'integer'; description?: string; minimum?: number; maximum?: number }
  | { type: 'string'; description?: string; enum?: readonly string[]; maxLength?: number }
  | { type: 'array'; description?: string; items: Prop; maxItems: number; minItems?: number }
  | { type: 'object'; description?: string; properties: Record<string, Prop>; required?: readonly string[] };

export interface Schema {
  type: 'object';
  properties: Record<string, Prop>;
  required?: readonly string[];
}

const TEXT_MOST = 200;

function bad(where: string, what: string): never {
  throw new CommandError('args', { where, what }, `${where}: ${what}`);
}

function check(p: Prop, v: unknown, where: string): Json {
  switch (p.type) {
    case 'number':
    case 'integer': {
      if (typeof v !== 'number' || !Number.isFinite(v)) bad(where, 'a number is needed');
      if (p.type === 'integer' && !Number.isInteger(v)) bad(where, 'a whole number is needed');
      if (p.minimum !== undefined && v < p.minimum) bad(where, `at least ${p.minimum}`);
      if (p.maximum !== undefined && v > p.maximum) bad(where, `at most ${p.maximum}`);
      return v;
    }
    case 'string': {
      if (typeof v !== 'string') bad(where, 'a text is needed');
      if (p.enum && !p.enum.includes(v)) bad(where, `one of ${p.enum.join(', ')}`);
      if (v.length > (p.maxLength ?? TEXT_MOST)) bad(where, `at most ${p.maxLength ?? TEXT_MOST} characters`);
      return v;
    }
    case 'array': {
      if (!Array.isArray(v)) bad(where, 'a list is needed');
      if (v.length > p.maxItems) bad(where, `at most ${p.maxItems}`);
      if (v.length < (p.minItems ?? 0)) bad(where, `at least ${p.minItems}`);
      return v.map((x, i) => check(p.items, x, `${where}[${i}]`));
    }
    case 'object':
      return checkObject(p, v, where);
  }
}

function checkObject(s: { properties: Record<string, Prop>; required?: readonly string[] }, v: unknown, where: string): Args {
  if (!v || typeof v !== 'object' || Array.isArray(v)) bad(where, 'an object is needed');
  const given = v as Record<string, unknown>;
  const out: Args = {};
  for (const k of Object.keys(given)) if (!Object.hasOwn(s.properties, k)) bad(where ? `${where}.${k}` : k, 'there is no such parameter');
  for (const [k, p] of Object.entries(s.properties)) {
    const x = Object.hasOwn(given, k) ? given[k] : undefined;
    // A model fills in null for "not given".
    if (x === undefined || x === null) {
      if (s.required?.includes(k)) bad(where ? `${where}.${k}` : k, 'is missing');
      continue;
    }
    out[k] = check(p, x, where ? `${where}.${k}` : k);
  }
  return out;
}

/** The arguments as the command may use them, or a `CommandError`. */
export function checkArgs(s: Schema, v: unknown): Args {
  return checkObject(s, v ?? {}, '');
}
