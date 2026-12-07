import { Activity, CloudUpload, Copy, FilePlus2, FlaskConical, Gauge, KeyRound, ListChecks, Radar, ShieldCheck, Trash2, UserPlus, UserRound, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as api from "../api";
import { onHistory } from "../state/account";
import type { Graph } from "../model/types";
import type { SaveState } from "../state/store";

const KIND_ICON = { simulation: Gauge, deploy: CloudUpload, trace: Radar, load: Activity, fault: FlaskConical, review: ShieldCheck } as const;
const KIND_LABEL = { simulation: "Simulation", deploy: "Deploy", trace: "Live trace", load: "Load test", fault: "Fault test", review: "WA review" } as const;
const SAVE_LABEL: Record<SaveState, string> = { local: "Saved in this browser", saving: "Saving…", saved: "Saved to your account", error: "Not saved: retrying on next change" };

function ago(t: number) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function AccountMenu({ account, currentId, currentName, currentGraph }: {
  account: {
    alias: string | null;
    admin: boolean;
    designs: api.DesignSummary[];
    save: SaveState;
    refresh: () => void;
    create: (name: string, graph: Graph) => Promise<void>;
    open: (id: string) => Promise<void>;
    remove: (id: string) => Promise<void>;
  };
  currentId?: string;
  currentName: string;
  currentGraph: Graph;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"designs" | "history" | "access">("designs");
  const [history, setHistory] = useState<api.HistoryEntry[] | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  const loadHistory = () => { if (currentId) api.designHistory(currentId).then((r) => setHistory(r.history)).catch(() => setHistory([])); };
  useEffect(() => { if (open) { account.refresh(); loadHistory(); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open, currentId]);
  useEffect(() => onHistory(() => { if (open) loadHistory(); account.refresh(); }), [open, currentId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);

  const act = async (fn: () => Promise<void>) => {
    setError("");
    try { await fn(); } catch (e) { setError((e as Error).message); }
  };

  return (
    <div className="menu-wrap" ref={ref}>
      <button type="button" className="btn btn-quiet account-btn" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((v) => !v)} title={SAVE_LABEL[account.save]}>
        <UserRound size={16} aria-hidden="true" />
        <span>{account.alias ?? "Account"}</span>
        <span className={`save-dot is-${account.save}`} aria-label={SAVE_LABEL[account.save]} />
      </button>
      {open && (
        <div className="menu account-panel" role="dialog" aria-label="Your architectures">
          <div className="account-head">
            <strong>{account.alias ?? "Not signed in"}</strong>
            <span className="deep-meta">{SAVE_LABEL[account.save]}</span>
          </div>
          <div className="seg" role="tablist">
            <button type="button" role="tab" aria-selected={tab === "designs"} className={`chip ${tab === "designs" ? "is-on" : ""}`} onClick={() => setTab("designs")}>
              <ListChecks size={14} aria-hidden="true" /> My architectures <span className="num chip-n">{account.designs.length}</span>
            </button>
            <button type="button" role="tab" aria-selected={tab === "history"} className={`chip ${tab === "history" ? "is-on" : ""}`} onClick={() => setTab("history")}>
              <Activity size={14} aria-hidden="true" /> History
            </button>
            {account.admin && (
              <button type="button" role="tab" aria-selected={tab === "access"} className={`chip ${tab === "access" ? "is-on" : ""}`} onClick={() => setTab("access")}>
                <KeyRound size={14} aria-hidden="true" /> Access
              </button>
            )}
          </div>
          {error && <p className="deep-note is-error" role="alert">{error}</p>}

          {tab === "designs" && (
            <>
              <div className="finding-actions">
                <button type="button" className="btn btn-outline btn-sm" onClick={() => act(async () => { await account.create("Untitled architecture", { nodes: [], edges: [] }); setOpen(false); })}>
                  <FilePlus2 size={14} aria-hidden="true" /> New
                </button>
                {currentId && (
                  <button type="button" className="btn btn-quiet btn-sm" onClick={() => act(async () => { await account.create(`${currentName} (copy)`, currentGraph); setOpen(false); })}>
                    <Copy size={14} aria-hidden="true" /> Duplicate current
                  </button>
                )}
              </div>
              <ol className="design-list">
                {account.designs.map((d) => (
                  <li key={d.id} className={d.id === currentId ? "is-current" : ""}>
                    <button type="button" className="design-open" onClick={() => act(async () => { await account.open(d.id); setOpen(false); })} aria-current={d.id === currentId}>
                      <span className="design-name">{d.name}</span>
                      <span className="deep-meta">
                        {d.services} services · edited {ago(d.updatedAt)}
                        {d.last ? ` · ${KIND_LABEL[d.last.kind as api.HistoryKind] ?? d.last.kind}: ${d.last.title}` : ""}
                      </span>
                    </button>
                    {confirm === d.id ? (
                      <span className="design-confirm">
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => act(async () => { await account.remove(d.id); setConfirm(null); })}>Delete</button>
                        <button type="button" className="btn btn-quiet btn-sm" onClick={() => setConfirm(null)}>Keep</button>
                      </span>
                    ) : (
                      <button type="button" className="btn btn-quiet btn-icon" aria-label={`Delete ${d.name}`} onClick={() => setConfirm(d.id)}>
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    )}
                  </li>
                ))}
                {!account.designs.length && <li className="deep-meta">No saved architectures yet.</li>}
              </ol>
            </>
          )}

          {tab === "access" && account.admin && <AccessPanel />}

          {tab === "history" && (
            <ol className="history-list">
              <li className="deep-meta">Tests and reviews of <strong>{currentName}</strong>, newest first.</li>
              {history === null && <li className="deep-meta">Loading…</li>}
              {history?.length === 0 && <li className="deep-meta">Nothing yet. Simulations, deploys, traces, load and fault tests and WA reviews are saved here as you run them.</li>}
              {history?.map((h, i) => {
                const Icon = KIND_ICON[h.kind] ?? Activity;
                return (
                  <li key={i} className="history-item">
                    <Icon size={14} aria-hidden="true" />
                    <span>
                      <span className="design-name">{KIND_LABEL[h.kind] ?? h.kind}</span> <span className="deep-meta">{ago(h.at)}</span>
                      <span className="history-title">{h.title}</span>
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}

/** Admins only: who may sign in. The server enforces it; this is the editor. */
function AccessPanel() {
  const [users, setUsers] = useState<string[] | null>(null);
  const [admins, setAdmins] = useState<string[]>([]);
  const [alias, setAlias] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => { api.getAccess().then((r) => { setUsers(r.users); setAdmins(r.admins); }).catch((e) => setErr((e as Error).message)); }, []);

  const apply = async (next: string[], what: string) => {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const r = await api.setAccess(next);
      setUsers(r.users);
      setAdmins(r.admins);
      setMsg(what);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const add = () => {
    const a = alias.trim().toLowerCase().replace(/@.*$/, "");
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(a)) return setErr("Enter a user name, for example jdoe.");
    if (users?.includes(a)) return setErr(`${a} already has access.`);
    setAlias("");
    apply([...(users ?? []), a], `${a} can sign in now.`);
  };

  return (
    <div className="access">
      <p className="deep-meta">People who can sign in. Changes apply within seconds.</p>
      <form className="access-add" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input aria-label="User name" placeholder="alias" value={alias} onChange={(e) => setAlias(e.target.value)} disabled={busy} autoComplete="off" spellCheck={false} />
        <button type="submit" className="btn btn-outline btn-sm" disabled={busy || !alias.trim()}><UserPlus size={14} aria-hidden="true" /> Add</button>
      </form>
      {err && <p className="deep-note is-error" role="alert">{err}</p>}
      {msg && <p className="deep-note" role="status">{msg}</p>}
      <ol className="design-list">
        {users === null && <li className="deep-meta">Loading…</li>}
        {users?.map((u) => (
          <li key={u}>
            <span className="design-open"><span className="design-name">{u}</span>{admins.includes(u) && <span className="deep-meta">admin · always allowed</span>}</span>
            {!admins.includes(u) && (
              <button type="button" className="btn btn-quiet btn-icon" aria-label={`Remove ${u}`} disabled={busy} onClick={() => apply(users.filter((x) => x !== u), `${u} can no longer sign in.`)}>
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
