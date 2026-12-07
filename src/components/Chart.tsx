import { useEffect, useMemo, useRef, useState } from "react";

export interface Series {
  key: string;
  label: string;
  values: number[];
  kind: "line" | "dashed" | "band";
  /** Values shown in the tooltip when they differ from the plotted ones (a band's lower edge). */
  tip?: number[];
}

interface Props {
  title: string;
  series: Series[];
  xs: number[];
  fmtY: (v: number) => string;
  fmtX: (v: number) => string;
  playhead?: number;
  onSeek?: (i: number) => void;
  height?: number;
  marks?: { x: number; label: string }[];
}

const PAD = { l: 44, r: 10, t: 10, b: 20 };

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

export function Chart({ title, series, xs, fmtY, fmtX, playhead, onSeek, height = 120, marks = [] }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(400);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const n = xs.length;
  const yMax = useMemo(() => niceMax(Math.max(0, ...series.flatMap((s) => s.values.filter(Number.isFinite)))), [series]);
  const iw = w - PAD.l - PAD.r;
  const ih = height - PAD.t - PAD.b;
  const x = (i: number) => PAD.l + (n <= 1 ? 0 : (i / (n - 1)) * iw);
  const y = (v: number) => PAD.t + ih - (Math.min(v, yMax) / yMax) * ih;
  const line = (vals: number[]) => vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");

  const ticks = [0, yMax / 2, yMax];
  const pick = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    const rel = (clientX - r.left - PAD.l) / iw;
    return Math.max(0, Math.min(n - 1, Math.round(rel * (n - 1))));
  };

  const band = series.find((s) => s.kind === "band");
  const top = series.find((s) => s.kind === "dashed");
  const bandPath =
    band && top && n >= 2
      ? `${line(top.values)}${[...band.values]
          .map((_, j) => {
            const i = n - 1 - j;
            return `L${x(i).toFixed(1)},${y(band.values[i]).toFixed(1)}`;
          })
          .join("")}Z`
      : null;

  const hi = hover ?? null;

  return (
    <figure className="chart" ref={ref}>
      <figcaption className="chart-head">
        <span className="chart-title">{title}</span>
        {series.length > 1 && (
          <ul className="legend">
            {series.map((s) => (
              <li key={s.key} className={`lg lg-${s.kind}`}>
                <span className="lg-swatch" aria-hidden="true" />
                {s.label}
              </li>
            ))}
          </ul>
        )}
      </figcaption>
      <svg
        width={w}
        height={height}
        role="img"
        aria-label={`${title} over the simulated run`}
        onPointerMove={(e) => setHover(pick(e.clientX))}
        onPointerLeave={() => setHover(null)}
        onPointerDown={(e) => onSeek?.(pick(e.clientX))}
        className={onSeek ? "is-seekable" : undefined}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line className="grid-line" x1={PAD.l} x2={w - PAD.r} y1={y(t)} y2={y(t)} />
            <text className="axis-text" x={PAD.l - 6} y={y(t) + 4} textAnchor="end">
              {fmtY(t)}
            </text>
          </g>
        ))}
        {[...new Set([0, Math.floor((n - 1) / 2), n - 1])].filter((i) => i >= 0 && i < n).map((i) => (
          <text key={i} className="axis-text" x={x(i)} y={height - 4} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"}>
            {fmtX(xs[i] ?? 0)}
          </text>
        ))}
        {marks.map((m) => {
          const i = xs.findIndex((v) => v >= m.x);
          if (i < 0) return null;
          return (
            <g key={m.label}>
              <line className="event-line" x1={x(i)} x2={x(i)} y1={PAD.t} y2={PAD.t + ih} />
              <text className="axis-text event-text" x={x(i) + 4} y={PAD.t + 10}>
                {m.label}
              </text>
            </g>
          );
        })}
        {bandPath && <path className="band" d={bandPath} />}
        {series
          .filter((s) => s.kind !== "band" && n >= 1)
          .map((s) => (
            <path key={s.key} className={`series series-${s.kind}`} d={line(s.values)} />
          ))}
        {playhead !== undefined && n > 0 && <line className="playhead" x1={x(playhead)} x2={x(playhead)} y1={PAD.t} y2={PAD.t + ih} />}
        {hi !== null && (
          <g>
            <line className="crosshair" x1={x(hi)} x2={x(hi)} y1={PAD.t} y2={PAD.t + ih} />
            {series
              .filter((s) => s.kind !== "band")
              .map((s) => (
                <circle key={s.key} className={`dot dot-${s.kind}`} cx={x(hi)} cy={y(s.values[hi] ?? 0)} r={4} />
              ))}
          </g>
        )}
      </svg>
      {hi !== null && (
        <div className="tip" style={{ transform: `translate(${Math.min(x(hi) + 12, w - 170)}px, 0)` }} role="status">
          <div className="tip-x num">{fmtX(xs[hi])}</div>
          {series.map((s) => (
            <div key={s.key} className="tip-row">
              <span>{s.label}</span>
              <span className="num">{fmtY((s.tip ?? s.values)[hi] ?? 0)}</span>
            </div>
          ))}
        </div>
      )}
    </figure>
  );
}
