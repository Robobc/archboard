import { Power, Trash } from "lucide-react";
import { def } from "../model/catalog";
import type { ArchEdge, ArchNode, Config, Field } from "../model/types";
import { useBoard } from "../state/board";
import type { NodeSummary } from "../sim/engine";
import { fmtNum, fmtPct, fmtUsd } from "./format";
import { ServiceIcon } from "./icons";

interface Props {
  node?: ArchNode;
  edge?: ArchEdge;
  edgeLabel?: string;
  onNode: (id: string, patch: { name?: string; config?: Config }) => void;
  onEdge: (id: string, ratio: number) => void;
  onDelete: () => void;
  onCommit: () => void;
}

const TRUST_TEXT = { documented: "AWS default", assumption: "Assumption", input: "" } as const;
const LATENCY_KEYS = ["latencyMs", "invocationMs", "durationMs", "execMs", "overheadMs", "sessionSeconds"];

function TrustTag({ f }: { f: Field }) {
  if (!f.trust || f.trust === "input") return null;
  return (
    <span className={`trust trust-${f.trust}`} title={f.trust === "documented" ? "The AWS default quota. Enter your account's value if it was raised." : "A planning figure AWS does not publish. Replace it with a measured value."}>
      {TRUST_TEXT[f.trust]}
    </span>
  );
}

function FieldInput({ f, value, onChange }: { f: Field; value: Config[string]; onChange: (v: Config[string]) => void }) {
  const id = `f-${f.key}`;
  if (f.kind === "toggle") {
    return (
      <div className="field field-toggle">
        <label htmlFor={id}>
          {f.label}
          <TrustTag f={f} />
        </label>
        <button
          id={id}
          type="button"
          role="switch"
          aria-checked={Boolean(value)}
          className="switch"
          onClick={() => onChange(!value)}
        >
          <span className="switch-knob" />
          <span className="switch-text">{value ? "On" : "Off"}</span>
        </button>
        {f.help && <p className="help">{f.help}</p>}
      </div>
    );
  }
  return (
    <div className="field">
      <label htmlFor={id}>
        <span className="label-text">
          {f.label}
          <TrustTag f={f} />
        </span>
        {f.unit && <span className="unit">{f.unit}</span>}
      </label>
      {f.kind === "select" ? (
        <select id={id} name={f.key} value={String(value)} onChange={(e) => onChange(e.target.value)}>
          {f.options!.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : f.kind === "number" ? (
        <input
          id={id}
          name={f.key}
          type="number"
          inputMode="decimal"
          min={f.min}
          max={f.max}
          step={f.step}
          value={Number(value)}
          onChange={(e) => {
            const v = e.target.valueAsNumber;
            if (Number.isFinite(v)) onChange(v);
          }}
        />
      ) : (
        <input id={id} name={f.key} type="text" autoComplete="off" value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />
      )}
      {f.help && <p className="help">{f.help}</p>}
    </div>
  );
}

function SimFacts({ s, source }: { s: NodeSummary; source: boolean }) {
  return (
    <dl className="facts">
      {!source && (
        <div>
          <dt>Peak utilisation</dt>
          <dd className="num">{fmtPct(s.peakUtil)}</dd>
        </div>
      )}
      <div>
        <dt>Peak offered</dt>
        <dd className="num">{fmtNum(s.peakRps)} req/s</dd>
      </div>
      {s.dropped > 0 && (
        <div>
          <dt>Throttled or failed</dt>
          <dd className="num is-bad">{fmtNum(s.dropped)}</dd>
        </div>
      )}
      {s.maxBacklog > 1 && (
        <div>
          <dt>Max backlog</dt>
          <dd className="num">{fmtNum(s.maxBacklog)} messages</dd>
        </div>
      )}
      {s.connLimit > 0 && (
        <div>
          <dt>Peak connections</dt>
          <dd className={`num ${s.maxConnections > s.connLimit ? "is-bad" : ""}`}>
            {fmtNum(s.maxConnections)} of {fmtNum(s.connLimit)}
          </dd>
        </div>
      )}
      {s.maxRetryRps >= 0.5 && (
        <div>
          <dt>Peak retries</dt>
          <dd className="num is-bad">{fmtNum(s.maxRetryRps)}/s</dd>
        </div>
      )}
      {s.maxScale > 1.01 && (
        <div>
          <dt>Scaled out to</dt>
          <dd className="num">{s.maxScale.toFixed(1)}× desired</dd>
        </div>
      )}
      <div>
        <dt>Monthly at baseline</dt>
        <dd className="num">{fmtUsd(s.monthlyCost)}</dd>
      </div>
      <div>
        <dt>An hour at peak</dt>
        <dd className="num">{fmtUsd(s.peakHourCost)}</dd>
      </div>
    </dl>
  );
}

export function Inspector({ node, edge, edgeLabel, onNode, onEdge, onDelete, onCommit }: Props) {
  const { mode, sim, failed, toggleFailed } = useBoard();

  if (edge) {
    return (
      <div className="insp" onBlur={onCommit}>
        <div className="insp-head">
          <h2 className="insp-title">Connection</h2>
          <p className="insp-sub">{edgeLabel}</p>
        </div>
        <div className="field">
          <label htmlFor="edge-ratio">
            Calls per request<span className="unit">×</span>
          </label>
          <input
            id="edge-ratio"
            name="ratio"
            type="number"
            inputMode="decimal"
            min={0.01}
            max={100}
            step={0.1}
            value={edge.data.ratio}
            onChange={(e) => Number.isFinite(e.target.valueAsNumber) && e.target.valueAsNumber > 0 && onEdge(edge.id, e.target.valueAsNumber)}
          />
          <p className="help">How many downstream calls one request makes. 0.5 means half the requests call it.</p>
        </div>
        <div className="insp-actions">
          <button type="button" className="btn btn-quiet" onClick={onDelete}>
            <Trash size={14} aria-hidden="true" /> Remove connection
          </button>
        </div>
      </div>
    );
  }

  if (!node) return null;
  const d = def(node.data.service);
  const summary = sim?.nodes[node.id];
  const isFailed = failed.includes(node.id);

  return (
    <div className="insp" onBlur={onCommit}>
      <div className="insp-head">
        <span className="insp-icon">
          <ServiceIcon type={node.data.service} size={20} />
        </span>
        <div>
          <p className="insp-kind">{d.label}</p>
          <label className="visually-hidden" htmlFor="node-name">
            Name
          </label>
          <input
            id="node-name"
            className="insp-name"
            name="name"
            autoComplete="off"
            value={node.data.name}
            onChange={(e) => onNode(node.id, { name: e.target.value })}
          />
        </div>
      </div>

      {mode === "simulate" && summary && (
        <section className="insp-section">
          <h3 className="insp-h">Last run</h3>
          <SimFacts s={summary} source={Boolean(d.source)} />
          {!d.source && !d.passive && (
            <button type="button" className={`btn btn-outline ${isFailed ? "is-on" : ""}`} aria-pressed={isFailed} onClick={() => toggleFailed(node.id)}>
              <Power size={14} aria-hidden="true" /> {isFailed ? "Restore in the next run" : "Fail it in the next run"}
            </button>
          )}
        </section>
      )}

      {d.fields.length > 0 && (
        <section className="insp-section">
          <h3 className="insp-h">Configuration</h3>
          {d.fields.map((f) => (
            <FieldInput key={f.key} f={f} value={node.data.config[f.key]} onChange={(v) => onNode(node.id, { config: { [f.key]: v } })} />
          ))}
        </section>
      )}

      <section className="insp-section">
        <h3 className="insp-h">How the model treats it</h3>
        <p className="basis">{d.basis}</p>
        {(d.assumptions?.length || (!d.source && !d.passive && !d.fields.some((f) => LATENCY_KEYS.includes(f.key)))) && (
          <ul className="assume-list">
            {d.assumptions?.map((a) => (
              <li key={a}>
                <span className="trust trust-assumption">Assumption</span> {a}
              </li>
            ))}
            {!d.source && !d.passive && !d.fields.some((f) => LATENCY_KEYS.includes(f.key)) && (
              <li>
                <span className="trust trust-assumption">Assumption</span> Typical latency of {d.latency(node.data.config)} ms; AWS does not document one.
              </li>
            )}
          </ul>
        )}
        {!d.deployable && !d.source && <p className="basis basis-note">Simulated only. Deploy skips this service.</p>}
      </section>

      <div className="insp-actions">
        <button type="button" className="btn btn-quiet" onClick={onDelete}>
          <Trash size={14} aria-hidden="true" /> Remove {d.label}
        </button>
      </div>
    </div>
  );
}
