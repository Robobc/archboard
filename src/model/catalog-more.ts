// Core services beyond the first catalog. Quotas from docs.aws.amazon.com, prices from the
// AWS Price List for us-east-1 (checked 2026-11-25). Values AWS does not document are fields marked "measure it".
import { HOURS, MONTH_S, azs, b, n, perMillion, s, spreadSurvival } from "./helpers";
import type { ServiceDef } from "./types";

const GB = (rps: number, kb: number) => (rps * MONTH_S * kb) / 1e6;

export const MORE_SERVICES: ServiceDef[] = [
  {
    type: "iot-devices",
    label: "IoT devices",
    code: "DEV",
    category: "client",
    blurb: "A fleet of devices publishing over MQTT",
    source: true,
    defaults: { devices: 10000, intervalSec: 10, payloadKb: 1, label: "Connected devices" },
    fields: [
      { key: "devices", trust: "input", label: "Devices", kind: "number", min: 1, max: 10000000, step: 1000 },
      { key: "intervalSec", trust: "input", label: "Publish interval", kind: "number", unit: "s", min: 0.01, max: 86400, step: 1, help: "Each device publishes one message per interval; IoT Core allows at most 100 publishes per second per connection" },
      { key: "payloadKb", trust: "input", label: "Message size", kind: "number", unit: "KB", min: 0.1, max: 128, step: 0.5, help: "IoT Core meters messages in 5 KB increments; the MQTT payload limit is 128 KB" },
      { key: "label", label: "Description", kind: "text" },
    ],
    sourceRps: (c) => n(c, "devices") / Math.max(0.01, n(c, "intervalSec")),
    capacity: () => Infinity,
    latency: () => 0,
    azSurvival: () => 1,
    // IoT Core connectivity is billed per device-minute connected, so it is counted here.
    cost: (c) => (n(c, "devices") * HOURS * 60 * 0.08) / 1e6,
    deployable: false,
    basis: "Baseline load is devices ÷ publish interval; the load profile in Simulate scales it. Its cost is IoT Core connectivity for always-connected devices: $0.08 per million connection-minutes in us-east-1.",
  },
  {
    type: "iot-core",
    label: "AWS IoT Core",
    code: "IOT",
    category: "integration",
    blurb: "MQTT broker and rules engine",
    defaults: { publishQuota: 20000, ruleQuota: 20000, connectQuota: 3000, maxConnections: 500000, rules: 1, actionsPerRule: 1, basicIngest: false, payloadKb: 1, azDropShare: 0.33 },
    fields: [
      { key: "publishQuota", trust: "documented", label: "Inbound publish quota", kind: "number", unit: "msg/s", min: 1, max: 10000000, step: 1000, help: "20,000 per account in us-east-1 and most Regions, 2,000 in some; adjustable" },
      { key: "ruleQuota", trust: "documented", label: "Rule evaluations quota", kind: "number", unit: "per s", min: 1, max: 10000000, step: 1000, help: "20,000 per account in us-east-1 and most Regions, 2,000 in some; adjustable" },
      { key: "connectQuota", trust: "documented", label: "Connect requests quota", kind: "number", unit: "per s", min: 1, max: 1000000, step: 100, help: "3,000 per account in us-east-1 and most Regions, 100 in some; adjustable. Limits how fast devices reconnect after a disconnect" },
      { key: "maxConnections", trust: "documented", label: "Concurrent connections quota", kind: "number", min: 1, max: 100000000, step: 10000, help: "500,000 per account in us-east-1 and most Regions, 100,000 in some; adjustable" },
      { key: "rules", trust: "input", label: "Rules matching each message", kind: "number", min: 0, max: 100, step: 1 },
      { key: "actionsPerRule", trust: "input", label: "Actions per rule", kind: "number", min: 1, max: 10, step: 1, help: "At most 10 actions per rule" },
      { key: "basicIngest", trust: "input", label: "Basic Ingest", kind: "toggle", help: "Publishing to $aws/rules/<rule> skips the broker and its messaging charge" },
      { key: "payloadKb", trust: "input", label: "Message size", kind: "number", unit: "KB", min: 0.1, max: 128, step: 0.5 },
      { key: "azDropShare", trust: "assumption", label: "Connections dropped by an AZ loss", kind: "number", min: 0, max: 1, step: 0.05, help: "AWS does not publish this; a third assumes connections spread evenly over three AZs" },
    ],
    capacity: (c) => Math.min(n(c, "publishQuota"), n(c, "rules") > 0 ? n(c, "ruleQuota") / n(c, "rules") : Infinity),
    latency: () => 25,
    azSurvival: () => 1,
    cost: (c, rps) => {
      const units = rps * Math.max(1, Math.ceil(n(c, "payloadKb") / 5));
      const messaging = b(c, "basicIngest") ? 0 : perMillion(units, 1.0);
      return messaging + perMillion(rps * n(c, "rules"), 0.15) + perMillion(rps * n(c, "rules") * n(c, "actionsPerRule"), 0.15);
    },
    deployable: true,
    basis: "Throttles at the inbound publish quota or the rule evaluation quota divided by the rules each message matches. Devices beyond the concurrent connection quota cannot connect; after a disconnect they reconnect at the connect quota. us-east-1 prices: $1.00 per million messages (5 KB metering, first billion), $0.08 per million connection-minutes, $0.15 per million rules triggered and per million actions.",
    assumptions: ["Publish-to-rule latency of 25 ms", "Connections spread evenly over AZs, so an AZ loss drops a third of them"],
  },
  {
    type: "secrets",
    label: "Secrets Manager",
    code: "SM",
    category: "security",
    blurb: "Stores and rotates credentials",
    defaults: { secrets: 10, readShare: 0.99, rotation: true },
    fields: [
      { key: "secrets", label: "Secrets", kind: "number", min: 1, max: 500000, step: 1 },
      { key: "readShare", label: "Read share of calls", kind: "number", min: 0, max: 1, step: 0.01, help: "GetSecretValue; writes share 50 calls/s" },
      { key: "rotation", label: "Automatic rotation", kind: "toggle" },
    ],
    capacity: (c) => {
      const r = n(c, "readShare");
      return Math.min(r > 0 ? 10000 / r : Infinity, r < 1 ? 50 / (1 - r) : Infinity);
    },
    latency: () => 15,
    azSurvival: () => 1,
    cost: (c, rps) => n(c, "secrets") * 0.4 + perMillion(rps, 5),
    deployable: true,
    basis: "GetSecretValue 10,000/s and writes 50/s, neither adjustable. Cache secrets in the caller. $0.40 per secret a month and $0.05 per 10,000 calls. Latency is not documented.",
  },
  {
    type: "kms",
    label: "AWS KMS",
    code: "KMS",
    category: "security",
    blurb: "Encryption keys and crypto calls",
    defaults: { keys: 2, keySpec: "symmetric", quota: 100000 },
    fields: [
      { key: "keys", label: "Customer managed keys", kind: "number", min: 0, max: 100000, step: 1 },
      { key: "keySpec", label: "Key type", kind: "select", options: [{ value: "symmetric", label: "Symmetric" }, { value: "rsa", label: "RSA" }, { value: "ecc", label: "ECC" }] },
      { key: "quota", trust: "documented", label: "Shared request quota", kind: "number", unit: "req/s", min: 1, max: 1000000, step: 1000, help: "Symmetric calls share 100,000/s in us-east-1; RSA and ECC 1,000/s each" },
    ],
    capacity: (c) => (s(c, "keySpec") === "symmetric" ? n(c, "quota") : Math.min(n(c, "quota"), 1000)),
    latency: () => 8,
    azSurvival: () => 1,
    cost: (c, rps) => n(c, "keys") + perMillion(rps, s(c, "keySpec") === "ecc" ? 15 : 3),
    deployable: true,
    basis: "Encrypt, Decrypt and GenerateDataKey share 100,000 requests/s per account in us-east-1 (adjustable). $1 per key a month, $0.03 per 10,000 symmetric requests. Use data keys and S3 Bucket Keys to cut calls.",
  },
  {
    type: "firehose",
    label: "Data Firehose",
    code: "FH",
    category: "integration",
    blurb: "Buffers and delivers streams to S3",
    buffer: true,
    defaults: { recordsPerCall: 100, recordKb: 2, bufferSeconds: 300, quotaMiB: 5 },
    fields: [
      { key: "recordsPerCall", label: "Records per call", kind: "number", min: 1, max: 500, step: 1, help: "PutRecordBatch takes up to 500 records or 4 MiB" },
      { key: "recordKb", label: "Record size", kind: "number", unit: "KB", min: 0.1, max: 1000, step: 0.5, help: "Billed rounded up to 5 KB per record" },
      { key: "bufferSeconds", label: "Buffer interval", kind: "number", unit: "s", min: 0, max: 900, step: 30 },
      { key: "quotaMiB", trust: "documented", label: "Stream quota", kind: "number", unit: "MiB/s", min: 1, max: 1000, step: 1, help: "5 MiB/s, 2,000 requests/s and 500,000 records/s per stream in us-east-1; they scale together" },
    ],
    capacity: (c) => {
      const scale = n(c, "quotaMiB") / 5;
      const k = Math.max(1, n(c, "recordsPerCall"));
      return Math.min(2000 * scale, (500000 * scale) / k, (n(c, "quotaMiB") * 1024) / (n(c, "recordKb") * k));
    },
    latency: () => 30,
    azSurvival: () => 1,
    cost: (c, rps) => GB(rps * n(c, "recordsPerCall"), Math.ceil(n(c, "recordKb") / 5) * 5) * 0.029,
    deployable: true,
    basis: "Direct PUT: 5 MiB/s, 2,000 calls/s and 500,000 records/s per stream in us-east-1, auto-raised under throttling. $0.029 per GB ingested, each record rounded up to 5 KB. Delivery waits for the buffer interval.",
  },
  {
    type: "aoss",
    label: "OpenSearch Serverless",
    code: "AOSS",
    category: "data",
    blurb: "Vector and search collections in OCUs",
    defaults: { searchOcu: 4, indexOcu: 2, readShare: 0.9, qpsPerOcu: 100, docsPerOcu: 300, storageGb: 50, latencyMs: 40, nextgen: true },
    fields: [
      { key: "searchOcu", label: "Max search OCUs", kind: "number", min: 0, max: 1700, step: 2, help: "2, 4, 8, 16 or multiples of 16; account default 10" },
      { key: "indexOcu", label: "Max indexing OCUs", kind: "number", min: 0, max: 1700, step: 2 },
      { key: "readShare", label: "Query share of calls", kind: "number", min: 0, max: 1, step: 0.05 },
      { key: "qpsPerOcu", trust: "assumption", label: "Queries per search OCU", kind: "number", unit: "req/s", min: 1, max: 100000, step: 10, help: "Not documented by AWS; measure it with your index" },
      { key: "docsPerOcu", trust: "assumption", label: "Documents per indexing OCU", kind: "number", unit: "docs/s", min: 1, max: 100000, step: 10, help: "Not documented by AWS; measure it" },
      { key: "storageGb", label: "Index data", kind: "number", unit: "GB", min: 0, max: 1e6, step: 10 },
      { key: "latencyMs", trust: "assumption", label: "Query latency", kind: "number", unit: "ms", min: 1, max: 10000, step: 5, help: "Not documented by AWS; measure it" },
      { key: "nextgen", label: "NextGen collection", kind: "toggle", help: "Scales to zero after 10 idle minutes; classic collections bill at least 2 OCUs" },
    ],
    capacity: (c) => {
      const r = n(c, "readShare");
      return Math.min(r > 0 ? (n(c, "searchOcu") * n(c, "qpsPerOcu")) / r : Infinity, r < 1 ? (n(c, "indexOcu") * n(c, "docsPerOcu")) / (1 - r) : Infinity);
    },
    latency: (c) => n(c, "latencyMs"),
    azSurvival: () => 1,
    cost: (c, rps) => {
      const r = n(c, "readShare");
      const needS = rps * r > 0 ? Math.min(n(c, "searchOcu"), (rps * r) / n(c, "qpsPerOcu")) : 0;
      const needI = rps * (1 - r) > 0 ? Math.min(n(c, "indexOcu"), (rps * (1 - r)) / n(c, "docsPerOcu")) : 0;
      const ocus = b(c, "nextgen") ? needS + needI : Math.max(2, needS + needI);
      return ocus * 0.24 * HOURS + n(c, "storageGb") * 0.024;
    },
    deployable: true,
    basis: "Capacity is set per collection group up to 1,700 OCUs each for search and indexing; 1 OCU is 6 GiB of memory. $0.24 per OCU-hour, $0.024 per GB-month of managed storage. Throughput per OCU is not documented.",
  },
  {
    type: "eks",
    label: "Amazon EKS",
    code: "EKS",
    category: "compute",
    blurb: "Kubernetes on managed nodes or Fargate",
    defaults: { launch: "nodes", pods: 6, maxPods: 30, autoscale: true, rpsPerPod: 250, vcpu: 1, latencyMs: 25, azs: "3", fargateQuota: 6 },
    fields: [
      { key: "launch", label: "Pods run on", kind: "select", options: [{ value: "nodes", label: "Managed node groups" }, { value: "fargate", label: "Fargate" }] },
      { key: "pods", label: "Replicas", kind: "number", min: 1, max: 100000, step: 1 },
      { key: "autoscale", label: "Horizontal pod autoscaling", kind: "toggle" },
      { key: "maxPods", label: "Max replicas", kind: "number", min: 1, max: 100000, step: 1 },
      { key: "rpsPerPod", trust: "assumption", label: "Throughput per pod", kind: "number", unit: "req/s", min: 1, max: 100000, step: 10, help: "Measure this from a load test of one pod" },
      { key: "vcpu", label: "vCPU per pod", kind: "number", min: 0.25, max: 16, step: 0.25 },
      { key: "latencyMs", trust: "assumption", label: "Handler latency", kind: "number", unit: "ms", min: 1, max: 60000, step: 5 },
      { key: "fargateQuota", trust: "documented", label: "Fargate vCPU quota", kind: "number", unit: "vCPU", min: 1, max: 100000, step: 10, help: "Service Quotas default is 6 concurrent vCPUs, and new accounts may start lower" },
      azs,
    ],
    capacity: (c) => {
      const pods = s(c, "launch") === "fargate" ? Math.min(n(c, "pods"), Math.floor(n(c, "fargateQuota") / n(c, "vcpu"))) : n(c, "pods");
      return pods * n(c, "rpsPerPod");
    },
    latency: (c) => n(c, "latencyMs"),
    azSurvival: spreadSurvival,
    cost: (c) => 73 + n(c, "pods") * n(c, "vcpu") * HOURS * (s(c, "launch") === "fargate" ? 0.04048 + 2 * 0.004445 : 0.0408),
    deployable: true,
    assumptions: ["Managed node groups priced at m7g rates, $0.0408 per vCPU-hour."],
    basis: "$0.10 per cluster-hour for the control plane. Fargate pods $0.04048 per vCPU-hour and $0.004445 per GB-hour, capped by the account's Fargate vCPU quota; node groups priced as m7g at $0.0408 per vCPU-hour.",
  },
  {
    type: "nat",
    label: "NAT Gateway",
    code: "NAT",
    category: "network",
    blurb: "Outbound internet for private subnets",
    defaults: { mode: "zonal", gateways: 1, ips: 1, kbPerRequest: 30, connSeconds: 2 },
    fields: [
      { key: "mode", label: "Availability", kind: "select", options: [{ value: "zonal", label: "Zonal" }, { value: "regional", label: "Regional" }] },
      { key: "gateways", label: "Gateways (one per AZ)", kind: "number", min: 1, max: 6, step: 1 },
      { key: "ips", label: "Elastic IPs per gateway", kind: "number", min: 1, max: 8, step: 1, help: "Each IP allows 55,000 connections to one destination" },
      { key: "kbPerRequest", label: "Data per request", kind: "number", unit: "KB", min: 0.1, max: 100000, step: 1 },
      { key: "connSeconds", label: "Connection lifetime", kind: "number", unit: "s", min: 0.05, max: 3600, step: 0.5, help: "Long without keep-alive reuse; ports stay held while open" },
    ],
    capacity: (c) => {
      const bw = (100e9 / 8 / (n(c, "kbPerRequest") * 1024)) * n(c, "gateways");
      const ports = (55000 * n(c, "ips") * n(c, "gateways")) / Math.max(0.05, n(c, "connSeconds"));
      return Math.min(bw, ports);
    },
    latency: () => 1,
    azSurvival: (c) => (s(c, "mode") === "regional" ? 1 : n(c, "gateways") <= 1 ? 0 : (n(c, "gateways") - 1) / n(c, "gateways")),
    cost: (c, rps) => n(c, "gateways") * 0.045 * HOURS + GB(rps, n(c, "kbPerRequest")) * 0.045,
    deployable: true,
    basis: "5 Gbps scaling to 100 Gbps and 1 to 10 M packets/s per gateway; 55,000 simultaneous connections per IP to each destination. A zonal gateway serves one AZ. $0.045 an hour and $0.045 per GB processed.",
  },
  {
    type: "ses",
    label: "Amazon SES",
    code: "SES",
    category: "integration",
    blurb: "Sends transactional email",
    defaults: { sandbox: true, sendRate: 14 },
    fields: [
      { key: "sandbox", label: "Sandbox", kind: "toggle", help: "Sandbox: 1 email/s and 200 a day to verified addresses only" },
      { key: "sendRate", label: "Production sending rate", kind: "number", unit: "emails/s", min: 1, max: 100000, step: 1, help: "Set per use case when AWS grants production access" },
    ],
    capacity: (c) => (b(c, "sandbox") ? 1 : n(c, "sendRate")),
    latency: () => 80,
    azSurvival: () => 1,
    cost: (_c, rps) => perMillion(rps, 100),
    deployable: true,
    basis: "Sandbox sends 1 email/s and 200 a day; production quotas are granted per use case. $0.10 per 1,000 emails; up to 50 recipients a message.",
  },
  {
    type: "appsync",
    label: "AWS AppSync",
    code: "GQL",
    category: "edge",
    blurb: "Managed GraphQL and real-time APIs",
    defaults: { tokens: 10000, tokensPerRequest: 1, auth: "cognito" },
    fields: [
      { key: "tokens", trust: "documented", label: "Request token quota", kind: "number", unit: "tokens/s", min: 1, max: 1000000, step: 1000, help: "10,000/s per account in us-east-1, adjustable" },
      { key: "tokensPerRequest", label: "Tokens per request", kind: "number", min: 1, max: 100, step: 1, help: "Long or memory-heavy resolvers use more than one token" },
      { key: "auth", label: "Authorization", kind: "select", options: [{ value: "cognito", label: "Cognito user pools" }, { value: "iam", label: "IAM" }, { value: "apikey", label: "API key" }, { value: "lambda", label: "Lambda" }] },
    ],
    capacity: (c) => n(c, "tokens") / Math.max(1, n(c, "tokensPerRequest")),
    latency: () => 15,
    azSurvival: () => 1,
    cost: (_c, rps) => perMillion(rps, 4),
    deployable: true,
    basis: "10,000 request tokens/s per account in us-east-1; 30 s resolver limit. $4 per million queries and mutations, $2 per million real-time updates.",
  },
  {
    type: "dsql",
    label: "Aurora DSQL",
    code: "DSQL",
    category: "data",
    blurb: "Serverless distributed SQL, active-active",
    defaults: { requestsPerConn: 100, dpuPerTxn: 2, storageGb: 20, multiRegion: false, latencyMs: 8 },
    fields: [
      { key: "requestsPerConn", label: "Requests per connection", kind: "number", min: 1, max: 1e6, step: 10, help: "New connections are limited to 100/s (1,000 burst); reuse them" },
      { key: "dpuPerTxn", trust: "assumption", label: "DPUs per transaction", kind: "number", min: 0.01, max: 10000, step: 0.5, help: "Not documented per query; read it from CloudWatch" },
      { key: "storageGb", label: "Storage", kind: "number", unit: "GB", min: 0, max: 262144, step: 10 },
      { key: "multiRegion", label: "Multi-Region cluster", kind: "toggle" },
      { key: "latencyMs", trust: "assumption", label: "Query latency", kind: "number", unit: "ms", min: 1, max: 10000, step: 1, help: "Not documented by AWS; measure it" },
    ],
    capacity: (c) => 100 * Math.max(1, n(c, "requestsPerConn")),
    latency: (c) => n(c, "latencyMs"),
    azSurvival: () => 1,
    cost: (c, rps) => (rps * MONTH_S * n(c, "dpuPerTxn") * 0.000008 + n(c, "storageGb") * 0.33) * (b(c, "multiRegion") ? 2 : 1),
    deployable: true,
    basis: "10,000 connections per cluster and 100 new connections/s; transactions up to 3,000 rows and 5 minutes. Active-active with a 99.99% SLA (99.999% multi-Region). $8 per million DPUs and $0.33 per GB-month.",
  },
  {
    type: "elasticache-serverless",
    label: "ElastiCache Serverless",
    code: "ECV",
    category: "data",
    blurb: "Valkey cache that scales itself",
    cache: true,
    defaults: { hitRatio: 0.8, ecpuPerRequest: 1, dataGb: 5, maxEcpu: 5000000 },
    fields: [
      { key: "hitRatio", label: "Cache hit ratio", kind: "number", min: 0, max: 0.99, step: 0.05 },
      { key: "ecpuPerRequest", label: "ECPUs per request", kind: "number", min: 1, max: 100, step: 1, help: "1 ECPU per KB transferred by a simple GET or SET" },
      { key: "dataGb", label: "Data stored", kind: "number", unit: "GB", min: 0.1, max: 5000, step: 1 },
      { key: "maxEcpu", trust: "documented", label: "ECPU limit", kind: "number", unit: "ECPU/s", min: 1000, max: 5000000, step: 10000 },
    ],
    capacity: (c) => n(c, "maxEcpu") / Math.max(1, n(c, "ecpuPerRequest")),
    latency: () => 0.8,
    azSurvival: () => 1,
    cost: (c, rps) => Math.max(0.1, n(c, "dataGb")) * 0.084 * HOURS + perMillion(rps * n(c, "ecpuPerRequest"), 0.0023),
    deployable: true,
    basis: "Starts at 30,000 ECPU/s and Valkey doubles every 2 to 3 minutes up to 5 M requests/s; sub-millisecond p50 reads. $0.084 per GB-hour (100 MB minimum) and $0.0023 per million ECPUs.",
  },
  {
    type: "efs",
    label: "Amazon EFS",
    code: "EFS",
    category: "data",
    blurb: "Shared NFS file system",
    defaults: { mode: "elastic", storageClass: "regional", readShare: 0.8, kbPerOp: 64, storageGb: 100 },
    fields: [
      { key: "mode", label: "Throughput mode", kind: "select", options: [{ value: "elastic", label: "Elastic" }, { value: "provisioned", label: "Provisioned" }, { value: "bursting", label: "Bursting" }] },
      { key: "storageClass", label: "Placement", kind: "select", options: [{ value: "regional", label: "Regional (multi-AZ)" }, { value: "onezone", label: "One Zone" }] },
      { key: "readShare", label: "Read share of operations", kind: "number", min: 0, max: 1, step: 0.05 },
      { key: "kbPerOp", label: "Data per operation", kind: "number", unit: "KB", min: 1, max: 1024, step: 4 },
      { key: "storageGb", label: "Data stored", kind: "number", unit: "GB", min: 0, max: 1e7, step: 10 },
    ],
    capacity: (c) => {
      const oz = s(c, "storageClass") === "onezone";
      const m = s(c, "mode");
      const [rd, wr] = oz ? [35000, 7000] : m === "elastic" ? [250000, 50000] : m === "provisioned" ? [55000, 25000] : [35000, 7000];
      const r = n(c, "readShare");
      return Math.min(r > 0 ? rd / r : Infinity, r < 1 ? wr / (1 - r) : Infinity);
    },
    latency: (c) => n(c, "readShare") * 1 + (1 - n(c, "readShare")) * (s(c, "storageClass") === "onezone" ? 1.6 : 2.7),
    azSurvival: (c) => (s(c, "storageClass") === "onezone" ? 0 : 1),
    cost: (c, rps) => {
      const r = n(c, "readShare");
      const storage = n(c, "storageGb") * (s(c, "storageClass") === "onezone" ? 0.16 : 0.3);
      if (s(c, "mode") !== "elastic") return storage;
      return storage + GB(rps * r, n(c, "kbPerOp")) * 0.03 + GB(rps * (1 - r), n(c, "kbPerOp")) * 0.06;
    },
    deployable: true,
    basis: "Elastic throughput defaults to 250,000 read and 50,000 write IOPS; One Zone 35,000 and 7,000. About 1 ms reads and 2.7 ms writes. Standard $0.30 per GB-month; Elastic reads $0.03 and writes $0.06 per GB.",
  },
  {
    type: "msk",
    label: "MSK Serverless",
    code: "MSK",
    category: "integration",
    blurb: "Serverless Apache Kafka",
    buffer: true,
    stream: true,
    defaults: { partitions: 50, messageKb: 1, batch: 20, batchSize: 100 },
    fields: [
      { key: "partitions", label: "Partitions", kind: "number", min: 1, max: 2400, step: 1, help: "5 MBps in and 10 MBps out per partition; 2,400 per cluster" },
      { key: "messageKb", label: "Message size", kind: "number", unit: "KB", min: 0.1, max: 8192, step: 0.5 },
      { key: "batch", label: "Messages per produce request", kind: "number", min: 1, max: 10000, step: 1, help: "The cluster takes 15,000 requests/s" },
      { key: "batchSize", label: "Lambda batch size", kind: "number", min: 1, max: 10000, step: 10, help: "Lambda consumers are modelled at one concurrent batch per partition" },
    ],
    capacity: (c) => {
      const kb = n(c, "messageKb");
      return Math.min((200 * 1024) / kb, (n(c, "partitions") * 5 * 1024) / kb, 15000 * Math.max(1, n(c, "batch")));
    },
    latency: () => 10,
    azSurvival: () => 1,
    cost: (c, rps) => 0.75 * HOURS + n(c, "partitions") * 0.0015 * HOURS + GB(rps, n(c, "messageKb")) * (0.1 + 0.05),
    deployable: true,
    basis: "200 MBps in and 400 MBps out per cluster, 5 MBps in per partition, 15,000 requests/s. $0.75 per cluster-hour, $0.0015 per partition-hour, $0.10 per GB in and $0.05 per GB out.",
  },
];
