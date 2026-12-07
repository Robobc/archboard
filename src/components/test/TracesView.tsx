import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import * as api from "../../api";
import { fmtMs } from "../format";

const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

function outcome(t: api.Trace) {
  if (t.fault) return "Fault";
  if (t.throttle) return "Throttled";
  if (t.error) return "Error";
  return "OK";
}

export function TracesView({ stack, active, since }: { stack: string; active: boolean; since: number }) {
  const [traces, setTraces] = useState<api.Trace[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.testTraces(stack, since);
      setTraces(r.traces);
      setError(null);
    } catch (e) {
      const msg = (e as Error).message;
      if (!/No deployed stack/.test(msg)) setError(msg);
    }
  }, [stack, since]);

  useEffect(() => {
    if (!active) return;
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [active, load]);

  const current = traces?.find((t) => t.id === sel) ?? traces?.[0] ?? null;

  return (
    <div className="test-traces">
      <div className="test-form">
        <span className="test-note">X-Ray traces from the stack’s functions, newest first. The emulator records Lambda segments; other services appear in the load test and logs.</span>
        <div className="dock-spacer" />
        <button type="button" className="btn btn-quiet btn-icon" onClick={load} aria-label="Refresh traces">
          <RotateCcw size={14} aria-hidden="true" />
        </button>
      </div>
      {error && <p className="test-error" role="alert">{error}</p>}
      {traces === null ? (
        <div className="skeleton-rows" aria-label="Loading traces">
          {Array.from({ length: 4 }, (_, i) => <div key={i} className="skeleton-row" />)}
        </div>
      ) : traces.length === 0 ? (
        <div className="dock-empty">
          <h3>No traces yet</h3>
          <p>Functions deploy with active tracing. Run a load test, then come back: each invocation leaves a trace.</p>
        </div>
      ) : (
        <div className="trace-body">
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Entry</th>
                  <th scope="col">Result</th>
                  <th scope="col" className="r">Duration</th>
                </tr>
              </thead>
              <tbody>
                {traces.map((t) => (
                  <tr key={t.id} onClick={() => setSel(t.id)} className={`${current?.id === t.id ? "is-sel" : ""} ${t.fault || t.error || t.throttle ? "is-bad" : ""}`} aria-selected={current?.id === t.id}>
                    <td className="num">{TIME.format(t.start)}</td>
                    <th scope="row">
                      <button type="button" className="row-btn" onClick={() => setSel(t.id)}>
                        {t.entry.replace(/^ab-[a-z0-9]+-/, "")}
                      </button>
                    </th>
                    <td>{outcome(t)}</td>
                    <td className="r num">{fmtMs(t.duration)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {current && (
            <figure className="waterfall" aria-label={`Trace ${current.id}`}>
              <figcaption className="chart-head">
                <span className="chart-title">Trace {current.id}</span>
                <span className="num">{fmtMs(current.duration)}</span>
              </figcaption>
              <ol className="wf-rows">
                {current.segments.map((s) => {
                  const total = Math.max(current.duration, 0.001);
                  const depth = s.parent ? 1 : 0;
                  return (
                    <li key={s.id} className={`wf-row ${s.fault || s.error ? "is-bad" : ""}`}>
                      <span className="wf-name" style={{ paddingLeft: `calc(${depth} * var(--space-md))` }}>
                        {s.name.replace(/^ab-[a-z0-9]+-/, "")}
                        <span className="wf-origin">{s.origin.replace("AWS::", "")}</span>
                      </span>
                      <span className="wf-track">
                        <span className="wf-bar" style={{ left: `${(s.offset / total) * 100}%`, width: `max(2px, ${(s.ms / total) * 100}%)` }} />
                      </span>
                      <span className="wf-ms num">{fmtMs(s.ms)}</span>
                      {s.cause && <span className="wf-cause">{s.cause}</span>}
                    </li>
                  );
                })}
              </ol>
            </figure>
          )}
        </div>
      )}
    </div>
  );
}
