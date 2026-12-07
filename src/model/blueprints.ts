// Larger reference architectures, used as templates and by the validation suite (tests/validate).
import { makeEdge, makeNode } from "./graph";
import type { Config, Graph } from "./types";

type Spec = [key: string, service: string, col: number, row: number, name?: string, config?: Config];
type Link = [from: string, to: string, ratio?: number];

export type Blueprint = Graph & { key: (k: string) => string };

export function build(nodes: Spec[], links: Link[]): Blueprint {
  const ids: Record<string, string> = {};
  const out = nodes.map(([key, service, col, row, name, config]) => {
    const n = makeNode(service, col * 230, row * 130, name, config);
    ids[key] = n.id;
    return n;
  });
  for (const [a, b] of links) if (!ids[a] || !ids[b]) throw new Error(`bad link ${a} → ${b}`);
  return { nodes: out, edges: links.map(([a, b, r]) => makeEdge(ids[a], ids[b], r ?? 1)), key: (k) => ids[k] };
}

/** E-commerce backend, about 25 services. */
export const medium = () =>
  build(
    [
      ["web", "users", 0, 1, "Shoppers", { rps: 400 }],
      ["dns", "route53", 1, 1, "DNS"],
      ["cdn", "cloudfront", 2, 0, "Storefront CDN", { hitRatio: 0.85 }],
      ["waf", "waf", 2, 1, "Web ACL"],
      ["site", "s3", 3, 0, "Static site"],
      ["api", "apigw", 3, 1, "Shop API"],
      ["auth", "cognito", 3, 2, "Customers"],
      ["cart", "lambda", 4, 1, "Cart", { durationMs: 60, reserved: true, concurrency: 50 }],
      ["catalog", "ecs", 4, 2, "Catalog service", { tasks: 4, maxTasks: 20, autoscale: true }],
      ["cache", "elasticache", 5, 2, "Catalog cache", { hitRatio: 0.9, replicas: 1 }],
      ["proxy", "rdsproxy", 5, 3, "DB proxy"],
      ["db", "rds", 6, 3, "Catalog DB", { multiAz: true, replicas: 1 }],
      ["carts", "dynamodb", 5, 1, "Carts table", { mode: "ondemand", pitr: true }],
      ["checkout", "lambda", 4, 0, "Checkout", { durationMs: 150 }],
      ["orders", "sfn", 5, 0, "Order workflow", { kind: "express", transitions: 8 }],
      ["pay", "lambda", 6, 0, "Payment", { durationMs: 300 }],
      ["bus", "eventbridge", 6, 1, "Order events"],
      ["q", "sqs", 7, 0, "Fulfilment queue", { dlq: true }],
      ["ful", "lambda", 8, 0, "Fulfilment", { durationMs: 200 }],
      ["topic", "sns", 7, 1, "Notifications"],
      ["mailq", "sqs", 8, 1, "Email queue", { dlq: true }],
      ["mail", "lambda", 9, 1, "Email sender", { durationMs: 120 }],
      ["ses", "ses", 10, 1, "Email"],
      ["secrets", "secrets", 7, 2, "Payment keys"],
      ["cw", "cloudwatch", 9, 3, "Alarms"],
    ],
    [
      ["web", "dns"], ["dns", "cdn"], ["dns", "waf"], ["cdn", "site"], ["waf", "api"], ["api", "auth", 0.2],
      ["api", "cart", 0.5], ["api", "catalog", 0.4], ["api", "checkout", 0.05], ["cart", "carts", 2], ["catalog", "cache", 3],
      ["cache", "proxy"], ["proxy", "db"], ["checkout", "orders"], ["orders", "pay"], ["pay", "secrets"], ["orders", "bus"],
      ["bus", "q"], ["bus", "topic"], ["q", "ful"], ["ful", "carts"], ["topic", "mailq"], ["mailq", "mail"], ["mail", "ses"],
    ],
  );

/** Several domains in one account, about 65 services. */
export const large = () => {
  const nodes: Spec[] = [];
  const links: Link[] = [];
  // Three public APIs, each with its own backend slice.
  for (let d = 0; d < 3; d++) {
    const p = `d${d}`;
    const row = d * 4;
    nodes.push(
      [`${p}u`, "users", 0, row, `Clients ${d + 1}`, { rps: 300 + d * 200 }],
      [`${p}waf`, "waf", 1, row, `Web ACL ${d + 1}`],
      [`${p}api`, "apigw", 2, row, `API ${d + 1}`],
      [`${p}fn`, "lambda", 3, row, `Handler ${d + 1}`, { durationMs: 80 + d * 40 }],
      [`${p}tbl`, "dynamodb", 4, row, `Table ${d + 1}`, { mode: "ondemand", pitr: true }],
      [`${p}q`, "sqs", 4, row + 1, `Work queue ${d + 1}`, { dlq: true }],
      [`${p}w`, "lambda", 5, row + 1, `Worker ${d + 1}`, { durationMs: 250 }],
      [`${p}s3`, "s3", 6, row + 1, `Bucket ${d + 1}`],
      [`${p}sec`, "secrets", 4, row + 2, `Secret ${d + 1}`],
      [`${p}kms`, "kms", 5, row + 2, `Key ${d + 1}`],
    );
    links.push([`${p}u`, `${p}waf`], [`${p}waf`, `${p}api`], [`${p}api`, `${p}fn`], [`${p}fn`, `${p}tbl`, 2], [`${p}fn`, `${p}q`, 0.3], [`${p}q`, `${p}w`], [`${p}w`, `${p}s3`], [`${p}fn`, `${p}sec`, 0.1], [`${p}sec`, `${p}kms`]);
  }
  // Web tier: ALB in front of ECS and EC2, with Aurora and a cache.
  nodes.push(
    ["webu", "users", 0, 12, "Browsers", { rps: 800 }],
    ["cf", "cloudfront", 1, 12, "CDN", { hitRatio: 0.7 }],
    ["alb", "alb", 2, 12, "Web ALB"],
    ["svc", "ecs", 3, 12, "Web service", { tasks: 6, maxTasks: 40, autoscale: true }],
    ["legacy", "ec2", 3, 13, "Legacy app", { instances: 4, maxInstances: 12, autoscale: true }],
    ["redis", "elasticache", 4, 12, "Session cache", { hitRatio: 0.8, replicas: 1 }],
    ["prx", "rdsproxy", 4, 13, "DB proxy"],
    ["aur", "rds", 5, 13, "Aurora", { multiAz: true, replicas: 2 }],
    ["nat", "nat", 4, 14, "NAT"],
  );
  links.push(["webu", "cf"], ["cf", "alb"], ["alb", "svc", 0.8], ["alb", "legacy", 0.2], ["svc", "redis", 2], ["redis", "prx"], ["legacy", "prx"], ["prx", "aur"], ["svc", "nat", 0.05]);
  // Streaming: Kinesis → Lambda → Firehose → S3, plus MSK and OpenSearch.
  nodes.push(
    ["clk", "users", 0, 15, "Clickstream", { rps: 2000 }],
    ["kds", "kinesis", 1, 15, "Click stream", { shards: 4 }],
    ["enr", "lambda", 2, 15, "Enricher", { durationMs: 40 }],
    ["fh", "firehose", 3, 15, "Lake delivery"],
    ["lake", "s3", 4, 15, "Data lake"],
    ["msk", "msk", 2, 16, "Events cluster"],
    ["idx", "lambda", 3, 16, "Indexer", { durationMs: 90 }],
    ["os", "aoss", 4, 16, "Search"],
  );
  links.push(["clk", "kds"], ["kds", "enr"], ["enr", "fh"], ["fh", "lake"], ["enr", "msk", 0.2], ["msk", "idx"], ["idx", "os"]);
  // Agent: AgentCore runtime with gateway, memory, identity, a model and tools.
  nodes.push(
    ["agu", "users", 0, 18, "Agent users", { rps: 20 }],
    ["agapi", "apigw", 1, 18, "Agent API"],
    ["rt", "agentcore-runtime", 2, 18, "Support agent"],
    ["gw", "agentcore-gateway", 3, 18, "Tools gateway"],
    ["mem", "agentcore-memory", 3, 19, "Memory"],
    ["idn", "agentcore-identity", 3, 20, "Identity"],
    ["fm", "bedrock", 4, 17, "Model"],
    ["tool", "lambda", 4, 18, "Order lookup tool", { durationMs: 120 }],
    ["code", "agentcore-code", 4, 19, "Code interpreter"],
  );
  links.push(["agu", "agapi"], ["agapi", "rt"], ["rt", "fm", 3], ["rt", "gw", 2], ["gw", "tool"], ["rt", "mem", 2], ["rt", "idn", 0.1], ["rt", "code", 0.1], ["tool", "d0tbl"]);
  // Cross-domain events and observability.
  nodes.push(
    ["bus", "eventbridge", 6, 3, "Company bus"],
    ["sf", "sfn", 7, 3, "Back-office workflow", { kind: "standard", transitions: 10 }],
    ["bo", "lambda", 8, 3, "Back office", { durationMs: 400 }],
    ["notif", "sns", 7, 4, "Notifications"],
    ["nq", "sqs", 8, 4, "Notify queue", { dlq: true }],
    ["nfn", "lambda", 9, 4, "Notifier", { durationMs: 100 }],
    ["ses", "ses", 10, 4, "Email"],
    ["cw", "cloudwatch", 10, 6, "Alarms"],
    ["dsql", "dsql", 9, 3, "Ledger"],
    ["efs", "efs", 9, 5, "Shared files"],
  );
  links.push(["d0w", "bus"], ["d1w", "bus"], ["d2w", "bus"], ["bus", "sf", 0.2], ["sf", "bo"], ["bo", "dsql"], ["bus", "notif"], ["notif", "nq"], ["nq", "nfn"], ["nfn", "ses"], ["bo", "efs"]);
  return build(nodes, links);
};

/** IoT fleet: devices → IoT Core → Kinesis → Lambda → DynamoDB, and IoT Core → Firehose → S3. */
export const iot = (devices: number, intervalSec = 10, extra: Config = {}) =>
  build(
    [
      ["dev", "iot-devices", 0, 1, `${devices.toLocaleString("en-US")} sensors`, { devices, intervalSec, payloadKb: 1 }],
      ["iot", "iot-core", 1, 1, "IoT Core", { rules: 1, actionsPerRule: 2, ...extra }],
      ["kds", "kinesis", 2, 0, "Telemetry stream", { shards: Math.max(1, Math.ceil(devices / intervalSec / 800)) }],
      ["proc", "lambda", 3, 0, "Telemetry processor", { durationMs: 40, concurrency: 1000 }],
      ["state", "dynamodb", 4, 0, "Device state", { mode: "ondemand", readShare: 0.1 }],
      // The IoT rule's Firehose action sends one record per PutRecord call.
      ["fh", "firehose", 2, 2, "Lake delivery", { recordsPerCall: 1, recordKb: 1 }],
      ["lake", "s3", 3, 2, "Telemetry lake", { readShare: 0 }],
      ["cw", "cloudwatch", 4, 2, "Alarms"],
    ],
    [["dev", "iot"], ["iot", "kds"], ["kds", "proc"], ["proc", "state"], ["iot", "fh"], ["fh", "lake"]],
  );
