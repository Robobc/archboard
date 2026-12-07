// Model providers for the Well-Architected review. Every provider is driven through one Bedrock-Converse-shaped call:
//   converse({ model, system, messages, tools, maxTokens, signal }) -> { message, stopReason, usage }
// where messages and the returned message use Converse content blocks ({text}, {toolUse}, {toolResult}).
//
// Configure one or more (the review stays disabled when none is set):
//   Amazon Bedrock : AWS credentials in the usual chain + ARCHBOARD_BEDROCK_MODELS (comma-separated model or profile IDs)
//   Anthropic      : ANTHROPIC_API_KEY  (+ optional ARCHBOARD_ANTHROPIC_MODELS)
//   OpenAI         : OPENAI_API_KEY     (+ optional ARCHBOARD_OPENAI_MODELS, OPENAI_BASE_URL)
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";

const list = (v, dflt) => (v ?? dflt).split(",").map((s) => s.trim()).filter(Boolean);
const REGION = process.env.ARCHBOARD_BEDROCK_REGION ?? process.env.AWS_REGION ?? "us-east-1";

function providers() {
  const out = [];
  const bedrock = list(process.env.ARCHBOARD_BEDROCK_MODELS, "");
  if (bedrock.length) out.push(...bedrock.map((id) => ({ id: `bedrock:${id}`, label: `${id} (Bedrock)`, provider: "bedrock", model: id })));
  if (process.env.ANTHROPIC_API_KEY)
    out.push(...list(process.env.ARCHBOARD_ANTHROPIC_MODELS, "claude-sonnet-4-5").map((id) => ({ id: `anthropic:${id}`, label: `${id} (Anthropic)`, provider: "anthropic", model: id })));
  if (process.env.OPENAI_API_KEY)
    out.push(...list(process.env.ARCHBOARD_OPENAI_MODELS, "gpt-5").map((id) => ({ id: `openai:${id}`, label: `${id} (OpenAI)`, provider: "openai", model: id })));
  return out;
}

export const MODELS = providers();
export const findModel = (id) => MODELS.find((m) => m.id === id) ?? null;

// ------------------------------------------------------------------ Bedrock
let bedrockClient;
async function bedrock(m, { system, messages, tools, maxTokens, signal }) {
  bedrockClient ??= new BedrockRuntimeClient({ region: REGION, maxAttempts: 6 });
  const res = await bedrockClient.send(new ConverseCommand({
    modelId: m.model,
    system: [{ text: system }],
    messages,
    ...(tools?.length ? { toolConfig: { tools: tools.map((t) => ({ toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.schema } } })) } } : {}),
    inferenceConfig: { maxTokens },
  }), { abortSignal: signal });
  return {
    message: res.output.message,
    stopReason: res.stopReason,
    usage: { input: (res.usage?.inputTokens ?? 0) + (res.usage?.cacheReadInputTokens ?? 0), output: res.usage?.outputTokens ?? 0 },
  };
}

// ------------------------------------------------------------------ HTTP helper with retries
async function post(url, headers, body, signal) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal });
    if (r.ok) return r.json();
    const text = await r.text();
    if ((r.status === 429 || r.status >= 500) && attempt < 5) {
      await new Promise((ok) => setTimeout(ok, Math.min(2 ** attempt * 1000, 20_000)));
      continue;
    }
    throw new Error(`${new URL(url).host} ${r.status}: ${text.slice(0, 300)}`);
  }
}

const toolResultText = (r) => (r.content ?? []).map((c) => c.text ?? "").join("\n");

// ------------------------------------------------------------------ Anthropic Messages API
async function anthropic(m, { system, messages, tools, maxTokens, signal }) {
  const body = {
    model: m.model,
    max_tokens: maxTokens,
    system,
    tools: (tools ?? []).map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })),
    messages: messages.map((msg) => ({
      role: msg.role,
      content: msg.content.filter((b) => b.text === undefined || b.text.trim() !== "").map((b) => {
        if (b.text !== undefined) return { type: "text", text: b.text };
        if (b.toolUse) return { type: "tool_use", id: b.toolUse.toolUseId, name: b.toolUse.name, input: b.toolUse.input ?? {} };
        if (b.toolResult) return { type: "tool_result", tool_use_id: b.toolResult.toolUseId, content: toolResultText(b.toolResult), is_error: b.toolResult.status === "error" };
        return { type: "text", text: "" };
      }),
    })),
  };
  if (!body.tools.length) delete body.tools;
  const res = await post(`${process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com"}/v1/messages`,
    { "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" }, body, signal);
  const content = res.content.map((c) => (c.type === "tool_use" ? { toolUse: { toolUseId: c.id, name: c.name, input: c.input } } : { text: c.text ?? "" }));
  const stopReason = res.stop_reason === "tool_use" ? "tool_use" : res.stop_reason === "max_tokens" ? "max_tokens" : "end_turn";
  return { message: { role: "assistant", content }, stopReason, usage: { input: (res.usage?.input_tokens ?? 0) + (res.usage?.cache_read_input_tokens ?? 0), output: res.usage?.output_tokens ?? 0 } };
}

// ------------------------------------------------------------------ OpenAI Chat Completions API
async function openai(m, { system, messages, tools, maxTokens, signal }) {
  const out = [{ role: "system", content: system }];
  for (const msg of messages) {
    if (msg.role === "assistant") {
      const text = msg.content.filter((b) => b.text !== undefined).map((b) => b.text).join("");
      const calls = msg.content.filter((b) => b.toolUse).map((b) => ({ id: b.toolUse.toolUseId, type: "function", function: { name: b.toolUse.name, arguments: JSON.stringify(b.toolUse.input ?? {}) } }));
      out.push({ role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
    } else {
      for (const b of msg.content) {
        if (b.toolResult) out.push({ role: "tool", tool_call_id: b.toolResult.toolUseId, content: (b.toolResult.status === "error" ? "ERROR: " : "") + toolResultText(b.toolResult) });
      }
      const text = msg.content.filter((b) => b.text !== undefined).map((b) => b.text).join("");
      if (text) out.push({ role: "user", content: text });
    }
  }
  const body = { model: m.model, messages: out, max_completion_tokens: maxTokens };
  if (tools?.length) body.tools = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.schema } }));
  const res = await post(`${process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1"}/chat/completions`,
    { authorization: `Bearer ${process.env.OPENAI_API_KEY}` }, body, signal);
  const choice = res.choices[0];
  const content = [];
  if (choice.message.content) content.push({ text: choice.message.content });
  for (const c of choice.message.tool_calls ?? []) {
    let input = {};
    try { input = JSON.parse(c.function.arguments || "{}"); } catch { input = { _raw: c.function.arguments }; }
    content.push({ toolUse: { toolUseId: c.id, name: c.function.name, input } });
  }
  if (!content.length) content.push({ text: "" });
  const stopReason = choice.finish_reason === "tool_calls" ? "tool_use" : choice.finish_reason === "length" ? "max_tokens" : "end_turn";
  return { message: { role: "assistant", content }, stopReason, usage: { input: res.usage?.prompt_tokens ?? 0, output: res.usage?.completion_tokens ?? 0 } };
}

const IMPL = { bedrock, anthropic, openai };

/** One model turn, whatever the provider. */
export function converse(modelId, args) {
  const m = findModel(modelId);
  if (!m) throw Object.assign(new Error("unknown model"), { status: 400 });
  return IMPL[m.provider](m, args);
}
