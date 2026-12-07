import { Check, LoaderCircle, Minus, Play, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "../../api";
import { record } from "../../state/account";
import type { Graph } from "../../model/types";

interface Scenario {
  id: "poison" | "burst" | "errors";
  name: string;
  what: string;
  kinds: string[];
}

const SCENARIOS: Scenario[] = [
  { id: "poison", name: "Poison message", what: "Sends one message the consumer always rejects, plus nine good ones. Passes when the bad one lands in the DLQ and the rest are processed.", kinds: ["sqs"] },
  { id: "burst", name: "Concurrency burst", what: "Starts 20 more invocations than the function’s cap, each holding 1.5 s. Shows what callers see when concurrency runs out.", kinds: ["lambda"] },
  { id: "errors", name: "Error propagation", what: "Sends 20 requests that make the handler throw. Shows the status callers get and leaves stack traces in Logs.", kinds: ["apigw", "alb", "lambda", "agentcore-gateway"] },
];

function FaultLog({ events }: { events: api.FaultEvent[] }) {
  const ref = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [events.length]);
  return (
    <ol className="fault-log" aria-live="polite" ref={ref}>
      {events
        .filter((e) => e.type === "event")
        .map((e, i) => (
          <li key={i} className={`fl-${e.status}`}>
            {e.text}
          </li>
        ))}
    </ol>
  );
}

export function FaultsView({ stack, entries, graph }: { stack: string; entries: api.LoadEntry[]; graph: Graph }) {
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [runs, setRuns] = useState<Record<string, { events: api.FaultEvent[]; running: boolean }>>({});

  const options = useMemo(() => {
    const m: Record<string, api.LoadEntry[]> = {};
    for (const s of SCENARIOS) {
      let list = entries.filter((e) => s.kinds.includes(e.kind));
      if (s.id === "poison") list = list.filter((e) => graph.edges.some((ed) => ed.source === e.nodeId && graph.nodes.find((n) => n.id === ed.target)?.data.service === "lambda"));
      m[s.id] = list;
    }
    return m;
  }, [entries, graph]);

  const run = (s: Scenario) => {
    const nodeId = targets[s.id] ?? options[s.id][0]?.nodeId;
    if (!nodeId) return;
    setRuns((r) => ({ ...r, [s.id]: { events: [], running: true } }));
    const h = api.streamAbortable<api.FaultEvent>("/api/test/fault", { stack, scenario: s.id, nodeId }, (e) => {
      setRuns((r) => ({ ...r, [s.id]: { ...r[s.id], events: [...(r[s.id]?.events ?? []), e] } }));
      if (e.type === "verdict") record("fault", `${s.name}: ${e.status}`, { scenario: s.id, status: e.status, text: e.text });
    });
    h.done
      .catch((e) => setRuns((r) => ({ ...r, [s.id]: { ...r[s.id], events: [...(r[s.id]?.events ?? []), { type: "error", message: (e as Error).message }] } })))
      .finally(() => setRuns((r) => ({ ...r, [s.id]: { ...r[s.id], running: false } })));
  };

  return (
    <div className="faults">
      {SCENARIOS.map((s) => {
        const list = options[s.id];
        const st = runs[s.id];
        const verdict = st?.events.find((e) => e.type === "verdict");
        const err = st?.events.find((e) => e.type === "error");
        return (
          <section key={s.id} className="fault">
            <div className="fault-head">
              <h3 className="fault-name">{s.name}</h3>
              <p className="fault-what">{s.what}</p>
            </div>
            <div className="fault-run">
              {list.length ? (
                <>
                  <label className="inline-field">
                    <span className="visually-hidden">Target for {s.name}</span>
                    <select name={`target-${s.id}`} value={targets[s.id] ?? list[0].nodeId} onChange={(e) => setTargets((t) => ({ ...t, [s.id]: e.target.value }))} disabled={st?.running}>
                      {list.map((e) => (
                        <option key={e.nodeId} value={e.nodeId}>
                          {e.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button type="button" className="btn btn-outline" onClick={() => run(s)} disabled={st?.running}>
                    {st?.running ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                    {st?.running ? "Running" : "Run"}
                  </button>
                </>
              ) : (
                <p className="test-note">{s.id === "poison" ? "Needs an SQS queue consumed by a Lambda function." : s.id === "burst" ? "Needs a Lambda function." : "Needs an API, load balancer, gateway or function."}</p>
              )}
            </div>
            {st && <FaultLog events={st.events} />}
            {(verdict || err) && (
              <p className={`verdict is-${err ? "fail" : verdict!.status}`} role="status">
                {err ? <X size={14} aria-hidden="true" /> : verdict!.status === "pass" ? <Check size={14} aria-hidden="true" /> : verdict!.status === "fail" ? <X size={14} aria-hidden="true" /> : <Minus size={14} aria-hidden="true" />}
                {err ? err.message : verdict!.text}
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}
