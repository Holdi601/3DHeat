import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The development build compares a render's props for the performance tab, a data set's packed columns made whole
// for it: `noReactTracks` (vite.config.ts) switches it off by what React looks for.
describe("React's props comparison", () => {
  it('still hangs on console.timeStamp, which the development server takes away before the app', () => {
    const react = readFileSync(createRequire(import.meta.url).resolve('react-dom/client').replace(/client\.js$/, 'cjs/react-dom-client.development.js'), 'utf8');
    expect(react).toMatch(/"function" === typeof console\.timeStamp/);
    const config = readFileSync(resolve(__dirname, '../../vite.config.ts'), 'utf8');
    expect(config).toContain("children: 'console.timeStamp = undefined;', injectTo: 'head-prepend'");
    expect(config).toMatch(/plugins: \[react\(\), noReactTracks\(\)/);
  });
});
