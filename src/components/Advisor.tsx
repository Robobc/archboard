import { Crosshair, Wrench } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { Finding } from "../advisor/rules";
import type { Pillar } from "../model/types";

const PILLARS: (Pillar | "All")[] = ["All", "Reliability", "Security", "Performance", "Cost", "Operations"];
const SEV_LABEL = { high: "High", medium: "Medium", low: "Low" };

export function Advisor({
  findings,
  hasSim,
  onFix,
  onFocus,
  focused,
  header,
}: {
  header?: ReactNode;
  findings: Finding[];
  hasSim: boolean;
  onFix: (f: Finding) => void;
  onFocus: (f: Finding | null) => void;
  focused: string | null;
}) {
  const [pillar, setPillar] = useState<Pillar | "All">("All");
  const counts = useMemo(() => {
    const m: Record<string, number> = { All: findings.length };
    for (const f of findings) m[f.pillar] = (m[f.pillar] ?? 0) + 1;
    return m;
  }, [findings]);
  const list = pillar === "All" ? findings : findings.filter((f) => f.pillar === pillar);

  return (
    <div className="advisor">
      {header}
      <div className="adv-filters" role="tablist" aria-label="Well-Architected pillar">
        {PILLARS.filter((p) => p === "All" || counts[p]).map((p) => (
          <button key={p} type="button" role="tab" aria-selected={pillar === p} className="chip" onClick={() => setPillar(p)}>
            {p} <span className="num chip-n">{counts[p] ?? 0}</span>
          </button>
        ))}
      </div>
      {!hasSim && findings.length > 0 && <p className="adv-hint">Run a simulation to add findings from load, throttling and AZ loss.</p>}
      {list.length === 0 ? (
        <div className="adv-empty">
          <h3>Nothing to flag</h3>
          <p>{findings.length ? "No findings for this pillar." : "The design passes every check. Stress it in Simulate to find limits."}</p>
        </div>
      ) : (
        <ol className="adv-list">
          {list.map((f) => (
            <li key={f.id} className={`finding sev-${f.severity} ${focused === f.id ? "is-focused" : ""}`}>
              <div className="finding-meta">
                <span className={`sev sev-${f.severity}`}>{SEV_LABEL[f.severity]}</span>
                <span className="pillar">{f.pillar}</span>
                {f.source === "simulation" && <span className="from-sim">from simulation</span>}
                {f.source === "wa" && <span className="from-sim">WA review{f.quadrant ? ` · ${f.quadrant}` : ""}</span>}
                {(f.bpIds ?? []).map((id) => (
                  <span key={id} className={`bp-id ${f.unverifiedBpIds?.includes(id) ? "is-unverified" : ""}`} title={f.unverifiedBpIds?.includes(id) ? "Not in the inventory the review read from the live documentation" : "AWS Well-Architected best practice"}>
                    {id}{f.unverifiedBpIds?.includes(id) ? " (unverified)" : ""}
                  </span>
                ))}
              </div>
              <h3 className="finding-title">{f.title}</h3>
              <p className="finding-detail">{f.detail}</p>
              <div className="finding-actions">
                {f.fix && (
                  <button type="button" className="btn btn-outline btn-sm" onClick={() => onFix(f)}>
                    <Wrench size={14} aria-hidden="true" /> {f.fix.label}
                  </button>
                )}
                {f.nodeIds.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-quiet btn-sm"
                    aria-pressed={focused === f.id}
                    onClick={() => onFocus(focused === f.id ? null : f)}
                  >
                    <Crosshair size={14} aria-hidden="true" /> {focused === f.id ? "Clear" : "Show"}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
