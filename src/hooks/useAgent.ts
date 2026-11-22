import { useCallback, useEffect, useState } from 'react';
import type { Square } from 'chess.js';
import type { AgentState } from '../../shared/agent';
import { agentApi } from '../api';
import type { Promotion } from '../chess';

export type AgentController = {
  state: AgentState | null;
  connected: boolean;
  error: string | null;
  playMove: (from: Square, to: Square, promotion?: Promotion) => Promise<void>;
  playMoves: (moves: string[]) => Promise<void>;
  selectPly: (ply: number) => Promise<void>;
  selectLine: (id: string | null, step?: number) => Promise<void>;
  undo: () => Promise<void>;
  resetToAnchor: () => Promise<void>;
  flip: () => Promise<void>;
};

/**
 * Subscribes to the live `/api/agent/stream` SSE feed and exposes user actions
 * that write back to the server so external agents can read them immediately.
 */
export function useAgent(): AgentController {
  const [state, setState] = useState<AgentState | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const source = new EventSource('/api/agent/stream');
    const onState = (event: MessageEvent<string>) => {
      try {
        setState(JSON.parse(event.data) as AgentState);
        setConnected(true);
        setError(null);
      } catch {
        setError('Received malformed state from server.');
      }
    };
    source.addEventListener('state', onState);
    source.onopen = () => {
      setConnected(true);
      setError(null);
    };
    source.onerror = () => {
      setConnected(false);
    };
    return () => {
      source.removeEventListener('state', onState);
      source.close();
      setConnected(false);
    };
  }, []);

  const run = useCallback(async (request: () => Promise<AgentState>) => {
    try {
      const next = await request();
      setState(next);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Request failed');
    }
  }, []);

  const playMove = useCallback(
    (from: Square, to: Square, promotion?: Promotion) =>
      run(() => agentApi.move({ from, to, promotion, actor: 'user' })),
    [run],
  );

  const playMoves = useCallback(
    (moves: string[]) => run(() => agentApi.move({ moves, actor: 'user' })),
    [run],
  );

  const selectPly = useCallback(
    (ply: number) => run(() => agentApi.navigate({ action: 'ply', ply, actor: 'user' })),
    [run],
  );

  const selectLine = useCallback(
    (id: string | null, step?: number) =>
      run(() => agentApi.navigate({ action: 'line', id, step, actor: 'user' })),
    [run],
  );

  const undo = useCallback(
    () => run(() => agentApi.navigate({ action: 'undo', actor: 'user' })),
    [run],
  );

  const resetToAnchor = useCallback(
    () => run(() => agentApi.navigate({ action: 'reset', actor: 'user' })),
    [run],
  );

  const flip = useCallback(
    () => run(() => agentApi.navigate({ action: 'flip', actor: 'user' })),
    [run],
  );

  return {
    state,
    connected,
    error,
    playMove,
    playMoves,
    selectPly,
    selectLine,
    undo,
    resetToAnchor,
    flip,
  };
}
