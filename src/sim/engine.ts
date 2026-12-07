import { def, maxConnections } from "../model/catalog";
import type { ArchEdge, ArchNode, Graph } from "../model/types";

export type Profile = "steady" | "ramp" | "spike" | "wave";

export interface SimSettings {
  profile: Profile;
  /** Peak multiplier applied to every source's baseline. */
  peak: number;
  /** Simulated minutes. */
  minutes: number;
  /** Minute at which one AZ fails, or null. */
  azOutageAt: number | null;
  /** Nodes switched off for the whole run. */
  failed: string[];
  /** How synchronous callers retry throttled or failed calls. */
  retries: RetryMode;
}

export type RetryMode = "none" | "sdk" | "aggressive";

export const DEFAULT_SETTINGS: SimSettings = {
  profile: "spike",
  peak: 5,
  minutes: 10,
  azOutageAt: null,
  failed: [],
  retries: "sdk",
};

export const TICK_S = 5;

export interface NodeTick {
  offered: number;
  served: number;
  dropped: number;
  capacity: number;
  util: number;
  latency: number;
  backlog: number;
  queueAge: number;
  connections: number;
  connLimit: number;
  scale: number;
  down: boolean;
  /** Extra calls per second caused by caller retries. */
  retryRps: number;
  /** Share of calls that hit a cold execution environment (Lambda). */
  coldShare: number;
}

export interface Tick {
  t: number;
  load: number;
  nodes: Record<string, NodeTick>;
  edges: Record<string, number>;
  entryRps: number;
  okRps: number;
  success: number;
  p50: number;
  p99: number;
}

export interface NodeSummary {
  peakUtil: number;
  avgRps: number;
  peakRps: number;
  dropped: number;
  served: number;
  maxBacklog: number;
  maxQueueAge: number;
  maxConnections: number;
  connLimit: number;
  maxScale: number;
  downTicks: number;
  /** List-price estimate for a month at the baseline load. */
  monthlyCost: number;
  /** List-price cost of one hour at the run's peak. */
  peakHourCost: number;
  maxRetryRps: number;
}

export interface SimResult {
  ticks: Tick[];
  nodes: Record<string, NodeSummary>;
  totals: {
    requests: number;
    failed: number;
    successRate: number;
    peakP99: number;
    p50AtPeak: number;
    peakEntryRps: number;
    monthlyCost: number;
    peakHourCost: number;
    retryShare: number;
    bottleneck: string | null;
  };
  settings: SimSettings;
}

function loadAt(p: SimSettings, t: number, total: number): number {
  const x = t / total;
  switch (p.profile) {
    case "steady":
      return 1;
    case "ramp":
      return 0.25 + (p.peak - 0.25) * x;
    case "spike":
      return x >= 0.35 && x < 0.55 ? p.peak : 1;
    case "wave":
      return 1 + (p.peak - 1) * (0.5 - 0.5 * Math.cos(x * Math.PI * 4));
  }
}

export function topoOrder(g: Graph): string[] {
  const indeg = new Map<string, number>(g.nodes.map((n) => [n.id, 0]));
  for (const e of g.edges) indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
  const q = g.nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id);
  const out: string[] = [];
  const outs = outgoing(g);
  while (q.length) {
    const id = q.shift()!;
    out.push(id);
    for (const e of outs.get(id) ?? []) {
      const d = (indeg.get(e.target) ?? 0) - 1;
      indeg.set(e.target, d);
      if (d === 0) q.push(e.target);
    }
  }
  for (const n of g.nodes) if (!out.includes(n.id)) out.push(n.id);
  return out;
}

export function outgoing(g: Graph) {
  const m = new Map<string, ArchEdge[]>();
  for (const e of g.edges) {
    if (!m.has(e.source)) m.set(e.source, []);
    m.get(e.source)!.push(e);
  }
  return m;
}

export function incoming(g: Graph) {
  const m = new Map<string, ArchEdge[]>();
  for (const e of g.edges) {
    if (!m.has(e.target)) m.set(e.target, []);
    m.get(e.target)!.push(e);
  }
  return m;
}

/** Managed services limited by a token-bucket quota: excess is rejected, served calls keep their latency. */
const QUOTA_BOUND = new Set([
  "apigw", "bedrock", "cognito", "sns", "eventbridge", "sfn", "secrets", "kms", "appsync", "ses", "cloudfront", "waf", "route53", "dsql", "firehose",
  "agentcore-runtime", "agentcore-gateway", "agentcore-memory", "agentcore-identity", "agentcore-code", "agentcore-browser",
]);

/** Queueing inflation of service time as utilisation rises (pooled servers). */
function inflation(rho: number) {
  if (rho >= 1) return 4;
  const r = Math.max(0, rho);
  return Math.min(4, 1 + (0.15 * r ** 8) / (1 - r));
}

function unitOf(n: ArchNode) {
  const c = n.data.config;
  if (n.data.service === "ecs") return { per: Number(c.rpsPerTask), base: Number(c.tasks), max: Number(c.maxTasks), warm: 60 };
  if (n.data.service === "ec2") return { per: Number(c.rpsPerInstance), base: Number(c.instances), max: Number(c.maxInstances), warm: 180 };
  if (n.data.service === "eks") return { per: Number(c.rpsPerPod), base: Number(c.pods), max: Number(c.maxPods), warm: 60 };
  if (n.data.service === "dynamodb" && c.mode === "provisioned") return { per: 0, base: 1, max: 4, warm: 120 };
  return null;
}

/** Callers that run an AWS SDK (or a client SDK) and retry throttles and 5xx. */
const SDK_CALLERS = new Set(["users", "lambda", "ecs", "ec2", "eks", "agentcore-runtime", "sfn"]);
/** Sources whose calls into Lambda are asynchronous invocations, queued and retried by Lambda. */
const ASYNC_INVOKERS = new Set(["sns", "eventbridge", "s3"]);
/** Event-source mappings that poll a buffer and invoke Lambda in batches. */
const POLLED = new Set(["sqs", "kinesis", "msk"]);

const WARMUP_TICKS = 36; // 3 minutes at the baseline, so pollers, environments and peaks settle first.
const LAMBDA_ENV_STEP = (1000 / 10) * TICK_S; // 1,000 environments per 10 s per function
const LAMBDA_RPS_STEP = (10000 / 10) * TICK_S; // or 10,000 req/s per 10 s
const SQS_POLLER_STEP = (300 / 60) * TICK_S; // up to 300 concurrent invokes added per minute
const SQS_POLLER_MAX = 1250;

/**
 * Extra attempts per first attempt, given the share of attempts that fail.
 * SDK standard mode (2026): 3 attempts; a 500-token retry quota per client that a throttling retry costs 5 of
 * and a first-try success refunds 1 of. When failures outrun refunds the quota empties and retries stop.
 */
function retryExtra(f: number, mode: RetryMode) {
  if (mode === "none" || f <= 0) return 0;
  if (mode === "aggressive") return f + f ** 2 + f ** 3 + f ** 4;
  const wanted = f + f * f;
  const funded = (1 - f) / 5;
  return f <= 1 / 6 ? wanted : Math.min(wanted, funded);
}

/** What a retrying caller sees of a call that fails `cf` of the time: full-jitter backoff from a 1 s base on throttles. */
function retried(cf: number, mode: RetryMode) {
  if (cf <= 0 || mode === "none") return { cs: 1 - Math.max(0, cf), delay50: 0, delay99: 0 };
  const k = Math.min(mode === "aggressive" ? 4 : 2, retryExtra(cf, mode) / cf);
  return {
    cs: 1 - cf ** (1 + k),
    delay50: cf * 500,
    delay99: cf > 0.01 ? 1000 * Math.min(k, 1) + 2000 * Math.max(0, Math.min(k, 2) - 1) : 0,
  };
}

export function simulate(g: Graph, settings: SimSettings): SimResult {
  const order = topoOrder(g);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const outs = outgoing(g);
  const ins = incoming(g);
  const totalTicks = Math.max(1, Math.round((settings.minutes * 60) / TICK_S));
  const failed = new Set(settings.failed);
  const mode: RetryMode = settings.retries ?? "sdk";
  const svc = (id: string) => byId.get(id)!.data.service;
  const num = (n: ArchNode, k: string) => Number(n.data.config[k] ?? 0);

  // Per-node state carried across ticks.
  const backlog = new Map<string, number>();
  const asyncBacklog = new Map<string, number>();
  const scale = new Map<string, number>();
  const pendingScale = new Map<string, { at: number; to: number }>();
  const lastFail = new Map<string, number>();
  // Share of calls into a node that failed end to end last tick, including failures a proxy passed back.
  const lastPathFail = new Map<string, number>();
  const lambdaWarm = new Map<string, number>();
  const lambdaRps = new Map<string, number>();
  const poller = new Map<string, number>();
  const tokens = new Map<string, number>();
  const iotConnected = new Map<string, number>();
  const iotOutageSeen = new Set<string>();
  const ddbPeak = new Map<string, { r: number; w: number; history: { t: number; r: number; w: number }[] }>();
  for (const n of g.nodes) {
    scale.set(n.id, 1);
    if (n.data.service === "apigw") tokens.set(n.id, num(n, "burst") || 5000);
  }

  const ticks: Tick[] = [];
  const warm: Record<string, { served: number; n: number; scale: number }> = {};

  for (let i = -WARMUP_TICKS; i < totalTicks; i++) {
    const recording = i >= 0;
    const t = i * TICK_S;
    const minute = t / 60;
    const load = recording ? loadAt(settings, i, totalTicks) : 1;
    const outage = recording && settings.azOutageAt !== null && minute >= settings.azOutageAt;
    const sinceOutage = outage ? t - settings.azOutageAt! * 60 : -1;

    const inflow = new Map<string, number>();
    const asyncInflow = new Map<string, number>();
    const retryIn = new Map<string, number>();
    const edgeRps: Record<string, number> = {};
    const nodes: Record<string, NodeTick> = {};

    // Capacity first, so buffers know how fast their consumers drain.
    const cap = new Map<string, number>();
    for (const n of g.nodes) {
      const d = def(n.data.service);
      const p = pendingScale.get(n.id);
      if (p && t >= p.at) {
        scale.set(n.id, p.to);
        pendingScale.delete(n.id);
      }
      let c = d.capacity(n.data.config) * (scale.get(n.id) ?? 1);
      if (n.data.service === "elasticache-serverless") {
        const ecpu = Math.max(1, num(n, "ecpuPerRequest"));
        c = Math.min(c, (30000 * (scale.get(n.id) ?? 1)) / ecpu);
      }
      if (n.data.service === "lambda") {
        // Per-function scaling rate: environments and request rate can only grow so fast.
        const dur = Math.max(1, num(n, "durationMs"));
        const limitEnv = num(n, "concurrency");
        const warmEnv = lambdaWarm.get(n.id) ?? limitEnv; // first warm-up tick starts unconstrained
        const envCap = (Math.min(limitEnv, warmEnv + LAMBDA_ENV_STEP) * 1000) / dur;
        const rpsCap = (lambdaRps.get(n.id) ?? Infinity) + LAMBDA_RPS_STEP;
        c = Math.min(c, envCap, rpsCap);
      }
      if (n.data.service === "apigw") {
        const rate = num(n, "throttle");
        c = Math.min(c, rate + (tokens.get(n.id) ?? 0) / TICK_S);
      }
      if (n.data.service === "dynamodb" && n.data.config.mode === "ondemand") {
        const pk = ddbPeak.get(n.id);
        const r = num(n, "readShare");
        if (pk) {
          const rCap = Math.max(num(n, "warmRead"), 2 * pk.r);
          const wCap = Math.max(num(n, "warmWrite"), 2 * pk.w);
          c = Math.min(c, r > 0 ? rCap / r : Infinity, r < 1 ? wCap / (1 - r) : Infinity);
        }
      }
      if (outage) {
        c *= d.azSurvival(n.data.config);
        const gap = d.failoverSeconds?.(n.data.config) ?? 0;
        if (gap > 0 && sinceOutage < gap) c = 0;
      }
      if (recording && failed.has(n.id)) c = 0;
      cap.set(n.id, c);
    }

    for (const id of order) {
      const n = byId.get(id)!;
      const d = def(n.data.service);
      const c = n.data.config;
      let offered = inflow.get(id) ?? 0;
      if (d.source) offered = (d.sourceRps ? d.sourceRps(c) : Number(c.rps)) * load;
      let capacity = cap.get(id)!;
      let connections = 0;
      let connLimit = 0;
      let coldShare = 0;

      if (n.data.service === "rds") {
        connLimit = maxConnections(String(c.instanceClass));
        for (const e of ins.get(id) ?? []) {
          const src = byId.get(e.source)!;
          const rps = edgeRps[e.id] ?? 0;
          if (src.data.service === "lambda") connections += (rps / Math.max(e.data.ratio, 0.01)) * (num(src, "durationMs") / 1000);
          else if (src.data.service === "ecs") connections += num(src, "tasks") * (scale.get(src.id) ?? 1) * 10;
          else if (src.data.service === "ec2") connections += num(src, "instances") * (scale.get(src.id) ?? 1) * 20;
          else if (src.data.service === "eks") connections += num(src, "pods") * (scale.get(src.id) ?? 1) * 10;
          else if (src.data.service === "rdsproxy") connections += Math.min(connLimit * 0.5, 50 + rps * 0.004);
          else connections += rps * 0.01;
        }
        if (connections > connLimit && connections > 0) capacity *= connLimit / connections;
      }

      if (n.data.service === "iot-core") {
        // Devices hold MQTT connections. Those beyond the connection quota never connect; after an AZ loss a share
        // drops and reconnects no faster than the connect quota. Messages from unconnected devices are lost.
        const devices = (ins.get(id) ?? []).reduce((sum, e) => {
          const src = byId.get(e.source)!;
          return sum + (src.data.service === "iot-devices" ? num(src, "devices") : 0);
        }, 0);
        if (devices > 0) {
          const reachable = Math.min(devices, num(n, "maxConnections"));
          let conn = iotConnected.get(id) ?? reachable;
          if (outage && !iotOutageSeen.has(id)) {
            iotOutageSeen.add(id);
            conn *= 1 - num(n, "azDropShare");
          }
          conn = Math.min(reachable, conn + num(n, "connectQuota") * TICK_S);
          iotConnected.set(id, conn);
          connections = conn;
          connLimit = devices;
          capacity = Math.min(capacity, offered * (conn / devices));
        }
      }

      const outEdges = (outs.get(id) ?? []).filter((e) => !def(svc(e.target)).passive);
      let served = 0;
      let dropped = 0;
      let queued = 0;
      let queueAge = 0;
      let forward = 0;
      const drainedTo = new Map<string, number>();

      if (d.passive) {
        served = 0;
      } else if (d.source) {
        served = offered;
        forward = offered;
      } else if (d.buffer && !d.fanout) {
        const accepted = Math.min(offered, capacity);
        dropped = offered - accepted;
        const prev = backlog.get(id) ?? 0;
        const available = prev + accepted * TICK_S;
        // How fast each consumer can drain, in messages per second.
        const consumerCaps = outEdges.map((e) => {
          const target = byId.get(e.target)!;
          const tcap = (cap.get(e.target) ?? 0) / Math.max(e.data.ratio, 0.01);
          if (target.data.service !== "lambda" || !POLLED.has(n.data.service)) return tcap;
          const batch = Math.max(1, num(n, "batchSize") || 1);
          const dur = Math.max(1, num(target, "durationMs"));
          let conc: number;
          if (n.data.service === "sqs") {
            const cur = poller.get(e.id) ?? 5;
            let max = SQS_POLLER_MAX;
            if (num(n, "maxConcurrency") > 0) max = Math.min(max, num(n, "maxConcurrency"));
            if (c.fifo) max = Math.min(max, Math.max(1, num(n, "messageGroups")));
            const demandConc = ((available / TICK_S) * dur) / 1000 / batch;
            const next = demandConc > cur ? Math.min(max, cur + SQS_POLLER_STEP) : Math.max(Math.min(5, max), Math.min(cur, demandConc * 1.2));
            poller.set(e.id, next);
            conc = next;
          } else if (n.data.service === "kinesis") {
            conc = num(n, "shards") * Math.max(1, num(n, "parallelization") || 1);
          } else {
            conc = num(n, "partitions");
          }
          // Each concurrent batch also takes a slot from the function's own capacity.
          return Math.min((conc * 1000) / dur, tcap) * batch;
        });
        const consumerCap = d.stream ? Math.min(...consumerCaps, Infinity) : consumerCaps.reduce((s2, x) => s2 + x, 0);
        const drained = outEdges.length ? Math.min(available, consumerCap * TICK_S) : 0;
        queued = outEdges.length ? available - drained : 0;
        backlog.set(id, queued);
        served = accepted;
        forward = drained / TICK_S;
        queueAge = forward > 0 ? queued / forward : queued > 0 ? Infinity : 0;
        // Stream consumers each read everything; queue consumers split in proportion to their speed.
        const totalCap = consumerCaps.reduce((s2, x) => s2 + x, 0) || 1;
        outEdges.forEach((e, k) => drainedTo.set(e.id, d.stream ? forward : forward * (consumerCaps[k] / totalCap)));
      } else if (n.data.service === "lambda") {
        // Synchronous callers get rejections; async invokers' events wait in Lambda's own queue and retry.
        const asyncIn = (asyncInflow.get(id) ?? 0) + (asyncBacklog.get(id) ?? 0) / TICK_S;
        const syncIn = Math.max(0, offered - (asyncInflow.get(id) ?? 0));
        const demand = syncIn + asyncIn;
        served = Math.min(demand, capacity);
        const syncServed = demand > 0 ? served * (syncIn / demand) : 0;
        const asyncServed = served - syncServed;
        dropped = syncIn - syncServed;
        const left = Math.max(0, asyncIn - asyncServed) * TICK_S;
        asyncBacklog.set(id, left);
        queued = left;
        queueAge = asyncServed > 0 ? left / asyncServed : left > 0 ? Infinity : 0;
        offered = syncIn + asyncIn;
        forward = served;
        const dur = Math.max(1, num(n, "durationMs"));
        const used = (served * dur) / 1000;
        const before = lambdaWarm.get(id) ?? 0;
        const fresh = Math.max(0, used - before);
        coldShare = served > 0 ? Math.min(1, fresh / (served * TICK_S)) : 0;
        lambdaWarm.set(id, Math.max(before, used));
        lambdaRps.set(id, Math.max(lambdaRps.get(id) ?? 0, served));
      } else {
        served = Math.min(offered, capacity);
        dropped = offered - served;
        forward = d.cache ? served * (1 - Number(c.hitRatio ?? 0)) : served;
        if (n.data.service === "apigw") {
          const rate = num(n, "throttle");
          const burst = num(n, "burst") || 5000;
          tokens.set(id, Math.max(0, Math.min(burst, (tokens.get(id) ?? burst) + (rate - served) * TICK_S)));
        }
      }

      // Distribute downstream. Fan-out services copy; competing consumers split by speed.
      for (const e of outEdges) {
        const target = byId.get(e.target)!;
        const td = def(target.data.service);
        const base = drainedTo.has(e.id) ? drainedTo.get(e.id)! : forward;
        let rps = base * e.data.ratio;
        edgeRps[e.id] = rps;
        // Polled batches arrive as invocations, not messages.
        if (target.data.service === "lambda" && POLLED.has(n.data.service)) {
          const batch = Math.max(1, num(n, "batchSize") || 1);
          const effBatch = queued > batch ? batch : Math.max(1, Math.min(batch, rps / Math.max(1, poller.get(e.id) ?? 1)));
          rps = rps / effBatch;
        }
        // Synchronous SDK callers retry what failed last tick.
        if (!td.buffer && !td.passive && SDK_CALLERS.has(n.data.service)) {
          const extra = retryExtra(lastPathFail.get(e.target) ?? lastFail.get(e.target) ?? 0, mode) * rps;
          retryIn.set(e.target, (retryIn.get(e.target) ?? 0) + extra);
          rps += extra;
        }
        inflow.set(e.target, (inflow.get(e.target) ?? 0) + rps);
        if (target.data.service === "lambda" && ASYNC_INVOKERS.has(n.data.service)) asyncInflow.set(e.target, (asyncInflow.get(e.target) ?? 0) + rps);
      }

      if (n.data.service === "elasticache-serverless" && i % 30 === 0) {
        const curScale = scale.get(id) ?? 1;
        if (offered > capacity * 0.5 && 30000 * curScale < Number(c.maxEcpu)) scale.set(id, curScale * 2);
      }
      if (n.data.service === "dynamodb" && c.mode === "ondemand") {
        const r = num(n, "readShare");
        const pk = ddbPeak.get(id) ?? { r: 0, w: 0, history: [] };
        pk.history.push({ t, r: served * r, w: served * (1 - r) });
        // The previous peak counts once it is 30 minutes old; the warm-up stands for steady traffic before the run.
        for (const h of pk.history) if (h.t <= t - 1800 || h.t < 0) { pk.r = Math.max(pk.r, h.r); pk.w = Math.max(pk.w, h.w); }
        pk.history = pk.history.filter((h) => !(h.t <= t - 1800 || h.t < 0));
        ddbPeak.set(id, pk);
      }

      const util = capacity > 0 ? (d.buffer && !d.fanout ? Math.min(offered / capacity, 1) : offered / capacity) : offered > 0 ? Infinity : 0;
      lastFail.set(id, offered > 0 ? dropped / offered : capacity === 0 ? 1 : 0);
      nodes[id] = {
        offered,
        served,
        dropped,
        capacity,
        util: d.source || d.passive ? 0 : util,
        latency: d.latency(c) * (QUOTA_BOUND.has(n.data.service) ? 1 : inflation(util)),
        backlog: queued,
        queueAge: Number.isFinite(queueAge) ? queueAge : 1e6,
        connections,
        connLimit,
        scale: scale.get(id) ?? 1,
        down: capacity === 0 && !d.source && !d.passive,
        retryRps: retryIn.get(id) ?? 0,
        coldShare,
      };

      // Target-tracking auto scaling at 60% utilisation, with warm-up delay.
      const u = unitOf(n);
      if (u && Boolean(c.autoscale) && !pendingScale.has(id) && i % 6 === 0) {
        const cur = scale.get(id) ?? 1;
        if (n.data.service === "dynamodb") {
          const want = Math.min(u.max, Math.max(1, (cur * util) / 0.7));
          if (Math.abs(want - cur) / cur > 0.1) pendingScale.set(id, { at: t + u.warm, to: want });
        } else {
          const unitsNeeded = Math.ceil(offered / (u.per * 0.6));
          const wantUnits = Math.min(u.max, Math.max(u.base, unitsNeeded));
          const want = wantUnits / u.base;
          if (Math.abs(want - cur) > 1e-6) pendingScale.set(id, { at: t + u.warm, to: want });
        }
      }
    }

    if (!recording) {
      for (const n of g.nodes) {
        const w = (warm[n.id] ??= { served: 0, n: 0, scale: 1 });
        if (i >= -WARMUP_TICKS / 2) {
          w.served += nodes[n.id].served;
          w.n += 1;
          w.scale = nodes[n.id].scale;
        }
      }
      continue;
    }

    // End-to-end success and latency, walking back from sinks.
    const ok = new Map<string, number>();
    const p50 = new Map<string, number>();
    const p99 = new Map<string, number>();
    for (const id of [...order].reverse()) {
      const n = byId.get(id)!;
      const d = def(n.data.service);
      const nt = nodes[id];
      if (d.passive) {
        ok.set(id, 1);
        p50.set(id, 0);
        p99.set(id, 0);
        continue;
      }
      const f = nt.offered > 0 ? nt.dropped / nt.offered : nt.down ? 1 : 0;
      let s2 = 1 - f;
      let l50 = nt.latency;
      let l99 = nt.latency * (QUOTA_BOUND.has(n.data.service) ? 1.8 : 1.8 + 1.2 * Math.min(nt.util, 1) ** 4);
      if (nt.coldShare > 0.01) l99 += Number(n.data.config.initMs ?? 0);
      if (nt.coldShare > 0.5) l50 += Number(n.data.config.initMs ?? 0);
      // IoT Core acknowledges a publish before its rule actions run, so action failures don't fail the device.
      if (!(d.buffer && !d.fanout) && n.data.service !== "iot-core") {
        const miss = d.cache ? 1 - Number(n.data.config.hitRatio ?? 0) : 1;
        for (const e of outs.get(id) ?? []) {
          const child = byId.get(e.target)!;
          const cd = def(child.data.service);
          if (cd.passive) continue;
          const asyncBoundary = cd.buffer && !cd.fanout;
          const callCount = Math.max(1, e.data.ratio) * miss;
          let cs = ok.get(e.target) ?? 1;
          let delay50 = 0;
          let delay99 = 0;
          // Failure of the whole call behind this edge, so a 503 an ALB or API passes back is retried too.
          if (!asyncBoundary && SDK_CALLERS.has(n.data.service)) ({ cs, delay50, delay99 } = retried(1 - cs, mode));
          const w = Math.min(1, e.data.ratio) * miss;
          s2 *= 1 - w * (1 - cs);
          l50 += ((asyncBoundary ? nodes[e.target].latency : p50.get(e.target) ?? 0) + delay50) * callCount;
          l99 += ((asyncBoundary ? nodes[e.target].latency * 2 : p99.get(e.target) ?? 0) + delay99) * callCount;
          if (d.fanout) break; // publishers wait for the bus, not each subscriber
        }
      }
      ok.set(id, Math.max(0, Math.min(1, s2)));
      lastPathFail.set(id, 1 - ok.get(id)!);
      p50.set(id, l50);
      p99.set(id, l99);
    }

    let entryRps = 0;
    let okRps = 0;
    let lat50 = 0;
    let lat99 = 0;
    for (const n of g.nodes) {
      if (!def(n.data.service).source) continue;
      const kids = (outs.get(n.id) ?? []).filter((e) => !def(svc(e.target)).passive);
      const offered = nodes[n.id].offered;
      entryRps += offered;
      if (!kids.length) continue;
      const share = 1 / kids.length;
      const sdk = SDK_CALLERS.has(n.data.service) && !def(svc(n.id)).buffer;
      for (const e of kids) {
        const r = sdk && !def(svc(e.target)).buffer ? retried(1 - (ok.get(e.target) ?? 1), mode) : { cs: ok.get(e.target) ?? 1, delay50: 0, delay99: 0 };
        okRps += offered * share * r.cs;
        lat50 = Math.max(lat50, (p50.get(e.target) ?? 0) + r.delay50);
        lat99 = Math.max(lat99, (p99.get(e.target) ?? 0) + r.delay99);
      }
    }

    ticks.push({ t, load, nodes, edges: edgeRps, entryRps, okRps, success: entryRps > 0 ? okRps / entryRps : 1, p50: lat50, p99: lat99 });
  }

  const summary: Record<string, NodeSummary> = {};
  const scaled = (n: ArchNode, sc: number) => {
    const cfg = { ...n.data.config };
    if (n.data.service === "ecs") cfg.tasks = Number(cfg.tasks) * sc;
    if (n.data.service === "ec2") cfg.instances = Number(cfg.instances) * sc;
    if (n.data.service === "eks") cfg.pods = Number(cfg.pods) * sc;
    return cfg;
  };
  for (const n of g.nodes) {
    const d = def(n.data.service);
    const rows = ticks.map((tk) => tk.nodes[n.id]);
    const avgRps = rows.reduce((a, r) => a + r.served, 0) / rows.length;
    const w = warm[n.id];
    const baseRps = w && w.n ? w.served / w.n : avgRps;
    const peakRow = rows.reduce((a, r) => (r.served > a.served ? r : a), rows[0]);
    summary[n.id] = {
      peakUtil: Math.max(0, ...rows.map((r) => (Number.isFinite(r.util) ? r.util : 10))),
      avgRps,
      peakRps: Math.max(0, ...rows.map((r) => r.offered)),
      dropped: rows.reduce((a, r) => a + r.dropped * TICK_S, 0),
      served: rows.reduce((a, r) => a + r.served * TICK_S, 0),
      maxBacklog: Math.max(0, ...rows.map((r) => r.backlog)),
      maxQueueAge: Math.max(0, ...rows.map((r) => r.queueAge)),
      maxConnections: Math.max(0, ...rows.map((r) => r.connections)),
      connLimit: rows[0]?.connLimit ?? 0,
      maxScale: Math.max(1, ...rows.map((r) => r.scale)),
      downTicks: rows.filter((r) => r.down && r.offered > 0).length,
      monthlyCost: d.cost(scaled(n, w?.scale ?? 1), baseRps),
      peakHourCost: d.cost(scaled(n, peakRow?.scale ?? 1), peakRow?.served ?? 0) / 730,
      maxRetryRps: Math.max(0, ...rows.map((r) => r.retryRps)),
    };
  }

  const requests = ticks.reduce((a, tk) => a + tk.entryRps * TICK_S, 0);
  const okTotal = ticks.reduce((a, tk) => a + tk.okRps * TICK_S, 0);
  const peakTick = ticks.reduce((a, b) => (b.entryRps > a.entryRps ? b : a), ticks[0]);
  const retryCalls = ticks.reduce((a, tk) => a + Object.values(tk.nodes).reduce((b, nt) => b + nt.retryRps * TICK_S, 0), 0);
  const allCalls = ticks.reduce((a, tk) => a + Object.values(tk.nodes).reduce((b, nt) => b + nt.offered * TICK_S, 0), 0);
  let bottleneck: string | null = null;
  let worst = 0;
  for (const n of g.nodes) {
    const d = def(n.data.service);
    if (d.source || d.passive) continue;
    const u = summary[n.id].peakUtil;
    if (u > worst) {
      worst = u;
      bottleneck = n.id;
    }
  }

  return {
    ticks,
    nodes: summary,
    totals: {
      requests,
      failed: requests - okTotal,
      successRate: requests > 0 ? okTotal / requests : 1,
      peakP99: Math.max(0, ...ticks.map((tk) => tk.p99)),
      p50AtPeak: peakTick?.p50 ?? 0,
      peakEntryRps: peakTick?.entryRps ?? 0,
      monthlyCost: Object.values(summary).reduce((a, x) => a + x.monthlyCost, 0),
      peakHourCost: Object.values(summary).reduce((a, x) => a + x.peakHourCost, 0),
      retryShare: allCalls > 0 ? retryCalls / allCalls : 0,
      bottleneck: worst > 0.7 ? bottleneck : null,
    },
    settings,
  };
}
