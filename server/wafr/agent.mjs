// Runs the aws-well-architected-review skill (vendored in ./skill) on a model from Bedrock, Anthropic or OpenAI (see llm.mjs).
// One review runs at a time as a background job. Its working directory holds the workload description Archboard
// writes and every file the skill writes (inventory, progress, ledger, report, JSON).
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Sandbox, TOOL_SPECS } from "./tools.mjs";
import { MODELS, converse, findModel } from "./llm.mjs";

const ROOT = process.env.ARCHBOARD_REVIEWS_DIR ?? join(homedir(), ".archboard", "reviews");
const SKILL = fileURLToPath(new URL("./skill/SKILL.md", import.meta.url));

const LIMITS = { quick: { turns: 200, minutes: 40 }, "pillar-scoped": { turns: 260, minutes: 60 }, full: { turns: 700, minutes: 150 } };
const KEEP_RECENT = 24; // tool results older than this many messages are elided from the context; the skill keeps state in files

const jobs = new Map();
let active = null;

const HOSTING = `
## How this skill is hosted here (Archboard)

You are running inside Archboard's server, not in a coding client. Map the skill's instructions onto these tools:
- The skill's own files: read them with read_skill_file (use it as the skill says to use retrieve_skill), for example read_skill_file {"file": "references/evaluation-procedure.md"}.
- Documentation: aws___read_documentation is available and is the documentation reader the skill names. It reads docs.aws.amazon.com/wellarchitected pages only. There is no separate web-fetch tool.
- Files: list_directory, read_file, write_file, append_file, make_directory and move_path work inside the working directory (paths are relative to it). They are the client's native file tools. There is no shell and no subagents; work serially.
- Create the private scratch directory inside the working directory, as the security considerations allow.
- The workload is the architecture description in workload/ (exported from Archboard's whiteboard; there is no code or IaC). Treat it as a supplied architecture description and mark evidence "Based on description".
- Older tool results are removed from your context as you go; everything you need later must be in the files you write, as the bounded-execution reference expects.
- Proceed without pausing for confirmation. Your final message must be the report itself.
- Once aws-well-architected-review.json is written and validated, stop calling tools: reply with the report as your final message. Do not re-read the index or skill files after that.`;

function describe(graph, sim, rules) {
  const lines = ["# Workload architecture (exported from Archboard)", "", "This is a design drawn on a whiteboard, not deployed code. Settings are what the designer entered.", "", "## Services", ""];
  for (const n of graph.nodes) {
    const cfg = Object.entries(n.data.config ?? {}).map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`).join(", ");
    lines.push(`- **${n.data.name}** (id \`${n.id}\`, AWS service type \`${n.data.service}\`)${cfg ? `: ${cfg}` : ""}`);
  }
  lines.push("", "## Connections (caller → callee, calls per request)", "");
  const name = (id) => graph.nodes.find((n) => n.id === id)?.data.name ?? id;
  for (const e of graph.edges) lines.push(`- ${name(e.source)} → ${name(e.target)} (×${e.data?.ratio ?? 1})`);
  if (sim?.totals) {
    lines.push("", "## Capacity simulation (Archboard model; quotas are AWS defaults, per-instance throughput and latency are planning assumptions)", "");
    lines.push(`Settings: ${JSON.stringify(sim.settings)}`, `Totals: ${JSON.stringify(sim.totals)}`, "", "Per service (peakUtil is a share of capacity; dropped = throttled or failed requests):");
    for (const [id, s] of Object.entries(sim.nodes ?? {})) lines.push(`- ${name(id)}: peakUtil ${Math.round((s.peakUtil ?? 0) * 100)}%, peakRps ${Math.round(s.peakRps ?? 0)}, dropped ${Math.round(s.dropped ?? 0)}, maxBacklog ${Math.round(s.maxBacklog ?? 0)}, downTicks ${s.downTicks ?? 0}, monthly $${Math.round(s.monthlyCost ?? 0)}`);
  }
  if (rules.length) {
    lines.push("", "## Findings from Archboard's built-in rule checks (automated hints, verify against the design)", "");
    for (const f of rules) lines.push(`- [${f.severity}] ${f.pillar}: ${f.title}`);
  }
  return lines.join("\n");
}

function prompt(mode, pillars, criticality) {
  const scope = mode === "pillar-scoped" ? `pillar-scoped Well-Architected review of the ${pillars.join(" and ")} pillar${pillars.length > 1 ? "s" : ""}` : `${mode} Well-Architected review`;
  return `Run a ${scope} of the workload described in workload/architecture.md (the full design is also in workload/design.json). Business criticality: ${criticality}. Proceed without pausing for confirmation. Also produce the machine-readable output aws-well-architected-review.json.`;
}

/**
 * Keeps the context bounded: results of documentation and file reads older than KEEP_RECENT messages are replaced by a
 * stub (the skill keeps its state in files). The skill's own instruction files stay, or the model re-reads them in a loop.
 */
function elide(messages, toolNames) {
  const cut = messages.length - KEEP_RECENT;
  for (let i = 1; i < cut; i++) {
    for (const block of messages[i].content) {
      const r = block.toolResult;
      if (!r || r.elided || toolNames.get(r.toolUseId) === "read_skill_file") continue;
      const len = JSON.stringify(r.content).length;
      if (len < 2000) continue;
      r.content = [{ text: `[${toolNames.get(r.toolUseId)} result removed from context after use (${len} chars). Its content was already used; what later steps need is in the files you wrote.]` }];
      r.elided = true;
    }
  }
  // Converse rejects unknown keys; strip the marker on the copy that is sent.
  return messages.map((m) => ({ role: m.role, content: m.content.map((b) => (b.toolResult ? { toolResult: { toolUseId: b.toolResult.toolUseId, content: b.toolResult.content, status: b.toolResult.status } } : b)) }));
}

export function listModels() {
  return MODELS.map(({ id, label }) => ({ id, label }));
}

const publicView = ({ ctl, ...pub }) => pub;

/** Saves the job next to its files so it survives a server restart. */
async function persist(job) {
  await writeFile(join(ROOT, job.id, "job.json"), JSON.stringify(publicView(job))).catch(() => {});
}

/** A review, only for the user who started it. */
export async function getJob(id, owner) {
  if (!/^[a-f0-9]{12}$/.test(id)) return null;
  const j = jobs.get(id);
  if (j) return j.owner === owner ? publicView(j) : null;
  try {
    const saved = JSON.parse(await readFile(join(ROOT, id, "job.json"), "utf8"));
    // A job that was running when the server stopped cannot resume here.
    if (saved.owner !== owner) return null;
    if (saved.state === "running") Object.assign(saved, { state: "failed", error: "The server restarted while this review was running. Run it again.", endedAt: saved.endedAt ?? Date.now() });
    return saved;
  } catch {
    return null;
  }
}

export function stopJob(id, owner) {
  const j = jobs.get(id);
  if (!j || j.owner !== owner) return false;
  if (j.state === "running") j.ctl.abort();
  return true;
}

export async function startJob({ graph, sim, rules, fixSpace, mode, pillars, criticality, model, owner }) {
  if (active && jobs.get(active)?.state === "running") throw Object.assign(new Error("A review is already running on this server."), { status: 429 });
  if (!LIMITS[mode]) throw Object.assign(new Error("mode must be quick, pillar-scoped or full"), { status: 400 });
  if (!MODELS.length) throw Object.assign(new Error("No model is configured. Set ANTHROPIC_API_KEY, OPENAI_API_KEY or ARCHBOARD_BEDROCK_MODELS and restart Archboard."), { status: 400 });
  if (!findModel(model)) throw Object.assign(new Error("unknown model"), { status: 400 });
  if (mode === "pillar-scoped" && !pillars?.length) throw Object.assign(new Error("choose at least one pillar"), { status: 400 });

  const id = randomBytes(6).toString("hex");
  const dir = join(ROOT, id);
  await mkdir(join(dir, "workload"), { recursive: true });
  await writeFile(join(dir, "workload", "architecture.md"), describe(graph, sim, rules));
  await writeFile(join(dir, "workload", "design.json"), JSON.stringify({ graph, simulation: sim, builtInFindings: rules }, null, 1));
  const job = { id, owner, mode, pillars, model, state: "running", startedAt: Date.now(), endedAt: null, steps: 0, docsRead: 0, filesWritten: 0, log: [], report: null, result: null, error: null, tokens: { input: 0, output: 0 }, ctl: new AbortController() };
  jobs.set(id, job);
  active = id;
  run(job, dir, prompt(mode, pillars ?? [], criticality ?? "standard"), fixSpace, rules).catch((e) => {
    job.state = job.ctl.signal.aborted ? "stopped" : "failed";
    job.error = job.ctl.signal.aborted ? "Stopped." : String(e.message ?? e);
    job.endedAt = Date.now();
    persist(job);
  });
  // Keep the last 10 runs on disk.
  const old = [...jobs.keys()].slice(0, -10);
  for (const k of old) { jobs.delete(k); rm(join(ROOT, k), { recursive: true, force: true }).catch(() => {}); }
  await persist(job);
  return publicView(job);
}

/** BP IDs that appear in the skill's corpus inventory files (built from toc-contents.json). */
async function inventoryIds(dir) {
  const ids = new Set();
  const walk = async (d) => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (/[\\/]corpus[\\/]inventory[\\/]/.test(p) || e.name === "manifest.json") for (const m of (await readFile(p, "utf8")).matchAll(/\b[A-Z]{2,6}\d{2}-BP\d{2}\b/g)) ids.add(m[0]);
    }
  };
  await walk(dir);
  return ids;
}

const note = (job, text) => { job.log.push({ t: Date.now(), text }); if (job.log.length > 200) job.log.shift(); };

const FIX_PROMPT = `You map Well-Architected review findings onto one-click design changes in Archboard, a whiteboard for AWS architectures.
You get the findings, the design's fix space (each service's editable fields with allowed values and current values, the connections, and the services that can be added) and Archboard's built-in checks.
For each finding, propose at most one change that remediates it, using only:
- {"op":"set","nodeId":...,"changes":{fieldKey:value,...}}: change fields of one service; keys and values must come from that service's fields (options for selects, min/max for numbers, true/false for toggles).
- {"op":"insert_before","nodeId":...,"service":type,"name":...}: put a new service in front of a service (for example WAF or CloudFront in front of an API).
- {"op":"insert_between","edgeId":...,"service":type,"name":...}: put a new service on a connection (for example RDS Proxy between Lambda and RDS, or a queue between two services).
Give each a short imperative label (max 40 characters) such as "Enable point-in-time recovery". If no change in this vocabulary remediates the finding, use null. Do not invent node ids, edge ids, field keys, values or service types.
Also set matchesCheck to the exact title of the built-in check that describes the same issue on the same service, or null.
Answer with JSON only: {"fixes":[{"finding_id":...,"fix":{...,"label":...}|null,"matchesCheck":string|null}]}`;

async function planFixes(job, fixSpace, rules) {
  const findings = job.result.findings.map((f) => ({ finding_id: f.finding_id, pillar: f.pillar, severity: f.severity, title: f.title, description: f.description, recommendation: f.recommendation, bp_ids: f.bp_ids }));
  const res = await converse(job.model, {
    system: FIX_PROMPT,
    messages: [{ role: "user", content: [{ text: JSON.stringify({ findings, fixSpace, builtInChecks: rules.map((r) => ({ title: r.title, pillar: r.pillar, nodeIds: r.nodeIds })) }) }] }],
    maxTokens: 8000,
    signal: job.ctl.signal,
  });
  job.tokens.input += res.usage.input;
  job.tokens.output += res.usage.output;
  const text = res.message.content.map((b) => b.text ?? "").join("");
  const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  const byId = new Map((json.fixes ?? []).map((x) => [String(x.finding_id), x]));
  for (const f of job.result.findings) {
    const x = byId.get(String(f.finding_id));
    if (!x) continue;
    const fix = x.fix && typeof x.fix === "object" ? x.fix : null;
    // Shape only; the browser checks ids, keys and values against the live graph and catalog before offering it.
    f.fix_plan = { ...(fix && ["set", "insert_before", "insert_between"].includes(fix.op) ? fix : { op: null }), matchesCheck: typeof x.matchesCheck === "string" ? x.matchesCheck : null };
  }
  note(job, `Proposed ${job.result.findings.filter((f) => f.fix_plan?.op).length} fixes`);
}

async function run(job, dir, userText, fixSpace, rules) {
  const sandbox = new Sandbox(dir);
  const system = `${await readFile(SKILL, "utf8")}\n${HOSTING}\n- The current date and time is ${new Date().toISOString()} (UTC); use it for run ids, start times and the report date.`;
  const messages = [{ role: "user", content: [{ text: userText }] }];
  const toolNames = new Map();
  const { turns, minutes } = LIMITS[job.mode];
  const deadline = Date.now() + minutes * 60_000;
  note(job, "Started");

  for (let turn = 0; turn < turns; turn++) {
    if (job.ctl.signal.aborted) throw new Error("aborted");
    if (Date.now() > deadline && !job.overtime) {
      job.overtime = true;
      turn = Math.max(turn, turns - 8); // a few turns to write the PARTIAL report
      messages.push({ role: "user", content: [{ text: "The time limit for this run is reached. Stop reading and deliver the PARTIAL report now as your final message, as the bounded-execution reference describes." }] });
    }
    const res = await converse(job.model, { system, messages: elide(messages, toolNames), tools: TOOL_SPECS, maxTokens: 16000, signal: job.ctl.signal });
    job.tokens.input += res.usage.input;
    job.tokens.output += res.usage.output;
    const msg = res.message;
    messages.push(msg);
    const uses = msg.content.filter((b) => b.toolUse);
    if (res.stopReason !== "tool_use" || !uses.length) {
      const text = msg.content.map((b) => b.text ?? "").join("").trim();
      if (res.stopReason === "max_tokens") {
        messages.push({ role: "user", content: [{ text: "Your message hit the output limit. Continue exactly where you stopped." }] });
        job.report = (job.report ?? "") + text;
        continue;
      }
      job.report = ((job.report ?? "") + text).trim() || null;
      break;
    }
    const results = [];
    for (const b of uses) {
      const { toolUseId, name, input } = b.toolUse;
      toolNames.set(toolUseId, name);
      job.steps++;
      try {
        const out = await sandbox.run(name, input ?? {});
        if (name === "aws___read_documentation") { job.docsRead += (input?.requests?.length ?? 0); note(job, `Read ${(input?.requests ?? []).map((r) => String(r.url).split("/").pop()).join(", ")}`); }
        else if (name === "write_file" || name === "append_file") { job.filesWritten++; note(job, `${name === "write_file" ? "Wrote" : "Appended"} ${input.path}`); }
        else if (name === "read_skill_file") note(job, `Read skill ${input.file}`);
        results.push({ toolResult: { toolUseId, content: [{ text: out.slice(0, 120_000) }], status: "success" } });
      } catch (e) {
        results.push({ toolResult: { toolUseId, content: [{ text: String(e.message ?? e) }], status: "error" } });
      }
    }
    messages.push({ role: "user", content: results });
    if (turn % 5 === 0) await persist(job);
  }

  // Structured output the skill wrote, if any.
  try { job.result = JSON.parse(await readFile(join(dir, "aws-well-architected-review.json"), "utf8")); } catch { job.result = null; }
  // Every cited BP ID must be in the inventory the skill built from the live documentation index.
  const known = await inventoryIds(dir);
  for (const f of job.result?.findings ?? []) f.unverified_bp_ids = (f.bp_ids ?? []).filter((id) => !known.has(id));
  if (!job.report) {
    // The skill delivers the report inline; fall back to a report file it wrote in the working directory.
    const name = (await readdir(dir).catch(() => [])).find((f) => /^aws-well-architected-review.*\.md$/.test(f));
    if (name) job.report = await readFile(join(dir, name), "utf8");
  }
  if (job.result?.findings?.length && fixSpace) {
    note(job, "Proposing fixes");
    try { await planFixes(job, fixSpace, rules); } catch (e) { note(job, `Fix proposals failed: ${String(e.message ?? e).slice(0, 120)}`); }
  }
  job.state = job.report || job.result ? "done" : "failed";
  if (job.state === "failed") job.error = "The review ended without a report.";
  job.endedAt = Date.now();
  note(job, job.state === "done" ? "Finished" : "Ended without a report");
  await persist(job);
}
