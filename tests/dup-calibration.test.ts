import assert from "node:assert/strict";
import test from "node:test";
import { failures, summarize } from "../scripts/dup-calibration-report";
import { indices, paired, scenarios, setCounts } from "../scripts/dup-calibration-sample";
import { lifts, replay, steps, type Exposure, type StressProfile } from "../scripts/dup-replay";

const sample: StressProfile = { ...Array.from(scenarios(101))[0], offset: 0 };

test("TM lab: disjoint development and control profiles; balanced steps, curves, reporting and attendance", () => {
  const seeds = new Set<number>();
  for (const group of [indices.slice(0,8), indices.slice(8)]) {
    const profiles = group.flatMap(i => Array.from(scenarios(i)));
    assert.equal(new Set(profiles.map(p => JSON.stringify(p))).size, group.length * 180);
    const groupSeeds = new Set(profiles.map(p => p.seed));
    assert.equal(groupSeeds.size, group.length);
    for (const seed of groupSeeds) {
      assert.ok(!seeds.has(seed));
      seeds.add(seed);
    }
    for (const step of steps) for (const curve of ["linear", "log"] as const) {
      const arm = profiles.filter(p => p.step === step && p.curve === curve);
      assert.equal(arm.length, profiles.length / 8);
      const combinations = arm.map(p => [p.growth,p.offset,p.error,p.schedule].join(":"));
      assert.equal(new Set(combinations).size, 2 * 3 * 5 * 3);
    }
  }
});

test("TM lab: missing RIR freezes both policies, a missed day removes the whole visit without shifting future draws", () => {
  const p = { ...sample, error: "missing" as const, growth: 0.006 as const };
  const full = replay(p,"v2").observations;
  const missed = { ...p, schedule: "missed" as const };
  const part = replay(missed,"v2").observations;
  assert.ok(part.length && part.length < full.length);
  const dates = new Set(part.map(s => s.date));
  assert.deepEqual(part, full.filter(s => dates.has(s.date)));
  for (const { baseline, candidate, sameLoad } of paired(missed)) {
    assert.deepEqual(baseline, candidate);
    assert.deepEqual([baseline.up,baseline.down,baseline.next.n,sameLoad], [false,false,0,false]);
  }
  const varied = replay({ ...p, schedule: "rest" },"v2").observations;
  assert.deepEqual(new Set(varied.map(s => s.rest)), new Set([0.6,1,1.6]));
  varied.forEach((s,i) => {
    const f = full[i];
    assert.equal(s.date, f.date);
    assert.equal(s.rir, null);
    assert.equal(s.reps + s.reserve, Math.max(0, f.reps + f.reserve - Number(s.rest < 1)));
    if (!s.top) assert.equal(s.rest, 1);
  });
});

test("TM lab: reporting bias changes recorded reserve, not actual first-day capacity", () => {
  const first = (error: StressProfile["error"]) => replay({ ...sample,error },"v2").observations[0];
  const a = first("exact");
  assert.equal(a.rir, a.reserve);
  const minus = first("bias-1");
  assert.deepEqual([minus.weight,minus.reps,minus.reserve,minus.rir], [a.weight,a.reps,a.reserve,Math.max(0,a.reserve-1)]);
  const plus = first("bias+1");
  assert.deepEqual([plus.weight,plus.reps,plus.reserve,plus.rir], [a.weight,a.reps,a.reserve,Math.min(10,a.reserve+1)]);
});

test("TM lab: first future exposure with different TM counts even if load rounds to the same weight", () => {
  const profile = { ...sample, offset: -0.05 as const };
  const rows = paired(profile);
  const base = replay(profile,"v2").observations;
  const filtered = replay(profile,"v2",true).observations;
  assert.deepEqual(rows.map(x => x.lift), lifts);
  assert.ok(rows.some(x => x.sameLoad) && rows.some(x => x.baseline.next.n && !x.sameLoad));
  for (const row of rows) {
    const i = base.findIndex((s,i) => s.lift === row.lift && s.top && s.tmKg !== filtered[i].tmKg);
    assert.deepEqual(row.baseline.next, setCounts(i < 0 ? [] : [base[i]]));
    assert.deepEqual(row.candidate.next, setCounts(i < 0 ? [] : [filtered[i]]));
    assert.equal(row.sameLoad, i >= 0 && base[i].weight === filtered[i].weight);
  }
  const totals = summarize(rows);
  assert.deepEqual(failures(totals, true, true), ["прибавки"]);
  const inconsistent = structuredClone(rows);
  inconsistent[0].candidate.back.n++;
  assert.throws(() => summarize(inconsistent), /Unpaired/);
});

test("TM lab: zero reserve is not counted twice and any additional miss or zero fails the gate", () => {
  const top = replay(sample,"v2").observations[0];
  const make = (reps: number, reserve: number): Exposure => ({ ...top, target: 3, reps, reserve });
  assert.deepEqual(setCounts([make(2,0),make(3,0),make(3,1),make(3,4)]), {n:4,hit:1,miss:1,zero:1,reps:11});
  const { a } = summarize(paired(sample));
  const b = structuredClone(a);
  assert.deepEqual(failures({a,b},false,true), ["прибавки"]);
  assert.deepEqual(failures({a,b},false,false), []);
  b.top.miss++; b.back.zero++;
  assert.deepEqual(failures({a,b},true,true), ["недобор: top","RIR 0: back"]);
});
