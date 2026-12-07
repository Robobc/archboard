// Per-user storage: saved architectures and their test history, keyed by the signed-in alias.
// Uses a private S3 bucket when ARCHBOARD_DATA_BUCKET is set (the hosted instance), otherwise files under
// ~/.archboard/data (local development). Every key starts with users/<alias>/, and the alias always comes from
// the verified identity on the request, never from the request body.
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";

const BUCKET = process.env.ARCHBOARD_DATA_BUCKET ?? "";
const ROOT = process.env.ARCHBOARD_DATA_DIR ?? join(homedir(), ".archboard", "data");
const MAX_DESIGNS = 200;
const MAX_HISTORY = 300;
export const HISTORY_KINDS = new Set(["simulation", "deploy", "trace", "load", "fault", "review"]);

const s3 = BUCKET ? new S3Client({ region: process.env.AWS_REGION ?? "us-east-1" }) : null;

export const validAlias = (a) => typeof a === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(a);
export const validId = (id) => typeof id === "string" && /^[a-z0-9]{8,32}$/.test(id);
export const newId = () => randomBytes(8).toString("hex");

// Storage primitives over S3 or the local filesystem.
const store = s3
  ? {
      async get(key) {
        try {
          const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
          return await r.Body.transformToString();
        } catch (e) {
          if (e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404) return null;
          throw e;
        }
      },
      put: (key, body) => s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: body, ContentType: "application/json", ServerSideEncryption: "AES256" })),
      del: (key) => s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key })),
      async list(prefix) {
        const keys = [];
        let token;
        do {
          const r = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix, ContinuationToken: token }));
          keys.push(...(r.Contents ?? []).map((o) => o.Key));
          token = r.NextContinuationToken;
        } while (token);
        return keys;
      },
    }
  : {
      async get(key) {
        try { return await readFile(join(ROOT, key), "utf8"); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
      },
      async put(key, body) {
        await mkdir(dirname(join(ROOT, key)), { recursive: true });
        await writeFile(join(ROOT, key), body, { mode: 0o600 });
      },
      del: (key) => rm(join(ROOT, key), { force: true }),
      async list(prefix) {
        const dir = join(ROOT, prefix);
        const names = await readdir(dir).catch(() => []);
        return names.map((n) => prefix + n);
      },
    };

const designKey = (alias, id) => `users/${alias}/designs/${id}.json`;
const historyPrefix = (alias, id) => `users/${alias}/history/${id}/`;

function need(alias, id) {
  if (!validAlias(alias)) throw Object.assign(new Error("No signed-in user"), { status: 401 });
  if (id !== undefined && !validId(id)) throw Object.assign(new Error("Bad design id"), { status: 400 });
}

export async function listDesigns(alias) {
  need(alias);
  const keys = await store.list(`users/${alias}/designs/`);
  const docs = await Promise.all(keys.filter((k) => k.endsWith(".json")).map(async (k) => {
    try { return JSON.parse(await store.get(k)); } catch { return null; }
  }));
  return docs.filter(Boolean)
    .map((d) => ({ id: d.id, name: d.name, updatedAt: d.updatedAt, createdAt: d.createdAt, services: d.graph?.nodes?.length ?? 0, last: d.last ?? null }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getDesign(alias, id) {
  need(alias, id);
  const raw = await store.get(designKey(alias, id));
  if (!raw) throw Object.assign(new Error("No such architecture"), { status: 404 });
  return JSON.parse(raw);
}

export async function saveDesign(alias, id, { name, graph }) {
  need(alias, id);
  const prev = await store.get(designKey(alias, id));
  if (!prev && (await store.list(`users/${alias}/designs/`)).length >= MAX_DESIGNS) throw Object.assign(new Error(`You can keep up to ${MAX_DESIGNS} architectures`), { status: 409 });
  const old = prev ? JSON.parse(prev) : null;
  const now = Date.now();
  const doc = { id, name: String(name ?? "Untitled architecture").slice(0, 120), graph, createdAt: old?.createdAt ?? now, updatedAt: now, last: old?.last ?? null };
  const body = JSON.stringify(doc);
  if (body.length > 1_500_000) throw Object.assign(new Error("Architecture too large to save"), { status: 413 });
  await store.put(designKey(alias, id), body);
  return { id, updatedAt: now };
}

export async function deleteDesign(alias, id) {
  need(alias, id);
  if (!(await store.get(designKey(alias, id)))) throw Object.assign(new Error("No such architecture"), { status: 404 });
  await store.del(designKey(alias, id));
  for (const k of await store.list(historyPrefix(alias, id))) await store.del(k);
}

export async function addHistory(alias, id, event) {
  need(alias, id);
  if (!HISTORY_KINDS.has(event?.kind)) throw Object.assign(new Error("Unknown history kind"), { status: 400 });
  const raw = await store.get(designKey(alias, id));
  if (!raw) throw Object.assign(new Error("No such architecture"), { status: 404 });
  const entry = { at: Date.now(), kind: event.kind, title: String(event.title ?? "").slice(0, 200), summary: event.summary ?? {} };
  const body = JSON.stringify(entry);
  if (body.length > 20_000) throw Object.assign(new Error("History entry too large"), { status: 413 });
  // Sortable key: time first, then randomness so concurrent writes don't collide.
  await store.put(`${historyPrefix(alias, id)}${String(entry.at).padStart(15, "0")}-${randomBytes(3).toString("hex")}.json`, body);
  // Keep the latest result on the design so the list can show it without reading history.
  const doc = JSON.parse(raw);
  doc.last = { at: entry.at, kind: entry.kind, title: entry.title };
  await store.put(designKey(alias, id), JSON.stringify(doc));
  const keys = (await store.list(historyPrefix(alias, id))).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_HISTORY))) await store.del(k);
  return entry;
}

export async function listHistory(alias, id) {
  need(alias, id);
  const keys = (await store.list(historyPrefix(alias, id))).sort().reverse().slice(0, 100);
  const items = await Promise.all(keys.map(async (k) => { try { return JSON.parse(await store.get(k)); } catch { return null; } }));
  return items.filter(Boolean);
}

// Access: who may sign in. Stored as config/allowlist.json, seeded from ARCHBOARD_ALLOWED_USERS on first use.
// Admins come only from ARCHBOARD_ADMINS (server configuration) and are always allowed.
const ALLOW_KEY = "config/allowlist.json";
export const ADMINS = new Set((process.env.ARCHBOARD_ADMINS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(validAlias));
const SEED = (process.env.ARCHBOARD_ALLOWED_USERS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(validAlias);
let allowCache = null;
let allowAt = 0;

export async function getAllowlist() {
  if (allowCache && Date.now() - allowAt < 15_000) return allowCache;
  try {
    const raw = await store.get(ALLOW_KEY);
    const users = raw ? JSON.parse(raw).users : SEED;
    allowCache = new Set([...users.filter(validAlias), ...ADMINS]);
    allowAt = Date.now();
  } catch (e) {
    // Storage unreachable: keep the last list read, or the configured one, so sign-in never opens up or locks
    // everyone out. Retry on the next request after a short pause.
    console.error(`access list read failed: ${e.name}: ${e.message}`);
    allowCache ??= new Set([...SEED, ...ADMINS]);
    allowAt = Date.now() - 10_000;
  }
  return allowCache;
}

export async function setAllowlist(by, users) {
  if (!ADMINS.has(by)) throw Object.assign(new Error("Only an admin can change access"), { status: 403 });
  if (!Array.isArray(users) || users.length > 500) throw Object.assign(new Error("users must be a list of up to 500 aliases"), { status: 400 });
  const clean = [...new Set(users.map((u) => String(u).trim().toLowerCase()))];
  const bad = clean.filter((u) => !validAlias(u));
  if (bad.length) throw Object.assign(new Error(`Not a valid alias: ${bad.slice(0, 3).join(", ")}`), { status: 400 });
  const before = [...(await getAllowlist())];
  await store.put(ALLOW_KEY, JSON.stringify({ users: clean, updatedAt: Date.now(), updatedBy: by }));
  allowCache = null;
  const now = await getAllowlist();
  const added = [...now].filter((u) => !before.includes(u));
  const removed = before.filter((u) => !now.has(u));
  console.log(`access: ${by} added [${added.join(", ")}] removed [${removed.join(", ")}]`);
  return { users: [...now].sort(), admins: [...ADMINS], added, removed };
}
