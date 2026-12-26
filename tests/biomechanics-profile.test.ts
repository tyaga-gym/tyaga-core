import assert from "node:assert/strict";
import test from "node:test";
import { BiomechanicsProfileStore, DEFAULT_BIOMECHANICS_PROFILE } from "../src/domain/BiomechanicsProfile";
import { BodyweightTracker } from "../src/domain/BodyweightTracker";
import { LaidDupPlan } from "../src/domain/LaidDupPlan";
import { exerciseById, makeWorkout } from "../src/lib/model";

test("Ориентир горизонтального жима не подменяет указанный хват или наклон в отдельных подходах", () => {
  const profile = { longLevers: true, biacromialCm: 40.5 };
  const bench = exerciseById("bench")!;
  const [entry] = makeWorkout([bench.id]).exercises;
  entry.execution = { benchAngle: 30 };
  entry.sets[1].execution = { benchAngle: 0 };
  entry.sets[2].execution = { benchAngle: 0, grip: "узкий" };
  const cue = (index?: number) => BiomechanicsProfileStore.workoutCue(bench, profile, entry, index === undefined ? undefined : entry.sets[index]);
  assert.doesNotMatch(cue(0)!, /см/);
  assert.match(cue(1)!, /61 см/);
  assert.doesNotMatch(cue(2)!, /см/);
  assert.doesNotMatch(cue()!, /см/);
  const [incline] = makeWorkout(["incline-db"]).exercises;
  incline.sets[1].execution = { benchAngle: 45 };
  const dbCue = (set?: typeof incline.sets[number]) => BiomechanicsProfileStore.workoutCue(exerciseById("incline-db"), profile, incline, set);
  assert.match(dbCue(incline.sets[0])!, /30°/);
  assert.doesNotMatch(dbCue(incline.sets[1])!, /30°/);
  assert.doesNotMatch(dbCue()!, /30°/);
  assert.equal(BiomechanicsProfileStore.workoutCue({ ...bench, custom: { familyId: bench.familyId, declaredZones: ["chest"] } }, profile, entry), null);
});

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

test("Профиль хранит замер и даёт ориентир только для обычного горизонтального жима", () => {
  const store = memoryStorage();
  assert.deepEqual(BiomechanicsProfileStore.read(store), DEFAULT_BIOMECHANICS_PROFILE);

  const saved = BiomechanicsProfileStore.save({ longLevers: true, biacromialCm: 40 }, store);
  assert.deepEqual(saved, { longLevers: true, biacromialCm: 40 });
  assert.deepEqual(BiomechanicsProfileStore.optimalBenchGripCm(40), { min: 56, max: 60 });

  assert.equal(BiomechanicsProfileStore.flatBenchGripReferenceCm(40.5), 61);
  for (const width of [null, 29, 61, NaN, Infinity]) assert.equal(BiomechanicsProfileStore.flatBenchGripReferenceCm(width), null);
  const benchCue = BiomechanicsProfileStore.techniqueCue(exerciseById("bench"), saved);
  assert.match(benchCue!, /около 60 см/);
  assert.doesNotMatch(benchCue!, /оптимальн|безопасн|локти \d/i);
  const incline = BiomechanicsProfileStore.techniqueCue(exerciseById("incline-bar"), saved);
  assert.match(incline!, /наклонной/i);
  assert.doesNotMatch(incline!, /см|1,5×/);
  assert.equal(BiomechanicsProfileStore.techniqueCue(exerciseById("close-grip-bench"), saved), null);
  assert.equal(BiomechanicsProfileStore.trySave(saved, null), null);
  assert.equal(BiomechanicsProfileStore.trySave(saved, { ...store, setItem() { throw new Error("quota"); } }), null);

  // Off by default -> null
  assert.equal(BiomechanicsProfileStore.techniqueCue(exerciseById("bench"), DEFAULT_BIOMECHANICS_PROFILE), null);
});

test("Подсказки зависят от варианта и опоры, а не от одного признака длинных конечностей", () => {
  const profile = { longLevers: true, biacromialCm: 40 };
  const cue = (id: string) => {
    const exercise = exerciseById(id);
    assert.ok(exercise, id);
    const text = BiomechanicsProfileStore.techniqueCue(exercise, profile);
    assert.ok(text, id);
    assert.doesNotMatch(text, /60 см|глубоком растяжении|0,5 с|25°/);
    return text;
  };
  assert.match(cue("squat"), /стоп.*колени/i);
  assert.match(cue("deadlift-bar"), /середин.*стоп/);
  assert.doesNotMatch(cue("deadlift-bar"), /сумо|трэп|разгрузк/);
  assert.match(cue("rdl"), /слегка согнут/);
  assert.match(cue("db-rdl"), /гантел/i);
  assert.match(cue("deadlift-stiff"), /почти прям/);
  assert.match(cue("legpress"), /таз.*спинк/);
  assert.match(cue("legcurl-seated"), /ось.*колен/);
  assert.match(cue("legcurl-prone"), /таз.*опор/);
  assert.match(cue("dip-weighted"), /не провисай/i);
  assert.match(cue("flat-db-press"), /гантел/i);
  assert.match(cue("incline-db"), /наклон/i);
  for (const id of ["row-chest-supported", "hammer-row-machine"]) assert.match(cue(id), /грудь.*опор/);
  for (const id of ["row-bent-bar", "row-yates", "t-bar-row", "landmine-row"]) {
    assert.match(cue(id), /наклон/);
    assert.doesNotMatch(cue(id), /упор|подушк|перед ногами/);
  }
  assert.match(cue("db-row"), /свободной рукой/);
  assert.match(cue("meadows-row"), /не разворачивай/i);
  assert.match(cue("row"), /раскач/);
});

test("BodyweightTracker.getNeatVerdict detects NEAT plateau, optimal lean bulk, and too-fast gain", () => {
  const store1 = memoryStorage();
  const t1 = new BodyweightTracker("u1", "UTC", store1);
  t1.setGoal(85);
  // 14-day plateau around 75.0 kg -> NEAT plateau
  t1.addEntry(75.0, "2026-11-10");
  t1.addEntry(75.1, "2026-11-12");
  t1.addEntry(75.0, "2026-11-18");
  t1.addEntry(75.1, "2026-11-22");
  const plateau = t1.getNeatVerdict("2026-11-23");
  assert.equal(plateau.status, "neat_plateau");
  assert.match(plateau.kcalDeltaHint ?? "", /\+150/);

  const store2 = memoryStorage();
  const t2 = new BodyweightTracker("u2", "UTC", store2);
  t2.setGoal(85);
  // ~0.3 kg/week on 75 kg = 0.4%/week -> optimal_gain
  t2.addEntry(75.0, "2026-11-10");
  t2.addEntry(75.0, "2026-11-12");
  t2.addEntry(75.3, "2026-11-18");
  t2.addEntry(75.3, "2026-11-22");
  const optimal = t2.getNeatVerdict("2026-11-23");
  assert.equal(optimal.status, "optimal_gain");

  const store3 = memoryStorage();
  const t3 = new BodyweightTracker("u3", "UTC", store3);
  t3.setGoal(85);
  // ~1.0 kg/week -> too_fast
  t3.addEntry(75.0, "2026-11-10");
  t3.addEntry(75.1, "2026-11-12");
  t3.addEntry(76.0, "2026-11-18");
  t3.addEntry(76.1, "2026-11-22");
  const fast = t3.getNeatVerdict("2026-11-23");
  assert.equal(fast.status, "too_fast");
});

test("LaidDupPlan Long Levers preset creates valid conflict-free routines with reduced axial load", () => {
  const baseline = LaidDupPlan.routines({
    maxes: { squat: 100, bench: 80, deadlift: 140, ohp: 60 },
    extras: true,
    light: false,
    startMonday: "2026-11-09",
  });
  const longSubs = LaidDupPlan.toggleLongLevers({}, true);
  assert.equal(LaidDupPlan.isLongLevers(longSubs), true);

  const adapted = LaidDupPlan.routines({
    maxes: { squat: 100, bench: 80, deadlift: 140, ohp: 60 },
    extras: true,
    light: true,
    startMonday: "2026-11-09",
    substitutions: longSubs,
    deloadWeeks: [6],
  });

  // Zero duplicate exercise IDs in any day
  for (const r of adapted) {
    const ids = r.exercises.map((e) => e.exerciseId);
    assert.equal(new Set(ids).size, ids.length, `duplicate exercise in ${r.name}`);
  }

  const baseVol = LaidDupPlan.cycleMuscleVolume(baseline);
  const adaptedVol = LaidDupPlan.cycleMuscleVolume(adapted);
  assert.ok(adaptedVol.axialSets < baseVol.axialSets);
});
