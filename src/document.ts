import { z } from "zod";
import { check, publishSchema, sourceSchema } from "./contracts";
import type { Extraction, Inference } from "./types";

const fields = publishSchema.shape.claims.element.shape;
const optionsSchema = z.object({
  chunkSize: z.number().int().min(256).max(60_000),
  overlap: z.number().int().min(0).max(4096),
  validFrom: fields.validFrom.optional(),
  validTo: fields.validFrom.nullable().optional(),
});
type Options = z.infer<typeof optionsSchema>;
type Failure = { chunk: number; start: number; end: number; reason: string };
type Proposal = Extraction & { chunks: number[] };

const observation = z.strictObject({
  subject: fields.subject,
  predicate: fields.predicate,
  value: fields.value,
  negative: z.boolean(),
  validFrom: fields.validFrom.nullable().default(null),
  validTo: fields.validFrom.nullable().default(null),
  quote: z.string().min(1).max(4096),
  start: fields.start,
  end: fields.end,
});

// Coordinates are UTF-16 offsets into the unmodified source. Back up one
// code unit when a hard split or the next overlap would divide a pair.
function boundary(text: string, index: number) {
  return /[\uD800-\uDBFF]/.test(text.charAt(index - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(index))
    ? index - 1
    : index;
}

function ranges(text: string, { chunkSize, overlap }: Options) {
  const result: { start: number; end: number }[] = [];
  let start = 0;
  while (start < text.length) {
    check(result.length < 64, "Document requires more than 64 chunks", 413);
    let end = boundary(text, Math.min(start + chunkSize, text.length));
    if (end < text.length) {
      // Prefer a sentence break in the final quarter, but avoid spending
      // the remaining chunk budget on shorter slices near the hard limit.
      const remaining = 63 - result.length;
      const floor = Math.max(
        start + Math.ceil(0.75 * chunkSize),
        text.length - remaining * (chunkSize - overlap),
      );
      let whitespace = 0;
      for (let i = end; i >= floor; i--) {
        if (!/\s/u.test(text.charAt(i))) continue;
        whitespace ||= i;
        if (/[.!?\u3002\uFF01\uFF1F\n]/u.test(text.charAt(i - 1))) {
          whitespace = i;
          break;
        }
      }
      end = whitespace || end;
    }
    result.push({ start, end });
    if (end === text.length) break;
    start = boundary(text, end - overlap);
  }
  return result;
}

function ordered(from?: string | null, to?: string | null) {
  return !from || !to || Date.parse(from) < Date.parse(to);
}

function ground(raw: unknown, slice: string, offset: number, options: Options): Extraction | undefined {
  const parsed = observation.safeParse(raw);
  if (!parsed.success) return;
  const claim = parsed.data;
  const { start, end, quote, subject, value } = claim;
  const object = "entity" in value ? value.entity : value.scalar;
  if (
    end > slice.length ||
    boundary(slice, start) !== start ||
    boundary(slice, end) !== end ||
    slice.slice(start, end) !== quote ||
    !quote.includes(subject) ||
    (typeof object === "string" && (!object.trim() || !quote.includes(object)))
  )
    return;
  const validFrom = claim.validFrom ?? options.validFrom ?? null;
  const validTo = claim.validTo ?? options.validTo ?? null;
  if (!ordered(validFrom, validTo)) return;
  return { ...claim, start: start + offset, end: end + offset, validFrom, validTo };
}

// A benchmark checkpoint must be as trustworthy as freshly grounded output.
// A full provider response may have hit the extraction schema's 100-row cap.
export function validExtractions(text: string, rows: unknown): rows is Extraction[] {
  return (
    Array.isArray(rows) &&
    rows.length < 100 &&
    rows.every((row) => {
      const parsed = ground(row, text, 0, { chunkSize: text.length, overlap: 0 });
      return (
        parsed !== undefined &&
        row.validFrom !== undefined &&
        row.validTo !== undefined &&
        text.indexOf(parsed.quote) === parsed.start &&
        text.indexOf(parsed.quote, parsed.start + 1) < 0
      );
    })
  );
}

export function planDocument(text: string, options: Options) {
  check(sourceSchema.shape.text.safeParse(text).success, "Invalid document length");
  const parsed = optionsSchema.safeParse(options);
  check(parsed.success, "Invalid document extraction options");
  const settings = parsed.data;
  check(settings.overlap <= settings.chunkSize / 3, "Overlap exceeds one third of chunk size");
  check(ordered(settings.validFrom, settings.validTo), "Invalid default validity interval");
  return { settings, slices: ranges(text, settings) };
}

export async function extractDocument(
  text: string,
  predicates: string[],
  inference: Pick<Inference, "extract">,
  options: Options,
) {
  const { settings, slices } = planDocument(text, options);
  const failures: Failure[] = [];
  const unique = new Map<string, Proposal>();
  for (const [chunk, { start, end }] of slices.entries()) {
    const slice = text.slice(start, end);
    if (!slice.trim()) continue;
    let output: Extraction[];
    try {
      output = await inference.extract(slice, [...predicates]);
    } catch {
      failures.push({ chunk, start, end, reason: "Chunk extraction failed" });
      continue;
    }
    let invalid = !Array.isArray(output);
    if (Array.isArray(output)) {
      for (const raw of output) {
        const candidate = ground(raw, slice, start, settings);
        if (!candidate) {
          invalid = true;
          continue;
        }
        // Schema parsing fixes the field order. Absolute offsets distinguish
        // repeated mentions from a single mention seen through two windows.
        const key = JSON.stringify(candidate);
        const previous = unique.get(key);
        if (previous) {
          if (previous.chunks.at(-1) !== chunk) previous.chunks.push(chunk);
        } else {
          check(unique.size < 250, "Document exceeds 250 unique proposals", 413);
          unique.set(key, { ...candidate, chunks: [chunk] });
        }
      }
    }
    if (invalid) failures.push({ chunk, start, end, reason: "Invalid or ungrounded proposal" });
  }
  return { chunks: slices.length, proposals: [...unique.values()], failures };
}
