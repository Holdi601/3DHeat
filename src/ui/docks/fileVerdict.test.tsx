import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { fileCheckOf } from '../../match/fileCheck';
import { useFileCheck } from '../../state/fileCheckStore';
import { FileVerdict } from './MapCheckPanel';

describe("Map check: the converter's own verdict", () => {
  it('shows it, said to be of the game and not of this level', () => {
    expect(renderToStaticMarkup(<FileVerdict />)).toBe('');
    useFileCheck.getInitialState().check = fileCheckOf({ selfCheck: { check: { verdict: 'good', checks: [{ id: 'positions', ok: true, text: '', value: 0.998 }] } } });
    const html = renderToStaticMarkup(<FileVerdict />);
    expect(html).toContain('The match is whole');
    expect(html).toContain('99.8 %');
    expect(html).toContain('not the level shown here');
  });
});
