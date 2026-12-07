import { def } from "./catalog";
import type { ArchEdge, ArchNode, Config, Graph } from "./types";

let counter = 0;
export function uid(prefix = "n") {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export function makeNode(service: string, x: number, y: number, name?: string, config?: Config): ArchNode {
  const d = def(service);
  return {
    id: uid("n"),
    type: "service",
    position: { x, y },
    data: { service, name: name ?? d.label, config: { ...d.defaults, ...(config ?? {}) } },
  };
}

export function makeEdge(source: string, target: string, ratio = 1): ArchEdge {
  return { id: uid("e"), source, target, type: "traffic", data: { ratio } };
}

export function setConfig(g: Graph, id: string, patch: Config): Graph {
  return {
    ...g,
    nodes: g.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, config: { ...n.data.config, ...patch } } } : n)),
  };
}

/** Put a new node on an existing edge: source → new → target. */
export function insertBetween(g: Graph, edgeId: string, service: string, name?: string): Graph {
  const e = g.edges.find((x) => x.id === edgeId);
  if (!e) return g;
  const a = g.nodes.find((n) => n.id === e.source)!;
  const b = g.nodes.find((n) => n.id === e.target)!;
  const node = makeNode(service, (a.position.x + b.position.x) / 2, (a.position.y + b.position.y) / 2 + 70, name);
  return {
    nodes: [...g.nodes, node],
    edges: [
      ...g.edges.filter((x) => x.id !== edgeId),
      makeEdge(e.source, node.id, e.data.ratio),
      makeEdge(node.id, e.target, 1),
    ],
  };
}

/** Put one new node in front of a target, taking over all of its inbound edges. */
export function insertBefore(g: Graph, targetId: string, service: string, name?: string): Graph {
  const t = g.nodes.find((n) => n.id === targetId);
  if (!t) return g;
  const node = makeNode(service, t.position.x - 230, t.position.y, name);
  const inbound = g.edges.filter((e) => e.target === targetId);
  return {
    nodes: [
      ...g.nodes.map((n) => (n.id === targetId ? n : n.position.x <= t.position.x - 120 ? { ...n, position: { ...n.position, x: n.position.x - 230 } } : n)),
      node,
    ],
    edges: [
      ...g.edges.filter((e) => e.target !== targetId),
      ...inbound.map((e) => ({ ...e, target: node.id })),
      makeEdge(node.id, targetId, 1),
    ],
  };
}

export function addNode(g: Graph, service: string, x: number, y: number, name?: string): Graph {
  return { ...g, nodes: [...g.nodes, makeNode(service, x, y, name)] };
}

export function bounds(g: Graph) {
  const xs = g.nodes.map((n) => n.position.x);
  const ys = g.nodes.map((n) => n.position.y);
  return { minX: Math.min(...xs, 0), maxX: Math.max(...xs, 0), minY: Math.min(...ys, 0), maxY: Math.max(...ys, 0) };
}
