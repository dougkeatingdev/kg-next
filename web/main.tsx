import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  CircleHelp,
  Database,
  LoaderCircle,
  PanelRightClose,
  RefreshCw,
  Workflow,
  Search,
  Sparkles,
  SquarePen,
  Table2,
  Waypoints,
  X,
} from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { TooltipProvider } from "./components/ui/tooltip";
import { Brand, Constellation, IconButton, Modal } from "./shared";
import { ConnectionForm, Coordinates, Filters, formatDate, Modes, SourcePicker, today } from "./controls";
import { Canvas, FactsTable, kinds, kindOf, type Selection } from "./graph";
import { Details, Evidence } from "./details";
import { Thread } from "./thread";
import { SchemaDetails, SchemaDiagram, SchemaSearch, SchemaStatus } from "./schema";
import { useSchema } from "./use-schema";
import {
  coordinate,
  filterFacts,
  network,
  post,
  prompts,
  unpack,
  type Answer,
  type Citation,
  type Connection,
  type Coordinate,
  type Fact,
  type Result,
} from "./model";

type RequestView = { date: string; version?: Coordinate; query?: string };
type Loaded = { result: Result; date: string; query?: string };
const views = { Graph: Waypoints, Table: Table2, Schema: Workflow };
type View = keyof typeof views;
const linkedView = (): View =>
  location.hash === "#schema" ? "Schema" : location.hash === "#table" ? "Table" : "Graph";

function Explorer({ connection, connect }: { connection: Connection; connect: (next: Connection) => void }) {
  const sample = !connection;
  const [request, load] = useState<RequestView>({ date: sample ? "2026-05-15" : today() });
  const [loaded, setLoaded] = useState<Loaded>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [modal, setModal] = useState<"connect" | "mode" | "help">();
  const [source, setSource] = useState<Fact["evidence"][number] | Citation>();
  const [text, setText] = useState("");
  const [hidden, setHidden] = useState(new Set<string>());
  const [showLabels, setShowLabels] = useState(true);
  const [view, setView] = useState<View>(linkedView);
  const table = view === "Table",
    showingSchema = view === "Schema";
  const [expanded, setExpanded] = useState(false);
  const [panel, setPanel] = useState(() => !matchMedia("(max-width: 900px)").matches);
  const [selected, setSelected] = useState<Selection>();
  const [useModel, setUseModel] = useState(false);
  const [session, setSession] = useState(0);
  const [draft, setDraft] = useState<{ text: string }>();
  const search = useRef<HTMLInputElement>(null);
  const result = loaded?.result;
  const date = loaded?.date ?? request.date;
  const facts = useMemo(() => (result ? unpack(result) : []), [result]);
  const schema = useSchema(showingSchema, connection, result, date, facts);
  const predicate = showingSchema ? schema.active : undefined;
  function switchView(next: View) {
    if (next === view) return;
    setSelected(undefined);
    setExpanded(false);
    setView(next);
    if (next === "Schema") schema.select(undefined);
    const hash = next === "Graph" ? "" : "#" + next.toLowerCase();
    history.replaceState(null, "", location.pathname + location.search + hash);
  }
  useEffect(() => {
    const sync = () => {
      setView(linkedView());
      setSelected(undefined);
      setExpanded(false);
    };
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const inspect = (id: string) => {
    schema.select(id);
    setPanel(true);
  };

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    const { date, version, query } = request;
    post<Result>(connection, "query", { at: date, limit: 500, ...version, query }, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setLoaded({ result, date, query });
        setSelected(undefined);
        setHidden(new Set());
        setText("");
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message || "Could not load graph.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [request, connection]);

  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (e.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (matchMedia("(max-width: 900px)").matches) setPanel(false);
        search.current?.select();
      }
      if (e.key === "Escape") {
        if (showingSchema && (schema.text || schema.endpoint || schema.scope !== "all")) schema.reset();
        else if (showingSchema && panel && predicate) {
          schema.select(null);
          if (matchMedia("(max-width: 900px)").matches) setPanel(false);
        } else if (selected) setSelected(undefined);
        else if (expanded) setExpanded(false);
        else if (matchMedia("(max-width: 900px)").matches) setPanel(false);
        else if (text) setText("");
      }
    }
    // Read dialog state before Radix dismisses the topmost layer on Escape.
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [expanded, selected, text, schema, panel, predicate, showingSchema]);

  const predicates = useMemo(() => [...new Set(facts.map((f) => f.predicate))].sort(), [facts]);
  const visible = useMemo(() => filterFacts(facts, text, hidden, sample), [facts, text, hidden, sample]);
  const data = useMemo(() => network(visible), [visible]);
  const citedFact =
    source && "assertion" in source && source.kind === "fact"
      ? visible.find(
          (f) =>
            f.id === source.assertion &&
            f.subject === source.subject &&
            f.from < source.to &&
            f.to > source.from &&
            f.evidence.some((e) => e.digest === source.digest),
        )
      : undefined;
  const suggestions = useMemo(() => prompts(facts, sample), [facts, sample]);
  const legend = Object.entries(kinds).filter(([kind]) =>
    data.ids.some((id) => kindOf(id, sample, data.links) === kind),
  );
  const title = sample ? "Asset register" : (result?.graph ?? "Local graph");
  const close = () => setModal(undefined);
  const select = (item?: Selection) => {
    if (item) {
      setExpanded(false);
      setPanel(true);
    } else if (selected && matchMedia("(max-width: 900px)").matches) setPanel(false);
    setSelected(item);
  };
  const ask = async (question: string, signal: AbortSignal) => {
    if (!result || busy) throw new Error("Wait for the graph to load, then ask again.");
    return post<Answer>(connection, "ask", { question, at: date, ...coordinate(result), useModel }, signal);
  };
  const change = (at: string, k?: number) => {
    const version =
      k !== undefined ? { k } : result?.snapshot && at !== date ? coordinate(result) : undefined;
    load({ date: at, version, query: loaded?.query });
  };
  const resetSearch = () => {
    setText("");
    setHidden(new Set());
    if (loaded?.query && result) load({ date, version: coordinate(result) });
  };
  const showChat = () => {
    schema.select(null);
    setPanel(true);
    setSelected(undefined);
    setExpanded(false);
  };

  return (
    <main className={`app ${expanded ? "expanded" : ""} ${panel ? "panel-open" : ""}`}>
      <header className="topbar">
        <Brand />
        <i className="rule" />
        <SourcePicker
          name={title}
          sample={sample}
          connect={() => setModal("connect")}
          disconnect={() => connect(null)}
        />
        {sample && <span className="sample-badge">Sample</span>}
        <Coordinates date={date} result={result} change={change} sample={sample} />
        <i className="rule right-rule" />
        <div className="tools">
          <IconButton
            label="Refresh to latest revision"
            icon={RefreshCw}
            disabled={busy}
            onClick={() => change(date)}
          />
          <IconButton label="Help and shortcuts" icon={CircleHelp} onClick={() => setModal("help")} />
        </div>
        {!panel && (
          <Button className="open-chat" onClick={showChat} aria-label="Open graph assistant">
            <Sparkles />
            <span>Ask graph</span>
          </Button>
        )}
      </header>
      <div className="workspace">
        <section className="visual" aria-label="Graph explorer">
          <div className="board">
            <div className="toolbar">
              {showingSchema ? (
                <SchemaSearch search={search} schema={schema} inspect={inspect} />
              ) : (
                <>
                  <form
                    className="search floating"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (result && text.trim() && (result.truncated || !visible.length))
                        load({ date, version: coordinate(result), query: text.trim() });
                      else if (visible[0]) {
                        const id = data.ids.find((id) => id.toLowerCase() === text.trim().toLowerCase());
                        select(id ?? visible[0]);
                      }
                    }}
                  >
                    <Search size={17} />
                    <Input
                      ref={search}
                      placeholder="Search entities or relationships"
                      value={text}
                      maxLength={256}
                      aria-label="Search entities or relationships"
                      onChange={(e) => {
                        setText(e.target.value);
                        setSelected(undefined);
                      }}
                    />
                    {text ? (
                      <button type="button" aria-label="Clear search" onClick={() => setText("")}>
                        <X size={16} />
                      </button>
                    ) : (
                      <kbd>Ctrl K</kbd>
                    )}
                  </form>
                  <Filters
                    predicates={predicates}
                    hidden={hidden}
                    update={(h) => {
                      setHidden(h);
                      setSelected(undefined);
                    }}
                    showLabels={showLabels}
                    toggleLabels={() => setShowLabels(!showLabels)}
                  />
                </>
              )}
              <div className="switch floating" role="group" aria-label="View">
                {(Object.keys(views) as View[]).map((name) => {
                  const Icon = views[name];
                  return (
                    <Button
                      key={name}
                      size="sm"
                      variant="ghost"
                      aria-label={name}
                      title={name}
                      aria-pressed={view === name}
                      onClick={() => switchView(name)}
                    >
                      <Icon />
                      <span>{name}</span>
                    </Button>
                  );
                })}
              </div>
            </div>
            {showingSchema && !busy && !error && (
              <SchemaDiagram
                schema={schema}
                inspect={inspect}
                partial={!!(result?.truncated || result?.historicalGap || loaded?.query)}
              />
            )}
            {!showingSchema &&
              (loaded?.query || result?.truncated || result?.historicalGap || (!table && data.limited)) && (
                <div className="notice">
                  {loaded?.query && (
                    <button onClick={resetSearch}>
                      {loaded.query} <X size={13} />
                    </button>
                  )}
                  {result?.historicalGap && <span>History incomplete</span>}
                  {result?.truncated && <span>First 500 results · Press Enter to search all facts</span>}
                  {!table && data.limited && (
                    <button onClick={() => switchView("Table")}>Graph limited · View all loaded facts</button>
                  )}
                </div>
              )}
            {!showingSchema &&
              !!visible.length &&
              (table ? (
                <FactsTable facts={visible} sample={sample} select={select} />
              ) : (
                <Canvas
                  data={data}
                  sample={sample}
                  selected={selected}
                  select={select}
                  showLabels={showLabels}
                  expanded={expanded}
                  onExpand={() => setExpanded(!expanded)}
                />
              ))}
            {(busy || (!showingSchema && !visible.length) || error) && (
              <div className="empty" role="status">
                {busy ? (
                  <>
                    <LoaderCircle className="animate-spin" />
                    Loading graph…
                  </>
                ) : error ? (
                  <>
                    <h2>Couldn’t load graph</h2>
                    <p>{error}</p>
                    <div className="row">
                      {result && (
                        <Button variant="outline" onClick={() => setError("")}>
                          Back to graph
                        </Button>
                      )}
                      <Button onClick={() => load({ ...request })}>Retry</Button>
                    </div>
                  </>
                ) : (
                  <>
                    <Database />
                    <h2>
                      {text || hidden.size || loaded?.query ? "No matching facts" : "No facts for this date"}
                    </h2>
                    {text || hidden.size || loaded?.query ? (
                      <Button variant="outline" onClick={resetSearch}>
                        Clear filters and search
                      </Button>
                    ) : (
                      <p>Choose another date or revision, or select a different graph.</p>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
          <footer className="statusbar">
            {showingSchema ? (
              <SchemaStatus schema={schema} />
            ) : (
              <>
                <div className="totals">
                  {table ? (
                    <span>{visible.length} facts</span>
                  ) : (
                    <>
                      <span>{data.ids.length} entities</span>
                      <i /> <span>{data.links.length} relationships</span>
                    </>
                  )}
                </div>
                <div className="legend">
                  {legend.map(([name, kind]) => (
                    <span key={name}>
                      <i style={{ backgroundColor: kind.color }} />
                      {kind.label}
                    </span>
                  ))}
                </div>
              </>
            )}
          </footer>
        </section>
        <aside className="assistant" aria-label="Graph assistant">
          {predicate && (
            <SchemaDetails
              row={predicate}
              key={predicate.id}
              close={() => {
                schema.select(null);
                if (matchMedia("(max-width: 900px)").matches) setPanel(false);
              }}
              chat={showChat}
              openFact={(fact) => {
                setHidden(new Set());
                setText("");
                switchView("Graph");
                select(fact);
              }}
              openTable={() => {
                setText("");
                setHidden(new Set(predicates.filter((id) => id !== predicate.id)));
                switchView("Table");
                if (matchMedia("(max-width: 900px)").matches) setPanel(false);
              }}
            />
          )}
          {selected && (
            <Details
              selected={selected}
              key={typeof selected === "string" ? selected : selected.id}
              sample={sample}
              links={data.links}
              facts={facts}
              select={select}
              showSource={setSource}
              showChat={showChat}
              ask={(text) => {
                setDraft({ text });
                showChat();
              }}
            />
          )}
          <div className="conversation" hidden={!!selected || !!predicate}>
            <div className="panel-header">
              <h2>
                <Sparkles />
                Graph assistant
              </h2>
              <IconButton
                icon={SquarePen}
                label="New conversation"
                onClick={() => {
                  setDraft(undefined);
                  setSession((s) => s + 1);
                }}
              />
              <IconButton icon={PanelRightClose} label="Close assistant" onClick={() => setPanel(false)} />
            </div>
            <Thread
              key={session}
              ask={ask}
              suggestions={suggestions}
              onCitation={setSource}
              useModel={useModel}
              viewLabel={
                formatDate(date) +
                (result?.k !== undefined ? " · Revision " + result.k : " · Reader snapshot")
              }
              onMode={() => setModal("mode")}
              draft={draft}
              illustration={<Constellation />}
            />
          </div>
        </aside>
      </div>
      {modal === "connect" && <ConnectionForm onConnect={connect} close={close} />}
      {modal === "mode" && <Modes sample={sample} useModel={useModel} change={setUseModel} close={close} />}
      {modal === "help" && (
        <Modal
          title="Explore the graph"
          description="Use the same date and knowledge revision for browsing and questions."
          close={close}
        >
          <div className="guide">
            <h3>Inspect the evidence</h3>
            <p>
              Select an entity to see its properties and connections. Select a relationship or a numbered
              citation to read the source passage.
            </p>
            <h3>Navigate</h3>
            <p>
              Drag an entity to move it, drag the background to pan and scroll to zoom. Use Fit graph to
              restore the layout. Press Ctrl K to search and Escape to close details.
            </p>
            <h3>Ask a question</h3>
            <p>
              Try “Who owns Machine M-104?” or “Find Maya Chen” in the sample. Local lookup handles individual
              questions. Include the entity name each time.
            </p>
            <h3>Explore the schema</h3>
            <p>
              Choose Schema to trace subject types through predicates to target types. Select a type to filter
              or a predicate to inspect its definition and examples.
            </p>
            <h3>Travel through time</h3>
            <p>
              On May 15, 2026, compare revisions 7 and 8 of the sample. A correction changes who owned the
              machine that quarter.
            </p>
          </div>
        </Modal>
      )}
      {source && (
        <Evidence
          source={source}
          close={() => setSource(undefined)}
          inspect={
            citedFact
              ? () => {
                  setSource(undefined);
                  switchView("Graph");
                  select(citedFact);
                }
              : undefined
          }
        />
      )}
    </main>
  );
}

function App() {
  const [session, setSession] = useState<{ connection: Connection; id: number }>({ connection: null, id: 0 });
  return (
    <TooltipProvider delayDuration={350}>
      <Explorer
        key={session.id}
        connection={session.connection}
        connect={(connection) => setSession({ connection, id: session.id + 1 })}
      />
    </TooltipProvider>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
