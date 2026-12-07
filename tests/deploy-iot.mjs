// Deploys a small IoT design to the running AWS Emulator, traces it and tears it down: node tests/deploy-iot.mjs
import { loadEmulator } from "../server/emulator-client.mjs";
import { deploy, teardown, trace } from "../server/deploy.mjs";
const n = (id, service, name, config = {}) => ({ id, type: "service", position: { x: 0, y: 0 }, data: { service, name, config } });
const graph = {
  nodes: [
    n("dev", "iot-devices", "Sensors", { devices: 5000, intervalSec: 10, payloadKb: 1 }),
    n("iot", "iot-core", "IoT Core", { publishQuota: 20000, ruleQuota: 20000, connectQuota: 3000, maxConnections: 500000, rules: 1, actionsPerRule: 2, basicIngest: false, payloadKb: 1, azDropShare: 0.33 }),
    n("k", "kinesis", "Telemetry stream", { shards: 2, recordKb: 1, efo: false, efoConsumers: 0, parallelization: 1, batchSize: 100 }),
    n("fn", "lambda", "Telemetry processor", { memoryMb: 512, durationMs: 50, concurrency: 50, initMs: 300 }),
    n("db", "dynamodb", "Device state", { mode: "ondemand", readShare: 0.2, pitr: true }),
    n("fh", "firehose", "Lake delivery", { bufferSeconds: 60 }),
    n("s3", "s3", "Telemetry lake", { readShare: 0, blockPublic: true, versioning: false, encrypted: true }),
  ],
  edges: [["dev", "iot"], ["iot", "k"], ["k", "fn"], ["fn", "db"], ["iot", "fh"], ["fh", "s3"]].map(([s, t], i) => ({ id: `e${i}`, source: s, target: t, data: { ratio: 1 } })),
};
const emu = loadEmulator();
const show = (e) => { if (e.type === "step" && e.status !== "ok") console.log(`  ${e.status.toUpperCase()} ${e.action}: ${e.detail ?? ""}`); if (e.type === "step" && /TopicRule/.test(e.action)) console.log(`  ${e.status} ${e.action}: ${e.detail}`); };
const st = await deploy(emu, graph, show);
console.log("deployed", st.id);
await trace(emu, st.id, (e) => { if (e.type === "probe" || e.type === "done") console.log("  trace", e.status ?? "", e.label ?? "", e.action ?? "", (e.detail ?? "").slice(0, 120), e.type === "done" ? JSON.stringify({ pass: e.pass, fail: e.fail, warn: e.warn }) : ""); });
await teardown(emu, st.id, (e) => { if (e.type === "done" || e.status === "fail") console.log("  teardown", e.type, e.ok ?? "", e.failed ?? "", e.detail ?? ""); });
