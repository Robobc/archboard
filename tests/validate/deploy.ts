// Deploy validation against the running AWS Emulator: deploy, trace, load at three rates, fault tests, teardown and a
// sweep for leftovers. Emulator throughput says nothing about AWS; load results are a baseline for this machine.
// @ts-ignore plain ESM
import { loadEmulator, clientOptions } from "../../server/emulator-client.mjs";
// @ts-ignore plain ESM
import { deploy, teardown, trace } from "../../server/deploy.mjs";
// @ts-ignore plain ESM
import { loadEntries, runFault, runLoad } from "../../server/test.mjs";
import * as L from "@aws-sdk/client-lambda";
import * as SQS from "@aws-sdk/client-sqs";
import * as DDB from "@aws-sdk/client-dynamodb";
import * as IAM from "@aws-sdk/client-iam";
import * as K from "@aws-sdk/client-kinesis";
import type { Graph } from "../../src/model/types";
import type { Check } from "./sim";
import { iot, large, medium } from "./designs";

const out: Check[] = [];
const check = (group: string, name: string, expected: string, measured: string, pass: boolean, source?: string) => out.push({ group, name, expected, measured, pass, source });
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

async function leftovers(emu: any, stack: string) {
  const o = clientOptions(emu);
  const p = `ab-${stack}-`;
  const left: string[] = [];
  const fns = await new L.LambdaClient(o).send(new L.ListFunctionsCommand({})).catch(() => ({ Functions: [] as any[] }));
  left.push(...(fns.Functions ?? []).filter((f: any) => f.FunctionName?.startsWith(p)).map((f: any) => `function ${f.FunctionName}`));
  const qs = await new SQS.SQSClient(o).send(new SQS.ListQueuesCommand({ QueueNamePrefix: p })).catch(() => ({ QueueUrls: [] as string[] }));
  left.push(...(qs.QueueUrls ?? []).map((u: string) => `queue ${u.split("/").pop()}`));
  const ts = await new DDB.DynamoDBClient(o).send(new DDB.ListTablesCommand({})).catch(() => ({ TableNames: [] as string[] }));
  left.push(...(ts.TableNames ?? []).filter((t: string) => t.startsWith(p)).map((t: string) => `table ${t}`));
  const rs = await new IAM.IAMClient(o).send(new IAM.ListRolesCommand({})).catch(() => ({ Roles: [] as any[] }));
  left.push(...(rs.Roles ?? []).filter((r: any) => r.RoleName?.startsWith(p)).map((r: any) => `role ${r.RoleName}`));
  const ks = await new K.KinesisClient(o).send(new K.ListStreamsCommand({})).catch(() => ({ StreamNames: [] as string[] }));
  left.push(...(ks.StreamNames ?? []).filter((s: string) => s.startsWith(p)).map((s: string) => `stream ${s}`));
  return left;
}

async function validate(label: string, g: Graph, entryName: string, faults: { scenario: string; node: string }[]) {
  const emu = loadEmulator();
  if (!emu) throw new Error("AWS Emulator is not running");
  const steps = { ok: 0, fail: 0, model: 0 };
  const failures: string[] = [];
  const t0 = Date.now();
  const st = await deploy(emu, g, (e: any) => {
    if (e.type !== "step" || e.status === "run") return;
    steps[e.status as "ok" | "fail" | "model"]++;
    if (e.status === "fail" && failures.length < 4) failures.push(`${e.action}: ${String(e.detail).slice(0, 100)}`);
  });
  const deployMs = Date.now() - t0;
  check("Deploy", `${label}: deploy (${g.nodes.length} services)`, "no failed API calls; anything not emulated is labelled as modelled", `${steps.ok} ok, ${steps.fail} failed, ${steps.model} modelled in ${secs(deployMs)}${failures.length ? `; ${failures.join("; ")}` : ""}`, steps.fail === 0);

  const tr = { pass: 0, fail: 0, warn: 0 };
  const trFails: string[] = [];
  await trace(emu, st.id, (e: any) => {
    if (e.type === "probe" && e.status === "fail" && trFails.length < 4) trFails.push(`${g.nodes.find((n) => n.id === e.nodeId)?.data.name ?? e.edgeId ?? ""} ${e.label ?? e.action}: ${String(e.detail).slice(0, 100)}`);
    if (e.type === "done") Object.assign(tr, { pass: e.pass ?? 0, fail: e.fail ?? 0, warn: e.warn ?? 0 });
  });
  check("Deploy", `${label}: live trace`, "every probe passes; known emulator gaps are warnings", `${tr.pass} passed, ${tr.fail} failed, ${tr.warn} warnings${trFails.length ? `; ${trFails.join("; ")}` : ""}`, tr.fail === 0);

  const entry = loadEntries(st.id).find((e: any) => e.name === entryName);
  if (!entry) check("Load", `${label}: entry point ${entryName}`, "deployed and loadable", "not found", false);
  else {
    for (const rps of [50, 200, 1000]) {
      let totals: any = null;
      let p99 = 0;
      let p50s: number[] = [];
      let errors: { message: string; count: number }[] = [];
      await runLoad(emu, { stack: st.id, nodeId: entry.nodeId, rps, seconds: 10, payload: '{"order":"V-1"}' }, (e: any) => {
        if (e.type === "bucket") { p99 = Math.max(p99, e.p99); p50s.push(e.p50); }
        if (e.type === "done") { totals = e.totals; errors = e.errors ?? []; }
      }, new AbortController().signal);
      const okShare = totals ? totals.ok / Math.max(1, totals.sent) : 0;
      const p50 = p50s.length ? p50s.sort((a, b) => a - b)[Math.floor(p50s.length / 2)] : 0;
      check("Load", `${label}: ${rps} req/s for 10 s into ${entryName}`, rps <= 200 ? "≥ 99% succeed" : "no crash; result recorded as this machine's baseline", totals ? `sent ${totals.sent}, ok ${(okShare * 100).toFixed(1)}%, achieved ${Math.round((totals.sent - (totals.busy ?? 0)) / 10)} req/s, held back ${totals.skipped} (emulator limit), emulator-busy ${totals.busy ?? 0}, throttled ${totals.throttled}, 5xx ${totals.server}, other ${totals.client + totals.network}, p50 ${p50.toFixed(0)} ms, worst p99 ${p99.toFixed(0)} ms${errors.length ? `; top error ×${errors[0].count}: ${errors[0].message.slice(0, 120)}` : ""}` : "no result", totals ? (rps <= 200 ? okShare >= 0.99 : true) : false);
    }
  }

  for (const f of faults) {
    const node = g.nodes.find((n) => n.data.name === f.node);
    let verdict: any = null;
    await runFault(emu, { stack: st.id, scenario: f.scenario, nodeId: node?.id ?? "" }, (e: any) => { if (e.type === "verdict") verdict = e; }, new AbortController().signal);
    check("Emulator vs AWS behaviour", `${label}: ${f.scenario} on ${f.node}`, "behaves as AWS documents", verdict ? `${verdict.status}: ${String(verdict.text ?? verdict.detail ?? "").slice(0, 200)}` : "no verdict", verdict?.status === "pass");
  }

  const t1 = Date.now();
  const td = { ok: 0, failed: 0, knownGaps: 0 };
  const tdFails: string[] = [];
  await teardown(emu, st.id, (e: any) => {
    if (e.type === "done") Object.assign(td, { ok: e.ok ?? 0, failed: e.failed ?? 0, knownGaps: e.knownGaps ?? 0 });
    if ((e.status === "fail" || e.status === "warn") && tdFails.length < 3) tdFails.push(`${e.status === "warn" ? "known gap, " : ""}${e.action ?? e.label}: ${String(e.detail).slice(0, 260)}`);
  });
  // DynamoDB tables and Kinesis streams delete asynchronously; give them up to 60 s.
  let left = await leftovers(emu, st.id);
  for (let i = 0; i < 20 && left.length; i++) { await new Promise((r) => setTimeout(r, 3000)); left = await leftovers(emu, st.id); }
  check("Teardown", `${label}: teardown`, "every created resource deleted, nothing left behind (known emulator gaps reported, not failed)", `${td.ok} deleted, ${td.failed} failed, ${td.knownGaps} known emulator gaps in ${secs(Date.now() - t1)}${tdFails.length ? ` (${tdFails.join("; ")})` : ""}; ${left.length ? `left: ${left.slice(0, 5).join(", ")}` : "nothing left"}`, td.failed === 0 && left.length === 0);
}

export async function deployChecks() {
  const only = process.env.VALIDATE_ONLY;
  if (only === "large") { await validate("large", large(), "API 1", [{ scenario: "poison", node: "Work queue 1" }]); return out; }
  if (only === "medium") { await validate("medium", medium(), "Shop API", [{ scenario: "burst", node: "Cart" }]); return out; }
  await validate("medium", medium(), "Shop API", [
    { scenario: "poison", node: "Fulfilment queue" },
    { scenario: "burst", node: "Cart" },
    { scenario: "errors", node: "Shop API" },
  ]);
  await validate("large", large(), "API 1", [{ scenario: "poison", node: "Work queue 1" }]);
  await validate("iot-50k", iot(50000), "IoT Core", []);
  return out;
}
