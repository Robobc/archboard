import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import * as api from "../../api";

const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

export function LogsView({ stack, active, since, onSelect }: { stack: string; active: boolean; since: number; onSelect: (nodeId: string) => void }) {
  const [events, setEvents] = useState<api.LogEvent[] | null>(null);
  const [fns, setFns] = useState<{ nodeId: string; name: string }[]>([]);
  const [fn, setFn] = useState("all");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [platform, setPlatform] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.testLogs(stack, since);
      setEvents(r.events);
      setFns(r.functions);
      setError(null);
    } catch (e) {
      const msg = (e as Error).message;
      if (!/No deployed stack/.test(msg)) setError(msg);
    }
  }, [stack, since]);

  useEffect(() => {
    if (!active) return;
    load();
    const id = setInterval(load, 2500);
    return () => clearInterval(id);
  }, [active, load]);

  const shown = (events ?? []).filter(
    (e) => (fn === "all" || e.nodeId === fn) && (!errorsOnly || e.type === "ERROR") && (platform || !["START", "END", "INIT"].includes(e.type)),
  );
  const errorCount = (events ?? []).filter((e) => e.type === "ERROR").length;

  return (
    <div className="test-logs">
      <div className="test-form">
        <label className="inline-field">
          <span>Function</span>
          <select name="fn" value={fn} onChange={(e) => setFn(e.target.value)}>
            <option value="all">All functions</option>
            {fns.map((f) => (
              <option key={f.nodeId} value={f.nodeId}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="chip" aria-pressed={errorsOnly} aria-selected={errorsOnly} onClick={() => setErrorsOnly((v) => !v)}>
          Errors only <span className="num chip-n">{errorCount}</span>
        </button>
        <button type="button" className="chip" aria-pressed={platform} aria-selected={platform} onClick={() => setPlatform((v) => !v)}>
          Platform lines
        </button>
        <div className="dock-spacer" />
        <span className="test-note">CloudWatch Logs, refreshed every 2.5 s</span>
        <button type="button" className="btn btn-quiet btn-icon" onClick={load} aria-label="Refresh logs">
          <RotateCcw size={14} aria-hidden="true" />
        </button>
      </div>
      {error && <p className="test-error" role="alert">{error}</p>}
      {events === null ? (
        <div className="skeleton-rows" aria-label="Loading logs">
          {Array.from({ length: 5 }, (_, i) => <div key={i} className="skeleton-row" />)}
        </div>
      ) : shown.length === 0 ? (
        <div className="dock-empty">
          <h3>{fns.length ? "No log lines yet" : "No functions in this stack"}</h3>
          <p>{fns.length ? "Run a load test or a fault scenario. Every function’s console output, errors and REPORT lines appear here." : "Logs come from Lambda functions. Add one to the design and redeploy."}</p>
        </div>
      ) : (
        <div className="table-wrap log-wrap">
          <table className="tbl log">
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Function</th>
                <th scope="col">Type</th>
                <th scope="col">Message</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e) => (
                <tr key={e.id} className={e.type === "ERROR" ? "is-fail" : undefined}>
                  <td className="num">{TIME.format(e.at)}</td>
                  <th scope="row">
                    <button type="button" className="row-btn" onClick={() => onSelect(e.nodeId)}>
                      {e.fn.replace(/^ab-[a-z0-9]+-/, "")}
                    </button>
                  </th>
                  <td className="log-type">{e.type}</td>
                  <td className="log-detail log-mono">{e.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
