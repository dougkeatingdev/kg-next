import { expect, test } from "bun:test";
import { layout } from "../web/layout";

const ids = Array.from({ length: 60 }, (_, i) => String(i));
const chain = ids.slice(1).map((target, i) => ({ source: String(i), target }));

test("empty, singleton and two-node graphs use the available space", () => {
  expect(layout([], [], 800, 480).size).toBe(0);
  expect(layout(["a"], [], 800, 480).get("a")).toEqual({ x: 400, y: 240 });
  expect([...layout(["a", "b"], [], 480, 800).values()].map((p) => p.y).sort()).toEqual([0, 800]);
});

test("duplicate, reverse, dangling and self links leave the geometry unchanged", () => {
  const nodes = ids.slice(0, 10);
  const edges = [chain[0]!, chain[3]!];
  expect(
    layout(
      nodes,
      [...edges, ...edges, chain[15]!, { source: "1", target: "0" }, { source: "1", target: "1" }],
      800,
      480,
    ),
  ).toEqual(layout(nodes, edges, 800, 480));
});

test("a hub stays near the center with room for its neighbors", () => {
  const nodes = ids.slice(0, 15);
  const positions = layout(
    nodes,
    nodes.slice(1).map((target) => ({ source: "0", target })),
    800,
    480,
  );
  const hub = positions.get("0")!;
  expect(Math.hypot(hub.x - 400, hub.y - 240)).toBeLessThan(60);
  const points = [...positions.values()];
  for (const [i, a] of points.entries()) {
    for (const b of points.slice(i + 1)) {
      expect(Math.max(Math.abs(a.x - b.x) / 110, Math.abs(a.y - b.y) / 85)).toBeGreaterThan(1);
    }
  }
});

test("long chains, isolates and dense graphs are repeatable and bounded", () => {
  const extra = Array.from({ length: 90 }, (_, i) => ({
    source: String(i % 60),
    target: String((i * 7 + 13) % 59),
  }));
  for (const edges of [chain, [], [...chain, ...extra]]) {
    const positions = layout(ids, edges, 800, 480);
    expect(positions).toEqual(layout(ids, edges, 800, 480));
    expect(positions.size).toBe(60);
    for (const { x, y } of positions.values()) {
      expect(x >= 0 && x <= 800 && y >= 0 && y <= 480).toBe(true);
    }
  }
});
