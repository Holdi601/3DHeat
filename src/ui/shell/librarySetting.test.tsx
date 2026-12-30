import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { useLibrary } from '../../library/store';
import { Setting } from './settings';

describe('Settings: Library and new replays', () => {
  it('opens the Library settings from the settings, and is not there without a Library', () => {
    expect(renderToStaticMarkup(<Setting id="library" onOpen={() => undefined} />)).toContain('Library and new replays');
    useLibrary.getInitialState().available = false;
    expect(renderToStaticMarkup(<Setting id="library" onOpen={() => undefined} />)).toBe('');
  });
});
