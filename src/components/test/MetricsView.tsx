import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import * as api from "../../api";
import { Chart } from "../Chart";
import { fmtMs, fmtNum } from "../format";

const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });

export function MetricsView({ stack, active, since, onSelect }: { stack: string; active: boolean; since: number; onSelect: (nodeId: string) => void }) {
  const [data, setData] = useState<api.MetricsResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.testMetrics(stack, since));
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

  const groups = useMemo(() => {
    const m = new Map<string, { nodeId: string; name: string; series: api.MetricSeries[] }>();
    for (const s of data?.series ?? []) {
      if (!m.has(s.nodeId)) m.set(s.nodeId, { nodeId: s.nodeId, name: s.name, series: [] });
      m.get(s.nodeId)!.series.push(s);
    }
    return [...m.values()];
  }, [data]);

  const fmt = (s: api.MetricSeries) => (v: number) => (s.unit === "ms" ? fmtMs(v) : s.unit === "s" ? `${fmtNum(v)} s` : fmtNum(v));

  return (
    <div className="test-metrics">
      <div className="test-form">
        <span className="test-note">CloudWatch metrics the emulator recorded since deploy, in {data?.period ?? 10} s periods.</span>
        <div className="dock-spacer" />
        {data?.queues.map((q) => (
          <span key={q.nodeId} className="queue-live num">
            {q.name}: {q.visible} waiting, {q.inFlight} in flight{q.dlq !== null ? `, DLQ ${q.dlq}` : ""}
          </span>
        ))}
        <button type="button" className="btn btn-quiet btn-icon" onClick={load} aria-label="Refresh metrics">
          <RotateCcw size={14} aria-hidden="true" />
        </button>
      </div>
      {error && <p className="test-error" role="alert">{error}</p>}
      {data === null ? (
        <div className="skeleton-rows" aria-label="Loading metrics">
          {Array.from({ length: 3 }, (_, i) => <div key={i} className="skeleton-row tall" />)}
        </div>
      ) : groups.length === 0 ? (
        <div className="dock-empty">
          <h3>No metrics for this stack</h3>
          <p>Metrics come from functions, queues, APIs, tables, topics, streams, load balancers and workflows.</p>
        </div>
      ) : (
        <div className="metric-scroll">
          {data.alarms.length > 0 && (
            <ul className="alarms">
              {data.alarms.map((a) => (
                <li key={a.name} className={`alarm st-${a.state.toLowerCase()}`} title={a.reason}>
                  <span className="alarm-state">{a.state === "ALARM" ? "In alarm" : a.state === "OK" ? "OK" : "No data"}</span> {a.name}
                </li>
              ))}
            </ul>
          )}
          {groups.map((g) => (
            <section key={g.nodeId} className="metric-group">
              <h3 className="metric-name">
                <button type="button" className="row-btn" onClick={() => onSelect(g.nodeId)}>
                  {g.name}
                </button>
              </h3>
              <div className="metric-charts">
                {g.series.map((s) => (
                  <Chart
                    key={s.id}
                    title={`${s.label}: ${fmt(s)(s.values.reduce((a, b) => (s.stat === "Sum" ? a + b : Math.max(a, b)), 0))}${s.stat === "Sum" ? " total" : " max"}`}
                    xs={data.xs}
                    fmtX={(t) => TIME.format(t * 1000)}
                    fmtY={fmt(s)}
                    height={84}
                    series={[{ key: s.id, label: s.label, kind: "line", values: s.values }]}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
