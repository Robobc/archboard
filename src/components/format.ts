export function fmtNum(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return "∞";
  const a = Math.abs(v);
  if (a >= 1e9) return `${(v / 1e9).toFixed(digits)}B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(digits)}M`;
  if (a >= 1e4) return `${Math.round(v / 1e3)}k`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(digits)}k`;
  if (a >= 100) return `${Math.round(v)}`;
  if (a >= 10) return v.toFixed(0);
  if (a === 0) return "0";
  return v.toFixed(a < 1 ? 2 : 1);
}

export const fmtRate = (v: number, unit = "/s") => `${fmtNum(v)}${unit}`;

export const fmtPct = (v: number) => (!Number.isFinite(v) || v >= 10 ? "≫100%" : `${Math.round(v * 100)}%`);

export function fmtMs(v: number): string {
  if (!Number.isFinite(v)) return "∞";
  if (v >= 60000) return `${(v / 60000).toFixed(1)} min`;
  if (v >= 1000) return `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)} s`;
  return `${Math.round(v)} ms`;
}

export function fmtUsd(v: number): string {
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e4) return `$${Math.round(v / 1e3)}k`;
  if (v >= 1000) return `$${(v / 1e3).toFixed(1)}k`;
  return `$${Math.round(v)}`;
}

export function fmtClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}
