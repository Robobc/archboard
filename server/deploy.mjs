// Maps an Archboard graph onto AWS Emulator API calls: deploy, live trace and teardown.
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import * as S3 from "@aws-sdk/client-s3";
import * as SQS from "@aws-sdk/client-sqs";
import * as SNS from "@aws-sdk/client-sns";
import * as DDB from "@aws-sdk/client-dynamodb";
import * as L from "@aws-sdk/client-lambda";
import * as AG from "@aws-sdk/client-apigatewayv2";
import * as EB from "@aws-sdk/client-eventbridge";
import * as K from "@aws-sdk/client-kinesis";
import * as EC2 from "@aws-sdk/client-ec2";
import * as RDS from "@aws-sdk/client-rds";
import * as ECS from "@aws-sdk/client-ecs";
import * as EC from "@aws-sdk/client-elasticache";
import * as CF from "@aws-sdk/client-cloudfront";
import * as ELB from "@aws-sdk/client-elastic-load-balancing-v2";
import * as SFN from "@aws-sdk/client-sfn";
import * as COG from "@aws-sdk/client-cognito-identity-provider";
import * as CW from "@aws-sdk/client-cloudwatch";
import * as IAM from "@aws-sdk/client-iam";
import * as R53 from "@aws-sdk/client-route-53";
import * as WAF from "@aws-sdk/client-wafv2";
import * as SM from "@aws-sdk/client-secrets-manager";
import * as KMS from "@aws-sdk/client-kms";
import * as FH from "@aws-sdk/client-firehose";
import * as OSS from "@aws-sdk/client-opensearchserverless";
import * as EKS from "@aws-sdk/client-eks";
import * as SES from "@aws-sdk/client-sesv2";
import * as AS from "@aws-sdk/client-appsync";
import * as DSQL from "@aws-sdk/client-dsql";
import * as EFS from "@aws-sdk/client-efs";
import * as KF from "@aws-sdk/client-kafka";
import * as AC from "@aws-sdk/client-bedrock-agentcore-control";
import * as AD from "@aws-sdk/client-bedrock-agentcore";
import * as IOT from "@aws-sdk/client-iot";
import * as IOTD from "@aws-sdk/client-iot-data-plane";
import { SignatureV4 } from "@smithy/signature-v4";
import { createHash, createHmac } from "node:crypto";
import { clientOptions } from "./emulator-client.mjs";
import { zip } from "./zip.mjs";

const stacks = new Map();

function clients(emu) {
  const o = clientOptions(emu);
  return {
    region: emu.region,
    emu,
    s3: new S3.S3Client(o),
    iot: new IOT.IoTClient(o),
    iotData: new IOTD.IoTDataPlaneClient(o),
    sqs: new SQS.SQSClient(o),
    sns: new SNS.SNSClient(o),
    ddb: new DDB.DynamoDBClient(o),
    lambda: new L.LambdaClient(o),
    apigw: new AG.ApiGatewayV2Client(o),
    eb: new EB.EventBridgeClient(o),
    kinesis: new K.KinesisClient(o),
    ec2: new EC2.EC2Client(o),
    rds: new RDS.RDSClient(o),
    ecs: new ECS.ECSClient(o),
    ec: new EC.ElastiCacheClient(o),
    cf: new CF.CloudFrontClient(o),
    elb: new ELB.ElasticLoadBalancingV2Client(o),
    // StartSyncExecution adds a "sync-" host prefix that a local endpoint cannot resolve.
    sfn: new SFN.SFNClient({ ...o, disableHostPrefix: true }),
    cognito: new COG.CognitoIdentityProviderClient(o),
    cw: new CW.CloudWatchClient(o),
    iam: new IAM.IAMClient(o),
    r53: new R53.Route53Client(o),
    waf: new WAF.WAFV2Client(o),
    ac: new AC.BedrockAgentCoreControlClient(o),
    sm: new SM.SecretsManagerClient(o),
    kms: new KMS.KMSClient(o),
    fh: new FH.FirehoseClient(o),
    oss: new OSS.OpenSearchServerlessClient(o),
    eks: new EKS.EKSClient(o),
    ses: new SES.SESv2Client(o),
    appsync: new AS.AppSyncClient(o),
    dsql: new DSQL.DSQLClient(o),
    efs: new EFS.EFSClient(o),
    kafka: new KF.KafkaClient(o),
    ad: new AD.BedrockAgentCoreClient(o),
  };
}

const slug = (s) =>
  String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28) || "res";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Sha256 {
  constructor(secret) { this.h = secret ? createHmac("sha256", secret) : createHash("sha256"); }
  update(d) { this.h.update(d); }
  async digest() { return new Uint8Array(this.h.digest()); }
}

/** SigV4-signed JSON call for endpoints the SDK cannot use (MCP on a gateway URL, or responses it cannot parse). */
export async function signedJson(emu, service, url, body) {
  const u = new URL(url);
  const req = {
    method: "POST", protocol: u.protocol, hostname: u.hostname, port: Number(u.port), path: u.pathname, query: {},
    headers: { host: u.host, "content-type": "application/json", accept: "application/json, text/event-stream" }, body,
  };
  const signed = await new SignatureV4({ service, region: emu.region, credentials: emu.credentials, sha256: Sha256 }).sign(req);
  return new Promise((resolve) => {
    const r = httpsRequest({ hostname: u.hostname, port: u.port, path: u.pathname, method: "POST", headers: signed.headers, ca: emu.ca, timeout: 10000 }, (res) => {
      let d = "";
      res.on("data", (c) => (d += c));
      res.on("end", () => { let json = null; try { json = JSON.parse(d); } catch {} resolve({ status: res.statusCode, json, text: d.slice(0, 400) }); });
    });
    r.on("timeout", () => { r.destroy(); resolve({ status: 0, json: null, text: "timeout" }); });
    r.on("error", (e) => resolve({ status: 0, json: null, text: e.message }));
    r.write(body);
    r.end();
  });
}

const AGENT_CODE = `
def handler(payload, context):
    return {"ok": True, "agent": "archboard", "echo": payload}
`;

const HANDLER = `
// Generated by Archboard. Honors test markers: archboard-sleep-<ms>, archboard-fail, archboard-poison.
exports.handler = async (event, context) => {
  const raw = JSON.stringify(event ?? {});
  const records = Array.isArray(event && event.Records) ? event.Records : [];
  const targets = Object.keys(process.env).filter((k) => k.startsWith("TARGET_")).map((k) => k.slice(7));
  const wait = /archboard-sleep-(\\d+)/.exec(raw);
  if (wait) await new Promise((r) => setTimeout(r, Math.min(Number(wait[1]), 60000)));
  console.log(JSON.stringify({ level: "INFO", msg: "invoked", records: records.length, source: records[0] && (records[0].eventSource || records[0].EventSource) || (event && event.requestContext ? "http" : "direct") }));
  if (records.length) {
    const failures = records.filter((r) => JSON.stringify(r).includes("archboard-poison")).map((r) => ({ itemIdentifier: r.messageId || (r.kinesis && r.kinesis.sequenceNumber) }));
    if (failures.length) {
      console.error(JSON.stringify({ level: "ERROR", msg: "poison records rejected", count: failures.length, ids: failures.map((f) => f.itemIdentifier) }));
      return { batchItemFailures: failures };
    }
  }
  if (raw.includes("archboard-fail")) {
    console.error(JSON.stringify({ level: "ERROR", msg: "failure marker in the request" }));
    throw new Error("archboard-fail: simulated handler failure");
  }
  const body = { ok: true, fn: context.functionName, records: records.length, targets };
  if (event && event.requestContext) return { statusCode: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  return body;
};
`;

const trust = (service) =>
  JSON.stringify({
    Version: "2012-10-17",
    Statement: [{ Effect: "Allow", Principal: { Service: service }, Action: "sts:AssumeRole" }],
  });

/** Inline policy per role, scoped to this stack's resource names. */
function rolePolicy(key, stack, region) {
  const p = `ab-${stack}-*`;
  const arn = (svc, res) => `arn:aws:${svc}:${region}:*:${res}`;
  if (key === "lambda")
    return [
      { Effect: "Allow", Action: ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"], Resource: arn("logs", `log-group:/aws/lambda/${p}`) },
      { Effect: "Allow", Action: ["xray:PutTraceSegments", "xray:PutTelemetryRecords"], Resource: "*" },
      { Effect: "Allow", Action: ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility", "sqs:SendMessage"], Resource: arn("sqs", p) },
      { Effect: "Allow", Action: ["kinesis:GetRecords", "kinesis:GetShardIterator", "kinesis:DescribeStream", "kinesis:DescribeStreamSummary", "kinesis:ListShards", "kinesis:PutRecord", "kinesis:PutRecords"], Resource: arn("kinesis", `stream/${p}`) },
      { Effect: "Allow", Action: "kinesis:ListStreams", Resource: "*" },
      { Effect: "Allow", Action: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:Query", "dynamodb:BatchWriteItem"], Resource: arn("dynamodb", `table/${p}`) },
      { Effect: "Allow", Action: ["s3:GetObject", "s3:PutObject"], Resource: `arn:aws:s3:::${p}/*` },
      { Effect: "Allow", Action: "sns:Publish", Resource: arn("sns", p) },
      { Effect: "Allow", Action: "events:PutEvents", Resource: arn("events", `event-bus/${p}`) },
      { Effect: "Allow", Action: "states:StartExecution", Resource: arn("states", `stateMachine:${p}`) },
      { Effect: "Allow", Action: "lambda:InvokeFunction", Resource: arn("lambda", `function:${p}`) },
      { Effect: "Allow", Action: "rds-db:connect", Resource: arn("rds-db", `dbuser:*/archboard`) },
      { Effect: "Allow", Action: "secretsmanager:GetSecretValue", Resource: arn("secretsmanager", `secret:${p}`) },
      { Effect: "Allow", Action: ["kms:Encrypt", "kms:Decrypt", "kms:GenerateDataKey"], Resource: arn("kms", "key/*"), Condition: { StringEquals: { "aws:ResourceTag/archboard:stack": stack } } },
      { Effect: "Allow", Action: ["firehose:PutRecord", "firehose:PutRecordBatch"], Resource: arn("firehose", `deliverystream/${p}`) },
      { Effect: "Allow", Action: ["ses:SendEmail", "ses:SendRawEmail"], Resource: "*", Condition: { StringLike: { "ses:FromAddress": `*@${stack}.archboard.test` } } },
      { Effect: "Allow", Action: "dsql:DbConnect", Resource: arn("dsql", "cluster/*") },
      { Effect: "Allow", Action: ["aoss:APIAccessAll"], Resource: arn("aoss", "collection/*") },
      { Effect: "Allow", Action: ["kafka:DescribeClusterV2", "kafka:GetBootstrapBrokers", "kafka-cluster:Connect", "kafka-cluster:DescribeGroup", "kafka-cluster:AlterGroup", "kafka-cluster:DescribeTopic", "kafka-cluster:ReadData", "kafka-cluster:DescribeClusterDynamicConfiguration"], Resource: "*" },
      { Effect: "Allow", Action: ["ec2:CreateNetworkInterface", "ec2:DescribeNetworkInterfaces", "ec2:DeleteNetworkInterface", "ec2:DescribeVpcs", "ec2:DescribeSubnets", "ec2:DescribeSecurityGroups"], Resource: "*" },
    ];
  if (key === "states") return [{ Effect: "Allow", Action: "lambda:InvokeFunction", Resource: [arn("lambda", `function:${p}`), arn("lambda", `function:${p}:*`)] }];
  if (key === "events") return [{ Effect: "Allow", Action: "states:StartExecution", Resource: arn("states", `stateMachine:${p}`) }];
  if (key === "firehose") return [{ Effect: "Allow", Action: ["s3:PutObject", "s3:GetBucketLocation", "s3:ListBucket", "s3:AbortMultipartUpload"], Resource: [`arn:aws:s3:::${p}`, `arn:aws:s3:::${p}/*`] }];
  if (key === "eks") return [{ Effect: "Allow", Action: ["ec2:DescribeSubnets", "ec2:DescribeSecurityGroups", "ec2:CreateNetworkInterface", "ec2:DeleteNetworkInterface", "ec2:DescribeNetworkInterfaces"], Resource: "*" }];
  if (key === "appsync") return [
    { Effect: "Allow", Action: "lambda:InvokeFunction", Resource: arn("lambda", `function:${p}`) },
    { Effect: "Allow", Action: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:Query", "dynamodb:UpdateItem", "dynamodb:DeleteItem"], Resource: arn("dynamodb", `table/${p}`) },
  ];
  if (key === "agentcore")
    return [
      { Effect: "Allow", Action: "lambda:InvokeFunction", Resource: arn("lambda", `function:${p}`) },
      { Effect: "Allow", Action: "s3:GetObject", Resource: `arn:aws:s3:::ab-${stack}-agent-artifacts/*` },
      { Effect: "Allow", Action: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"], Resource: "*" },
      { Effect: "Allow", Action: ["bedrock-agentcore:CreateEvent", "bedrock-agentcore:ListEvents", "bedrock-agentcore:RetrieveMemoryRecords", "bedrock-agentcore:GetWorkloadAccessToken*"], Resource: "*" },
      { Effect: "Allow", Action: ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"], Resource: arn("logs", "log-group:/aws/bedrock-agentcore/*") },
    ];
  if (key === "rds") return [{ Effect: "Allow", Action: "secretsmanager:GetSecretValue", Resource: arn("secretsmanager", "secret:rds!*") }];
  if (key === "iot")
    return [
      { Effect: "Allow", Action: ["kinesis:PutRecord"], Resource: arn("kinesis", `stream/${p}`) },
      { Effect: "Allow", Action: ["firehose:PutRecord", "firehose:PutRecordBatch"], Resource: arn("firehose", `deliverystream/${p}`) },
      { Effect: "Allow", Action: "sqs:SendMessage", Resource: arn("sqs", p) },
      { Effect: "Allow", Action: "sns:Publish", Resource: arn("sns", p) },
      { Effect: "Allow", Action: "dynamodb:PutItem", Resource: arn("dynamodb", `table/${p}`) },
      { Effect: "Allow", Action: "s3:PutObject", Resource: `arn:aws:s3:::${p}/*` },
    ];
  return [];
}

function errText(e) {
  const code = e?.name ?? e?.Code ?? "Error";
  const msg = (e?.message ?? String(e)).replace(/\s+/g, " ").slice(0, 300);
  const status = e?.$metadata?.httpStatusCode;
  return { code, message: msg, status };
}

/** HTTPS or HTTP GET against an emulator-served endpoint. */
function fetchUrl(url, ca, timeout = 8000) {
  const u = new URL(url);
  const req = u.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve) => {
    const r = req(u, { method: "GET", ca, timeout }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, body: body.slice(0, 400) }));
    });
    r.on("timeout", () => { r.destroy(); resolve({ status: 0, body: "timeout" }); });
    r.on("error", (e) => resolve({ status: 0, body: e.code ?? e.message }));
    r.end();
  });
}

export function getStack(id) {
  return stacks.get(id) ?? null;
}

/** Stacks deployed by one user; with no owner given, every stack (used by the emulator status for local runs). */
export function listStacks(owner) {
  return [...stacks.values()].filter((s) => owner === undefined || s.owner === owner).map((s) => ({ id: s.id, createdAt: s.createdAt, resources: s.created.length }));
}

export async function deploy(emu, graph, emit, owner = "local") {
  const c = clients(emu);
  const stack = Date.now().toString(36).slice(-6);
  const state = { id: stack, owner, createdAt: new Date().toISOString(), created: [], nodes: {}, edges: {}, graph };
  stacks.set(stack, state);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const outs = (id) => graph.edges.filter((e) => e.source === id);
  const svc = (id) => byId.get(id)?.data.service;
  const name = (n, max = 60) => `ab-${stack}-${slug(n.data.name)}`.slice(0, max).replace(/-+$/, "");
  let ok = 0;
  let failed = 0;
  let modelled = 0;

  emit({ type: "start", stack, region: c.region });

  async function step(target, action, fn) {
    const t0 = Date.now();
    emit({ type: "step", ...target, action, status: "run" });
    try {
      const detail = await fn();
      ok++;
      emit({ type: "step", ...target, action, status: "ok", ms: Date.now() - t0, detail: detail == null ? "" : String(detail) });
      return detail;
    } catch (e) {
      failed++;
      const err = errText(e);
      emit({ type: "step", ...target, action, status: "fail", ms: Date.now() - t0, detail: `${err.code}: ${err.message}` });
      return undefined;
    }
  }
  const track = (label, del) => state.created.push({ label, del });
  const waitFor = async (get, want, tries = 40) => {
    let last;
    for (let i = 0; i < tries; i++) {
      last = await get();
      if (last === want) return last;
      if (/FAIL|ERROR/i.test(String(last))) throw new Error(`status ${last}`);
      await sleep(500);
    }
    throw new Error(`still ${last} after ${tries / 2} s`);
  };
  const model = (target, action, why) => {
    modelled++;
    emit({ type: "step", ...target, action, status: "model", detail: why });
  };

  // Phase 0: shared IAM roles and, if needed, a VPC.
  const roles = {};
  for (const [key, principal] of [["lambda", "lambda.amazonaws.com"], ["states", "states.amazonaws.com"], ["rds", "rds.amazonaws.com"], ["events", "events.amazonaws.com"], ["agentcore", "bedrock-agentcore.amazonaws.com"], ["firehose", "firehose.amazonaws.com"], ["eks", "eks.amazonaws.com"], ["appsync", "appsync.amazonaws.com"], ["iot", "iot.amazonaws.com"]]) {
    const need =
      (key === "lambda" && graph.nodes.some((n) => n.data.service === "lambda")) ||
      (key === "states" && graph.nodes.some((n) => n.data.service === "sfn")) ||
      (key === "rds" && graph.nodes.some((n) => n.data.service === "rdsproxy")) ||
      (key === "events" && graph.edges.some((e) => svc(e.source) === "eventbridge" && svc(e.target) === "sfn")) ||
      (key === "agentcore" && graph.nodes.some((n) => ["agentcore-runtime", "agentcore-gateway"].includes(n.data.service))) ||
      (key === "firehose" && graph.nodes.some((n) => n.data.service === "firehose")) ||
      (key === "eks" && graph.nodes.some((n) => n.data.service === "eks")) ||
      (key === "appsync" && graph.edges.some((e) => svc(e.source) === "appsync")) ||
      (key === "iot" && graph.nodes.some((n) => n.data.service === "iot-core"));
    if (!need) continue;
    const RoleName = `ab-${stack}-${key}`;
    roles[key] = await step({ scope: "stack" }, `IAM role for ${principal}`, async () => {
      const r = await c.iam.send(new IAM.CreateRoleCommand({ RoleName, AssumeRolePolicyDocument: trust(principal) }));
      const PolicyDocument = JSON.stringify({ Version: "2012-10-17", Statement: rolePolicy(key, stack, c.region) });
      await c.iam.send(new IAM.PutRolePolicyCommand({ RoleName, PolicyName: "archboard-least-privilege", PolicyDocument }));
      track(`IAM role ${RoleName}`, async () => {
        await c.iam.send(new IAM.DeleteRolePolicyCommand({ RoleName, PolicyName: "archboard-least-privilege" })).catch(() => {});
        await c.iam.send(new IAM.DeleteRoleCommand({ RoleName }));
      });
      return r.Role.Arn;
    });
  }

  const vpcBound = graph.nodes.filter((n) => ["ec2", "ecs", "rds", "elasticache", "alb", "eks", "nat", "msk", "efs", "elasticache-serverless"].includes(n.data.service));
  let net = null;
  // The emulator never releases ECS task network interfaces, which would leave a per-stack VPC undeletable.
  // Designs with container tasks use one shared Archboard VPC instead, kept like an account's default VPC.
  const sharedNet = graph.nodes.some((n) => ["ecs", "eks"].includes(n.data.service));
  if (vpcBound.length && sharedNet) {
    net = await step({ scope: "stack" }, "Shared Archboard VPC for container tasks", () => sharedVpc(c));
  } else if (vpcBound.length) {
    const zones = Math.max(2, ...vpcBound.map((n) => Number(n.data.config.azs ?? 2)));
    net = await step({ scope: "stack" }, `VPC with ${zones} subnets and an internet gateway`, async () => {
      const vpc = (await c.ec2.send(new EC2.CreateVpcCommand({ CidrBlock: "10.42.0.0/16" }))).Vpc.VpcId;
      const igw = (await c.ec2.send(new EC2.CreateInternetGatewayCommand({}))).InternetGateway.InternetGatewayId;
      await c.ec2.send(new EC2.AttachInternetGatewayCommand({ VpcId: vpc, InternetGatewayId: igw }));
      const azs = ["a", "b", "c"].slice(0, zones).map((z) => `${c.region}${z}`);
      const subnets = [];
      for (let i = 0; i < azs.length; i++) {
        subnets.push((await c.ec2.send(new EC2.CreateSubnetCommand({ VpcId: vpc, CidrBlock: `10.42.${i + 1}.0/24`, AvailabilityZone: azs[i] }))).Subnet.SubnetId);
      }
      const sg = (await c.ec2.send(new EC2.CreateSecurityGroupCommand({ GroupName: `ab-${stack}-app`, Description: "Archboard app tier", VpcId: vpc }))).GroupId;
      track(`VPC ${vpc}`, async () => {
        // Interfaces left by stopped tasks, proxies or load balancers in this stack's own VPC.
        const enis = await c.ec2.send(new EC2.DescribeNetworkInterfacesCommand({ Filters: [{ Name: "vpc-id", Values: [vpc] }] }));
        let refused = null;
        for (const ni of enis.NetworkInterfaces ?? []) {
          if (ni.Attachment?.AttachmentId) await c.ec2.send(new EC2.DetachNetworkInterfaceCommand({ AttachmentId: ni.Attachment.AttachmentId, Force: true })).catch((e) => { refused ??= `DetachNetworkInterface ${ni.NetworkInterfaceId}: ${e.name}: ${e.message}`; });
          await c.ec2.send(new EC2.DeleteNetworkInterfaceCommand({ NetworkInterfaceId: ni.NetworkInterfaceId })).catch((e) => { refused ??= `DeleteNetworkInterface ${ni.NetworkInterfaceId}: ${e.name}: ${e.message}`; });
        }
        vpcEniRefusal.set(vpc, refused);
        await c.ec2.send(new EC2.DeleteSecurityGroupCommand({ GroupId: sg })).catch(() => {});
        for (const s of subnets) await c.ec2.send(new EC2.DeleteSubnetCommand({ SubnetId: s })).catch(() => {});
        await c.ec2.send(new EC2.DetachInternetGatewayCommand({ VpcId: vpc, InternetGatewayId: igw })).catch(() => {});
        await c.ec2.send(new EC2.DeleteInternetGatewayCommand({ InternetGatewayId: igw })).catch(() => {});
        await c.ec2.send(new EC2.DeleteVpcCommand({ VpcId: vpc }));
      });
      return { vpc, igw, subnets, sg, azs, toString() { return `${vpc}, ${subnets.length} subnets`; } };
    });
  }

  const phase = (types) => graph.nodes.filter((n) => types.includes(n.data.service));
  const res = state.nodes;

  // Phase 1: data stores, queues, topics, streams, identity, compute fleets.
  for (const n of phase(["s3"])) {
    const Bucket = name(n, 63);
    const cfg = n.data.config;
    await step({ nodeId: n.id }, "CreateBucket", async () => {
      await c.s3.send(new S3.CreateBucketCommand({ Bucket }));
      track(`S3 bucket ${Bucket}`, async () => {
        const v = await c.s3.send(new S3.ListObjectVersionsCommand({ Bucket }));
        for (const o of [...(v.Versions ?? []), ...(v.DeleteMarkers ?? [])]) await c.s3.send(new S3.DeleteObjectCommand({ Bucket, Key: o.Key, VersionId: o.VersionId }));
        const objs = await c.s3.send(new S3.ListObjectsV2Command({ Bucket }));
        for (const o of objs.Contents ?? []) await c.s3.send(new S3.DeleteObjectCommand({ Bucket, Key: o.Key }));
        await c.s3.send(new S3.DeleteBucketCommand({ Bucket }));
      });
      res[n.id] = { kind: "s3", bucket: Bucket, arn: `arn:aws:s3:::${Bucket}` };
      return Bucket;
    });
    if (!res[n.id]) continue;
    if (cfg.blockPublic)
      await step({ nodeId: n.id }, "PutPublicAccessBlock", () =>
        c.s3.send(new S3.PutPublicAccessBlockCommand({ Bucket, PublicAccessBlockConfiguration: { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true } })).then(() => "all four settings on"));
    if (cfg.encrypted)
      await step({ nodeId: n.id }, "PutBucketEncryption", () =>
        c.s3.send(new S3.PutBucketEncryptionCommand({ Bucket, ServerSideEncryptionConfiguration: { Rules: [{ ApplyServerSideEncryptionByDefault: { SSEAlgorithm: "aws:kms" } }] } })).then(() => "SSE-KMS"));
    if (cfg.versioning)
      await step({ nodeId: n.id }, "PutBucketVersioning", () =>
        c.s3.send(new S3.PutBucketVersioningCommand({ Bucket, VersioningConfiguration: { Status: "Enabled" } })).then(() => "enabled"));
  }

  for (const n of phase(["sqs"])) {
    const cfg = n.data.config;
    const fifo = Boolean(cfg.fifo);
    const base = name(n, fifo ? 70 : 75);
    await step({ nodeId: n.id }, "CreateQueue", async () => {
      const Attributes = { VisibilityTimeout: String(cfg.visibility ?? 30) };
      if (fifo) Attributes.FifoQueue = "true";
      let dlqArn;
      if (cfg.dlq) {
        const dlqName = `${base.slice(0, 70)}-dlq${fifo ? ".fifo" : ""}`;
        const d = await c.sqs.send(new SQS.CreateQueueCommand({ QueueName: dlqName, Attributes: fifo ? { FifoQueue: "true" } : {} }));
        dlqArn = (await c.sqs.send(new SQS.GetQueueAttributesCommand({ QueueUrl: d.QueueUrl, AttributeNames: ["QueueArn"] }))).Attributes.QueueArn;
        track(`SQS queue ${dlqName}`, () => c.sqs.send(new SQS.DeleteQueueCommand({ QueueUrl: d.QueueUrl })));
        Attributes.RedrivePolicy = JSON.stringify({ deadLetterTargetArn: dlqArn, maxReceiveCount: 5 });
      }
      const QueueName = `${base}${fifo ? ".fifo" : ""}`;
      const q = await c.sqs.send(new SQS.CreateQueueCommand({ QueueName, Attributes }));
      track(`SQS queue ${QueueName}`, () => c.sqs.send(new SQS.DeleteQueueCommand({ QueueUrl: q.QueueUrl })));
      const arn = (await c.sqs.send(new SQS.GetQueueAttributesCommand({ QueueUrl: q.QueueUrl, AttributeNames: ["QueueArn"] }))).Attributes.QueueArn;
      // Let SNS, S3 and EventBridge in this account deliver to the queue.
      const Policy = JSON.stringify({
        Version: "2012-10-17",
        Statement: [{ Effect: "Allow", Principal: { Service: ["sns.amazonaws.com", "s3.amazonaws.com", "events.amazonaws.com"] }, Action: "sqs:SendMessage", Resource: arn }],
      });
      await c.sqs.send(new SQS.SetQueueAttributesCommand({ QueueUrl: q.QueueUrl, Attributes: { Policy } }));
      res[n.id] = { kind: "sqs", url: q.QueueUrl, arn, name: QueueName, fifo, dlqArn };
      return dlqArn ? `${QueueName} with a DLQ` : QueueName;
    });
  }

  for (const n of phase(["sns"])) {
    const fifo = Boolean(n.data.config.fifo);
    await step({ nodeId: n.id }, "CreateTopic", async () => {
      const Name = `${name(n, 250)}${fifo ? ".fifo" : ""}`;
      const r = await c.sns.send(new SNS.CreateTopicCommand({ Name, Attributes: fifo ? { FifoTopic: "true" } : {} }));
      track(`SNS topic ${Name}`, () => c.sns.send(new SNS.DeleteTopicCommand({ TopicArn: r.TopicArn })));
      res[n.id] = { kind: "sns", arn: r.TopicArn, fifo };
      return Name;
    });
  }

  for (const n of phase(["eventbridge"])) {
    await step({ nodeId: n.id }, "CreateEventBus", async () => {
      const Name = name(n, 256);
      const r = await c.eb.send(new EB.CreateEventBusCommand({ Name }));
      track(`EventBridge bus ${Name}`, () => c.eb.send(new EB.DeleteEventBusCommand({ Name })));
      res[n.id] = { kind: "eventbridge", name: Name, arn: r.EventBusArn, source: `archboard.${stack}` };
      return Name;
    });
  }

  for (const n of phase(["kinesis"])) {
    await step({ nodeId: n.id }, "CreateStream", async () => {
      const StreamName = name(n, 128);
      await c.kinesis.send(new K.CreateStreamCommand({ StreamName, ShardCount: Number(n.data.config.shards) }));
      await K.waitUntilStreamExists({ client: c.kinesis, maxWaitTime: 60 }, { StreamName });
      const d = await c.kinesis.send(new K.DescribeStreamSummaryCommand({ StreamName }));
      track(`Kinesis stream ${StreamName}`, () => c.kinesis.send(new K.DeleteStreamCommand({ StreamName, EnforceConsumerDeletion: true })));
      res[n.id] = { kind: "kinesis", name: StreamName, arn: d.StreamDescriptionSummary.StreamARN };
      return `${StreamName}, ${n.data.config.shards} shards, ACTIVE`;
    });
  }

  for (const n of phase(["dynamodb"])) {
    const cfg = n.data.config;
    await step({ nodeId: n.id }, "CreateTable", async () => {
      const TableName = name(n, 255);
      const provisioned = cfg.mode === "provisioned";
      await c.ddb.send(new DDB.CreateTableCommand({
        TableName,
        AttributeDefinitions: [{ AttributeName: "pk", AttributeType: "S" }, { AttributeName: "sk", AttributeType: "S" }],
        KeySchema: [{ AttributeName: "pk", KeyType: "HASH" }, { AttributeName: "sk", KeyType: "RANGE" }],
        BillingMode: provisioned ? "PROVISIONED" : "PAY_PER_REQUEST",
        ProvisionedThroughput: provisioned ? { ReadCapacityUnits: Number(cfg.rcu), WriteCapacityUnits: Number(cfg.wcu) } : undefined,
        SSESpecification: cfg.encrypted ? { Enabled: true, SSEType: "KMS" } : undefined,
      }));
      track(`DynamoDB table ${TableName}`, () => c.ddb.send(new DDB.DeleteTableCommand({ TableName })));
      await DDB.waitUntilTableExists({ client: c.ddb, maxWaitTime: 90 }, { TableName });
      const d = await c.ddb.send(new DDB.DescribeTableCommand({ TableName }));
      res[n.id] = { kind: "dynamodb", name: TableName, arn: d.Table.TableArn };
      return `${TableName}, ACTIVE`;
    });
    if (res[n.id] && cfg.pitr)
      await step({ nodeId: n.id }, "UpdateContinuousBackups", () =>
        c.ddb.send(new DDB.UpdateContinuousBackupsCommand({ TableName: res[n.id].name, PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true } })).then(() => "PITR on"));
  }

  for (const n of phase(["cognito"])) {
    await step({ nodeId: n.id }, "CreateUserPool", async () => {
      const PoolName = name(n, 128);
      const p = await c.cognito.send(new COG.CreateUserPoolCommand({ PoolName, MfaConfiguration: "OFF", Policies: { PasswordPolicy: { MinimumLength: 12, RequireLowercase: true, RequireUppercase: true, RequireNumbers: true, RequireSymbols: true } } }));
      const UserPoolId = p.UserPool.Id;
      await c.cognito.send(new COG.SetUserPoolMfaConfigCommand({ UserPoolId, MfaConfiguration: "OPTIONAL", SoftwareTokenMfaConfiguration: { Enabled: true } })).catch(() => {});
      const cl = await c.cognito.send(new COG.CreateUserPoolClientCommand({ UserPoolId, ClientName: "web", GenerateSecret: false }));
      track(`Cognito user pool ${UserPoolId}`, () => c.cognito.send(new COG.DeleteUserPoolCommand({ UserPoolId })));
      res[n.id] = { kind: "cognito", poolId: UserPoolId, clientId: cl.UserPoolClient.ClientId, issuer: `https://cognito-idp.${c.region}.amazonaws.com/${UserPoolId}` };
      return `${UserPoolId} with an app client`;
    });
  }

  if (net) {
    if (phase(["rds", "rdsproxy"]).length)
      await step({ scope: "stack" }, "CreateDBSubnetGroup", async () => {
        const DBSubnetGroupName = `ab-${stack}-db`;
        await c.rds.send(new RDS.CreateDBSubnetGroupCommand({ DBSubnetGroupName, DBSubnetGroupDescription: "Archboard", SubnetIds: net.subnets }));
        track(`DB subnet group ${DBSubnetGroupName}`, () => c.rds.send(new RDS.DeleteDBSubnetGroupCommand({ DBSubnetGroupName })));
        net.dbGroup = DBSubnetGroupName;
        return DBSubnetGroupName;
      });
    if (phase(["elasticache"]).length)
      await step({ scope: "stack" }, "CreateCacheSubnetGroup", async () => {
        const CacheSubnetGroupName = `ab-${stack}-cache`;
        await c.ec.send(new EC.CreateCacheSubnetGroupCommand({ CacheSubnetGroupName, CacheSubnetGroupDescription: "Archboard", SubnetIds: net.subnets }));
        track(`Cache subnet group ${CacheSubnetGroupName}`, () => c.ec.send(new EC.DeleteCacheSubnetGroupCommand({ CacheSubnetGroupName })));
        net.cacheGroup = CacheSubnetGroupName;
        return CacheSubnetGroupName;
      });
  }

  for (const n of phase(["rds"])) {
    const cfg = n.data.config;
    const id = name(n, 60).replace(/^[^a-z]+/, "");
    const aurora = String(cfg.engine).startsWith("aurora");
    await step({ nodeId: n.id }, aurora ? "CreateDBCluster" : "CreateDBInstance", async () => {
      if (!net?.dbGroup) throw new Error("No DB subnet group; the VPC step failed");
      if (aurora) {
        const cl = await c.rds.send(new RDS.CreateDBClusterCommand({
          DBClusterIdentifier: id, Engine: String(cfg.engine), MasterUsername: "archboard", ManageMasterUserPassword: true,
          StorageEncrypted: Boolean(cfg.encrypted), DBSubnetGroupName: net.dbGroup, VpcSecurityGroupIds: [net.sg],
        }));
        const writers = 1 + Number(cfg.replicas) + (cfg.multiAz && Number(cfg.replicas) === 0 ? 1 : 0);
        const ids = [];
        for (let i = 0; i < writers; i++) {
          const DBInstanceIdentifier = `${id.slice(0, 56)}-${i + 1}`;
          await c.rds.send(new RDS.CreateDBInstanceCommand({ DBInstanceIdentifier, DBClusterIdentifier: id, Engine: String(cfg.engine), DBInstanceClass: String(cfg.instanceClass), AvailabilityZone: net.azs[i % net.azs.length] }));
          ids.push(DBInstanceIdentifier);
        }
        track(`Aurora cluster ${id}`, async () => {
          for (const DBInstanceIdentifier of ids) await c.rds.send(new RDS.DeleteDBInstanceCommand({ DBInstanceIdentifier, SkipFinalSnapshot: true })).catch(() => {});
          await c.rds.send(new RDS.DeleteDBClusterCommand({ DBClusterIdentifier: id, SkipFinalSnapshot: true }));
        });
        res[n.id] = { kind: "rds", aurora, cluster: id, instances: ids, secretArn: cl.DBCluster.MasterUserSecret?.SecretArn };
        return `${id}, ${ids.length} instance${ids.length > 1 ? "s" : ""} across ${Math.min(ids.length, net.azs.length)} AZ${ids.length > 1 ? "s" : ""}`;
      }
      const r = await c.rds.send(new RDS.CreateDBInstanceCommand({
        DBInstanceIdentifier: id, Engine: String(cfg.engine), DBInstanceClass: String(cfg.instanceClass), AllocatedStorage: 50,
        MasterUsername: "archboard", ManageMasterUserPassword: true, MultiAZ: Boolean(cfg.multiAz), StorageEncrypted: Boolean(cfg.encrypted),
        DBSubnetGroupName: net.dbGroup, VpcSecurityGroupIds: [net.sg], PubliclyAccessible: false,
      }));
      track(`RDS instance ${id}`, async () => {
        await c.rds.send(new RDS.DeleteDBInstanceCommand({ DBInstanceIdentifier: id, SkipFinalSnapshot: true }));
        await RDS.waitUntilDBInstanceDeleted({ client: c.rds, maxWaitTime: 120, minDelay: 1, maxDelay: 3 }, { DBInstanceIdentifier: id });
      });
      res[n.id] = { kind: "rds", aurora, instances: [id], secretArn: r.DBInstance.MasterUserSecret?.SecretArn };
      return `${id}, ${cfg.multiAz ? "Multi-AZ" : "single-AZ"}, private`;
    });
    if (res[n.id] && !aurora && Number(cfg.replicas) > 0) {
      for (let i = 0; i < Number(cfg.replicas); i++)
        await step({ nodeId: n.id }, "CreateDBInstanceReadReplica", async () => {
          const rid = `${id.slice(0, 54)}-r${i + 1}`;
          await c.rds.send(new RDS.CreateDBInstanceReadReplicaCommand({ DBInstanceIdentifier: rid, SourceDBInstanceIdentifier: id }));
          track(`RDS replica ${rid}`, () => c.rds.send(new RDS.DeleteDBInstanceCommand({ DBInstanceIdentifier: rid, SkipFinalSnapshot: true })));
          res[n.id].instances.push(rid);
          return rid;
        });
    }
  }

  for (const n of phase(["elasticache"])) {
    const cfg = n.data.config;
    await step({ nodeId: n.id }, "CreateReplicationGroup", async () => {
      if (!net?.cacheGroup) throw new Error("No cache subnet group; the VPC step failed");
      const ReplicationGroupId = name(n, 40).replace(/-+$/, "");
      const replicas = Number(cfg.replicas);
      await c.ec.send(new EC.CreateReplicationGroupCommand({
        ReplicationGroupId, ReplicationGroupDescription: n.data.name, Engine: "valkey", CacheNodeType: String(cfg.nodeType),
        NumCacheClusters: 1 + replicas, AutomaticFailoverEnabled: replicas > 0, MultiAZEnabled: replicas > 0,
        AtRestEncryptionEnabled: Boolean(cfg.encrypted), TransitEncryptionEnabled: true, CacheSubnetGroupName: net.cacheGroup, SecurityGroupIds: [net.sg],
      }));
      track(`ElastiCache ${ReplicationGroupId}`, async () => {
        await c.ec.send(new EC.DeleteReplicationGroupCommand({ ReplicationGroupId }));
        await EC.waitUntilReplicationGroupDeleted({ client: c.ec, maxWaitTime: 120, minDelay: 1, maxDelay: 3 }, { ReplicationGroupId });
      });
      res[n.id] = { kind: "elasticache", id: ReplicationGroupId };
      return `${ReplicationGroupId}, ${1 + replicas} node${replicas ? "s" : ""}`;
    });
  }

  for (const n of phase(["ec2"])) {
    const cfg = n.data.config;
    await step({ nodeId: n.id }, "RunInstances", async () => {
      if (!net) throw new Error("No VPC; the VPC step failed");
      const arm = /^[a-z]\dg/.test(String(cfg.instanceType));
      const imgs = await c.ec2.send(new EC2.DescribeImagesCommand({ Owners: ["amazon"], Filters: [{ Name: "architecture", Values: [arm ? "arm64" : "x86_64"] }], MaxResults: 5 }));
      const ImageId = imgs.Images?.[0]?.ImageId;
      if (!ImageId) throw new Error(`No ${arm ? "arm64" : "x86_64"} Amazon image found`);
      const zones = Math.min(Number(cfg.azs), net.subnets.length);
      const count = Number(cfg.instances);
      const ids = [];
      for (let z = 0; z < zones; z++) {
        const k = Math.floor(count / zones) + (z < count % zones ? 1 : 0);
        if (!k) continue;
        const r = await c.ec2.send(new EC2.RunInstancesCommand({
          ImageId, InstanceType: String(cfg.instanceType), MinCount: k, MaxCount: k, SubnetId: net.subnets[z], SecurityGroupIds: [net.sg],
          MetadataOptions: { HttpTokens: "required" },
          TagSpecifications: [{ ResourceType: "instance", Tags: [{ Key: "Name", Value: name(n) }, { Key: "archboard:stack", Value: stack }] }],
        }));
        ids.push(...r.Instances.map((i) => i.InstanceId));
      }
      track(`EC2 instances ${ids.join(", ")}`, async () => {
        await c.ec2.send(new EC2.TerminateInstancesCommand({ InstanceIds: ids }));
        await EC2.waitUntilInstanceTerminated({ client: c.ec2, maxWaitTime: 120, minDelay: 1, maxDelay: 3 }, { InstanceIds: ids });
      });
      res[n.id] = { kind: "ec2", instances: ids };
      return `${ids.length} × ${cfg.instanceType} across ${zones} AZ${zones > 1 ? "s" : ""}, IMDSv2 required`;
    });
  }

  for (const n of phase(["ecs"])) {
    const cfg = n.data.config;
    await step({ nodeId: n.id }, "CreateCluster and RegisterTaskDefinition", async () => {
      const clusterName = name(n, 255);
      await c.ecs.send(new ECS.CreateClusterCommand({ clusterName }));
      const cpu = String(Math.round(Number(cfg.vcpu) * 1024));
      const td = await c.ecs.send(new ECS.RegisterTaskDefinitionCommand({
        family: clusterName, requiresCompatibilities: ["FARGATE"], networkMode: "awsvpc", cpu, memory: String(Number(cpu) * 2),
        containerDefinitions: [{ name: "app", image: "public.ecr.aws/nginx/nginx:stable", essential: true, portMappings: [{ containerPort: 80 }] }],
      }));
      track(`ECS cluster ${clusterName}`, async () => {
        await c.ecs.send(new ECS.UpdateServiceCommand({ cluster: clusterName, service: "app", desiredCount: 0 })).catch(() => {});
        const tasks = await c.ecs.send(new ECS.ListTasksCommand({ cluster: clusterName })).catch(() => ({ taskArns: [] }));
        for (const task of tasks.taskArns ?? []) await c.ecs.send(new ECS.StopTaskCommand({ cluster: clusterName, task, reason: "archboard teardown" })).catch(() => {});
        await c.ecs.send(new ECS.DeleteServiceCommand({ cluster: clusterName, service: "app", force: true })).catch(() => {});
        if (tasks.taskArns?.length) await ECS.waitUntilTasksStopped({ client: c.ecs, maxWaitTime: 60, minDelay: 1, maxDelay: 3 }, { cluster: clusterName, tasks: tasks.taskArns }).catch(() => {});
        await c.ecs.send(new ECS.DeregisterTaskDefinitionCommand({ taskDefinition: td.taskDefinition.taskDefinitionArn })).catch(() => {});
        await c.ecs.send(new ECS.DeleteClusterCommand({ cluster: clusterName }));
      });
      res[n.id] = { kind: "ecs", cluster: clusterName, taskDef: td.taskDefinition.taskDefinitionArn };
      return `${clusterName}, ${cpu} CPU units per task`;
    });
  }


  // Phase 1b: security, storage, streaming and network services added with AgentCore.
  for (const n of phase(["secrets"])) {
    await step({ nodeId: n.id }, "CreateSecret", async () => {
      const Name = name(n, 256);
      // A placeholder value only; real credentials never go in a design file.
      const r = await c.sm.send(new SM.CreateSecretCommand({ Name, SecretString: JSON.stringify({ placeholder: "set after deploy" }), Tags: [{ Key: "archboard:stack", Value: stack }] }));
      track(`Secret ${Name}`, () => c.sm.send(new SM.DeleteSecretCommand({ SecretId: r.ARN, ForceDeleteWithoutRecovery: true })));
      res[n.id] = { kind: "secrets", arn: r.ARN, name: Name };
      return `${Name}${n.data.config.rotation ? "; rotation needs a rotation function, modelled" : ""}`;
    });
  }

  for (const n of phase(["kms"])) {
    const spec = String(n.data.config.keySpec);
    await step({ nodeId: n.id }, "CreateKey", async () => {
      const KeySpec = spec === "rsa" ? "RSA_2048" : spec === "ecc" ? "ECC_NIST_P256" : "SYMMETRIC_DEFAULT";
      const KeyUsage = spec === "symmetric" ? "ENCRYPT_DECRYPT" : "SIGN_VERIFY";
      const k = (await c.kms.send(new KMS.CreateKeyCommand({ KeySpec, KeyUsage, Description: n.data.name, Tags: [{ TagKey: "archboard:stack", TagValue: stack }] }))).KeyMetadata;
      if (spec === "symmetric") await c.kms.send(new KMS.EnableKeyRotationCommand({ KeyId: k.KeyId }));
      const AliasName = `alias/ab-${stack}-${slug(n.data.name)}`;
      await c.kms.send(new KMS.CreateAliasCommand({ AliasName, TargetKeyId: k.KeyId }));
      track(`KMS key ${AliasName}`, async () => {
        await c.kms.send(new KMS.DeleteAliasCommand({ AliasName })).catch(() => {});
        await c.kms.send(new KMS.ScheduleKeyDeletionCommand({ KeyId: k.KeyId, PendingWindowInDays: 7 }));
      });
      res[n.id] = { kind: "kms", id: k.KeyId, arn: k.Arn, spec };
      return `${AliasName}, ${KeySpec}${spec === "symmetric" ? ", yearly rotation on" : ""}`;
    });
  }

  for (const n of phase(["firehose"])) {
    const dest = outs(n.id).map((e) => res[e.target]).find((r) => r?.kind === "s3");
    if (!dest) {
      model({ nodeId: n.id }, "CreateDeliveryStream", "Connect Firehose to an S3 bucket to deploy it");
      continue;
    }
    await step({ nodeId: n.id }, "CreateDeliveryStream", async () => {
      if (!roles.firehose) throw new Error("No IAM role for Firehose");
      const DeliveryStreamName = name(n, 64);
      await c.fh.send(new FH.CreateDeliveryStreamCommand({
        DeliveryStreamName, DeliveryStreamType: "DirectPut",
        DeliveryStreamEncryptionConfigurationInput: { KeyType: "AWS_OWNED_CMK" },
        ExtendedS3DestinationConfiguration: { BucketARN: dest.arn, RoleARN: roles.firehose, Prefix: "firehose/", BufferingHints: { IntervalInSeconds: Number(n.data.config.bufferSeconds), SizeInMBs: 64 }, CompressionFormat: "GZIP" },
      }));
      track(`Delivery stream ${DeliveryStreamName}`, () => c.fh.send(new FH.DeleteDeliveryStreamCommand({ DeliveryStreamName, AllowForceDelete: true })));
      await waitFor(async () => (await c.fh.send(new FH.DescribeDeliveryStreamCommand({ DeliveryStreamName }))).DeliveryStreamDescription.DeliveryStreamStatus, "ACTIVE");
      res[n.id] = { kind: "firehose", name: DeliveryStreamName };
      return `${DeliveryStreamName} → ${dest.bucket}, GZIP, ${n.data.config.bufferSeconds} s buffer`;
    });
  }

  for (const n of phase(["aoss"])) {
    await step({ nodeId: n.id }, "CreateCollection (vector search)", async () => {
      const cname = `ab${stack}${slug(n.data.name).replace(/-/g, "")}`.slice(0, 32);
      const pol = `ab-${stack}-${slug(n.data.name)}`.slice(0, 32).replace(/-+$/, "");
      await c.oss.send(new OSS.CreateSecurityPolicyCommand({ name: pol, type: "encryption", policy: JSON.stringify({ Rules: [{ ResourceType: "collection", Resource: [`collection/${cname}`] }], AWSOwnedKey: true }) }));
      await c.oss.send(new OSS.CreateSecurityPolicyCommand({ name: pol, type: "network", policy: JSON.stringify([{ Rules: [{ ResourceType: "collection", Resource: [`collection/${cname}`] }], AllowFromPublic: false, SourceServices: ["bedrock.amazonaws.com"] }]) }));
      const col = (await c.oss.send(new OSS.CreateCollectionCommand({ name: cname, type: "VECTORSEARCH", standbyReplicas: "ENABLED" }))).createCollectionDetail;
      track(`Collection ${cname}`, async () => {
        await c.oss.send(new OSS.DeleteCollectionCommand({ id: col.id })).catch(() => {});
        await c.oss.send(new OSS.DeleteSecurityPolicyCommand({ name: pol, type: "network" })).catch(() => {});
        await c.oss.send(new OSS.DeleteSecurityPolicyCommand({ name: pol, type: "encryption" }));
      });
      res[n.id] = { kind: "aoss", id: col.id, name: cname, arn: col.arn };
      return `${cname}, VECTORSEARCH, private network policy, standby replicas`;
    });
  }

  for (const n of phase(["dsql"])) {
    await step({ nodeId: n.id }, "CreateCluster (DSQL)", async () => {
      const r = await c.dsql.send(new DSQL.CreateClusterCommand({ deletionProtectionEnabled: false, tags: { Name: name(n), "archboard:stack": stack } }));
      track(`DSQL cluster ${r.identifier}`, () => c.dsql.send(new DSQL.DeleteClusterCommand({ identifier: r.identifier })));
      res[n.id] = { kind: "dsql", id: r.identifier, arn: r.arn };
      return `${r.identifier}, ${r.status}${n.data.config.multiRegion ? "; the multi-Region peer is modelled" : ""}`;
    });
  }

  for (const n of phase(["ses"])) {
    await step({ nodeId: n.id }, "CreateEmailIdentity", async () => {
      const EmailIdentity = `${stack}.archboard.test`;
      const r = await c.ses.send(new SES.CreateEmailIdentityCommand({ EmailIdentity }));
      track(`SES identity ${EmailIdentity}`, () => c.ses.send(new SES.DeleteEmailIdentityCommand({ EmailIdentity })));
      res[n.id] = { kind: "ses", identity: EmailIdentity };
      return `${EmailIdentity}, ${r.IdentityType}, verification ${r.VerifiedForSendingStatus ? "done" : "pending"}`;
    });
  }

  if (net) {
    for (const n of phase(["nat"])) {
      const count = Math.min(Number(n.data.config.gateways), net.subnets.length);
      await step({ nodeId: n.id }, `CreateNatGateway × ${count}`, async () => {
        const made = [];
        for (let i = 0; i < count; i++) {
          const eip = (await c.ec2.send(new EC2.AllocateAddressCommand({ Domain: "vpc" }))).AllocationId;
          const g = (await c.ec2.send(new EC2.CreateNatGatewayCommand({ SubnetId: net.subnets[i], AllocationId: eip, ConnectivityType: "public" }))).NatGateway;
          made.push({ id: g.NatGatewayId, eip });
        }
        track(`NAT gateways ${made.map((m) => m.id).join(", ")}`, async () => {
          for (const m of made) await c.ec2.send(new EC2.DeleteNatGatewayCommand({ NatGatewayId: m.id })).catch(() => {});
          await EC2.waitUntilNatGatewayDeleted({ client: c.ec2, maxWaitTime: 120, minDelay: 1, maxDelay: 3 }, { NatGatewayIds: made.map((m) => m.id) }).catch(() => {});
          for (const m of made) await c.ec2.send(new EC2.ReleaseAddressCommand({ AllocationId: m.eip }));
        });
        res[n.id] = { kind: "nat", ids: made.map((m) => m.id) };
        return `${count} gateway${count > 1 ? "s" : ""} in ${count} AZ${count > 1 ? "s" : ""}${n.data.config.mode === "regional" ? "; Regional mode is modelled as one per AZ" : ""}`;
      });
    }

    for (const n of phase(["elasticache-serverless"])) {
      await step({ nodeId: n.id }, "CreateServerlessCache", async () => {
        const ServerlessCacheName = name(n, 40);
        await c.ec.send(new EC.CreateServerlessCacheCommand({ ServerlessCacheName, Engine: "valkey", SubnetIds: net.subnets, SecurityGroupIds: [net.sg], CacheUsageLimits: { ECPUPerSecond: { Maximum: Number(n.data.config.maxEcpu) } } }));
        track(`Serverless cache ${ServerlessCacheName}`, () => c.ec.send(new EC.DeleteServerlessCacheCommand({ ServerlessCacheName })));
        res[n.id] = { kind: "elasticache-serverless", name: ServerlessCacheName };
        return `${ServerlessCacheName}, Valkey across ${net.subnets.length} AZs`;
      });
    }

    for (const n of phase(["efs"])) {
      const cfg = n.data.config;
      await step({ nodeId: n.id }, "CreateFileSystem and mount targets", async () => {
        const oneZone = cfg.storageClass === "onezone";
        const fs = await c.efs.send(new EFS.CreateFileSystemCommand({
          CreationToken: `${stack}-${n.id}`, Encrypted: true, PerformanceMode: "generalPurpose",
          ThroughputMode: String(cfg.mode), ...(cfg.mode === "provisioned" ? { ProvisionedThroughputInMibps: 128 } : {}),
          ...(oneZone ? { AvailabilityZoneName: net.azs[0] } : {}), Tags: [{ Key: "Name", Value: name(n) }],
        }));
        const mts = [];
        await waitFor(async () => (await c.efs.send(new EFS.DescribeFileSystemsCommand({ FileSystemId: fs.FileSystemId }))).FileSystems[0].LifeCycleState, "available");
        for (const sub of oneZone ? net.subnets.slice(0, 1) : net.subnets) mts.push((await c.efs.send(new EFS.CreateMountTargetCommand({ FileSystemId: fs.FileSystemId, SubnetId: sub, SecurityGroups: [net.sg] }))).MountTargetId);
        track(`EFS ${fs.FileSystemId}`, async () => {
          for (const MountTargetId of mts) await c.efs.send(new EFS.DeleteMountTargetCommand({ MountTargetId })).catch(() => {});
          await sleep(1000);
          await c.efs.send(new EFS.DeleteFileSystemCommand({ FileSystemId: fs.FileSystemId }));
        });
        res[n.id] = { kind: "efs", id: fs.FileSystemId };
        return `${fs.FileSystemId}, ${cfg.mode} throughput, encrypted, ${mts.length} mount target${mts.length > 1 ? "s" : ""}`;
      });
    }

    for (const n of phase(["msk"])) {
      await step({ nodeId: n.id }, "CreateClusterV2 (serverless)", async () => {
        const ClusterName = name(n, 64);
        const r = await c.kafka.send(new KF.CreateClusterV2Command({ ClusterName, Serverless: { VpcConfigs: [{ SubnetIds: net.subnets, SecurityGroupIds: [net.sg] }], ClientAuthentication: { Sasl: { Iam: { Enabled: true } } } } }));
        track(`MSK cluster ${ClusterName}`, () => c.kafka.send(new KF.DeleteClusterCommand({ ClusterArn: r.ClusterArn })));
        res[n.id] = { kind: "msk", arn: r.ClusterArn, name: ClusterName };
        return `${ClusterName}, IAM auth, ${net.subnets.length} subnets`;
      });
    }

    for (const n of phase(["eks"])) {
      await step({ nodeId: n.id }, "CreateCluster (EKS)", async () => {
        if (!roles.eks) throw new Error("No IAM role for EKS");
        const clusterName = name(n, 100);
        const r = await c.eks.send(new EKS.CreateClusterCommand({
          name: clusterName, roleArn: roles.eks,
          resourcesVpcConfig: { subnetIds: net.subnets, securityGroupIds: [net.sg], endpointPublicAccess: false, endpointPrivateAccess: true },
          accessConfig: { authenticationMode: "API" },
        }));
        track(`EKS cluster ${clusterName}`, () => c.eks.send(new EKS.DeleteClusterCommand({ name: clusterName })));
        res[n.id] = { kind: "eks", name: clusterName };
        return `${clusterName}, private API endpoint, ${r.cluster.status}; ${n.data.config.launch === "fargate" ? "Fargate profile" : "node group"} added once ACTIVE (modelled)`;
      });
    }
  }

  // Phase 2: functions, proxies, workflows — they reference phase 1.
  const envFor = (n) => {
    const v = {};
    for (const e of outs(n.id)) {
      const r = res[e.target];
      const t = byId.get(e.target);
      if (!r || !t) continue;
      const key = `TARGET_${slug(t.data.name).replace(/-/g, "_").toUpperCase()}`.slice(0, 100);
      v[key] = r.url ?? r.name ?? r.bucket ?? r.arn ?? r.id ?? r.cluster ?? "";
    }
    return v;
  };

  for (const n of phase(["rdsproxy"])) {
    const db = outs(n.id).map((e) => byId.get(e.target)).find((t) => t?.data.service === "rds");
    if (!db || !res[db.id]?.secretArn) {
      model({ nodeId: n.id }, "CreateDBProxy", "Needs an RDS target with a managed master secret");
      continue;
    }
    await step({ nodeId: n.id }, "CreateDBProxy", async () => {
      if (!roles.rds) throw new Error("No IAM role for RDS Proxy");
      const DBProxyName = name(n, 60);
      const engine = String(db.data.config.engine).includes("mysql") ? "MYSQL" : "POSTGRESQL";
      await c.rds.send(new RDS.CreateDBProxyCommand({
        DBProxyName, EngineFamily: engine, RoleArn: roles.rds, VpcSubnetIds: net.subnets, VpcSecurityGroupIds: [net.sg], RequireTLS: true,
        Auth: [{ AuthScheme: "SECRETS", SecretArn: res[db.id].secretArn, IAMAuth: "REQUIRED" }],
      }));
      track(`RDS Proxy ${DBProxyName}`, () => c.rds.send(new RDS.DeleteDBProxyCommand({ DBProxyName })));
      res[n.id] = { kind: "rdsproxy", name: DBProxyName };
      const target = res[db.id];
      await c.rds.send(new RDS.RegisterDBProxyTargetsCommand(target.aurora ? { DBProxyName, DBClusterIdentifiers: [target.cluster] } : { DBProxyName, DBInstanceIdentifiers: [target.instances[0]] }));
      return `${DBProxyName}, TLS and IAM auth required`;
    });
  }

  // Lambdas in reverse topological order so a function can reference the next one.
  const lambdas = phase(["lambda"]);
  const order = [];
  const seen = new Set();
  const visit = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const e of outs(id)) visit(e.target);
    if (svc(id) === "lambda") order.push(byId.get(id));
  };
  for (const n of lambdas) visit(n.id);
  const code = zip("index.js", HANDLER);
  for (const n of order) {
    const cfg = n.data.config;
    await step({ nodeId: n.id }, "CreateFunction", async () => {
      if (!roles.lambda) throw new Error("No execution role");
      const FunctionName = name(n, 64);
      const r = await c.lambda.send(new L.CreateFunctionCommand({
        FunctionName, Runtime: "nodejs22.x", Role: roles.lambda, Handler: "index.handler", Code: { ZipFile: code },
        MemorySize: Number(cfg.memory), Timeout: Math.min(900, Math.max(3, Math.ceil((Number(cfg.durationMs) / 1000) * 3))),
        Environment: { Variables: envFor(n) }, Architectures: ["arm64"], TracingConfig: { Mode: "Active" },
      }));
      track(`Lambda ${FunctionName}`, () => c.lambda.send(new L.DeleteFunctionCommand({ FunctionName })));
      await L.waitUntilFunctionActiveV2({ client: c.lambda, maxWaitTime: 60 }, { FunctionName });
      res[n.id] = { kind: "lambda", name: FunctionName, arn: r.FunctionArn };
      return `${FunctionName}, nodejs22.x arm64, Active`;
    });
    if (res[n.id] && cfg.reserved)
      await step({ nodeId: n.id }, "PutFunctionConcurrency", () =>
        c.lambda.send(new L.PutFunctionConcurrencyCommand({ FunctionName: res[n.id].name, ReservedConcurrentExecutions: Number(cfg.concurrency) })).then(() => `${cfg.concurrency} reserved`));
  }

  for (const n of phase(["sfn"])) {
    const cfg = n.data.config;
    await step({ nodeId: n.id }, "CreateStateMachine", async () => {
      if (!roles.states) throw new Error("No IAM role for Step Functions");
      const tasks = outs(n.id).map((e) => res[e.target]).filter((r) => r?.kind === "lambda");
      const States = {};
      const names = tasks.map((_, i) => `Step${i + 1}`);
      tasks.forEach((t, i) => {
        States[names[i]] = { Type: "Task", Resource: "arn:aws:states:::lambda:invoke", Parameters: { FunctionName: t.arn, "Payload.$": "$" }, OutputPath: "$.Payload", Retry: [{ ErrorEquals: ["States.TaskFailed"], MaxAttempts: 2 }], ...(i < tasks.length - 1 ? { Next: names[i + 1] } : { End: true }) };
      });
      if (!tasks.length) States.Accept = { Type: "Pass", End: true };
      const definition = JSON.stringify({ StartAt: tasks.length ? names[0] : "Accept", States });
      const smName = name(n, 80);
      const r = await c.sfn.send(new SFN.CreateStateMachineCommand({ name: smName, roleArn: roles.states, definition, type: cfg.kind === "express" ? "EXPRESS" : "STANDARD" }));
      track(`State machine ${smName}`, () => c.sfn.send(new SFN.DeleteStateMachineCommand({ stateMachineArn: r.stateMachineArn })));
      res[n.id] = { kind: "sfn", arn: r.stateMachineArn, express: cfg.kind === "express" };
      return `${smName}, ${tasks.length || 1} state${tasks.length > 1 ? "s" : ""}`;
    });
  }


  // Phase 2b: AgentCore. Runtimes reference phase 1 and 2 resources; gateways need Cognito for JWT.
  const under = (n) => `ab_${stack}_${slug(n.data.name).replace(/-/g, "_")}`.slice(0, 48).replace(/_+$/, "");
  const waitStatus = async (get, want = "READY", tries = 40) => {
    let last;
    for (let i = 0; i < tries; i++) {
      last = await get();
      if (last === want) return last;
      if (/FAILED/.test(String(last))) throw new Error(`status ${last}`);
      await sleep(500);
    }
    throw new Error(`still ${last} after ${tries / 2} s`);
  };
  const pool = () => graph.nodes.map((x) => res[x.id]).find((r) => r?.kind === "cognito");
  const jwtConfig = () => {
    const p = pool();
    return p ? { customJWTAuthorizer: { discoveryUrl: `${p.issuer}/.well-known/openid-configuration`, allowedClients: [p.clientId] } } : null;
  };

  if (phase(["agentcore-runtime"]).length) {
    await step({ scope: "stack" }, "Agent artifact bucket", async () => {
      const Bucket = `ab-${stack}-agent-artifacts`;
      await c.s3.send(new S3.CreateBucketCommand({ Bucket }));
      await c.s3.send(new S3.PutPublicAccessBlockCommand({ Bucket, PublicAccessBlockConfiguration: { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true } }));
      await c.s3.send(new S3.PutObjectCommand({ Bucket, Key: "agent.zip", Body: zip("main.py", AGENT_CODE) }));
      track(`S3 bucket ${Bucket}`, async () => {
        const objs = await c.s3.send(new S3.ListObjectsV2Command({ Bucket }));
        for (const o of objs.Contents ?? []) await c.s3.send(new S3.DeleteObjectCommand({ Bucket, Key: o.Key }));
        await c.s3.send(new S3.DeleteBucketCommand({ Bucket }));
      });
      state.artifacts = Bucket;
      return `${Bucket} with agent.zip, public access blocked`;
    });
  }

  for (const n of phase(["agentcore-memory"])) {
    const cfg = n.data.config;
    await step({ nodeId: n.id }, "CreateMemory", async () => {
      const name = under(n);
      const m = (await c.ac.send(new AC.CreateMemoryCommand({
        name, eventExpiryDuration: 30,
        memoryStrategies: [{ semanticMemoryStrategy: { name: "facts", namespaces: ["/actors/{actorId}/facts"] } }, { summaryMemoryStrategy: { name: "summaries", namespaces: ["/actors/{actorId}/sessions/{sessionId}"] } }],
      }))).memory;
      track(`AgentCore memory ${name}`, () => c.ac.send(new AC.DeleteMemoryCommand({ memoryId: m.id })));
      await waitStatus(async () => (await c.ac.send(new AC.GetMemoryCommand({ memoryId: m.id }))).memory.status, "ACTIVE");
      res[n.id] = { kind: "agentcore-memory", id: m.id, arn: m.arn, name };
      return `${name}, ACTIVE, semantic and summary strategies${cfg.strategies === "self" ? " (self-managed modelled)" : ""}`;
    });
  }

  for (const n of phase(["agentcore-identity"])) {
    await step({ nodeId: n.id }, "CreateWorkloadIdentity", async () => {
      const name = `ab-${stack}-${slug(n.data.name)}`.slice(0, 255);
      const r = await c.ac.send(new AC.CreateWorkloadIdentityCommand({ name }));
      track(`Workload identity ${name}`, () => c.ac.send(new AC.DeleteWorkloadIdentityCommand({ name })));
      res[n.id] = { kind: "agentcore-identity", name, arn: r.workloadIdentityArn };
      return name;
    });
  }

  for (const n of phase(["agentcore-code"])) {
    await step({ nodeId: n.id }, "CreateCodeInterpreter", async () => {
      const name = under(n);
      const r = await c.ac.send(new AC.CreateCodeInterpreterCommand({ name, networkConfiguration: { networkMode: "PUBLIC" } }));
      track(`Code interpreter ${name}`, () => c.ac.send(new AC.DeleteCodeInterpreterCommand({ codeInterpreterId: r.codeInterpreterId })));
      await waitStatus(async () => (await c.ac.send(new AC.GetCodeInterpreterCommand({ codeInterpreterId: r.codeInterpreterId }))).status);
      res[n.id] = { kind: "agentcore-code", id: r.codeInterpreterId, name };
      return `${name}, READY`;
    });
  }

  for (const n of phase(["agentcore-browser"])) {
    await step({ nodeId: n.id }, "CreateBrowser", async () => {
      const name = under(n);
      const r = await c.ac.send(new AC.CreateBrowserCommand({ name, networkConfiguration: { networkMode: "PUBLIC" } }));
      track(`Browser ${name}`, () => c.ac.send(new AC.DeleteBrowserCommand({ browserId: r.browserId })));
      await waitStatus(async () => (await c.ac.send(new AC.GetBrowserCommand({ browserId: r.browserId }))).status);
      res[n.id] = { kind: "agentcore-browser", id: r.browserId, name };
      return `${name}, READY`;
    });
  }

  for (const n of phase(["agentcore-gateway"])) {
    const cfg = n.data.config;
    await step({ nodeId: n.id }, "CreateGateway (MCP)", async () => {
      if (!roles.agentcore) throw new Error("No IAM role for AgentCore");
      const name = `ab-${stack}-${slug(n.data.name)}`.slice(0, 100);
      let authorizerType = cfg.authorizer === "jwt" ? "CUSTOM_JWT" : cfg.authorizer === "iam" ? "AWS_IAM" : "NONE";
      let note = "";
      let authorizerConfiguration;
      if (authorizerType === "CUSTOM_JWT") {
        authorizerConfiguration = jwtConfig();
        if (!authorizerConfiguration) { authorizerType = "AWS_IAM"; note = "; no Cognito pool in the design, so IAM was used"; }
      }
      const g = await c.ac.send(new AC.CreateGatewayCommand({ name, roleArn: roles.agentcore, protocolType: "MCP", authorizerType, authorizerConfiguration }));
      track(`AgentCore gateway ${name}`, async () => {
        const t = await c.ac.send(new AC.ListGatewayTargetsCommand({ gatewayIdentifier: g.gatewayId })).catch(() => ({ items: [] }));
        for (const it of t.items ?? []) await c.ac.send(new AC.DeleteGatewayTargetCommand({ gatewayIdentifier: g.gatewayId, targetId: it.targetId })).catch(() => {});
        await sleep(300);
        await c.ac.send(new AC.DeleteGatewayCommand({ gatewayIdentifier: g.gatewayId }));
      });
      await waitStatus(async () => (await c.ac.send(new AC.GetGatewayCommand({ gatewayIdentifier: g.gatewayId }))).status);
      const got = await c.ac.send(new AC.GetGatewayCommand({ gatewayIdentifier: g.gatewayId }));
      res[n.id] = { kind: "agentcore-gateway", id: g.gatewayId, arn: g.gatewayArn, url: got.gatewayUrl, name, authorizerType, tools: [] };
      return `${name}, ${authorizerType} authorizer${note}`;
    });
  }

  for (const n of phase(["agentcore-runtime"])) {
    const cfg = n.data.config;
    await step({ nodeId: n.id }, "CreateAgentRuntime", async () => {
      if (!roles.agentcore) throw new Error("No IAM role for AgentCore");
      if (!state.artifacts) throw new Error("No artifact bucket");
      const name = under(n);
      const env = envFor(n);
      const jwt = cfg.inboundAuth === "jwt" ? jwtConfig() : null;
      const r = await c.ac.send(new AC.CreateAgentRuntimeCommand({
        agentRuntimeName: name, roleArn: roles.agentcore, networkConfiguration: { networkMode: "PUBLIC" },
        agentRuntimeArtifact: { codeConfiguration: { code: { s3: { bucket: state.artifacts, prefix: "agent.zip" } }, runtime: "PYTHON_3_12", entryPoint: ["main.py"] } },
        environmentVariables: Object.keys(env).length ? env : undefined,
        lifecycleConfiguration: { idleRuntimeSessionTimeout: Number(cfg.idleTimeout), maxLifetime: 28800 },
        ...(jwt ? { authorizerConfiguration: jwt } : {}),
      }));
      track(`Agent runtime ${name}`, () => c.ac.send(new AC.DeleteAgentRuntimeCommand({ agentRuntimeId: r.agentRuntimeId })));
      await waitStatus(async () => (await c.ac.send(new AC.GetAgentRuntimeCommand({ agentRuntimeId: r.agentRuntimeId }))).status);
      res[n.id] = { kind: "agentcore-runtime", id: r.agentRuntimeId, arn: r.agentRuntimeArn, name };
      const auth = jwt ? "JWT inbound auth" : cfg.inboundAuth === "jwt" ? "IAM inbound auth (no Cognito pool for JWT)" : "IAM inbound auth";
      return `${name}, Python 3.12 from S3, ${auth}, idle timeout ${cfg.idleTimeout} s`;
    });
  }

  // Phase 3: entry points.
  for (const n of phase(["apigw"])) {
    const cfg = n.data.config;
    await step({ nodeId: n.id }, "CreateApi", async () => {
      const Name = name(n, 128);
      const api = await c.apigw.send(new AG.CreateApiCommand({ Name, ProtocolType: "HTTP" }));
      track(`HTTP API ${api.ApiId}`, () => c.apigw.send(new AG.DeleteApiCommand({ ApiId: api.ApiId })));
      res[n.id] = { kind: "apigw", id: api.ApiId, url: api.ApiEndpoint, auth: cfg.auth };
      return api.ApiEndpoint;
    });
    if (!res[n.id]) continue;
    const ApiId = res[n.id].id;
    if (cfg.auth === "jwt") {
      const pool = graph.nodes.map((x) => res[x.id]).find((r) => r?.kind === "cognito");
      await step({ nodeId: n.id }, "CreateAuthorizer (JWT)", async () => {
        if (!pool) throw new Error("A JWT authorizer needs a Cognito user pool in the design");
        const a = await c.apigw.send(new AG.CreateAuthorizerCommand({ ApiId, AuthorizerType: "JWT", Name: "cognito", IdentitySource: ["$request.header.Authorization"], JwtConfiguration: { Issuer: pool.issuer, Audience: [pool.clientId] } }));
        res[n.id].authorizerId = a.AuthorizerId;
        return `issuer ${pool.poolId}`;
      });
    } else if (cfg.auth === "iam") {
      res[n.id].iamAuth = true;
    }
    await step({ nodeId: n.id }, "CreateStage $default", () =>
      c.apigw.send(new AG.CreateStageCommand({ ApiId, StageName: "$default", AutoDeploy: true, DefaultRouteSettings: { ThrottlingRateLimit: Number(cfg.throttle), ThrottlingBurstLimit: Math.round(Number(cfg.throttle) / 2) } })).then(() => `throttle ${cfg.throttle} req/s`));
  }

  for (const n of phase(["appsync"])) {
    const cfg = n.data.config;
    await step({ nodeId: n.id }, "CreateGraphqlApi", async () => {
      const p = pool();
      let authenticationType = { cognito: "AMAZON_COGNITO_USER_POOLS", iam: "AWS_IAM", apikey: "API_KEY", lambda: "AWS_IAM" }[cfg.auth] ?? "AWS_IAM";
      let note = cfg.auth === "lambda" ? "; Lambda authorizer modelled, IAM used" : "";
      if (authenticationType === "AMAZON_COGNITO_USER_POOLS" && !p) { authenticationType = "AWS_IAM"; note = "; no Cognito pool in the design, so IAM was used"; }
      const api = (await c.appsync.send(new AS.CreateGraphqlApiCommand({
        name: name(n, 65), authenticationType, xrayEnabled: true,
        ...(authenticationType === "AMAZON_COGNITO_USER_POOLS" ? { userPoolConfig: { userPoolId: p.poolId, awsRegion: c.region, defaultAction: "ALLOW" } } : {}),
      }))).graphqlApi;
      track(`AppSync API ${api.apiId}`, () => c.appsync.send(new AS.DeleteGraphqlApiCommand({ apiId: api.apiId })));
      res[n.id] = { kind: "appsync", id: api.apiId, url: api.uris?.GRAPHQL, auth: authenticationType };
      return `${api.apiId}, ${authenticationType}${note}`;
    });
  }

  for (const n of phase(["alb"])) {
    await step({ nodeId: n.id }, "CreateLoadBalancer", async () => {
      if (!net) throw new Error("No VPC; the VPC step failed");
      const Name = name(n, 32);
      const lb = (await c.elb.send(new ELB.CreateLoadBalancerCommand({ Name, Subnets: net.subnets, SecurityGroups: [net.sg], Type: "application", Scheme: "internet-facing" }))).LoadBalancers[0];
      track(`ALB ${Name}`, () => c.elb.send(new ELB.DeleteLoadBalancerCommand({ LoadBalancerArn: lb.LoadBalancerArn })));
      res[n.id] = { kind: "alb", arn: lb.LoadBalancerArn, dns: lb.DNSName, name: Name };
      return `${Name} across ${net.subnets.length} AZs`;
    });
  }

  for (const n of phase(["waf"])) {
    const cfg = n.data.config;
    const protects = outs(n.id).map((e) => byId.get(e.target)).filter(Boolean);
    const scope = protects.some((t) => t.data.service === "cloudfront") ? "CLOUDFRONT" : "REGIONAL";
    await step({ nodeId: n.id }, `CreateWebACL (${scope})`, async () => {
      const Name = name(n, 128);
      const r = await c.waf.send(new WAF.CreateWebACLCommand({
        Name, Scope: scope, DefaultAction: { Allow: {} },
        VisibilityConfig: { SampledRequestsEnabled: true, CloudWatchMetricsEnabled: true, MetricName: slug(Name).replace(/-/g, "") },
        Rules: [
          { Name: "core", Priority: 0, OverrideAction: { None: {} }, Statement: { ManagedRuleGroupStatement: { VendorName: "AWS", Name: "AWSManagedRulesCommonRuleSet" } }, VisibilityConfig: { SampledRequestsEnabled: true, CloudWatchMetricsEnabled: true, MetricName: "core" } },
          { Name: "rate", Priority: 1, Action: { Block: {} }, Statement: { RateBasedStatement: { Limit: Number(cfg.rateLimit), AggregateKeyType: "IP" } }, VisibilityConfig: { SampledRequestsEnabled: true, CloudWatchMetricsEnabled: true, MetricName: "rate" } },
        ],
      }));
      track(`Web ACL ${Name}`, () => c.waf.send(new WAF.DeleteWebACLCommand({ Name, Scope: scope, Id: r.Summary.Id, LockToken: r.Summary.LockToken })));
      res[n.id] = { kind: "waf", arn: r.Summary.ARN, scope };
      return `${Name}, core rule set and a rate rule`;
    });
  }

  for (const n of phase(["cloudfront"])) {
    const origin = outs(n.id).map((e) => [byId.get(e.target), res[e.target]]).find(([, r]) => r && ["s3", "alb", "apigw"].includes(r.kind));
    if (!origin) {
      model({ nodeId: n.id }, "CreateDistribution", "Connect CloudFront to an S3 bucket, ALB or API to deploy it");
      continue;
    }
    const [, o] = origin;
    const waf = graph.edges.filter((e) => e.target === n.id).map((e) => res[e.source]).find((r) => r?.kind === "waf" && r.scope === "CLOUDFRONT");
    await step({ nodeId: n.id }, "CreateDistribution", async () => {
      const domain = o.kind === "s3" ? `${o.bucket}.s3.${c.region}.amazonaws.com` : o.kind === "alb" ? o.dns.split(":")[0] : new URL(o.url).hostname;
      const Items = [{
        Id: "origin", DomainName: domain,
        ...(o.kind === "s3" ? { S3OriginConfig: { OriginAccessIdentity: "" } } : { CustomOriginConfig: { HTTPPort: 80, HTTPSPort: 443, OriginProtocolPolicy: "https-only" } }),
      }];
      const r = await c.cf.send(new CF.CreateDistributionCommand({
        DistributionConfig: {
          CallerReference: `${stack}-${n.id}`, Comment: n.data.name, Enabled: true, Origins: { Quantity: 1, Items },
          DefaultCacheBehavior: { TargetOriginId: "origin", ViewerProtocolPolicy: "redirect-to-https", CachePolicyId: "658327ea-f89d-4fab-a63d-7e88639e58f6" },
          WebACLId: waf?.arn,
        },
      }));
      track(`CloudFront ${r.Distribution.Id}`, async () => {
        const g = await c.cf.send(new CF.GetDistributionConfigCommand({ Id: r.Distribution.Id }));
        if (g.DistributionConfig.Enabled) await c.cf.send(new CF.UpdateDistributionCommand({ Id: r.Distribution.Id, IfMatch: g.ETag, DistributionConfig: { ...g.DistributionConfig, Enabled: false } }));
        await CF.waitUntilDistributionDeployed({ client: c.cf, maxWaitTime: 120, minDelay: 1, maxDelay: 3 }, { Id: r.Distribution.Id });
        const cur = await c.cf.send(new CF.GetDistributionCommand({ Id: r.Distribution.Id }));
        await c.cf.send(new CF.DeleteDistributionCommand({ Id: r.Distribution.Id, IfMatch: cur.ETag }));
      });
      res[n.id] = { kind: "cloudfront", id: r.Distribution.Id, domain: r.Distribution.DomainName };
      return `${r.Distribution.DomainName} → ${o.kind}${waf ? ", with AWS WAF" : ""}`;
    });
  }

  for (const n of phase(["route53"])) {
    await step({ nodeId: n.id }, "CreateHostedZone", async () => {
      const zone = `${stack}.archboard.test`;
      const z = await c.r53.send(new R53.CreateHostedZoneCommand({ Name: zone, CallerReference: `${stack}-${n.id}` }));
      const HostedZoneId = z.HostedZone.Id.split("/").pop();
      track(`Hosted zone ${zone}`, async () => {
        const rs = await c.r53.send(new R53.ListResourceRecordSetsCommand({ HostedZoneId }));
        const custom = rs.ResourceRecordSets.filter((r) => !["NS", "SOA"].includes(r.Type));
        if (custom.length) await c.r53.send(new R53.ChangeResourceRecordSetsCommand({ HostedZoneId, ChangeBatch: { Changes: custom.map((ResourceRecordSet) => ({ Action: "DELETE", ResourceRecordSet })) } }));
        await c.r53.send(new R53.DeleteHostedZoneCommand({ Id: HostedZoneId }));
      });
      res[n.id] = { kind: "route53", zoneId: HostedZoneId, zone };
      const target = outs(n.id).map((e) => res[e.target]).find((r) => r?.domain || r?.dns);
      if (target) {
        const value = (target.domain ?? target.dns).split(":")[0];
        await c.r53.send(new R53.ChangeResourceRecordSetsCommand({ HostedZoneId, ChangeBatch: { Changes: [{ Action: "UPSERT", ResourceRecordSet: { Name: `www.${zone}`, Type: "CNAME", TTL: 60, ResourceRecords: [{ Value: value }] } }] } }));
        return `${zone}, www → ${value}`;
      }
      return zone;
    });
  }

  // Phase 4: wire every edge the emulator can express.
  const notifications = new Map();
  for (const e of graph.edges) {
    const a = byId.get(e.source);
    const b = byId.get(e.target);
    const ra = res[e.source];
    const rb = res[e.target];
    const target = { edgeId: e.id };
    const pair = `${a.data.service}→${b.data.service}`;
    const label = `${a.data.name} → ${b.data.name}`;
    if (a.data.service === "users" || b.data.service === "cloudwatch") continue;
    if (!ra || !rb) {
      if (["waf", "users", "rdsproxy", "bedrock"].includes(a.data.service) || ["bedrock"].includes(b.data.service)) {
        model(target, label, b.data.service === "bedrock" ? "Bedrock inference is modelled, not emulated" : "Covered by the resource's own configuration");
      } else {
        model(target, label, "Skipped: one side was not created");
      }
      continue;
    }
    switch (pair) {
      case "sns→sqs":
        await step(target, `Subscribe ${label}`, async () => {
          const r = await c.sns.send(new SNS.SubscribeCommand({ TopicArn: ra.arn, Protocol: "sqs", Endpoint: rb.arn, Attributes: { RawMessageDelivery: "true" } }));
          state.edges[e.id] = { kind: "sns-sqs", sub: r.SubscriptionArn };
          return "raw message delivery";
        });
        break;
      case "sns→lambda":
        await step(target, `Subscribe ${label}`, async () => {
          await c.lambda.send(new L.AddPermissionCommand({ FunctionName: rb.name, StatementId: `sns-${slug(a.data.name)}-${e.id.slice(-6)}`, Action: "lambda:InvokeFunction", Principal: "sns.amazonaws.com", SourceArn: ra.arn }));
          await c.sns.send(new SNS.SubscribeCommand({ TopicArn: ra.arn, Protocol: "lambda", Endpoint: rb.arn }));
          state.edges[e.id] = { kind: "sns-lambda" };
          return "with an invoke permission scoped to the topic";
        });
        break;
      case "eventbridge→sqs":
      case "eventbridge→lambda":
      case "eventbridge→sfn":
      case "eventbridge→sns":
        await step(target, `PutRule and PutTargets ${label}`, async () => {
          const Name = `ab-${stack}-${slug(b.data.name)}`.slice(0, 64);
          await c.eb.send(new EB.PutRuleCommand({ Name, EventBusName: ra.name, EventPattern: JSON.stringify({ source: [ra.source] }) }));
          if (b.data.service === "lambda") await c.lambda.send(new L.AddPermissionCommand({ FunctionName: rb.name, StatementId: `events-${slug(Name)}`, Action: "lambda:InvokeFunction", Principal: "events.amazonaws.com" }));
          await c.eb.send(new EB.PutTargetsCommand({ Rule: Name, EventBusName: ra.name, Targets: [{ Id: "1", Arn: rb.arn, ...(b.data.service === "sfn" ? { RoleArn: roles.events } : {}) }] }));
          track(`Rule ${Name}`, async () => {
            await c.eb.send(new EB.RemoveTargetsCommand({ Rule: Name, EventBusName: ra.name, Ids: ["1"] })).catch(() => {});
            await c.eb.send(new EB.DeleteRuleCommand({ Name, EventBusName: ra.name }));
          });
          state.edges[e.id] = { kind: "eb-target" };
          return `rule on source ${ra.source}`;
        });
        break;
      case "s3→sqs":
      case "s3→lambda":
      case "s3→sns": {
        const list = notifications.get(e.source) ?? [];
        list.push({ e, rb, kind: b.data.service });
        notifications.set(e.source, list);
        break;
      }
      case "sqs→lambda":
      case "kinesis→lambda":
        await step(target, `CreateEventSourceMapping ${label}`, async () => {
          const r = await c.lambda.send(new L.CreateEventSourceMappingCommand({
            FunctionName: rb.name, EventSourceArn: ra.arn, BatchSize: a.data.service === "sqs" ? 10 : 100,
            ...(a.data.service === "kinesis" ? { StartingPosition: "LATEST" } : {}),
            ...(a.data.service === "sqs" && !ra.fifo ? { FunctionResponseTypes: ["ReportBatchItemFailures"] } : {}),
          }));
          track(`Event source mapping ${r.UUID}`, () => c.lambda.send(new L.DeleteEventSourceMappingCommand({ UUID: r.UUID })));
          state.edges[e.id] = { kind: "esm", uuid: r.UUID };
          return a.data.service === "sqs" ? "batch 10, partial batch failures on" : "batch 100 from LATEST";
        });
        break;
      case "apigw→lambda":
        await step(target, `Integration and route ${label}`, async () => {
          await c.lambda.send(new L.AddPermissionCommand({ FunctionName: rb.name, StatementId: `apigw-${ra.id}`, Action: "lambda:InvokeFunction", Principal: "apigateway.amazonaws.com", SourceArn: `arn:aws:execute-api:${c.region}:${rb.arn.split(":")[4]}:${ra.id}/*` }));
          const integ = await c.apigw.send(new AG.CreateIntegrationCommand({ ApiId: ra.id, IntegrationType: "AWS_PROXY", IntegrationUri: rb.arn, PayloadFormatVersion: "2.0" }));
          // The busiest Lambda target takes $default; the others get their own path.
          const lambdaEdges = outs(a.id).filter((x) => svc(x.target) === "lambda");
          const primary = lambdaEdges.reduce((best, x) => (x.data.ratio > best.data.ratio ? x : best), lambdaEdges[0]);
          const path = e.id === primary.id ? null : `/${slug(b.data.name)}`;
          const auth = ra.authorizerId ? { AuthorizationType: "JWT", AuthorizerId: ra.authorizerId } : ra.iamAuth ? { AuthorizationType: "AWS_IAM" } : {};
          for (const RouteKey of path ? [`ANY ${path}`, `ANY ${path}/{proxy+}`] : ["$default"]) {
            await c.apigw.send(new AG.CreateRouteCommand({ ApiId: ra.id, RouteKey, Target: `integrations/${integ.IntegrationId}`, ...auth }));
          }
          ra.routes = (ra.routes ?? 0) + 1;
          state.edges[e.id] = { kind: "apigw-lambda", path: path ?? "" };
          const where = path ? `${path} route` : "$default route";
          return ra.authorizerId ? `${where}, JWT required` : ra.iamAuth ? `${where}, SigV4 required` : `${where}, no authorizer`;
        });
        break;
      case "alb→lambda":
      case "alb→ec2":
      case "alb→ecs":
        await step(target, `Target group and listener ${label}`, async () => {
          const TargetType = b.data.service === "lambda" ? "lambda" : b.data.service === "ecs" ? "ip" : "instance";
          const tgName = `ab-${stack}-${slug(b.data.name)}`.slice(0, 32).replace(/-+$/, "");
          const tg = (await c.elb.send(new ELB.CreateTargetGroupCommand({
            Name: tgName, TargetType, ...(TargetType === "lambda" ? {} : { Protocol: "HTTP", Port: 80, VpcId: net.vpc, HealthCheckPath: "/" }),
          }))).TargetGroups[0];
          track(`Target group ${tgName}`, () => c.elb.send(new ELB.DeleteTargetGroupCommand({ TargetGroupArn: tg.TargetGroupArn })));
          if (TargetType === "lambda") {
            await c.lambda.send(new L.AddPermissionCommand({ FunctionName: rb.name, StatementId: `elb-${slug(tgName)}`, Action: "lambda:InvokeFunction", Principal: "elasticloadbalancing.amazonaws.com", SourceArn: tg.TargetGroupArn }));
            await c.elb.send(new ELB.RegisterTargetsCommand({ TargetGroupArn: tg.TargetGroupArn, Targets: [{ Id: rb.arn }] }));
          } else if (TargetType === "instance") {
            await c.elb.send(new ELB.RegisterTargetsCommand({ TargetGroupArn: tg.TargetGroupArn, Targets: rb.instances.map((Id) => ({ Id, Port: 80 })) }));
          }
          let route = "default action";
          if (!ra.listener) {
            const l = await c.elb.send(new ELB.CreateListenerCommand({ LoadBalancerArn: ra.arn, Protocol: "HTTP", Port: 80, DefaultActions: [{ Type: "forward", TargetGroupArn: tg.TargetGroupArn }] }));
            ra.listener = l.Listeners[0].ListenerArn;
            ra.rules = 0;
            track(`Listener on ${ra.name}`, () => c.elb.send(new ELB.DeleteListenerCommand({ ListenerArn: ra.listener })));
          } else {
            ra.rules += 1;
            route = `/${slug(b.data.name)}/*`;
            await c.elb.send(new ELB.CreateRuleCommand({ ListenerArn: ra.listener, Priority: ra.rules * 10, Conditions: [{ Field: "path-pattern", Values: [route] }], Actions: [{ Type: "forward", TargetGroupArn: tg.TargetGroupArn }] }));
          }
          state.edges[e.id] = { kind: "alb-target", tg: tg.TargetGroupArn, ecs: b.data.service === "ecs" };
          if (b.data.service === "ecs" && rb.cluster) {
            await c.ecs.send(new ECS.CreateServiceCommand({
              cluster: rb.cluster, serviceName: "app", taskDefinition: rb.taskDef, desiredCount: Number(b.data.config.tasks), launchType: "FARGATE",
              networkConfiguration: { awsvpcConfiguration: { subnets: net.subnets.slice(0, Number(b.data.config.azs)), securityGroups: [net.sg], assignPublicIp: "DISABLED" } },
              loadBalancers: [{ targetGroupArn: tg.TargetGroupArn, containerName: "app", containerPort: 80 }],
            }));
            return `HTTP :80 ${route} → ${TargetType} targets, ECS service with ${b.data.config.tasks} tasks`;
          }
          return `HTTP :80 ${route} → ${TargetType} targets`;
        });
        break;
      case "lambda→lambda":
      case "lambda→dynamodb":
      case "lambda→s3":
      case "lambda→sqs":
      case "lambda→sns":
      case "lambda→eventbridge":
      case "lambda→kinesis":
      case "lambda→sfn":
      case "lambda→rds":
      case "lambda→rdsproxy":
      case "lambda→elasticache":
        emit({ type: "step", ...target, action: label, status: "ok", ms: 0, detail: "target passed to the function as an environment variable" });
        ok++;
        state.edges[e.id] = { kind: "env" };
        break;
      case "agentcore-gateway→lambda":
        await step(target, `CreateGatewayTarget ${label}`, async () => {
          const toolName = slug(b.data.name).replace(/-/g, "_").slice(0, 40) || "invoke";
          const tname = slug(b.data.name).slice(0, 40) || "tool";
          const t = await c.ac.send(new AC.CreateGatewayTargetCommand({
            gatewayIdentifier: ra.id, name: tname,
            targetConfiguration: { mcp: { lambda: { lambdaArn: rb.arn, toolSchema: { inlinePayload: [{ name: toolName, description: `Calls ${b.data.name}`, inputSchema: { type: "object", properties: { input: { type: "string" } } } }] } } } },
            credentialProviderConfigurations: [{ credentialProviderType: "GATEWAY_IAM_ROLE" }],
          }));
          await waitStatus(async () => (await c.ac.send(new AC.GetGatewayTargetCommand({ gatewayIdentifier: ra.id, targetId: t.targetId }))).status);
          ra.tools.push({ edgeId: e.id, tool: `${tname}___${toolName}`, fn: rb.name });
          state.edges[e.id] = { kind: "mcp-tool", tool: `${tname}___${toolName}` };
          return `MCP tool ${tname}___${toolName}, called with the gateway's role`;
        });
        break;
      case "agentcore-runtime→agentcore-gateway":
      case "agentcore-runtime→agentcore-memory":
      case "agentcore-runtime→agentcore-identity":
      case "agentcore-runtime→agentcore-code":
      case "agentcore-runtime→agentcore-browser":
      case "agentcore-runtime→lambda":
      case "agentcore-runtime→dynamodb":
      case "agentcore-runtime→s3":
      case "agentcore-runtime→sqs":
      case "agentcore-runtime→sns":
      case "agentcore-runtime→eventbridge":
        emit({ type: "step", ...target, action: label, status: "ok", ms: 0, detail: "target passed to the agent as an environment variable" });
        ok++;
        state.edges[e.id] = { kind: "env" };
        break;
      case "sfn→lambda":
      case "rdsproxy→rds":
      case "route53→cloudfront":
      case "route53→alb":
      case "cloudfront→s3":
      case "cloudfront→alb":
      case "cloudfront→apigw":
      case "elasticache→rds":
        emit({ type: "step", ...target, action: label, status: "ok", ms: 0, detail: "wired when the resource was created" });
        ok++;
        state.edges[e.id] = { kind: "config" };
        break;
      case "firehose→s3":
        emit({ type: "step", ...target, action: label, status: "ok", ms: 0, detail: "delivery destination set on the stream" });
        ok++;
        state.edges[e.id] = { kind: "config" };
        break;
      case "msk→lambda":
        await step(target, `CreateEventSourceMapping ${label}`, async () => {
          const r = await c.lambda.send(new L.CreateEventSourceMappingCommand({ FunctionName: rb.name, EventSourceArn: ra.arn, Topics: ["archboard"], StartingPosition: "LATEST", BatchSize: 100 }));
          track(`Event source mapping ${r.UUID}`, () => c.lambda.send(new L.DeleteEventSourceMappingCommand({ UUID: r.UUID })));
          state.edges[e.id] = { kind: "esm", uuid: r.UUID };
          return "topic archboard, batch 100 from LATEST";
        });
        break;
      case "appsync→lambda":
      case "appsync→dynamodb":
        await step(target, `CreateDataSource ${label}`, async () => {
          const dsName = slug(b.data.name).replace(/-/g, "_").slice(0, 60) || "ds";
          const lambdaDs = b.data.service === "lambda";
          await c.appsync.send(new AS.CreateDataSourceCommand({
            apiId: ra.id, name: dsName, type: lambdaDs ? "AWS_LAMBDA" : "AMAZON_DYNAMODB", serviceRoleArn: roles.appsync,
            ...(lambdaDs ? { lambdaConfig: { lambdaFunctionArn: rb.arn } } : { dynamodbConfig: { tableName: rb.name, awsRegion: c.region } }),
          }));
          state.edges[e.id] = { kind: "config" };
          return `${lambdaDs ? "Lambda" : "DynamoDB"} data source ${dsName}`;
        });
        break;
      case "waf→alb":
        await step(target, `AssociateWebACL ${label}`, async () => {
          await c.waf.send(new WAF.AssociateWebACLCommand({ WebACLArn: ra.arn, ResourceArn: rb.arn }));
          track(`WAF association on ${rb.name}`, () => c.waf.send(new WAF.DisassociateWebACLCommand({ ResourceArn: rb.arn })));
          state.edges[e.id] = { kind: "config" };
          return "regional web ACL on the load balancer";
        });
        break;
      case "waf→cloudfront":
        emit({ type: "step", ...target, action: label, status: rb ? "ok" : "fail", ms: 0, detail: "web ACL set on the distribution" });
        ok++;
        state.edges[e.id] = { kind: "config" };
        break;
      case "waf→apigw":
        model(target, label, "AWS WAF protects REST APIs, not HTTP APIs. Put CloudFront with WAF in front, or use a REST API");
        break;
      case "ec2→elasticache":
      case "ec2→rds":
      case "ec2→rdsproxy":
      case "ecs→elasticache":
      case "ecs→rds":
      case "ecs→rdsproxy":
        emit({ type: "step", ...target, action: label, status: "ok", ms: 0, detail: "same VPC and security group" });
        ok++;
        state.edges[e.id] = { kind: "config" };
        break;
      default:
        if (["lambda", "agentcore-runtime"].includes(a.data.service)) {
          emit({ type: "step", ...target, action: label, status: "ok", ms: 0, detail: "target passed to the code as an environment variable" });
          ok++;
          state.edges[e.id] = { kind: "env" };
        } else if (["ec2", "ecs", "eks"].includes(a.data.service) || a.data.service === "nat" || b.data.service === "nat") {
          emit({ type: "step", ...target, action: label, status: "ok", ms: 0, detail: "reached over the stack's VPC and security group" });
          ok++;
          state.edges[e.id] = { kind: "config" };
        } else {
          model(target, label, `No emulator wiring for ${pair}; the simulation still models it`);
        }
    }
  }

  for (const [bucketNode, list] of notifications) {
    const bucket = res[bucketNode].bucket;
    await step({ edgeId: list[0].e.id }, `PutBucketNotificationConfiguration on ${bucket}`, async () => {
      const cfg = { QueueConfigurations: [], LambdaFunctionConfigurations: [], TopicConfigurations: [] };
      for (const { rb, kind } of list) {
        if (kind === "sqs") cfg.QueueConfigurations.push({ QueueArn: rb.arn, Events: ["s3:ObjectCreated:*"] });
        if (kind === "sns") cfg.TopicConfigurations.push({ TopicArn: rb.arn, Events: ["s3:ObjectCreated:*"] });
        if (kind === "lambda") {
          await c.lambda.send(new L.AddPermissionCommand({ FunctionName: rb.name, StatementId: `s3-${slug(bucket)}`.slice(0, 100), Action: "lambda:InvokeFunction", Principal: "s3.amazonaws.com", SourceArn: `arn:aws:s3:::${bucket}` }));
          cfg.LambdaFunctionConfigurations.push({ LambdaFunctionArn: rb.arn, Events: ["s3:ObjectCreated:*"] });
        }
      }
      await c.s3.send(new S3.PutBucketNotificationConfigurationCommand({ Bucket: bucket, NotificationConfiguration: cfg }));
      for (const { e } of list) state.edges[e.id] = { kind: "s3-notify" };
      return `${list.length} destination${list.length > 1 ? "s" : ""} on ObjectCreated`;
    });
    for (const { e } of list.slice(1)) emit({ type: "step", edgeId: e.id, action: "Bucket notification", status: "ok", ms: 0, detail: "included in the bucket's notification configuration" });
  }

  // Phase 5: observability.
  // IoT Core: one topic rule per IoT Core node, with an action for every service it connects to.
  for (const n of phase(["iot-core"])) {
    const targets = outs(n.id).map((e) => ({ e, r: res[e.target] })).filter((x) => x.r);
    const actions = [];
    const names = [];
    for (const { r } of targets) {
      if (r.kind === "kinesis") actions.push({ kinesis: { streamName: r.name, roleArn: roles.iot, partitionKey: "${topic(3)}" } });
      else if (r.kind === "firehose") actions.push({ firehose: { deliveryStreamName: r.name, roleArn: roles.iot, separator: "\n" } });
      else if (r.kind === "sqs") actions.push({ sqs: { queueUrl: r.url, roleArn: roles.iot } });
      else if (r.kind === "sns") actions.push({ sns: { targetArn: r.arn, roleArn: roles.iot, messageFormat: "RAW" } });
      else if (r.kind === "dynamodb") actions.push({ dynamoDBv2: { roleArn: roles.iot, putItem: { tableName: r.name } } });
      else if (r.kind === "s3") actions.push({ s3: { bucketName: r.bucket, key: "iot/${topic(3)}/${timestamp()}.json", roleArn: roles.iot } });
      else if (r.kind === "lambda") actions.push({ lambda: { functionArn: r.arn } });
      else continue;
      names.push(r.name ?? r.bucket ?? r.kind);
    }
    if (!actions.length) {
      model({ nodeId: n.id }, "CreateTopicRule", "Connect IoT Core to Kinesis, Firehose, SQS, SNS, DynamoDB, S3 or Lambda to deploy its rule");
      continue;
    }
    await step({ nodeId: n.id }, "CreateTopicRule", async () => {
      if (!roles.iot) throw new Error("No IAM role for IoT Core");
      for (const { r } of targets) {
        if (r.kind !== "lambda") continue;
        await c.lambda.send(new L.AddPermissionCommand({ FunctionName: r.name, StatementId: `iot-${stack}`, Action: "lambda:InvokeFunction", Principal: "iot.amazonaws.com", SourceAccount: undefined }));
      }
      const ruleName = `ab_${stack}_${slug(n.data.name).replace(/-/g, "_")}`.slice(0, 128);
      const topic = `ab/${stack}/telemetry`;
      await c.iot.send(new IOT.CreateTopicRuleCommand({ ruleName, topicRulePayload: { sql: `SELECT *, topic(3) AS device FROM '${topic}/+'`, awsIotSqlVersion: "2016-03-23", ruleDisabled: false, actions } }));
      track(`IoT topic rule ${ruleName}`, () => c.iot.send(new IOT.DeleteTopicRuleCommand({ ruleName })));
      res[n.id] = { kind: "iot-core", rule: ruleName, topic };
      return `${ruleName}: ${topic}/+ → ${names.join(", ")}`;
    });
  }

  for (const n of phase(["cloudwatch"])) {
    await step({ nodeId: n.id }, "PutMetricAlarm and PutDashboard", async () => {
      const alarms = [];
      for (const m of graph.nodes) {
        const r = res[m.id];
        if (!r) continue;
        if (r.kind === "sqs") alarms.push({ ns: "AWS/SQS", metric: "ApproximateAgeOfOldestMessage", dim: { Name: "QueueName", Value: r.name }, stat: "Maximum", thr: 300 });
        if (r.kind === "lambda") alarms.push({ ns: "AWS/Lambda", metric: "Errors", dim: { Name: "FunctionName", Value: r.name }, stat: "Sum", thr: 5 }, { ns: "AWS/Lambda", metric: "Throttles", dim: { Name: "FunctionName", Value: r.name }, stat: "Sum", thr: 1 });
        if (r.kind === "apigw") alarms.push({ ns: "AWS/ApiGateway", metric: "5xx", dim: { Name: "ApiId", Value: r.id }, stat: "Sum", thr: 10 });
        if (r.kind === "dynamodb") alarms.push({ ns: "AWS/DynamoDB", metric: "ThrottledRequests", dim: { Name: "TableName", Value: r.name }, stat: "Sum", thr: 1 });
        if (r.kind === "kinesis") alarms.push({ ns: "AWS/Kinesis", metric: "GetRecords.IteratorAgeMilliseconds", dim: { Name: "StreamName", Value: r.name }, stat: "Maximum", thr: 60000 });
      }
      const max = Number(n.data.config.alarms);
      const made = [];
      for (const a of alarms.slice(0, max)) {
        const AlarmName = `ab-${stack}-${a.metric}-${a.dim.Value}`.slice(0, 255);
        await c.cw.send(new CW.PutMetricAlarmCommand({ AlarmName, Namespace: a.ns, MetricName: a.metric, Dimensions: [a.dim], Statistic: a.stat, Period: 60, EvaluationPeriods: 3, DatapointsToAlarm: 2, Threshold: a.thr, ComparisonOperator: "GreaterThanThreshold", TreatMissingData: "notBreaching" }));
        made.push(AlarmName);
      }
      const DashboardName = `ab-${stack}`;
      await c.cw.send(new CW.PutDashboardCommand({ DashboardName, DashboardBody: JSON.stringify({ widgets: alarms.slice(0, 12).map((a, i) => ({ type: "metric", x: (i % 3) * 8, y: Math.floor(i / 3) * 6, width: 8, height: 6, properties: { title: `${a.metric} ${a.dim.Value}`, metrics: [[a.ns, a.metric, a.dim.Name, a.dim.Value]], stat: a.stat, period: 60, region: c.region } })) }) }));
      track(`Alarms and dashboard for ${stack}`, async () => {
        if (made.length) await c.cw.send(new CW.DeleteAlarmsCommand({ AlarmNames: made }));
        await c.cw.send(new CW.DeleteDashboardsCommand({ DashboardNames: [DashboardName] }));
      });
      res[n.id] = { kind: "cloudwatch", alarms: made, dashboard: DashboardName };
      return `${made.length} alarm${made.length === 1 ? "" : "s"} and a dashboard`;
    });
  }

  for (const n of graph.nodes) {
    if (res[n.id] || ["users"].includes(n.data.service)) continue;
    if (n.data.service === "bedrock") model({ nodeId: n.id }, "Bedrock", "Model inference is simulated from your quota and latency settings, not emulated");
  }

  emit({ type: "done", stack, ok, failed, modelled, resources: state.created.length });
  return state;
}

export async function trace(emu, stackId, emit) {
  const state = stacks.get(stackId);
  if (!state) throw new Error(`No stack ${stackId}; deploy first`);
  const c = clients(emu);
  const { graph, nodes: res, edges: wired } = state;
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const outs = (id) => graph.edges.filter((e) => e.source === id);
  const tag = `trace-${Date.now().toString(36)}`;
  let pass = 0;
  let fail = 0;
  let warn = 0;

  emit({ type: "start", stack: stackId });
  async function probe(target, label, fn) {
    const t0 = Date.now();
    emit({ type: "probe", ...target, label, status: "run" });
    try {
      const r = await fn();
      const good = r?.ok !== false;
      const status = !good ? "fail" : r?.warn ? "warn" : "pass";
      if (status === "fail") fail++;
      else if (status === "warn") warn++;
      else pass++;
      emit({ type: "probe", ...target, label, status, ms: Date.now() - t0, detail: r?.detail ?? "" });
    } catch (e) {
      fail++;
      const err = errText(e);
      emit({ type: "probe", ...target, label, status: "fail", ms: Date.now() - t0, detail: `${err.code}: ${err.message}` });
    }
  }

  const consumers = (id) => outs(id).filter((e) => wired[e.id]?.kind === "esm");
  const queueDepth = async (url) => {
    const a = (await c.sqs.send(new SQS.GetQueueAttributesCommand({ QueueUrl: url, AttributeNames: ["ApproximateNumberOfMessages", "ApproximateNumberOfMessagesNotVisible"] }))).Attributes;
    return Number(a.ApproximateNumberOfMessages) + Number(a.ApproximateNumberOfMessagesNotVisible);
  };
  /** Wait for a marker message on a queue (no consumer) or for the consumer to drain it. */
  async function observeQueue(qRes, qNode, marker) {
    const hasConsumer = consumers(qNode.id).length > 0;
    for (let i = 0; i < 10; i++) {
      if (hasConsumer) {
        if ((await queueDepth(qRes.url)) === 0 && i > 0) return { ok: true, detail: `delivered and consumed by ${byId.get(consumers(qNode.id)[0].target).data.name}` };
        await sleep(700);
      } else {
        const r = await c.sqs.send(new SQS.ReceiveMessageCommand({ QueueUrl: qRes.url, WaitTimeSeconds: 1, MaxNumberOfMessages: 10 }));
        const hit = (r.Messages ?? []).find((m) => m.Body.includes(marker));
        for (const m of r.Messages ?? []) await c.sqs.send(new SQS.DeleteMessageCommand({ QueueUrl: qRes.url, ReceiptHandle: m.ReceiptHandle }));
        if (hit) return { ok: true, detail: `message arrived in ${qRes.name}` };
      }
    }
    return { ok: false, detail: hasConsumer ? "message still in the queue after 7 s" : "no message arrived within 10 s" };
  }

  for (const n of graph.nodes) {
    const r = res[n.id];
    if (!r) continue;
    const t = { nodeId: n.id };
    switch (r.kind) {
      case "s3":
        await probe(t, "PutObject then GetObject", async () => {
          await c.s3.send(new S3.PutObjectCommand({ Bucket: r.bucket, Key: `${tag}.json`, Body: JSON.stringify({ tag }), ContentType: "application/json" }));
          const g = await c.s3.send(new S3.GetObjectCommand({ Bucket: r.bucket, Key: `${tag}.json` }));
          const body = await g.Body.transformToString();
          return { ok: body.includes(tag), detail: "object written and read back" };
        });
        for (const e of outs(n.id).filter((x) => wired[x.id]?.kind === "s3-notify")) {
          const qn = byId.get(e.target);
          if (res[e.target]?.kind === "sqs")
            await probe({ edgeId: e.id }, "ObjectCreated event", () => observeQueue(res[e.target], qn, tag));
          else emit({ type: "probe", edgeId: e.id, label: "ObjectCreated event", status: "pass", ms: 0, detail: "notification configured" });
        }
        break;
      case "dynamodb":
        await probe(t, "PutItem, GetItem, DeleteItem", async () => {
          const Key = { pk: { S: tag }, sk: { S: "probe" } };
          await c.ddb.send(new DDB.PutItemCommand({ TableName: r.name, Item: { ...Key, at: { S: new Date().toISOString() } }, ConditionExpression: "attribute_not_exists(pk)" }));
          const g = await c.ddb.send(new DDB.GetItemCommand({ TableName: r.name, Key, ConsistentRead: true }));
          await c.ddb.send(new DDB.DeleteItemCommand({ TableName: r.name, Key }));
          return { ok: Boolean(g.Item), detail: "conditional write, consistent read and delete" };
        });
        break;
      case "sqs":
        if (!graph.edges.some((e) => e.target === n.id && wired[e.id])) {
          await probe(t, "SendMessage", async () => {
            await c.sqs.send(new SQS.SendMessageCommand({ QueueUrl: r.url, MessageBody: JSON.stringify({ tag }), ...(r.fifo ? { MessageGroupId: "trace", MessageDeduplicationId: tag } : {}) }));
            return observeQueue(r, n, tag);
          });
          for (const e of consumers(n.id)) emit({ type: "probe", edgeId: e.id, label: "Event source mapping", status: "pass", ms: 0, detail: "covered by the queue probe" });
        } else {
          await probe(t, "GetQueueAttributes", async () => ({ detail: `${await queueDepth(r.url)} messages in flight${r.dlqArn ? ", DLQ attached" : ""}` }));
        }
        break;
      case "sns": {
        await probe(t, "Publish", async () => {
          const p = await c.sns.send(new SNS.PublishCommand({ TopicArn: r.arn, Message: JSON.stringify({ tag }), ...(r.fifo ? { MessageGroupId: "trace", MessageDeduplicationId: tag } : {}) }));
          return { detail: `message ${p.MessageId.slice(0, 8)}` };
        });
        for (const e of outs(n.id)) {
          const tn = byId.get(e.target);
          if (wired[e.id]?.kind === "sns-sqs") {
            await probe({ edgeId: e.id }, `Fan-out to ${tn.data.name}`, () => observeQueue(res[e.target], tn, tag));
            for (const ce of consumers(tn.id)) emit({ type: "probe", edgeId: ce.id, label: "Event source mapping", status: "pass", ms: 0, detail: "consumed the fanned-out message" });
          }
        }
        break;
      }
      case "eventbridge": {
        await probe(t, "PutEvents", async () => {
          const p = await c.eb.send(new EB.PutEventsCommand({ Entries: [{ EventBusName: r.name, Source: r.source, DetailType: "archboard.trace", Detail: JSON.stringify({ tag }) }] }));
          return { ok: p.FailedEntryCount === 0, detail: p.FailedEntryCount ? p.Entries[0].ErrorMessage : "1 event accepted" };
        });
        for (const e of outs(n.id)) {
          const tn = byId.get(e.target);
          if (wired[e.id]?.kind !== "eb-target") continue;
          if (res[e.target]?.kind === "sqs") {
            await probe({ edgeId: e.id }, `Rule → ${tn.data.name}`, () => observeQueue(res[e.target], tn, tag));
            for (const ce of consumers(tn.id)) emit({ type: "probe", edgeId: ce.id, label: "Event source mapping", status: "pass", ms: 0, detail: "consumed the routed event" });
          } else emit({ type: "probe", edgeId: e.id, label: `Rule → ${tn.data.name}`, status: "pass", ms: 0, detail: "target attached" });
        }
        break;
      }
      case "kinesis":
        await probe(t, "PutRecord", async () => {
          const p = await c.kinesis.send(new K.PutRecordCommand({ StreamName: r.name, PartitionKey: tag, Data: Buffer.from(JSON.stringify({ tag })) }));
          return { detail: `${p.ShardId}, sequence ${p.SequenceNumber.slice(-6)}` };
        });
        for (const e of outs(n.id).filter((x) => wired[x.id]?.kind === "esm"))
          await probe({ edgeId: e.id }, "Event source mapping", async () => {
            const m = await c.lambda.send(new L.GetEventSourceMappingCommand({ UUID: wired[e.id].uuid }));
            return { ok: ["Enabled", "Creating", "Enabling"].includes(m.State), detail: `mapping ${m.State}` };
          });
        break;
      case "lambda":
        await probe(t, "Invoke", async () => {
          const out = await c.lambda.send(new L.InvokeCommand({ FunctionName: r.name, Payload: Buffer.from(JSON.stringify({ archboardTrace: tag })) }));
          const body = Buffer.from(out.Payload ?? []).toString();
          if (out.FunctionError) return { ok: false, detail: `${out.FunctionError}: ${body.slice(0, 160)}` };
          let targets = [];
          try { targets = JSON.parse(body).targets ?? []; } catch {}
          return { detail: `200 in the function runtime${targets.length ? `, sees ${targets.length} target${targets.length > 1 ? "s" : ""}` : ""}` };
        });
        for (const e of outs(n.id).filter((x) => wired[x.id]?.kind === "env"))
          emit({ type: "probe", edgeId: e.id, label: "Environment", status: "pass", ms: 0, detail: "target name in the function's environment" });
        break;
      case "apigw": {
        await probe(t, "HTTPS request without credentials", async () => {
          if (!r.routes) return { warn: true, detail: "no Lambda routes on this API (its other integrations are modelled), so there is nothing to call" };
          const g = await fetchUrl(`${r.url}/`, emu.ca);
          const guarded = Boolean(r.authorizerId || r.iamAuth);
          if (guarded) return { ok: g.status === 401 || g.status === 403, detail: `${g.status}: the authorizer ${g.status === 401 || g.status === 403 ? "rejected" : "did not reject"} an anonymous call` };
          return { ok: g.status >= 200 && g.status < 300, detail: `${g.status} ${g.body.slice(0, 80)}` };
        });
        for (const e of outs(n.id).filter((x) => wired[x.id]?.kind === "apigw-lambda")) {
          if (r.authorizerId || r.iamAuth) {
            emit({ type: "probe", edgeId: e.id, label: "Proxy integration", status: "pass", ms: 0, detail: "behind the authorizer; the function probe covers the handler" });
          } else {
            await probe({ edgeId: e.id }, "Proxy integration", async () => {
              const g = await fetchUrl(`${r.url}${wired[e.id]?.path ?? ""}/trace`, emu.ca);
              return { ok: g.status === 200 && g.body.includes(res[e.target].name), detail: `${g.status} from ${res[e.target].name}` };
            });
          }
        }
        break;
      }
      case "alb":
        await probe(t, "HTTP GET on the load balancer", async () => {
          const g = await fetchUrl(`http://${r.dns}/`, undefined, 6000);
          if (g.status === 502 || g.status === 503) return { warn: true, detail: `${g.status}: the listener answers, but no target is healthy. Emulated instances run no application` };
          return { ok: g.status > 0 && g.status < 500, detail: g.status ? `${g.status} ${g.body.slice(0, 60)}` : `no response (${g.body})` };
        });
        for (const e of outs(n.id).filter((x) => wired[x.id]?.kind === "alb-target"))
          await probe({ edgeId: e.id }, "Target health", async () => {
            const h = await c.elb.send(new ELB.DescribeTargetHealthCommand({ TargetGroupArn: wired[e.id].tg }));
            const states = (h.TargetHealthDescriptions ?? []).map((d) => d.TargetHealth?.State);
            const healthy = states.filter((s) => s === "healthy").length;
            if (!states.length && wired[e.id].ecs) return { warn: true, detail: "no task registered yet; the emulator does not run containers" };
            return { ok: states.length > 0, warn: states.length > 0 && healthy === 0, detail: states.length ? `${healthy} of ${states.length} healthy (${[...new Set(states)].join(", ")})` : "no registered targets" };
          });
        break;
      case "sfn":
        await probe(t, "StartExecution", async () => {
          if (r.express) {
            const x = await c.sfn.send(new SFN.StartSyncExecutionCommand({ stateMachineArn: r.arn, input: JSON.stringify({ tag }) }));
            return { ok: x.status === "SUCCEEDED", detail: `${x.status}${x.error ? `: ${x.error} ${x.cause ?? ""}` : ""}` };
          }
          const x = await c.sfn.send(new SFN.StartExecutionCommand({ stateMachineArn: r.arn, input: JSON.stringify({ tag }) }));
          for (let i = 0; i < 12; i++) {
            await sleep(500);
            const d = await c.sfn.send(new SFN.DescribeExecutionCommand({ executionArn: x.executionArn }));
            if (d.status !== "RUNNING") return { ok: d.status === "SUCCEEDED", detail: `${d.status}${d.error ? `: ${d.error} ${(d.cause ?? "").slice(0, 120)}` : ""}` };
          }
          return { ok: false, detail: "still RUNNING after 6 s" };
        });
        for (const e of outs(n.id)) emit({ type: "probe", edgeId: e.id, label: "Task state", status: "pass", ms: 0, detail: "exercised by the execution" });
        break;
      case "rds":
        await probe(t, "DescribeDBInstances", async () => {
          const d = await c.rds.send(new RDS.DescribeDBInstancesCommand({ DBInstanceIdentifier: r.instances[0] }));
          const i = d.DBInstances[0];
          return { ok: !["failed", "incompatible-parameters"].includes(i.DBInstanceStatus), detail: `${i.DBInstanceStatus}${i.MultiAZ ? ", Multi-AZ" : ""}${i.StorageEncrypted ? ", encrypted" : ""}` };
        });
        break;
      case "rdsproxy":
        await probe(t, "DescribeDBProxyTargets", async () => {
          const d = await c.rds.send(new RDS.DescribeDBProxyTargetsCommand({ DBProxyName: r.name }));
          return { detail: `${d.Targets?.length ?? 0} target${d.Targets?.length === 1 ? "" : "s"} registered` };
        });
        break;
      case "elasticache":
        await probe(t, "DescribeReplicationGroups", async () => {
          const d = await c.ec.send(new EC.DescribeReplicationGroupsCommand({ ReplicationGroupId: r.id }));
          const g = d.ReplicationGroups[0];
          return { detail: `${g.Status}, failover ${g.AutomaticFailover}` };
        });
        break;
      case "ec2":
        await probe(t, "DescribeInstances", async () => {
          const d = await c.ec2.send(new EC2.DescribeInstancesCommand({ InstanceIds: r.instances }));
          const all = d.Reservations.flatMap((x) => x.Instances);
          const zones = new Set(all.map((i) => i.Placement?.AvailabilityZone));
          return { detail: `${all.filter((i) => i.State?.Name === "running").length} of ${all.length} running in ${zones.size} AZ${zones.size > 1 ? "s" : ""}` };
        });
        break;
      case "ecs":
        await probe(t, "DescribeClusters", async () => {
          const d = await c.ecs.send(new ECS.DescribeClustersCommand({ clusters: [r.cluster] }));
          const cl = d.clusters[0];
          return { ok: cl?.status === "ACTIVE", detail: `${cl?.status}, ${cl?.activeServicesCount ?? 0} service` };
        });
        break;
      case "cognito":
        await probe(t, "DescribeUserPool", async () => {
          const d = await c.cognito.send(new COG.DescribeUserPoolCommand({ UserPoolId: r.poolId }));
          return { detail: `MFA ${d.UserPool.MfaConfiguration?.toLowerCase()}` };
        });
        break;
      case "cloudfront":
        await probe(t, "GetDistribution", async () => {
          const d = await c.cf.send(new CF.GetDistributionCommand({ Id: r.id }));
          return { detail: `${d.Distribution.Status}, ${d.Distribution.DomainName}` };
        });
        break;
      case "waf":
        emit({ type: "probe", ...t, label: "Web ACL", status: "pass", ms: 0, detail: "created; rules are not evaluated by the emulator" });
        break;
      case "route53":
        await probe(t, "ListResourceRecordSets", async () => {
          const d = await c.r53.send(new R53.ListResourceRecordSetsCommand({ HostedZoneId: r.zoneId }));
          return { detail: `${d.ResourceRecordSets.length} records in ${r.zone}` };
        });
        break;
      case "secrets":
        await probe(t, "GetSecretValue", async () => {
          const v = await c.sm.send(new SM.GetSecretValueCommand({ SecretId: r.arn }));
          return { detail: `version ${v.VersionId?.slice(0, 8)} readable` };
        });
        break;
      case "kms":
        await probe(t, r.spec === "symmetric" ? "Encrypt then Decrypt" : "Sign then Verify", async () => {
          if (r.spec === "symmetric") {
            const enc = await c.kms.send(new KMS.EncryptCommand({ KeyId: r.id, Plaintext: Buffer.from(tag) }));
            const dec = await c.kms.send(new KMS.DecryptCommand({ CiphertextBlob: enc.CiphertextBlob }));
            return { ok: Buffer.from(dec.Plaintext).toString() === tag, detail: "round trip matched" };
          }
          const alg = r.spec === "rsa" ? "RSASSA_PSS_SHA_256" : "ECDSA_SHA_256";
          const sig = await c.kms.send(new KMS.SignCommand({ KeyId: r.id, Message: Buffer.from(tag), SigningAlgorithm: alg }));
          const v = await c.kms.send(new KMS.VerifyCommand({ KeyId: r.id, Message: Buffer.from(tag), Signature: sig.Signature, SigningAlgorithm: alg }));
          return { ok: v.SignatureValid, detail: `${alg} signature verified` };
        });
        break;
      case "iot-core":
        await probe(t, "Publish (MQTT over HTTPS)", async () => {
          await c.iotData.send(new IOTD.PublishCommand({ topic: `${r.topic}/trace-device`, qos: 1, payload: Buffer.from(JSON.stringify({ tag, temperature: 21.5 })) }));
          return { detail: `published to ${r.topic}/trace-device; rule ${r.rule} routes it` };
        });
        break;
      case "firehose":
        await probe(t, "PutRecordBatch", async () => {
          const p = await c.fh.send(new FH.PutRecordBatchCommand({ DeliveryStreamName: r.name, Records: [1, 2, 3].map((i) => ({ Data: Buffer.from(JSON.stringify({ tag, i }) + "\n") })) }));
          return { ok: p.FailedPutCount === 0, detail: `3 records accepted; delivery follows the buffer interval` };
        });
        break;
      case "aoss":
        await probe(t, "BatchGetCollection", async () => {
          const d = await c.oss.send(new OSS.BatchGetCollectionCommand({ ids: [r.id] }));
          const col = d.collectionDetails?.[0];
          return { ok: Boolean(col) && col.status !== "FAILED", detail: `${col?.status}, ${col?.type}` };
        });
        break;
      case "dsql":
        await probe(t, "GetCluster", async () => {
          const d = await c.dsql.send(new DSQL.GetClusterCommand({ identifier: r.id }));
          return { ok: d.status !== "FAILED", detail: d.status };
        });
        break;
      case "ses":
        await probe(t, "SendEmail", async () => {
          try {
            const m = await c.ses.send(new SES.SendEmailCommand({ FromEmailAddress: `trace@${r.identity}`, Destination: { ToAddresses: [`check@${r.identity}`] }, Content: { Simple: { Subject: { Data: "Archboard trace" }, Body: { Text: { Data: tag } } } } }));
            return { detail: `message ${m.MessageId?.slice(0, 10)}` };
          } catch (e) {
            if (e.name === "MessageRejected") return { warn: true, detail: "rejected: the sender domain is not verified yet, and a sandbox account only mails verified addresses" };
            throw e;
          }
        });
        break;
      case "appsync":
        await probe(t, "GraphQL request without credentials", async () => {
          if (!r.url) return { warn: true, detail: "the API has no GraphQL endpoint" };
          const g = await new Promise((resolve) => {
            const u = new URL(r.url);
            const q = httpsRequest({ hostname: u.hostname, port: u.port, path: u.pathname, method: "POST", headers: { "content-type": "application/json" }, ca: emu.ca, timeout: 6000 }, (x) => { let d = ""; x.on("data", (ch) => (d += ch)); x.on("end", () => resolve({ status: x.statusCode, body: d })); });
            q.on("error", (e2) => resolve({ status: 0, body: e2.message }));
            q.write(JSON.stringify({ query: "{ __typename }" }));
            q.end();
          });
          const denied = g.status === 401 || g.status === 403;
          return { ok: denied || (g.status >= 200 && g.status < 300), detail: denied ? `${g.status}: ${r.auth} rejected an anonymous call` : `${g.status} ${g.body.slice(0, 80)}` };
        });
        break;
      case "nat":
        await probe(t, "DescribeNatGateways", async () => {
          const d = await c.ec2.send(new EC2.DescribeNatGatewaysCommand({ NatGatewayIds: r.ids }));
          const states = d.NatGateways.map((g) => g.State);
          return { ok: !states.includes("failed"), detail: `${states.join(", ")} in ${new Set(d.NatGateways.map((g) => g.SubnetId)).size} subnet(s)` };
        });
        break;
      case "elasticache-serverless":
        await probe(t, "DescribeServerlessCaches", async () => {
          const d = await c.ec.send(new EC.DescribeServerlessCachesCommand({ ServerlessCacheName: r.name }));
          return { detail: d.ServerlessCaches?.[0]?.Status ?? "unknown" };
        });
        break;
      case "efs":
        await probe(t, "DescribeMountTargets", async () => {
          const d = await c.efs.send(new EFS.DescribeMountTargetsCommand({ FileSystemId: r.id }));
          const zones = new Set(d.MountTargets.map((m) => m.AvailabilityZoneName));
          return { ok: d.MountTargets.length > 0, detail: `${d.MountTargets.length} mount target(s) in ${zones.size} AZ(s)` };
        });
        break;
      case "msk":
        await probe(t, "DescribeClusterV2", async () => {
          const d = await c.kafka.send(new KF.DescribeClusterV2Command({ ClusterArn: r.arn }));
          return { ok: d.ClusterInfo?.State !== "FAILED", detail: `${d.ClusterInfo?.State}, serverless` };
        });
        for (const e of outs(n.id).filter((x) => wired[x.id]?.kind === "esm"))
          await probe({ edgeId: e.id }, "Event source mapping", async () => {
            const m = await c.lambda.send(new L.GetEventSourceMappingCommand({ UUID: wired[e.id].uuid }));
            return { ok: !/Disabled|Failed/.test(m.State ?? ""), detail: `mapping ${m.State}` };
          });
        break;
      case "eks":
        await probe(t, "DescribeCluster", async () => {
          const d = await c.eks.send(new EKS.DescribeClusterCommand({ name: r.name }));
          return { ok: d.cluster.status !== "FAILED", detail: `${d.cluster.status}, Kubernetes ${d.cluster.version ?? "default"}` };
        });
        break;
      case "agentcore-runtime":
        await probe(t, "GetAgentRuntime", async () => {
          const g = await c.ac.send(new AC.GetAgentRuntimeCommand({ agentRuntimeId: r.id }));
          return { ok: g.status === "READY", detail: `${g.status}, version ${g.agentRuntimeVersion}` };
        });
        await probe(t, "InvokeAgentRuntime", async () => {
          try {
            const out = await c.ad.send(new AD.InvokeAgentRuntimeCommand({ agentRuntimeArn: r.arn, runtimeSessionId: `${tag}-${"s".repeat(40)}`.slice(0, 64), payload: Buffer.from(JSON.stringify({ prompt: "trace" })) }));
            return { detail: `${out.statusCode ?? 200} from the agent` };
          } catch (e) {
            if (e.name === "NotImplemented") return { warn: true, detail: "the emulator does not run agent code yet; the runtime itself is READY" };
            throw e;
          }
        });
        for (const e of outs(n.id).filter((x) => wired[x.id]?.kind === "env"))
          emit({ type: "probe", edgeId: e.id, label: "Environment", status: "pass", ms: 0, detail: "target name in the agent's environment" });
        break;
      case "agentcore-gateway": {
        const rpc = (id, method, params) => signedJson(emu, "bedrock-agentcore", r.url, JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }));
        await probe(t, "MCP initialize and tools/list", async () => {
          const init = await rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "archboard", version: "0.1" } });
          if (init.status === 501) return { warn: true, detail: `the emulator cannot check ${r.authorizerType} on the MCP endpoint yet; use IAM to trace tool calls` };
          if (init.status !== 200) return { ok: false, detail: `initialize ${init.status}: ${init.text.slice(0, 120)}` };
          const list = await rpc(2, "tools/list");
          const tools = list.json?.result?.tools ?? [];
          return { ok: list.status === 200, detail: `${tools.length} tool${tools.length === 1 ? "" : "s"}: ${tools.map((x) => x.name).join(", ").slice(0, 120) || "none"}` };
        });
        for (const tool of r.tools)
          await probe({ edgeId: tool.edgeId }, "MCP tools/call", async () => {
            const call = await rpc(3, "tools/call", { name: tool.tool, arguments: { input: tag } });
            if (call.status === 501) return { warn: true, detail: `target READY; the call is not traceable through ${r.authorizerType} in the emulator yet` };
            const res2 = call.json?.result;
            const text = res2?.content?.[0]?.text ?? call.text;
            return { ok: call.status === 200 && res2 && !res2.isError, detail: `${tool.fn} answered: ${String(text).slice(0, 90)}` };
          });
        break;
      }
      case "agentcore-memory":
        await probe(t, "CreateEvent", async () => {
          const ev = await signedJson(emu, "bedrock-agentcore", `${emu.endpoint}/memories/${r.id}/events`, JSON.stringify({ actorId: "trace-actor", sessionId: tag, eventTimestamp: Date.now() / 1000, payload: [{ conversational: { content: { text: `trace ${tag}` }, role: "USER" } }] }));
          return { ok: ev.status === 200 || ev.status === 201, detail: ev.json?.event?.eventId ? `event ${ev.json.event.eventId.slice(-8)} stored` : `${ev.status}: ${ev.text.slice(0, 100)}` };
        });
        await probe(t, "RetrieveMemoryRecords", async () => {
          try {
            const out = await c.ad.send(new AD.RetrieveMemoryRecordsCommand({ memoryId: r.id, namespace: "/actors/trace-actor/facts", searchCriteria: { searchQuery: "trace" } }));
            return { detail: `${out.memoryRecordSummaries?.length ?? 0} records` };
          } catch (e) {
            if (e.name === "NotImplemented") return { warn: true, detail: "long-term retrieval is not implemented in the emulator yet" };
            throw e;
          }
        });
        break;
      case "agentcore-identity":
        await probe(t, "GetWorkloadIdentity", async () => {
          const g = await c.ac.send(new AC.GetWorkloadIdentityCommand({ name: r.name }));
          return { detail: g.workloadIdentityArn.split("/").pop() };
        });
        break;
      case "agentcore-code":
        await probe(t, "Start and stop a session", async () => {
          const ses = await c.ad.send(new AD.StartCodeInterpreterSessionCommand({ codeInterpreterIdentifier: r.id, sessionTimeoutSeconds: 900 }));
          await c.ad.send(new AD.StopCodeInterpreterSessionCommand({ codeInterpreterIdentifier: r.id, sessionId: ses.sessionId })).catch(() => {});
          return { detail: `session ${ses.sessionId.slice(0, 10)} started and stopped` };
        });
        break;
      case "agentcore-browser":
        await probe(t, "Start and stop a session", async () => {
          const ses = await c.ad.send(new AD.StartBrowserSessionCommand({ browserIdentifier: r.id, sessionTimeoutSeconds: 900 }));
          await c.ad.send(new AD.StopBrowserSessionCommand({ browserIdentifier: r.id, sessionId: ses.sessionId })).catch(() => {});
          return { detail: `session ${ses.sessionId.slice(0, 10)} started and stopped` };
        });
        break;
      case "cloudwatch":
        await probe(t, "DescribeAlarms", async () => {
          const d = await c.cw.send(new CW.DescribeAlarmsCommand({ AlarmNamePrefix: `ab-${stackId}` }));
          return { detail: `${d.MetricAlarms.length} alarms, states: ${[...new Set(d.MetricAlarms.map((a) => a.StateValue))].join(", ") || "none"}` };
        });
        break;
    }
  }
  emit({ type: "done", pass, fail, warn });
}

/**
 * One VPC shared by every stack with ECS or EKS tasks, found by its tag or created once with three subnets, an
 * internet gateway and an app security group. It is never deleted, so interfaces the emulator keeps after a task
 * stops sit there instead of blocking a stack's teardown.
 */
async function sharedVpc(c) {
  const tag = { Key: "archboard:shared", Value: "true" };
  const found = (await c.ec2.send(new EC2.DescribeVpcsCommand({ Filters: [{ Name: "tag:archboard:shared", Values: ["true"] }] }))).Vpcs?.[0];
  let vpc = found?.VpcId;
  if (!vpc) {
    vpc = (await c.ec2.send(new EC2.CreateVpcCommand({ CidrBlock: "10.43.0.0/16", TagSpecifications: [{ ResourceType: "vpc", Tags: [tag, { Key: "Name", Value: "archboard-shared" }] }] }))).Vpc.VpcId;
    const igw = (await c.ec2.send(new EC2.CreateInternetGatewayCommand({ TagSpecifications: [{ ResourceType: "internet-gateway", Tags: [tag] }] }))).InternetGateway.InternetGatewayId;
    await c.ec2.send(new EC2.AttachInternetGatewayCommand({ VpcId: vpc, InternetGatewayId: igw }));
    for (const [i, z] of ["a", "b", "c"].entries()) {
      await c.ec2.send(new EC2.CreateSubnetCommand({ VpcId: vpc, CidrBlock: `10.43.${i + 1}.0/24`, AvailabilityZone: `${c.region}${z}`, TagSpecifications: [{ ResourceType: "subnet", Tags: [tag] }] }));
    }
    await c.ec2.send(new EC2.CreateSecurityGroupCommand({ GroupName: "archboard-shared-app", Description: "Archboard app tier (shared)", VpcId: vpc, TagSpecifications: [{ ResourceType: "security-group", Tags: [tag] }] }));
  }
  const subs = (await c.ec2.send(new EC2.DescribeSubnetsCommand({ Filters: [{ Name: "vpc-id", Values: [vpc] }] }))).Subnets ?? [];
  subs.sort((x, y) => String(x.AvailabilityZone).localeCompare(String(y.AvailabilityZone)));
  const sg = (await c.ec2.send(new EC2.DescribeSecurityGroupsCommand({ Filters: [{ Name: "vpc-id", Values: [vpc] }, { Name: "group-name", Values: ["archboard-shared-app"] }] }))).SecurityGroups?.[0]?.GroupId;
  const igw = (await c.ec2.send(new EC2.DescribeInternetGatewaysCommand({ Filters: [{ Name: "attachment.vpc-id", Values: [vpc] }] }))).InternetGateways?.[0]?.InternetGatewayId;
  if (!sg || subs.length < 2) throw new Error("The shared Archboard VPC is incomplete");
  return { vpc, igw, subnets: subs.map((x) => x.SubnetId), sg, azs: subs.map((x) => x.AvailabilityZone), shared: true, toString() { return `${vpc} (${found ? "reused" : "created"}), ${subs.length} subnets; kept after teardown`; } };
}

/** Why the emulator refused to delete a VPC's leftover network interfaces, for the known-gap report. */
const vpcEniRefusal = new Map();

export async function teardown(emu, stackId, emit) {
  const state = stacks.get(stackId);
  if (!state) throw new Error(`No stack ${stackId}`);
  emit({ type: "start", stack: stackId });
  let pending = [...state.created].reverse();
  let ok = 0;
  for (let round = 0; round < 4 && pending.length; round++) {
    if (round) await sleep(1500 * round);
    const next = [];
    for (const item of pending) {
      try {
        await item.del();
        ok++;
        emit({ type: "step", action: `Delete ${item.label}`, status: "ok" });
      } catch (e) {
        const err = errText(e);
        if (/NotFound|NoSuch|does not exist/i.test(`${err.code} ${err.message}`)) { ok++; emit({ type: "step", action: `Delete ${item.label}`, status: "ok", detail: "already gone" }); continue; }
        next.push({ ...item, err });
      }
    }
    pending = next;
  }
  let known = 0;
  for (const item of pending) {
    const ecsGap = item.label.startsWith("VPC ") && item.err.code === "DependencyViolation" && state.graph.nodes.some((n) => n.data.service === "ecs");
    if (ecsGap) known++;
    const why = vpcEniRefusal.get(item.label.slice(4));
    emit({
      type: "step", action: `Delete ${item.label}`, status: ecsGap ? "warn" : "fail",
      detail: ecsGap ? `Known emulator gap: it keeps ECS task network interfaces after the service is deleted (AWS releases them), so the VPC stays until the emulator restarts.${why ? ` Emulator response: ${why}` : ""}` : `${item.err.code}: ${item.err.message}`,
    });
  }
  if (!pending.length) stacks.delete(stackId);
  else state.created = state.created.filter((x) => pending.some((p) => p.label === x.label));
  emit({ type: "done", ok, failed: pending.length - known, knownGaps: known });
}
