// Reads the running AWS Emulator's config and credentials and builds SDK client options.
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Agent, request as httpsRequest } from "node:https";
import { NodeHttpHandler } from "@smithy/node-http-handler";

export const EMULATOR_PORT = Number(process.env.EMULATOR_PORT ?? 9297);

function parseIni(text) {
  const out = {};
  let section = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^\[(.+)\]$/);
    if (m) { section = out[m[1]] = {}; continue; }
    const kv = line.match(/^([^=]+?)\s*=\s*(.*)$/);
    if (kv && section) section[kv[1]] = kv[2];
  }
  return out;
}

export function loadEmulator(port = EMULATOR_PORT) {
  const dir = join(homedir(), ".aws", "emulator", String(port));
  const cfgPath = join(dir, "config");
  const credPath = join(dir, "emulator_credentials");
  if (!existsSync(cfgPath) || !existsSync(credPath)) return null;
  const cfg = parseIni(readFileSync(cfgPath, "utf8")).default ?? {};
  const cred = parseIni(readFileSync(credPath, "utf8")).default ?? {};
  const ca = readFileSync(cfg.ca_bundle ?? join(dir, "ca.pem"));
  return {
    endpoint: cfg.endpoint_url ?? `https://127.0.0.1:${port}`,
    region: cfg.region ?? "us-east-1",
    ca,
    credentials: {
      accessKeyId: cred.aws_access_key_id,
      secretAccessKey: cred.aws_secret_access_key,
      sessionToken: cred.aws_session_token || undefined,
    },
  };
}

export function clientOptions(emu) {
  return {
    endpoint: emu.endpoint,
    region: emu.region,
    credentials: emu.credentials,
    forcePathStyle: true,
    maxAttempts: 1,
    requestHandler: new NodeHttpHandler({
      httpsAgent: new Agent({ ca: emu.ca, keepAlive: true }),
      connectionTimeout: 3000,
      requestTimeout: 15000,
    }),
  };
}

export async function health(emu) {
  if (!emu) return { ok: false, reason: "not-running" };
  return new Promise((resolve) => {
    const req = httpsRequest(
      `${emu.endpoint}/__admin/health`,
      { ca: emu.ca, timeout: 2000 },
      (res) => { res.resume(); resolve({ ok: res.statusCode === 200, status: res.statusCode }); },
    );
    req.on("error", (e) => resolve({ ok: false, reason: e.code ?? e.message }));
    req.on("timeout", () => { req.destroy(); resolve({ ok: false, reason: "timeout" }); });
    req.end();
  });
}
