// Simulation validation: consistency checks on every design, documented AWS behaviour, published benchmarks and
// engine speed. Each check records what was expected, what the engine produced, and the source of the expectation.
import { def } from "../../src/model/catalog";
import { DEFAULT_SETTINGS, TICK_S, simulate, type SimSettings } from "../../src/sim/engine";
import type { Config, Graph } from "../../src/model/types";
import { DESIGNS, build, iot } from "./designs";

export interface Check {
  group: string;
  name: string;
  expected: string;
  measured: string;
  pass: boolean;
  source?: string;
}

const out: Check[] = [];
const check = (group: string, name: string, expected: string, measured: string, pass: boolean, source?: string) => out.push({ group, name, expected, measured, pass, source });
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
const fmt = (v: number) => (Math.abs(v) >= 100 ? Math.round(v).toLocaleString("en-US") : v.toFixed(2));
const run = (g: Graph, s: Partial<SimSettings> = {}) => simulate(g, { ...DEFAULT_SETTINGS, profile: "steady", peak: 1, ...s });
const last = (r: ReturnType<typeof simulate>, id: string) => r.ticks.at(-1)!.nodes[id];

// 1. Consistency: every design under every scenario.
const SCENARIOS: [string, Partial<SimSettings>][] = [
  ["steady", { profile: "steady", peak: 1 }],
  ["spike ×5", { profile: "spike", peak: 5 }],
  ["ramp ×10", { profile: "ramp", peak: 10 }],
  ["wave ×3", { profile: "wave", peak: 3 }],
  ["spike ×5 + AZ loss", { profile: "spike", peak: 5, azOutageAt: 3 }],
  ["spike ×5, aggressive retries", { profile: "spike", peak: 5, retries: "aggressive" }],
  ["spike ×5, no retries", { profile: "spike", peak: 5, retries: "none" }],
];
for (const [dname, make] of Object.entries(DESIGNS)) {
  const g = make();
  let violations = 0;
  const examples: string[] = [];
  for (const [sname, s] of SCENARIOS) {
    const r = simulate(g, { ...DEFAULT_SETTINGS, ...s });
    for (const tk of r.ticks) {
      const bad = (cond: boolean, what: string) => { if (cond) { violations++; if (examples.length < 3) examples.push(`${sname} t=${tk.t}s ${what}`); } };
      bad(!(tk.success >= 0 && tk.success <= 1 + 1e-9), `success ${tk.success}`);
      bad(!Number.isFinite(tk.p99) || tk.p99 < 0, `p99 ${tk.p99}`);
      for (const [id, nt] of Object.entries(tk.nodes)) {
        const svc = g.nodes.find((n) => n.id === id)!.data.service;
        for (const k of ["offered", "served", "dropped", "backlog", "capacity", "retryRps"] as const) bad(!(nt[k] >= -1e-6) || Number.isNaN(nt[k]), `${svc}.${k}=${nt[k]}`);
        bad(nt.served + nt.dropped > nt.offered * (1 + 1e-6) + 1e-6, `${svc} served+dropped ${fmt(nt.served + nt.dropped)} > offered ${fmt(nt.offered)}`);
        const d = def(svc);
        if (!d.buffer && !d.source && !d.passive && svc !== "lambda") bad(!near(nt.served + nt.dropped, nt.offered, 1e-6), `${svc} served+dropped ≠ offered`);
        if (!d.buffer && !d.source && !d.passive && Number.isFinite(nt.capacity)) bad(nt.served > nt.capacity * (1 + 1e-6) + 1e-6, `${svc} served ${fmt(nt.served)} > capacity ${fmt(nt.capacity)}`);
      }
    }
  }
  check("Consistency", `${dname} (${g.nodes.length} services, ${SCENARIOS.length} scenarios)`, "0 violations: non-negative, served + dropped ≤ offered, served ≤ capacity, success in [0, 1]", violations ? `${violations} violations, e.g. ${examples.join("; ")}` : "0 violations", violations === 0);

  // More capacity at the bottleneck never lowers the success rate.
  const base = simulate(g, { ...DEFAULT_SETTINGS });
  const bn = base.totals.bottleneck;
  if (bn) {
    const n = g.nodes.find((x) => x.id === bn)!;
    const doubled = doubleCapacity(n.data.service, n.data.config);
    if (doubled) {
      const g2 = { ...g, nodes: g.nodes.map((x) => (x.id === bn ? { ...x, data: { ...x.data, config: { ...x.data.config, ...doubled } } } : x)) };
      const better = simulate(g2, { ...DEFAULT_SETTINGS });
      check("Consistency", `${dname}: doubling the bottleneck (${n.data.name})`, "success rate does not fall", `${(base.totals.successRate * 100).toFixed(2)}% → ${(better.totals.successRate * 100).toFixed(2)}%`, better.totals.successRate >= base.totals.successRate - 1e-9);
    }
  }
}

function doubleCapacity(service: string, c: Config): Config | null {
  const num = (k: string) => Number(c[k]);
  switch (service) {
    case "lambda": return { concurrency: num("concurrency") * 2 };
    case "kinesis": return { shards: num("shards") * 2 };
    case "ecs": return { tasks: num("tasks") * 2, maxTasks: num("maxTasks") * 2 };
    case "ec2": return { instances: num("instances") * 2, maxInstances: num("maxInstances") * 2 };
    case "apigw": return { throttle: num("throttle") * 2, burst: num("burst") * 2 };
    case "dynamodb": return { warmRead: Math.min(40000, num("warmRead") * 2), warmWrite: Math.min(40000, num("warmWrite") * 2), rcu: num("rcu") * 2, wcu: num("wcu") * 2 };
    case "iot-core": return { publishQuota: num("publishQuota") * 2, ruleQuota: num("ruleQuota") * 2 };
    case "cognito": return { authRps: num("authRps") * 2 };
    case "bedrock": return { tpm: num("tpm") * 2, rpm: num("rpm") * 2 };
    default: return null;
  }
}

// 2. Documented AWS behaviour, one scenario per rule.
const DOCS = {
  lambdaScale: "https://docs.aws.amazon.com/lambda/latest/dg/lambda-concurrency.html",
  lambdaRate: "https://docs.aws.amazon.com/lambda/latest/dg/scaling-behavior.html",
  apigw: "https://docs.aws.amazon.com/apigateway/latest/developerguide/limits.html",
  kinesis: "https://docs.aws.amazon.com/streams/latest/dev/service-sizes-and-limits.html",
  sqsLambda: "https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-scaling.html",
  ddbOnDemand: "https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/on-demand-capacity-mode.html",
  rdsMultiAz: "https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.MultiAZSingleStandby.html",
  aurora: "https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Concepts.AuroraHighAvailability.html",
  sdkRetry: "https://docs.aws.amazon.com/sdkref/latest/guide/feature-retry-behavior.html",
  iot: "https://docs.aws.amazon.com/general/latest/gr/iot-core.html",
};

{
  // Lambda: throughput = concurrency ÷ duration (Little's law).
  const g = build([["u", "users", 0, 0, "Load", { rps: 6000 }], ["f", "lambda", 1, 0, "Fn", { concurrency: 1000, durationMs: 200 }]], [["u", "f"]]);
  const r = run(g, { retries: "none" });
  const s = last(r, g.key("f")).served;
  check("Documented behaviour", "Lambda: 1,000 concurrency at 200 ms serves 5,000 req/s", "5,000 req/s (±1%)", `${fmt(s)} req/s`, near(s, 5000, 0.01), DOCS.lambdaScale);
}
{
  // Lambda: each function scales by up to 1,000 execution environments every 10 seconds.
  const g = build([["u", "users", 0, 0, "Load", { rps: 500 }], ["f", "lambda", 1, 0, "Fn", { concurrency: 20000, durationMs: 1000 }]], [["u", "f"]]);
  const r = run(g, { profile: "spike", peak: 30, retries: "none" });
  let maxStep = 0;
  for (let i = 1; i < r.ticks.length; i++) maxStep = Math.max(maxStep, r.ticks[i].nodes[g.key("f")].served - r.ticks[i - 1].nodes[g.key("f")].served);
  // At 1 s per call, served req/s equals concurrency, so a tick's rise is the environments added in 5 s.
  check("Documented behaviour", "Lambda: concurrency grows ≤ 1,000 per 10 s", `≤ ${1000 * (TICK_S / 10)} new environments per ${TICK_S} s step`, `${fmt(maxStep)} per step`, maxStep <= 1000 * (TICK_S / 10) + 1e-6, DOCS.lambdaRate);
}
{
  // API Gateway: 10,000 req/s steady with a 5,000-request burst bucket.
  const g = build([["u", "users", 0, 0, "Load", { rps: 12000 }], ["a", "apigw", 1, 0, "API", { throttle: 10000, burst: 5000 }], ["f", "lambda", 2, 0, "Fn", { concurrency: 10000, durationMs: 20 }]], [["u", "a"], ["a", "f"]]);
  const r = run(g, { retries: "none" });
  const s = last(r, g.key("a")).served;
  check("Documented behaviour", "API Gateway: 12,000 req/s offered settles at the 10,000 req/s throttle", "10,000 req/s (±1%)", `${fmt(s)} req/s`, near(s, 10000, 0.01), DOCS.apigw);
}
{
  // Kinesis: a shard takes 1,000 records/s or 1 MB/s, whichever comes first.
  const g1 = build([["u", "users", 0, 0, "Load", { rps: 3000 }], ["k", "kinesis", 1, 0, "Stream", { shards: 2, recordKb: 1 }]], [["u", "k"]]);
  const c1 = last(run(g1), g1.key("k")).capacity;
  check("Documented behaviour", "Kinesis: 2 shards of 1 KB records take 2,000 records/s", "2,000 records/s", `${fmt(c1)} records/s`, near(c1, 2000, 0.001), DOCS.kinesis);
  const g2 = build([["u", "users", 0, 0, "Load", { rps: 3000 }], ["k", "kinesis", 1, 0, "Stream", { shards: 2, recordKb: 4 }]], [["u", "k"]]);
  const c2 = last(run(g2), g2.key("k")).capacity;
  check("Documented behaviour", "Kinesis: 2 shards of 4 KB records are bound by 1 MB/s per shard", "512 records/s (2 MiB/s ÷ 4 KB)", `${fmt(c2)} records/s`, near(c2, 512, 0.001), DOCS.kinesis);
}
{
  // SQS → Lambda: the event source mapping adds up to 300 concurrent invokes per minute.
  const g = build([["u", "users", 0, 0, "Load", { rps: 2000 }], ["q", "sqs", 1, 0, "Queue", { batchSize: 1, maxConcurrency: 0 }], ["f", "lambda", 2, 0, "Fn", { concurrency: 5000, durationMs: 1000 }]], [["u", "q"], ["q", "f"]]);
  const r = run(g, { profile: "spike", peak: 4, retries: "none" });
  const per = r.ticks.map((t) => t.nodes[g.key("f")].served);
  let maxPerMin = 0;
  const step = 60 / TICK_S;
  for (let i = step; i < per.length; i++) maxPerMin = Math.max(maxPerMin, per[i] - per[i - step]);
  check("Documented behaviour", "SQS → Lambda: concurrency grows ≤ 300 per minute", "≤ 300 concurrent invokes added per minute", `${fmt(maxPerMin)} per minute`, maxPerMin <= 300 + 1e-6, DOCS.sqsLambda);
}
{
  // DynamoDB on-demand: a new table serves 4,000 writes/s at once, or double its previous peak.
  const g = build([["u", "users", 0, 0, "Load", { rps: 1000 }], ["t", "dynamodb", 1, 0, "Table", { mode: "ondemand", readShare: 0, warmWrite: 4000 }]], [["u", "t"]]);
  const r = run(g, { profile: "spike", peak: 10, retries: "none" });
  const peak = Math.max(...r.ticks.map((t) => t.nodes[g.key("t")].served));
  check("Documented behaviour", "DynamoDB on-demand: a 10× write spike from 1,000/s caps at the 4,000/s warm throughput", "4,000 writes/s (max of 4,000 and 2 × 1,000)", `${fmt(peak)} writes/s`, near(peak, 4000, 0.01), DOCS.ddbOnDemand);
}
{
  // RDS Multi-AZ fails over in 60–120 s; Aurora typically within 30 s.
  for (const [engine, lo, hi, src] of [["postgres", 60, 120, DOCS.rdsMultiAz], ["aurora-postgresql", 0, 30, DOCS.aurora]] as const) {
    const g = build([["u", "users", 0, 0, "Load", { rps: 100 }], ["d", "rds", 1, 0, "DB", { engine, multiAz: true }]], [["u", "d"]]);
    const r = run(g, { azOutageAt: 2, retries: "none" });
    const zero = r.ticks.filter((t) => t.t >= 120 && t.nodes[g.key("d")].capacity === 0).length * TICK_S;
    check("Documented behaviour", `${engine} Multi-AZ: failover gap after an AZ loss`, `${lo}–${hi} s`, `${zero} s`, zero >= lo && zero <= hi, src);
  }
}
{
  // SDK standard retry mode: at most 3 attempts per call, so retries add at most 2 calls per first attempt.
  const g = build([["u", "users", 0, 0, "Load", { rps: 4000 }], ["f", "lambda", 1, 0, "Fn", { concurrency: 100, durationMs: 100 }], ["t", "dynamodb", 2, 0, "Table", { mode: "provisioned", wcu: 300, readShare: 0, autoscale: false }]], [["u", "f"], ["f", "t"]]);
  const r = run(g, { profile: "steady", retries: "sdk" });
  const nt = last(r, g.key("t"));
  const first = nt.offered - nt.retryRps;
  check("Documented behaviour", "SDK standard retries: extra calls ≤ 2 per first attempt", "retry calls ≤ 2 × first attempts", `${fmt(nt.retryRps)} retries for ${fmt(first)} first attempts`, nt.retryRps <= 2 * first + 1e-6, DOCS.sdkRetry);
}
{
  // IoT Core: 20,000 inbound publishes/s per account; devices beyond 500,000 connections cannot connect;
  // reconnects are limited to 3,000 connect requests/s.
  const g1 = iot(300000, 10);
  const s1 = last(run(g1, { retries: "none" }), g1.key("iot")).served;
  check("Documented behaviour", "IoT Core: 300,000 devices every 10 s (30,000 msg/s) are throttled to the publish quota", "20,000 msg/s", `${fmt(s1)} msg/s`, near(s1, 20000, 0.001), DOCS.iot);
  const g2 = iot(600000, 60);
  const s2 = last(run(g2, { retries: "none" }), g2.key("iot"));
  check("Documented behaviour", "IoT Core: 600,000 devices against the 500,000 connection quota", "500,000 connected; 10,000 × 5/6 = 8,333 msg/s", `${fmt(s2.connections)} connected; ${fmt(s2.served)} msg/s`, near(s2.connections, 500000, 0.001) && near(s2.served, 8333.3, 0.002), DOCS.iot);
  const g3 = iot(300000, 60, { maxConnections: 1000000 });
  const r3 = run(g3, { azOutageAt: 2, retries: "none" });
  const after = r3.ticks.filter((t) => t.t >= 120);
  const back = after.findIndex((t) => t.nodes[g3.key("iot")].connections >= 300000 - 1);
  const seconds = back < 0 ? Infinity : back * TICK_S;
  const expected = (300000 * 0.33) / 3000;
  check("Documented behaviour", "IoT Core: 99,000 devices dropped by an AZ loss reconnect at 3,000/s", `about ${expected.toFixed(0)} s (±1 step)`, `${seconds} s`, Math.abs(seconds - expected) <= TICK_S, DOCS.iot);
}

// 3. Published measurements against the catalog's built-in figures.
{
  // lambda-perf, 2026-11-25: hello-world Node.js 22 cold starts, 10 per configuration.
  const node22x86 = [142.19, 138.69, 112.55, 139.16, 110.71, 115.64, 136.21, 134.83, 145.63, 151.16];
  const avg = node22x86.reduce((a, b) => a + b, 0) / node22x86.length;
  const initMs = Number(def("lambda").defaults.initMs);
  check("Benchmarks", "Lambda cold start default vs a measured Node.js 22 hello-world init", `≥ ${avg.toFixed(0)} ms (a real function loads more than hello-world) and ≤ 1 s`, `${initMs} ms`, initMs >= avg && initMs <= 1000, "https://github.com/maxday/lambda-perf (data/2026/2026-11-25.json, nodejs22.x x86_64 512 MB)");
  const ddb = def("dynamodb").latency({});
  check("Benchmarks", "DynamoDB base latency", "single-digit milliseconds", `${ddb} ms`, ddb >= 1 && ddb < 10, "https://aws.amazon.com/dynamodb/");
}

// 4. Engine speed.
for (const [dname, make] of Object.entries(DESIGNS)) {
  const g = make();
  const t0 = performance.now();
  for (let i = 0; i < 3; i++) simulate(g, { ...DEFAULT_SETTINGS });
  const ms = (performance.now() - t0) / 3;
  const budget = g.nodes.length > 100 ? 3000 : 1000;
  check("Engine speed", `${dname} (${g.nodes.length} services), 10-minute spike run`, `< ${budget} ms`, `${ms.toFixed(0)} ms`, ms < budget);
}

export const simChecks = out;
