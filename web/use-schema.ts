import { useEffect, useMemo, useState } from "react";
import { coordinate, post, type Connection, type Fact, type Result } from "./model";
import { matchesSchema, schemaRows, type SchemaResponse, type SchemaRow } from "./schema-model";
import { sampleType } from "./graph";

type Scope = "all" | "relations" | "properties" | "unused";
export type Endpoint = { side: "sources" | "targets"; name: string; scalar: boolean };
type Read = { result: Result; value?: SchemaResponse; error?: string };
const pageSize = 16;

function orderRows(rows: SchemaRow[]) {
  // Keep each subject's predicates together. Within a group, put shared
  // targets near the other groups that use them to reduce line crossings.
  const groups = Map.groupBy(rows, (r) => JSON.stringify(r.sources));
  const sorted = [...groups.values()].sort(
    (a, b) => a.length - b.length || a[0]!.sources.join().localeCompare(b[0]!.sources.join()),
  );
  const position = new Map<string, { total: number; count: number }>();
  for (const [i, group] of sorted.entries()) {
    for (const row of group)
      for (const name of row.targets) {
        const target = position.get(name) ?? { total: 0, count: 0 };
        target.total += i;
        target.count++;
        position.set(name, target);
      }
  }
  const center = (row: SchemaRow) =>
    row.targets.reduce((sum, name) => {
      const target = position.get(name)!;
      return sum + target.total / target.count;
    }, 0) / row.targets.length;
  for (const group of sorted) {
    group.sort(
      (a, b) =>
        Number(a.kind !== "entity") - Number(b.kind !== "entity") ||
        center(a) - center(b) ||
        a.targets.join().localeCompare(b.targets.join()) ||
        a.id.localeCompare(b.id),
    );
  }
  return sorted.flat();
}

export function useSchema(
  enabled: boolean,
  connection: Connection,
  result: Result | undefined,
  date: string,
  facts: Fact[],
) {
  const [read, setRead] = useState<Read>();
  const [attempt, retry] = useState(0);
  const [text, setText] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const [endpoint, setEndpoint] = useState<Endpoint>();
  const [page, setPage] = useState(0);
  // null leaves the assistant visible, undefined selects a default on desktop.
  const [choice, select] = useState<string | null>();
  const [focus, setFocus] = useState<string>();
  useEffect(() => {
    if (!enabled || !result) return;
    const controller = new AbortController();
    setRead(undefined);
    const ids = new Set<string>();
    for (const f of facts) {
      ids.add(f.subject);
      if ("entity" in f.value) ids.add(f.value.entity);
    }
    // A query can include additional competing facts outside the normal hit
    // limit. Request their memberships in bounded, snapshot-pinned batches.
    const entities = [...ids];
    async function load(current: Result) {
      const payload = { at: date, ...coordinate(current) };
      const value = await post<SchemaResponse>(
        connection,
        "schema/view",
        {
          ...payload,
          entities: connection ? entities.slice(0, 1000) : [],
        },
        controller.signal,
      );
      for (let start = 1000; start < entities.length; start += 1000) {
        const more = await post<SchemaResponse>(
          connection,
          "schema/view",
          {
            ...payload,
            entities: entities.slice(start, start + 1000),
          },
          controller.signal,
        );
        value.memberships = value.memberships.concat(more.memberships);
      }
      if (!controller.signal.aborted) setRead({ result: current, value });
    }
    load(result).catch((error) => {
      if (!controller.signal.aborted)
        setRead({ result, error: error.message || "Could not read the schema." });
    });
    return () => controller.abort();
  }, [enabled, result, connection, date, facts, attempt]);

  const state = enabled && result && read?.result === result ? read : undefined;
  const rows = useMemo(
    () =>
      state?.value ? orderRows(schemaRows(facts, state.value, connection ? undefined : sampleType)) : [],
    [state, connection, facts],
  );
  const matches = useMemo(
    () =>
      rows.filter((row) => {
        if (scope === "relations" && row.kind !== "entity") return false;
        if (scope === "properties" && row.kind === "entity") return false;
        if (scope === "unused" && row.facts.length) return false;
        if (
          endpoint &&
          (!row[endpoint.side].includes(endpoint.name) ||
            (endpoint.side === "targets" && (row.kind !== "entity") !== endpoint.scalar))
        )
          return false;
        return matchesSchema(row, text);
      }),
    [rows, scope, endpoint, text],
  );

  const pages = Math.ceil(matches.length / pageSize);
  const index = Math.max(0, Math.min(page, pages - 1));
  const shown = matches.slice(index * pageSize, (index + 1) * pageSize);
  const preferred = !connection && shown.find((r) => r.id === "owner");
  const active =
    choice === null ? undefined : shown.find((row) => row.id === choice) || preferred || shown[0];
  const current = shown.find((row) => row.id === focus) ?? active;

  function reset() {
    setPage(0);
    setScope("all");
    setText("");
    setEndpoint(undefined);
    setFocus(undefined);
  }
  useEffect(() => {
    reset();
  }, [result, enabled]);

  return {
    rows,
    shown,
    matches,
    active,
    current,
    select,
    setFocus,
    reset,
    error: state?.error,
    loading: !state,
    retry: () => retry((x) => x + 1),
    mode: state?.value?.catalog?.mode,
    scope,
    filter: (value: Scope) => {
      setScope(value);
      setPage(0);
    },
    endpoint,
    narrow: (value?: Endpoint) => {
      setEndpoint(value);
      setPage(0);
    },
    text,
    search: (value: string) => {
      setText(value);
      setPage(0);
    },
    page: index,
    pages,
    setPage,
  };
}
export type SchemaState = ReturnType<typeof useSchema>;
