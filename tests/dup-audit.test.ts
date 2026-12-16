import assert from "node:assert/strict";
import test from "node:test";
import { edgeCases, experimentalK, researchControl, simulate } from "../scripts/dup-audit";
import { addCalendarDays } from "../src/lib/calendar";

test("DUP audit: the report's two observations do not cross its EWMA threshold", () => {
  assert.deepEqual(researchControl(), { estimate: 104.83, first: 100.68, second: 101.26, reachesThreshold: false });
});

test("DUP audit: no fabricated strength change, return or deload, and no offer across grips", () => {
  for (const sample of ["on-target", "no-rir", "no-rest"] as const) {
    const result = simulate(sample);
    assert.deepEqual([result.exposures, result.up, result.down, result.finalTM], [9, 0, 0, 108]);
  }
  assert.ok(simulate("easier").up > 0);
  assert.deepEqual(edgeCases(), {
    noHistoryDeload: "none", noHistoryReturn: false, mixedGripsChange: false,
    returnMode: "return", plannedKg: 105, returnKg: 87.5, deloadMode: "deload", doubleReduction: false,
    step5kg: [80, 80, 85],
  });
});

test("DUP audit: experimental fit uses separate past days, consistent pairs and the same variant only", () => {
  const today = "2026-03-01";
  const data = Array.from({ length: 6 }, (_, index) => {
    const reps = index % 2 ? 3 : 8;
    return { date: addCalendarDays(today, -7*(index+1)), context: "bench", weight: 120 / (1 + (reps+1)/32), reps, rir: 2 };
  });
  const fit = (points: typeof data) => experimentalK(points, "bench", today);
  assert.ok(Math.abs(fit(data)! - 32) < 1e-8);
  assert.equal(fit([]), null);
  const few = data.slice(1);
  for (const patch of [{date: today}, {date: addCalendarDays(today, -90)}, {context: "incline"}, {rir: 4}, {weight: data[1].weight}]) {
    assert.equal(fit([...few, { ...data[0], ...patch }]), null);
  }
  assert.equal(fit([...few, ...few]), null);
  assert.equal(fit(data.map((p,i) => i < 2 ? { ...p, weight: 120 / (1+(p.reps+1)/18) } : p)), null);
});
