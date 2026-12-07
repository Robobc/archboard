import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  useNodesInitialized,
  useReactFlow,
  type Connection,
  type EdgeChangeset,
  type NodeChangeset,
} from "@xyflow/react";
import { ChevronDown, Download, LayoutTemplate, Redo2, Undo2, Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { review, type Finding } from "./advisor/rules";
import * as api from "./api";
import { Advisor } from "./components/Advisor";
import { WaReview } from "./components/WaReview";
import { mergeReview } from "./advisor/waFixes";
import { DeployPanel, type LogRow } from "./components/DeployPanel";
import { Inspector } from "./components/Inspector";
import { DRAG_MIME, Palette } from "./components/Palette";
import { ServiceNode } from "./components/ServiceNode";
import { SimPanel } from "./components/SimPanel";
import { TrafficEdge } from "./components/TrafficEdge";
import { def } from "./model/catalog";
import { makeEdge, makeNode } from "./model/graph";
import { TEMPLATES } from "./model/templates";
import type { ArchEdge, ArchNode, Config, Graph } from "./model/types";
import { DEFAULT_SETTINGS, simulate, type SimResult, type SimSettings } from "./sim/engine";
import { BoardContext, type BoardState, type Mode, type Status } from "./state/board";
import { useDoc } from "./state/store";
import { record } from "./state/account";
import { AccountMenu } from "./components/AccountMenu";

const nodeTypes = { service: ServiceNode };
const edgeTypes = { traffic: TrafficEdge };
const MODES: { id: Mode; label: string }[] = [
  { id: "design", label: "Design" },
  { id: "simulate", label: "Simulate" },
  { id: "deploy", label: "Deploy" },
];

function readMode(): Mode {
  const h = location.hash.replace("#", "");
  return h === "simulate" || h === "deploy" ? h : "design";
}

export default function App() {
  const { doc, update, checkpoint, undo, redo, canUndo, canRedo, account } = useDoc();
  const graph = doc.graph;
  const flow = useReactFlow();
  const wrapRef = useRef<HTMLDivElement>(null);

  const [mode, setModeState] = useState<Mode>(readMode);
  const [selNode, setSelNode] = useState<string | null>(null);
  const [selEdge, setSelEdge] = useState<string | null>(null);
  const [dims, setDims] = useState<Record<string, { width: number; height: number }>>({});
  const [panel, setPanel] = useState<"inspect" | "advisor">("advisor");
  const [focus, setFocus] = useState<Finding | null>(null);
  const [menu, setMenu] = useState(false);

  const setMode = (m: Mode) => {
    setModeState(m);
    history.replaceState(null, "", m === "design" ? location.pathname : `#${m}`);
  };
  const nodesReady = useNodesInitialized();
  const fitted = useRef(false);
  useEffect(() => {
    if (!nodesReady || fitted.current) return;
    fitted.current = true;
    const id = requestAnimationFrame(() => flow.fitView({ padding: 0.12, minZoom: 0.15, maxZoom: 1.1 }));
    return () => cancelAnimationFrame(id);
  }, [nodesReady, flow]);
  const firstMode = useRef(true);
  useEffect(() => {
    if (firstMode.current) {
      firstMode.current = false;
      return;
    }
    const id = requestAnimationFrame(() => flow.fitView({ padding: 0.12, minZoom: 0.15, maxZoom: 1.1, duration: 250 }));
    return () => cancelAnimationFrame(id);
  }, [mode, flow]);
  useEffect(() => {
    const on = () => setModeState(readMode());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  // Simulation
  const [settings, setSettings] = useState<SimSettings>(DEFAULT_SETTINGS);
  const [sim, setSim] = useState<SimResult | null>(null);
  const [simGraph, setSimGraph] = useState<Graph | null>(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);

  const runSim = useCallback(() => {
    const r = simulate(graph, settings);
    const bn = graph.nodes.find((n) => n.id === r.totals.bottleneck)?.data.name;
    record("simulation", `${settings.profile} ×${settings.peak}${settings.azOutageAt !== null ? ", AZ loss" : ""}: ${(r.totals.successRate * 100).toFixed(1)}% succeeded, p99 ${Math.round(r.totals.peakP99)} ms${bn ? `, bottleneck ${bn}` : ""}`, { settings, totals: r.totals });
    setSim(r);
    setSimGraph(graph);
    setIndex(0);
    setPlaying(true);
  }, [graph, settings]);

  useEffect(() => {
    if (!playing || !sim) return;
    const id = setInterval(() => {
      setIndex((i) => {
        if (i >= sim.ticks.length - 1) {
          setPlaying(false);
          return i;
        }
        return i + 1;
      });
    }, Math.max(40, 9000 / sim.ticks.length));
    return () => clearInterval(id);
  }, [playing, sim]);

  const stale = sim !== null && simGraph !== graph;
  const liveSim = sim && !stale ? sim : null;
  const findings = useMemo(() => review(graph, liveSim), [graph, liveSim]);
  // Well-Architected review findings join the same list; duplicates of a built-in check add their BP IDs to it.
  const [waJob, setWaJob] = useState<api.WaJob | null>(null);
  const wa = useMemo(() => mergeReview(waJob, graph, findings), [waJob, graph, findings]);
  const allFindings = useMemo(() => {
    const rank = { high: 0, medium: 1, low: 2 };
    const merged = [...findings.map((f) => (wa.onRules.has(f.id) ? { ...f, bpIds: wa.onRules.get(f.id) } : f)), ...wa.findings];
    return merged.map((f, i) => ({ f, i })).sort((a, b) => rank[a.f.severity] - rank[b.f.severity] || a.i - b.i).map((x) => x.f);
  }, [findings, wa]);

  // Deploy
  const [emu, setEmu] = useState<api.EmulatorStatus | null>(null);
  const [emuError, setEmuError] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | "start" | "deploy" | "trace" | "teardown">(null);
  const [stack, setStack] = useState<string | null>(null);
  const [log, setLog] = useState<LogRow[]>([]);
  const [deployed, setDeployed] = useState<Record<string, Status>>({});
  const [traced, setTraced] = useState<Record<string, Status>>({});
  const [summary, setSummary] = useState<string | null>(null);
  const [deployedAt, setDeployedAt] = useState<number | null>(null);
  const [loadTarget, setLoadTarget] = useState<string | null>(null);
  const logId = useRef(0);

  const refreshEmu = useCallback(async () => {
    try {
      setEmu(await api.emulatorStatus());
      setEmuError(null);
    } catch {
      setEmuError("The local API did not answer");
    }
  }, []);
  useEffect(() => {
    if (mode !== "deploy") return;
    refreshEmu();
    const id = setInterval(refreshEmu, 5000);
    return () => clearInterval(id);
  }, [mode, refreshEmu]);

  const nameOf = useCallback(
    (e: api.StreamEvent) => {
      if (e.nodeId) return graph.nodes.find((n) => n.id === e.nodeId)?.data.name ?? e.nodeId;
      if (e.edgeId) {
        const ed = graph.edges.find((x) => x.id === e.edgeId);
        const a = graph.nodes.find((n) => n.id === ed?.source)?.data.name;
        const b = graph.nodes.find((n) => n.id === ed?.target)?.data.name;
        return a && b ? `${a} → ${b}` : "Connection";
      }
      return "Stack";
    },
    [graph],
  );

  const pushLog = useCallback(
    (phase: LogRow["phase"], e: api.StreamEvent) => {
      if (!e.status) return;
      const key = `${phase}:${e.nodeId ?? e.edgeId ?? e.scope}:${e.action ?? e.label}`;
      setLog((rows) => {
        const row: LogRow = {
          id: ++logId.current,
          phase,
          target: nameOf(e),
          action: e.action ?? e.label ?? "",
          status: e.status!,
          detail: e.detail == null ? undefined : String(e.detail),
          ms: e.ms,
          nodeId: e.nodeId,
        };
        const i = rows.findIndex((r) => (r as LogRow & { key?: string }).key === key && r.status === "run");
        const tagged = Object.assign(row, { key });
        if (i >= 0) {
          const copy = rows.slice();
          copy[i] = { ...tagged, id: rows[i].id };
          return copy;
        }
        return [...rows, tagged];
      });
    },
    [nameOf],
  );

  const worst = (a: Status | undefined, b: Status): Status => {
    const rank = { fail: 5, warn: 4, run: 3, model: 2, ok: 1, pass: 1 };
    if (!a) return b;
    if (a.status === "run") return b;
    return rank[b.status] >= rank[a.status] ? b : a;
  };

  const doDeploy = async () => {
    setBusy("deploy");
    setTraced({});
    setSummary(null);
    try {
      if (stack) {
        setLog([]);
        await api.teardown(stack, (e) => pushLog("teardown", e));
      }
      setLog([]);
      setDeployed({});
      await api.deploy(graph, (e) => {
        if (e.type === "start" && e.stack) {
          setStack(e.stack);
          setDeployedAt(Date.now());
        }
        if (e.type === "step") {
          pushLog("deploy", e);
          const id = e.nodeId ?? e.edgeId;
          if (id) setDeployed((m) => ({ ...m, [id]: worst(m[id], { status: e.status!, detail: e.detail }) }));
        }
        if (e.type === "done") {
          setSummary(`${e.ok} calls succeeded, ${e.failed} failed, ${e.modelled} modelled only. ${e.resources} resources in stack ${e.stack}.`);
          record("deploy", `${e.ok} calls ok, ${e.failed} failed, ${e.modelled} modelled; stack ${e.stack}`, { ok: e.ok, failed: e.failed, modelled: e.modelled, stack: e.stack });
        }
        if (e.type === "error") setSummary(`Deploy stopped: ${e.message}`);
      });
    } catch (err) {
      setSummary(`Deploy failed: ${(err as Error).message}`);
    } finally {
      setBusy(null);
      refreshEmu();
    }
  };

  const doTrace = async () => {
    if (!stack) return;
    setBusy("trace");
    setTraced({});
    setLog([]);
    try {
      await api.trace(stack, (e) => {
        if (e.type === "probe") {
          pushLog("trace", e);
          const id = e.nodeId ?? e.edgeId;
          if (id) setTraced((m) => ({ ...m, [id]: worst(m[id], { status: e.status!, detail: e.detail }) }));
        }
        if (e.type === "done") {
          setSummary(`Live trace: ${e.pass} passed, ${e.warn ?? 0} to check, ${e.fail} failed.`);
          record("trace", `${e.pass} passed, ${e.warn ?? 0} to check, ${e.fail} failed`, { pass: e.pass, warn: e.warn, fail: e.fail, stack });
        }
        if (e.type === "error") setSummary(`Trace stopped: ${e.message}`);
      });
    } catch (err) {
      setSummary(`Trace failed: ${(err as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const doTeardown = async () => {
    if (!stack) return;
    setBusy("teardown");
    try {
      await api.teardown(stack, (e) => {
        if (e.type === "step") pushLog("teardown", e);
        if (e.type === "done") {
          setSummary(e.failed ? `Teardown left ${e.failed} resource${e.failed > 1 ? "s" : ""}; see the log.` : `Removed ${e.ok} resources.`);
          if (!e.failed) {
            setStack(null);
            setDeployed({});
            setTraced({});
          }
        }
      });
    } catch (err) {
      setSummary(`Teardown failed: ${(err as Error).message}`);
    } finally {
      setBusy(null);
      refreshEmu();
    }
  };

  const doStart = async () => {
    setBusy("start");
    const r = await api.startEmulator().catch((e) => ({ ok: false, reason: String(e) }));
    if (!r.ok) setEmuError(r.reason ?? "Could not start the emulator");
    await refreshEmu();
    setBusy(null);
  };

  // Graph editing
  const setGraph = useCallback((fn: (g: Graph) => Graph, transient = false) => update((d) => ({ ...d, graph: fn(d.graph) }), transient), [update]);

  const nodes = useMemo(
    () =>
      graph.nodes.map((n) => ({
        ...n,
        selected: n.id === selNode,
        measured: dims[n.id],
      })),
    [graph.nodes, selNode, dims],
  );
  const edges = useMemo(
    () =>
      graph.edges.map((e) => ({
        ...e,
        selected: e.id === selEdge,
        markerEnd: { type: MarkerType.ArrowClosed, width: 12, height: 12, markerUnits: "userSpaceOnUse", color: "var(--color-muted)" },
      })),
    [graph.edges, selEdge],
  );

  const onNodesChange = useCallback(
    (changeset: NodeChangeset<any>) => {
      const changes = changeset.toArray();
      const pos = new Map<string, { x: number; y: number }>();
      const removed = new Set<string>();
      for (const c of changes) {
        if (c.type === "dimensions" && c.dimensions) {
          const { width, height } = c.dimensions;
          setDims((d) => (d[c.id]?.width === width && d[c.id]?.height === height ? d : { ...d, [c.id]: { width, height } }));
        } else if (c.type === "position" && c.position) pos.set(c.id, c.position);
        else if (c.type === "select") {
          if (c.selected) {
            setSelNode(c.id);
            setSelEdge(null);
            setPanel("inspect");
          } else setSelNode((s) => (s === c.id ? null : s));
        } else if (c.type === "remove") removed.add(c.id);
      }
      if (pos.size) setGraph((g) => ({ ...g, nodes: g.nodes.map((n) => (pos.has(n.id) ? { ...n, position: pos.get(n.id)! } : n)) }), true);
      if (removed.size)
        setGraph((g) => ({ nodes: g.nodes.filter((n) => !removed.has(n.id)), edges: g.edges.filter((e) => !removed.has(e.source) && !removed.has(e.target)) }));
    },
    [setGraph],
  );

  const onEdgesChange = useCallback(
    (changeset: EdgeChangeset<any>) => {
      const changes = changeset.toArray();
      const removed = new Set<string>();
      for (const c of changes) {
        if (c.type === "select") {
          if (c.selected) {
            setSelEdge(c.id);
            setSelNode(null);
            setPanel("inspect");
          } else setSelEdge((s) => (s === c.id ? null : s));
        } else if (c.type === "remove") removed.add(c.id);
      }
      if (removed.size) setGraph((g) => ({ ...g, edges: g.edges.filter((e) => !removed.has(e.id)) }));
    },
    [setGraph],
  );

  const onConnect = useCallback(
    (c: Connection) => {
      if (!c.source || !c.target || c.source === c.target) return;
      setGraph((g) => {
        if (g.edges.some((e) => e.source === c.source && e.target === c.target)) return g;
        return { ...g, edges: [...g.edges, makeEdge(c.source!, c.target!)] };
      });
    },
    [setGraph],
  );

  const addAt = useCallback(
    (type: string, x: number, y: number) => {
      const n = makeNode(type, x, y);
      const count = graph.nodes.filter((m) => m.data.service === type).length;
      if (count) n.data.name = `${def(type).label} ${count + 1}`;
      setGraph((g) => ({ ...g, nodes: [...g.nodes, n] }));
      setSelNode(n.id);
      setSelEdge(null);
      setPanel("inspect");
    },
    [graph.nodes, setGraph],
  );

  const addCentered = (type: string) => {
    const r = wrapRef.current?.getBoundingClientRect();
    const p = flow.screenToFlowPosition({ x: (r?.left ?? 0) + (r?.width ?? 800) / 2 - 90, y: (r?.top ?? 0) + (r?.height ?? 600) / 2 - 32 });
    addAt(type, Math.round(p.x / 24) * 24, Math.round(p.y / 24) * 24);
  };

  const onDrop = (e: React.DragEvent) => {
    const type = e.dataTransfer.getData(DRAG_MIME);
    if (!type) return;
    e.preventDefault();
    const p = flow.screenToFlowPosition({ x: e.clientX - 90, y: e.clientY - 32 });
    addAt(type, Math.round(p.x / 24) * 24, Math.round(p.y / 24) * 24);
  };

  const loadTemplate = (id: string | null) => {
    const t = TEMPLATES.find((x) => x.id === id);
    account.create(t ? t.name : "Untitled architecture", t ? t.make() : { nodes: [], edges: [] });
    setSelNode(null);
    setSelEdge(null);
    setSim(null);
    setFocus(null);
    setMenu(false);
    setPanel("advisor");
    // Fit after React Flow has measured the new nodes; large blueprints need to zoom further out.
    setTimeout(() => flow.fitView({ padding: 0.08, minZoom: 0.15, maxZoom: 1.1, duration: 300 }), 60);
  };

  const exportDoc = () => {
    const blob = new Blob([JSON.stringify({ format: "archboard/1", ...doc }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${doc.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "architecture"}.archboard.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const fileRef = useRef<HTMLInputElement>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const importDoc = async (f: File) => {
    try {
      const d = JSON.parse(await f.text());
      if (!Array.isArray(d.graph?.nodes) || !Array.isArray(d.graph?.edges)) throw new Error("Not an Archboard file");
      for (const n of d.graph.nodes) def(n.data.service);
      await account.create(String(d.name ?? "Imported"), d.graph);
      setImportError(null);
      requestAnimationFrame(() => flow.fitView({ padding: 0.12, minZoom: 0.15, maxZoom: 1.1, duration: 300 }));
    } catch (err) {
      setImportError(`Could not import: ${(err as Error).message}`);
    }
  };

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]")) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      }
      if (e.key === "Escape") {
        setSelNode(null);
        setSelEdge(null);
        setFocus(null);
        setMenu(false);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [undo, redo]);

  const selectedNode = graph.nodes.find((n) => n.id === selNode);
  const selectedEdge = graph.edges.find((e) => e.id === selEdge);
  const edgeLabel = selectedEdge
    ? `${graph.nodes.find((n) => n.id === selectedEdge.source)?.data.name} → ${graph.nodes.find((n) => n.id === selectedEdge.target)?.data.name}`
    : undefined;

  const patchNode = (id: string, patch: { name?: string; config?: Config }) =>
    setGraph(
      (g) => ({
        ...g,
        nodes: g.nodes.map((n): ArchNode =>
          n.id === id ? { ...n, data: { ...n.data, name: patch.name ?? n.data.name, config: { ...n.data.config, ...(patch.config ?? {}) } } } : n,
        ),
      }),
      patch.name !== undefined,
    );
  const patchEdge = (id: string, ratio: number) =>
    setGraph((g) => ({ ...g, edges: g.edges.map((e): ArchEdge => (e.id === id ? { ...e, data: { ratio } } : e)) }));
  const deleteSelected = () => {
    if (selNode) setGraph((g) => ({ nodes: g.nodes.filter((n) => n.id !== selNode), edges: g.edges.filter((e) => e.source !== selNode && e.target !== selNode) }));
    if (selEdge) setGraph((g) => ({ ...g, edges: g.edges.filter((e) => e.id !== selEdge) }));
    setSelNode(null);
    setSelEdge(null);
    setPanel("advisor");
  };

  const applyFix = (f: Finding) => {
    if (!f.fix) return;
    setGraph(f.fix.apply);
    setFocus(null);
  };
  const focusFinding = (f: Finding | null) => {
    setFocus(f);
    if (f?.nodeIds.length) flow.fitView({ nodes: f.nodeIds.map((id) => ({ id })), padding: 0.8, duration: 350, maxZoom: 1.2 });
  };
  const selectNode = (id: string) => {
    setSelNode(id);
    setSelEdge(null);
    setPanel("inspect");
    flow.fitView({ nodes: [{ id }], padding: 1.2, duration: 300, maxZoom: 1.1 });
  };

  const board: BoardState = {
    mode,
    sim: liveSim,
    tick: liveSim ? liveSim.ticks[Math.min(index, liveSim.ticks.length - 1)] : null,
    deployed,
    traced,
    highlight: focus?.nodeIds ?? (loadTarget ? [loadTarget, ...graph.edges.filter((e) => e.source === loadTarget).map((e) => e.target)] : []),
    failed: settings.failed,
    toggleFailed: (id) =>
      setSettings((s) => ({ ...s, failed: s.failed.includes(id) ? s.failed.filter((x) => x !== id) : [...s.failed, id] })),
  };

  const highCount = allFindings.filter((f) => f.severity === "high").length;

  return (
    <BoardContext.Provider value={board}>
      <div className={`app mode-${mode}`}>
        <header className="topbar">
          <a className="brand" href="./" aria-label="Archboard home">
            Archboard
          </a>
          <label className="visually-hidden" htmlFor="doc-name">
            Architecture name
          </label>
          <input
            id="doc-name"
            className="doc-name"
            name="doc-name"
            autoComplete="off"
            value={doc.name}
            onFocus={checkpoint}
            onChange={(e) => update((d) => ({ ...d, name: e.target.value }), true)}
          />
          <nav className="modes" role="tablist" aria-label="Mode">
            {MODES.map((m) => (
              <button key={m.id} type="button" role="tab" aria-selected={mode === m.id} className="mode-tab" onClick={() => setMode(m.id)}>
                {m.label}
              </button>
            ))}
          </nav>
          <div className="top-actions">
            <button type="button" className="btn btn-quiet btn-icon" onClick={undo} disabled={!canUndo} aria-label="Undo" title="Undo (Ctrl+Z)">
              <Undo2 size={16} aria-hidden="true" />
            </button>
            <button type="button" className="btn btn-quiet btn-icon" onClick={redo} disabled={!canRedo} aria-label="Redo" title="Redo (Ctrl+Shift+Z)">
              <Redo2 size={16} aria-hidden="true" />
            </button>
            <AccountMenu account={account} currentId={doc.id} currentName={doc.name} currentGraph={graph} />
            <div className="menu-wrap">
              <button type="button" className="btn btn-quiet" aria-expanded={menu} aria-haspopup="menu" onClick={() => setMenu((m) => !m)}>
                <LayoutTemplate size={16} aria-hidden="true" /> Templates <ChevronDown size={14} aria-hidden="true" />
              </button>
              {menu && (
                <div className="menu" role="menu">
                  {TEMPLATES.map((t) => (
                    <button key={t.id} type="button" role="menuitem" className="menu-item" onClick={() => loadTemplate(t.id)}>
                      <span className="menu-name">{t.name}</span>
                      <span className="menu-sum">{t.summary}</span>
                    </button>
                  ))}
                  <button type="button" role="menuitem" className="menu-item menu-blank" onClick={() => loadTemplate(null)}>
                    <span className="menu-name">Blank board</span>
                  </button>
                </div>
              )}
            </div>
            <button type="button" className="btn btn-quiet btn-icon" onClick={exportDoc} aria-label="Export as JSON" title="Export as JSON">
              <Download size={16} aria-hidden="true" />
            </button>
            <button type="button" className="btn btn-quiet btn-icon" onClick={() => fileRef.current?.click()} aria-label="Import a JSON file" title="Import a JSON file">
              <Upload size={16} aria-hidden="true" />
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) importDoc(f);
                e.target.value = "";
              }}
            />
          </div>
        </header>
        {importError && (
          <div className="banner" role="alert">
            {importError}
            <button type="button" className="link-btn" onClick={() => setImportError(null)}>
              Dismiss
            </button>
          </div>
        )}

        <div className="workspace">
          {mode === "design" ? <Palette onAdd={addCentered} /> : null}

          <main className="board" ref={wrapRef} onDragOver={(e) => e.dataTransfer.types.includes(DRAG_MIME) && e.preventDefault()} onDrop={onDrop}>
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              onNodeDragStart={checkpoint}
              onPaneClick={() => {
                setSelNode(null);
                setSelEdge(null);
                setFocus(null);
                setMenu(false);
              }}
              connectionMode={ConnectionMode.Loose}
              snapToGrid
              snapGrid={[24, 24]}
              fitView
              fitViewOptions={{ padding: 0.12, minZoom: 0.15, maxZoom: 1.1 }}
              minZoom={0.1}
              maxZoom={2}
              deleteKeyCode={["Backspace", "Delete"]}
              nodesConnectable={mode === "design"}
              proOptions={{ hideAttribution: true }}
            >
              <Background id="minor" variant={BackgroundVariant.Lines} gap={24} lineWidth={1} className="grid-minor" />
              <Background id="major" variant={BackgroundVariant.Lines} gap={120} lineWidth={1} className="grid-major" />
              <Controls showInteractive={false} position="bottom-left" />
              <MiniMap pannable zoomable position="bottom-right" className="minimap" nodeStrokeWidth={2} maskColor="var(--color-mask)" style={{ width: 160, height: 104 }} />
            </ReactFlow>
            {graph.nodes.length === 0 && (
              <div className="board-empty">
                <h2>Draw an architecture</h2>
                <p>Drag a service from the left, then connect its right edge to the next one. Or start from a reference design.</p>
                <div className="board-empty-actions">
                  {TEMPLATES.slice(0, 3).map((t) => (
                    <button key={t.id} type="button" className="btn btn-outline" onClick={() => loadTemplate(t.id)}>
                      {t.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {mode === "simulate" && stale && (
              <div className="board-note" role="status">
                The design changed since this run.
                <button type="button" className="link-btn" onClick={runSim}>
                  Run again
                </button>
              </div>
            )}
          </main>

          <aside className="rail rail-right" aria-label="Details">
            <div className="tabs" role="tablist" aria-label="Panel">
              <button type="button" role="tab" aria-selected={panel === "inspect"} className="tab" onClick={() => setPanel("inspect")}>
                Inspect
              </button>
              <button type="button" role="tab" aria-selected={panel === "advisor"} className="tab" onClick={() => setPanel("advisor")}>
                Advisor <span className={`num tab-n ${highCount ? "has-high" : ""}`}>{allFindings.length}</span>
              </button>
            </div>
            <div className="rail-scroll">
              {panel === "inspect" ? (
                selectedNode || selectedEdge ? (
                  <Inspector node={selectedNode} edge={selectedEdge} edgeLabel={edgeLabel} onNode={patchNode} onEdge={patchEdge} onDelete={deleteSelected} onCommit={() => {}} />
                ) : (
                  <div className="rail-empty-state">
                    <h3>Nothing selected</h3>
                    <p>Select a service or a connection to edit its configuration and see the assumptions behind its limits.</p>
                  </div>
                )
              ) : (
                <Advisor
                  findings={allFindings}
                  hasSim={Boolean(liveSim)}
                  onFix={applyFix}
                  onFocus={focusFinding}
                  focused={focus?.id ?? null}
                  header={<WaReview graph={graph} sim={liveSim} rules={findings} job={waJob} onJob={setWaJob} added={wa.findings.length + wa.onRules.size} stale={wa.stale} />}
                />
              )}
            </div>
          </aside>
        </div>

        {mode === "simulate" && (
          <SimPanel
            graph={graph}
            settings={settings}
            onSettings={setSettings}
            result={liveSim}
            index={index}
            playing={playing}
            onPlay={() => {
              if (liveSim && index >= liveSim.ticks.length - 1) setIndex(0);
              setPlaying((p) => !p);
            }}
            onRun={runSim}
            onSeek={(i) => {
              setPlaying(false);
              setIndex(i);
            }}
            onSelect={selectNode}
            onClearFailed={() => setSettings((s) => ({ ...s, failed: [] }))}
          />
        )}
        {mode === "deploy" && (
          <DeployPanel
            emu={emu}
            emuError={emuError}
            busy={busy}
            stack={stack}
            log={log}
            summary={summary}
            onStart={doStart}
            onDeploy={doDeploy}
            onTrace={doTrace}
            onTeardown={doTeardown}
            onSelect={selectNode}
            graph={graph}
            deployedAt={deployedAt}
            onLoadTarget={setLoadTarget}
          />
        )}
      </div>
    </BoardContext.Provider>
  );
}
