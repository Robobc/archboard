// API for the whiteboard. Served by the Vite dev/preview server on 127.0.0.1, or by server/serve.mjs behind the ALB.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { EMULATOR_PORT, health, loadEmulator } from "./emulator-client.mjs";
import { deploy, getStack, listStacks, teardown, trace } from "./deploy.mjs";
import { getJob, listModels, startJob, stopJob } from "./wafr/agent.mjs";
import { ADMINS, addHistory, deleteDesign, getAllowlist, getDesign, listDesigns, listHistory, newId, saveDesign, setAllowlist, validAlias } from "./userstore.mjs";

import { fetchLogs, fetchMetrics, fetchTraces, loadEntries, runFault, runLoad } from "./test.mjs";

const SERVICES = new Set([
  "users", "route53", "cloudfront", "waf", "apigw", "alb", "lambda", "ecs", "ec2", "sqs", "sns", "eventbridge", "kinesis",
  "sfn", "dynamodb", "rds", "rdsproxy", "elasticache", "s3", "cognito", "bedrock", "cloudwatch",
  "agentcore-runtime", "agentcore-gateway", "agentcore-memory", "agentcore-identity", "agentcore-code", "agentcore-browser",
  "secrets", "kms", "firehose", "iot-devices", "iot-core", "aoss", "eks", "nat", "ses", "appsync", "dsql", "elasticache-serverless", "efs", "msk",
]);
const PILLARS = new Set(["Operational Excellence", "Security", "Reliability", "Performance Efficiency", "Cost Optimization", "Sustainability"]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function findBinary() {
  const candidates = [
    process.env.EMULATOR_BIN,
    join(homedir(), ".local", "aws-emulator", "opt", "aws-emulator", "bin", "aws-emulator"),
    "/usr/bin/aws-emulator",
    "/opt/aws-emulator/bin/aws-emulator",
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) ?? null;
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error("Body too large"), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); }
      catch { reject(Object.assign(new Error("Invalid JSON"), { status: 400 })); }
    });
    req.on("error", reject);
  });
}

/**
 * Rejects cross-site and DNS-rebinding requests: known Host, same-origin, custom header.
 * `publicHost` is an optional non-loopback host name to allow, for deployments that put their own authentication in front.
 */
function guard(req, publicHost) {
  const host = String(req.headers.host ?? "");
  const hostname = host.replace(/:\d+$/, "");
  const isPublic = Boolean(publicHost) && host === publicHost;
  if (!LOOPBACK_HOSTS.has(hostname) && !isPublic) return "Host not allowed";
  const origin = req.headers.origin;
  if (origin) {
    try {
      const o = new URL(origin);
      if (isPublic ? o.origin !== `https://${publicHost}` : !LOOPBACK_HOSTS.has(o.hostname) || o.host !== host) return "Cross-origin request refused";
    } catch { return "Bad Origin"; }
  }
  if (req.method !== "GET") {
    if (req.headers["x-archboard"] !== "1") return "Missing x-archboard header";
    if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return "JSON only";
  }
  return null;
}

function validGraph(g) {
  if (!g || !Array.isArray(g.nodes) || !Array.isArray(g.edges)) return "graph needs nodes and edges";
  if (g.nodes.length > 200 || g.edges.length > 600) return "graph too large";
  const ids = new Set();
  for (const n of g.nodes) {
    if (typeof n?.id !== "string" || !SERVICES.has(n?.data?.service) || typeof n?.data?.name !== "string" || typeof n?.data?.config !== "object") return "bad node";
    ids.add(n.id);
  }
  for (const e of g.edges) {
    if (!ids.has(e?.source) || !ids.has(e?.target) || typeof e?.id !== "string") return "bad edge";
    e.data = { ratio: Number(e?.data?.ratio ?? 1) || 1 };
  }
  return null;
}

async function stream(res, run) {
  res.statusCode = 200;
  res.setHeader("content-type", "application/x-ndjson");
  res.setHeader("cache-control", "no-store");
  const emit = (ev) => res.write(`${JSON.stringify(ev)}\n`);
  try {
    await run(emit);
  } catch (e) {
    emit({ type: "error", message: e?.message ?? String(e) });
  }
  res.end();
}

let starting = null;

async function startEmulator() {
  const emu = loadEmulator();
  if ((await health(emu)).ok) return { ok: true, already: true };
  const bin = findBinary();
  if (!bin) return { ok: false, reason: "aws-emulator binary not found. Install it from the AWS Emulator wiki, or set EMULATOR_BIN." };
  // Default bind is 127.0.0.1; never widen it from here.
  const child = spawn(bin, ["-p", String(EMULATOR_PORT), "--idle-timeout", "7200"], { detached: true, stdio: "ignore" });
  child.unref();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const h = await health(loadEmulator());
    if (h.ok) return { ok: true, pid: child.pid };
  }
  return { ok: false, reason: "Emulator did not become healthy within 10 s" };
}

export function apiMiddleware({ publicHost = null } = {}) {
  return async (req, res, next) => {
    const url = new URL(req.url ?? "/", "http://local");
    if (!url.pathname.startsWith("/api/")) return next();
    const refused = guard(req, publicHost);
    if (refused) return json(res, 403, { error: refused });
    // serve.mjs sets the alias from the ALB-signed identity. Without it (the Vite dev server on loopback) the
    // single local user is "local". A request through the public host never reaches here without an alias.
    const user = req.archboardUser ?? (publicHost ? null : process.env.ARCHBOARD_LOCAL_USER ?? "local");
    if (!validAlias(user)) return json(res, 401, { error: "Not signed in" });
    const ownStack = (id) => {
      const st = getStack(String(id ?? ""));
      if (!st || st.owner !== user) throw Object.assign(new Error("No such stack"), { status: 404 });
    };
    try {
      const admin = Boolean(req.archboardUser) && ADMINS.has(user);
      if (req.method === "GET" && url.pathname === "/api/me") return json(res, 200, { alias: user, local: !req.archboardUser, admin });
      if (url.pathname === "/api/admin/access") {
        if (!admin) return json(res, 403, { error: "Admins only" });
        if (req.method === "GET") return json(res, 200, { users: [...(await getAllowlist())].sort(), admins: [...ADMINS] });
        if (req.method === "PUT") return json(res, 200, await setAllowlist(user, (await readBody(req, 50_000)).users));
      }
      if (url.pathname === "/api/designs" && req.method === "GET") return json(res, 200, { designs: await listDesigns(user) });
      if (url.pathname === "/api/designs" && req.method === "POST") {
        const body = await readBody(req, 2_000_000);
        const bad = validGraph(body.graph);
        if (bad) return json(res, 400, { error: bad });
        const id = newId();
        return json(res, 200, await saveDesign(user, id, { name: body.name, graph: body.graph }));
      }
      const dm = url.pathname.match(/^\/api\/designs\/([a-z0-9]+)(\/history)?$/);
      if (dm) {
        const [, id, hist] = dm;
        if (hist && req.method === "GET") return json(res, 200, { history: await listHistory(user, id) });
        if (hist && req.method === "POST") return json(res, 200, await addHistory(user, id, await readBody(req, 30_000)));
        if (req.method === "GET") return json(res, 200, await getDesign(user, id));
        if (req.method === "PUT") {
          const body = await readBody(req, 2_000_000);
          const bad = validGraph(body.graph);
          if (bad) return json(res, 400, { error: bad });
          return json(res, 200, await saveDesign(user, id, { name: body.name, graph: body.graph }));
        }
        if (req.method === "DELETE") { await deleteDesign(user, id); return json(res, 200, { ok: true }); }
      }
      if (req.method === "GET" && url.pathname === "/api/emulator") {
        const emu = loadEmulator();
        const h = await health(emu);
        return json(res, 200, { running: h.ok, endpoint: emu?.endpoint ?? `https://127.0.0.1:${EMULATOR_PORT}`, region: emu?.region ?? "us-east-1", installed: Boolean(findBinary()), reason: h.reason ?? null, stacks: listStacks(user) });
      }
      if (req.method === "POST" && url.pathname === "/api/emulator/start") {
        starting ??= startEmulator().finally(() => { starting = null; });
        return json(res, 200, await starting);
      }
      const needEmu = async () => {
        const emu = loadEmulator();
        if (!(await health(emu)).ok) throw Object.assign(new Error("AWS Emulator is not running"), { status: 503 });
        return emu;
      };
      if (req.method === "POST" && url.pathname === "/api/deploy") {
        const body = await readBody(req);
        const bad = validGraph(body.graph);
        if (bad) return json(res, 400, { error: bad });
        const emu = await needEmu();
        return stream(res, (emit) => deploy(emu, body.graph, emit, user));
      }
      if (url.pathname.startsWith("/api/wafr/")) {
        const op = url.pathname.slice("/api/wafr/".length);
        if (req.method === "GET" && op === "models") return json(res, 200, { models: listModels() });
        if (req.method === "GET" && op === "job") {
          const job = await getJob(String(url.searchParams.get("id") ?? ""), user);
          return job ? json(res, 200, job) : json(res, 404, { error: "No such review" });
        }
        if (req.method === "POST" && op === "stop") {
          const body = await readBody(req);
          return json(res, 200, { ok: stopJob(String(body.id ?? ""), user) });
        }
        if (req.method === "POST" && op === "start") {
          const body = await readBody(req);
          const bad = validGraph(body.graph);
          if (bad) return json(res, 400, { error: bad });
          const rules = Array.isArray(body.rules) ? body.rules.slice(0, 200).map((f) => ({
            title: String(f?.title ?? "").slice(0, 200), pillar: String(f?.pillar ?? "").slice(0, 40), severity: String(f?.severity ?? "").slice(0, 10),
            nodeIds: Array.isArray(f?.nodeIds) ? f.nodeIds.map(String).slice(0, 20) : [],
          })) : [];
          const fixSpace = body.fixSpace && typeof body.fixSpace === "object" && JSON.stringify(body.fixSpace).length < 400_000 ? body.fixSpace : null;
          const sim = body.sim && typeof body.sim === "object" ? { settings: body.sim.settings ?? null, totals: body.sim.totals ?? null, nodes: body.sim.nodes ?? null } : null;
          const pillars = Array.isArray(body.pillars) ? body.pillars.map(String).filter((p) => PILLARS.has(p)) : [];
          const criticality = ["critical", "high", "standard", "low"].includes(body.criticality) ? body.criticality : "standard";
          return json(res, 200, await startJob({ graph: body.graph, sim, rules, fixSpace, mode: String(body.mode ?? ""), pillars, criticality, model: String(body.model ?? ""), owner: user }));
        }
      }
      if (req.method === "POST" && url.pathname === "/api/trace") {
        const body = await readBody(req);
        ownStack(body.stack);
        const emu = await needEmu();
        return stream(res, (emit) => trace(emu, String(body.stack ?? ""), emit));
      }
      if (req.method === "POST" && url.pathname === "/api/teardown") {
        const body = await readBody(req);
        ownStack(body.stack);
        const emu = await needEmu();
        return stream(res, (emit) => teardown(emu, String(body.stack ?? ""), emit));
      }
      if (req.method === "POST" && url.pathname.startsWith("/api/test/")) {
        const body = await readBody(req);
        ownStack(body.stack);
        const emu = await needEmu();
        const stack = String(body.stack ?? "");
        const op = url.pathname.slice("/api/test/".length);
        if (op === "entries") return json(res, 200, { entries: loadEntries(stack) });
        if (op === "logs") return json(res, 200, await fetchLogs(emu, { stack, since: body.since }));
        if (op === "metrics") return json(res, 200, await fetchMetrics(emu, { stack, since: body.since }));
        if (op === "traces") return json(res, 200, await fetchTraces(emu, { stack, since: body.since }));
        if (op === "load" || op === "fault") {
          const ctl = new AbortController();
          res.on("close", () => ctl.abort());
          return stream(res, (emit) =>
            op === "load"
              ? runLoad(emu, { stack, nodeId: String(body.nodeId ?? ""), rps: body.rps, seconds: body.seconds, payload: body.payload, failShare: Number(body.failShare) || 0, sleepMs: Number(body.sleepMs) || 0 }, emit, ctl.signal)
              : runFault(emu, { stack, scenario: String(body.scenario ?? ""), nodeId: String(body.nodeId ?? "") }, emit, ctl.signal),
          );
        }
      }
      return json(res, 404, { error: "Not found" });
    } catch (e) {
      return json(res, e.status ?? 500, { error: e.message ?? String(e) });
    }
  };
}

export function archboardApi() {
  return {
    name: "archboard-api",
    configureServer(server) { server.middlewares.use(apiMiddleware()); },
    configurePreviewServer(server) { server.middlewares.use(apiMiddleware()); },
  };
}
