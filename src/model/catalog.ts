import type { Category, ServiceDef } from "./types";
import { AGENTCORE } from "./catalog-agentcore";
import { MORE_SERVICES } from "./catalog-more";
import { HOURS, MONTH_S, azs, b, encrypted, n, perMillion, s, spreadSurvival } from "./helpers";

const ec2Types: Record<string, { hr: number; label: string }> = {
  "t3.medium": { hr: 0.0416, label: "t3.medium" },
  "m7g.large": { hr: 0.0816, label: "m7g.large" },
  "c7g.xlarge": { hr: 0.145, label: "c7g.xlarge" },
  "m7i.2xlarge": { hr: 0.4032, label: "m7i.2xlarge" },
};

const dbClasses: Record<string, { hr: number; qps: number; conns: number }> = {
  "db.t4g.medium": { hr: 0.065, qps: 800, conns: 410 },
  "db.r6g.large": { hr: 0.225, qps: 3000, conns: 1700 },
  "db.r6g.xlarge": { hr: 0.45, qps: 6000, conns: 3400 },
  "db.r6g.2xlarge": { hr: 0.899, qps: 12000, conns: 5000 },
};

const cacheTypes: Record<string, { hr: number; ops: number }> = {
  "cache.t4g.medium": { hr: 0.052, ops: 50000 },
  "cache.r7g.large": { hr: 0.1752, ops: 150000 },
  "cache.r7g.xlarge": { hr: 0.3496, ops: 300000 },
};

export const DB_CLASSES = dbClasses;

const opts = (rec: Record<string, unknown>) =>
  Object.keys(rec).map((k) => ({ value: k, label: k }));

const CORE: ServiceDef[] = [
  {
    type: "users",
    label: "Users",
    code: "USR",
    category: "client",
    blurb: "Where traffic comes from",
    source: true,
    defaults: { rps: 300, label: "Web and mobile clients" },
    fields: [
      { key: "rps", label: "Baseline load", kind: "number", unit: "req/s", min: 1, max: 500000, step: 50 },
      { key: "label", label: "Description", kind: "text" },
    ],
    capacity: () => Infinity,
    latency: () => 0,
    azSurvival: () => 1,
    cost: () => 0,
    deployable: false,
    basis: "The load profile in Simulate scales this baseline.",
  },
  {
    type: "route53",
    label: "Route 53",
    code: "R53",
    category: "edge",
    blurb: "DNS and health-checked routing",
    defaults: { healthChecks: true },
    fields: [{ key: "healthChecks", label: "Health checks", kind: "toggle" }],
    capacity: () => 1e7,
    latency: () => 1,
    azSurvival: () => 1,
    cost: (_c, rps) => 0.5 + perMillion(rps, 0.4),
    deployable: false,
    assumptions: ["Treated as unlimited."],
    basis: "Global service with a 100% availability SLA; queries $0.40 per million.",
  },
  {
    type: "cloudfront",
    label: "CloudFront",
    code: "CF",
    category: "edge",
    blurb: "CDN, forwards cache misses",
    cache: true,
    defaults: { hitRatio: 0.85 },
    fields: [
      { key: "hitRatio", label: "Cache hit ratio", kind: "number", min: 0, max: 0.99, step: 0.05, help: "Share of requests served from the edge" },
    ],
    capacity: () => 250000,
    latency: () => 12,
    azSurvival: () => 1,
    cost: (_c, rps) => perMillion(rps, 1.0),
    deployable: true,
    basis: "250,000 requests/s per distribution by default (flat-rate plans are exempt); HTTPS $0.01 per 10,000, first 10 million a month free.",
  },
  {
    type: "waf",
    label: "AWS WAF",
    code: "WAF",
    category: "security",
    blurb: "Web ACL in front of an entry point",
    defaults: { rules: 5, rateLimit: 2000 },
    fields: [
      { key: "rules", label: "Rules", kind: "number", min: 1, max: 100, step: 1 },
      { key: "rateLimit", trust: "documented", label: "Rate rule per IP", kind: "number", unit: "req/5 min", min: 100, max: 2000000000, step: 100 },
    ],
    capacity: () => 1e7,
    latency: () => 1,
    azSurvival: () => 1,
    cost: (c, rps) => 5 + n(c, "rules") + perMillion(rps, 0.6),
    deployable: false,
    assumptions: ["Treated as unlimited; AWS WAF scales with its protected resource."],
    basis: "$5 per web ACL, $1 per rule and $0.60 per million requests a month until 2027-01-31; from 2027-02-01 the ACL and rule charges end and each ACL includes 2,500 WCUs.",
  },
  {
    type: "apigw",
    label: "API Gateway",
    code: "APIGW",
    category: "edge",
    blurb: "HTTP API, throttled per account",
    defaults: { flavor: "http", throttle: 10000, burst: 5000, auth: "none" },
    fields: [
      { key: "flavor", label: "API type", kind: "select", options: [{ value: "http", label: "HTTP API" }, { value: "rest", label: "REST API" }] },
      { key: "throttle", trust: "documented", label: "Throttle", kind: "number", unit: "req/s", min: 1, max: 100000, step: 500, help: "Account default is 10,000 req/s per Region" },
      { key: "burst", label: "Burst bucket", kind: "number", unit: "requests", min: 1, max: 100000, step: 500, trust: "documented", help: "Token bucket of 5,000 per account; set by AWS, not adjustable" },
      { key: "auth", label: "Authorizer", kind: "select", options: [{ value: "none", label: "None" }, { value: "iam", label: "IAM" }, { value: "jwt", label: "JWT (Cognito)" }, { value: "lambda", label: "Lambda" }] },
    ],
    capacity: (c) => n(c, "throttle"),
    latency: (c) => (s(c, "flavor") === "rest" ? 18 : 9),
    azSurvival: () => 1,
    cost: (c, rps) => perMillion(rps, s(c, "flavor") === "rest" ? 3.5 : 1.0),
    deployable: true,
    basis: "A token bucket per account and Region: 10,000 req/s refill with a 5,000-request burst, shared by HTTP, REST and WebSocket APIs. HTTP $1.00, REST $3.50 per million.",
  },
  {
    type: "alb",
    label: "Application Load Balancer",
    code: "ALB",
    category: "edge",
    blurb: "Layer 7 load balancer across AZs",
    defaults: { tls: true, newConnShare: 0.1, kbPerRequest: 20 },
    fields: [
      { key: "tls", label: "HTTPS listener", kind: "toggle" },
      { key: "newConnShare", label: "New connections per request", kind: "number", min: 0, max: 1, step: 0.05, help: "Lower with HTTP keep-alive" },
      { key: "kbPerRequest", label: "Data per request", kind: "number", unit: "KB", min: 0.1, max: 100000, step: 1 },
    ],
    capacity: () => 100000,
    latency: () => 4,
    azSurvival: () => 1,
    cost: (c, rps) => {
      // LCUs bill on the highest dimension: 25 new connections/s, or 1 GB processed an hour.
      const lcu = Math.max(1, (rps * n(c, "newConnShare")) / 25, (rps * n(c, "kbPerRequest") * 3600) / 1e6);
      return HOURS * 0.0225 + HOURS * 0.008 * lcu;
    },
    deployable: true,
    assumptions: ["Capacity is modelled as 100,000 req/s; ALB scales further but pre-warming may be needed for sudden spikes."],
    basis: "Spans two or more AZs and scales out. $0.0225 an hour plus $0.008 per LCU-hour; an LCU is the highest of 25 new connections/s, 3,000 active connections, 1 GB an hour, or 1,000 rule evaluations/s.",
  },
  {
    type: "lambda",
    label: "Lambda",
    code: "λ",
    category: "compute",
    blurb: "Functions, bound by concurrency",
    defaults: { concurrency: 1000, reserved: false, durationMs: 120, memory: 512, arch: "arm64", initMs: 300 },
    fields: [
      { key: "concurrency", trust: "documented", label: "Concurrency limit", kind: "number", unit: "executions", min: 1, max: 100000, step: 100, help: "Account default is 1,000 per Region" },
      { key: "reserved", label: "Reserved concurrency", kind: "toggle" },
      { key: "durationMs", label: "Duration", kind: "number", unit: "ms", min: 1, max: 900000, step: 10 },
      { key: "memory", label: "Memory", kind: "number", unit: "MB", min: 128, max: 10240, step: 128 },
      { key: "arch", label: "Architecture", kind: "select", options: [{ value: "arm64", label: "arm64 (Graviton)" }, { value: "x86_64", label: "x86_64" }] },
      { key: "initMs", label: "Cold start", kind: "number", unit: "ms", min: 0, max: 10000, step: 50, trust: "assumption", help: "AWS: under 100 ms to over 1 s, in under 1% of invocations at steady load" },
    ],
    capacity: (c) => (n(c, "concurrency") * 1000) / Math.max(1, n(c, "durationMs")),
    latency: (c) => n(c, "durationMs"),
    azSurvival: () => 1,
    cost: (c, rps) =>
      perMillion(rps, 0.2) + rps * MONTH_S * (n(c, "durationMs") / 1000) * (n(c, "memory") / 1024) * (s(c, "arch") === "x86_64" ? 0.0000166667 : 0.0000133334),
    deployable: true,
    basis: "Throughput = concurrency ÷ duration. 1,000 concurrent executions is the default Regional quota; each function scales by at most 1,000 environments (or 10,000 req/s) every 10 s, and new environments pay a cold start. $0.20 per million requests; $0.0000133334 per GB-second on arm64, $0.0000166667 on x86.",
  },
  {
    type: "ecs",
    label: "ECS on Fargate",
    code: "ECS",
    category: "compute",
    blurb: "Containers with service auto scaling",
    defaults: { tasks: 4, maxTasks: 20, autoscale: true, rpsPerTask: 250, vcpu: 1, latencyMs: 25, azs: "3", arch: "arm64" },
    fields: [
      { key: "tasks", label: "Desired tasks", kind: "number", min: 1, max: 5000, step: 1 },
      { key: "autoscale", label: "Target tracking", kind: "toggle" },
      { key: "maxTasks", label: "Max tasks", kind: "number", min: 1, max: 5000, step: 1 },
      { key: "rpsPerTask", trust: "assumption", label: "Throughput per task", kind: "number", unit: "req/s", min: 1, max: 100000, step: 10, help: "Measure this from a load test of one task" },
      { key: "vcpu", label: "vCPU per task", kind: "number", min: 0.25, max: 16, step: 0.25 },
      { key: "arch", label: "Architecture", kind: "select", options: [{ value: "arm64", label: "arm64 (Graviton)" }, { value: "x86_64", label: "x86_64" }] },
      { key: "latencyMs", trust: "assumption", label: "Handler latency", kind: "number", unit: "ms", min: 1, max: 60000, step: 5 },
      azs,
    ],
    capacity: (c) => n(c, "tasks") * n(c, "rpsPerTask"),
    latency: (c) => n(c, "latencyMs"),
    azSurvival: spreadSurvival,
    cost: (c) => {
      const arm = s(c, "arch") !== "x86_64";
      return n(c, "tasks") * HOURS * n(c, "vcpu") * ((arm ? 0.0324 : 0.04048) + 2 * (arm ? 0.00356 : 0.004445));
    },
    deployable: true,
    basis: "Capacity = tasks × throughput per task; scales toward max tasks when target tracking is on (about 60 s per step).",
  },
  {
    type: "ec2",
    label: "EC2 Auto Scaling",
    code: "EC2",
    category: "compute",
    blurb: "Instances in an Auto Scaling group",
    defaults: { instanceType: "m7g.large", instances: 2, maxInstances: 10, autoscale: false, rpsPerInstance: 400, latencyMs: 20, azs: "1" },
    fields: [
      { key: "instanceType", label: "Instance type", kind: "select", options: opts(ec2Types) },
      { key: "instances", label: "Instances", kind: "number", min: 1, max: 5000, step: 1 },
      { key: "autoscale", label: "Auto scaling", kind: "toggle" },
      { key: "maxInstances", label: "Max instances", kind: "number", min: 1, max: 5000, step: 1 },
      { key: "rpsPerInstance", trust: "assumption", label: "Throughput per instance", kind: "number", unit: "req/s", min: 1, max: 100000, step: 10 },
      { key: "latencyMs", trust: "assumption", label: "Handler latency", kind: "number", unit: "ms", min: 1, max: 60000, step: 5 },
      azs,
    ],
    capacity: (c) => n(c, "instances") * n(c, "rpsPerInstance"),
    latency: (c) => n(c, "latencyMs"),
    azSurvival: spreadSurvival,
    cost: (c) => n(c, "instances") * HOURS * (ec2Types[s(c, "instanceType")]?.hr ?? 0.08),
    deployable: true,
    basis: "Capacity = instances × throughput per instance. On-demand Linux prices, us-east-1.",
  },
  {
    type: "sqs",
    label: "SQS queue",
    code: "SQS",
    category: "integration",
    blurb: "Buffers work for consumers",
    buffer: true,
    defaults: { fifo: false, highThroughput: true, dlq: false, visibility: 30, batchSize: 10, maxConcurrency: 0, messageGroups: 20 },
    fields: [
      { key: "fifo", label: "FIFO", kind: "toggle" },
      { key: "highThroughput", label: "High-throughput FIFO", kind: "toggle", help: "70,000 TPS in us-east-1 (700,000 msg/s batched); without it 300 TPS, 3,000 msg/s batched" },
      { key: "dlq", label: "Dead-letter queue", kind: "toggle" },
      { key: "visibility", label: "Visibility timeout", kind: "number", unit: "s", min: 0, max: 43200, step: 5 },
      { key: "batchSize", label: "Lambda batch size", kind: "number", min: 1, max: 10000, step: 1, help: "Messages per invocation; the function's duration is per batch" },
      { key: "maxConcurrency", label: "Mapping max concurrency", kind: "number", min: 0, max: 1000, step: 10, help: "0 for none. Pollers start at 5 and add up to 300 concurrent invokes a minute, to 1,250" },
      { key: "messageGroups", label: "FIFO message groups", kind: "number", min: 1, max: 100000, step: 1, help: "FIFO consumers run at most one batch per group at a time" },
    ],
    capacity: (c) => (b(c, "fifo") ? (b(c, "highThroughput") ? 70000 : 3000) : 1e6),
    latency: () => 8,
    azSurvival: () => 1,
    cost: (c, rps) => perMillion(rps * 3, b(c, "fifo") ? 0.5 : 0.4),
    deployable: true,
    assumptions: ["Standard queues are modelled at 1,000,000 msg/s, standing in for nearly unlimited."],
    basis: "Standard queues have nearly unlimited throughput. FIFO: 300 TPS (3,000 msg/s batched), or 70,000 TPS in high-throughput mode in us-east-1. Send, receive and delete each bill per 64 KB: $0.40 per million standard, $0.50 FIFO.",
  },
  {
    type: "sns",
    label: "SNS topic",
    code: "SNS",
    category: "integration",
    blurb: "Pub/sub fan-out to every subscriber",
    buffer: true,
    fanout: true,
    defaults: { fifo: false },
    fields: [{ key: "fifo", label: "FIFO topic", kind: "toggle" }],
    capacity: (c) => (b(c, "fifo") ? 3000 : 30000),
    latency: () => 15,
    azSurvival: () => 1,
    cost: (_c, rps) => perMillion(rps, 0.5),
    deployable: true,
    basis: "30,000 publishes/s in us-east-1 (default quota); $0.50 per million publishes.",
  },
  {
    type: "eventbridge",
    label: "EventBridge bus",
    code: "EVB",
    category: "integration",
    blurb: "Routes events to rule targets",
    buffer: true,
    fanout: true,
    defaults: { busType: "classic", putEventsQuota: 10000, eventKb: 1 },
    fields: [
      { key: "busType", label: "Bus type", kind: "select", options: [{ value: "classic", label: "Custom bus (Classic)" }, { value: "new", label: "Custom bus" }] },
      { key: "putEventsQuota", trust: "documented", label: "PutEvents quota", kind: "number", unit: "events/s", min: 1, max: 1000000, step: 500, help: "Classic: 10,000/s in us-east-1. The newer custom bus takes 500,000/s" },
      { key: "eventKb", label: "Event size", kind: "number", unit: "KB", min: 0.1, max: 1024, step: 0.5 },
    ],
    capacity: (c) => (s(c, "busType") === "new" ? Math.max(500000, n(c, "putEventsQuota")) : n(c, "putEventsQuota")),
    latency: () => 25,
    azSurvival: () => 1,
    cost: (c, rps) => (s(c, "busType") === "new" ? ((rps * MONTH_S * n(c, "eventKb")) / 1e6) * (0.18 + 0.05) : perMillion(rps, 1.0)),
    deployable: true,
    basis: "Classic custom bus: 10,000 PutEvents/s in us-east-1, $1.00 per million events. The newer custom bus: 500,000 events/s, $0.18 per GB in and $0.05 per GB delivered.",
  },
  {
    type: "kinesis",
    label: "Kinesis Data Streams",
    code: "KDS",
    category: "integration",
    blurb: "Ordered stream, bound by shards",
    buffer: true,
    stream: true,
    defaults: { shards: 2, efo: false, recordKb: 1, efoConsumers: 0, parallelization: 1, batchSize: 100 },
    fields: [
      { key: "shards", label: "Shards", kind: "number", min: 1, max: 10000, step: 1 },
      { key: "recordKb", label: "Record size", kind: "number", unit: "KB", min: 0.1, max: 1024, step: 0.5, help: "Each shard takes 1 MB/s or 1,000 records/s, whichever comes first" },
      { key: "efo", label: "Enhanced fan-out", kind: "toggle" },
      { key: "efoConsumers", label: "Enhanced fan-out consumers", kind: "number", min: 0, max: 50, step: 1 },
      { key: "parallelization", label: "Lambda parallelization factor", kind: "number", min: 1, max: 10, step: 1, help: "Lambda runs shards × factor batches at once" },
      { key: "batchSize", label: "Lambda batch size", kind: "number", min: 1, max: 10000, step: 10 },
    ],
    capacity: (c) => n(c, "shards") * Math.min(1000, 1024 / Math.max(0.1, n(c, "recordKb"))),
    latency: () => 70,
    azSurvival: () => 1,
    cost: (c, rps) => {
      const units = rps * Math.ceil(n(c, "recordKb") / 25);
      const efo = b(c, "efo") ? n(c, "efoConsumers") * n(c, "shards") * HOURS * 0.015 + ((rps * MONTH_S * n(c, "recordKb")) / 1e6) * 0.013 * n(c, "efoConsumers") : 0;
      return n(c, "shards") * HOURS * 0.015 + perMillion(units, 0.014) + efo;
    },
    deployable: true,
    basis: "Provisioned mode: each shard takes 1,000 records/s or 1 MB/s of writes. $0.015 per shard-hour and $0.014 per million 25 KB PUT units; enhanced fan-out $0.015 per consumer-shard-hour and $0.013 per GB.",
  },
  {
    type: "sfn",
    label: "Step Functions",
    code: "SFN",
    category: "integration",
    blurb: "Workflow orchestration",
    defaults: { kind: "standard", transitions: 6, durationMs: 300 },
    fields: [
      { key: "kind", label: "Workflow type", kind: "select", options: [{ value: "standard", label: "Standard" }, { value: "express", label: "Express" }] },
      { key: "transitions", label: "State transitions", kind: "number", unit: "per run", min: 1, max: 1000, step: 1 },
      { key: "durationMs", label: "Express run time", kind: "number", unit: "ms", min: 1, max: 300000, step: 50, help: "Express bills duration per 64 MB of memory" },
    ],
    capacity: (c) => (s(c, "kind") === "express" ? 6000 : 300),
    latency: (c) => (s(c, "kind") === "express" ? 40 : 120),
    azSurvival: () => 1,
    cost: (c, rps) =>
      s(c, "kind") === "express"
        ? perMillion(rps, 1.0) + ((rps * MONTH_S * (n(c, "durationMs") / 1000)) / 3600) * 0.064 * 0.06
        : perMillion(rps * n(c, "transitions"), 25),
    deployable: true,
    basis: "StartExecution refills 300/s (Standard) and 6,000/s (Express) in us-east-1; Standard $25 per million transitions; Express $1 per million requests plus $0.06 per GB-hour of duration.",
  },
  {
    type: "dynamodb",
    label: "DynamoDB table",
    code: "DDB",
    category: "data",
    blurb: "Key-value store, on-demand or provisioned",
    defaults: { mode: "ondemand", rcu: 1000, wcu: 500, readShare: 0.8, autoscale: false, pitr: false, encrypted: true, warmRead: 12000, warmWrite: 4000, hotKeyShare: 0 },
    fields: [
      { key: "mode", label: "Capacity mode", kind: "select", options: [{ value: "ondemand", label: "On-demand" }, { value: "provisioned", label: "Provisioned" }] },
      { key: "rcu", label: "Read capacity", kind: "number", unit: "RCU", min: 1, max: 400000, step: 100 },
      { key: "wcu", label: "Write capacity", kind: "number", unit: "WCU", min: 1, max: 400000, step: 100 },
      { key: "autoscale", label: "Capacity auto scaling", kind: "toggle" },
      { key: "readShare", label: "Read share of calls", kind: "number", min: 0, max: 1, step: 0.05 },
      { key: "warmRead", label: "Warm read throughput", kind: "number", unit: "units/s", min: 1, max: 40000, step: 1000, trust: "documented", help: "On-demand: a new table serves 12,000 reads/s at once, or 2× its previous peak" },
      { key: "warmWrite", label: "Warm write throughput", kind: "number", unit: "units/s", min: 1, max: 40000, step: 1000, trust: "documented", help: "A new table serves 4,000 writes/s at once; pre-warm with WarmThroughput" },
      { key: "hotKeyShare", label: "Hottest key's share", kind: "number", min: 0, max: 1, step: 0.05, help: "0 for evenly spread keys. One partition serves 3,000 reads and 1,000 writes/s" },
      { key: "pitr", label: "Point-in-time recovery", kind: "toggle" },
      encrypted,
    ],
    capacity: (c) => {
      const r = n(c, "readShare");
      const rc = s(c, "mode") === "ondemand" ? 40000 : n(c, "rcu");
      const wc = s(c, "mode") === "ondemand" ? 40000 : n(c, "wcu");
      const h = n(c, "hotKeyShare");
      const table = Math.min(r > 0 ? rc / r : Infinity, r < 1 ? wc / (1 - r) : Infinity);
      const partition = h > 0 ? Math.min(r > 0 ? 3000 / (r * h) : Infinity, r < 1 ? 1000 / ((1 - r) * h) : Infinity) : Infinity;
      return Math.min(table, partition);
    },
    latency: () => 6,
    azSurvival: () => 1,
    cost: (c, rps) => {
      if (s(c, "mode") === "provisioned") return HOURS * (n(c, "rcu") * 0.00013 + n(c, "wcu") * 0.00065);
      const r = n(c, "readShare");
      return perMillion(rps * r, 0.125) + perMillion(rps * (1 - r), 0.625);
    },
    deployable: true,
    basis: "On-demand: up to 40,000 read and write units/s per table, but at any moment only 2× the previous peak (a new table: 12,000 reads and 4,000 writes/s); passing that within 30 minutes throttles. One partition serves 3,000 reads and 1,000 writes/s. Writes $0.625, reads $0.125 per million.",
  },
  {
    type: "rds",
    label: "RDS / Aurora",
    code: "RDS",
    category: "data",
    blurb: "Relational database",
    defaults: { engine: "aurora-postgresql", instanceClass: "db.r6g.large", multiAz: false, replicas: 0, readShare: 0.7, encrypted: true },
    fields: [
      { key: "engine", label: "Engine", kind: "select", options: [{ value: "aurora-postgresql", label: "Aurora PostgreSQL" }, { value: "postgres", label: "RDS PostgreSQL" }, { value: "mysql", label: "RDS MySQL" }] },
      { key: "instanceClass", label: "Instance class", kind: "select", options: opts(dbClasses) },
      { key: "multiAz", label: "Multi-AZ", kind: "toggle" },
      { key: "replicas", label: "Read replicas", kind: "number", min: 0, max: 15, step: 1 },
      { key: "readShare", label: "Read share of queries", kind: "number", min: 0, max: 1, step: 0.05 },
      encrypted,
    ],
    capacity: (c) => {
      const q = dbClasses[s(c, "instanceClass")]?.qps ?? 2000;
      const r = n(c, "readShare");
      const reps = n(c, "replicas");
      // Writes land on the writer; reads spread over writer and replicas.
      const writeBound = r < 1 ? q / (1 - r + r / (1 + reps)) : Infinity;
      return writeBound;
    },
    latency: () => 4,
    azSurvival: (c) => (b(c, "multiAz") || n(c, "replicas") > 0 ? 1 : 0),
    failoverSeconds: (c) => (String(c.engine).startsWith("aurora") ? 30 : 90),
    cost: (c) => {
      const hr = dbClasses[s(c, "instanceClass")]?.hr ?? 0.2;
      const aurora = String(c.engine).startsWith("aurora");
      // RDS bills the Multi-AZ standby in addition to replicas; Aurora's high availability is its replicas.
      const copies = aurora ? 1 + Math.max(n(c, "replicas"), b(c, "multiAz") ? 1 : 0) : 1 + n(c, "replicas") + (b(c, "multiAz") ? 1 : 0);
      return HOURS * hr * copies;
    },
    deployable: true,
    assumptions: ["Queries/s per instance class: db.t4g.medium 800, db.r6g.large 3,000, db.r6g.xlarge 6,000, db.r6g.2xlarge 12,000. Real throughput depends on your queries; load-test one instance."],
    basis: "Queries/s per class are a planning assumption for OLTP. max_connections uses the PostgreSQL formula (memory ÷ 9,531,392, at most 5,000). A Multi-AZ instance fails over in 60 to 120 s; Aurora promotes a replica in about 30 s. Prices are RDS PostgreSQL Single-AZ; Aurora instances cost more.",
  },
  {
    type: "rdsproxy",
    label: "RDS Proxy",
    code: "PRX",
    category: "data",
    blurb: "Pools and multiplexes DB connections",
    defaults: { targetVcpus: 2 },
    fields: [{ key: "targetVcpus", label: "vCPUs behind the proxy", kind: "number", min: 2, max: 2000, step: 2, help: "Every writer and reader it serves; billed at a minimum of 2" }],
    capacity: () => 200000,
    latency: () => 2,
    azSurvival: () => 1,
    cost: (c) => HOURS * 0.015 * Math.max(2, n(c, "targetVcpus")),
    deployable: false,
    assumptions: ["Modelled as 200,000 req/s and about 50 database connections at low load."],
    basis: "Billed per vCPU of the target instance ($0.015 per vCPU-hour); shields the database from connection storms.",
  },
  {
    type: "elasticache",
    label: "ElastiCache (Valkey)",
    code: "EC",
    category: "data",
    blurb: "In-memory cache, forwards misses",
    cache: true,
    defaults: { nodeType: "cache.r7g.large", replicas: 0, hitRatio: 0.8, encrypted: true },
    fields: [
      { key: "nodeType", label: "Node type", kind: "select", options: opts(cacheTypes) },
      { key: "replicas", label: "Replicas", kind: "number", min: 0, max: 5, step: 1 },
      { key: "hitRatio", label: "Cache hit ratio", kind: "number", min: 0, max: 0.99, step: 0.05 },
      encrypted,
    ],
    capacity: (c) => (cacheTypes[s(c, "nodeType")]?.ops ?? 50000) * (1 + n(c, "replicas") * 0.8),
    latency: () => 1,
    azSurvival: (c) => (n(c, "replicas") > 0 ? 1 : 0),
    failoverSeconds: () => 20,
    cost: (c) => HOURS * (cacheTypes[s(c, "nodeType")]?.hr ?? 0.2) * (1 + n(c, "replicas")),
    deployable: true,
    assumptions: ["Operations/s per node: t4g.medium 50,000, r7g.large 150,000, r7g.xlarge 300,000; each replica adds 80% for reads."],
    basis: "Operations/s per node are a planning assumption; replicas serve reads and allow Multi-AZ failover. Valkey node prices, 20% below Redis OSS.",
  },
  {
    type: "s3",
    label: "S3 bucket",
    code: "S3",
    category: "data",
    blurb: "Object storage, scales per prefix",
    defaults: { prefixes: 1, readShare: 0.9, blockPublic: true, versioning: false, encrypted: true },
    fields: [
      { key: "prefixes", label: "Key prefixes", kind: "number", min: 1, max: 10000, step: 1 },
      { key: "readShare", label: "Read share of calls", kind: "number", min: 0, max: 1, step: 0.05 },
      { key: "blockPublic", label: "Block Public Access", kind: "toggle" },
      { key: "versioning", label: "Versioning", kind: "toggle" },
      encrypted,
    ],
    capacity: (c) => {
      const r = n(c, "readShare");
      const p = n(c, "prefixes");
      return Math.min(r > 0 ? (5500 * p) / r : Infinity, r < 1 ? (3500 * p) / (1 - r) : Infinity);
    },
    latency: () => 25,
    azSurvival: () => 1,
    cost: (c, rps) => {
      const r = n(c, "readShare");
      return perMillion(rps * r, 0.4) + perMillion(rps * (1 - r), 5);
    },
    deployable: true,
    basis: "3,500 PUT and 5,500 GET requests/s per prefix. GET $0.40, PUT $5.00 per million; storage not included.",
  },
  {
    type: "cognito",
    label: "Cognito user pool",
    code: "COG",
    category: "security",
    blurb: "Sign-in and tokens",
    defaults: { authRps: 120 },
    fields: [{ key: "authRps", trust: "documented", label: "UserAuthentication quota", kind: "number", unit: "req/s", min: 1, max: 100000, step: 10, help: "120/s by default; raise it with Service Quotas" }],
    capacity: (c) => n(c, "authRps"),
    latency: () => 60,
    azSurvival: () => 1,
    cost: () => 0,
    deployable: true,
    basis: "UserAuthentication operations default to 120 requests/s. Cost depends on MAUs, so it is not estimated.",
  },
  {
    type: "bedrock",
    label: "Amazon Bedrock",
    code: "BR",
    category: "ai",
    blurb: "Model inference, bound by quotas",
    defaults: { tpm: 2000000, rpm: 0, burndown: 1, latencyMs: 1800, inTokens: 1500, outTokens: 400, inPrice: 3, outPrice: 15 },
    fields: [
      { key: "tpm", trust: "documented", label: "Tokens per minute quota", kind: "number", unit: "tokens/min", min: 1000, max: 1e9, step: 100000, help: "On-demand quotas are per model, mainly tokens per minute; check Service Quotas" },
      { key: "rpm", trust: "documented", label: "Requests per minute quota", kind: "number", unit: "req/min", min: 0, max: 1000000, step: 50, help: "0 when the model has no RPM quota" },
      { key: "burndown", trust: "documented", label: "Output token burndown", kind: "number", min: 1, max: 10, step: 1, help: "Some models count each output token several times against TPM" },
      { key: "latencyMs", trust: "assumption", label: "Response time", kind: "number", unit: "ms", min: 50, max: 120000, step: 50 },
      { key: "inTokens", label: "Input tokens", kind: "number", unit: "per request", min: 1, max: 1000000, step: 100 },
      { key: "outTokens", label: "Output tokens", kind: "number", unit: "per request", min: 1, max: 100000, step: 50 },
      { key: "inPrice", label: "Input price", kind: "number", unit: "$ per 1M", min: 0, max: 1000, step: 0.25 },
      { key: "outPrice", label: "Output price", kind: "number", unit: "$ per 1M", min: 0, max: 1000, step: 0.25 },
    ],
    capacity: (c) => {
      const tokens = n(c, "inTokens") + n(c, "outTokens") * Math.max(1, n(c, "burndown"));
      return Math.min(n(c, "rpm") > 0 ? n(c, "rpm") / 60 : Infinity, n(c, "tpm") / 60 / Math.max(1, tokens));
    },
    latency: (c) => n(c, "latencyMs"),
    azSurvival: () => 1,
    cost: (c, rps) =>
      (rps * MONTH_S * (n(c, "inTokens") * n(c, "inPrice") + n(c, "outTokens") * n(c, "outPrice"))) / 1e6,
    deployable: false,
    basis: "On-demand throughput is capped by the model's tokens per minute (input plus output times its burndown rate) and, for some models, requests per minute. Enter your model's quota and prices.",
  },
  {
    type: "cloudwatch",
    label: "CloudWatch",
    code: "CW",
    category: "observability",
    blurb: "Metrics, alarms and dashboards",
    passive: true,
    defaults: { alarms: 10, dashboards: 1 },
    fields: [
      { key: "alarms", label: "Alarms", kind: "number", min: 0, max: 5000, step: 1 },
      { key: "dashboards", label: "Dashboards", kind: "number", min: 0, max: 100, step: 1 },
    ],
    capacity: () => Infinity,
    latency: () => 0,
    azSurvival: () => 1,
    cost: (c) => n(c, "alarms") * 0.1 + Math.max(0, n(c, "dashboards") - 3) * 3,
    deployable: true,
    basis: "$0.10 per standard alarm a month; three dashboards are free.",
  },
];

export const SERVICES: ServiceDef[] = [...CORE, ...AGENTCORE, ...MORE_SERVICES];

export const SERVICE_MAP: Record<string, ServiceDef> = Object.fromEntries(SERVICES.map((d) => [d.type, d]));

export const CATEGORY_LABEL: Record<Category, string> = {
  client: "Clients",
  edge: "Edge and entry",
  compute: "Compute",
  integration: "Integration",
  data: "Data",
  ai: "AI",
  agents: "Agents (AgentCore)",
  network: "Networking",
  security: "Security and identity",
  observability: "Observability",
};

export const CATEGORY_ORDER: Category[] = ["client", "edge", "network", "security", "compute", "integration", "data", "ai", "agents", "observability"];

export function def(type: string): ServiceDef {
  const d = SERVICE_MAP[type];
  if (!d) throw new Error(`Unknown service ${type}`);
  return d;
}

export function maxConnections(instanceClass: string) {
  return dbClasses[instanceClass]?.conns ?? 1000;
}
