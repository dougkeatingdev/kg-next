import { expect, test } from "bun:test";
import { precisionLower } from "../src/precision";

test("empty and zero-success samples have no positive lower bound", () => {
  expect(precisionLower(0, 0)).toBe(0);
  expect(precisionLower(0, 10_000)).toBe(0);
});

test("59 perfect labels first clear 95% precision at one-sided 95% confidence", () => {
  expect(precisionLower(58, 58)).toBeLessThan(0.95);
  expect(precisionLower(59, 59)).toBeGreaterThan(0.95);
  expect(precisionLower(1, 1)).toBeCloseTo(0.05, 14);
});

test("non-perfect reference and exact binomial tail", () => {
  const p = precisionLower(8, 10);
  expect(p).toBeCloseTo(0.4930986989367976, 13);
  expect(45 * p ** 8 * (1 - p) ** 2 + 10 * p ** 9 * (1 - p) + p ** 10).toBeCloseTo(0.05, 14);
});

test("central and extreme counts remain stable at 10,000 labels", () => {
  const n = 10_000;
  expect(precisionLower(5000, n)).toBeCloseTo(0.4917265044037394, 12);
  const low = precisionLower(2, n);
  const high = precisionLower(n - 1, n);
  expect(Math.exp((n - 1) * Math.log1p(-low)) * (1 + (n - 1) * low)).toBeCloseTo(0.95, 12);
  expect(high ** (n - 1) * (high + n * (1 - high))).toBeCloseTo(0.05, 12);
  expect(precisionLower(1, n)).toBeGreaterThan(0);
  expect(precisionLower(n, n)).toBeGreaterThan(high);
});

test("reject invalid binomial counts", () => {
  for (const [k, n] of [
    [-1, 2],
    [0, -1],
    [2, 1],
    [0.5, 1],
    [0, 1.5],
    [NaN, 2],
    [0, Infinity],
    [1, 2 ** 53],
  ] as const)
    expect(() => precisionLower(k, n)).toThrow(RangeError);
});
