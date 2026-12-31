/**
 * Crash and error reports in the UI (FB12-R3): the line after a crash ("3DHeat closed unexpectedly - a report was
 * saved"), the one line on first start saying that reports are sent, the switch in Settings, and the window that
 * shows every report kept on this machine exactly as it is sent (scrubbed).
 */

import { useEffect, useMemo, useState } from 'react';
import { t, useLang } from '../../i18n';
import { Dialog } from '../shell/kit';
import { scrubReport } from '../../crash/report';
import { namesToRedact } from '../../crash/trail';
import { hasReportFolder, listReports, openReportFolder, sendPending, updateReport, useCrashReports, type KeptReport } from '../../crash/reports';
import { openReports } from '../../reports/store';
import { useFreezeNotice } from '../../crash/freezeWatch';
import './crash.css';

const NOTICE_DAYS = 7;

/** Whether a kept report is one the user should hear of at the next start: the app or its page ended or froze. */
export function worthNotice(r: KeptReport, now = Date.now()): boolean {
  return !r.seen && now - r.savedAt < NOTICE_DAYS * 86_400_000 && (r.report.severity === 'fatal' || r.report.kind === 'crash' || r.report.kind === 'freeze');
}

/** The notice's words for a report: the page was started again, it froze, or 3DHeat closed. */
export function noticeKey(r: KeptReport): string {
  const type = r.report.exception.type;
  if (type === 'renderer-exited' || type === 'page-unresponsive') return 'crash.notice.restarted';
  if (r.report.kind === 'freeze') return 'crash.notice.frozen';
  return 'crash.notice.closed';
}

export function CrashSettingsRow({ onOpen }: { onOpen: () => void }) {
  useLang();
  const send = useCrashReports((s) => s.send);
  const setSend = useCrashReports((s) => s.setSend);
  return (
    <div className="settings-row crash-row">
      <label className="check" title={t('crash.settings.hint')}>
        <input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} data-testid="crash-send-setting" />
        {t('crash.settings.toggle')}
      </label>
      <button
        type="button"
        onClick={() => {
          onOpen();
          openReports('mine');
        }}
      >
        {t('crash.settings.show')}
      </button>
    </div>
  );
}

/**
 * The crash window, and in the classic layout the notices too. In the docks layout the notices stand in the caption
 * row over the view like every other notice (DESIGN.md RA-1, `CrashNotices` in App.tsx), not as a bar across the window.
 */
export function CrashHost({ notices = true }: { notices?: boolean }) {
  useLang();
  const open = useCrashReports((s) => s.open);
  return (
    <>
      {notices && <CrashNotices />}
      {open && <CrashWindow onClose={() => useCrashReports.setState({ open: false, shown: null })} />}
    </>
  );
}

/** After a crash or freeze: what happened; on first start: that reports are sent, readable before anything is sent. */
export function CrashNotices() {
  useLang();
  const told = useCrashReports((s) => s.told);
  const send = useCrashReports((s) => s.send);
  const [notice, setNotice] = useState<KeptReport[]>([]);
  const freeze = useFreezeNotice((s) => s.shown);
  useEffect(() => {
    let live = true;
    void listReports().then((all) => live && setNotice(all.filter((r) => worthNotice(r))));
    return () => {
      live = false;
    };
  }, []);
  const dismiss = (show: boolean) => {
    for (const r of notice) void updateReport(r.id, { seen: true });
    if (show) useCrashReports.setState({ open: true, shown: notice[0]?.id ?? null });
    setNotice([]);
    useCrashReports.getState().setTold();
  };
  /** Straight to the form: what the user did is what the report lacks. */
  const more = () => {
    if (freeze) dismissFreeze();
    else dismiss(false);
    openReports('new', { topic: 'crash' });
  };
  const dismissFreeze = () => {
    useFreezeNotice.setState({ shown: null });
    // Its report (and any other the notice would name) is seen: not told again at the next start.
    void listReports().then((all) => {
      for (const r of all) if (worthNotice(r)) void updateReport(r.id, { seen: true });
    });
    setNotice([]);
    useCrashReports.getState().setTold();
  };
  return (
    <>
      {freeze && (
        <div className="crash-notice" role="status" data-testid="freeze-notice">
          <span>
            {t(freeze.ended ? 'crash.freeze.ended' : 'crash.freeze.stuck', { s: freeze.seconds })} {t(send ? 'crash.notice.sent' : 'crash.notice.notSent')}
          </span>
          {!freeze.ended && (
            <button type="button" onClick={() => window.location.reload()} data-testid="freeze-reload">
              {t('crash.freeze.reload')}
            </button>
          )}
          <button type="button" onClick={more}>
            {t('reports.tellMore')}
          </button>
          <button type="button" onClick={dismissFreeze}>
            {t('crash.notice.ok')}
          </button>
        </div>
      )}
      {!freeze && notice.length > 0 && (
        <div className="crash-notice" role="status" data-testid="crash-notice">
          <span>
            {t(noticeKey(notice[0]))} {t(send ? 'crash.notice.sent' : 'crash.notice.notSent')}
          </span>
          <button type="button" className="primary" onClick={more} data-testid="crash-tell-more">
            {t('reports.tellMore')}
          </button>
          <button type="button" onClick={() => dismiss(true)}>
            {t('crash.notice.show')}
          </button>
          <button type="button" onClick={() => dismiss(false)}>
            {t('crash.notice.ok')}
          </button>
        </div>
      )}
      {!freeze && notice.length === 0 && !told && (
        <div className="crash-notice crash-first" role="status" data-testid="crash-first">
          <span>{t('crash.first')}</span>
          <button type="button" onClick={() => useCrashReports.getState().setTold()}>
            {t('crash.notice.ok')}
          </button>
        </div>
      )}
    </>
  );
}

function stateKey(r: KeptReport, send: boolean): string {
  if (r.issue && r.issue > 0) return 'crash.window.sent';
  if (r.issue === 0) return 'crash.window.sentSame';
  return send ? 'crash.window.waiting' : 'crash.window.off';
}

function CrashWindow({ onClose }: { onClose: () => void }) {
  useLang();
  const send = useCrashReports((s) => s.send);
  const shown = useCrashReports((s) => s.shown);
  const [list, setList] = useState<KeptReport[] | null>(null);
  const [gen, setGen] = useState(0);
  useEffect(() => {
    let live = true;
    void listReports().then((all) => {
      if (!live) return;
      setList(all);
      for (const r of all) if (!r.seen) void updateReport(r.id, { seen: true });
    });
    return () => {
      live = false;
    };
  }, [gen]);
  const current = list?.find((r) => r.id === shown) ?? list?.[0] ?? null;
  // Shown as it is sent: scrubbed, with the names loaded now taken out too.
  const text = useMemo(() => (current ? JSON.stringify(scrubReport(current.report, namesToRedact()), null, 2) : ''), [current]);
  return (
    <Dialog title={t('crash.window.title')} onClose={onClose} wide className="crash-window">
      <p className="crash-about">{t('crash.window.about')}</p>
      {list && list.length === 0 && <p>{t('crash.window.none')}</p>}
      {list && list.length > 0 && (
        <div className="crash-split">
          <ul className="crash-list">
            {list.map((r) => (
              <li key={r.id}>
                <button type="button" className={r.id === current?.id ? 'active' : ''} onClick={() => useCrashReports.setState({ shown: r.id })}>
                  <b>{t(`crash.kind.${r.report.kind}`)}</b> {new Date(r.savedAt).toLocaleString()}
                  <small>{t(stateKey(r, send), { issue: r.issue ?? 0 })}</small>
                </button>
              </li>
            ))}
          </ul>
          <pre className="crash-text" data-testid="crash-text">
            {text}
          </pre>
        </div>
      )}
      <div className="dialog-actions">
        {send && (
          <button type="button" onClick={() => void sendPending().then(() => setGen((g) => g + 1))}>
            {t('crash.window.sendNow')}
          </button>
        )}
        {hasReportFolder() && (
          <button type="button" onClick={openReportFolder}>
            {t('crash.window.folder')}
          </button>
        )}
        <button type="button" onClick={onClose}>
          {t('shell.close')}
        </button>
      </div>
    </Dialog>
  );
}
