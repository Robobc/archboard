import { iot, large, medium } from "./blueprints";
import { makeEdge, makeNode } from "./graph";
import type { Config, Graph } from "./types";

type Spec = [key: string, service: string, col: number, row: number, name?: string, config?: Config];
type Link = [from: string, to: string, ratio?: number];

const X = 228;
const Y = 130;

function build(nodes: Spec[], links: Link[]): Graph {
  const ids: Record<string, string> = {};
  const out = nodes.map(([key, service, col, row, name, config]) => {
    const n = makeNode(service, col * X, row * Y, name, config);
    ids[key] = n.id;
    return n;
  });
  return { nodes: out, edges: links.map(([a, b, r]) => makeEdge(ids[a], ids[b], r ?? 1)) };
}

export interface Template {
  id: string;
  name: string;
  summary: string;
  make: () => Graph;
}

export const TEMPLATES: Template[] = [
  {
    id: "serverless-api",
    name: "Serverless API",
    summary: "API Gateway, Lambda and DynamoDB, with an async worker behind SNS and SQS",
    make: () =>
      build(
        [
          ["u", "users", 0, 1, "Mobile app", { rps: 400 }],
          ["api", "apigw", 1, 1, "Orders API"],
          ["fn", "lambda", 2, 1, "Orders handler", { durationMs: 90 }],
          ["ddb", "dynamodb", 3, 0, "Orders table"],
          ["sns", "sns", 3, 2, "Order events"],
          ["q", "sqs", 4, 2, "Receipts queue"],
          ["w", "lambda", 5, 2, "Receipt worker", { durationMs: 400, concurrency: 50, reserved: true }],
          ["s3", "s3", 6, 2, "Receipts bucket", { readShare: 0 }],
        ],
        [
          ["u", "api"],
          ["api", "fn"],
          ["fn", "ddb", 2],
          ["fn", "sns", 0.5],
          ["sns", "q"],
          ["q", "w"],
          ["w", "s3"],
        ],
      ),
  },
  {
    id: "three-tier",
    name: "Three-tier web app",
    summary: "CloudFront, ALB, an EC2 fleet, a cache and a relational database",
    make: () =>
      build(
        [
          ["u", "users", 0, 1, "Shoppers", { rps: 800 }],
          ["dns", "route53", 1, 1, "Route 53"],
          ["cf", "cloudfront", 2, 1, "Storefront CDN", { hitRatio: 0.7 }],
          ["alb", "alb", 3, 1, "Web ALB"],
          ["ec2", "ec2", 4, 1, "App servers", { instances: 2, rpsPerInstance: 300, azs: "1" }],
          ["cache", "elasticache", 5, 0, "Session and product cache", { hitRatio: 0.8 }],
          ["db", "rds", 6, 1, "Catalog database", { instanceClass: "db.r6g.large" }],
          ["s3", "s3", 3, 2, "Static assets"],
        ],
        [
          ["u", "dns"],
          ["dns", "cf"],
          ["cf", "alb"],
          ["cf", "s3", 0.5],
          ["alb", "ec2"],
          ["ec2", "cache", 3],
          ["cache", "db"],
          ["ec2", "db", 0.5],
        ],
      ),
  },
  {
    id: "event-driven",
    name: "Event-driven orders",
    summary: "EventBridge routes order events to fulfilment and notification consumers",
    make: () =>
      build(
        [
          ["u", "users", 0, 1, "Checkout", { rps: 600 }],
          ["api", "apigw", 1, 1, "Checkout API", { auth: "jwt" }],
          ["cog", "cognito", 1, 0, "Customer pool"],
          ["fn", "lambda", 2, 1, "Place order", { durationMs: 60 }],
          ["bus", "eventbridge", 3, 1, "Orders bus"],
          ["qf", "sqs", 4, 0, "Fulfilment queue", { dlq: true }],
          ["ff", "lambda", 5, 0, "Fulfil order", { durationMs: 800, concurrency: 100, reserved: true }],
          ["sfn", "sfn", 6, 0, "Shipping workflow"],
          ["qn", "sqs", 4, 2, "Notify queue"],
          ["nf", "lambda", 5, 2, "Send email", { durationMs: 250, concurrency: 20, reserved: true }],
          ["ddb", "dynamodb", 3, 3, "Orders table", { pitr: true }],
        ],
        [
          ["u", "api"],
          ["u", "cog", 0.05],
          ["api", "fn"],
          ["fn", "bus"],
          ["fn", "ddb"],
          ["bus", "qf"],
          ["bus", "qn"],
          ["qf", "ff"],
          ["ff", "sfn"],
          ["qn", "nf"],
        ],
      ),
  },
  {
    id: "genai-chat",
    name: "Generative AI assistant",
    summary: "A chat API on Lambda calling Amazon Bedrock, with sessions in DynamoDB",
    make: () =>
      build(
        [
          ["u", "users", 0, 1, "Chat users", { rps: 3 }],
          ["cf", "cloudfront", 1, 1, "Web app CDN", { hitRatio: 0.1 }],
          ["api", "apigw", 2, 1, "Chat API", { auth: "jwt" }],
          ["cog", "cognito", 2, 0, "User pool"],
          ["fn", "lambda", 3, 1, "Chat orchestrator", { durationMs: 2200, memory: 1024 }],
          ["br", "bedrock", 4, 1, "Foundation model"],
          ["ddb", "dynamodb", 4, 2, "Sessions table", { readShare: 0.5 }],
          ["s3", "s3", 4, 0, "Knowledge documents"],
        ],
        [
          ["u", "cf"],
          ["cf", "api"],
          ["u", "cog", 0.05],
          ["api", "fn"],
          ["fn", "br"],
          ["fn", "ddb", 2],
          ["fn", "s3", 0.3],
        ],
      ),
  },
  {
    id: "agentcore-assistant",
    name: "Agent on AgentCore",
    summary: "A support agent on AgentCore Runtime with Memory, a tools Gateway to Lambda, and Bedrock",
    make: () =>
      build(
        [
          ["u", "users", 0, 1, "Support chat", { rps: 5 }],
          ["cog", "cognito", 1, 0, "Customer pool"],
          ["rt", "agentcore-runtime", 1, 1, "Support agent", { turnsPerSession: 6, sessionMinutes: 4, invocationMs: 600 }],
          ["br", "bedrock", 2, 0, "Foundation model", { latencyMs: 2500 }],
          ["mem", "agentcore-memory", 2, 2, "Conversation memory"],
          ["gw", "agentcore-gateway", 2, 1, "Tools gateway", { authorizer: "iam" }],
          ["fn", "lambda", 3, 1, "Order tools", { durationMs: 120, memory: 512 }],
          ["ddb", "dynamodb", 4, 1, "Orders table"],
          ["sec", "secrets", 4, 2, "Carrier API key"],
        ],
        [
          ["u", "rt"],
          ["u", "cog", 0.05],
          ["rt", "br", 2],
          ["rt", "mem", 2],
          ["rt", "gw", 1.5],
          ["gw", "fn"],
          ["fn", "ddb"],
          ["fn", "sec"],
        ],
      ),
  },
  {
    id: "streaming",
    name: "Kinesis stream processing",
    summary: "Producers write to Kinesis; Lambda consumers aggregate to DynamoDB and archive to S3",
    make: () =>
      build(
        [
          ["u", "users", 0, 1, "Producers", { rps: 3000, label: "Event producers" }],
          ["k", "kinesis", 1, 1, "Telemetry stream", { shards: 2 }],
          ["agg", "lambda", 2, 0, "Aggregate", { durationMs: 150, concurrency: 10 }],
          ["ddb", "dynamodb", 3, 0, "Device state", { mode: "provisioned", rcu: 200, wcu: 2000, readShare: 0.1 }],
          ["arc", "lambda", 2, 2, "Archive", { durationMs: 300, concurrency: 10 }],
          ["s3", "s3", 3, 2, "Telemetry lake", { readShare: 0 }],
        ],
        [
          ["u", "k"],
          ["k", "agg"],
          ["k", "arc"],
          ["agg", "ddb"],
          ["arc", "s3", 0.1],
        ],
      ),
  },
  {
    id: "iot-fleet",
    name: "IoT fleet (50,000 devices)",
    summary: "Devices publish over MQTT to IoT Core; rules route to Kinesis → Lambda → DynamoDB and Firehose → S3",
    make: () => plain(iot(50000)),
  },
  {
    id: "ecommerce",
    name: "E-commerce backend",
    summary: "25 services: CDN and WAF, API with Cognito, Lambda and ECS, Aurora behind RDS Proxy, cache, Step Functions checkout, events and email",
    make: () => plain(medium()),
  },
  {
    id: "multi-domain",
    name: "Multi-domain platform",
    summary: "66 services: three APIs, a web tier on ECS and EC2, clickstream analytics, an AgentCore agent and a shared event bus",
    make: () => plain(large()),
  },
];

/** Drops the blueprint's key lookup so the template is plain, serialisable graph data. */
function plain(g: Graph & { key?: unknown }): Graph {
  return { nodes: g.nodes, edges: g.edges };
}
