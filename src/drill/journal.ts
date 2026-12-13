import type { Analysis, Annotation } from '../../shared/protocol';
import type { Book } from './plan';
export type Note = {
  text: string;
  fen: string;
  start: string;
  line: string[];
  arrows: Annotation[];
  analysis: Analysis;
  flipped: boolean;
};
export type Entry = Note & {
  bookName?: string;
  id: string;
  at: string;
  book: string;
  session: string;
};
type RecordData = Record<string, unknown>;
const queueKey = 'branch:outbox';
let busy = false;
let update = (pending: number) => {
  void pending;
};
function queue(): RecordData[] {
  return JSON.parse(localStorage.getItem(queueKey) || '[]');
}
export function monitor(fn: typeof update) {
  update = fn;
  void flush();
}
async function flush() {
  if (busy) return;
  busy = true;
  try {
    while (queue().length) {
      const first = queue()[0];
      const res = await fetch('/events', {
        method: 'POST',
        body: JSON.stringify(first),
        headers: { 'Content-Type': 'application/json' },
        keepalive: JSON.stringify(first).length < 15000,
      });
      if (!res.ok) throw Error();
      localStorage.setItem(queueKey, JSON.stringify(queue().filter(row => row.id !== first.id)));
    }
    update(0);
  } catch {
    update(queue().length);
    window.setTimeout(flush, 3000);
  } finally {
    busy = false;
  }
}
export function log<T extends RecordData>(book: Book, session: string, type: string, data: T) {
  const event = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    session,
    book: book.id,
    version: book.version,
    type,
    ...data,
  };
  localStorage.setItem(queueKey, JSON.stringify([...queue(), event]));
  void flush();
  return event;
}
