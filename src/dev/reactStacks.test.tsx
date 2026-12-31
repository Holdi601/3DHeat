import { expect, it } from 'vitest';
import { noReactStacks } from './reactStacks';

/** What a development element keeps of where it was made. */
const stack = (e: unknown) => (e as { _debugStack?: Error })._debugStack;

// On the development server each map opened after another stayed in memory: the panel's elements held the render, and the
// render the map. Checked on the element, so a React that keeps its stacks another way is noticed here.
it('keeps no stack, and nothing it could see, with an element on the development server', () => {
  const one = () => <b />, two = () => <i />;
  expect(stack(one())).toBeInstanceOf(Error);
  expect(stack(one())).not.toBe(stack(two()));
  noReactStacks();
  // One and the same for every element from now on, made before any of them.
  expect(stack(one())).toBeInstanceOf(Error);
  expect(stack(one())).toBe(stack(two()));
});
