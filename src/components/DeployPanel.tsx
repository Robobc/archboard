import { Check, Eraser, LoaderCircle, Minus, Power, Radar, Rocket, X } from "lucide-react";
import { useEffect, useState } from "react";
import * as api from "../api";
import type { EmulatorStatus, StepStatus } from "../api";
import type { Graph } from "../model/types";
import { FaultsView } from "./test/FaultsView";
import { LoadTest } from "./test/LoadTest";
import { LogsView } from "./test/LogsView";
import { MetricsView } from "./test/MetricsView";
import { TracesView } from "./test/TracesView";

type View = "build" | "load" | "logs" | "traces" | "metrics" | "faults";
const VIEWS: { id: View; label: string }[] = [
  { id: "build", label: "Build log" },
  { id: "load", label: "Load test" },
  { id: "logs", label: "Logs" },
  { id: "traces", label: "Traces" },
  { id: "metrics", label: "Metrics" },
  { id: "faults", label: "Fault tests" },
];

export interface LogRow {
  id: number;
  phase: "deploy" | "trace" | "teardown";
  target: string;
  action: string;
  status: StepStatus;
  detail?: string;
  ms?: number;
  nodeId?: string;
}

interface Props {
  emu: EmulatorStatus | null;
  emuError: string | null;
  busy: null | "start" | "deploy" | "trace" | "teardown";
  stack: string | null;
  log: LogRow[];
  summary: string | null;
  onStart: () => void;
  onDeploy: () => void;
  onTrace: () => void;
  onTeardown: () => void;
  onSelect: (id: string) => void;
  graph: Graph;
  deployedAt: number | null;
  onLoadTarget: (nodeId: string | null) => void;
}

const STATUS_TEXT: Record<StepStatus, string> = { run: "Running", ok: "Done", pass: "Passed", fail: "Failed", model: "Modelled", warn: "Check" };

function StatusCell({ s }: { s: StepStatus }) {
  const Icon = s === "run" ? LoaderCircle : s === "fail" ? X : s === "model" || s === "warn" ? Minus : Check;
  return (
    <span className={`log-status is-${s}`}>
      <Icon size={14} strokeWidth={2} aria-hidden="true" className={s === "run" ? "spin" : undefined} />
      {STATUS_TEXT[s]}
    </span>
  );
}

export function DeployPanel({ emu, emuError, busy, stack, log, summary, onStart, onDeploy, onTrace, onTeardown, onSelect, graph, deployedAt, onLoadTarget }: Props) {
  const running = Boolean(emu?.running);
  const [view, setView] = useState<View>("build");
  const [entries, setEntries] = useState<api.LoadEntry[]>([]);
  useEffect(() => {
    if (!stack || busy === "deploy") {
      setEntries([]);
      if (!stack) setView("build");
      return;
    }
    api.testEntries(stack).then((r) => setEntries(r.entries)).catch(() => setEntries([]));
  }, [stack, busy]);
  const since = deployedAt ?? Date.now();
  return (
    <section className="dock" aria-label="Deploy to AWS Emulator">
      <div className="dock-bar">
        <div className="emu-state">
          <span className={`emu-mark ${running ? "is-up" : "is-down"}`} aria-hidden="true">
            {running ? <Check size={14} strokeWidth={2} /> : <X size={14} strokeWidth={2} />}
          </span>
          {emu === null && !emuError ? (
            <span>Checking the emulator</span>
          ) : running ? (
            <span>
              AWS Emulator on <span className="num">{emu!.endpoint.replace("https://", "")}</span>, {emu!.region}
            </span>
          ) : (
            <span>{emuError ?? (emu?.installed ? "AWS Emulator is stopped" : "AWS Emulator is not installed")}</span>
          )}
          {!running && emu?.installed && (
            <button type="button" className="btn btn-outline btn-sm" onClick={onStart} disabled={busy === "start"}>
              {busy === "start" ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Power size={14} aria-hidden="true" />}
              Start on loopback
            </button>
          )}
        </div>
        <div className="dock-spacer" />
        {summary && <span className="deploy-summary">{summary}</span>}
        {stack && (
          <>
            <button type="button" className="btn btn-quiet" onClick={onTeardown} disabled={!!busy || !running}>
              {busy === "teardown" ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Eraser size={16} aria-hidden="true" />}
              Tear down
            </button>
            <button type="button" className="btn btn-outline" onClick={onTrace} disabled={!!busy || !running}>
              {busy === "trace" ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Radar size={16} aria-hidden="true" />}
              Live trace
            </button>
          </>
        )}
        <button type="button" className="btn btn-primary" onClick={onDeploy} disabled={!!busy || !running}>
          {busy === "deploy" ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Rocket size={16} aria-hidden="true" />}
          {stack ? "Redeploy" : "Deploy to emulator"}
        </button>
      </div>
      <div className="tabs dock-tabs" role="tablist" aria-label="Deploy views">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            role="tab"
            aria-selected={view === v.id}
            className="tab"
            disabled={v.id !== "build" && !stack}
            title={v.id !== "build" && !stack ? "Deploy first" : undefined}
            onClick={() => setView(v.id)}
          >
            {v.label}
          </button>
        ))}
      </div>
      <div className="dock-view" hidden={view !== "build"}>
        {log.length === 0 ? (
          <div className="dock-empty">
            <h3>Build it for real, locally</h3>
            <p>
              Deploy creates every resource and wire through the AWS Emulator’s APIs, so invalid configurations fail with the same errors AWS returns. Then load-test it, read its
              logs, traces and metrics, and run fault tests. Nothing reaches your AWS account.
            </p>
          </div>
        ) : (
          <div className="table-wrap log-wrap">
            <table className="tbl log">
              <thead>
                <tr>
                  <th scope="col">Status</th>
                  <th scope="col">Resource</th>
                  <th scope="col">Call</th>
                  <th scope="col">Result</th>
                  <th scope="col" className="r">Time</th>
                </tr>
              </thead>
              <tbody>
                {log.map((r) => (
                  <tr key={r.id} className={`ph-${r.phase} is-${r.status}`}>
                    <td>
                      <StatusCell s={r.status} />
                    </td>
                    <th scope="row">
                      {r.nodeId ? (
                        <button type="button" className="row-btn" onClick={() => onSelect(r.nodeId!)}>
                          {r.target}
                        </button>
                      ) : (
                        r.target
                      )}
                    </th>
                    <td className="log-action">{r.action}</td>
                    <td className="log-detail">{r.detail}</td>
                    <td className="r num">{r.ms !== undefined ? `${r.ms} ms` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {stack && (
        <>
          <div className="dock-view" hidden={view !== "load"}>
            <LoadTest stack={stack} entries={entries} onRunning={onLoadTarget} />
          </div>
          <div className="dock-view" hidden={view !== "logs"}>
            <LogsView stack={stack} active={view === "logs"} since={since} onSelect={onSelect} />
          </div>
          <div className="dock-view" hidden={view !== "traces"}>
            <TracesView stack={stack} active={view === "traces"} since={since} />
          </div>
          <div className="dock-view" hidden={view !== "metrics"}>
            <MetricsView stack={stack} active={view === "metrics"} since={since - 60000} onSelect={onSelect} />
          </div>
          <div className="dock-view" hidden={view !== "faults"}>
            <FaultsView stack={stack} entries={entries} graph={graph} />
          </div>
        </>
      )}
    </section>
  );
}
