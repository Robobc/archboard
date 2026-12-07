import { Play, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as api from "../../api";
import { record } from "../../state/account";
import { Chart } from "../Chart";
import { fmtMs, fmtNum } from "../format";

const KIND_LABEL: Record<string, string> = {
  apigw: "HTTPS request",
  alb: "HTTP request",
  appsync: "GraphQL query",
  "agentcore-gateway": "MCP tool call",
  lambda: "Invoke",
  sqs: "SendMessage",
  sns: "Publish",
  eventbridge: "PutEvents",
  s3: "PutObject",
  kinesis: "PutRecord",
  firehose: "PutRecord",
  dynamodb: "PutItem",
};

export function LoadTest({ stack, entries, onRunning }: { stack: string; entries: api.LoadEntry[]; onRunning: (nodeId: string | null) => void }) {
  const [nodeId, setNodeId] = useState(entries[0]?.nodeId ?? "");
  const [rps, setRps] = useState(50);
  const [seconds, setSeconds] = useState(20);
  const [payload, setPayload] = useState('{"order":"A-17"}');
  const [failPct, setFailPct] = useState(0);
  const [sleepMs, setSleepMs] = useState(0);
  const [buckets, setBuckets] = useState<api.LoadBucket[]>([]);
  const [done, setDone] = useState<api.LoadDone | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!entries.some((e) => e.nodeId === nodeId)) setNodeId(entries[0]?.nodeId ?? "");
  }, [entries, nodeId]);
  useEffect(() => () => abortRef.current?.(), []);

  const start = () => {
    setBuckets([]);
    setDone(null);
    setError(null);
    setRunning(true);
    onRunning(nodeId);
    const run = api.streamAbortable<api.LoadBucket | api.LoadDone | { type: "start" | "error"; message?: string }>(
      "/api/test/load",
      { stack, nodeId, rps, seconds, payload, failShare: failPct / 100, sleepMs },
      (e) => {
        if (e.type === "bucket") setBuckets((b) => [...b, e as api.LoadBucket]);
        if (e.type === "done") {
          const d = e as api.LoadDone;
          setDone(d);
          const t = d.totals;
          record("load", `${rps} req/s for ${seconds} s: ${t.sent ? ((t.ok / t.sent) * 100).toFixed(1) : 0}% ok, ${t.throttled} throttled, ${t.server} 5xx`, { rps, seconds, totals: t, achievedRps: d.achievedRps });
        }
        if (e.type === "error") setError((e as { message?: string }).message ?? "Load test failed");
      },
    );
    abortRef.current = run.abort;
    run.done
      .catch((e) => setError((e as Error).message))
      .finally(() => {
        setRunning(false);
        onRunning(null);
        abortRef.current = null;
      });
  };

  const totals = done?.totals ?? buckets.reduce(
    (a, b) => ({ sent: a.sent + b.sent, ok: a.ok + b.ok, throttled: a.throttled + b.throttled, server: a.server + b.server, client: a.client + b.client, network: a.network + b.network, skipped: a.skipped + b.skipped, busy: (a.busy ?? 0) + (b.busy ?? 0) }),
    { sent: 0, ok: 0, throttled: 0, server: 0, client: 0, network: 0, skipped: 0, busy: 0 },
  );
  const last = buckets.length ? buckets.slice(-Math.min(5, buckets.length)) : [];
  const p50 = last.length ? Math.max(...last.map((b) => b.p50)) : 0;
  const p99 = buckets.length ? Math.max(...buckets.map((b) => b.p99)) : 0;
  const achieved = buckets.length ? totals.sent / buckets.length : 0;
  const entry = entries.find((e) => e.nodeId === nodeId);
  const xs = buckets.map((b) => b.t);

  if (!entries.length) return <div className="dock-empty"><h3>No entry point to load</h3><p>Deploy a design with an API, load balancer, gateway, queue, topic, bus, stream, bucket, table or function.</p></div>;

  return (
    <div className="test-load">
      <form
        className="test-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (running) abortRef.current?.();
          else start();
        }}
      >
        <label className="inline-field">
          <span>Entry</span>
          <select name="entry" value={nodeId} onChange={(e) => setNodeId(e.target.value)} disabled={running}>
            {entries.map((en) => (
              <option key={en.nodeId} value={en.nodeId}>
                {en.name}: {KIND_LABEL[en.kind] ?? en.kind}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>Rate</span>
          <input type="number" name="rps" inputMode="numeric" min={1} max={1000} value={rps} disabled={running} onChange={(e) => Number.isFinite(e.target.valueAsNumber) && setRps(e.target.valueAsNumber)} />
          <span className="unit">req/s</span>
        </label>
        <label className="inline-field">
          <span>For</span>
          <input type="number" name="seconds" inputMode="numeric" min={1} max={300} value={seconds} disabled={running} onChange={(e) => Number.isFinite(e.target.valueAsNumber) && setSeconds(e.target.valueAsNumber)} />
          <span className="unit">s</span>
        </label>
        <label className="inline-field grow">
          <span>Payload</span>
          <input type="text" name="payload" autoComplete="off" spellCheck={false} value={payload} disabled={running} onChange={(e) => setPayload(e.target.value)} />
        </label>
        <label className="inline-field" title="Share of requests that make the generated handlers throw">
          <span>Fail</span>
          <input type="number" name="fail" inputMode="numeric" min={0} max={100} value={failPct} disabled={running} onChange={(e) => Number.isFinite(e.target.valueAsNumber) && setFailPct(e.target.valueAsNumber)} />
          <span className="unit">%</span>
        </label>
        <label className="inline-field" title="Extra time each generated handler waits, to fill concurrency">
          <span>Handler delay</span>
          <input type="number" name="sleep" inputMode="numeric" min={0} max={60000} step={50} value={sleepMs} disabled={running} onChange={(e) => Number.isFinite(e.target.valueAsNumber) && setSleepMs(e.target.valueAsNumber)} />
          <span className="unit">ms</span>
        </label>
        <button type="submit" className={`btn ${running ? "btn-outline" : "btn-primary"}`} disabled={!nodeId}>
          {running ? <Square size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
          {running ? "Stop" : "Start load"}
        </button>
      </form>
      {error && <p className="test-error" role="alert">{error}</p>}
      {!buckets.length && !running ? (
        <div className="dock-empty">
          <h3>Send real traffic through the deployed stack</h3>
          <p>
            Requests go to {entry?.name ?? "the entry point"} in the emulator and through everything it triggers. Status codes, throttles and errors are the emulator’s real
            answers. Latency is your machine’s, not AWS’s: use this for behaviour, and Simulate for scale.
          </p>
        </div>
      ) : (
        <div className="test-body">
          <dl className="stats">
            <div><dt>Sent</dt><dd className="num">{fmtNum(totals.sent)}</dd></div>
            <div><dt>2xx</dt><dd className="num">{fmtNum(totals.ok)}</dd></div>
            <div><dt>Throttled</dt><dd className={`num ${totals.throttled ? "is-bad" : ""}`}>{fmtNum(totals.throttled)}</dd></div>
            <div><dt>5xx</dt><dd className={`num ${totals.server ? "is-bad" : ""}`}>{fmtNum(totals.server)}</dd></div>
            <div><dt>Other errors</dt><dd className={`num ${totals.client + totals.network ? "is-bad" : ""}`}>{fmtNum(totals.client + totals.network)}</dd></div>
            <div><dt>Achieved</dt><dd className="num">{fmtNum(achieved)} req/s</dd></div>
            <div><dt>p50 now</dt><dd className="num">{fmtMs(p50)}</dd></div>
            <div><dt>Worst p99</dt><dd className="num">{fmtMs(p99)}</dd></div>
          </dl>
          <div className="charts">
            <Chart
              title="Requests per second"
              xs={xs}
              fmtX={(s) => `${s} s`}
              fmtY={(v) => fmtNum(v)}
              height={110}
              series={[
                { key: "sent", label: "Sent", kind: "dashed", values: buckets.map((b) => b.sent) },
                { key: "ok", label: "2xx", kind: "line", values: buckets.map((b) => b.ok) },
                { key: "bad", label: "Throttled or failed", kind: "band", values: buckets.map((b) => b.ok), tip: buckets.map((b) => b.sent - b.ok) },
              ]}
            />
            <Chart
              title="Latency, measured locally"
              xs={xs}
              fmtX={(s) => `${s} s`}
              fmtY={(v) => fmtMs(v)}
              height={110}
              series={[
                { key: "p99", label: "p99", kind: "line", values: buckets.map((b) => b.p99) },
                { key: "p50", label: "p50", kind: "dashed", values: buckets.map((b) => b.p50) },
              ]}
            />
          </div>
          <div className="table-wrap">
            {done?.errors.length ? (
              <table className="tbl">
                <thead>
                  <tr>
                    <th scope="col">Response</th>
                    <th scope="col" className="r">Count</th>
                  </tr>
                </thead>
                <tbody>
                  {done.errors.map((er) => (
                    <tr key={er.message} className="is-bad">
                      <td className="log-detail">{er.message}</td>
                      <td className="r num">{fmtNum(er.count)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="test-note">{running ? "Running. Error responses are grouped here when the run ends." : done?.aborted ? "Stopped early." : "Every response was a 2xx."}</p>
            )}
            {totals.skipped > 0 && (
              <p className="test-note">
                {fmtNum(totals.skipped)} requests held back:{" "}
                {done?.inFlightCap && done.inFlightCap < 100
                  ? `the AWS Emulator serves at most 16 HTTP requests at once, so Archboard keeps ${done.inFlightCap} in flight. That caps this machine at about ${fmtNum(Math.round(done.achievedRps ?? 0))} req/s; it says nothing about AWS, where the API's own throttle applies.`
                  : "256 were already in flight. The stack answers slower than the rate."}
              </p>
            )}
            {(totals.busy ?? 0) > 0 && <p className="test-note">{fmtNum(totals.busy ?? 0)} answered by the emulator as busy (its own limit, not your design), so they are not counted as 5xx.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
