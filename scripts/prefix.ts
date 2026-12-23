import { synthetic } from "./synthetic";

// Use the same probes and revisions as the persisted benchmark. Exhaustively
// rank each prefix without an ANN index to isolate representation loss.
const widths = [128, 256, 512, 1024];
const budgets = [160, 256, 384, 512];
const dimensions = 1024;
const seed = 731;
function analyze(rows: number, queries: number) {
  const { changed, encode, queryTexts } = synthetic(rows, queries, dimensions, seed);
  const old = Array.from({ length: rows }, (_, i) => encode("sample" + i));
  const current = old.slice();
  const results = [];
  for (const [snapshot, documents] of [
    ["old", old],
    ["current", current],
  ] as const) {
    const ranks = widths.map(() => [] as number[]);
    for (const [round, text] of queryTexts.entries()) {
      if (snapshot === "current") {
        for (let j = 0; j < changed; j++) {
          const i = (round * changed + j) % rows;
          documents[i] = encode("sample" + (i + (round + 1) * rows));
        }
      }
      const query = encode(text);
      const scores = widths.map(() => new Float64Array(rows));
      for (const [i, vec] of documents.entries()) {
        // The query norm at a given width is constant across the corpus.
        let dot = 0,
          norm = 0,
          start = 0;
        for (const [w, width] of widths.entries()) {
          for (let k = start; k < width; k++) {
            dot += vec[k]! * query[k]!;
            norm += vec[k]! ** 2;
          }
          scores[w]![i] = dot / Math.sqrt(norm);
          start = width;
        }
      }
      const orders = scores.map((score) =>
        Array.from(score.keys()).sort((a, b) => score[b]! - score[a]! || a - b),
      );
      const exact = orders.at(-1)!.slice(0, 10);
      for (const [w, order] of orders.entries()) {
        for (const id of exact) ranks[w]!.push(order.indexOf(id) + 1);
      }
    }
    for (const [w, dimensions] of widths.entries()) {
      const sorted = ranks[w]!.sort((a, b) => a - b);
      const recall = Object.fromEntries(
        budgets.map((b) => [b, sorted.filter((rank) => rank <= b).length / sorted.length]),
      );
      results.push({
        snapshot,
        dimensions,
        recall,
        minimumPoolFor98Percent: sorted[Math.ceil(0.98 * sorted.length) - 1],
        minimumPoolForAll: sorted.at(-1),
      });
    }
  }
  return { rows, queries, changed, results };
}

console.log(
  JSON.stringify(
    {
      seed,
      dimensions,
      method:
        "Unfiltered exhaustive cosine. Report the fraction of full-vector top-ten results in the prefix pool across all queries, including replacements.",
      runs: [analyze(2500, 20), analyze(10000, 10)],
    },
    null,
    2,
  ),
);
