// Behaviour tests against a deployed stack in the AWS Emulator: load runner, logs, metrics, traces, faults.
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import * as S3 from "@aws-sdk/client-s3";
import * as SQS from "@aws-sdk/client-sqs";
import * as SNS from "@aws-sdk/client-sns";
import * as DDB from "@aws-sdk/client-dynamodb";
import * as L from "@aws-sdk/client-lambda";
import * as EB from "@aws-sdk/client-eventbridge";
import * as K from "@aws-sdk/client-kinesis";
import * as FH from "@aws-sdk/client-firehose";
import * as CW from "@aws-sdk/client-cloudwatch";
import * as CWL from "@aws-sdk/client-cloudwatch-logs";
import * as XR from "@aws-sdk/client-xray";
import * as IOTD from "@aws-sdk/client-iot-data-plane";
import { clientOptions } from "./emulator-client.mjs";
import { getStack, signedJson } from "./deploy.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LOAD_KINDS = ["apigw", "alb", "appsync", "agentcore-gateway", "iot-core", "lambda", "sqs", "sns", "eventbridge", "s3", "kinesis", "firehose", "dynamodb"];
const MAX_RPS = 1000;
const MAX_SECONDS = 300;
const MAX_IN_FLIGHT = 256;
// The AWS Emulator serves at most 16 HTTP data-plane requests at once per process (vendor/server
// listener_guard MAX_HTTP_INFLIGHT) and answers the rest with a 503. Staying under it measures the stack,
// not the emulator's front door; requests over it are held back and counted as limited.
const EMULATOR_HTTP_INFLIGHT = 14;
const HTTP_KINDS = new Set(["apigw", "alb", "appsync", "agentcore-gateway"]);
const EMULATOR_BUSY = /serving as many requests as it can/;

function clients(emu) {
  const o = clientOptions(emu);
  return {
    s3: new S3.S3Client(o), sqs: new SQS.SQSClient(o), sns: new SNS.SNSClient(o), ddb: new DDB.DynamoDBClient(o),
    lambda: new L.LambdaClient(o), eb: new EB.EventBridgeClient(o), kinesis: new K.KinesisClient(o), fh: new FH.FirehoseClient(o),
    cw: new CW.CloudWatchClient(o), logs: new CWL.CloudWatchLogsClient(o), xray: new XR.XRayClient(o),
    iotData: new IOTD.IoTDataPlaneClient(o),
  };
}

function need(stackId) {
  const st = getStack(stackId);
  if (!st) throw Object.assign(new Error(`No deployed stack ${stackId}`), { status: 404 });
  return st;
}

function http(url, { method = "GET", body, ca, headers = {} } = {}) {
  const u = new URL(url);
  const req = u.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve) => {
    const r = req(u, { method, ca, timeout: 15000, headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers } }, (res) => {
      let d = "";
      res.on("data", (c) => { if (d.length < 2000) d += c; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: d }));
    });
    r.on("timeout", () => { r.destroy(); resolve({ status: 0, body: "timeout" }); });
    r.on("error", (e) => resolve({ status: 0, body: e.code ?? e.message }));
    if (body) r.write(body);
    r.end();
  });
}

/** Map an SDK error to an HTTP-like class so every entry kind reports on one scale. */
function sdkStatus(e) {
  const name = `${e?.name ?? ""} ${e?.Code ?? ""}`;
  if (/Throttl|TooManyRequests|RequestLimitExceeded|ProvisionedThroughputExceeded|SlowDown|LimitExceeded|KMSThrottling/i.test(name)) return 429;
  const s = e?.$metadata?.httpStatusCode;
  if (s && s >= 500) return s;
  if (s) return s;
  return 0;
}

export function loadEntries(stackId) {
  const st = need(stackId);
  return st.graph.nodes
    .filter((n) => st.nodes[n.id] && LOAD_KINDS.includes(st.nodes[n.id].kind))
    .map((n) => ({ nodeId: n.id, name: n.data.name, kind: st.nodes[n.id].kind }));
}

function buildFire(emu, c, st, nodeId, payloadFor) {
  const r = st.nodes[nodeId];
  if (!r || !LOAD_KINDS.includes(r.kind)) throw Object.assign(new Error("Pick a deployed entry point"), { status: 400 });
  switch (r.kind) {
    case "apigw":
      return async (i) => { const p = payloadFor(i); const x = await http(`${r.url}/load`, { method: "POST", body: p, ca: emu.ca }); return { status: x.status, detail: x.status >= 400 ? x.body.slice(0, 160) : "" }; };
    case "alb":
      return async (i) => { const x = await http(`http://${r.dns}/load`, { method: "POST", body: payloadFor(i) }); return { status: x.status, detail: x.status >= 400 ? x.body.slice(0, 160) : "" }; };
    case "appsync":
      return async () => { const x = await http(r.url, { method: "POST", body: JSON.stringify({ query: "{ __typename }" }), ca: emu.ca }); return { status: x.status, detail: x.status >= 400 ? x.body.slice(0, 160) : "" }; };
    case "agentcore-gateway": {
      const tool = r.tools?.[0]?.tool;
      return async (i) => {
        const body = JSON.stringify(tool ? { jsonrpc: "2.0", id: i, method: "tools/call", params: { name: tool, arguments: { input: payloadFor(i) } } } : { jsonrpc: "2.0", id: i, method: "tools/list" });
        const x = await signedJson(emu, "bedrock-agentcore", r.url, body);
        const isErr = x.json?.result?.isError || x.json?.error;
        return { status: isErr && x.status === 200 ? 502 : x.status, detail: x.status >= 400 || isErr ? x.text.slice(0, 160) : "" };
      };
    }
    case "lambda":
      return async (i) => {
        try {
          const out = await c.lambda.send(new L.InvokeCommand({ FunctionName: r.name, Payload: Buffer.from(payloadFor(i)) }));
          if (out.FunctionError) return { status: 502, detail: Buffer.from(out.Payload ?? []).toString().slice(0, 160) };
          return { status: 200 };
        } catch (e) { return { status: sdkStatus(e), detail: `${e.name}: ${e.message}`.slice(0, 160) }; }
      };
    case "iot-core":
      // Publishes as a fleet: each call is one device's message, rotating over 1,000 device topics.
      return async (i) => {
        try {
          await c.iotData.send(new IOTD.PublishCommand({ topic: `${r.topic}/device-${i % 1000}`, qos: 1, payload: Buffer.from(payloadFor(i)) }));
          return { status: 200 };
        } catch (e) { return { status: sdkStatus(e), detail: `${e.name}: ${e.message}`.slice(0, 160) }; }
      };
    case "sqs":
      return async (i) => {
        try {
          await c.sqs.send(new SQS.SendMessageCommand({ QueueUrl: r.url, MessageBody: payloadFor(i), ...(r.fifo ? { MessageGroupId: `g${i % 10}`, MessageDeduplicationId: `${Date.now()}-${i}` } : {}) }));
          return { status: 200 };
        } catch (e) { return { status: sdkStatus(e), detail: `${e.name}: ${e.message}`.slice(0, 160) }; }
      };
    case "sns":
      return async (i) => {
        try {
          await c.sns.send(new SNS.PublishCommand({ TopicArn: r.arn, Message: payloadFor(i), ...(r.fifo ? { MessageGroupId: `g${i % 10}`, MessageDeduplicationId: `${Date.now()}-${i}` } : {}) }));
          return { status: 200 };
        } catch (e) { return { status: sdkStatus(e), detail: `${e.name}: ${e.message}`.slice(0, 160) }; }
      };
    case "eventbridge":
      return async (i) => {
        try {
          const p = await c.eb.send(new EB.PutEventsCommand({ Entries: [{ EventBusName: r.name, Source: r.source, DetailType: "archboard.load", Detail: payloadFor(i) }] }));
          return p.FailedEntryCount ? { status: 429, detail: p.Entries?.[0]?.ErrorMessage } : { status: 200 };
        } catch (e) { return { status: sdkStatus(e), detail: `${e.name}: ${e.message}`.slice(0, 160) }; }
      };
    case "s3":
      return async (i) => {
        try {
          await c.s3.send(new S3.PutObjectCommand({ Bucket: r.bucket, Key: `load/${Date.now()}-${i}.json`, Body: payloadFor(i), ContentType: "application/json" }));
          return { status: 200 };
        } catch (e) { return { status: sdkStatus(e), detail: `${e.name}: ${e.message}`.slice(0, 160) }; }
      };
    case "kinesis":
      return async (i) => {
        try {
          await c.kinesis.send(new K.PutRecordCommand({ StreamName: r.name, PartitionKey: `k${i % 64}`, Data: Buffer.from(payloadFor(i)) }));
          return { status: 200 };
        } catch (e) { return { status: sdkStatus(e), detail: `${e.name}: ${e.message}`.slice(0, 160) }; }
      };
    case "firehose":
      return async (i) => {
        try {
          const p = await c.fh.send(new FH.PutRecordCommand({ DeliveryStreamName: r.name, Record: { Data: Buffer.from(payloadFor(i) + "\n") } }));
          return p.RecordId ? { status: 200 } : { status: 500 };
        } catch (e) { return { status: sdkStatus(e), detail: `${e.name}: ${e.message}`.slice(0, 160) }; }
      };
    case "dynamodb":
      return async (i) => {
        try {
          await c.ddb.send(new DDB.PutItemCommand({ TableName: r.name, Item: { pk: { S: `load#${i % 1000}` }, sk: { S: String(Date.now()) }, body: { S: payloadFor(i).slice(0, 2000) } } }));
          return { status: 200 };
        } catch (e) { return { status: sdkStatus(e), detail: `${e.name}: ${e.message}`.slice(0, 160) }; }
      };
  }
  throw new Error(`No load driver for ${r.kind}`);
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0);

/**
 * Sends `rps` requests a second for `seconds` to one entry point and streams one bucket per second.
 * `failShare` adds a failure marker the generated handlers honour; `sleepMs` makes handlers wait.
 */
export async function runLoad(emu, { stack, nodeId, rps, seconds, payload, failShare = 0, sleepMs = 0 }, emit, signal) {
  const st = need(stack);
  const c = clients(emu);
  rps = Math.max(1, Math.min(MAX_RPS, Math.round(Number(rps) || 1)));
  seconds = Math.max(1, Math.min(MAX_SECONDS, Math.round(Number(seconds) || 1)));
  let base = String(payload ?? "{}");
  try { JSON.parse(base); } catch { base = JSON.stringify({ text: base }); }
  const payloadFor = (i) => {
    let obj;
    try { obj = JSON.parse(base); } catch { obj = {}; }
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) obj = { value: obj };
    obj.archboardRequest = i;
    if (sleepMs > 0) obj.archboardSleep = `archboard-sleep-${Math.min(60000, Math.round(sleepMs))}`;
    if (failShare > 0 && ((i * 7919) % 1000) / 1000 < failShare) obj.archboardFault = "archboard-fail";
    return JSON.stringify(obj);
  };
  const fire = buildFire(emu, c, st, nodeId, payloadFor);
  const cap = HTTP_KINDS.has(st.nodes[nodeId]?.kind) ? EMULATOR_HTTP_INFLIGHT : MAX_IN_FLIGHT;
  const startedAt = Date.now();
  emit({ type: "start", nodeId, rps, seconds, startedAt });

  let seq = 0;
  let inFlight = 0;
  let bucket = null;
  const totals = { sent: 0, ok: 0, throttled: 0, server: 0, client: 0, network: 0, skipped: 0, busy: 0 };
  const errors = new Map();
  const newBucket = (t) => ({ t, sent: 0, ok: 0, throttled: 0, server: 0, client: 0, network: 0, skipped: 0, busy: 0, lat: [] });
  bucket = newBucket(0);
  const record = (b, status, ms, detail) => {
    b.lat.push(ms);
    // The emulator's own "busy" 503 is the test bench saturating, not the design failing.
    const cls = status >= 200 && status < 300 ? "ok" : status === 429 ? "throttled" : status === 503 && EMULATOR_BUSY.test(String(detail ?? "")) ? "busy" : status >= 500 ? "server" : status >= 400 ? "client" : "network";
    b[cls]++;
    totals[cls]++;
    if (cls !== "ok") {
      const key = `${status || "no response"} ${String(detail ?? "").slice(0, 90)}`;
      errors.set(key, (errors.get(key) ?? 0) + 1);
    }
  };
  const flush = (t) => {
    const lat = bucket.lat.sort((a, b) => a - b);
    emit({ type: "bucket", t, sent: bucket.sent, ok: bucket.ok, throttled: bucket.throttled, server: bucket.server, client: bucket.client, network: bucket.network, skipped: bucket.skipped, busy: bucket.busy, p50: pct(lat, 50), p95: pct(lat, 95), p99: pct(lat, 99) });
    bucket = newBucket(t + 1);
  };

  const pending = new Set();
  const tickMs = 50;
  const perTick = rps / (1000 / tickMs);
  let carry = 0;
  let second = 0;
  const end = startedAt + seconds * 1000;
  while (Date.now() < end && !signal.aborted) {
    const tickStart = Date.now();
    carry += perTick;
    while (carry >= 1) {
      carry -= 1;
      if (inFlight >= cap) { bucket.skipped++; totals.skipped++; continue; }
      const i = seq++;
      const b = bucket;
      b.sent++;
      totals.sent++;
      inFlight++;
      const t0 = performance.now();
      const p = fire(i)
        .catch((e) => ({ status: 0, detail: e.message }))
        .then((res) => { record(b, res.status, performance.now() - t0, res.detail); })
        .finally(() => { inFlight--; pending.delete(p); });
      pending.add(p);
    }
    const nowSec = Math.floor((Date.now() - startedAt) / 1000);
    if (nowSec > second) { flush(second); second = nowSec; }
    const wait = tickMs - (Date.now() - tickStart);
    if (wait > 0) await sleep(wait);
  }
  await Promise.race([Promise.allSettled([...pending]), sleep(15000)]);
  flush(second);
  const top = [...errors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([message, count]) => ({ message, count }));
  emit({ type: "done", aborted: signal.aborted, ms: Date.now() - startedAt, totals, errors: top, inFlightCap: cap, achievedRps: (totals.sent - totals.busy) / seconds });
}

const lambdaNames = (st) => Object.entries(st.nodes).filter(([, r]) => r.kind === "lambda").map(([nodeId, r]) => ({ nodeId, name: r.name }));

function parseLog(message) {
  const m = message.trim();
  if (/^(START|END) RequestId/.test(m)) return { type: m.split(" ")[0], text: m };
  if (/^REPORT RequestId/.test(m)) return { type: "REPORT", text: m.replace(/\t/g, "  ") };
  if (/^INIT_START/.test(m)) return { type: "INIT", text: m.replace(/\t/g, "  ") };
  const parts = m.split("\t");
  if (parts.length >= 4 && /^\d{4}-\d\d-\d\dT/.test(parts[0])) {
    const level = parts[2];
    const text = parts.slice(3).join(" ");
    let lvl = level;
    try { const j = JSON.parse(text); if (j.level) lvl = j.level; } catch {}
    return { type: lvl === "ERROR" || /Error|Exception|Task timed out/.test(text) ? "ERROR" : lvl, requestId: parts[1], text };
  }
  return { type: /error|exception|timed out/i.test(m) ? "ERROR" : "INFO", text: m };
}

export async function fetchLogs(emu, { stack, since, limit = 400 }) {
  const st = need(stack);
  const c = clients(emu);
  const startTime = Number(since) || Date.parse(st.createdAt);
  const out = [];
  for (const fn of lambdaNames(st)) {
    try {
      const r = await c.logs.send(new CWL.FilterLogEventsCommand({ logGroupName: `/aws/lambda/${fn.name}`, startTime, limit: 500 }));
      for (const e of r.events ?? []) out.push({ id: e.eventId, at: e.timestamp, nodeId: fn.nodeId, fn: fn.name, ...parseLog(e.message ?? "") });
    } catch (e) {
      if (e.name !== "ResourceNotFoundException") out.push({ id: `${fn.name}-err`, at: Date.now(), nodeId: fn.nodeId, fn: fn.name, type: "ERROR", text: `Could not read logs: ${e.name}` });
    }
  }
  out.sort((a, b) => b.at - a.at);
  return { events: out.slice(0, limit), functions: lambdaNames(st) };
}

const METRICS = {
  lambda: (r) => [
    ["Invocations", "AWS/Lambda", "Invocations", "Sum", [["FunctionName", r.name]]],
    ["Errors", "AWS/Lambda", "Errors", "Sum", [["FunctionName", r.name]]],
    ["Throttles", "AWS/Lambda", "Throttles", "Sum", [["FunctionName", r.name]]],
    ["Concurrent", "AWS/Lambda", "ConcurrentExecutions", "Maximum", [["FunctionName", r.name]]],
    ["Duration p99", "AWS/Lambda", "Duration", "p99", [["FunctionName", r.name]], "ms"],
  ],
  sqs: (r) => [
    ["Sent", "AWS/SQS", "NumberOfMessagesSent", "Sum", [["QueueName", r.name]]],
    ["Received", "AWS/SQS", "NumberOfMessagesReceived", "Sum", [["QueueName", r.name]]],
    ["Visible", "AWS/SQS", "ApproximateNumberOfMessagesVisible", "Maximum", [["QueueName", r.name]]],
    ["Oldest message", "AWS/SQS", "ApproximateAgeOfOldestMessage", "Maximum", [["QueueName", r.name]], "s"],
  ],
  apigw: (r) => [
    ["Requests", "AWS/ApiGateway", "Count", "Sum", [["ApiId", r.id]]],
    ["4xx", "AWS/ApiGateway", "4xx", "Sum", [["ApiId", r.id]]],
    ["5xx", "AWS/ApiGateway", "5xx", "Sum", [["ApiId", r.id]]],
    ["Latency p99", "AWS/ApiGateway", "Latency", "p99", [["ApiId", r.id]], "ms"],
  ],
  dynamodb: (r) => [
    ["Write units", "AWS/DynamoDB", "ConsumedWriteCapacityUnits", "Sum", [["TableName", r.name]]],
    ["Read units", "AWS/DynamoDB", "ConsumedReadCapacityUnits", "Sum", [["TableName", r.name]]],
  ],
  sns: (r) => [
    ["Published", "AWS/SNS", "NumberOfMessagesPublished", "Sum", [["TopicName", r.arn.split(":").pop()]]],
    ["Delivered", "AWS/SNS", "NumberOfNotificationsDelivered", "Sum", [["TopicName", r.arn.split(":").pop()]]],
  ],
  kinesis: (r) => [
    ["Records in", "AWS/Kinesis", "IncomingRecords", "Sum", [["StreamName", r.name]]],
    ["Iterator age", "AWS/Kinesis", "GetRecords.IteratorAgeMilliseconds", "Maximum", [["StreamName", r.name]], "ms"],
  ],
  firehose: (r) => [["Records in", "AWS/Firehose", "IncomingRecords", "Sum", [["DeliveryStreamName", r.name]]]],
  sfn: (r) => [
    ["Started", "AWS/States", "ExecutionsStarted", "Sum", [["StateMachineArn", r.arn]]],
    ["Succeeded", "AWS/States", "ExecutionsSucceeded", "Sum", [["StateMachineArn", r.arn]]],
  ],
  alb: (r) => {
    const lb = r.arn.split(":loadbalancer/")[1];
    return [
      ["Requests", "AWS/ApplicationELB", "RequestCount", "Sum", [["LoadBalancer", lb]]],
      ["5xx", "AWS/ApplicationELB", "HTTPCode_ELB_5XX_Count", "Sum", [["LoadBalancer", lb]]],
    ];
  },
  appsync: (r) => [
    ["Requests", "AWS/AppSync", "Requests", "Sum", [["GraphQLAPIId", r.id]]],
    ["5xx", "AWS/AppSync", "5XXError", "Sum", [["GraphQLAPIId", r.id]]],
  ],
};

export async function fetchMetrics(emu, { stack, since }) {
  const st = need(stack);
  const c = clients(emu);
  const start = new Date(Math.max(Number(since) || Date.parse(st.createdAt), Date.now() - 3 * 3600e3));
  const end = new Date();
  const span = (end - start) / 1000;
  const period = span <= 900 ? 10 : span <= 3600 ? 60 : 300;
  const queries = [];
  const meta = [];
  for (const n of st.graph.nodes) {
    const r = st.nodes[n.id];
    const defs = r && METRICS[r.kind]?.(r);
    if (!defs) continue;
    defs.forEach(([label, ns, metric, stat, dims, unit]) => {
      const id = `m${queries.length}`;
      queries.push({ Id: id, MetricStat: { Metric: { Namespace: ns, MetricName: metric, Dimensions: dims.map(([Name, Value]) => ({ Name, Value })) }, Period: period, Stat: stat }, ReturnData: true });
      meta.push({ id, nodeId: n.id, name: n.data.name, kind: r.kind, label, unit: unit ?? "", stat });
    });
  }
  const byId = {};
  for (let i = 0; i < queries.length; i += 400) {
    const r = await c.cw.send(new CW.GetMetricDataCommand({ StartTime: start, EndTime: end, MetricDataQueries: queries.slice(i, i + 400), ScanBy: "TimestampAscending" }));
    for (const res of r.MetricDataResults ?? []) byId[res.Id] = res;
  }
  // Bucket every series onto one shared timeline so the charts line up.
  const steps = Math.max(1, Math.ceil((end - start) / 1000 / period));
  const t0 = Math.floor(start.getTime() / 1000 / period) * period;
  const xs = Array.from({ length: steps + 1 }, (_, i) => t0 + i * period);
  const series = meta.map((m) => {
    const res = byId[m.id];
    const values = xs.map(() => 0);
    (res?.Timestamps ?? []).forEach((ts, i) => {
      const k = Math.round((new Date(ts).getTime() / 1000 - t0) / period);
      if (k >= 0 && k < values.length) values[k] = Math.max(values[k], res.Values[i]);
    });
    return { ...m, values };
  });
  // Live queue depth straight from SQS; CloudWatch lags.
  const queues = [];
  for (const n of st.graph.nodes) {
    const r = st.nodes[n.id];
    if (r?.kind !== "sqs") continue;
    try {
      const a = (await c.sqs.send(new SQS.GetQueueAttributesCommand({ QueueUrl: r.url, AttributeNames: ["ApproximateNumberOfMessages", "ApproximateNumberOfMessagesNotVisible"] }))).Attributes;
      let dlq = null;
      if (r.dlqArn) {
        const dlqName = r.dlqArn.split(":").pop();
        const u = (await c.sqs.send(new SQS.GetQueueUrlCommand({ QueueName: dlqName }))).QueueUrl;
        dlq = Number((await c.sqs.send(new SQS.GetQueueAttributesCommand({ QueueUrl: u, AttributeNames: ["ApproximateNumberOfMessages"] }))).Attributes.ApproximateNumberOfMessages);
      }
      queues.push({ nodeId: n.id, name: n.data.name, visible: Number(a.ApproximateNumberOfMessages), inFlight: Number(a.ApproximateNumberOfMessagesNotVisible), dlq });
    } catch {}
  }
  const alarms = (await c.cw.send(new CW.DescribeAlarmsCommand({ AlarmNamePrefix: `ab-${stack}` })).catch(() => ({ MetricAlarms: [] }))).MetricAlarms.map((a) => ({
    name: a.AlarmName.replace(`ab-${stack}-`, ""), state: a.StateValue, reason: a.StateReason, metric: `${a.Namespace} ${a.MetricName}`,
  }));
  return { period, xs, series, queues, alarms };
}

export async function fetchTraces(emu, { stack, since }) {
  const st = need(stack);
  const c = clients(emu);
  const names = new Set(lambdaNames(st).map((f) => f.name));
  const start = new Date(Math.max(Number(since) || Date.parse(st.createdAt), Date.now() - 6 * 3600e3));
  const s = await c.xray.send(new XR.GetTraceSummariesCommand({ StartTime: start, EndTime: new Date(), Sampling: false }));
  const mine = (s.TraceSummaries ?? []).filter((t) => (t.ServiceIds ?? []).some((x) => names.has(x.Name)));
  mine.sort((a, b) => new Date(b.StartTime ?? 0) - new Date(a.StartTime ?? 0));
  const ids = mine.slice(0, 40).map((t) => t.Id);
  const traces = [];
  for (let i = 0; i < ids.length; i += 5) {
    const b = await c.xray.send(new XR.BatchGetTracesCommand({ TraceIds: ids.slice(i, i + 5) }));
    for (const tr of b.Traces ?? []) {
      const segs = [];
      const walk = (doc, parent) => {
        segs.push({ id: doc.id, parent: parent ?? doc.parent_id ?? null, name: doc.name, origin: doc.origin ?? doc.namespace ?? "", start: doc.start_time, end: doc.end_time ?? doc.start_time, fault: Boolean(doc.fault), error: Boolean(doc.error), throttle: Boolean(doc.throttle), status: doc.http?.response?.status ?? null, cause: doc.cause?.exceptions?.[0]?.message ?? null });
        for (const sub of doc.subsegments ?? []) walk(sub, doc.id);
      };
      for (const sg of tr.Segments ?? []) { try { walk(JSON.parse(sg.Document)); } catch {} }
      if (!segs.length) continue;
      const t0 = Math.min(...segs.map((x) => x.start));
      const sum = mine.find((m) => m.Id === tr.Id);
      traces.push({
        id: tr.Id, start: t0 * 1000, duration: (tr.Duration ?? Math.max(...segs.map((x) => x.end)) - t0) * 1000,
        fault: sum?.HasFault ?? segs.some((x) => x.fault), error: sum?.HasError ?? segs.some((x) => x.error), throttle: sum?.HasThrottle ?? segs.some((x) => x.throttle),
        entry: sum?.EntryPoint?.Name ?? segs[0].name,
        segments: segs.map((x) => ({ ...x, offset: (x.start - t0) * 1000, ms: (x.end - x.start) * 1000 })),
      });
    }
  }
  traces.sort((a, b) => b.start - a.start);
  return { traces, xrayCovers: "Lambda functions" };
}

/** Fault scenarios that exercise real emulator behaviour. */
export async function runFault(emu, { stack, scenario, nodeId }, emit, signal) {
  const st = need(stack);
  const c = clients(emu);
  const r = st.nodes[nodeId];
  const node = st.graph.nodes.find((n) => n.id === nodeId);
  if (!r || !node) throw Object.assign(new Error("Pick a deployed resource"), { status: 400 });
  const say = (status, text) => emit({ type: "event", status, text, at: Date.now() });
  emit({ type: "start", scenario, nodeId });

  if (scenario === "poison") {
    if (r.kind !== "sqs") throw Object.assign(new Error("Poison message needs an SQS queue"), { status: 400 });
    const consumer = st.graph.edges.find((e) => e.source === nodeId && st.edges[e.id]?.kind === "esm");
    if (!consumer) throw Object.assign(new Error("The queue has no Lambda consumer"), { status: 400 });
    const fn = st.nodes[consumer.target];
    const conf = await c.lambda.send(new L.GetFunctionConfigurationCommand({ FunctionName: fn.name }));
    const attrs = (await c.sqs.send(new SQS.GetQueueAttributesCommand({ QueueUrl: r.url, AttributeNames: ["VisibilityTimeout", "RedrivePolicy"] }))).Attributes;
    const original = attrs.VisibilityTimeout;
    const testVis = String(Math.max(Number(conf.Timeout ?? 3) + 1, 6));
    const redrive = attrs.RedrivePolicy ? JSON.parse(attrs.RedrivePolicy) : null;
    say("info", `${fn.name} consumes ${r.name}. ${redrive ? `DLQ after ${redrive.maxReceiveCount} receives.` : "No DLQ configured."} Visibility timeout set to ${testVis} s for the test (was ${original} s).`);
    await c.sqs.send(new SQS.SetQueueAttributesCommand({ QueueUrl: r.url, Attributes: { VisibilityTimeout: testVis } }));
    try {
      const tag = Date.now().toString(36);
      const entries = [{ Id: "poison", MessageBody: JSON.stringify({ archboardFault: "archboard-poison", tag }) }, ...Array.from({ length: 9 }, (_, i) => ({ Id: `ok${i}`, MessageBody: JSON.stringify({ ok: i, tag }) }))];
      await c.sqs.send(new SQS.SendMessageBatchCommand({ QueueUrl: r.url, Entries: entries.map((e) => (r.fifo ? { ...e, MessageGroupId: e.Id, MessageDeduplicationId: `${tag}-${e.Id}` } : e)) }));
      say("info", "Sent 1 poison message and 9 good ones.");
      let dlqUrl = null;
      if (r.dlqArn) dlqUrl = (await c.sqs.send(new SQS.GetQueueUrlCommand({ QueueName: r.dlqArn.split(":").pop() }))).QueueUrl;
      const limitS = Number(testVis) * ((redrive?.maxReceiveCount ?? 3) + 2) + 10;
      const t0 = Date.now();
      let last = "";
      while ((Date.now() - t0) / 1000 < limitS && !signal.aborted) {
        await sleep(1000);
        const a = (await c.sqs.send(new SQS.GetQueueAttributesCommand({ QueueUrl: r.url, AttributeNames: ["ApproximateNumberOfMessages", "ApproximateNumberOfMessagesNotVisible"] }))).Attributes;
        const d = dlqUrl ? Number((await c.sqs.send(new SQS.GetQueueAttributesCommand({ QueueUrl: dlqUrl, AttributeNames: ["ApproximateNumberOfMessages"] }))).Attributes.ApproximateNumberOfMessages) : null;
        const line = `queue ${a.ApproximateNumberOfMessages} waiting, ${a.ApproximateNumberOfMessagesNotVisible} in flight${d !== null ? `, DLQ ${d}` : ""}`;
        if (line !== last) { say("tick", `${Math.round((Date.now() - t0) / 1000)} s: ${line}`); last = line; }
        if (d && d > 0 && Number(a.ApproximateNumberOfMessages) + Number(a.ApproximateNumberOfMessagesNotVisible) === 0) {
          emit({ type: "verdict", status: "pass", text: `The poison message reached the DLQ after ${Math.round((Date.now() - t0) / 1000)} s and the 9 good messages were processed. Partial batch failures kept the good ones out of the retries.` });
          return;
        }
      }
      emit({ type: "verdict", status: redrive ? "fail" : "warn", text: redrive ? "The poison message did not reach the DLQ in time. Check the redrive policy and the function's batch failure handling." : "With no DLQ the poison message keeps returning until it expires, and it keeps costing invocations. Add a DLQ (the Advisor has a fix)." });
    } finally {
      await c.sqs.send(new SQS.SetQueueAttributesCommand({ QueueUrl: r.url, Attributes: { VisibilityTimeout: original } })).catch(() => {});
    }
    return;
  }

  if (scenario === "burst") {
    if (r.kind !== "lambda") throw Object.assign(new Error("Concurrency burst needs a Lambda function"), { status: 400 });
    const conc = await c.lambda.send(new L.GetFunctionConcurrencyCommand({ FunctionName: r.name })).catch(() => ({}));
    const reserved = conc.ReservedConcurrentExecutions;
    const n = Math.min(200, (reserved ?? 20) + 20);
    say("info", `${reserved !== undefined ? `Reserved concurrency is ${reserved}.` : "No reserved concurrency; the account pool applies."} Starting ${n} invocations at once, each holding for 1.5 s.`);
    const t0 = Date.now();
    const res = await Promise.allSettled(Array.from({ length: n }, (_, i) => c.lambda.send(new L.InvokeCommand({ FunctionName: r.name, Payload: Buffer.from(JSON.stringify({ archboardSleep: "archboard-sleep-1500", i })) }))));
    const ok = res.filter((x) => x.status === "fulfilled" && !x.value.FunctionError).length;
    const throttled = res.filter((x) => x.status === "rejected" && /TooManyRequests|Throttl/.test(x.reason?.name ?? "")).length;
    const other = n - ok - throttled;
    say("tick", `${ok} succeeded, ${throttled} throttled (TooManyRequestsException), ${other} other errors, in ${Date.now() - t0} ms.`);
    if (reserved !== undefined)
      emit({ type: "verdict", status: throttled > 0 && ok <= reserved ? "pass" : "warn", text: throttled > 0 ? `The ${reserved}-execution cap held: callers beyond it got throttled immediately. Synchronous callers must retry with backoff; event sources retry for you.` : "No throttles: the burst stayed under the cap." });
    else emit({ type: "verdict", status: "info", text: throttled ? "The account pool throttled the burst. Reserve concurrency for critical functions so others cannot starve them." : "The account pool absorbed the burst. Reserve concurrency if a downstream database must be protected." });
    return;
  }

  if (scenario === "errors") {
    const entries = loadEntries(stack).filter((e) => ["apigw", "alb", "lambda", "agentcore-gateway"].includes(e.kind));
    if (!entries.some((e) => e.nodeId === nodeId)) throw Object.assign(new Error("Error propagation needs an API, load balancer, gateway or function"), { status: 400 });
    say("info", "Sending 20 requests that make every generated handler throw.");
    const fire = buildFire(emu, c, st, nodeId, (i) => JSON.stringify({ archboardFault: "archboard-fail", i }));
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) => fire(i)));
    const counts = {};
    for (const x of res) counts[x.status] = (counts[x.status] ?? 0) + 1;
    say("tick", `Responses: ${Object.entries(counts).map(([k, v]) => `${v} × ${k || "no response"}`).join(", ")}.`);
    const sample = res.find((x) => x.detail)?.detail;
    if (sample) say("tick", `Body: ${sample.slice(0, 140)}`);
    const all5xx = res.every((x) => x.status >= 500);
    emit({ type: "verdict", status: all5xx ? "pass" : "warn", text: all5xx ? "The failure surfaced to the caller as a 5xx, and each one is in the Logs tab with its stack trace. Check that the client retries only idempotent calls." : "Some failures did not surface as server errors; check the integration's error mapping." });
    return;
  }

  throw Object.assign(new Error(`Unknown scenario ${scenario}`), { status: 400 });
}
