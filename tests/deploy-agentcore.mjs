// Deploys AgentCore and the newer core services to the running emulator, traces, tears down.
import { loadEmulator } from "../server/emulator-client.mjs";
import { deploy, trace, teardown } from "../server/deploy.mjs";
import { SERVICES } from "./catalog-defaults.mjs";
const D = Object.fromEntries(SERVICES.map((s) => [s.type, s.defaults]));
const N = (id, service, name, cfg = {}) => ({ id, type: "service", position: { x: 0, y: 0 }, data: { service, name, config: { ...(D[service] ?? {}), ...cfg } } });
const E = (source, target) => ({ id: `${source}-${target}`, source, target, type: "traffic", data: { ratio: 1 } });
const graph = {
  nodes: [
    N("u", "users", "Users"), N("cog", "cognito", "Users pool"), N("rt", "agentcore-runtime", "Support agent"), N("gw", "agentcore-gateway", "Tools gateway", { authorizer: process.env.GW_AUTH ?? "jwt" }),
    N("mem", "agentcore-memory", "Agent memory"), N("id", "agentcore-identity", "Agent identity"), N("ci", "agentcore-code", "Code sandbox"), N("br", "agentcore-browser", "Web browser"),
    N("tool", "lambda", "Order lookup", { durationMs: 80, memory: 256, concurrency: 50 }), N("ddb", "dynamodb", "Orders"), N("model", "bedrock", "Model"),
    N("sec", "secrets", "API keys"), N("kms", "kms", "Data key"), N("kms2", "kms", "Signing key", { keySpec: "ecc" }), N("s3", "s3", "Lake"), N("fh", "firehose", "Agent logs", { bufferSeconds: 60 }),
    N("aoss", "aoss", "Knowledge vectors"), N("dsql", "dsql", "Ledger"), N("ses", "ses", "Notifications"), N("gql", "appsync", "App API", { auth: "cognito" }),
    N("ecv", "elasticache-serverless", "Session cache"), N("efs", "efs", "Shared files"), N("msk", "msk", "Events"), N("cons", "lambda", "Event consumer", { durationMs: 100, memory: 256, concurrency: 5 }),
    N("nat", "nat", "Egress", { gateways: 2 }), N("eks", "eks", "Platform", { azs: "2" }),
  ],
  edges: [
    E("u", "rt"), E("rt", "gw"), E("rt", "mem"), E("rt", "id"), E("rt", "ci"), E("rt", "br"), E("rt", "model"), E("gw", "tool"), E("tool", "ddb"), E("tool", "sec"),
    E("rt", "fh"), E("fh", "s3"), E("rt", "aoss"), E("tool", "dsql"), E("tool", "ses"), E("u", "gql"), E("gql", "tool"), E("gql", "ddb"), E("tool", "ecv"),
    E("eks", "efs"), E("eks", "nat"), E("msk", "cons"), E("eks", "msk"), E("tool", "kms"),
  ],
};
const emu = loadEmulator();
const log = (ev) => {
  if ((ev.type === "step" || ev.type === "probe") && ev.status === "run") return;
  if (process.env.QUIET && ["ok", "pass"].includes(ev.status)) return;
  const mark = { ok: "ok  ", pass: "pass", fail: "FAIL", model: "mdl ", warn: "WARN" }[ev.status] ?? ev.type;
  console.log(mark, ev.nodeId ?? ev.edgeId ?? ev.scope ?? "", ev.action ?? ev.label ?? "", "|", String(ev.detail ?? JSON.stringify(ev)).slice(0, 170));
};
console.log("=== DEPLOY"); const st = await deploy(emu, graph, log);
console.log("=== TRACE"); await trace(emu, st.id, log);
console.log("=== TEARDOWN"); await teardown(emu, st.id, (ev) => (ev.status === "fail" || ev.status === "warn" || ev.type === "done" ? log(ev) : null));
