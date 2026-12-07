import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import { CATEGORY_LABEL, CATEGORY_ORDER, SERVICES } from "../model/catalog";
import { ServiceIcon } from "./icons";

export const DRAG_MIME = "application/x-archboard-service";

export function Palette({ onAdd }: { onAdd: (type: string) => void }) {
  const [q, setQ] = useState("");
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = SERVICES.filter(
      (s) => !needle || s.label.toLowerCase().includes(needle) || s.blurb.toLowerCase().includes(needle) || s.code.toLowerCase().includes(needle),
    );
    return CATEGORY_ORDER.map((c) => ({ c, items: list.filter((s) => s.category === c) })).filter((g) => g.items.length);
  }, [q]);

  return (
    <aside className="rail rail-left" aria-label="Services">
      <div className="rail-head">
        <h2 className="rail-title">Services</h2>
        <label className="search">
          <Search size={14} aria-hidden="true" />
          <span className="visually-hidden">Filter services</span>
          <input type="search" name="service-filter" autoComplete="off" placeholder="Filter" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>
      <div className="rail-scroll">
        {groups.map(({ c, items }) => (
          <section key={c} className="pal-group">
            <h3 className="pal-cat">{CATEGORY_LABEL[c]}</h3>
            <ul className="pal-list">
              {items.map((s) => (
                <li key={s.type}>
                  <button
                    type="button"
                    className="pal-item"
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(DRAG_MIME, s.type);
                      e.dataTransfer.effectAllowed = "copy";
                    }}
                    onClick={() => onAdd(s.type)}
                    title={`${s.blurb}. Drag onto the board, or click to add.`}
                  >
                    <span className="pal-icon">
                      <ServiceIcon type={s.type} />
                    </span>
                    <span className="pal-text">
                      <span className="pal-name">{s.label}</span>
                      <span className="pal-blurb">{s.blurb}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {!groups.length && <p className="rail-empty">No service matches “{q}”.</p>}
      </div>
    </aside>
  );
}
