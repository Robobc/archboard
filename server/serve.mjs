// Production server: the built app plus the API, for one local user. Binds to 127.0.0.1 by default.
// Archboard has no sign-in of its own: don't expose it on a network without putting authentication in front of it.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { apiMiddleware } from "./api.mjs";

const BIND = process.env.ARCHBOARD_BIND ?? "127.0.0.1";
const PORT = Number(process.env.ARCHBOARD_PORT ?? 8080);
const DIST = fileURLToPath(new URL("../dist/", import.meta.url));

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".png": "image/png", ".json": "application/json" };

function send(res, status, body, type = "text/plain; charset=utf-8") {
  res.statusCode = status;
  res.setHeader("content-type", type);
  res.setHeader("cache-control", "no-store");
  res.end(body);
}

async function serveStatic(req, res) {
  const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  let file = normalize(join(DIST, path));
  if (!file.startsWith(DIST.endsWith(sep) ? DIST : DIST + sep)) return send(res, 400, "Bad path");
  try {
    if ((await stat(file)).isDirectory()) file = join(file, "index.html");
  } catch {
    file = join(DIST, "index.html"); // single-page app
  }
  try {
    const body = await readFile(file);
    res.statusCode = 200;
    res.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
    res.setHeader("cache-control", file.includes(`${sep}assets${sep}`) ? "public, max-age=31536000, immutable" : "no-cache");
    res.end(body);
  } catch {
    send(res, 404, "Not found");
  }
}

const api = apiMiddleware();

const server = createServer((req, res) => {
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("referrer-policy", "same-origin");
  if (req.url === "/healthz") return send(res, 200, "ok");
  api(req, res, () => serveStatic(req, res));
});

server.listen(PORT, BIND, () => console.log(`archboard on http://${BIND}:${PORT}`));
