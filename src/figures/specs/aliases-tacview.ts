/**
 * Aircraft names as Tacview writes them for Falcon BMS and other sims that use the plain designation ("F-22A",
 * "T-38A", "MQ-9", "E-3C") where the catalogue's figure carries a longer or another name, and names the prefix
 * lookup would send to a wrong figure ("Su-15" is no SU-152, "Tu-16" no Tu-160). Lower case; "heli:" names apply
 * only to a thing typed as a helicopter (a "Puma" or "Tiger" typed as a vehicle stays the tank).
 */

import type { SpecSet } from './index';

const ALIASES: Record<string, string> = {
  'f-22a': 'f-22',
  't-38a': 't-38',
  't-38c': 't-38',
  'mq-9': 'mq-9-reaper',
  'mq-9a': 'mq-9-reaper',
  'e-3b': 'e-3a',
  'e-3c': 'e-3a',
  'e-3d': 'e-3a',
  'e-3f': 'e-3a',
  'sentry aew1': 'e-3a',
  'j-8ii': 'j-8b',
  'su-15': 'su-15tm',
  'ef-111a': 'f-111a',
  'ka-6d': 'a-6e',
  'mh-60s': 'mh-60r',
  // The reconnaissance Phantoms: the F-4E's airframe, nearest (no camera nose of their own).
  'rf-4c': 'f-4e',
  'rf-4e': 'f-4e',
  // The H-6 is the Tu-16 built in China.
  'tu-16': 'h-6',
  'tu-16k': 'h-6',
  'kiowa': 'oh-58a-kiowa',
  'kiowa warrior': 'oh-58d',
  'sea king': 'sh-3-sea-king',
  'gazelle': 'sa-342-gazelle',
  'heli:puma': 'sa-330-puma',
  'heli:super puma': 'sa-330-puma',
  'heli:tiger': 'tiger-hap',
  // DCS's landing-place statics (Tacview types them Ground+Static+Aerodrome): the FARPs, helipads and offshore rigs.
  'farp': 'farp',
  'farp_single_01': 'farp-pad',
  'single_helipad': 'helipad',
  // Where a FARP is that the game draws nothing for: its pad's place, marked.
  'invisible farp': 'helipad',
  'oil rig': 'oil-platform',
  'gas platform': 'gas-platform',
  // The Antonov An-2 (Arma 3's "Antonov An-2", with "(Unarmed)" and other bracketed variants).
  'antonov an-2': 'an-2',
};

export const TACVIEW_ALIASES: SpecSet = { aliases: ALIASES };
