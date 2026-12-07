// Records test results against the architecture that is open, so they show up in its history.
import * as api from "../api";

let current: string | null = null;
const listeners = new Set<() => void>();

export function setCurrentDesign(id: string | null) {
  current = id;
}

export function onHistory(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Saves one result to the open architecture's history; failures are ignored so tests never break on it. */
export function record(kind: api.HistoryKind, title: string, summary: Record<string, unknown> = {}) {
  const id = current;
  if (!id) return;
  api.addHistory(id, { kind, title, summary }).then(() => listeners.forEach((f) => f())).catch(() => {});
}
