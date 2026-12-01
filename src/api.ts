import type {
  MeInfo,
  OpponentMoveRequest,
  OpponentMoveResponse,
  OpponentStatus,
  UserSettings,
} from '../shared/protocol';
import type {
  SessionMessageRequest,
  SessionMoveRequest,
  SessionNavigateRequest,
  SessionQuizActionRequest,
  SessionState,
  SessionStatePatch,
  SessionSummary,
  SessionWebhookRequest,
} from '../shared/session';
import type {
  SparGame,
  SparGamesResponse,
  SparRatings,
  SparStartRequest,
  SparUpdateRequest,
  SparUpdateResponse,
} from '../shared/spar';

const sessionExpiredListeners = new Set<() => void>();

/** Subscribes to HTTP 401 responses (e.g. when a frkgg gateway session expires mid-game). */
export function onSessionExpired(listener: () => void): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

export class VersionConflictError extends Error {
  readonly state: SessionState;
  constructor(message: string, state: SessionState) {
    super(message);
    this.state = state;
  }
}

async function failure(response: Response): Promise<Error> {
  if (response.status === 401) {
    for (const listener of sessionExpiredListeners) listener();
  }
  const body = (await response.text()).trim();
  try {
    const parsed = JSON.parse(body) as {
      error?: string;
      message?: string;
      code?: string;
      state?: SessionState;
    };
    if (response.status === 409 && parsed.code === 'VERSION_CONFLICT' && parsed.state) {
      return new VersionConflictError(parsed.error || 'Version conflict', parsed.state);
    }
    return new Error(
      parsed.error || parsed.message || body || `Request failed (HTTP ${response.status}).`,
    );
  } catch {
    return new Error(body || `Request failed (HTTP ${response.status}).`);
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) throw await failure(response);
  return response.json();
}

export const fetchMe = () => requestJson<MeInfo>('/api/me');

export const fetchSettings = () => requestJson<UserSettings>('/api/settings');

export const fetchOpponentStatus = () => requestJson<OpponentStatus>('/api/opponent/status');

export const requestOpponentMove = (body: OpponentMoveRequest, signal?: AbortSignal) =>
  requestJson<OpponentMoveResponse>('/api/opponent/move', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

export const saveSettings = (changes: Partial<UserSettings>) =>
  requestJson<UserSettings>('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(changes),
  });

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** Owner-only spar records and ranked rating. */
export const sparApi = {
  list: () => requestJson<SparGamesResponse>('/api/spar/games'),
  ratings: () => requestJson<SparRatings>('/api/spar/rating'),
  active: async (sessionId: string) =>
    (
      await requestJson<{ game: SparGame | null }>(
        `/api/spar/games/active?sessionId=${encodeURIComponent(sessionId)}`,
      )
    ).game,
  start: (body: SparStartRequest) =>
    requestJson<SparUpdateResponse>('/api/spar/games', jsonBody('POST', body)),
  update: (id: string, body: SparUpdateRequest) =>
    requestJson<SparUpdateResponse>(
      `/api/spar/games/${encodeURIComponent(id)}`,
      jsonBody('PATCH', body),
    ),
};

export const sessionsApi = {
  list: async () => (await requestJson<{ sessions: SessionSummary[] }>('/api/sessions')).sessions,
  create: (title?: string) =>
    requestJson<SessionState>('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(title ? { title } : {}),
    }),
  get: (id: string) => requestJson<SessionState>(`/api/sessions/${encodeURIComponent(id)}`),
  remove: (id: string, expectedVersion: number) =>
    requestJson<{ deleted: true }>(
      `/api/sessions/${encodeURIComponent(id)}?expectedVersion=${expectedVersion}`,
      { method: 'DELETE' },
    ),
  setState: (id: string, body: SessionStatePatch) =>
    requestJson<SessionState>(`/api/sessions/${encodeURIComponent(id)}/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  move: (id: string, body: SessionMoveRequest) =>
    requestJson<SessionState>(`/api/sessions/${encodeURIComponent(id)}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  navigate: (id: string, body: SessionNavigateRequest) =>
    requestJson<SessionState>(`/api/sessions/${encodeURIComponent(id)}/navigate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  sendMessage: (id: string, body: SessionMessageRequest) =>
    requestJson<SessionState>(`/api/sessions/${encodeURIComponent(id)}/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  quizAction: (id: string, body: SessionQuizActionRequest) =>
    requestJson<SessionState>(`/api/sessions/${encodeURIComponent(id)}/quiz`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  retryMessage: (id: string, messageId: string) =>
    requestJson<SessionState>(
      `/api/sessions/${encodeURIComponent(id)}/message/${encodeURIComponent(messageId)}/retry`,
      { method: 'POST' },
    ),
  setWebhook: (id: string, body: SessionWebhookRequest) =>
    requestJson<SessionState>(`/api/sessions/${encodeURIComponent(id)}/webhook`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  deleteWebhook: (id: string) =>
    requestJson<SessionState>(`/api/sessions/${encodeURIComponent(id)}/webhook`, {
      method: 'DELETE',
    }),
};
