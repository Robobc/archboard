import { TEMPLATES } from "../src/model/templates";
import { review } from "../src/advisor/rules";
import { mergeReview } from "../src/advisor/waFixes";
import type { WaJob } from "../src/api";
let g = TEMPLATES.find((t) => t.id === "three-tier")!.make();
const s3 = g.nodes.find((n) => n.data.service === "s3")!;
const db = g.nodes.find((n) => n.data.service === "rds" || n.data.service === "aurora")!;
const job = { id: "t", state: "done", result: { findings: [
  { finding_id: "F1", severity: "Medium", pillar: "reliability", title: "Static assets lack object versioning", bp_ids: ["REL09-BP01"], recommendation: "Enable versioning", fix_plan: { op: "set", nodeId: s3.id, changes: { versioning: true }, label: "Enable S3 Versioning", matchesCheck: null } },
  { finding_id: "F2", severity: "High", pillar: "reliability", title: "Bogus field", bp_ids: ["REL11-BP02"], recommendation: "x", fix_plan: { op: "set", nodeId: db.id, changes: { notAField: 3 }, label: "Bad", matchesCheck: null } },
  { finding_id: "F3", severity: "High", pillar: "security", title: "Insert WAF", bp_ids: ["SEC05-BP03"], recommendation: "x", fix_plan: { op: "insert_before", nodeId: g.nodes.find((n) => n.data.service === "alb")!.id, service: "waf", name: "Web ACL", label: "Add WAF", matchesCheck: null } },
  { finding_id: "F4", severity: "High", pillar: "security", title: "Fake service", bp_ids: ["SEC01-BP01"], recommendation: "x", fix_plan: { op: "insert_before", nodeId: s3.id, service: "mainframe", label: "Add mainframe", matchesCheck: null } },
] } } as unknown as WaJob;
const show = (label: string) => {
  const m = mergeReview(job, g, review(g, null));
  console.log(label, m.findings.map((f) => `${f.title}[${f.fix ? f.fix.label : "no fix"}]`).join("; "), "| stale", m.stale);
  return m;
};
let m = show("before:");
g = m.findings.find((f) => f.title.includes("versioning"))!.fix!.apply(g);
m = show("after versioning:");
g = m.findings.find((f) => f.title === "Insert WAF")!.fix!.apply(g);
show("after WAF:");
