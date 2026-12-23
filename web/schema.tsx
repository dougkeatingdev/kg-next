import { useState, type CSSProperties, type RefObject } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Database,
  Hash,
  Link2,
  LoaderCircle,
  Search,
  Shapes,
  SlidersHorizontal,
  Sparkles,
  Table2,
  ToggleLeft,
  Type,
  X,
} from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "./components/ui/popover";
import { kinds } from "./graph";
import { factKey, objectName, type Fact } from "./model";
import { IconButton } from "./shared";
import type { SchemaRow } from "./schema-model";
import type { Endpoint, SchemaState } from "./use-schema";

const filters = {
  all: "All predicates",
  relations: "Relationships",
  properties: "Properties",
  unused: "No loaded examples",
};
const valueIcons = { entity: Link2, string: Type, number: Hash, boolean: ToggleLeft };
const colors = ["#a588ff", "#60a5ff", "#39d9b2", "#f38cb7", "#f7b95b"];
const appearance = new Map(
  [kinds.company, kinds.person, kinds.site, kinds.equipment, kinds.part].map((k) => [k.label, k]),
);
function appearanceFor(endpoint: Endpoint) {
  const { name, scalar } = endpoint;
  if (scalar)
    return { icon: name === "Boolean" ? ToggleLeft : name === "Number" ? Hash : Type, color: "#77d4e5" };
  if (name === "Entity") return { icon: Shapes, color: "#aa99ef" };
  const hash = [...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0);
  return appearance.get(name) ?? { icon: Shapes, color: colors[hash % colors.length]! };
}

export function SchemaSearch({
  schema,
  search,
  inspect,
}: {
  schema: SchemaState;
  search: RefObject<HTMLInputElement | null>;
  inspect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <form
        className="search floating"
        onSubmit={(event) => {
          event.preventDefault();
          if (schema.shown.length) inspect(schema.shown[0]!.id);
        }}
      >
        <Search size={17} />
        <Input
          ref={search}
          placeholder="Search schema"
          aria-label="Search schema"
          value={schema.text}
          onChange={(e) => schema.search(e.target.value)}
        />
        {schema.text ? (
          <button type="button" aria-label="Clear schema search" onClick={() => schema.search("")}>
            <X size={16} />
          </button>
        ) : (
          <kbd>Ctrl K</kbd>
        )}
      </form>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button className="floating filters" variant="outline" aria-label="Filter schema">
            <SlidersHorizontal />
            <span>Filters</span>
            {schema.scope !== "all" && <b>1</b>}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="picker schema-filter" sideOffset={8}>
          <h3>Show predicates</h3>
          {(Object.keys(filters) as (keyof typeof filters)[]).map(
            (key) =>
              (key !== "unused" || schema.mode) && (
                <button
                  key={key}
                  className="choice"
                  aria-pressed={schema.scope === key}
                  onClick={() => {
                    schema.filter(key);
                    setOpen(false);
                  }}
                >
                  <span>{filters[key]}</span>
                  {schema.scope === key && <Check size={16} />}
                </button>
              ),
          )}
        </PopoverContent>
      </Popover>
    </>
  );
}

type Port = Endpoint & { indices: number[]; alternatives?: Endpoint[] };
function ports(rows: SchemaRow[], side: Endpoint["side"]): Port[] {
  const byName = new Map<string, Port>();
  rows.forEach((row, index) => {
    const scalar = side === "targets" && row.kind !== "entity";
    for (const name of row[side]) {
      const key = JSON.stringify([name, scalar]);
      let port = byName.get(key);
      if (!port) {
        port = { name, side, scalar, indices: [] };
        byName.set(key, port);
      }
      port.indices.push(index);
    }
  });
  // Keep the endpoints near the average position of their incident predicates.
  const middle = (p: Port) => p.indices.reduce((total, i) => total + i, 0) / p.indices.length;
  const list = [...byName.values()].sort((a, b) => middle(a) - middle(b));
  if (list.length > 16) {
    const alternatives = list.splice(15);
    list.push({
      side,
      name: alternatives.length + " more",
      scalar: false,
      alternatives,
      indices: [...new Set(alternatives.flatMap((p) => p.indices))],
    });
  }
  return list;
}
const colorVar = (color: string) => ({ "--port": color }) as CSSProperties;
const ordinate = (index: number, count: number) => ((index + 0.5) * 100) / count;

function Connections({ schema, side }: { schema: SchemaState; side: Endpoint["side"] }) {
  const [over, setOver] = useState<Port>();
  const items = ports(schema.shown, side);
  const left = side === "sources";
  const active = schema.shown.indexOf(schema.current!);
  const paths = items
    .flatMap((item, i) =>
      item.indices.map((index) => {
        const y = ordinate(i, items.length),
          other = ordinate(index, schema.shown.length);
        const [a, b] = left ? [y, other] : [other, y];
        const lit = active === index || over?.name === item.name;
        return { d: `M0 ${a} C44 ${a},56 ${b},100 ${b}`, color: appearanceFor(item).color, lit, index, i };
      }),
    )
    .sort((a, b) => Number(a.lit) - Number(b.lit));
  return (
    <>
      <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className={`schema-wires ${side}`}>
        {paths.map((p) => (
          <path
            key={p.i + "-" + p.index}
            d={p.d}
            stroke={p.color}
            className={p.lit ? "lit" : ""}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      <div className={`schema-ports ${side}`} style={{ "--port-count": items.length } as CSSProperties}>
        {items.map((item, i) => {
          const { name, indices, alternatives } = item;
          const { icon: Icon, color } = appearanceFor(item);
          const key = JSON.stringify([name, item.scalar, i]);
          const pressed =
            schema.endpoint?.side === side &&
            schema.endpoint.name === name &&
            schema.endpoint.scalar === item.scalar;
          const button = (
            <button
              type="button"
              className={"schema-port" + (indices.includes(active) ? " lit" : "")}
              style={{ top: ordinate(i, items.length) + "%", ...colorVar(color) }}
              title={name}
              aria-label={`${left ? "Subject" : "Target"} type ${name}`}
              aria-pressed={pressed}
              onMouseEnter={() => setOver(item)}
              onMouseLeave={() => setOver(undefined)}
              onClick={
                alternatives
                  ? undefined
                  : () => {
                      setOver(undefined);
                      schema.narrow(pressed ? undefined : item);
                    }
              }
            >
              <Icon size={18} />
              <span>{name}</span>
            </button>
          );
          return alternatives ? (
            <Popover key={key}>
              <PopoverTrigger asChild>{button}</PopoverTrigger>
              <PopoverContent className="picker schema-overflow">
                {alternatives.map((p) => (
                  <button
                    className="choice"
                    key={JSON.stringify([p.name, p.scalar])}
                    onClick={() => schema.narrow(p)}
                  >
                    {p.name}
                  </button>
                ))}
              </PopoverContent>
            </Popover>
          ) : (
            <div className="contents" key={key}>
              {button}
            </div>
          );
        })}
      </div>
    </>
  );
}

export function SchemaDiagram({
  schema,
  inspect,
  partial,
}: {
  schema: SchemaState;
  inspect: (id: string) => void;
  partial: boolean;
}) {
  if (schema.loading)
    return (
      <div className="empty" role="status">
        <LoaderCircle className="animate-spin" />
        Loading schema…
      </div>
    );
  if (schema.error)
    return (
      <div className="empty" role="alert">
        <h2>Couldn’t load schema</h2>
        <p>{schema.error}</p>
        <Button onClick={schema.retry}>Retry</Button>
      </div>
    );
  if (!schema.shown.length)
    return (
      <div className="empty" role="status">
        <Database />
        {schema.rows.length ? (
          <>
            <h2>No matching predicates</h2>
            <Button variant="outline" onClick={schema.reset}>
              Clear schema filters
            </Button>
          </>
        ) : (
          <>
            <h2>{schema.mode ? "No predicates defined" : "No visible predicates"}</h2>
            <p>
              {schema.mode
                ? "This catalog has no definitions at the selected revision."
                : "Reader views use the facts you can access. Try another date or refresh the graph."}
            </p>
          </>
        )}
      </div>
    );
  const { shown, endpoint } = schema;
  const number = Math.max(shown.length, ports(shown, "sources").length, ports(shown, "targets").length);
  return (
    <section className="schema-diagram" aria-label="Schema diagram">
      <div className="schema-context">
        <span className="schema-mode">{schema.mode ? schema.mode + " catalog" : "Observed schema"}</span>
        {partial && <span>Partial examples</span>}
        {schema.scope !== "all" && (
          <button onClick={() => schema.filter("all")}>
            {filters[schema.scope]} <X size={13} />
          </button>
        )}
        {endpoint && (
          <button onClick={() => schema.narrow()}>
            {endpoint.side === "sources" ? "From" : "To"} {endpoint.name}
            <X size={13} />
          </button>
        )}
        <Popover>
          <PopoverTrigger asChild>
            <button aria-label="How to read the schema">
              <CircleHelp size={15} />
            </button>
          </PopoverTrigger>
          <PopoverContent className="picker schema-note" align="start">
            <h3>Reading the schema</h3>
            <p>
              Follow a subject through a predicate to an entity or a scalar value. Select either end to filter
              by type.
            </p>
            <p>
              {schema.mode
                ? "The catalog defines value kinds and cardinality. One allows a single value and Set allows multiple values."
                : "Your reader view shows predicates from authorized facts only. Catalog definitions and cardinality aren’t available."}
            </p>
            <p>
              Entity types come from the loaded examples. Entity means no specific type is known. The diagram
              shows possible endpoints independently.
            </p>
          </PopoverContent>
        </Popover>
        {schema.pages > 1 && (
          <div className="schema-pages">
            <IconButton
              label="Previous predicates"
              icon={ChevronLeft}
              disabled={!schema.page}
              onClick={() => schema.setPage(schema.page - 1)}
            />
            {schema.page + 1} / {schema.pages}
            <IconButton
              label="Next predicates"
              icon={ChevronRight}
              disabled={schema.page + 1 === schema.pages}
              onClick={() => schema.setPage(schema.page + 1)}
            />
          </div>
        )}
      </div>
      <div className="schema-head">
        <span>Subject type</span>
        <ArrowRight />
        <span>Predicate</span>
        <ArrowRight />
        <span>Target type</span>
      </div>
      <div className="schema-scroll">
        <div className="schema-plot" style={{ "--rows": number } as CSSProperties}>
          <Connections schema={schema} side="sources" />
          <Connections schema={schema} side="targets" />
          <div className="predicates">
            {shown.map((row, i) => {
              const Icon = valueIcons[row.kind];
              return (
                <button
                  type="button"
                  key={row.id}
                  title={row.id}
                  aria-label={row.id}
                  aria-pressed={schema.active === row}
                  className={`predicate ${schema.current === row ? "lit" : ""} ${row.facts.length ? "" : "unseen"}`}
                  style={{ top: ordinate(i, shown.length) + "%" }}
                  onClick={() => inspect(row.id)}
                  onMouseEnter={() => schema.setFocus(row.id)}
                  onMouseLeave={() => schema.setFocus(undefined)}
                  onFocus={() => schema.setFocus(row.id)}
                  onBlur={() => schema.setFocus(undefined)}
                >
                  <Icon size={15} />
                  <span>{row.id}</span>
                  {row.cardinality && <small>{row.cardinality === "one" ? "One" : "Set"}</small>}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}

export function SchemaStatus({ schema }: { schema: SchemaState }) {
  const relationships = schema.matches.filter((p) => p.kind === "entity").length;
  return (
    <div className="schema-status">
      <div className="totals">
        <span>
          {relationships} {relationships === 1 ? "relationship" : "relationships"}
        </span>
        <i />
        <span>
          {schema.matches.length - relationships}{" "}
          {schema.matches.length - relationships === 1 ? "property" : "properties"}
        </span>
      </div>
      <span>{schema.mode ? "Entity types from examples" : "Visible examples only"}</span>
    </div>
  );
}

export function SchemaDetails({
  row,
  close,
  chat,
  openFact,
  openTable,
}: {
  row: SchemaRow;
  close: () => void;
  chat: () => void;
  openFact: (f: Fact) => void;
  openTable: () => void;
}) {
  const Icon = valueIcons[row.kind];
  return (
    <section className="details">
      <div className="panel-header">
        <h2>Predicate details</h2>
        <IconButton icon={Sparkles} label="Open graph assistant" onClick={chat} />
        <IconButton icon={X} label="Close predicate details" onClick={close} />
      </div>
      <div className="detail-content schema-details">
        <div className="entity-title">
          <span>
            <Icon size={22} />
          </span>
          <div>
            <h2>{row.id}</h2>
            <small>{row.kind === "entity" ? "Relationship" : "Property"}</small>
          </div>
        </div>
        {row.description && <p>{row.description}</p>}
        <dl>
          <dt>Value kind</dt>
          <dd>{row.kind}</dd>
          <dt>Cardinality</dt>
          <dd>
            {!row.cardinality ? "Not disclosed" : row.cardinality === "one" ? "One value" : "Set of values"}
          </dd>
          {row.unit && (
            <>
              <dt>Unit</dt>
              <dd>{row.unit}</dd>
            </>
          )}
          {!!row.aliases.length && (
            <>
              <dt>Aliases</dt>
              <dd>{row.aliases.join(", ")}</dd>
            </>
          )}
        </dl>
        {row.facts.some((f) => !f.negative && !f.disputed) && (
          <>
            <h3>Observed types</h3>
            <div className="schema-types">
              <div>{row.sources.join(", ")}</div>
              <ArrowRight size={15} />
              <div>{row.targets.join(", ")}</div>
            </div>
          </>
        )}
        <div className="detail-group">
          <h3>
            Examples{" "}
            <small>
              {row.facts.length > 6 ? "6 of " : ""}
              {row.facts.length}
            </small>
          </h3>
          {row.facts.slice(0, 6).map((f) => (
            <button key={factKey(f)} onClick={() => openFact(f)}>
              <span>
                <small>
                  {f.subject}
                  {f.disputed && " · disputed"}
                </small>
                {f.negative && "Not "}
                {objectName(f)}
              </span>
              <ArrowUpRight />
            </button>
          ))}
          {!row.facts.length && <p>No examples in the loaded facts for this date.</p>}
        </div>
        {!!row.facts.length && (
          <Button className="ask-entity" variant="outline" onClick={openTable}>
            <Table2 />
            View in table
          </Button>
        )}
      </div>
    </section>
  );
}
