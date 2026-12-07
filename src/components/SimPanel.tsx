import { Pause, Play, RotateCcw } from "lucide-react";
import { useMemo } from "react";
import { def } from "../model/catalog";
import type { Graph } from "../model/types";
import type { Profile, RetryMode, SimResult, SimSettings } from "../sim/engine";
import { TICK_S } from "../sim/engine";
import { Chart } from "./Chart";
import { fmtClock, fmtMs, fmtNum, fmtPct, fmtUsd } from "./format";

interface Props {
  graph: Graph;
  settings: SimSettings;
  onSettings: (s: SimSettings) => void;
  result: SimResult | null;
  index: number;
  playing: boolean;
  onPlay: () => void;
  onRun: () => void;
  onSeek: (i: number) => void;
  onSelect: (id: string) => void;
  onClearFailed: () => void;
}

const PROFILES: { value: Profile; label: string; hint: string }[] = [
  { value: "steady", label: "Steady", hint: "Baseline load for the whole run" },
  { value: "ramp", label: "Ramp", hint: "Grows from a quarter of baseline to the peak" },
  { value: "spike", label: "Spike", hint: "Jumps to the peak for a fifth of the run" },
  { value: "wave", label: "Daily wave", hint: "Two full peaks, like a compressed day" },
];

export function SimPanel({ graph, settings, onSettings, result, index, playing, onPlay, onRun, onSeek, onSelect, onClearFailed }: Props) {
  const set = (patch: Partial<SimSettings>) => onSettings({ ...settings, ...patch });
  const xs = useMemo(() => result?.ticks.map((t) => t.t) ?? [], [result]);

  const rows = useMemo(() => {
    if (!result) return [];
    return graph.nodes
      .filter((n) => !def(n.data.service).source && !def(n.data.service).passive)
      .map((n) => ({ n, s: result.nodes[n.id] }))
      .filter((r) => r.s)
      .sort((a, b) => b.s.peakUtil - a.s.peakUtil);
  }, [graph, result]);

  const t = result?.totals;
  const bottleneck = t?.bottleneck ? graph.nodes.find((n) => n.id === t.bottleneck) : null;
  const tick = result?.ticks[index];

  return (
    <section className="dock" aria-label="Simulation">
      <div className="dock-bar">
        <div className="seg" role="radiogroup" aria-label="Load profile">
          {PROFILES.map((p) => (
            <button key={p.value} type="button" role="radio" aria-checked={settings.profile === p.value} className="seg-btn" title={p.hint} onClick={() => set({ profile: p.value })}>
              {p.label}
            </button>
          ))}
        </div>
        <label className="inline-field">
          <span>Peak</span>
          <input
            type="number"
            name="peak"
            inputMode="decimal"
            min={1}
            max={100}
            step={0.5}
            value={settings.peak}
            onChange={(e) => Number.isFinite(e.target.valueAsNumber) && set({ peak: Math.max(1, e.target.valueAsNumber) })}
          />
          <span className="unit">× baseline</span>
        </label>
        <label className="inline-field">
          <span>Duration</span>
          <select name="minutes" value={settings.minutes} onChange={(e) => set({ minutes: Number(e.target.value) })}>
            {[5, 10, 20, 30, 60].map((m) => (
              <option key={m} value={m}>
                {m} min
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>AZ outage</span>
          <select
            name="az"
            value={settings.azOutageAt === null ? "off" : String(settings.azOutageAt)}
            onChange={(e) => set({ azOutageAt: e.target.value === "off" ? null : Number(e.target.value) })}
          >
            <option value="off">None</option>
            {[0.25, 0.5, 0.75].map((f) => {
              const m = Math.round(settings.minutes * f * 10) / 10;
              return (
                <option key={f} value={m}>
                  At {m} min
                </option>
              );
            })}
          </select>
        </label>
        <label className="inline-field" title="How synchronous callers retry throttles and server errors">
          <span>Client retries</span>
          <select name="retries" value={settings.retries ?? "sdk"} onChange={(e) => set({ retries: e.target.value as RetryMode })}>
            <option value="sdk">AWS SDK standard</option>
            <option value="none">None</option>
            <option value="aggressive">Aggressive, no retry quota</option>
          </select>
        </label>
        {settings.failed.length > 0 && (
          <span className="failed-note">
            {settings.failed.length} failed by hand
            <button type="button" className="link-btn" onClick={onClearFailed}>
              Restore
            </button>
          </span>
        )}
        <div className="dock-spacer" />
        {result && (
          <>
            <span className="clock num" aria-live="off">
              {fmtClock((tick?.t ?? 0) + TICK_S)} of {fmtClock(settings.minutes * 60)}
            </span>
            <button type="button" className="btn btn-outline btn-icon" onClick={onPlay} aria-label={playing ? "Pause playback" : "Play back the run"}>
              {playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
            </button>
          </>
        )}
        <button type="button" className="btn btn-primary" onClick={onRun}>
          {result ? <RotateCcw size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
          {result ? "Run again" : "Run simulation"}
        </button>
      </div>

      {!result ? (
        <div className="dock-empty">
          <h3>Stress the design before you build it</h3>
          <p>
            Pick a load profile and run. Services throttle at their documented default quotas, Lambda and its pollers scale at their documented rates, callers retry like the AWS SDK, queues build backlog, and an AZ
            outage removes single-AZ capacity. Figures marked Assumption in the Inspector are planning numbers: replace them with measured ones before trusting absolute results.
          </p>
        </div>
      ) : (
        <div className="dock-body sim-body">
          <dl className="stats">
            <div>
              <dt>Requests</dt>
              <dd className="num">{fmtNum(t!.requests)}</dd>
            </div>
            <div>
              <dt>Succeeded</dt>
              <dd className={`num ${t!.successRate < 0.999 ? "is-bad" : ""}`}>{(t!.successRate * 100).toFixed(t!.successRate > 0.99 ? 2 : 1)}%</dd>
            </div>
            <div>
              <dt>Worst p99</dt>
              <dd className="num">
                {fmtMs(t!.peakP99)}
                <small>indicative</small>
              </dd>
            </div>
            <div>
              <dt>Peak load</dt>
              <dd className="num">{fmtNum(t!.peakEntryRps)} req/s</dd>
            </div>
            <div>
              <dt>Monthly at baseline</dt>
              <dd className="num">
                {fmtUsd(t!.monthlyCost)}
                <small>{fmtUsd(t!.peakHourCost)} an hour at peak</small>
              </dd>
            </div>
            <div>
              <dt>Retry share</dt>
              <dd className={`num ${t!.retryShare > 0.1 ? "is-bad" : ""}`}>{(t!.retryShare * 100).toFixed(t!.retryShare < 0.01 ? 1 : 0)}%</dd>
            </div>
            <div>
              <dt>Bottleneck</dt>
              <dd>
                {bottleneck ? (
                  <button type="button" className="link-btn" onClick={() => onSelect(bottleneck.id)}>
                    {bottleneck.data.name}
                  </button>
                ) : (
                  "None above 70%"
                )}
              </dd>
            </div>
          </dl>
          <div className="charts">
            <Chart
              title="Throughput"
              xs={xs}
              fmtX={(s) => fmtClock(s)}
              fmtY={(v) => fmtNum(v)}
              playhead={index}
              onSeek={onSeek}
              marks={settings.azOutageAt !== null ? [{ x: settings.azOutageAt * 60, label: "AZ lost" }] : []}
              series={[
                { key: "offered", label: "Offered", kind: "dashed", values: result.ticks.map((t) => t.entryRps) },
                { key: "ok", label: "Succeeded", kind: "line", values: result.ticks.map((t) => t.okRps) },
                { key: "fail", label: "Failed", kind: "band", values: result.ticks.map((t) => t.okRps), tip: result.ticks.map((t) => t.entryRps - t.okRps) },
              ]}
            />
            <Chart
              title="p99 latency"
              xs={xs}
              fmtX={(s) => fmtClock(s)}
              fmtY={(v) => fmtMs(v)}
              playhead={index}
              onSeek={onSeek}
              marks={settings.azOutageAt !== null ? [{ x: settings.azOutageAt * 60, label: "AZ lost" }] : []}
              series={[{ key: "p99", label: "p99", kind: "line", values: result.ticks.map((t) => t.p99) }]}
            />
          </div>
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th scope="col">Service</th>
                  <th scope="col" className="r">Peak use</th>
                  <th scope="col" className="r">Throttled</th>
                  <th scope="col" className="r">Backlog</th>
                  <th scope="col" className="r">Retries</th>
                  <th scope="col" className="r">Monthly</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ n, s }) => (
                  <tr key={n.id} onClick={() => onSelect(n.id)} className={s.peakUtil >= 1 || s.dropped > 0 ? "is-bad" : s.peakUtil >= 0.8 ? "is-warn" : ""}>
                    <th scope="row">
                      <button type="button" className="row-btn" onClick={() => onSelect(n.id)}>
                        {n.data.name}
                      </button>
                    </th>
                    <td className="r num">{fmtPct(s.peakUtil)}</td>
                    <td className="r num">{s.dropped > 0 ? fmtNum(s.dropped) : "0"}</td>
                    <td className="r num">{s.maxBacklog > 1 ? fmtNum(s.maxBacklog) : "0"}</td>
                    <td className="r num">{s.maxRetryRps >= 0.5 ? `${fmtNum(s.maxRetryRps)}/s` : "0"}</td>
                    <td className="r num">{fmtUsd(s.monthlyCost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
