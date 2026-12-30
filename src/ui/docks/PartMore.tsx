/**
 * "More settings (n)" inside a part of a Display page in the new layout (DELTA4.md section 2): the part's rarely
 * used lines, folded under one button that says how many there are; open, they stay open until closed. The
 * classic layout's "More" in a panel is always open in the new layout (docks.css), so this is its own fold. The
 * lines stay in the page while folded, so "Find a setting" opens the fold to show one (ui/shell/commands.ts).
 */

import { Children, Fragment, isValidElement, type ReactNode } from 'react';
import { int, t, useLang } from '../../i18n';
import { Icon } from '../shell/Icon';
import { useShell } from '../shell/shellStore';

/** The lines a fold holds: its children that draw something, fragments counted by what is in them. */
export function linesIn(children: ReactNode): number {
  let n = 0;
  Children.forEach(children, (c) => {
    if (c === null || c === undefined || c === false || c === true || c === '') return;
    if (isValidElement<{ children?: ReactNode }>(c) && c.type === Fragment) n += linesIn(c.props.children);
    else n++;
  });
  return n;
}

export function PartMore({ id, children }: { id: string; children: ReactNode }) {
  useLang();
  const key = `part.${id}`;
  const open = useShell((s) => s.more[key] ?? false);
  const n = linesIn(children);
  if (!n) return null;
  return (
    <div className={`part-more${open ? ' open' : ''}`} data-part-more={id}>
      <button type="button" className="part-more-toggle" aria-expanded={open} data-usage={`more:part.${id}`} data-testid={`part-more-${id}`} onClick={() => useShell.getState().setMore(key, !open)}>
        <Icon name="chevron" size={13} />
        {open ? t('shell.more.less') : t('docks.part.more', { count: int(n) })}
      </button>
      <div className="part-more-body">{children}</div>
    </div>
  );
}

/** The lines folded under "More settings" in the new layout, as they are in the classic one: written once, in place, so the inventory finds them in their part. */
export function PartFold({ on, id, children }: { on: boolean; id: string; children: ReactNode }) {
  return on ? <PartMore id={id}>{children}</PartMore> : <>{children}</>;
}
