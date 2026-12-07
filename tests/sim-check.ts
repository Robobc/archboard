import { TEMPLATES } from "../src/model/templates";
import { simulate, DEFAULT_SETTINGS } from "../src/sim/engine";
import { review } from "../src/advisor/rules";
for (const t of TEMPLATES) {
  const g = t.make();
  const r = simulate(g, { ...DEFAULT_SETTINGS, profile: "spike", peak: 5 });
  const name = (id: string | null) => g.nodes.find((n) => n.id === id)?.data.name ?? "none";
  const f = review(g, r);
  console.log(`${t.name}: success ${(r.totals.successRate * 100).toFixed(1)}%, p99 ${Math.round(r.totals.peakP99)} ms, $${Math.round(r.totals.monthlyCost)}/mo, bottleneck ${name(r.totals.bottleneck)}, findings ${f.length} (${f.filter((x) => x.source === "simulation").length} from sim)`);
  for (const x of f.filter((x) => x.source === "simulation").slice(0, 4)) console.log("   -", x.title, x.fix ? `[${x.fix.label}]` : "");
}
