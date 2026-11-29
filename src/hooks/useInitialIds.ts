import { useState } from 'react';

/**
 * The ids present the first time `scope` (e.g. a session id) rendered. Items mounting later in
 * the same scope arrived live, one at a time; items in this set mounted together in one batch.
 */
export function useInitialIds(scope: string, ids: readonly string[]): ReadonlySet<string> {
  const [initial, setInitial] = useState(() => ({ scope, ids: new Set(ids) }));
  if (initial.scope === scope) return initial.ids;
  const fresh = { scope, ids: new Set(ids) };
  setInitial(fresh);
  return fresh.ids;
}
