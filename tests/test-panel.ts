import { TEMPLATES } from "../src/model/templates";
// @ts-ignore
import { loadEmulator } from "../server/emulator-client.mjs";
// @ts-ignore
import { deploy, teardown } from "../server/deploy.mjs";
// @ts-ignore
import { runLoad, fetchLogs, fetchMetrics, fetchTraces, runFault, loadEntries } from "../server/test.mjs";
const emu = loadEmulator();
const g = TEMPLATES.find((t) => t.id === "serverless-api")!.make();
const q = g.nodes.find((n) => n.data.service === "sqs")!;
q.data.config.dlq = true;
const st = await deploy(emu, g, (e: any) => e.status === "fail" && console.log("DEPLOY FAIL", e.action, e.detail));
console.log("stack", st.id, "entries", loadEntries(st.id).map((e: any) => `${e.name}(${e.kind})`).join(", "));
const api = g.nodes.find((n) => n.data.service === "apigw")!;
const ctl = new AbortController();
const since = Date.now();
await runLoad(emu, { stack: st.id, nodeId: api.id, rps: 150, seconds: 6, payload: '{"order":"A-17"}', failShare: 0.05 }, (e: any) => {
  if (e.type === "bucket") console.log(`  t${e.t}s sent ${e.sent} ok ${e.ok} 429 ${e.throttled} 5xx ${e.server} p50 ${e.p50.toFixed(0)} p99 ${e.p99.toFixed(0)} ms`);
  if (e.type === "done") console.log("  totals", JSON.stringify(e.totals), "errors", JSON.stringify(e.errors).slice(0, 300));
}, ctl.signal);
await new Promise((r) => setTimeout(r, 3000));
const logs = await fetchLogs(emu, { stack: st.id, since });
const types: Record<string, number> = {};
for (const e of logs.events) types[e.type] = (types[e.type] ?? 0) + 1;
console.log("logs", logs.events.length, JSON.stringify(types), "sample:", logs.events.find((e: any) => e.type === "ERROR")?.text?.slice(0, 140));
const m = await fetchMetrics(emu, { stack: st.id, since: since - 60000 });
console.log("metrics period", m.period, "points", m.xs.length);
for (const s of m.series) { const sum = s.values.reduce((a: number, b: number) => a + b, 0); if (sum) console.log(`  ${s.name} ${s.label}: ${s.values.filter((v: number) => v).map((v: number) => Math.round(v)).join(",")}`); }
console.log("queues", JSON.stringify(m.queues), "alarms", m.alarms.length);
const tr = await fetchTraces(emu, { stack: st.id, since });
console.log("traces", tr.traces.length, "faults", tr.traces.filter((t: any) => t.fault || t.error).length, "first:", JSON.stringify(tr.traces[0]?.segments?.map((s: any) => `${s.name}/${s.origin} ${s.ms.toFixed(1)}ms`)));
for (const [scenario, svc] of [["poison", "sqs"], ["burst", "lambda"], ["errors", "apigw"]]) {
  const node = svc === "lambda" ? g.nodes.find((n) => n.data.name === "Receipt worker")! : g.nodes.find((n) => n.data.service === svc)!;
  console.log(`== fault ${scenario} on ${node.data.name}`);
  await runFault(emu, { stack: st.id, scenario, nodeId: node.id }, (e: any) => (e.type === "event" || e.type === "verdict") && console.log(`  ${e.type === "verdict" ? "VERDICT " + e.status : e.status}: ${e.text}`), new AbortController().signal);
}
await teardown(emu, st.id, (e: any) => e.type === "done" && console.log("teardown", JSON.stringify(e)));
