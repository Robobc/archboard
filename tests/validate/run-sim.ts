import { simChecks } from "./sim";
let fails = 0;
for (const c of simChecks) { if (!c.pass) fails++; console.log(`${c.pass ? "PASS" : "FAIL"} [${c.group}] ${c.name}\n      expected ${c.expected}\n      measured ${c.measured}`); }
console.log(`\n${simChecks.length - fails}/${simChecks.length} passed`);
