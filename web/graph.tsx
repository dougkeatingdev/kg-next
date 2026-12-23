import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import {
  Box,
  Building2,
  CircleDot,
  Cpu,
  Factory,
  Focus,
  Maximize,
  Minimize,
  Minus,
  Plus,
  Share2,
  UserRound,
  Waypoints,
} from "lucide-react";
import { layout } from "./layout";
import { factKey, network, objectName, relation, type Fact } from "./model";
import { IconButton } from "./shared";

export const kinds = {
  equipment: { label: "Equipment", icon: Cpu, color: "#a588ff" },
  company: { label: "Organization", icon: Building2, color: "#60a5ff" },
  site: { label: "Site", icon: Factory, color: "#39d9b2" },
  person: { label: "Person", icon: UserRound, color: "#f38cb7" },
  part: { label: "Component", icon: Box, color: "#f7b95b" },
  entity: { label: "No links", icon: CircleDot, color: "#f7b95b" },
  outgoing: { label: "Outgoing only", icon: Share2, color: "#60a5ff" },
  incoming: { label: "Incoming only", icon: CircleDot, color: "#39d9b2" },
  both: { label: "Both directions", icon: Waypoints, color: "#a588ff" },
};
type Kind = keyof typeof kinds;
type Point = { x: number; y: number };
export type Selection = string | Fact;
type GraphData = ReturnType<typeof network>;

// The sample has a stable layout across time, including the ownership change.
// Live data uses the topology layout and never assumes types from entity names.
const sampleNodes = new Map<string, [Kind, number, number]>([
  ["Machine M-104", ["equipment", 0.502, 0.477]],
  ["Atlas Corp", ["company", 0.246, 0.157]],
  ["North Plant", ["site", 0.509, 0.078]],
  ["Nova Systems", ["company", 0.794, 0.15]],
  ["Liam Carter", ["person", 0.092, 0.425]],
  ["Birch Industries", ["company", 0.271, 0.526]],
  ["Maya Chen", ["person", 0.76, 0.451]],
  ["South Plant", ["site", 0.135, 0.82]],
  ["Motor MX-2", ["part", 0.383, 0.872]],
  ["Sensor S-12", ["part", 0.637, 0.856]],
  ["Controller C-8", ["equipment", 0.898, 0.746]],
]);

export function sampleType(id: string) {
  const node = sampleNodes.get(id);
  return node && kinds[node[0]].label;
}

export function kindOf(id: string, sample: boolean, links: GraphData["links"]): Kind {
  if (sample) return sampleNodes.get(id)?.[0] ?? "entity";
  const outgoing = links.some((link) => link.source === id);
  const incoming = links.some((link) => link.target === id);
  if (incoming && outgoing) return "both";
  return outgoing ? "outgoing" : incoming ? "incoming" : "entity";
}

function positions(data: GraphData, sample: boolean, width: number, height: number) {
  if (sample && data.ids.length >= 5 && data.ids.every((id) => sampleNodes.has(id))) {
    return new Map(
      data.ids.map((id) => {
        const [, x, y] = sampleNodes.get(id)!;
        if (width < 670) {
          // Stagger the neighbors so the captions fit on a portrait screen.
          if (id === "Liam Carter") return [id, { x: 0.114 * width, y: 0.355 * height }];
          if (id === "Birch Industries") return [id, { x: 0.25 * width, y: 0.59 * height }];
          if (id === "Maya Chen") return [id, { x: 0.822 * width, y: 0.404 * height }];
          if (id === "Controller C-8") return [id, { x: 0.853 * width, y: 0.724 * height }];
          if (id === "Machine M-104") return [id, { x: 0.482 * width, y: 0.437 * height }];
        }
        return [id, { x: x * width, y: y * height }];
      }),
    );
  }
  const n = data.ids.length;
  const spanX = Math.min(width - 160, 290 * Math.ceil(Math.sqrt(n / 2)));
  const spanY = Math.min(height - 105, 260 * Math.floor(Math.sqrt(n / 2)));
  const spacing = n < 20 ? 1.65 : 1;
  const map = layout(data.ids, data.links, spanX / spacing, spanY / spacing);
  for (const point of map.values()) {
    point.x = point.x * spacing + (width - spanX) / 2;
    point.y = point.y * spacing + (height - spanY) / 2 - 12;
  }
  return map;
}

const home = { x: 0, y: 0, z: 1 };
const clamp = (z: number) => Math.max(0.32, Math.min(3.5, z));
const bend = new Map(
  Object.entries({
    owner: 12,
    location: -14,
    maintainer: -10,
    component: 9,
    operator: -19,
    manager: 24,
    employer: -13,
    supplier: 13,
    origin: -9,
    signal: 12,
  }),
);

// Clip arrow tips to the target circle. Place labels on the quadratic curve
// and leave a little more space under nodes whose captions sit above an edge.
function geometry(a: Point, b: Point, radius: number, curve: number, shift = 0) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (length < 1) {
    const h = 60 + Math.abs(curve);
    return { path: `M${a.x - 14} ${a.y - 12} c-90 -${h} 90 -${h} 30 -12`, x: a.x, y: a.y - h * 0.83 };
  }
  const cx = (a.x + b.x) / 2 - (dy * curve) / length;
  const cy = (a.y + b.y) / 2 + (dx * curve) / length;
  const t = 0.5 + (0.065 * dy) / length + shift;
  const angle = Math.atan2(b.y - cy, b.x - cx);
  const endX = b.x - (radius + 5) * Math.cos(angle),
    endY = b.y - (radius + 5) * Math.sin(angle);
  return {
    path: `M${a.x} ${a.y} Q${cx} ${cy} ${endX} ${endY}`,
    x: a.x + t * dx + 2 * (1 - t) * t * (cx - a.x - dx / 2),
    y: a.y + t * dy + 2 * (1 - t) * t * (cy - a.y - dy / 2),
  };
}

type CanvasProps = {
  data: GraphData;
  sample: boolean;
  showLabels: boolean;
  selected?: Selection;
  select: (item?: Selection) => void;
  expanded: boolean;
  onExpand: () => void;
};

export function Canvas({ data, sample, showLabels, selected, select, expanded, onExpand }: CanvasProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 900, height: 540 });
  const [view, setView] = useState(home);
  const [moved, setMoved] = useState(new Map<string, Point>());
  const [hover, setHover] = useState<string>();
  const drag = useRef<{ id?: string; x: number; y: number; start: Point; moved: boolean; pointer: number }>(
    null,
  );
  const didDrag = useRef(false);
  const availableHeight = Math.max(180, size.height - 144);
  const scale = Math.min(1, size.width / 565, availableHeight / 430);
  const width = size.width / scale;
  const height = availableHeight / scale;
  const points = useMemo(() => positions(data, sample, width, height), [data, sample, width, height]);
  const point = (id: string) => moved.get(id) ?? points.get(id)!;
  const radius = (id: string) =>
    sample && id === "Machine M-104"
      ? 36
      : data.ids.length > 24
        ? 19
        : sample && kindOf(id, sample, data.links) === "part"
          ? 24
          : 27;
  const factor = scale * view.z;
  const offset = { x: size.width / 2 + view.x, y: size.height / 2 + view.y - 4 };
  const highlighted = hover ?? (typeof selected === "string" ? selected : undefined);

  useEffect(() => {
    const el = ref.current!;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry?.contentRect.width) return;
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(el);
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const x = e.clientX - r.left - r.width / 2,
        y = e.clientY - r.top - r.height / 2 + 4;
      setView((v) => {
        const z = clamp(v.z * Math.exp(-e.deltaY * 0.0015));
        return { x: x - ((x - v.x) * z) / v.z, y: y - ((y - v.y) * z) / v.z, z };
      });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      el.removeEventListener("wheel", wheel);
    };
  }, []);

  function pointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary) return;
    const el = (e.target as Element).closest<HTMLElement>("[data-node]");
    const id = el?.dataset.node;
    didDrag.current = false;
    drag.current = {
      id,
      x: e.clientX,
      y: e.clientY,
      start: id ? point(id) : view,
      moved: false,
      pointer: e.pointerId,
    };
  }
  function pointerMove(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (!d.moved) e.currentTarget.setPointerCapture(e.pointerId);
    d.moved = didDrag.current = true;
    if (d.id) setMoved(new Map(moved).set(d.id, { x: d.start.x + dx / factor, y: d.start.y + dy / factor }));
    else setView({ ...view, x: d.start.x + dx, y: d.start.y + dy });
  }
  function fit() {
    setView(home);
    setMoved(new Map());
  }
  const lanes = new Map<string, number>();
  // Shift a caption along its edge if it would cover a node, entity name
  // or earlier caption. Crowded edges still reveal their labels on focus.
  const occupied = data.ids.flatMap((id) => {
    const { x, y } = point(id),
      r = radius(id);
    return [
      { x, y, w: r + 4, h: r + 4 },
      { x, y: y + r + 19, w: Math.min(82, id.length * 4 + 3), h: 11 },
    ];
  });
  const links = data.links.map(({ source, target, fact }) => {
    const pair = JSON.stringify([source, target].sort());
    const i = lanes.get(pair) ?? 0;
    lanes.set(pair, i + 1);
    const curve = sample
      ? width < 670 && fact.predicate === "owner"
        ? 62
        : (bend.get(fact.predicate) ?? 0)
      : (source < target ? 1 : -1) * (i % 2 ? -1 : 1) * Math.ceil(i / 2) * 66;
    const active = highlighted === source || highlighted === target || selected === fact;
    const w = Math.min(72, relation(fact, sample).length * 3.2 + 6);
    const line = (shift: number) => geometry(point(source), point(target), radius(target), curve, shift);
    let position;
    for (const shift of [0, 0.08, -0.08, 0.16, -0.16, 0.23, -0.23]) {
      const candidate = line(shift);
      if (
        !occupied.some(
          (rect) =>
            Math.abs(candidate.x - rect.x) < rect.w + w && Math.abs(candidate.y - rect.y) < rect.h + 10,
        )
      ) {
        position = candidate;
        break;
      }
    }
    if (position) occupied.push({ ...position, w, h: 11 });
    return { source, target, fact, active, crowded: !position, ...(position ?? line(0)) };
  });

  return (
    <>
      <div
        className="canvas"
        ref={ref}
        role="region"
        aria-label="Interactive knowledge graph"
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        onPointerLeave={() => {
          if (!drag.current?.moved) drag.current = null;
        }}
        onClickCapture={(e) => {
          if (didDrag.current && e.detail) {
            e.stopPropagation();
            didDrag.current = false;
          }
        }}
        onClick={() => select()}
      >
        <div
          className="world"
          style={{
            transform: `translate(${offset.x}px,${offset.y}px) scale(${factor}) translate(${-width / 2}px,${-height / 2}px)`,
          }}
        >
          <svg className="links" width={width} height={height} aria-hidden>
            <defs>
              {["base", "active", "warn"].map((id) => (
                <marker
                  key={id}
                  id={id}
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="8"
                  markerHeight="8"
                  orient="auto-start-reverse"
                  markerUnits="userSpaceOnUse"
                >
                  <path
                    d="M0 0 10 5 0 10 2 5Z"
                    fill={id === "active" ? "#b69cff" : id === "warn" ? "#f5b45a" : "#77798d"}
                  />
                </marker>
              ))}
            </defs>
            {links.map(({ path, fact, active }) => {
              const state = active ? "active" : fact.negative || fact.disputed ? "warn" : "base";
              return (
                <g key={factKey(fact)} className={state}>
                  <path d={path} className="edge" markerEnd={`url(#${state})`} />
                  <path
                    d={path}
                    className="edge-target"
                    onClick={(e) => {
                      e.stopPropagation();
                      select(fact);
                    }}
                  />
                </g>
              );
            })}
          </svg>
          {links.map(({ source, target, fact, x, y, active, crowded }) => (
            <button
              type="button"
              key={factKey(fact)}
              style={{ left: x, top: y }}
              className={`edge-label ${active ? "active" : ""} ${fact.disputed || fact.negative ? "warn" : ""} ${!active && (crowded || !showLabels || data.links.length > 36) ? "unlabeled" : ""}`}
              aria-label={source + " " + relation(fact, sample) + " " + target}
              onClick={(e) => {
                e.stopPropagation();
                select(fact);
              }}
            >
              {relation(fact, sample)}
            </button>
          ))}
          {data.ids.map((id) => {
            const { x, y } = point(id);
            const { icon: Icon, color } = kinds[kindOf(id, sample, data.links)];
            const r = radius(id);
            return (
              <button
                type="button"
                key={id}
                data-node={id}
                aria-label={id}
                aria-pressed={selected === id}
                className={"node" + (r === 36 ? " hub" : "")}
                title={id}
                style={{ left: x, top: y, "--node": color, "--r": r + "px" } as CSSProperties}
                onPointerEnter={() => setHover(id)}
                onPointerLeave={() => setHover(undefined)}
                onClick={(e) => {
                  e.stopPropagation();
                  select(id);
                }}
              >
                <span className="node-icon">
                  <Icon size={r * 0.96} strokeWidth={1.8} />
                </span>
                <span className="node-label">{id}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="zoom floating">
        <IconButton
          label="Zoom out"
          icon={Minus}
          onClick={() => setView({ ...view, z: clamp(view.z / 1.2) })}
        />
        <button aria-label="Reset zoom" onClick={() => setView(home)}>
          {Math.round(view.z * 100)}%
        </button>
        <IconButton
          label="Zoom in"
          icon={Plus}
          onClick={() => setView({ ...view, z: clamp(view.z * 1.2) })}
        />
        <i className="rule" />
        <IconButton label="Fit graph" icon={Focus} onClick={fit} />
      </div>
      <div className="expand floating">
        <IconButton
          label={expanded ? "Exit full screen" : "Expand graph"}
          icon={expanded ? Minimize : Maximize}
          onClick={onExpand}
        />
      </div>
    </>
  );
}

export function FactsTable({
  facts,
  sample,
  select,
}: {
  facts: Fact[];
  sample: boolean;
  select: (f: Fact) => void;
}) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            {["Subject", "Relationship", "Object or value", "Source"].map((t) => (
              <th key={t}>{t}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {facts.map((f) => (
            <tr key={factKey(f)} onClick={() => select(f)}>
              <td>
                <button>{f.subject}</button>
              </td>
              <td>
                {relation(f, sample)} {f.disputed && <em>Disputed</em>}
              </td>
              <td>{objectName(f)}</td>
              <td>{f.evidence[0]?.source}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
