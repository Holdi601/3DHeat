import { classifyRenderer, softwareRenderingAdvice } from '../render/gpuClass';
import { useStore } from '../state/store';
import { useState } from 'react';
import { t, useLang } from '../i18n';
import { useShell } from './shell/shellStore';
import { Icon } from './shell/Icon';

/**
 * Says so when the page is not drawing on the graphics card.
 *
 * Nothing a page runs can *make* a browser use the GPU. Hardware acceleration is
 * the browser's own setting, and its driver blocklist is consulted before any
 * page exists; the app already asks for the discrete adapter
 * (`powerPreference: 'high-performance'` on both backends) and that is the whole
 * of the influence it has. What it can do is notice when the answer was no.
 *
 * Worth a banner rather than a line in the resource panel, which is the mistake
 * this started as. Someone whose browser has fallen back to a CPU rasteriser
 * experiences it as the viewer being unusably slow with their data — a symptom
 * that points squarely at the tool. They have no reason to go looking in a
 * collapsed diagnostics section for the reason, so the reason has to come to
 * them, once, at the top.
 *
 * Silent unless the renderer is positively identified as software. An
 * unrecognised adapter says nothing at all: telling someone with a working GPU
 * to go and reconfigure their browser is a worse failure than missing a case.
 */
export function SoftwareRenderingWarning() {
  const gpuName = useStore((s) => s.budgets.gpuName);
  // In the new layout it is a notice of the caption row over the view (DESIGN.md RA-11), not a card inside a page.
  const docks = useShell((s) => s.layout === 'docks');
  const advice = softwareRenderingAdvice(classifyRenderer(gpuName));
  if (!advice || docks) return null;
  return (
    <div data-testid="software-rendering-warning" className="sw-warning" role="alert">
      <strong>{t('heat.softwareRenderingWarning.title')}</strong>
      <br />
      {advice}
    </div>
  );
}

/**
 * The same warning as one line of the caption row in the new layout: what is wrong, and "How to fix it" with the long
 * text behind it. Put away for this session with ×; the next start says it again while it is still so.
 */
export function SoftwareRenderingNotice() {
  useLang();
  const gpuName = useStore((s) => s.budgets.gpuName);
  const advice = softwareRenderingAdvice(classifyRenderer(gpuName));
  const [open, setOpen] = useState(false);
  const [gone, setGone] = useState(false);
  if (!advice || gone) return null;
  return (
    <div className="sw-notice" role="alert" data-testid="software-rendering-notice">
      <span>
        <strong>{t('heat.softwareRenderingWarning.title')}</strong> {t('heat.softwareRenderingWarning.slow')}
      </span>
      <button type="button" aria-expanded={open} data-testid="software-rendering-fix" onClick={() => setOpen(!open)}>
        {t('heat.softwareRenderingWarning.fix')}
      </button>
      <button type="button" className="ghost icon-btn" aria-label={t('shell.close')} title={t('shell.close')} onClick={() => setGone(true)}>
        <Icon name="close" size={13} />
      </button>
      {open && <p>{advice}</p>}
    </div>
  );
}
