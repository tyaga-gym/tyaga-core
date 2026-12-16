import assert from "node:assert/strict";
import test from "node:test";
import { Bucket, profiles } from "../scripts/dup-matrix-audit";
import { resolver, variants } from "../scripts/dup-matrices";
import { capacity, lifts, replay } from "../scripts/dup-replay";
import { LaidDupPlan } from "../src/domain/LaidDupPlan";

const maxes = { bench: 90, squat: 135, deadlift: 162, ohp: 54 };
const cycle = LaidDupPlan.routines({ startMonday: "2026-01-05", version: "v2", extras: true, light: true, maxes });
const p = cycle[0].periodization!;

test("matrix lab: baseline matches actual v2 including rest week, percentage references differ, no writes", () => {
  const snapshot = structuredClone(p);
  const baseline = resolver("v2", 1.25, p);
  for (const slot of ["push1", "push2", "legs1", "legs2", "pull1"] as const) {
    for (let raw = 0; raw < 10; raw++) {
      const actual = LaidDupPlan.day(slot, raw, maxes, p);
      assert.deepEqual(baseline(slot, raw, maxes), actual);
      for (const v of variants) {
        const day = resolver(v, 2.5, p)(slot, raw, maxes);
        assert.equal(day.heavy.weightKg % 5, 0);
        assert.equal(day.work.weightKg % 5, 0);
        if (raw === 6) assert.deepEqual(day, resolver("v2", 2.5, p)(slot, raw, maxes));
      }
    }
  }
  const peak = resolver("report", 1.25, p)("push1", 7, maxes);
  assert.equal(peak.stimulus, "S");
  assert.equal(peak.heavy.reps, 2);
  assert.equal(peak.heavy.weightKg, 92.5); // 93.5% × (90/0.9), not 93.5% × 90.
  assert.deepEqual(p, snapshot);
});

test("matrix lab: seeded replays are paired, cover all waves, and missing RIR never triggers TM changes", () => {
  const grid = [...profiles(16)];
  assert.equal(new Set(grid.map(x => JSON.stringify(x))).size, 1024);
  const profile = grid[0];
  const first = replay(profile, "v2");
  assert.deepEqual(first, replay(profile, "v2"));
  for (const v of variants) {
    const r = replay({ ...profile, error: "missing" }, v);
    assert.equal(r.observations.filter(s => s.top).length, 45);
    assert.equal(r.observations.length, 162);
    assert.ok(r.observations.every(s => !s.estimate));
    for (const lift of lifts) {
      assert.deepEqual(r.changes[lift], { up: 0, down: 0, firstWeek: null });
      for (const wave of [1,2,3]) {
        const peaks = r.observations.filter(s => s.top && s.lift === lift && s.wave === wave && s.stimulus === "S");
        assert.equal(peaks.length, lift === "squat" ? 2 : 1);
        if (wave === 3) assert.equal(peaks[0].target, v === "v2" ? 3 : 2);
      }
    }
  }
});

test("matrix lab: too heavy, last possible rep, and in-range sets are mutually exclusive", () => {
  assert.equal(capacity(80, 85, 30, "linear", 0), 0);
  assert.equal(capacity(80, 80, 30, "log", 0), 1);
  const b = new Bucket();
  for (const [reps, reserve] of [[0,0],[4,0],[5,0],[5,1],[5,3],[5,4]]) {
    b.observe({ top: true, lift: "bench", wave: 1, stimulus: "M", target: 5, reps, reserve });
  }
  assert.deepEqual([b.total,b.missed,b.zero,b.hit], [6,2,1,2]);
});
