// Deploys a graph covering most services to the running emulator, traces it, tears it down.
import { loadEmulator } from "../server/emulator-client.mjs";
import { deploy, trace, teardown } from "../server/deploy.mjs";
const N = (id, service, name, config = {}) => ({ id, type: "service", position: { x: 0, y: 0 }, data: { service, name, config } });
const E = (source, target) => ({ id: `${source}-${target}`, source, target, type: "traffic", data: { ratio: 1 } });
const graph = {
  nodes: [
    N("u", "users", "Users", { rps: 100 }), N("dns", "route53", "DNS"), N("waf", "waf", "Edge ACL", { rules: 2, rateLimit: 2000 }),
    N("cf", "cloudfront", "CDN", { hitRatio: 0.8 }), N("s3", "s3", "Assets", { blockPublic: true, encrypted: true, versioning: true }),
    N("cog", "cognito", "Pool", { authRps: 120 }), N("api", "apigw", "Public API", { auth: "none", throttle: 1000 }), N("api2", "apigw", "Private API", { auth: "jwt", throttle: 1000 }),
    N("fn", "lambda", "Handler", { durationMs: 100, memory: 256, concurrency: 50, reserved: true }), N("ddb", "dynamodb", "Table", { mode: "ondemand", pitr: true, encrypted: true }),
    N("sns", "sns", "Topic"), N("q", "sqs", "Work queue", { dlq: true, visibility: 30 }), N("w", "lambda", "Worker", { durationMs: 200, memory: 256, concurrency: 5 }),
    N("q2", "sqs", "Audit queue", { visibility: 30 }), N("bus", "eventbridge", "Bus"), N("q3", "sqs", "Routed queue", { visibility: 30 }),
    N("k", "kinesis", "Stream", { shards: 1 }), N("kc", "lambda", "Stream consumer", { durationMs: 100, memory: 256, concurrency: 5 }),
    N("sfn", "sfn", "Flow", { kind: "standard", transitions: 2 }), N("alb", "alb", "ALB"), N("ec2", "ec2", "Fleet", { instanceType: "m7g.large", instances: 2, azs: "2", rpsPerInstance: 100, latencyMs: 10 }),
    N("db", "rds", "Database", { engine: "postgres", instanceClass: "db.r6g.large", multiAz: true, replicas: 0, encrypted: true, readShare: 0.7 }),
    N("prx", "rdsproxy", "Proxy"), N("cache", "elasticache", "Cache", { nodeType: "cache.r7g.large", replicas: 1, hitRatio: 0.8, encrypted: true }),
    N("ecs", "ecs", "Service", { tasks: 2, vcpu: 0.5, azs: "2" }), N("br", "bedrock", "Model", { rpm: 100 }), N("cw", "cloudwatch", "Alarms", { alarms: 20, dashboards: 1 }),
    N("bkt2", "s3", "Uploads", { blockPublic: true, encrypted: true }), N("q4", "sqs", "Upload events", { visibility: 30 }),
  ],
  edges: [
    E("u", "dns"), E("dns", "cf"), E("waf", "cf"), E("cf", "s3"), E("u", "api"), E("u", "api2"), E("api", "fn"), E("api2", "fn"), E("fn", "ddb"), E("fn", "sns"),
    E("sns", "q"), E("sns", "q2"), E("q", "w"), E("fn", "bus"), E("bus", "q3"), E("u", "k"), E("k", "kc"), E("w", "sfn"), E("sfn", "w"),
    E("u", "alb"), E("alb", "ec2"), E("ec2", "cache"), E("cache", "db"), E("ec2", "prx"), E("prx", "db"), E("fn", "br"), E("bkt2", "q4"), E("alb", "ecs"),
  ],
};
graph.edges = graph.edges.filter((e) => !(e.source === "sfn" && e.target === "w"));
graph.edges.push(E("sfn", "kc"));
const emu = loadEmulator();
const log = (ev) => {
  if (ev.type === "step" && ev.status === "run") return;
  if (ev.type === "probe" && ev.status === "run") return;
  const mark = { ok: "ok  ", pass: "pass", fail: "FAIL", model: "mdl ", warn: "WARN" }[ev.status] ?? ev.type;
  console.log(mark, ev.nodeId ?? ev.edgeId ?? ev.scope ?? "", ev.action ?? ev.label ?? "", "|", typeof ev.detail === "object" ? String(ev.detail) : (ev.detail ?? JSON.stringify(ev)).slice(0, 170), ev.ms != null ? `(${ev.ms}ms)` : "");
};
console.log("=== DEPLOY"); const st = await deploy(emu, graph, log);
console.log("=== TRACE"); await trace(emu, st.id, log);
console.log("=== TEARDOWN"); await teardown(emu, st.id, (ev) => ev.status === "fail" || ev.type === "done" ? log(ev) : null);
