import test from "node:test";
import assert from "node:assert/strict";
import { AnatomyPresenter } from "../src/domain/AnatomyPresenter";
import { BiomechanicalMuscleAgent } from "../src/domain/BiomechanicalMuscleAgent";
import { BiomechanicsEngine } from "../src/domain/BiomechanicsEngine";
import { ExecutionProfile } from "../src/domain/ExecutionProfile";
import { ExecutionIdentity } from "../src/domain/ExecutionIdentity";
import { HypertrophyAuditEngine } from "../src/domain/HypertrophyAuditEngine";
import { SEED_KINEMATICS_74 } from "../src/domain/KinematicSeed74";
import { KinematicMuscleSolver } from "../src/domain/KinematicMuscleSolver";
import { regionalVolume, ROW_GRIPS } from "../src/domain/RegionalVolume";
import { withSetTechnique } from "../src/domain/SetTechnique";
import { sessionMuscleLoad } from "../src/domain/SessionMuscleLoad";
import { TrainingAnalytics } from "../src/domain/TrainingAnalytics";
import { TrainingVolume } from "../src/domain/TrainingVolume";
import { DEFAULT_SETTINGS, makeWorkout, type ExecutionProfile as Profile, type Workout } from "../src/lib/model";

const now = new Date("2026-11-10T12:00Z");
const options = { now, timeZone: "UTC" };
function session(id: string, ...profiles: Profile[]) {
  const w = makeWorkout([id], [], "UTC", false, now);
  const entry = w.exercises[0];
  entry.sets = profiles.map((execution, i) => ({ id: `s${i}`, weight: 60, reps: 8, rir: 2, done: true, warmup: false, execution }));
  return w;
}
const audit = (w: Workout) => new HypertrophyAuditEngine().auditWorkouts([w], options);

test("Один жим под тремя углами: атлас, недельные пучки и регионы меняют акцент, а не число подходов", () => {
  for (const id of ["bench", "incline-bar", "flat-db-press", "incline-db"]) {
    const w = session(id, { benchAngle: 0 }, {}, { benchAngle: 60 });
    const [e] = w.exercises;
    e.execution = { benchAngle: 30, tempo: "2-1-1" };
    const snap = structuredClone(w);
    const presenter = new AnatomyPresenter([], [w], options);
    const training = new TrainingAnalytics([w], options);
    const bio = BiomechanicsEngine.analyzeWeek([w], w.date, options);
    const r = audit(w);
    assert.equal(bio.workingSets, 3);
    for (const [part, muscle, head, region, direct, assisting] of [
      ["chest-upper", "pectoralis-clavicular", bio.chestHeads.upper, "chest_upper", 1, 2],
      ["chest-mid", "pectoralis-sternal", bio.chestHeads.mid, "chest_mid_lower", 1, 1],
      ["deltoid-anterior", "deltoid-anterior", bio.deltoidHeads.anterior, "delt_front", 1, 2],
    ] as const) {
      const area = r.regions.find(x => x.region === region)!;
      const item = training.anatomicalLoad().find(x => x.id === muscle)!;
      const atlas = presenter.activity(presenter.part(part)!);
      assert.deepEqual(head, { direct, assisting }, `${id}: ${part}`);
      for (const row of [atlas, item]) assert.deepEqual([row.direct, row.assisting], [direct, assisting]);
      assert.deepEqual([area.direct, area.indirect], [direct, assisting]);
      assert.equal(area.sources.length, direct + assisting);
    }
    assert.equal(training.zoneLoad().find(z => z.id === "chest")!.direct, 3);
    assert.equal(sessionMuscleLoad(w, [], DEFAULT_SETTINGS, now).done, 3);
    assert.deepEqual(w, snap);
  }
});

test("Пять наклонов, сброс к упражнению и одинаковый зачёт техники в плане и истории", () => {
  const w = session("incline-bar", ...[0, 15, 30, 45, 60].map(benchAngle => ({ benchAngle, grip: "мой хват", tempo: "2-1-2" })));
  const [entry] = w.exercises;
  entry.execution = { benchAngle: 30 };
  const first = entry.sets[0];
  first.laidV2 = { rirSource: "explicit" };
  const reset = withSetTechnique(first, { benchAngle: undefined });
  assert.deepEqual(reset.execution, { grip: "мой хват", tempo: "2-1-2" });
  assert.equal(ExecutionIdentity.profile(entry, reset)?.benchAngle, 30);
  assert.equal(ExecutionIdentity.profile(entry, first)?.benchAngle, 0);
  assert.deepEqual(withSetTechnique(reset, { benchAngle: 0 }), first);
  assert.throws(() => withSetTechnique(first, { benchAngle: NaN }));
  const actual = audit(w);
  const r = new HypertrophyAuditEngine().auditRoutines([{
    id: "five", name: "Наклоны", days: [1], notes: "", restSeconds: 100, progression: "double", repMin: 6, repMax: 10,
    incrementKg: 2.5, revision: 1, exercises: [{ ...entry, sets: [...entry.sets.map(s => ({ ...s, done: false })),
      { ...first, id: "dropped", droppedBy: "stop_set" }, { ...first, id: "warm", warmup: true }] }],
  }]);
  assert.deepEqual(r.regions, actual.regions);
  assert.equal(r.workingSets, 5);
  assert.equal(r.unratedStretchSets, 4);
  const upper = r.regions.find(x => x.region === "chest_upper")!;
  assert.deepEqual([upper.direct, upper.indirect], [2, 3]);
  assert.deepEqual(upper.sources.map(x => x.technique?.benchAngle), [0, 15, 30, 45, 60]);
  const leg = { exerciseId: "squat", sets: 2 };
  const unrelated = regionalVolume([{ ...leg, technique: { benchAngle: 30, elbowPath: "tucked" } }]);
  assert.deepEqual(unrelated.volumes, regionalVolume([leg]).volumes);
});

test("Один подход не становится двумя при пороге сигнала, архив и другие варианты не наследуют угол стандартного жима", () => {
  const machine = session("chest-press-machine", ...Array<Profile>(4).fill({ benchAngle: 30 }));
  const report = BiomechanicsEngine.analyzeWeek([machine], machine.date, options);
  assert.equal(report.chestHeads.upper.direct, 0);
  assert.ok(!report.signals.some(s => s.id === "chest-upper-gap"));
  const w = session("bench", ...Array<Profile>(8).fill({ benchAngle: 30 }));
  w.exercises[0].sets[0].warmup = true;
  w.exercises[0].sets[1].done = false;
  w.exercises[0].sets[2].rir = 4;
  const filtered = new TrainingAnalytics([w], { ...options, maxRir: 3 }).anatomicalLoad();
  assert.equal(filtered.find(r => r.id === "pectoralis-clavicular")!.direct, 5);
  w.exercises[0].catalogRevision = 1;
  assert.equal(audit(w).unmapped[0].sets, 6);
  assert.equal(new TrainingAnalytics([w], options).anatomicalLoad().find(r => r.id === "pectoralis-clavicular")!.direct, 0);
});

test("Рабочие строки не равны баллам: три укороченных подхода — не два, не растяжение и не 1ПМ", () => {
  const w = session("bench", ...[0, 30, 60].map(benchAngle => ({ benchAngle, rom: "shortened_partial" as const })));
  const r = audit(w);
  assert.equal(r.workingSets, 3);
  assert.equal(r.stretchStimulusShare, 0);
  assert.equal(r.totalSets, 2, "взвешенная оценка округляется отдельно");
  assert.equal(TrainingVolume.summarize([w], "working", options).total, 1440);
  const mixed = session("bench", { rom: "lengthened_partial" }, { rom: "custom" }, { rom: "shortened_partial" });
  assert.equal(audit(mixed).stretchStimulusShare, 60.6, "1 / (1 + 0,65), неизвестная амплитуда не участвует");
  assert.equal(audit(mixed).unratedStretchSets, 1);
  const [entry] = mixed.exercises;
  for (const s of entry.sets) {
    assert.equal(TrainingVolume.e1rm(s, entry), null);
    assert.equal(BiomechanicsEngine.setProfile(entry, s).rirAdjustedE1rm, null);
  }
});

test("В тяге локти задаются отдельно от хвата и корпуса, в том числе поверх старого шаблона", () => {
  const w = session("row-chest-supported", {}, { elbowPath: "flared" }, { grip: "нейтральный" });
  const [entry] = w.exercises;
  entry.execution = { grip: ROW_GRIPS.close };
  const r = audit(w);
  const lat = r.regions.find(row => row.region === "lats")!;
  assert.deepEqual([lat.direct, lat.indirect], [1, 2]);
  const bent = session("row-bent-bar", { torsoAngle: 30, elbowPath: "tucked" }, { torsoAngle: 30, elbowPath: "flared" }, { torsoAngle: 30 });
  assert.equal(audit(bent).regions.find(row => row.region === "lats")!.direct, 1);
  assert.equal(audit(bent).regions.find(row => row.region === "spinal_erectors")!.indirect, 3);
  const muscles = new TrainingAnalytics([bent], options).anatomicalLoad();
  for (const muscle of ["latissimus-dorsi", "trapezius-middle", "rhomboids"]) {
    const area = muscles.find(m => m.id === muscle)!;
    assert.deepEqual([area.direct, area.assisting], [2, 1]);
  }
  assert.equal(audit(bent).unratedStretchSets, 3);
  assert.equal(audit(session("bench", { benchAngle: 0 })).stretchStimulusShare, audit(session("bench", {})).stretchStimulusShare);
  assert.equal(audit(session("bench", { benchAngle: 30 })).unratedStretchSets, 1);
  const [bar] = bent.exercises;
  assert.notEqual(ExecutionIdentity.key(bar, bar.sets[0]), ExecutionIdentity.key(bar, bar.sets[1]));
  assert.deepEqual(ExecutionProfile.parse(bar.sets[0].execution), bar.sets[0].execution);
  assert.throws(() => ExecutionProfile.parse({ elbowPath: ["flared"] }));
  assert.throws(() => ExecutionProfile.parse({ rom: ["full"] }));
});

test("При неизвестной траектории уточняем локти, но не дорисовываем пронацию кисти", () => {
  const agent = new BiomechanicalMuscleAgent();
  const result = agent.resolveOffline({ queryText: "Горизонтальная тяга, широкий нейтральный хват" });
  const question = result.clarifyingQuestions.find(q => q.param === "shoulderPlaneDeg");
  assert.ok(question);
  assert.equal(result.descriptor.geometry.forearmRotation, "neutral");
  const [close, wide] = question.chips.map(chip => agent.applyClarifyingChip(result.descriptor, chip));
  assert.equal(close.descriptor.geometry.forearmRotation, "neutral");
  assert.equal(wide.descriptor.geometry.forearmRotation, "neutral");
  assert.equal(close.solved.regions.lats, 1);
  assert.equal(wide.solved.regions.upper_back, 1);
});

test("Солвер: амплитуда не передвигает пик сопротивления, а ширина хвата не измеряет угол плеча", () => {
  const base = SEED_KINEMATICS_74.bench;
  const apply = KinematicMuscleSolver.applyExecutionProfile;
  const short = apply(base, { rom: "shortened_partial" });
  assert.equal(short.profile.peakTorqueZone, base.profile.peakTorqueZone);
  assert.equal(new KinematicMuscleSolver().solveKinematics(short).stretchScore, 1);
  assert.deepEqual(apply(short, { rom: "full" }), base);
  const row = SEED_KINEMATICS_74.row;
  for (const shoulderPlaneDeg of [15, 75]) {
    const next = apply(row, { shoulderPlaneDeg, grip: "supinated" });
    assert.equal(next.geometry.shoulderPlaneDeg, shoulderPlaneDeg);
    assert.equal(next.geometry.forearmRotation, "supinated");
    assert.equal(apply(next, { shoulderPlaneDeg: 20 }).geometry.forearmRotation, "supinated");
  }
  const solve = new KinematicMuscleSolver();
  const direct = apply(base, { benchAngle: 50 });
  const switched = apply(apply(base, { benchAngle: 60 }), { benchAngle: 50 });
  assert.deepEqual(solve.solveKinematics(switched).regions, solve.solveKinematics(direct).regions);
  for (const grip of ["широкий хват", "нейтральный", "скамья 30°", "V-рукоять"]) {
    const next = apply(row, { grip });
    assert.equal(next.geometry.shoulderPlaneDeg, row.geometry.shoulderPlaneDeg);
    assert.deepEqual(next.actions, row.actions);
  }
});
