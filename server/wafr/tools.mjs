// Tools the Well-Architected review skill runs on inside Archboard.
// - read_skill_file: the vendored skill's own files (the equivalent of retrieve_skill).
// - aws___read_documentation: HTTPS reads of docs.aws.amazon.com/wellarchitected pages only, with the read-proof
//   fields (total_length, start_index, end_index, truncated) the skill checks.
// - File tools confined to the review's sandbox directory. No shell, no program execution, no other network access.
import { mkdir, readFile, readdir, rename, stat, writeFile, appendFile } from "node:fs/promises";
import { dirname, join, normalize, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SKILL_DIR = fileURLToPath(new URL("./skill/", import.meta.url));
const DOC_PREFIX = "https://docs.aws.amazon.com/wellarchitected/";
const MAX_FILE = 2_000_000;
const MAX_SANDBOX = 60_000_000;

export const TOOL_SPECS = [
  {
    name: "read_skill_file",
    description: "Read one of the aws-well-architected-review skill's own files by its skill-root path, for example references/evaluation-procedure.md or assets/report-template.md.",
    schema: { type: "object", properties: { file: { type: "string" } }, required: ["file"] },
  },
  {
    name: "aws___read_documentation",
    description: "Read AWS Well-Architected documentation pages (https://docs.aws.amazon.com/wellarchitected/...) as text. Each request returns total_length, start_index, end_index, truncated and content; continue a page with start_index = the previous end_index while truncated is true.",
    schema: {
      type: "object",
      properties: {
        requests: {
          type: "array",
          maxItems: 8,
          items: {
            type: "object",
            properties: { url: { type: "string" }, max_length: { type: "integer" }, start_index: { type: "integer" } },
            required: ["url"],
          },
        },
      },
      required: ["requests"],
    },
  },
  { name: "list_directory", description: "List a directory in the working directory.", schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
  {
    name: "read_file",
    description: "Read a text file in the working directory, optionally a line range.",
    schema: { type: "object", properties: { path: { type: "string" }, start_line: { type: "integer" }, max_lines: { type: "integer" } }, required: ["path"] },
  },
  { name: "write_file", description: "Create or replace a text file in the working directory. Parent directories are created.", schema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } },
  { name: "append_file", description: "Append text to a file in the working directory (created if missing).", schema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } },
  { name: "make_directory", description: "Create a directory (and parents) in the working directory.", schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
  { name: "move_path", description: "Rename or move a file or directory within the working directory.", schema: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] } },
];

// Pages are the same for every review; keep them for an hour.
const pageCache = new Map();
const PAGE_TTL = 3600_000;

function htmlToText(html) {
  const body = html.match(/<div[^>]+id="main-col-body"[^>]*>([\s\S]*?)<div[^>]+id="(?:js_error_message|main-col-footer)"/i)?.[1]
    ?? html.match(/<main[\s\S]*?<\/main>/i)?.[0]
    ?? html;
  const title = html.match(/<title>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? "";
  let t = body
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, "")
    .replace(/<h([1-6])[^>]*>/gi, (_, n) => `\n\n${"#".repeat(Number(n))} `)
    .replace(/<\/h[1-6]>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<(br|\/p|\/div|\/tr|\/ul|\/ol|\/table|\/dt|\/dd|\/pre)[^>]*>/gi, "\n")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => `${text} (${href})`)
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/^-\s*\n+/gm, "- ") // list markers left on their own line
    .replace(/([^\n])\n(?![\n#-])/g, "$1 ") // re-join wrapped lines
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return title ? `# ${title}\n\n${t}` : t;
}

async function fetchPage(url) {
  const hit = pageCache.get(url);
  if (hit && Date.now() - hit.at < PAGE_TTL) return hit.text;
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(20_000), headers: { "user-agent": "archboard-wa-review" } });
  if (res.status >= 300 && res.status < 400) throw new Error(`redirected (${res.status}) to ${res.headers.get("location")}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = await res.text();
  const type = res.headers.get("content-type") ?? "";
  const text = type.includes("json") || url.endsWith(".json") ? raw : htmlToText(raw);
  pageCache.set(url, { at: Date.now(), text });
  return text;
}

export class Sandbox {
  constructor(root) {
    this.root = resolve(root);
    this.bytes = 0;
  }

  path(p) {
    if (typeof p !== "string" || !p.trim()) throw new Error("path is required");
    const abs = resolve(this.root, normalize(p.replace(/^\/+/, "")));
    if (abs !== this.root && !abs.startsWith(this.root + sep)) throw new Error("path is outside the working directory");
    return abs;
  }

  rel(abs) {
    return relative(this.root, abs) || ".";
  }

  async run(name, input) {
    switch (name) {
      case "read_skill_file": {
        const abs = resolve(SKILL_DIR, normalize(String(input.file ?? "").replace(/^\/+/, "")));
        if (!abs.startsWith(SKILL_DIR)) throw new Error("not a skill file");
        return await readFile(abs, "utf8");
      }
      case "aws___read_documentation": {
        const reqs = Array.isArray(input.requests) ? input.requests.slice(0, 8) : [];
        if (!reqs.length) throw new Error("requests is required");
        const out = [];
        for (const r of reqs) {
          const url = String(r?.url ?? "");
          try {
            const u = new URL(url);
            if (u.protocol !== "https:" || !url.startsWith(DOC_PREFIX)) throw new Error(`only ${DOC_PREFIX} pages can be read`);
            const text = await fetchPage(u.origin + u.pathname);
            const start = Math.max(0, Number(r.start_index) || 0);
            const len = Math.min(50_000, Math.max(1000, Number(r.max_length) || 20_000));
            const end = Math.min(text.length, start + len);
            out.push({ url, total_length: text.length, start_index: start, end_index: end, truncated: end < text.length, content: text.slice(start, end) });
          } catch (e) {
            out.push({ url, error: String(e.message ?? e) });
          }
        }
        return JSON.stringify({ results: out });
      }
      case "list_directory": {
        const abs = this.path(input.path || ".");
        const entries = await readdir(abs, { withFileTypes: true });
        return entries.map((e) => `${e.isDirectory() ? "dir " : "file"} ${e.name}`).join("\n") || "(empty)";
      }
      case "read_file": {
        const abs = this.path(input.path);
        const lines = (await readFile(abs, "utf8")).split("\n");
        const from = Math.max(1, Number(input.start_line) || 1);
        const n = Math.min(2000, Math.max(1, Number(input.max_lines) || 2000));
        const slice = lines.slice(from - 1, from - 1 + n).join("\n");
        return from - 1 + n < lines.length ? `${slice}\n[... ${lines.length - (from - 1 + n)} more lines; continue with start_line ${from + n}]` : slice;
      }
      case "write_file":
      case "append_file": {
        const abs = this.path(input.path);
        const content = String(input.content ?? "");
        if (content.length > MAX_FILE) throw new Error("content too large");
        if (this.bytes + content.length > MAX_SANDBOX) throw new Error("working directory is full");
        await mkdir(dirname(abs), { recursive: true });
        if (name === "write_file") await writeFile(abs, content);
        else await appendFile(abs, content);
        this.bytes += content.length;
        return `${name === "write_file" ? "wrote" : "appended"} ${content.length} chars to ${this.rel(abs)}`;
      }
      case "make_directory": {
        const abs = this.path(input.path);
        await mkdir(abs, { recursive: true });
        return `created ${this.rel(abs)}`;
      }
      case "move_path": {
        const from = this.path(input.from);
        const to = this.path(input.to);
        await stat(from);
        await mkdir(dirname(to), { recursive: true });
        await rename(from, to);
        return `moved ${this.rel(from)} to ${this.rel(to)}`;
      }
      default:
        throw new Error(`unknown tool ${name}`);
    }
  }
}

export const sandboxFile = (root, p) => readFile(join(root, p), "utf8");
