/**
 * The side panel's frame: the brand row (search, session, help, settings), the
 * workspace bar, and on the long workspaces the task bar that shows one group
 * of sections at a time - Load, Explore, Compare, Present - with the rarely
 * used ones folded under "More" in each group. Every section stays in the
 * page in every group (only hidden), so nothing is unmounted by a filter and
 * the command palette can reach all of them.
 */

import { tabNeeds } from './tabNeeds';
import { connLabel } from '../../session/connText';
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { t, useLang } from '../../i18n';
import { useSessionStore } from '../../session/store';
import { useHelpStore } from '../../state/helpStore';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { HelpButton } from '../help/HelpPanel';
import { SessionButton } from '../session/SessionButton';
import { ReportsButton } from '../reports/ReportsButton';
import { LibraryButton } from '../../library/LibraryView';
import { GamesButton } from '../../plugins/GamesButton';
import { Icon, type IconName } from './Icon';
import { SectionScope } from './placement';
import { GroupTask, TASK_PAGE } from '../docks/pages';
import { WORKSPACES, type Workspace } from './keys';
import { taskOf, useShell, WORKSPACE_TASKS, type Task } from './shellStore';
import { SettingsMenu } from './settings';
import { leaveFullPage } from './fullPage';
import './shell.css';
import { useWayBack } from './wayBack';

const WORKSPACE_ICON: Record<Workspace, IconName> = { heat: 'heat', race: 'race', match: 'match', plan: 'plan', vehicle: 'vehicle', globe: 'globe' };
const WORKSPACE_LABEL: Record<Workspace, string> = {
  heat: 'app.tab.heat',
  race: 'app.tab.race',
  match: 'app.tab.match',
  plan: 'app.tab.plan',
  vehicle: 'vehicle.tab.label',
  globe: 'globe.tab.label',
};
const WORKSPACE_TITLE: Partial<Record<Workspace, string>> = { match: 'app.tab.matchTitle', plan: 'app.tab.planTitle', vehicle: 'vehicle.tab.title', globe: 'globe.tab.title' };
const TASK_ICON: Record<Task, IconName> = {
  all: 'all',
  load: 'load',
  explore: 'explore',
  analyse: 'analyse',
  compare: 'compare',
  draw: 'draw',
  plan: 'checklist',
  present: 'present',
};

/** What a task group holds on a workspace, for its tooltip. */
export function taskTitle(tab: string, task: Task): string {
  return t(task === 'all' || tab === 'heat' || tab === 'match' ? `shell.task.${task}Title` : `shell.taskTitle.${tab}.${task}`);
}

/** The workspaces' icons, for whatever lists them. */
export const workspaceIcon = (w: Workspace): IconName => WORKSPACE_ICON[w];

/** The workspace's name, in the viewer's language. */
export function workspaceLabel(w: Workspace): string {
  return t(WORKSPACE_LABEL[w]);
}

/**
 * The top of the side panel: the name, the command search, session, help and
 * settings. It fits any width by CSS alone (shell.css, "brand"): the search
 * drops its words, then its key, and on a narrow row session and help fold
 * into the overflow menu and the name shrinks to its mark. Both forms are
 * always in the page; only CSS picks one, so nothing re-renders on a resize.
 */
export function Brand() {
  useLang();
  const setPalette = useShell((s) => s.setPalette);
  return (
    <div className="brand">
      {/* The logo lockup (docs/brand.md): the mark always, the wordmark (`.shell-brand-full`) only on a wide row. */}
      <div className="shell-brand">
        <img className="brand-mark" src={`${import.meta.env.BASE_URL}brand/icon.svg`} alt="" aria-hidden="true" draggable={false} />
        <h1 className="shell-brand-full">
          <img className="brand-word" src={`${import.meta.env.BASE_URL}brand/wordmark.svg`} alt="3DHeat" draggable={false} />
        </h1>
      </div>
      <button type="button" className="search-btn" data-usage="panel:palette" onClick={() => setPalette(true)} title={t('shell.palette.title')} aria-label={t('shell.palette.title')}>
        <Icon name="search" size={14} />
        <span className="search-text">{t('shell.palette.button')}</span>
        <kbd>Ctrl K</kbd>
      </button>
      <LibraryButton />
      <GamesButton className="games-btn" />
      <SessionButton />
      <HelpButton />
      <HeaderOverflow />
      <ReportsButton size={16} />
      <SettingsMenu />
    </div>
  );
}

/** Session and help, folded behind "More" when the top row has no room for them (shown by CSS only then). */
function HeaderOverflow() {
  useLang();
  const [open, setOpen] = useState(false);
  const state = useSessionStore((s) => s.state);
  const tries = useSessionStore((s) => s.tries);
  const panel = useSessionStore((s) => s.panel);
  const asks = useSessionStore((s) => s.waiting.length + s.looks.length);
  const help = useHelpStore((s) => s.on);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
  useWayBack('overflow', () => setOpen(false), open);
  return (
    <div className="shell-overflow" ref={box}>
      <button
        type="button"
        className={`ghost icon-btn${open ? ' on' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-usage="panel:overflow"
        aria-label={t('shell.more.more')}
        title={t('shell.more.more')}
        onClick={() => setOpen(!open)}
      >
        <Icon name="more" />
        {(state !== 'off' || asks > 0) && <span className={`shell-overflow-dot ${state}`} aria-hidden="true" />}
      </button>
      {open && (
        <div className="shell-overflow-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            className={panel ? 'on' : ''}
            onClick={() => {
              useSessionStore.getState().setPanel(!panel);
              setOpen(false);
            }}
          >
            <Icon name="people" size={14} />
            <span>{`${t('session.title')}: ${connLabel(state, tries)}`}</span>
            {asks > 0 && <span className="shell-overflow-count">{asks}</span>}
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={help}
            className={help ? 'on' : ''}
            onClick={() => {
              useHelpStore.getState().toggle();
              setOpen(false);
            }}
          >
            <Icon name="help" size={14} />
            <span>{t('help.toggle')}</span>
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The workspaces, one line, an icon each; Ctrl+Shift+1 to 6. Exactly one is
 * marked: the keyboard focus moves along with the open workspace (and the
 * arrow keys move between them, as in any tab row), so a tab left by
 * Ctrl+Shift+number never keeps a focus ring that reads as a second open tab
 * (user 2026-12-20: "Heatmap" and "Globe" both looked selected).
 */
export function WorkspaceBar({ short = false }: { short?: boolean }) {
  useLang();
  const tab = useRaceStore((s) => s.tab);
  const has = { data: useStore((s) => !!s.dataset), laps: useRaceStore((s) => s.laps.length > 0) };
  // A tab leads back from a full page: the lit one to what waits there, as it was.
  const setTab = (w: Workspace) => {
    leaveFullPage();
    if (w !== useRaceStore.getState().tab) useRaceStore.getState().setTab(w);
  };
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = bar.current;
    const a = typeof document === 'undefined' ? null : document.activeElement;
    if (!el || !a || !el.contains(a)) return;
    el.querySelector<HTMLButtonElement>('button[aria-selected="true"]')?.focus({ preventScroll: true });
  }, [tab]);
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    const i = (WORKSPACES.indexOf(tab as Workspace) + step + WORKSPACES.length) % WORKSPACES.length;
    setTab(WORKSPACES[i]);
  };
  return (
    <div className="tabs" role="tablist" ref={bar} onKeyDown={onKeyDown}>
      {WORKSPACES.map((w, i) => {
        const title = WORKSPACE_TITLE[w];
        // Nothing to show yet: dim, and the hover says what to open first (DESIGN.md R3-3).
        const needs = tabNeeds(w, has);
        return (
          <button
            key={w}
            role="tab"
            aria-selected={tab === w}
            tabIndex={tab === w ? 0 : -1}
            data-usage={`ws:${w}`}
            className={`${tab === w ? 'on' : ''}${needs ? ' empty' : ''}`}
            onClick={() => setTab(w)}
            title={`${title ? t(title) : t(WORKSPACE_LABEL[w])} (Ctrl+Shift+${i + 1})${needs ? `\n${t(needs)}` : ''}`}
          >
            <Icon name={WORKSPACE_ICON[w]} size={15} />
            {short && w === 'race' ? t('docks.tab.race') : t(WORKSPACE_LABEL[w])}
          </button>
        );
      })}
    </div>
  );
}

/** The task bar of a long workspace: which group of sections is shown. */
export function TaskBar({ tab }: { tab: string }) {
  useLang();
  const task = useShell((s) => taskOf(s.task, tab));
  const setTask = useShell((s) => s.setTask);
  return (
    <div className="task-bar" aria-label={t('shell.task.bar')}>
      {(WORKSPACE_TASKS[tab] ?? []).map((x) => (
        <button
          key={x}
          type="button"
          className={task === x ? 'on' : ''}
          aria-pressed={task === x}
          data-usage={`task:${tab}.${x}`}
          title={taskTitle(tab, x)}
          onClick={() => setTask(tab, x)}
        >
          <Icon name={TASK_ICON[x]} size={14} />
          <span>{t(`shell.task.${x}`)}</span>
        </button>
      ))}
    </div>
  );
}

/** A group of sections for one task; its heading shows when every group is. */
export function TaskGroup({ task, children, className }: { task: Exclude<Task, 'all'>; children: ReactNode; className?: string }) {
  return (
    <div className={`task-group${className ? ` ${className}` : ''}`} data-task={task} data-page={TASK_PAGE[task]}>
      <div className="task-head" aria-hidden="true">
        <Icon name={TASK_ICON[task]} size={12} />
        {t(`shell.task.${task}`)}
      </div>
      <GroupTask value={task}>
        <SectionScope className={className}>{children}</SectionScope>
      </GroupTask>
    </div>
  );
}

/**
 * Sections used now and then, folded away under "More". Its state is kept;
 * it shows itself whatever was kept while a section inside is open (the
 * command palette, or a panel opening itself, can open one).
 */
export function More({ id, children }: { id: string; children: ReactNode }) {
  useLang();
  const open = useShell((s) => s.more[id] ?? false);
  const setMore = useShell((s) => s.setMore);
  return (
    <div className={`more${open ? ' expanded' : ''}`} data-more={id}>
      <button type="button" className="more-toggle" data-usage={`more:${id}`} aria-expanded={open} onClick={() => setMore(id, !open)}>
        <Icon name="more" size={14} />
        {open ? t('shell.more.less') : t('shell.more.more')}
      </button>
      <div className="more-body">{children}</div>
    </div>
  );
}

