import { BaseEdge, EdgeLabelRenderer, getBezierPath, useNodesData, type Edge, type EdgeProps } from "@xyflow/react";
import { memo } from "react";
import { def } from "../model/catalog";
import type { EdgeData, NodeData } from "../model/types";
import { useBoard } from "../state/board";
import { fmtRate } from "./format";

function TrafficEdgeImpl(props: EdgeProps<Edge<EdgeData>>) {
  const { id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected, markerEnd } = props;
  const { mode, tick, deployed, traced, highlight } = useBoard();
  const targetService = (useNodesData(target)?.data as NodeData | undefined)?.service;
  const asyncHop = targetService ? Boolean(def(targetService).buffer) : false;
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });

  const rps = mode === "simulate" ? tick?.edges[id] ?? 0 : 0;
  const width = mode === "simulate" && rps > 0 ? Math.min(5, 1 + Math.log10(1 + rps) * 0.9) : selected ? 2 : 1;
  const st = mode === "deploy" ? traced[id] ?? deployed[id] : undefined;
  const dim = highlight.length > 0 && !(highlight.includes(source) && highlight.includes(target));
  const ratio = data?.ratio ?? 1;
  const cls = [
    "flow",
    asyncHop && "is-async",
    mode === "simulate" && rps > 0 && "is-flowing",
    selected && "is-selected",
    st && `st-${st.status}`,
    dim && "is-dim",
  ]
    .filter(Boolean)
    .join(" ");

  let label: string | null = null;
  if (mode === "simulate" && tick) label = rps > 0 ? fmtRate(rps) : null;
  else if (mode === "deploy" && st) label = { run: null, ok: null, pass: null, fail: "failed", model: "modelled", warn: "check" }[st.status];
  else if (ratio !== 1) label = `×${ratio}`;

  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} className={cls} style={{ strokeWidth: width }} interactionWidth={18} />
      {label && (
        <EdgeLabelRenderer>
          <div
            className={`flow-label num ${st ? `st-${st.status}` : ""} ${dim ? "is-dim" : ""}`}
            style={{ transform: `translate(-50%, -100%) translate(${lx}px, ${ly - 4}px)` }}
            title={st?.detail}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const TrafficEdge = memo(TrafficEdgeImpl);
