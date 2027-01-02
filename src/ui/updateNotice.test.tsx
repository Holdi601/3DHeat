import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import type { UpdateStatus } from '../appHost';
import { setLanguage } from '../i18n';
import { AppUpdateNotice } from './AppUpdate';
import { ReleaseNotes } from './ReleaseNotes';
import { noteBlocks, noteParts } from './noteText';

afterEach(() => setLanguage('en'));

const NOTES = `<!-- made by hand -->
## 0.4.0

- **Faster loads:** a big match opens
  in half the time; see \`docs\` and [the page](https://example.invalid/x)
  - also in the browser
* Fixed a thing

---
### Details

- For those who ask
`;
const said = (md: string) => noteBlocks(md).map((b) => `${b.kind}${b.depth} ${b.spans.map((s) => s.text).join('')}`);

describe('release notes are read, not shown as Markdown', () => {
  it('joins wrapped lines and drops the marks', () => {
    expect(said(NOTES)).toEqual([
      'head0 0.4.0',
      'item0 Faster loads: a big match opens in half the time; see docs and the page',
      'item1 also in the browser',
      'item0 Fixed a thing',
      'head0 Details',
      'item0 For those who ask',
    ]);
    expect(said('')).toEqual([]);
    expect(said('snake_case_names stay')).toEqual(['text0 snake_case_names stay']);
  });
  it('shows the part for everybody, without the version said twice', () => {
    const p = noteParts(NOTES, '0.4.0');
    expect([p.short.length, p.more.length]).toEqual([3, 1]);
    expect(noteParts('## Details\n- One').short).toHaveLength(1); // nothing before it: nothing is hidden
    const html = renderToStaticMarkup(<ReleaseNotes notes={NOTES} version="0.4.0" />);
    expect(html).toContain('<b>Faster loads:</b>');
    expect(html).toContain('<summary>Details</summary>');
    expect(html).not.toMatch(/\*\*|0\.4\.0|\]\(/);
    expect(renderToStaticMarkup(<ReleaseNotes notes="" />)).toBe('');
    expect(renderToStaticMarkup(<ReleaseNotes notes={null} empty="No release notes." />)).toContain('No release notes.');
  });
});

describe('the app update notice', () => {
  const status = (notes: string): UpdateStatus => ({
    current: '0.3.0',
    settings: { auto: false, skip: null, checkedRequirements: null },
    available: { version: '0.4.0', notes, date: null },
    ready: false,
    canInstall: true,
    phase: 'idle',
    error: '',
    off: false,
    releases: '',
  });
  const html = (notes = NOTES, error = '') => renderToStaticMarkup(<AppUpdateNotice status={status(notes)} busy={false} error={error} onNow={() => {}} onLater={() => {}} onSkip={() => {}} />);

  it('says what is out and what is there, with one main button', async () => {
    expect(html()).toContain('<b>3DHeat 0.4.0 is out.</b>');
    expect(html()).toContain('You have 0.3.0.');
    expect(html().match(/class="primary"/g)).toHaveLength(1);
    // The notes wait behind a click; none there, no click.
    expect(html()).not.toContain('Faster loads');
    expect(html()).toContain('What&#x27;s new');
    expect(html('')).not.toContain('What&#x27;s new');
    expect(html(NOTES, 'no room')).toContain('Not updated: no room');
    await setLanguage('de');
    expect(html()).toContain('3DHeat 0.4.0 ist da.');
    expect(html()).toContain('Was ist neu?');
  });
});
