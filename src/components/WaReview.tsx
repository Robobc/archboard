import { ChevronDown, ChevronUp, Download, FileText, Play, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as api from "../api";
import { fixSpace } from "../advisor/waFixes";
import { record } from "../state/account";
import type { Finding } from "../advisor/rules";
import type { Graph } from "../model/types";
import type { SimResult } from "../sim/engine";

const WA_PILLARS = ["Operational Excellence", "Security", "Reliability", "Performance Efficiency", "Cost Optimization", "Sustainability"];
const JOB_KEY = "archboard.waJob";

const elapsed = (j: api.WaJob) => {
  const s = Math.round(((j.endedAt ?? Date.now()) - j.startedAt) / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
};

/** Runs AWS's Well-Architected review skill; its findings join the Advisor list. */
export function WaReview({ graph, sim, rules, job, onJob, added, stale }: {
  graph: Graph;
  sim: SimResult | null;
  rules: Finding[];
  job: api.WaJob | null;
  onJob: (j: api.WaJob | null) => void;
  /** How many Advisor entries came from the last review. */
  added: number;
  stale?: boolean;
}) {
  const [models, setModels] = useState<{ id: string; label: string }[]>([]);
  const [model, setModel] = useState("");
  const [mode, setMode] = useState<api.WaMode>("quick");
  const [pillars, setPillars] = useState<string[]>(["Reliability", "Security"]);
  const [criticality, setCriticality] = useState<"critical" | "high" | "standard" | "low">("standard");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [showReport, setShowReport] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    api.waModels().then((r) => { setModels(r.models); setModel((m) => m || r.models[0]?.id || ""); }).catch(() => {});
    const saved = localStorage.getItem(JOB_KEY);
    if (saved) api.waJob(saved).then(onJob).catch(() => localStorage.removeItem(JOB_KEY));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (job?.state !== "running") return;
    timer.current = window.setTimeout(() => {
      api.waJob(job.id).then((j) => {
        if (j.state === "done") record("review", `${j.mode} review: ${j.result?.findings?.length ?? 0} findings`, { jobId: j.id, mode: j.mode, model: j.model, findings: j.result?.findings?.length ?? 0 });
        onJob(j);
      }).catch((e) => setError((e as Error).message));
    }, 3000);
    return () => { if (timer.current) window.clearTimeout(timer.current); };
  }, [job, onJob]);

  const start = async () => {
    setError("");
    setShowReport(false);
    try {
      const j = await api.waStart({
        graph,
        sim: sim ? { settings: sim.settings, totals: sim.totals, nodes: sim.nodes } : null,
        rules: rules.map((f) => ({ title: f.title, pillar: f.pillar, severity: f.severity, nodeIds: f.nodeIds })),
        fixSpace: fixSpace(graph),
        mode,
        pillars: mode === "pillar-scoped" ? pillars : [],
        criticality,
        model,
      });
      localStorage.setItem(JOB_KEY, j.id);
      onJob(j);
      setOpen(false);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const download = () => {
    if (!job?.report) return;
    const url = URL.createObjectURL(new Blob([job.report], { type: "text/markdown" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `well-architected-review-${job.id}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const running = job?.state === "running";
  const label = (id: string) => models.find((m) => m.id === id)?.label ?? id;

  return (
    <section className="wa-bar" aria-label="Well-Architected review">
      <div className="wa-bar-head">
        <div className="wa-bar-text">
          <strong>Well-Architected review</strong>
          <span className="deep-meta">
            {running && `Running ${job!.mode} review: ${job!.docsRead} pages read, ${job!.steps} steps, ${elapsed(job!)}`}
            {!running && job?.state === "done" && `${job.mode} review added ${added} findings · ${label(job.model)} · ${elapsed(job)}`}
            {!running && (job?.state === "failed" || job?.state === "stopped") && (job.error ?? "The review did not finish.")}
            {!job && "Checks the design against the AWS Well-Architected Framework using AWS's review skill and the live documentation."}
          </span>
        </div>
        {running ? (
          <button type="button" className="btn btn-outline btn-sm" onClick={() => api.waStop(job!.id).catch(() => {})}><Square size={14} aria-hidden="true" /> Stop</button>
        ) : (
          <button type="button" className="btn btn-outline btn-sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />} {job ? "Run again" : "Run review"}
          </button>
        )}
      </div>

      {stale && !running && <p className="deep-note">The design changed since this review, so some of its fixes no longer apply. Run it again for current fixes.</p>}
      {running && <ol className="deep-log">{job!.log.slice(-3).map((l, i) => <li key={i}>{l.text}</li>)}</ol>}

      {open && !running && (
        <div className="wa-controls">
          <div className="seg" role="radiogroup" aria-label="Review mode">
            {([["quick", "Quick"], ["pillar-scoped", "Pillars"], ["full", "Full"]] as const).map(([m, l]) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} className={`chip ${mode === m ? "is-on" : ""}`} onClick={() => setMode(m)}>{l}</button>
            ))}
          </div>
          <p className="deep-meta">
            {mode === "quick" && "Question level, judged from the design. A few minutes."}
            {mode === "pillar-scoped" && "Reads every best-practice page of the chosen pillars. Tens of minutes."}
            {mode === "full" && "Reads every best-practice page in the framework (about 300). Over an hour."}
          </p>
          {mode === "pillar-scoped" && (
            <div className="adv-filters" role="group" aria-label="Pillars">
              {WA_PILLARS.map((p) => (
                <button key={p} type="button" aria-pressed={pillars.includes(p)} className={`chip ${pillars.includes(p) ? "is-on" : ""}`} onClick={() => setPillars((s) => (s.includes(p) ? s.filter((x) => x !== p) : [...s, p]))}>{p}</button>
              ))}
            </div>
          )}
          {models.length === 0 && (
            <p className="deep-note" role="status">
              The review needs a model. Set <code>ANTHROPIC_API_KEY</code>, <code>OPENAI_API_KEY</code>, or AWS credentials
              plus <code>ARCHBOARD_BEDROCK_MODELS</code>, then restart Archboard. Everything else works without one.
            </p>
          )}
          <div className="wa-row">
            <label className="wa-field"><span>Model</span>
              <select value={model} onChange={(e) => setModel(e.target.value)}>{models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select>
            </label>
            <label className="wa-field"><span>Business criticality</span>
              <select value={criticality} onChange={(e) => setCriticality(e.target.value as typeof criticality)}>{["critical", "high", "standard", "low"].map((c) => <option key={c} value={c}>{c}</option>)}</select>
            </label>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={start} disabled={!graph.nodes.length || !model || (mode === "pillar-scoped" && !pillars.length)}>
            <Play size={14} aria-hidden="true" /> Start {mode === "pillar-scoped" ? "pillar" : mode} review
          </button>
        </div>
      )}

      {error && <p className="deep-note is-error" role="alert">{error}</p>}

      {job?.state === "done" && job.report && (
        <div className="finding-actions">
          <button type="button" className="btn btn-quiet btn-sm" aria-expanded={showReport} onClick={() => setShowReport((v) => !v)}><FileText size={14} aria-hidden="true" /> {showReport ? "Hide report" : "Full report"}</button>
          <button type="button" className="btn btn-quiet btn-sm" onClick={download}><Download size={14} aria-hidden="true" /> Download .md</button>
        </div>
      )}
      {showReport && job?.report && <pre className="wa-report">{job.report}</pre>}
    </section>
  );
}
