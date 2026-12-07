// npm run validate: simulation checks, then (unless --sim-only) deploy checks against the running emulator.
// Writes docs/validation.md.
import { writeFileSync } from "node:fs";
import { simChecks, type Check } from "./sim";
import { deployChecks } from "./deploy";

const simOnly = process.argv.includes("--sim-only");
const all: Check[] = [...simChecks];
if (!simOnly) all.push(...(await deployChecks()));
const groups = [...new Set(all.map((c) => c.group))];
const passed = all.filter((c) => c.pass).length;
const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
const lines = [
  "# Archboard validation scorecard",
  "",
  `Run ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC. **${passed} of ${all.length} checks passed.** Regenerate with \`npm run validate\` (simulation only: \`npm run validate -- --sim-only\`).`,
  "",
  "Deploy and load results come from the AWS Emulator on one machine: they show behaviour, not AWS performance.",
  "",
  "| Group | Passed |",
  "|---|---|",
  ...groups.map((g) => `| ${g} | ${all.filter((c) => c.group === g && c.pass).length} / ${all.filter((c) => c.group === g).length} |`),
];
for (const g of groups) {
  lines.push("", `## ${g}`, "", "| | Check | Expected | Measured | Source |", "|---|---|---|---|---|");
  for (const c of all.filter((x) => x.group === g)) lines.push(`| ${c.pass ? "✅" : "❌"} | ${esc(c.name)} | ${esc(c.expected)} | ${esc(c.measured)} | ${c.source ? `[source](${c.source.split(" ")[0]})${c.source.includes(" ") ? ` ${esc(c.source.slice(c.source.indexOf(" ") + 1))}` : ""}` : ""} |`);
}
// Only a full run replaces the published scorecard.
if (!simOnly) writeFileSync("docs/validation.md", lines.join("\n") + "\n");
for (const c of all) if (!c.pass) console.log(`FAIL [${c.group}] ${c.name}: expected ${c.expected}; measured ${c.measured}`);
console.log(`${passed}/${all.length} passed${simOnly ? "" : "; wrote docs/validation.md"}`);
process.exit(0);
