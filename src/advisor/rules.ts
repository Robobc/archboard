import { def, maxConnections } from "../model/catalog";
import { addNode, bounds, insertBefore, insertBetween, setConfig } from "../model/graph";
import type { ArchNode, Graph, Pillar } from "../model/types";
import { incoming, outgoing, type SimResult } from "../sim/engine";

export type Severity = "high" | "medium" | "low";

export interface Finding {
  id: string;
  pillar: Pillar;
  severity: Severity;
  title: string;
  detail: string;
  nodeIds: string[];
  fix?: { label: string; apply: (g: Graph) => Graph };
  source: "design" | "simulation" | "wa";
  /** Well-Architected best practices behind the finding (from a WA review). */
  bpIds?: string[];
  /** Cited IDs missing from the inventory the review read from the live documentation. */
  unverifiedBpIds?: string[];
  quadrant?: string;
}

const fmt = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : `${Math.round(v)}`);

const is = (n: ArchNode, ...types: string[]) => types.includes(n.data.service);

export function review(g: Graph, sim: SimResult | null): Finding[] {
  const out: Finding[] = [];
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const outs = outgoing(g);
  const ins = incoming(g);
  const parents = (id: string) => (ins.get(id) ?? []).map((e) => byId.get(e.source)!).filter(Boolean);
  const children = (id: string) => (outs.get(id) ?? []).map((e) => byId.get(e.target)!).filter(Boolean);
  const push = (f: Omit<Finding, "source">) => out.push({ ...f, source: "design" });

  if (!g.nodes.length) return out;

  for (const n of g.nodes) {
    const c = n.data.config;
    const name = n.data.name;

    if (is(n, "rds") && !c.multiAz && Number(c.replicas) === 0) {
      push({
        id: `rds-single-az:${n.id}`,
        pillar: "Reliability",
        severity: "high",
        title: `${name} runs in one AZ`,
        detail: "An AZ impairment takes the database and every caller down. Multi-AZ fails over to a standby in about 35 seconds.",
        nodeIds: [n.id],
        fix: { label: "Enable Multi-AZ", apply: (x) => setConfig(x, n.id, { multiAz: true }) },
      });
    }

    if (is(n, "rds")) {
      const lambdas = (ins.get(n.id) ?? []).filter((e) => is(byId.get(e.source)!, "lambda"));
      for (const e of lambdas) {
        const fn = byId.get(e.source)!;
        push({
          id: `rds-proxy:${e.id}`,
          pillar: "Performance",
          severity: Number(fn.data.config.concurrency) > maxConnections(String(c.instanceClass)) / 2 ? "high" : "medium",
          title: `${fn.data.name} opens connections to ${name} directly`,
          detail: `Each concurrent execution holds its own connection. ${fmt(Number(fn.data.config.concurrency))} executions against a limit near ${fmt(maxConnections(String(c.instanceClass)))} exhausts it during a burst. RDS Proxy pools and reuses them.`,
          nodeIds: [fn.id, n.id],
          fix: { label: "Add RDS Proxy", apply: (x) => insertBetween(x, e.id, "rdsproxy", "RDS Proxy") },
        });
      }
    }

    if (is(n, "sqs") && !c.dlq) {
      push({
        id: `sqs-dlq:${n.id}`,
        pillar: "Reliability",
        severity: "medium",
        title: `${name} has no dead-letter queue`,
        detail: "A message that always fails is retried until it expires, blocking FIFO groups and hiding the failure. A DLQ with an alarm on its depth surfaces it.",
        nodeIds: [n.id],
        fix: { label: "Add a DLQ", apply: (x) => setConfig(x, n.id, { dlq: true }) },
      });
    }

    if (is(n, "ec2", "ecs") && String(c.azs) === "1") {
      push({
        id: `single-az:${n.id}`,
        pillar: "Reliability",
        severity: "high",
        title: `${name} is placed in one AZ`,
        detail: "Spread across at least two AZs, with enough headroom that the survivors carry the load when one fails (static stability).",
        nodeIds: [n.id],
        fix: { label: "Spread over 3 AZs", apply: (x) => setConfig(x, n.id, { azs: "3" }) },
      });
    }

    if (is(n, "ec2") && !c.autoscale) {
      push({
        id: `ec2-scaling:${n.id}`,
        pillar: "Performance",
        severity: "medium",
        title: `${name} has a fixed fleet`,
        detail: "A fixed fleet is over-provisioned at night and saturated at peak. Target tracking on CPU or request count per target follows demand.",
        nodeIds: [n.id],
        fix: { label: "Turn on target tracking", apply: (x) => setConfig(x, n.id, { autoscale: true, maxInstances: Math.max(Number(c.maxInstances), Number(c.instances) * 4) }) },
      });
    }

    if (is(n, "elasticache") && Number(c.replicas) === 0) {
      push({
        id: `cache-replica:${n.id}`,
        pillar: "Reliability",
        severity: "medium",
        title: `${name} has no replica`,
        detail: "Losing the only node empties the cache, and every miss lands on the database at once. One replica in another AZ enables automatic failover.",
        nodeIds: [n.id],
        fix: { label: "Add a replica", apply: (x) => setConfig(x, n.id, { replicas: 1 }) },
      });
    }

    if (is(n, "dynamodb") && !c.pitr) {
      push({
        id: `ddb-pitr:${n.id}`,
        pillar: "Reliability",
        severity: "low",
        title: `${name} has no point-in-time recovery`,
        detail: "PITR restores the table to any second in the last 35 days after a bad deploy or accidental writes.",
        nodeIds: [n.id],
        fix: { label: "Enable PITR", apply: (x) => setConfig(x, n.id, { pitr: true }) },
      });
    }

    if (is(n, "dynamodb") && c.mode === "provisioned" && !c.autoscale) {
      push({
        id: `ddb-scaling:${n.id}`,
        pillar: "Performance",
        severity: "medium",
        title: `${name} has fixed provisioned capacity`,
        detail: "Requests above the provisioned units are throttled. Use auto scaling, or on-demand for spiky or unknown traffic.",
        nodeIds: [n.id],
        fix: { label: "Switch to on-demand", apply: (x) => setConfig(x, n.id, { mode: "ondemand" }) },
      });
    }

    if ("encrypted" in c && !c.encrypted) {
      push({
        id: `encrypt:${n.id}`,
        pillar: "Security",
        severity: "high",
        title: `${name} is not encrypted at rest`,
        detail: "Turn on encryption with an AWS managed or customer managed KMS key. On most data stores it can only be set at creation.",
        nodeIds: [n.id],
        fix: { label: "Encrypt at rest", apply: (x) => setConfig(x, n.id, { encrypted: true }) },
      });
    }

    if (is(n, "s3") && !c.blockPublic) {
      push({
        id: `s3-public:${n.id}`,
        pillar: "Security",
        severity: "high",
        title: `${name} allows public access`,
        detail: "Keep all four Block Public Access settings on and serve public content through CloudFront with origin access control.",
        nodeIds: [n.id],
        fix: { label: "Block public access", apply: (x) => setConfig(x, n.id, { blockPublic: true }) },
      });
    }

    if (is(n, "apigw") && c.auth === "none") {
      push({
        id: `api-auth:${n.id}`,
        pillar: "Security",
        severity: "high",
        title: `${name} has no authorizer`,
        detail: "Any caller who finds the endpoint can invoke it. Attach a JWT authorizer backed by a Cognito user pool, or IAM for service callers.",
        nodeIds: [n.id],
        fix: { label: "Add a JWT authorizer", apply: (x) => setConfig(x, n.id, { auth: "jwt" }) },
      });
    }

    if ((is(n, "apigw") && c.auth === "jwt") || (is(n, "agentcore-gateway") && c.authorizer === "jwt") || (is(n, "appsync") && c.auth === "cognito")) {
      if (!g.nodes.some((m) => is(m, "cognito"))) {
        const b0 = bounds(g);
        push({
          id: `jwt-idp:${n.id}`,
          pillar: "Security",
          severity: "medium",
          title: `${name} expects tokens no one in the design issues`,
          detail: "A JWT or Cognito authorizer needs an identity provider. Add a Cognito user pool, or point the authorizer at your own OIDC issuer. Deploy fails without one.",
          nodeIds: [n.id],
          fix: { label: "Add a Cognito user pool", apply: (x) => addNode(x, "cognito", n.position.x, Math.min(n.position.y, b0.minY) - 130, "User pool") },
        });
      }
    }

    if (is(n, "apigw", "alb", "cloudfront")) {
      const fromUsers = parents(n.id).some((p) => def(p.data.service).source);
      const hasWaf = parents(n.id).some((p) => is(p, "waf"));
      if (fromUsers && !hasWaf) {
        push({
          id: `waf:${n.id}`,
          pillar: "Security",
          severity: "medium",
          title: `${name} faces the internet without AWS WAF`,
          detail: "Add a web ACL with the AWS managed core rule set and a rate-based rule, so floods and common exploits stop at the edge.",
          nodeIds: [n.id],
          fix: { label: "Add AWS WAF", apply: (x) => insertBefore(x, n.id, "waf", "Web ACL") },
        });
      }
    }

    if (is(n, "s3", "alb")) {
      const fromUsers = parents(n.id).some((p) => def(p.data.service).source || is(p, "waf"));
      if (fromUsers) {
        push({
          id: `cdn:${n.id}`,
          pillar: "Performance",
          severity: "low",
          title: `${name} serves users without a CDN`,
          detail: "CloudFront serves cacheable responses from edge locations, cuts latency and origin load, and reduces data transfer cost.",
          nodeIds: [n.id],
          fix: { label: "Add CloudFront", apply: (x) => insertBefore(x, n.id, "cloudfront", "CloudFront") },
        });
      }
    }

    if (is(n, "kinesis") && children(n.id).length > 2 && !c.efo) {
      push({
        id: `efo:${n.id}`,
        pillar: "Performance",
        severity: "medium",
        title: `${name} shares read throughput across ${children(n.id).length} consumers`,
        detail: "Standard consumers share 2 MB/s per shard and add latency. Enhanced fan-out gives each consumer its own 2 MB/s.",
        nodeIds: [n.id],
        fix: { label: "Enable enhanced fan-out", apply: (x) => setConfig(x, n.id, { efo: true }) },
      });
    }

    if (is(n, "bedrock")) {
      const callers = parents(n.id);
      const buffered = callers.some((p) => (ins.get(p.id) ?? []).some((e) => def(byId.get(e.source)!.data.service).buffer));
      const agentCaller = callers.some((p) => is(p, "agentcore-runtime"));
      if (agentCaller) {
        push({
          id: `bedrock-agent:${n.id}`,
          pillar: "Reliability",
          severity: "medium",
          title: `${name} sets the agent's ceiling`,
          detail: "An interactive agent cannot queue model calls. Use a cross-Region inference profile for more tokens per minute, request a quota increase, and stream responses so users see progress.",
          nodeIds: [n.id],
        });
      } else if (!buffered) {
        push({
          id: `bedrock-buffer:${n.id}`,
          pillar: "Reliability",
          severity: "medium",
          title: `${name} is called synchronously`,
          detail: "Model quotas are per minute, so a burst throttles at once. Put a queue in front of the caller for work that can wait, and use a cross-Region inference profile for headroom.",
          nodeIds: [n.id],
        });
      }
    }

    if (is(n, "lambda") && !c.reserved) {
      const downstreamDb = children(n.id).some((x) => is(x, "rds", "rdsproxy"));
      if (downstreamDb) {
        push({
          id: `lambda-reserved:${n.id}`,
          pillar: "Reliability",
          severity: "low",
          title: `${name} can scale past what its database takes`,
          detail: "Reserved concurrency caps the function, protecting the database, and guarantees capacity no other function can take.",
          nodeIds: [n.id],
          fix: { label: "Reserve concurrency", apply: (x) => setConfig(x, n.id, { reserved: true, concurrency: Math.min(Number(c.concurrency), 200) }) },
        });
      }
    }
  }

  for (const n of g.nodes) {
    const c = n.data.config;
    const name = n.data.name;

    if (is(n, "agentcore-gateway") && c.authorizer === "none") {
      push({
        id: `gw-auth:${n.id}`,
        pillar: "Security",
        severity: "high",
        title: `${name} accepts unauthenticated MCP calls`,
        detail: "Any client that finds the gateway URL can list and call its tools. Use a custom JWT authorizer (Cognito or your IdP) or IAM.",
        nodeIds: [n.id],
        fix: { label: "Require a JWT", apply: (x) => setConfig(x, n.id, { authorizer: "jwt" }) },
      });
    }

    if (is(n, "agentcore-runtime")) {
      for (const e of outs.get(n.id) ?? []) {
        const t = byId.get(e.target)!;
        if (!is(t, "lambda")) continue;
        push({
          id: `gw-tools:${e.id}`,
          pillar: "Operations",
          severity: "low",
          title: `${name} calls ${t.data.name} directly`,
          detail: "Expose tools through AgentCore Gateway: one MCP endpoint, an authorizer in front, semantic tool search, and the agent's code stays free of SDK wiring.",
          nodeIds: [n.id, t.id],
          fix: { label: "Route through a Gateway", apply: (x) => insertBetween(x, e.id, "agentcore-gateway", "Tools gateway") },
        });
      }
      const lifetime = Number(c.sessionMinutes) * 60 + Number(c.idleTimeout);
      if (Number(c.idleTimeout) >= 900 && lifetime > 1200) {
        push({
          id: `rt-idle:${n.id}`,
          pillar: "Cost",
          severity: "low",
          title: `${name} keeps idle sessions for ${Math.round(Number(c.idleTimeout) / 60)} minutes`,
          detail: "Idle sessions count against the active session quota and hold memory. If users rarely return after a few minutes, lower idleRuntimeSessionTimeout.",
          nodeIds: [n.id],
          fix: { label: "Idle timeout to 5 min", apply: (x) => setConfig(x, n.id, { idleTimeout: 300 }) },
        });
      }
    }

    if (is(n, "secrets")) {
      for (const e of ins.get(n.id) ?? []) {
        const src = byId.get(e.source)!;
        if (!is(src, "lambda", "agentcore-runtime", "ecs", "eks", "ec2") || e.data.ratio < 0.5) continue;
        push({
          id: `secret-cache:${e.id}`,
          pillar: "Performance",
          severity: "medium",
          title: `${src.data.name} fetches a secret on every request`,
          detail: "GetSecretValue is capped at 10,000/s and is not adjustable. Cache the value in the caller with the AWS secrets caching client or the Lambda extension.",
          nodeIds: [src.id, n.id],
          fix: { label: "Cache it (1 call per 100)", apply: (x) => ({ ...x, edges: x.edges.map((y) => (y.id === e.id ? { ...y, data: { ratio: 0.01 } } : y)) }) },
        });
      }
    }

    if (is(n, "nat") && c.mode !== "regional") {
      const zones = Math.max(1, ...parents(n.id).map((p) => Number(p.data.config.azs ?? 1)));
      if (Number(c.gateways) < zones) {
        push({
          id: `nat-az:${n.id}`,
          pillar: "Reliability",
          severity: "high",
          title: `${name} has ${c.gateways} gateway for ${zones} AZs`,
          detail: "A zonal NAT gateway serves its own AZ. If that AZ fails, instances in the others lose outbound access. Run one per AZ, or use a Regional NAT gateway.",
          nodeIds: [n.id],
          fix: { label: `One gateway per AZ (${zones})`, apply: (x) => setConfig(x, n.id, { gateways: zones }) },
        });
      }
      const awsTargets = g.nodes.filter((m) => is(m, "s3", "dynamodb") && parents(m.id).some((p) => is(p, "ec2", "ecs", "eks")));
      if (awsTargets.length) {
        push({
          id: `nat-endpoints:${n.id}`,
          pillar: "Cost",
          severity: "medium",
          title: "S3 and DynamoDB traffic may cross the NAT gateway",
          detail: "NAT processing costs $0.045 per GB. Gateway VPC endpoints for S3 and DynamoDB are free and keep that traffic off the NAT gateway.",
          nodeIds: [n.id, ...awsTargets.map((m) => m.id)],
        });
      }
    }

    if (is(n, "ses") && c.sandbox) {
      push({
        id: `ses-sandbox:${n.id}`,
        pillar: "Operations",
        severity: "high",
        title: `${name} is in the SES sandbox`,
        detail: "The sandbox sends 1 email/s and 200 a day, only to verified addresses. Request production access and verify your sending domain with DKIM.",
        nodeIds: [n.id],
        fix: { label: "Plan production access", apply: (x) => setConfig(x, n.id, { sandbox: false }) },
      });
    }

    if (is(n, "efs") && c.storageClass === "onezone") {
      push({
        id: `efs-onezone:${n.id}`,
        pillar: "Reliability",
        severity: "medium",
        title: `${name} lives in one AZ`,
        detail: "EFS One Zone is cheaper but unavailable if its AZ is impaired. Use Regional storage for anything the service cannot run without.",
        nodeIds: [n.id],
        fix: { label: "Use Regional storage", apply: (x) => setConfig(x, n.id, { storageClass: "regional" }) },
      });
    }

    if (is(n, "appsync") && c.auth === "apikey") {
      push({
        id: `appsync-key:${n.id}`,
        pillar: "Security",
        severity: "medium",
        title: `${name} authorizes with an API key`,
        detail: "API keys identify an app, not a user, and are easy to leak from clients. Use Cognito user pools or IAM; keep keys for public, read-only data.",
        nodeIds: [n.id],
        fix: { label: "Use Cognito", apply: (x) => setConfig(x, n.id, { auth: "cognito" }) },
      });
    }
  }

  // Deep synchronous chains.
  const depth = new Map<string, number>();
  const syncDepth = (id: string, seen = new Set<string>()): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const n = byId.get(id)!;
    const d = def(n.data.service);
    if (d.buffer || d.passive) return 0;
    const own = is(n, "lambda", "ecs", "ec2", "eks", "agentcore-runtime") ? 1 : 0;
    const v = own + Math.max(0, ...(outs.get(id) ?? []).map((e) => syncDepth(e.target, seen)));
    depth.set(id, v);
    return v;
  };
  for (const n of g.nodes) {
    if (!def(n.data.service).source) continue;
    const dpt = syncDepth(n.id);
    if (dpt >= 3) {
      out.push({
        id: `sync-chain:${n.id}`,
        pillar: "Reliability",
        severity: "medium",
        title: `${dpt} compute tiers wait on each other`,
        detail: "Every synchronous hop multiplies failure probability and adds its latency. Return early and hand slow work to a queue or an event bus.",
        nodeIds: [n.id],
        source: "design",
      });
    }
  }

  if (!g.nodes.some((n) => is(n, "cloudwatch"))) {
    const b = bounds(g);
    out.push({
      id: "observability",
      pillar: "Operations",
      severity: "medium",
      title: "No alarms in the design",
      detail: "Alarm on the signals customers feel: error rate, p99 latency, queue age and throttles, with a dashboard per workload.",
      nodeIds: [],
      fix: { label: "Add CloudWatch", apply: (x) => addNode(x, "cloudwatch", b.maxX, b.maxY + 140, "Alarms and dashboard") },
      source: "design",
    });
  }

  if (sim) out.push(...fromSimulation(g, sim));

  const rank = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.source === "simulation" ? -1 : 1) - (b.source === "simulation" ? -1 : 1));
}

function fromSimulation(g: Graph, sim: SimResult): Finding[] {
  const out: Finding[] = [];
  const push = (f: Omit<Finding, "source">) => out.push({ ...f, source: "simulation" });

  for (const n of g.nodes) {
    const s = sim.nodes[n.id];
    const d = def(n.data.service);
    if (!s || d.source || d.passive) continue;
    const c = n.data.config;
    const name = n.data.name;

    if (s.downTicks > 0 && sim.settings.azOutageAt !== null && !sim.settings.failed.includes(n.id)) {
      push({
        id: `sim-az:${n.id}`,
        pillar: "Reliability",
        severity: "high",
        title: `${name} went down in the AZ outage`,
        detail: `Requests failed for ${Math.round((s.downTicks * 5) / 60 * 10) / 10} simulated minutes after one AZ was lost.`,
        nodeIds: [n.id],
      });
    }

    if (s.connLimit > 0 && s.maxConnections > s.connLimit) {
      push({
        id: `sim-conns:${n.id}`,
        pillar: "Performance",
        severity: "high",
        title: `${name} ran out of connections`,
        detail: `Callers needed about ${fmt(s.maxConnections)} connections against a limit of ${fmt(s.connLimit)}. New connections were refused.`,
        nodeIds: [n.id],
      });
    }

    if (s.peakUtil >= 0.85 && s.dropped > 0) {
      const fix = scaleFix(n);
      push({
        id: `sim-throttle:${n.id}`,
        pillar: "Performance",
        severity: s.peakUtil >= 1 ? "high" : "medium",
        title: `${name} throttled ${fmt(s.dropped)} requests`,
        detail: `Peak demand reached ${Math.round(s.peakUtil * 100)}% of capacity (${fmt(s.peakRps)} req/s offered). ${d.basis}`,
        nodeIds: [n.id],
        fix,
      });
    } else if (s.peakUtil >= 0.75) {
      push({
        id: `sim-hot:${n.id}`,
        pillar: "Performance",
        severity: "low",
        title: `${name} peaked at ${Math.round(s.peakUtil * 100)}% of capacity`,
        detail: "Latency climbs steeply above about 80% utilisation. Keep headroom for retries and the next spike.",
        nodeIds: [n.id],
        fix: scaleFix(n),
      });
    }

    if (s.maxRetryRps > 0.25 * s.peakRps && s.maxRetryRps > 1) {
      push({
        id: `sim-retry:${n.id}`,
        pillar: "Reliability",
        severity: sim.settings.retries === "aggressive" ? "high" : "medium",
        title: `Retries added ${fmt(s.maxRetryRps)} calls/s to ${name}`,
        detail:
          sim.settings.retries === "aggressive"
            ? "Clients without a retry quota multiply load on a service that is already throttling, which turns a spike into an outage. Use the SDK's standard retry mode, which stops retrying when failures outrun successes, and add a circuit breaker."
            : "Even with the SDK's retry quota, retries pile onto a throttled service. Raise its limit, shed load earlier (API throttling, queues), or fail fast for non-critical calls.",
        nodeIds: [n.id],
        fix: scaleFix(n),
      });
    }

    if (d.buffer && !d.fanout && s.maxQueueAge > 60) {
      const consumer = g.edges.find((e) => e.source === n.id);
      const cn = consumer ? g.nodes.find((x) => x.id === consumer.target) : undefined;
      if (cn && is(n, "sqs") && is(cn, "lambda") && !c.fifo) {
        push({
          id: `sim-poller:${n.id}`,
          pillar: "Performance",
          severity: "low",
          title: `${cn.data.name} scales into ${name} at most 300 invokes a minute`,
          detail: "SQS pollers start at 5 concurrent invokes and add up to 300 a minute, to 1,250. A sudden spike waits in the queue while they catch up. Larger batches help; provisioned mode adds up to 1,000 a minute.",
          nodeIds: [n.id, cn.id],
          fix: Number(c.batchSize) < 100 ? { label: "Batch 10× more messages", apply: (x) => setConfig(x, n.id, { batchSize: Math.min(10000, Number(c.batchSize) * 10) }) } : undefined,
        });
      }
      push({
        id: `sim-backlog:${n.id}`,
        pillar: "Performance",
        severity: s.maxQueueAge > 600 ? "high" : "medium",
        title: `${name} built a backlog of ${fmt(s.maxBacklog)} messages`,
        detail: `The oldest message waited about ${fmtDuration(s.maxQueueAge)}. Consumers drain slower than producers write at peak.`,
        nodeIds: [n.id, ...(cn ? [cn.id] : [])],
        fix: cn ? scaleFix(cn) : undefined,
      });
    }

    const idle = s.peakUtil < 0.15 && s.monthlyCost > 50 && is(n, "ec2", "ecs", "eks", "rds", "elasticache", "dynamodb", "aoss");
    if (idle && !(is(n, "dynamodb") && c.mode === "ondemand")) {
      push({
        id: `sim-idle:${n.id}`,
        pillar: "Cost",
        severity: "low",
        title: `${name} peaked at ${Math.round(s.peakUtil * 100)}% of capacity`,
        detail: `About $${fmt(s.monthlyCost)} a month for capacity the simulated load never used. Right-size it, or move to Graviton or on-demand capacity.`,
        nodeIds: [n.id],
        fix: rightSizeFix(n),
      });
    }
  }
  return out;
}

function fmtDuration(sec: number) {
  if (sec >= 1e5) return "longer than the run";
  if (sec >= 3600) return `${(sec / 3600).toFixed(1)} h`;
  if (sec >= 60) return `${Math.round(sec / 60)} min`;
  return `${Math.round(sec)} s`;
}

function scaleFix(n: ArchNode): Finding["fix"] {
  const c = n.data.config;
  const id = n.id;
  switch (n.data.service) {
    case "lambda":
      return { label: "Double concurrency", apply: (g) => setConfig(g, id, { concurrency: Number(c.concurrency) * 2 }) };
    case "apigw":
      return { label: "Raise the throttle", apply: (g) => setConfig(g, id, { throttle: Number(c.throttle) * 2 }) };
    case "kinesis":
      return { label: "Double the shards", apply: (g) => setConfig(g, id, { shards: Number(c.shards) * 2 }) };
    case "ecs":
      return { label: "Scale with target tracking", apply: (g) => setConfig(g, id, { autoscale: true, maxTasks: Math.max(Number(c.maxTasks), Number(c.tasks) * 4) }) };
    case "ec2":
      return { label: "Scale with target tracking", apply: (g) => setConfig(g, id, { autoscale: true, maxInstances: Math.max(Number(c.maxInstances), Number(c.instances) * 4) }) };
    case "dynamodb":
      return c.mode === "provisioned"
        ? { label: "Switch to on-demand", apply: (g) => setConfig(g, id, { mode: "ondemand" }) }
        : undefined;
    case "rds": {
      const classes = ["db.t4g.medium", "db.r6g.large", "db.r6g.xlarge", "db.r6g.2xlarge"];
      const i = classes.indexOf(String(c.instanceClass));
      if (Number(c.readShare) > 0.5 && Number(c.replicas) < 2)
        return { label: "Add a read replica", apply: (g) => setConfig(g, id, { replicas: Number(c.replicas) + 1 }) };
      if (i >= 0 && i < classes.length - 1)
        return { label: `Move to ${classes[i + 1]}`, apply: (g) => setConfig(g, id, { instanceClass: classes[i + 1] }) };
      return undefined;
    }
    case "s3":
      return { label: "Spread keys over more prefixes", apply: (g) => setConfig(g, id, { prefixes: Number(c.prefixes) * 4 }) };
    case "eventbridge":
      return { label: "Request a higher quota", apply: (g) => setConfig(g, id, { putEventsQuota: Number(c.putEventsQuota) * 2 }) };
    case "cognito":
      return { label: "Request a higher quota", apply: (g) => setConfig(g, id, { authRps: Number(c.authRps) * 4 }) };
    case "bedrock":
      return { label: "Request a higher quota", apply: (g) => setConfig(g, id, { rpm: Number(c.rpm) * 4 }) };
    case "sfn":
      return c.kind === "standard"
        ? { label: "Use an Express workflow", apply: (g) => setConfig(g, id, { kind: "express" }) }
        : undefined;
    case "elasticache":
      return { label: "Add a replica", apply: (g) => setConfig(g, id, { replicas: Number(c.replicas) + 1 }) };
    case "agentcore-runtime": {
      const turns = Math.max(1, Number(c.turnsPerSession));
      const lifetime = Math.min(Number(c.sessionMinutes) * 60 + Number(c.idleTimeout), 28800);
      const bySessions = (Number(c.maxSessions) * turns) / Math.max(1, lifetime);
      const byNew = Number(c.newSessionTps) * turns;
      if (byNew <= bySessions && byNew <= Number(c.invokeTps))
        return { label: "Request 4× the new-session quota", apply: (g) => setConfig(g, id, { newSessionTps: Number(c.newSessionTps) * 4 }) };
      if (bySessions <= Number(c.invokeTps))
        return { label: "Shorten the idle timeout", apply: (g) => setConfig(g, id, { idleTimeout: Math.max(60, Math.round(Number(c.idleTimeout) / 3)) }) };
      return { label: "Request a higher TPS quota", apply: (g) => setConfig(g, id, { invokeTps: Number(c.invokeTps) * 2 }) };
    }
    case "agentcore-gateway":
      return Number(c.searchShare) > 0
        ? { label: "Call tools by name, not search", apply: (g) => setConfig(g, id, { searchShare: 0 }) }
        : { label: "Request a higher tool-call quota", apply: (g) => setConfig(g, id, { toolTps: Number(c.toolTps) * 2 }) };
    case "agentcore-memory":
      return Number(c.readShare) > 0.3
        ? { label: "Retrieve once per session", apply: (g) => setConfig(g, id, { readShare: Number(c.readShare) / 3 }) }
        : { label: "Request a higher CreateEvent quota", apply: (g) => setConfig(g, id, { createEventTps: Number(c.createEventTps) * 2 }) };
    case "agentcore-code":
    case "agentcore-browser":
      return { label: "Request more concurrent sessions", apply: (g) => setConfig(g, id, { maxSessions: Number(c.maxSessions) * 2 }) };
    case "eks":
      return c.launch === "fargate" && Number(c.pods) * Number(c.vcpu) > Number(c.fargateQuota)
        ? { label: "Raise the Fargate vCPU quota", apply: (g) => setConfig(g, id, { fargateQuota: Math.ceil(Number(c.maxPods) * Number(c.vcpu)) }) }
        : { label: "Scale with HPA", apply: (g) => setConfig(g, id, { autoscale: true, maxPods: Math.max(Number(c.maxPods), Number(c.pods) * 4) }) };
    case "msk":
      return { label: "Double the partitions", apply: (g) => setConfig(g, id, { partitions: Math.min(2400, Number(c.partitions) * 2) }) };
    case "firehose":
      return { label: "Request a higher stream quota", apply: (g) => setConfig(g, id, { quotaMiB: Number(c.quotaMiB) * 2 }) };
    case "dsql":
      return { label: "Pool connections", apply: (g) => setConfig(g, id, { requestsPerConn: Number(c.requestsPerConn) * 10 }) };
    case "aoss":
      return { label: "Double the OCU ceilings", apply: (g) => setConfig(g, id, { searchOcu: Math.min(1700, Number(c.searchOcu) * 2), indexOcu: Math.min(1700, Number(c.indexOcu) * 2) }) };
    case "ses":
      return { label: "Request a higher sending rate", apply: (g) => setConfig(g, id, { sandbox: false, sendRate: Math.max(Number(c.sendRate) * 2, 14) }) };
    case "appsync":
      return { label: "Request more request tokens", apply: (g) => setConfig(g, id, { tokens: Number(c.tokens) * 2 }) };
    case "nat":
      return { label: "Add Elastic IPs", apply: (g) => setConfig(g, id, { ips: Math.min(8, Number(c.ips) * 2) }) };
    case "secrets":
      return undefined;
    default:
      return undefined;
  }
}

function rightSizeFix(n: ArchNode): Finding["fix"] {
  const c = n.data.config;
  const id = n.id;
  if (n.data.service === "ec2" && Number(c.instances) > 2)
    return { label: "Halve the fleet", apply: (g) => setConfig(g, id, { instances: Math.max(2, Math.ceil(Number(c.instances) / 2)) }) };
  if (n.data.service === "ecs" && Number(c.tasks) > 2)
    return { label: "Halve the tasks", apply: (g) => setConfig(g, id, { tasks: Math.max(2, Math.ceil(Number(c.tasks) / 2)), autoscale: true }) };
  if (n.data.service === "dynamodb") return { label: "Switch to on-demand", apply: (g) => setConfig(g, id, { mode: "ondemand" }) };
  return undefined;
}
