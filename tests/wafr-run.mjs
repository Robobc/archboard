// Runs a Well-Architected review of a small serverless design: node tests/wafr-run.mjs [mode] [model] [pillar]
import { startJob, getJob } from "../server/wafr/agent.mjs";
const [mode = "quick", model = process.env.ARCHBOARD_MODEL ?? "anthropic:claude-sonnet-4-5", pillar] = process.argv.slice(2);
const n = (id, service, name, config = {}) => ({ id, type: "service", position: { x: 0, y: 0 }, data: { service, name, config } });
const graph = {
  nodes: [n("u", "users", "Mobile app", { rps: 200 }), n("api", "apigw", "Orders API", { authorizer: "none", throttle: 10000 }), n("fn", "lambda", "Orders handler", { concurrency: 100, durationMs: 120, memoryMb: 512 }),
    n("db", "dynamodb", "Orders table", { mode: "ondemand", pitr: false }), n("q", "sqs", "Receipts queue", { dlq: false }), n("w", "lambda", "Receipt worker", { concurrency: 50 }), n("s3", "s3", "Receipts bucket", { encryption: "sse-s3", public: false })],
  edges: [["u", "api"], ["api", "fn"], ["fn", "db"], ["fn", "q"], ["q", "w"], ["w", "s3"]].map(([s, t], i) => ({ id: `e${i}`, source: s, target: t, data: { ratio: 1 } })),
};
const rules = [{ title: "Orders API has no authorizer", pillar: "Security", severity: "high" }, { title: "Receipts queue has no dead-letter queue", pillar: "Reliability", severity: "high" }];
const j = await startJob({ graph, sim: null, rules, mode, pillars: pillar ? [pillar] : [], criticality: "high", model });
let seen = 0;
for (;;) {
  await new Promise((r) => setTimeout(r, 5000));
  const s = await getJob(j.id);
  for (const l of s.log.slice(seen)) console.log(`  ${Math.round((l.t - s.startedAt) / 1000)}s ${l.text}`);
  seen = s.log.length;
  if (s.state !== "running") {
    console.log(`STATE ${s.state} steps ${s.steps} docs ${s.docsRead} files ${s.filesWritten} tokens in ${s.tokens.input} out ${s.tokens.output} ${Math.round((s.endedAt - s.startedAt) / 1000)}s ${s.error ?? ""}`);
    console.log("REPORT head:\n", (s.report ?? "").slice(0, 2500));
    if (s.result) console.log("JSON findings:", s.result.findings?.length, JSON.stringify(s.result.findings?.slice(0, 3), null, 1).slice(0, 1500));
    console.log("dir:", process.env.HOME + "/.archboard/reviews/" + j.id);
    process.exit(0);
  }
}
