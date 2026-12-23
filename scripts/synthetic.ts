import { normalize } from "../src/search";
export const clusters = 17;
export const batch = 125;

export function synthetic(rows: number, queries: number, dimensions: number, seed: number) {
  const changed = Math.min(batch, Math.max(1, Math.ceil(rows / 50)));
  // Mulberry32 streams isolate each vector from ingestion order and async scheduling.
  function noise(stream: number) {
    let x = seed ^ Math.imul(stream, 0x9e3779b1);
    return Array.from({ length: dimensions }, () => {
      x = (x + 0x6d2b79f5) | 0;
      let t = Math.imul(x ^ (x >>> 15), x | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 0x80000000 - 1;
    });
  }
  const centers = Array.from({ length: clusters }, (_, i) => noise(-i - 1));
  // Alphabetic codes avoid sharing digits even with tokenizers that split by character class.
  const probes = new Map(
    Array.from(
      { length: queries },
      (_, i) =>
        [
          "probe" + [...i.toString()].map((digit) => String.fromCharCode(97 + Number(digit))).join(""),
          i,
        ] as const,
    ),
  );
  const queryTexts = [...probes.keys()];
  function encode(text: string) {
    const probe = probes.get(text);
    const round = probe ?? Number(/\bsample(\d+)\b/.exec(text)?.[1]);
    if (!Number.isInteger(round)) throw new Error("Unexpected synthetic text");
    // Probe a changing neighborhood. Alternate a noisy estimate of the original
    // item with a noisy estimate of its replacement, never the document itself.
    const id =
      probe !== undefined ? ((round * changed) % rows) + (round % 2 ? (round + 1) * rows : 0) : round;
    const center = centers[id % clusters]!;
    const perturbation = probe !== undefined ? noise(-clusters - round - 1) : undefined;
    return normalize(noise(id).map((v, i) => center[i]! + 1.7 * v + 2.2 * (perturbation?.[i] ?? 0)));
  }

  return { changed, encode, queryTexts };
}
