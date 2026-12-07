import type { Graph } from "./model/types";
import type { SimResult } from "./sim/engine";

export interface EmulatorStatus {
  running: boolean;
  endpoint: string;
  region: string;
  installed: boolean;
  reason: string | null;
  stacks: { id: string; createdAt: string; resources: number }[];
}

export type StepStatus = "run" | "ok" | "fail" | "model" | "pass" | "warn";

export interface StreamEvent {
  type: "start" | "step" | "probe" | "done" | "error";
  stack?: string;
  nodeId?: string;
  edgeId?: string;
  scope?: string;
  action?: string;
  label?: string;
  status?: StepStatus;
  ms?: number;
  detail?: string;
  message?: string;
  ok?: number;
  failed?: number;
  modelled?: number;
  pass?: number;
  fail?: number;
  warn?: number;
  resources?: number;
}

const headers = { "content-type": "application/json", "x-archboard": "1" };

export async function emulatorStatus(): Promise<EmulatorStatus> {
  const r = await fetch("/api/emulator");
  if (!r.ok) throw new Error(`Status ${r.status}`);
  return r.json();
}

export async function startEmulator(): Promise<{ ok: boolean; reason?: string }> {
  const r = await fetch("/api/emulator/start", { method: "POST", headers, body: "{}" });
  return r.json();
}

async function stream(path: string, body: unknown, onEvent: (e: StreamEvent) => void) {
  const r = await fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
  if (!r.ok || !r.body) {
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    throw new Error(j.error ?? `HTTP ${r.status}`);
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onEvent(JSON.parse(line));
    }
  }
}

export type WaMode = "quick" | "pillar-scoped" | "full";
export type WaRisk = "Critical" | "High" | "Medium" | "Low";

export interface WaFixPlan {
  op: "set" | "insert_before" | "insert_between";
  label: string;
  nodeId?: string;
  edgeId?: string;
  changes?: Record<string, string | number | boolean>;
  service?: string;
  name?: string;
  /** Title of the built-in check this finding duplicates, if any. */
  matchesCheck?: string | null;
}

export interface WaFinding {
  finding_id: string;
  severity: WaRisk;
  pillar?: string;
  title: string;
  lens?: string;
  bp_ids?: string[];
  /** Cited IDs that are not in the inventory the skill read from the live documentation (set by the server). */
  unverified_bp_ids?: string[];
  description?: string;
  bp_text_cited?: string;
  evidence?: { provenance?: string; file?: string; line?: number; note?: string }[];
  impact?: string;
  recommendation: string;
  effort?: string;
  aws_services?: string[];
  quadrant?: "Do First" | "Plan" | "Delegate" | "Defer";
  /** One-click remediation proposed after the review (checked again in the browser before use). */
  fix_plan?: WaFixPlan;
}

export interface WaPillar {
  pillar_id: string;
  pillar_name: string;
  questions_assessed: number;
  bps_in_scope: number;
  status_counts: Record<"Implemented" | "Partially Implemented" | "Not Implemented" | "Not Applicable" | "Cannot Determine", number>;
  key_strength?: string;
  key_gap?: string;
}

export interface WaJob {
  id: string;
  mode: WaMode;
  pillars: string[];
  model: string;
  state: "running" | "done" | "failed" | "stopped";
  startedAt: number;
  endedAt: number | null;
  steps: number;
  docsRead: number;
  filesWritten: number;
  log: { t: number; text: string }[];
  report: string | null;
  result: { findings?: WaFinding[]; pillars?: WaPillar[]; review_mode?: string } | null;
  error: string | null;
  tokens: { input: number; output: number };
}

async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(path);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j as T;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j as T;
}

export const waModels = () => getJson<{ models: { id: string; label: string }[] }>("/api/wafr/models");
export const waJob = (id: string) => getJson<WaJob>(`/api/wafr/job?id=${encodeURIComponent(id)}`);
export const waStop = (id: string) => postJson<{ ok: boolean }>("/api/wafr/stop", { id });
export const waStart = (body: {
  graph: Graph;
  sim: Pick<SimResult, "settings" | "totals" | "nodes"> | null;
  rules: { title: string; pillar: string; severity: string; nodeIds: string[] }[];
  fixSpace: unknown;
  mode: WaMode;
  pillars: string[];
  criticality: "critical" | "high" | "standard" | "low";
  model: string;
}) => postJson<WaJob>("/api/wafr/start", body);

export const deploy = (graph: Graph, on: (e: StreamEvent) => void) => stream("/api/deploy", { graph }, on);
export const trace = (stack: string, on: (e: StreamEvent) => void) => stream("/api/trace", { stack }, on);
export const teardown = (stack: string, on: (e: StreamEvent) => void) => stream("/api/teardown", { stack }, on);

// Behaviour tests against a deployed stack.
export interface LoadEntry {
  nodeId: string;
  name: string;
  kind: string;
}
export interface LoadBucket {
  type: "bucket";
  t: number;
  sent: number;
  ok: number;
  throttled: number;
  server: number;
  client: number;
  network: number;
  skipped: number;
  busy?: number;
  p50: number;
  p95: number;
  p99: number;
}
export interface LoadDone {
  type: "done";
  aborted: boolean;
  ms: number;
  totals: { sent: number; ok: number; throttled: number; server: number; client: number; network: number; skipped: number; busy?: number };
  inFlightCap?: number;
  achievedRps?: number;
  errors: { message: string; count: number }[];
}
export interface LogEvent {
  id: string;
  at: number;
  nodeId: string;
  fn: string;
  type: string;
  requestId?: string;
  text: string;
}
export interface MetricSeries {
  id: string;
  nodeId: string;
  name: string;
  kind: string;
  label: string;
  unit: string;
  stat: string;
  values: number[];
}
export interface MetricsResult {
  period: number;
  xs: number[];
  series: MetricSeries[];
  queues: { nodeId: string; name: string; visible: number; inFlight: number; dlq: number | null }[];
  alarms: { name: string; state: string; reason: string; metric: string }[];
}
export interface TraceSegment {
  id: string;
  parent: string | null;
  name: string;
  origin: string;
  offset: number;
  ms: number;
  fault: boolean;
  error: boolean;
  throttle: boolean;
  status: number | null;
  cause: string | null;
}
export interface Trace {
  id: string;
  start: number;
  duration: number;
  fault: boolean;
  error: boolean;
  throttle: boolean;
  entry: string;
  segments: TraceSegment[];
}
export interface FaultEvent {
  type: "start" | "event" | "verdict" | "error";
  status?: "info" | "tick" | "pass" | "fail" | "warn";
  text?: string;
  message?: string;
  at?: number;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j as T;
}

export const testEntries = (stack: string) => post<{ entries: LoadEntry[] }>("/api/test/entries", { stack });
export const testLogs = (stack: string, since?: number) => post<{ events: LogEvent[]; functions: { nodeId: string; name: string }[] }>("/api/test/logs", { stack, since });
export const testMetrics = (stack: string, since?: number) => post<MetricsResult>("/api/test/metrics", { stack, since });
export const testTraces = (stack: string, since?: number) => post<{ traces: Trace[] }>("/api/test/traces", { stack, since });

export function streamAbortable<E>(path: string, body: unknown, on: (e: E) => void): { done: Promise<void>; abort: () => void } {
  const ctl = new AbortController();
  const done = (async () => {
    const r = await fetch(path, { method: "POST", headers, body: JSON.stringify(body), signal: ctl.signal });
    if (!r.ok || !r.body) {
      const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
      throw new Error(j.error ?? `HTTP ${r.status}`);
    }
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) on(JSON.parse(line));
      }
    }
  })().catch((e) => {
    if ((e as Error).name !== "AbortError") throw e;
  });
  return { done, abort: () => ctl.abort() };
}

// Account: the signed-in user's saved architectures and their test history.
export interface DesignSummary {
  id: string;
  name: string;
  updatedAt: number;
  createdAt: number;
  services: number;
  last: { at: number; kind: string; title: string } | null;
}
export type HistoryKind = "simulation" | "deploy" | "trace" | "load" | "fault" | "review";
export interface HistoryEntry {
  at: number;
  kind: HistoryKind;
  title: string;
  summary: Record<string, unknown>;
}
async function sendJson<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j as T;
}
export const me = () => getJson<{ alias: string; local: boolean; admin: boolean }>("/api/me");
export const listDesigns = () => getJson<{ designs: DesignSummary[] }>("/api/designs");
export const getDesign = (id: string) => getJson<{ id: string; name: string; graph: Graph; updatedAt: number }>(`/api/designs/${id}`);
export const createDesign = (name: string, graph: Graph) => sendJson<{ id: string; updatedAt: number }>("POST", "/api/designs", { name, graph });
export const saveDesign = (id: string, name: string, graph: Graph) => sendJson<{ id: string; updatedAt: number }>("PUT", `/api/designs/${id}`, { name, graph });
export const deleteDesign = (id: string) => sendJson<{ ok: boolean }>("DELETE", `/api/designs/${id}`);
export const designHistory = (id: string) => getJson<{ history: HistoryEntry[] }>(`/api/designs/${id}/history`);
export const addHistory = (id: string, e: { kind: HistoryKind; title: string; summary?: Record<string, unknown> }) => sendJson<HistoryEntry>("POST", `/api/designs/${id}/history`, e);
export const getAccess = () => getJson<{ users: string[]; admins: string[] }>("/api/admin/access");
export const setAccess = (users: string[]) => sendJson<{ users: string[]; admins: string[]; added: string[]; removed: string[] }>("PUT", "/api/admin/access", { users });
