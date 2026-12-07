import { Handle, Position, type NodeProps, type Node } from "@xyflow/react";
import { Check, LoaderCircle, Minus, X } from "lucide-react";
import { memo } from "react";
import { def } from "../model/catalog";
import type { NodeData } from "../model/types";
import { useBoard, type Status } from "../state/board";
import { ServiceIcon } from "./icons";
import { fmtRate, fmtPct } from "./format";

function StatusMark({ s }: { s?: Status }) {
  if (!s) return null;
  const label = { run: "Running", ok: "Created", pass: "Passed", fail: "Failed", model: "Modelled only", warn: "Warning" }[s.status];
  const Icon = s.status === "run" ? LoaderCircle : s.status === "fail" ? X : s.status === "model" || s.status === "warn" ? Minus : Check;
  return (
    <span className={`node-status is-${s.status}`} title={s.detail ? `${label}: ${s.detail}` : label}>
      <Icon size={14} strokeWidth={2} aria-hidden="true" />
      <span className="visually-hidden">{label}</span>
    </span>
  );
}

function ServiceNodeImpl({ id, data, selected }: NodeProps<Node<NodeData>>) {
  const d = def(data.service);
  const { mode, tick, deployed, traced, highlight, failed } = useBoard();
  const nt = mode === "simulate" ? tick?.nodes[id] : undefined;
  const status = mode === "deploy" ? traced[id] ?? deployed[id] : undefined;
  const util = nt && Number.isFinite(nt.util) ? nt.util : nt ? 10 : 0;
  const isDown = Boolean(nt?.down && (nt.offered > 0 || failed.includes(id)));
  const over = nt && (nt.dropped > 0.5 || util >= 1);
  const hot = nt && !over && util >= 0.8;
  const dim = highlight.length > 0 && !highlight.includes(id);
  const cls = [
    "svc",
    `cat-${d.category}`,
    selected && "is-selected",
    hot && "is-hot",
    over && "is-over",
    isDown && "is-down",
    dim && "is-dim",
    highlight.includes(id) && "is-highlight",
    status && `st-${status.status}`,
  ]
    .filter(Boolean)
    .join(" ");

  const showMeter = mode === "simulate" && nt && !d.source && !d.passive;

  return (
    <div className={cls}>
      {!d.source && <Handle type="target" position={Position.Left} className="port" />}
      <div className="svc-head">
        <span className="svc-icon">
          <ServiceIcon type={data.service} />
        </span>
        <span className="svc-code">{d.code}</span>
        <StatusMark s={status} />
      </div>
      <div className="svc-name">{data.name}</div>
      <div className="svc-kind">
        {mode === "simulate" && d.source && nt ? `${fmtRate(nt.offered)} offered` : d.label}
      </div>
      {showMeter && (
        <div className="meter" aria-label={`${fmtPct(util)} of capacity`}>
          <div className="meter-track">
            <div className="meter-fill" style={{ transform: `scaleX(${Math.min(1, util)})` }} />
          </div>
          <span className="meter-val num">{isDown ? "down" : fmtPct(util)}</span>
          <span className="meter-rate num">
            {d.buffer && !d.fanout && nt!.backlog > 1 ? `${fmtRate(nt!.backlog, "")} queued` : fmtRate(nt!.served)}
          </span>
        </div>
      )}
      {!d.passive && <Handle type="source" position={Position.Right} className="port" />}
    </div>
  );
}

export const ServiceNode = memo(ServiceNodeImpl);
