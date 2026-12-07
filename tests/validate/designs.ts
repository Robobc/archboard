// Reference designs for validation: the app's larger blueprints, plus a generated 200-service stress design.
import type { Config } from "../../src/model/types";
import { build, iot, large, medium } from "../../src/model/blueprints";

export { build, iot, large, medium };

type Spec = [key: string, service: string, col: number, row: number, name?: string, config?: Config];
type Link = [from: string, to: string, ratio?: number];

/** Generated stress design: 40 copies of a five-service slice (200 services). */
export const stress = () => {
  const nodes: Spec[] = [];
  const links: Link[] = [];
  for (let i = 0; i < 40; i++) {
    nodes.push(
      [`u${i}`, "users", 0, i, `Clients ${i}`, { rps: 50 + (i % 7) * 40 }],
      [`a${i}`, "apigw", 1, i, `API ${i}`],
      [`f${i}`, "lambda", 2, i, `Handler ${i}`, { durationMs: 50 + (i % 5) * 50, concurrency: 200 }],
      [`q${i}`, "sqs", 3, i, `Queue ${i}`, { dlq: true }],
      [`t${i}`, "dynamodb", 4, i, `Table ${i}`, { mode: "ondemand" }],
    );
    links.push([`u${i}`, `a${i}`], [`a${i}`, `f${i}`], [`f${i}`, `q${i}`, 0.5], [`f${i}`, `t${i}`, 1.5]);
  }
  return build(nodes, links);
};

export const DESIGNS = {
  medium,
  large,
  stress,
  "iot-5k": () => iot(5000),
  "iot-50k": () => iot(50000),
  "iot-600k": () => iot(600000),
};
