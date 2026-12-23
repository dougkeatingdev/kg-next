import { useState, type ReactNode } from "react";
import {
  CalendarDays,
  Check,
  ChevronDown,
  Database,
  GitBranch,
  Plug,
  SlidersHorizontal,
  Unplug,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "./components/ui/popover";
import { Input } from "./components/ui/input";
import { Button } from "./components/ui/button";
import { Modal } from "./shared";
import { post, type Connection, type Result } from "./model";

export const today = () => new Date().toISOString().slice(0, 10);
export const formatDate = (value: string) =>
  new Date(value).toLocaleDateString("en-US", {
    dateStyle: "medium",
    timeZone: "UTC",
  });

function Picker({
  trigger,
  children,
  label,
  align = "end",
}: {
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  label: string;
  align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align={align}
        collisionPadding={10}
        sideOffset={8}
        className="picker"
        aria-label={label}
      >
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}

export function SourcePicker({
  name,
  sample,
  connect,
  disconnect,
}: {
  name: string;
  sample: boolean;
  connect: () => void;
  disconnect: () => void;
}) {
  return (
    <Picker
      label="Data source"
      align="start"
      trigger={
        <Button variant="ghost" className="source">
          <Database />
          <span>{name}</span>
          <ChevronDown />
        </Button>
      }
    >
      {(close) => (
        <>
          <h3>Data source</h3>
          <button
            className="choice"
            onClick={() => {
              close();
              if (!sample) disconnect();
            }}
          >
            <Database size={16} />
            <span>
              Asset register<small>Isolated sample graph</small>
            </span>
            {sample && <Check size={16} />}
          </button>
          <button
            className="choice"
            onClick={() => {
              close();
              connect();
            }}
          >
            <Plug size={16} />
            <span>
              {sample ? "Connect to local graph" : "Change connection"}
              <small>Use a kg-next access token</small>
            </span>
          </button>
          {!sample && (
            <button
              className="choice"
              onClick={() => {
                close();
                disconnect();
              }}
            >
              <Unplug size={16} />
              Disconnect
            </button>
          )}
        </>
      )}
    </Picker>
  );
}

export function ConnectionForm({
  close,
  onConnect,
}: {
  close: () => void;
  onConnect: (value: Connection) => void;
}) {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [controller] = useState(() => new AbortController());
  return (
    <Modal
      title="Connect to local graph"
      description="Use a reader or administrator token for this server. It stays in memory until you disconnect or reload."
      close={() => {
        controller.abort();
        close();
      }}
    >
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const value = {
            token: String(data.get("token")).trim(),
            scopes: String(data.get("scopes")).trim(),
          };
          setPending(true);
          setError("");
          try {
            await post(value, "query", { limit: 1, at: today() }, controller.signal);
            if (!controller.signal.aborted) onConnect(value);
          } catch (err) {
            if (!controller.signal.aborted)
              setError(err instanceof Error ? err.message : "Could not connect.");
          } finally {
            setPending(false);
          }
        }}
      >
        <label>
          Access token
          <Input name="token" autoComplete="off" type="password" required maxLength={256} />
        </label>
        <label>
          Scopes for administrators
          <Input name="scopes" placeholder="public" autoComplete="off" />
        </label>
        <p>Separate scopes with commas. Reader tokens use the scopes granted by the server.</p>
        {error && <div role="alert">{error}</div>}
        <Button type="submit" disabled={pending}>
          {pending ? "Connecting…" : "Connect"}
        </Button>
      </form>
    </Modal>
  );
}

export function Coordinates({
  date,
  result,
  change,
  sample,
}: {
  date: string;
  result?: Result;
  change: (at: string, k?: number) => void;
  sample: boolean;
}) {
  return (
    <div className="coordinates">
      <Picker
        label="Valid date"
        trigger={
          <Button variant="outline" className="coordinate" title="Valid date">
            <CalendarDays />
            <span>{formatDate(date)}</span>
            <ChevronDown />
          </Button>
        }
      >
        {(close) => (
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              change(String(new FormData(e.currentTarget).get("date")), result?.k);
              close();
            }}
          >
            <label>
              Valid on
              <Input type="date" name="date" defaultValue={date} required max="9999-12-31" />
            </label>
            <p>Show facts effective on this UTC date.</p>
            <div className="row">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  change(today(), result?.k);
                  close();
                }}
              >
                Today
              </Button>
              <Button type="submit">Apply date</Button>
            </div>
          </form>
        )}
      </Picker>
      <Picker
        label="Knowledge revision"
        trigger={
          <Button variant="outline" className="coordinate revision" title="Knowledge revision">
            <GitBranch />
            <span>
              {result?.snapshot ? (
                "Snapshot"
              ) : (
                <>
                  <span className="wide">Revision </span>
                  <span className="short">Rev </span>
                  {result?.k ?? "…"}
                </>
              )}
            </span>
            <ChevronDown />
          </Button>
        }
      >
        {(close) => (
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              change(date, Number(new FormData(e.currentTarget).get("revision")));
              close();
            }}
          >
            {result?.snapshot ? (
              <p>This view uses a reader snapshot. Refresh to load the latest authorized facts.</p>
            ) : (
              <>
                <label>
                  Known at revision
                  <Input
                    name="revision"
                    type="number"
                    min={0}
                    max={sample ? 8 : undefined}
                    required
                    defaultValue={result?.k}
                  />
                </label>
                <p>
                  {sample
                    ? "Compare revisions 7 and 8 on May 15 to see the ownership correction."
                    : "Look back at the facts known at this revision."}
                </p>
              </>
            )}
            <div className="row">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  change(date);
                  close();
                }}
              >
                Latest
              </Button>
              {!result?.snapshot && <Button type="submit">Apply revision</Button>}
            </div>
          </form>
        )}
      </Picker>
    </div>
  );
}

export function Filters({
  predicates,
  hidden,
  update,
  showLabels,
  toggleLabels,
}: {
  predicates: string[];
  hidden: Set<string>;
  update: (hidden: Set<string>) => void;
  showLabels: boolean;
  toggleLabels: () => void;
}) {
  return (
    <Picker
      label="Filters"
      align="start"
      trigger={
        <Button variant="outline" className="filters floating" aria-label="Filters">
          <SlidersHorizontal />
          <span>Filters</span>
          {!!hidden.size && <b>{hidden.size}</b>}
        </Button>
      }
    >
      {() => (
        <>
          <div className="row">
            <h3>Relationships and properties</h3>
            <button className="text-action" onClick={() => update(new Set())}>
              Reset
            </button>
          </div>
          <div className="checklist">
            {predicates.map((id) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={!hidden.has(id)}
                  onChange={() => {
                    const next = new Set(hidden);
                    if (next.has(id)) next.delete(id);
                    else next.add(id);
                    update(next);
                  }}
                />
                {id.replaceAll("_", " ")}
              </label>
            ))}
          </div>
          <label className="label-toggle">
            <input type="checkbox" checked={showLabels} onChange={toggleLabels} />
            Show edge labels
          </label>
        </>
      )}
    </Picker>
  );
}

export function Modes({
  sample,
  useModel,
  change,
  close,
}: {
  sample: boolean;
  useModel: boolean;
  change: (value: boolean) => void;
  close: () => void;
}) {
  return (
    <Modal
      title="Answer mode"
      description="Questions use the displayed date and knowledge snapshot. Canvas filters only affect what you see."
      close={close}
    >
      <button
        className="choice mode"
        onClick={() => {
          change(false);
          close();
        }}
      >
        <span>
          Local graph
          <small>
            Look up a property, follow a relationship or search for a name. Each question stands alone.
          </small>
        </span>
        {!useModel && <Check size={18} />}
      </button>
      <button
        className="choice mode"
        disabled={sample}
        onClick={() => {
          change(true);
          close();
        }}
      >
        <span>
          OpenRouter
          <small>
            {sample
              ? "Available only on a connected graph with model access enabled."
              : "Send questions, predicate names and candidate facts to the configured model for planning and evidence selection. Requires server approval for your scopes."}
          </small>
        </span>
        {useModel && <Check size={18} />}
      </button>
    </Modal>
  );
}
