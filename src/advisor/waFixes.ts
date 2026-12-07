// Turns Well-Architected review findings into Advisor findings with one-click fixes.
// The model proposes fixes in a small vocabulary (change catalog fields, add a catalog service before a node or on a
// connection). Every proposal is checked here against the current graph and the catalog before it gets a button.
import type { WaFinding, WaFixPlan, WaJob } from "../api";
import { SERVICES, def } from "../model/catalog";
import { insertBefore, insertBetween, setConfig } from "../model/graph";
import type { Config, Graph, Pillar } from "../model/types";
import type { Finding } from "./rules";

const norm = (p?: string) => (p ?? "").toLowerCase().replace(/[^a-z]/g, "");
const PILLAR: Record<string, Pillar> = {
  operationalexcellence: "Operations",
  security: "Security",
  reliability: "Reliability",
  performanceefficiency: "Performance",
  costoptimization: "Cost",
  sustainability: "Sustainability",
};
const SEVERITY: Record<string, Finding["severity"]> = { Critical: "high", High: "high", Medium: "medium", Low: "low" };

/** What the model may change: every node's editable fields with their allowed values, the connections, and the services it can add. */
export function fixSpace(g: Graph) {
  return {
    nodes: g.nodes.map((n) => ({
      id: n.id,
      name: n.data.name,
      service: n.data.service,
      fields: def(n.data.service).fields.map((f) => ({
        key: f.key,
        label: f.label,
        kind: f.kind,
        ...(f.options ? { options: f.options.map((o) => o.value) } : {}),
        ...(f.min !== undefined ? { min: f.min } : {}),
        ...(f.max !== undefined ? { max: f.max } : {}),
        current: n.data.config[f.key] ?? null,
      })),
    })),
    connections: g.edges.map((e) => ({ id: e.id, from: e.source, to: e.target })),
    addable: SERVICES.filter((s) => !s.source).map((s) => ({ type: s.type, label: s.label })),
  };
}

function coerce(kind: string, v: unknown): string | number | boolean | null {
  if (kind === "toggle") return typeof v === "boolean" ? v : v === "true" ? true : v === "false" ? false : null;
  if (kind === "number") return typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null;
  return typeof v === "string" ? v : v == null ? null : String(v);
}

/** A checked, applicable fix, or null when the proposal does not fit the current design. */
export function checkFix(g: Graph, plan: WaFixPlan | undefined): Finding["fix"] | undefined {
  if (!plan || typeof plan !== "object") return undefined;
  const label = String(plan.label ?? "").slice(0, 60) || "Apply fix";
  if (plan.op === "set") {
    const n = g.nodes.find((x) => x.id === plan.nodeId);
    if (!n || !plan.changes || typeof plan.changes !== "object") return undefined;
    const fields = new Map(def(n.data.service).fields.map((f) => [f.key, f]));
    const patch: Config = {};
    for (const [k, raw] of Object.entries(plan.changes)) {
      const f = fields.get(k);
      if (!f) return undefined;
      const v = coerce(f.kind, raw);
      if (v === null) return undefined;
      if (f.kind === "select" && !f.options?.some((o) => o.value === v)) return undefined;
      if (f.kind === "number" && ((f.min !== undefined && (v as number) < f.min) || (f.max !== undefined && (v as number) > f.max))) return undefined;
      patch[k] = v;
    }
    if (!Object.keys(patch).length || Object.entries(patch).every(([k, v]) => n.data.config[k] === v)) return undefined;
    return { label, apply: (x) => setConfig(x, n.id, patch) };
  }
  const svc = SERVICES.find((s) => s.type === plan.service && !s.source);
  if (!svc) return undefined;
  const name = String(plan.name ?? svc.label).slice(0, 40);
  if (plan.op === "insert_before") {
    if (!g.nodes.some((x) => x.id === plan.nodeId)) return undefined;
    return { label, apply: (x) => insertBefore(x, plan.nodeId!, svc.type, name) };
  }
  if (plan.op === "insert_between") {
    if (!g.edges.some((e) => e.id === plan.edgeId)) return undefined;
    return { label, apply: (x) => insertBetween(x, plan.edgeId!, svc.type, name) };
  }
  return undefined;
}

/** True when the proposed change is already in the design, so the finding is resolved. */
function resolved(g: Graph, plan: WaFixPlan | undefined): boolean {
  if (!plan?.op) return false;
  if (plan.op === "set") {
    const n = g.nodes.find((x) => x.id === plan.nodeId);
    if (!n || !plan.changes) return false;
    const fields = new Map(def(n.data.service).fields.map((f) => [f.key, f]));
    return Object.entries(plan.changes).every(([k, v]) => fields.has(k) && n.data.config[k] === coerce(fields.get(k)!.kind, v));
  }
  if (plan.op === "insert_before") {
    return g.edges.some((e) => e.target === plan.nodeId && g.nodes.find((n) => n.id === e.source)?.data.service === plan.service);
  }
  if (plan.op === "insert_between") {
    // insertBetween replaces the connection with two through the new service.
    return !g.edges.some((e) => e.id === plan.edgeId) && g.nodes.some((n) => n.data.service === plan.service);
  }
  return false;
}

export interface WaMerge {
  /** Review findings that are not the same issue as a built-in check. */
  findings: Finding[];
  /** BP IDs from review findings that duplicate a built-in check, keyed by the check's id. */
  onRules: Map<string, string[]>;
  /** The review refers to services that are no longer in the design. */
  stale: boolean;
}

/** Merges a finished review into the Advisor: duplicates of built-in checks add their BP IDs to the check. */
export function mergeReview(job: WaJob | null, g: Graph, rules: Finding[]): WaMerge {
  const onRules = new Map<string, string[]>();
  const out: Finding[] = [];
  if (!job || job.state !== "done") return { findings: out, onRules, stale: false };
  const ids = new Set(g.nodes.map((n) => n.id));
  const stale = (job.result?.findings ?? []).some((f) => f.fix_plan?.nodeId && !ids.has(f.fix_plan.nodeId));
  const nodeName = (text: string) => g.nodes.filter((n) => n.data.name.length > 2 && text.toLowerCase().includes(n.data.name.toLowerCase())).map((n) => n.id);
  (job.result?.findings ?? []).forEach((f: WaFinding, i) => {
    const pillar = PILLAR[norm(f.pillar)] ?? "Operations";
    const text = [f.title, f.description, f.impact, f.recommendation, ...(f.evidence ?? []).map((e) => e.note ?? "")].join(" ");
    const nodeIds = [...new Set([...(f.fix_plan?.nodeId ? [f.fix_plan.nodeId] : []), ...nodeName(text)])].filter((id) => g.nodes.some((n) => n.id === id));
    const bpIds = f.bp_ids ?? [];
    // The fix step names the built-in check a finding duplicates; design-wide checks have no services to compare.
    const twin = f.fix_plan?.matchesCheck ? rules.find((r) => r.title === f.fix_plan!.matchesCheck) : undefined;
    if (twin) {
      onRules.set(twin.id, [...new Set([...(onRules.get(twin.id) ?? []), ...bpIds])]);
      return;
    }
    if (resolved(g, f.fix_plan)) return; // its remediation is already in the design
    out.push({
      id: `wa-${job.id}-${i}`,
      pillar,
      severity: SEVERITY[f.severity] ?? "low",
      title: f.title,
      detail: [f.description, f.recommendation && `Change: ${f.recommendation}`].filter(Boolean).join(" "),
      nodeIds,
      fix: checkFix(g, f.fix_plan),
      source: "wa",
      bpIds,
      unverifiedBpIds: f.unverified_bp_ids ?? [],
      quadrant: f.quadrant,
    });
  });
  return { findings: out, onRules, stale };
}
