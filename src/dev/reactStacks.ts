import * as React from 'react';

/**
 * React's development build keeps, with every element, an error whose stack holds the functions that made it, and with
 * them all they could see: each map opened after another stayed for good, up to 650 MB each, because one button's stack
 * still knew the render that had it. A user's build keeps none. Off on the development server therefore, where memory is
 * measured too: React stops making these stacks at ten thousand in a second, so the count is made to stand past that.
 */
export function noReactStacks(): void {
  const inside = (React as unknown as Record<string, { recentlyCreatedOwnerStacks?: number } | undefined>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  if (inside?.recentlyCreatedOwnerStacks === undefined) return;
  Object.defineProperty(inside, 'recentlyCreatedOwnerStacks', { configurable: true, get: () => Infinity, set: () => {} });
}
