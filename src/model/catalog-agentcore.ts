// Amazon Bedrock AgentCore. Quotas: docs.aws.amazon.com/bedrock-agentcore/latest/devguide/bedrock-agentcore-limits.html
// Prices: aws.amazon.com/bedrock/agentcore/pricing/ (list rates, checked 2026-11-25).
import { HOURS, MONTH_S, n, perMillion } from "./helpers";
import type { Config, ServiceDef } from "./types";

const VCPU_HR = 0.0895;
const GB_HR = 0.00945;

/** Sessions alive at once: each stays open for its active time plus the idle timeout. */
export function runtimeActiveSessions(c: Config, rps: number) {
  const turns = Math.max(1, n(c, "turnsPerSession"));
  const lifetime = n(c, "sessionMinutes") * 60 + n(c, "idleTimeout");
  return (rps / turns) * Math.min(lifetime, 8 * 3600);
}

export const AGENTCORE: ServiceDef[] = [
  {
    type: "agentcore-runtime",
    label: "AgentCore Runtime",
    code: "ACR",
    category: "agents",
    blurb: "Hosts agents in isolated microVM sessions",
    defaults: { invokeTps: 1000, newSessionTps: 25, maxSessions: 5000, turnsPerSession: 6, sessionMinutes: 4, idleTimeout: 900, invocationMs: 600, vcpu: 1, memoryGb: 2, cpuActive: 0.3, inboundAuth: "jwt" },
    fields: [
      { key: "invocationMs", label: "Agent turn time", kind: "number", unit: "ms", min: 50, max: 900000, step: 100, help: "Time in the agent's own code per turn. Model and tool calls drawn as connections add their own latency" },
      { key: "turnsPerSession", label: "Turns per session", kind: "number", min: 1, max: 1000, step: 1, help: "Invocations that reuse one runtimeSessionId" },
      { key: "sessionMinutes", label: "Active session length", kind: "number", unit: "min", min: 0, max: 480, step: 1 },
      { key: "idleTimeout", label: "Idle timeout", kind: "number", unit: "s", min: 60, max: 28800, step: 60, help: "idleRuntimeSessionTimeout; 900 s by default, 8 h at most" },
      { key: "newSessionTps", trust: "documented", label: "New session quota", kind: "number", unit: "sessions/s", min: 1, max: 10000, step: 5, help: "25 per account by default, adjustable. The tightest Runtime quota" },
      { key: "maxSessions", trust: "documented", label: "Active session quota", kind: "number", unit: "sessions", min: 1, max: 1000000, step: 500, help: "5,000 in us-east-1 and us-west-2, adjustable" },
      { key: "invokeTps", trust: "documented", label: "Data plane quota", kind: "number", unit: "req/s", min: 1, max: 100000, step: 100, help: "1,000 TPS per account, shared by every runtime" },
      { key: "vcpu", label: "vCPU per session", kind: "number", min: 0.25, max: 8, step: 0.25 },
      { key: "memoryGb", label: "Memory per session", kind: "number", unit: "GB", min: 0.125, max: 32, step: 0.5 },
      { key: "cpuActive", trust: "assumption", label: "CPU-busy share of a turn", kind: "number", min: 0.01, max: 1, step: 0.05, help: "CPU is not billed while the agent waits on model or tool I/O" },
      { key: "inboundAuth", label: "Inbound auth", kind: "select", options: [{ value: "jwt", label: "JWT (OAuth)" }, { value: "iam", label: "IAM (SigV4)" }] },
    ],
    capacity: (c) => {
      const turns = Math.max(1, n(c, "turnsPerSession"));
      const lifetime = Math.min(n(c, "sessionMinutes") * 60 + n(c, "idleTimeout"), 8 * 3600);
      return Math.min(n(c, "invokeTps"), n(c, "newSessionTps") * turns, (n(c, "maxSessions") * turns) / Math.max(1, lifetime));
    },
    latency: (c) => n(c, "invocationMs"),
    azSurvival: () => 1,
    cost: (c, rps) => {
      const cpu = (rps * MONTH_S * (n(c, "invocationMs") / 1000) * n(c, "cpuActive") * n(c, "vcpu") * VCPU_HR) / 3600;
      const mem = runtimeActiveSessions(c, rps) * n(c, "memoryGb") * HOURS * GB_HR;
      return cpu + mem;
    },
    deployable: true,
    basis:
      "Throughput is the lowest of: 1,000 invocations/s per account, 25 new sessions/s × turns per session, and 5,000 active sessions ÷ session lifetime (active time plus idle timeout). $0.0895 per vCPU-hour of active CPU and $0.00945 per GB-hour of session memory.",
  },
  {
    type: "agentcore-gateway",
    label: "AgentCore Gateway",
    code: "ACG",
    category: "agents",
    blurb: "Turns APIs and Lambdas into MCP tools",
    defaults: { toolTps: 200, toolsIndexed: 40, searchShare: 0, overheadMs: 40, authorizer: "jwt" },
    fields: [
      { key: "toolTps", trust: "documented", label: "Tool call quota", kind: "number", unit: "req/s", min: 1, max: 100000, step: 50, help: "tools/call and tools/list: 200 TPS per gateway and per account, adjustable" },
      { key: "toolsIndexed", label: "Tools", kind: "number", min: 1, max: 100000, step: 10, help: "Up to 100 targets per gateway and 1,000 tools per target" },
      { key: "searchShare", label: "Semantic search share", kind: "number", min: 0, max: 1, step: 0.05, help: "Search-based tool calls are limited to 25 per minute" },
      { key: "overheadMs", trust: "assumption", label: "Gateway overhead", kind: "number", unit: "ms", min: 1, max: 10000, step: 5, help: "Not documented by AWS; measure it" },
      { key: "authorizer", label: "Inbound authorizer", kind: "select", options: [{ value: "jwt", label: "Custom JWT" }, { value: "iam", label: "AWS IAM" }, { value: "none", label: "None" }] },
    ],
    capacity: (c) => {
      const sh = n(c, "searchShare");
      return Math.min(n(c, "toolTps"), sh > 0 ? 25 / 60 / sh : Infinity);
    },
    latency: (c) => n(c, "overheadMs"),
    azSurvival: () => 1,
    cost: (c, rps) => perMillion(rps * (1 - n(c, "searchShare")), 5) + perMillion(rps * n(c, "searchShare"), 25) + (n(c, "toolsIndexed") / 100) * 0.02,
    deployable: true,
    basis: "200 tool calls/s per gateway and per account; semantic tool search 25 per minute. $0.005 per 1,000 invocations, $0.025 per 1,000 searches, $0.02 per 100 tools indexed a month. The emulator serves a real MCP URL.",
  },
  {
    type: "agentcore-memory",
    label: "AgentCore Memory",
    code: "ACM",
    category: "agents",
    blurb: "Short-term events and long-term memory",
    defaults: { readShare: 0.5, createEventTps: 200, retrieveTps: 30, eventKb: 12, longTermRecords: 50000, strategies: "builtin", latencyMs: 60 },
    fields: [
      { key: "readShare", label: "Retrieval share of calls", kind: "number", min: 0, max: 1, step: 0.05, help: "RetrieveMemoryRecords calls; the rest are CreateEvent" },
      { key: "createEventTps", trust: "documented", label: "CreateEvent quota", kind: "number", unit: "req/s", min: 1, max: 100000, step: 50, help: "200 per account, adjustable; 5 per actor and session with conversational payloads" },
      { key: "retrieveTps", trust: "documented", label: "RetrieveMemoryRecords quota", kind: "number", unit: "req/s", min: 1, max: 100000, step: 10, help: "30 per account" },
      { key: "eventKb", label: "Event size", kind: "number", unit: "KB", min: 12, max: 64, step: 1, help: "Billed at 12 KB minimum and 64 KB maximum per event" },
      { key: "longTermRecords", label: "Long-term records stored", kind: "number", min: 0, max: 1e9, step: 1000 },
      { key: "strategies", label: "Long-term strategies", kind: "select", options: [{ value: "builtin", label: "Built-in" }, { value: "self", label: "Self-managed" }] },
      { key: "latencyMs", trust: "assumption", label: "Call latency", kind: "number", unit: "ms", min: 1, max: 10000, step: 5, help: "Not documented by AWS; measure it" },
    ],
    capacity: (c) => {
      const r = n(c, "readShare");
      return Math.min(r < 1 ? n(c, "createEventTps") / (1 - r) : Infinity, r > 0 ? n(c, "retrieveTps") / r : Infinity);
    },
    latency: (c) => n(c, "latencyMs"),
    azSurvival: () => 1,
    cost: (c, rps) => {
      const r = n(c, "readShare");
      const ingestGb = (rps * (1 - r) * MONTH_S * Math.min(64, Math.max(12, n(c, "eventKb")))) / 1e6;
      return ingestGb * 1.0 + perMillion(rps * r, 500) + (n(c, "longTermRecords") / 1000) * (c.strategies === "self" ? 0.25 : 0.75);
    },
    deployable: true,
    basis: "CreateEvent 200/s and RetrieveMemoryRecords 30/s per account. Short-term ingestion $1.00 per GB; long-term retrieval $0.50 per 1,000; built-in long-term storage $0.75 per 1,000 records a month.",
  },
  {
    type: "agentcore-identity",
    label: "AgentCore Identity",
    code: "ACI",
    category: "agents",
    blurb: "Agent identities and outbound credentials",
    defaults: { tokenTps: 200, viaAgentCore: true },
    fields: [
      { key: "tokenTps", trust: "documented", label: "Token request quota", kind: "number", unit: "req/s", min: 1, max: 100000, step: 50, help: "GetWorkloadAccessToken and GetResourceOauth2Token: 200 TPS each, adjustable" },
      { key: "viaAgentCore", label: "Used through Runtime or Gateway", kind: "toggle", help: "No charge when called through Runtime or Gateway" },
    ],
    capacity: (c) => n(c, "tokenTps"),
    latency: () => 20,
    azSurvival: () => 1,
    cost: (c, rps) => (c.viaAgentCore ? 0 : perMillion(rps, 10)),
    deployable: true,
    basis: "Token and API key requests at 200/s each. $0.010 per 1,000 requests, free through Runtime or Gateway.",
  },
  {
    type: "agentcore-code",
    label: "AgentCore Code Interpreter",
    code: "ACX",
    category: "agents",
    blurb: "Sandboxed code execution for agents",
    defaults: { callsPerSession: 4, sessionSeconds: 180, execMs: 1500, memoryGb: 2, cpuActive: 0.5, maxSessions: 1000 },
    fields: [
      { key: "callsPerSession", label: "Executions per session", kind: "number", min: 1, max: 1000, step: 1 },
      { key: "sessionSeconds", label: "Session length", kind: "number", unit: "s", min: 1, max: 28800, step: 10 },
      { key: "execMs", label: "Execution time", kind: "number", unit: "ms", min: 10, max: 900000, step: 100 },
      { key: "maxSessions", trust: "documented", label: "Concurrent session quota", kind: "number", min: 1, max: 100000, step: 100, help: "1,000 by default, raised through a Support case" },
      { key: "memoryGb", label: "Peak memory", kind: "number", unit: "GB", min: 0.125, max: 8, step: 0.5, help: "Sessions get 2 vCPU and 8 GB; memory bills on peak use" },
      { key: "cpuActive", trust: "assumption", label: "CPU-busy share", kind: "number", min: 0.01, max: 1, step: 0.05 },
    ],
    capacity: (c) => {
      const k = Math.max(1, n(c, "callsPerSession"));
      return Math.min(30, 30 * k, (n(c, "maxSessions") * k) / Math.max(1, n(c, "sessionSeconds")));
    },
    latency: (c) => n(c, "execMs"),
    azSurvival: () => 1,
    cost: (c, rps) => {
      const sessionsPerS = rps / Math.max(1, n(c, "callsPerSession"));
      const secs = sessionsPerS * MONTH_S * n(c, "sessionSeconds");
      return (secs * (2 * n(c, "cpuActive") * VCPU_HR + n(c, "memoryGb") * GB_HR)) / 3600;
    },
    deployable: true,
    basis: "Start, invoke and stop are each limited to 30 TPS; 1,000 concurrent sessions of 2 vCPU and 8 GB. $0.0895 per vCPU-hour and $0.00945 per GB-hour, per second.",
  },
  {
    type: "agentcore-browser",
    label: "AgentCore Browser",
    code: "ACB",
    category: "agents",
    blurb: "Managed headless browser sessions",
    defaults: { sessionSeconds: 90, memoryGb: 2, cpuActive: 0.6, maxSessions: 1000 },
    fields: [
      { key: "sessionSeconds", label: "Task length", kind: "number", unit: "s", min: 1, max: 28800, step: 10, help: "One request is one browser session" },
      { key: "maxSessions", trust: "documented", label: "Concurrent session quota", kind: "number", min: 1, max: 100000, step: 100, help: "1,000 by default, adjustable" },
      { key: "memoryGb", label: "Peak memory", kind: "number", unit: "GB", min: 0.125, max: 4, step: 0.25, help: "Sessions get 1 vCPU and 4 GB" },
      { key: "cpuActive", trust: "assumption", label: "CPU-busy share", kind: "number", min: 0.01, max: 1, step: 0.05 },
    ],
    capacity: (c) => Math.min(30, n(c, "maxSessions") / Math.max(1, n(c, "sessionSeconds"))),
    latency: (c) => n(c, "sessionSeconds") * 1000,
    azSurvival: () => 1,
    cost: (c, rps) => (rps * MONTH_S * n(c, "sessionSeconds") * (n(c, "cpuActive") * VCPU_HR + n(c, "memoryGb") * GB_HR)) / 3600,
    deployable: true,
    basis: "StartBrowserSession 30 TPS, InvokeBrowser 5 TPS and 1,000 concurrent sessions of 1 vCPU and 4 GB. Billed per second at the Code Interpreter rates.",
  },
];
