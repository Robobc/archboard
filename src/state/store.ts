import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "../api";
import type { Graph } from "../model/types";
import { TEMPLATES } from "../model/templates";
import { setCurrentDesign } from "./account";

const KEY = "archboard:v1";

export interface Doc {
  /** The saved architecture in the user's account, once it has one. */
  id?: string;
  name: string;
  graph: Graph;
}

export type SaveState = "local" | "saving" | "saved" | "error";

function initial(): Doc {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const d = JSON.parse(raw) as Doc;
      if (Array.isArray(d.graph?.nodes)) return d;
    }
  } catch {
    /* fall through to a template */
  }
  return { name: "Serverless API", graph: TEMPLATES[0].make() };
}

/** Document state with undo/redo, a local copy, and autosave to the signed-in user's account. */
export function useDoc() {
  const [doc, setDocState] = useState<Doc>(initial);
  const past = useRef<Doc[]>([]);
  const future = useRef<Doc[]>([]);
  const [, bump] = useState(0);
  const [alias, setAlias] = useState<string | null>(null);
  const [admin, setAdmin] = useState(false);
  const [designs, setDesigns] = useState<api.DesignSummary[]>([]);
  const [save, setSave] = useState<SaveState>("local");
  const ready = useRef(false);
  const lastSaved = useRef<string>("");

  const refresh = useCallback(() => api.listDesigns().then((r) => setDesigns(r.designs)).catch(() => {}), []);

  const replace = useCallback((d: Doc) => {
    past.current = [];
    future.current = [];
    lastSaved.current = JSON.stringify({ name: d.name, graph: d.graph });
    setDocState(d);
    setCurrentDesign(d.id ?? null);
    bump((x) => x + 1);
  }, []);

  // Sign-in: open the most recent saved architecture, or save the local one as the first.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const who = await api.me();
        if (cancelled) return;
        setAlias(who.alias);
        setAdmin(who.admin);
        const { designs: list } = await api.listDesigns();
        if (cancelled) return;
        const local = initial();
        if (local.id && list.some((d) => d.id === local.id)) {
          const d = await api.getDesign(local.id);
          replace({ id: d.id, name: d.name, graph: d.graph });
        } else if (list.length) {
          const d = await api.getDesign(list[0].id);
          replace({ id: d.id, name: d.name, graph: d.graph });
        } else {
          const r = await api.createDesign(local.name, local.graph);
          replace({ ...local, id: r.id });
        }
        setDesigns((await api.listDesigns()).designs);
        setSave("saved");
      } catch {
        setSave("local");
      } finally {
        ready.current = true;
      }
    })();
    return () => { cancelled = true; };
  }, [replace]);

  // Local copy always; account copy when signed in, after the user pauses.
  useEffect(() => {
    const t = setTimeout(() => localStorage.setItem(KEY, JSON.stringify(doc)), 250);
    if (!ready.current || !doc.id) return () => clearTimeout(t);
    const body = JSON.stringify({ name: doc.name, graph: doc.graph });
    if (body === lastSaved.current) return () => clearTimeout(t);
    setSave("saving");
    const s = setTimeout(() => {
      api.saveDesign(doc.id!, doc.name, doc.graph)
        .then(() => { lastSaved.current = body; setSave("saved"); refresh(); })
        .catch(() => setSave("error"));
    }, 900);
    return () => { clearTimeout(t); clearTimeout(s); };
  }, [doc, refresh]);

  /** Commit a change to history. Use `transient` for drags so one gesture is one undo step. */
  const update = useCallback((fn: (d: Doc) => Doc, transient = false) => {
    setDocState((cur) => {
      const next = fn(cur);
      if (next === cur) return cur;
      if (!transient) {
        past.current.push(cur);
        if (past.current.length > 100) past.current.shift();
        future.current = [];
      }
      return { ...next, id: cur.id };
    });
    bump((x) => x + 1);
  }, []);

  const checkpoint = useCallback(() => {
    setDocState((cur) => {
      past.current.push(cur);
      future.current = [];
      return cur;
    });
  }, []);

  const undo = useCallback(() => {
    setDocState((cur) => {
      const prev = past.current.pop();
      if (!prev) return cur;
      future.current.push(cur);
      return { ...prev, id: cur.id };
    });
    bump((x) => x + 1);
  }, []);

  const redo = useCallback(() => {
    setDocState((cur) => {
      const next = future.current.pop();
      if (!next) return cur;
      past.current.push(cur);
      return { ...next, id: cur.id };
    });
    bump((x) => x + 1);
  }, []);

  /** Starts a new saved architecture (templates, blank boards, imports, duplicates). */
  const create = useCallback(async (name: string, graph: Graph) => {
    if (!alias) return replace({ name, graph });
    try {
      const r = await api.createDesign(name, graph);
      replace({ id: r.id, name, graph });
      refresh();
    } catch {
      replace({ name, graph });
      setSave("error");
    }
  }, [alias, replace, refresh]);

  const open = useCallback(async (id: string) => {
    const d = await api.getDesign(id);
    replace({ id: d.id, name: d.name, graph: d.graph });
  }, [replace]);

  const remove = useCallback(async (id: string) => {
    await api.deleteDesign(id);
    const { designs: list } = await api.listDesigns();
    setDesigns(list);
    if (id === doc.id) {
      if (list.length) await open(list[0].id);
      else await create("Untitled architecture", { nodes: [], edges: [] });
    }
  }, [doc.id, open, create]);

  return {
    doc,
    update,
    checkpoint,
    undo,
    redo,
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
    account: { alias, admin, designs, save, refresh, create, open, remove },
  };
}
