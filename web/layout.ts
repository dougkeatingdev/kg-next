type Point = { x: number; y: number };

export function layout(
  ids: string[],
  edges: { source: string; target: string }[],
  width: number,
  height: number,
): Map<string, Point> {
  const neighbors = new Map(ids.map((id) => [id, new Set<string>()]));
  for (const { source, target } of edges) {
    if (source === target || !neighbors.has(source) || !neighbors.has(target)) continue;
    neighbors.get(source)!.add(target);
    neighbors.get(target)!.add(source);
  }
  const n = neighbors.size;
  if (n <= 1) return new Map(ids.map((id) => [id, { x: width / 2, y: height / 2 }]));

  // Work in label-sized units so vertically stacked nodes can sit closer together.
  const w = width / 120;
  const h = height / 90;
  const nodes = Array.from(neighbors, ([id, links], i) => {
    const angle = (2 * Math.PI * i) / n;
    const radius = Math.sqrt(n / (1 + links.size));
    return { id, links, x: radius * Math.cos(angle), y: radius * Math.sin(angle), dx: 0, dy: 0 };
  });

  const pairs = nodes.flatMap((a, i) => nodes.slice(0, i).map((b) => ({ a, b, linked: a.links.has(b.id) })));

  // Balance pairwise repulsion against springs and a weak pull toward the center.
  for (let step = 0; step < 160; step++) {
    for (const p of nodes) {
      p.dx = -0.2 * p.x;
      p.dy = -0.2 * p.y;
    }
    for (const { a, b, linked } of pairs) {
      const x = a.x - b.x;
      const y = a.y - b.y;
      const force = 1 / Math.max(0.001, x * x + y * y) - (linked ? 1 : 0);
      a.dx += force * x;
      a.dy += force * y;
      b.dx -= force * x;
      b.dy -= force * y;
    }
    for (const p of nodes) {
      const scale = Math.min(0.12, (160 - step) / (320 * Math.hypot(p.dx, p.dy)));
      p.x += scale * p.dx;
      p.y += scale * p.dy;
    }
  }

  function fit(axis: keyof Point, span: number) {
    const values = nodes.map((p) => p[axis]);
    const min = Math.min(...values);
    const range = Math.max(...values) - min;
    for (const p of nodes) p[axis] = span * (range < 1e-6 ? 0.5 : (p[axis] - min) / range);
  }
  if (h > w) {
    for (const p of nodes) [p.x, p.y] = [p.y, p.x];
  }
  fit("x", w);
  fit("y", h);

  // Relax remaining overlaps after fitting to the viewport.
  const spacing = Math.min(1, Math.sqrt((w * h) / n));
  for (let pass = 0; pass < 64; pass++) {
    for (const { a, b } of pairs) {
      const x = a.x - b.x;
      const y = a.y - b.y;
      const distance = Math.hypot(x, y);
      if (distance >= spacing || !distance) continue;
      const push = (spacing - distance) / (2 * distance);
      a.x = Math.min(w, Math.max(0, a.x + x * push));
      a.y = Math.min(h, Math.max(0, a.y + y * push));
      b.x = Math.min(w, Math.max(0, b.x - x * push));
      b.y = Math.min(h, Math.max(0, b.y - y * push));
    }
  }
  return new Map(nodes.map((p) => [p.id, { x: Math.min(width, p.x * 120), y: Math.min(height, p.y * 90) }]));
}
