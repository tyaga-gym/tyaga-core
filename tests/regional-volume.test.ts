import assert from "node:assert/strict";
import test from "node:test";
import { adaptiveDays, adaptiveRoutine } from "../src/domain/AdaptiveTemplates";
import { ALL_HYPERTROPHY_REGIONS, EXERCISE_PROFILES_V3 } from "../src/domain/BiomechanicsCatalogV3";
import { HypertrophyAuditEngine } from "../src/domain/HypertrophyAuditEngine";
import { regionalVolume, ROW_GRIPS, type RegionVolume } from "../src/domain/RegionalVolume";
import { EXERCISES, makeWorkout } from "../src/lib/model";

const audit = new HypertrophyAuditEngine();
const weekFrom = "2026-11-09";
const row = "row-chest-supported";

function reconcile(regions: readonly RegionVolume[]) {
  assert.equal(regions.length, 21);
  assert.deepEqual(regions.map(r => r.region), ALL_HYPERTROPHY_REGIONS);
  for (const r of regions) {
    assert.equal(r.direct + r.indirect / 2, r.volume);
    assert.equal(r.sources.reduce((n, item) => n + item.sets * item.weight, 0), r.volume);
    assert.equal(new Set(r.sources.map(s => `${s.exerciseId}:${s.grip}`)).size, r.sources.length);
  }
}

test("regional audit: each curated exercise has unique region assignments, and no set counts twice within a zone", () => {
  for (const { id } of EXERCISES) {
    const profile = EXERCISE_PROFILES_V3[id];
    assert.ok(profile?.regions.length, id);
    assert.equal(new Set(profile.regions.map(r => r.region)).size, profile.regions.length, id);
    const { volumes } = regionalVolume([{ exerciseId: id, sets: 2 }, { exerciseId: id, sets: 1 }]);
    reconcile(volumes);
    for (const assigned of profile.regions) {
      const zone = volumes.find(r => r.region === assigned.region)!;
      assert.equal(zone.direct + zone.indirect, 3);
      assert.equal(zone.volume, 3 * assigned.weight);
    }
  }
});

test("regional audit: Adaptive weekly plans reconcile; Balanced includes both explicitly configured row paths", () => {
  for (const variant of ["Balanced", "Express", "Classic"] as const) {
    const days = adaptiveDays(variant, true).flatMap(d => d ? [d] : []);
    const plans = days.map(d => adaptiveRoutine(variant, d, true, weekFrom));
    const report = audit.auditRoutines(plans, { weekFrom });
    assert.equal(report.totalSets, days.reduce((n, d) => n + d.sets, 0));
    assert.deepEqual(report.unmapped, []);
    reconcile(report.regions);
    if (variant !== "Balanced") continue;
    for (const zone of ["upper_back", "lats"]) {
      const rows = report.regions.find(r => r.region === zone)!.sources.filter(s => s.exerciseId === row);
      assert.deepEqual(rows.map(s => [s.grip, s.sets, s.weight]), [
        [ROW_GRIPS.close, 3, zone === "lats" ? 1 : 0.5], [ROW_GRIPS.wide, 3, zone === "lats" ? 0.5 : 1],
      ]);
    }
  }
});

test("regional audit: actual sets override execution, ignore free text, warmups, drafts and duplicates, and keep personal exercises visible", () => {
  const w = makeWorkout([row, "bench"], [], "UTC");
  w.date = "2026-11-04";
  const [pull, other] = w.exercises;
  const set = { ...pull.sets[0], done: true, warmup: false, weight: 40, reps: 8, rir: null };
  pull.execution = { grip: ROW_GRIPS.close };
  pull.sets = [set, set, { ...set, id: "2", execution: { grip: ROW_GRIPS.wide } },
    { ...set, id: "3", execution: { grip: "Нейтральный хват" } },
    { ...set, id: "4", warmup: true }, { ...set, id: "5", done: false }];
  other.exerciseId = "custom:personal";
  other.displayNameSnapshot = "Моя тяга";
  other.sets = [{ ...set, id: "6" }, { ...set, id: "7" }];
  const snapshot = structuredClone(w);
  const report = audit.auditWorkouts([w, w, { ...w, id: "old", date: "2026-11-03" }], {
    timeZone: "UTC", now: new Date("2026-11-10T12:00Z"),
  });
  reconcile(report.regions);
  assert.equal(report.totalSets, 3);
  assert.deepEqual(report.unmapped, [{ exerciseId: "custom:personal", sets: 2, name: "Моя тяга" }]);
  const lats = report.regions.find(r => r.region === "lats")!;
  assert.deepEqual([lats.direct, lats.indirect, lats.volume], [1, 2, 2]);
  assert.equal(report.regions.find(r => r.region === "upper_back")!.volume, 2.5);
  assert.deepEqual(w, snapshot);
});

test("regional audit: personal-only days and invalid counts never yield a fabricated recommendation", () => {
  const report = audit.auditWeek([
    { exerciseId: "custom:other", sets: 2 }, { exerciseId: "custom:other", sets: 1 },
    { exerciseId: "bench", sets: -2 }, { exerciseId: "bench", sets: NaN },
  ], false, [], 0);
  assert.equal(report.totalSets, 0);
  assert.equal(report.unmapped[0].sets, 3);
  assert.deepEqual(report.recommendations, []);
});
