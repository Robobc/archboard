export type Category =
  | "client"
  | "edge"
  | "compute"
  | "integration"
  | "data"
  | "ai"
  | "agents"
  | "network"
  | "security"
  | "observability";

export type Pillar =
  | "Reliability"
  | "Performance"
  | "Cost"
  | "Security"
  | "Operations"
  | "Sustainability";

export type FieldKind = "number" | "select" | "toggle" | "text";

/** Where a value comes from: an AWS-documented default, a planning assumption to replace, or the design itself. */
export type Trust = "documented" | "assumption" | "input";

export interface Field {
  key: string;
  trust?: Trust;
  label: string;
  kind: FieldKind;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: { value: string; label: string }[];
  help?: string;
}

export type Config = Record<string, string | number | boolean>;

export interface NodeData extends Record<string, unknown> {
  service: string;
  name: string;
  config: Config;
}

export interface EdgeData extends Record<string, unknown> {
  /** Calls made downstream per request handled by the source. */
  ratio: number;
}

export interface ArchNode {
  id: string;
  type: "service";
  position: { x: number; y: number };
  data: NodeData;
}

export interface ArchEdge {
  id: string;
  source: string;
  target: string;
  type: "traffic";
  data: EdgeData;
}

export interface Graph {
  nodes: ArchNode[];
  edges: ArchEdge[];
}

export interface ServiceDef {
  type: string;
  label: string;
  /** Short code drawn on the node, like a drawing reference. */
  code: string;
  category: Category;
  blurb: string;
  defaults: Config;
  fields: Field[];
  /** Source of traffic (users, devices). */
  source?: boolean;
  /** For sources: baseline requests per second from the settings (defaults to the `rps` field). */
  sourceRps?: (c: Config) => number;
  /** Accepts work and returns before downstream processing finishes. */
  buffer?: boolean;
  /** A log every consumer reads in full (Kinesis, MSK); drains at the slowest consumer. */
  stream?: boolean;
  /** Fans every message out to every downstream edge (SNS, EventBridge). */
  fanout?: boolean;
  /** Forwards only misses downstream (CloudFront, ElastiCache). */
  cache?: boolean;
  /** Does not take request traffic (CloudWatch). */
  passive?: boolean;
  /** Sustained requests per second before throttling or saturation. */
  capacity: (c: Config) => number;
  /** Median service latency at low load, in ms. */
  latency: (c: Config) => number;
  /** Fraction of capacity that survives losing one Availability Zone. */
  azSurvival: (c: Config) => number;
  /** List-price monthly estimate in USD at the given average rps. */
  cost: (c: Config, rps: number) => number;
  /** Failover gap in seconds after an AZ loss, when the service survives it. */
  failoverSeconds?: (c: Config) => number;
  /** Has a mapping onto AWS Emulator API calls. */
  deployable: boolean;
  /** Assumption shown in the inspector so the model is auditable. */
  basis: string;
  /** Built-in figures the model uses that AWS does not publish. */
  assumptions?: string[];
}
