// Starts the AWS Emulator on loopback in the foreground: npm run emulator
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
const bin = [process.env.EMULATOR_BIN, join(homedir(), ".local/aws-emulator/opt/aws-emulator/bin/aws-emulator"), "/usr/bin/aws-emulator"].filter(Boolean).find(existsSync);
if (!bin) { console.error("aws-emulator not found; set EMULATOR_BIN"); process.exit(1); }
spawn(bin, ["-p", process.env.EMULATOR_PORT ?? "9297"], { stdio: "inherit" }).on("exit", (c) => process.exit(c ?? 0));
