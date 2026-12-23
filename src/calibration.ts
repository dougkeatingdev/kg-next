import { z } from "zod";

const name = z.string().trim().min(1).max(256);
const calibration = z.strictObject({
  model: name,
  tasks: z
    .array(
      z.strictObject({
        task: z.enum(["sufficient", "deprecate"]),
        dataset: name,
        threshold: z.number().gt(0).lt(1),
        samples: z
          .array(
            z.strictObject({
              id: name,
              label: z.boolean(),
              probability: z.number().min(0).max(1),
            }),
          )
          .min(40)
          .max(100000),
      }),
    )
    .min(1)
    .max(2),
});
export type Calibration = Partial<
  Record<"sufficient" | "deprecate", { model: string; dataset: string; threshold: number }>
>;

// Only aggregate policy metadata survives startup. Never echo validation rows on failure.
export function validateCalibration(input: unknown, model: string | undefined): Calibration {
  const parsed = calibration.safeParse(input);
  if (!parsed.success || parsed.data.model !== model)
    throw new Error("Invalid decision calibration or model mismatch");
  const result: Calibration = {};
  for (const { task, dataset, threshold, samples } of parsed.data.tasks) {
    if (result[task] || new Set(samples.map((s) => s.id)).size !== samples.length)
      throw new Error("Duplicate calibration task or sample");
    let positive = 0,
      tp = 0,
      fp = 0,
      brier = 0;
    for (const { label, probability } of samples) {
      if (label) positive++;
      if (probability >= threshold) {
        if (label) tp++;
        else fp++;
      }
      brier += (probability - Number(label)) ** 2;
    }
    const negative = samples.length - positive;
    if (
      positive < 20 ||
      negative < 20 ||
      fp / negative > 0.05 ||
      tp / positive < 0.8 ||
      tp / (tp + fp) < 0.95 ||
      brier / samples.length > 0.15
    )
      throw new Error("Decision calibration failed validation");
    result[task] = { model, dataset, threshold };
  }
  return result;
}
