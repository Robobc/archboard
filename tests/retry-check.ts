import { TEMPLATES } from "../src/model/templates";
import { simulate, DEFAULT_SETTINGS, type RetryMode } from "../src/sim/engine";
for (const id of ["genai-chat", "three-tier", "serverless-api"]) {
  const g = TEMPLATES.find((t) => t.id === id)!.make();
  for (const retries of ["none", "sdk", "aggressive"] as RetryMode[]) {
    const r = simulate(g, { ...DEFAULT_SETTINGS, retries });
    const bn = g.nodes.find((n) => n.id === r.totals.bottleneck);
    const s = bn ? r.nodes[bn.id] : null;
    console.log(`${id.padEnd(15)} ${retries.padEnd(10)} success ${(r.totals.successRate * 100).toFixed(1)}%  retry share ${(r.totals.retryShare * 100).toFixed(1)}%  p99 ${Math.round(r.totals.peakP99)} ms  ${bn?.data.name ?? ""} peak ${s ? Math.round(s.peakRps) : 0}/s offered, max retries ${s ? Math.round(s.maxRetryRps) : 0}/s  $${Math.round(r.totals.monthlyCost)}/mo baseline, $${Math.round(r.totals.peakHourCost)}/h at peak`);
  }
}
