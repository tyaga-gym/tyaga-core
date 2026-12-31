import assert from "node:assert/strict";
import test from "node:test";
import { BiomechanicsEngine } from "../src/domain/BiomechanicsEngine";
import { BiomechanicalMuscleAgent } from "../src/domain/BiomechanicalMuscleAgent";
import { AUDITED_REGIONS, REGION_META, type HypertrophyRegionId } from "../src/domain/BiomechanicsCatalogV3";
import { ExerciseSwap } from "../src/domain/ExerciseSwap";
import { ExecutionProfile } from "../src/domain/ExecutionProfile";
import { ExecutionIdentity } from "../src/domain/ExecutionIdentity";
import { HypertrophyAuditEngine } from "../src/domain/HypertrophyAuditEngine";
import { LivePrDetector } from "../src/domain/LivePrDetector";
import { setEmphasis } from "../src/domain/MuscleEmphasis";
import { PersonalRecordsCalculator } from "../src/domain/PersonalRecords";
import { sessionMuscleLoad } from "../src/domain/SessionMuscleLoad";
import { lowerBodyGuide, lowerLabels, recordedTechnique, techniqueKind, techniqueNote, withSetTechnique } from "../src/domain/SetTechnique";
import { TrainingAnalytics } from "../src/domain/TrainingAnalytics";
import { TrainingVolume } from "../src/domain/TrainingVolume";
import { DEFAULT_SETTINGS, exerciseById, makeWorkout, type ExecutionProfile as Profile, type Workout } from "../src/lib/model";

const now = new Date("2026-11-10T12:00Z");
const options = { now, timeZone: "UTC" };
const engine = new HypertrophyAuditEngine();
function session(id: string, ...profiles: Profile[]) {
  const w = makeWorkout([id], [], "UTC", false, now);
  w.exercises[0].sets = profiles.map((execution, i) => ({ id: `s${i}`, weight: 60, reps: 8, rir: 2, done: true, warmup: false, execution }));
  return w;
}
const audit = (w: Workout) => engine.auditWorkouts([w], options);
const region = (w: Workout, id: HypertrophyRegionId) => audit(w).regions.find(row => row.region === id)!;
function anatomy(w: Workout, muscle: string) {
  const row = new TrainingAnalytics([w], options).anatomicalLoad().find(m => m.id === muscle)!;
  return [row.direct, row.assisting];
}

test("Техника ног: парсер, наследование, сброс поля и сохранность старых записей", () => {
  for (const [field, values] of Object.entries(lowerLabels)) {
    for (const value of Object.keys(values)) assert.deepEqual(ExecutionProfile.parse({ [field]: value }), { [field]: value });
    for (const value of ["constructor", "__proto__", "", 1, null, [], {}]) assert.throws(() => ExecutionProfile.parse({ [field]: value }));
  }
  const [e] = session("legpress", { pressDepth: "deep", tempo: "2-1-2" }).exercises;
  e.execution = { footHeight: "mid", rom: "full", stance: "high wide" };
  const changed = withSetTechnique(e.sets[0], { footHeight: "low" });
  assert.deepEqual(withSetTechnique(changed, { footHeight: undefined }), e.sets[0]);
  assert.deepEqual(recordedTechnique(exerciseById("legpress"), ExecutionIdentity.profile(e, changed)), { pressDepth: "deep", footHeight: "low" });
  assert.match(ExecutionIdentity.describe(e, changed), /Глубоко · Стопы: низко/);
  assert.equal(techniqueNote({ footHeight: "high" }), "Стопы: высоко");
  assert.equal(recordedTechnique(exerciseById("legpress"), { stance: "high wide" }), undefined);
  assert.deepEqual(ExecutionProfile.parse({ stance: "high wide", tempo: "2-1-2" }), { stance: "high wide", tempo: "2-1-2" });
});

test("Присед: глубина меняет акцент ягодичной и приводящей, но не закрывает новые цели и не умножает объём", () => {
  assert.equal(AUDITED_REGIONS.length, 18);
  assert.equal(REGION_META.adductor_magnus.audited, false);
  for (const id of ["squat", "front-squat", "goblet", "smith-squat", "hack-squat", "pendulum-squat"]) {
    const w = session(id, { squatDepth: "above" }, { squatDepth: "below" });
    const original = structuredClone(w);
    for (const [muscle, zone] of [["gluteus-maximus", "glutes_stretched"], ["adductor-magnus", "adductor_magnus"]] as const) {
      assert.deepEqual(anatomy(w, muscle), [1, 1], id);
      const area = region(w, zone);
      assert.deepEqual([area.direct, area.indirect, area.volume, area.modelVolume], [1, 1, 1.5, 1.5]);
    }
    assert.deepEqual(anatomy(w, "quadriceps-vasti"), [2, 0]);
    assert.equal(region(w, "quads_vasti").sources.length, 2);
    assert.equal(region(w, "hams_hinge").volume, 0);
    const report = audit(w);
    assert.deepEqual([report.workingSets, report.totalSets, report.stretchStimulusShare], [2, 2, 50]);
    assert.equal(sessionMuscleLoad(w, [], DEFAULT_SETTINGS, now).done, 2);
    assert.deepEqual(new TrainingAnalytics([w], options).zoneLoad(), new TrainingAnalytics([session(id, {}, {})], options).zoneLoad());
    assert.deepEqual(w, original);
  }
});

test("Жим: высота без глубины не предсказывает акцент; в глубоком жиме квадрицепс не выключается", () => {
  const w = session("legpress", { footHeight: "high", pressDepth: "shallow" }, { footHeight: "low", pressDepth: "moderate" },
    { footHeight: "high", pressDepth: "moderate" }, { footHeight: "high", pressDepth: "deep" });
  const glutes = region(w, "glutes_stretched");
  assert.deepEqual(glutes.sources.map(row => row.weight), [0.5, 0.5, 1, 1]);
  assert.deepEqual(anatomy(w, "gluteus-maximus"), [2, 2]);
  assert.equal(region(w, "quads_vasti").direct, 4);
  assert.equal(region(w, "hams_hinge").volume, 0);
  assert.equal(region(w, "adductor_magnus").direct, 1);
  const noDepth = session("legpress", { footHeight: "low" }, { footHeight: "high" });
  assert.deepEqual(anatomy(noDepth, "gluteus-maximus"), [0, 2]);
  assert.deepEqual(region(noDepth, "glutes_stretched").sources.map(x => x.weight), [1, 1]);
});

test("Румынская тяга: сгибание колена меняет длину, а не паттерн; сидя и лёжа не заменяют тягу", () => {
  for (const id of ["rdl", "db-rdl"]) {
    const w = session(id, { rdlKnee: "slight" }, { rdlKnee: "bent" });
    assert.equal(region(w, "hams_hinge").direct, 2);
    assert.equal(region(w, "glutes_stretched").direct, 2);
    assert.equal(region(w, "hams_knee_flexion").volume, 0);
    assert.equal(audit(w).stretchStimulusShare, 75);
    assert.equal(region(w, "hams_hinge").sources.length, 2);
  }
  for (const id of ["legcurl-seated", "legcurl-prone"]) {
    const w = session(id, {});
    assert.equal(region(w, "hams_knee_flexion").direct, 1);
    assert.equal(region(w, "hams_hinge").volume, 0);
    assert.deepEqual(anatomy(w, "biceps-femoris-short"), [1, 0]);
    assert.equal(audit(w).stretchStimulusShare, id === "legcurl-seated" ? 100 : 50);
    assert.match(lowerBodyGuide(exerciseById(id))!.peak, /Зависит от механизма/);
  }
});

test("Колено меняет акцент икр в анатомии и аудите, не выключая камбаловидную", () => {
  for (const id of ["calf-seated", "calf-standing-machine", "calf-legpress"]) {
    const w = session(id, { calfKnee: "bent" }, { calfKnee: "straight" });
    assert.deepEqual(anatomy(w, "gastrocnemius"), [1, 1]);
    assert.deepEqual(anatomy(w, "soleus"), [2, 0]);
    assert.deepEqual(BiomechanicsEngine.analyzeWeek([w], w.date, options).calvesSplit, { soleus: 2, gastrocnemius: 1 });
    assert.equal(region(w, "calves_gastroc").direct, 1);
    assert.equal(region(w, "calves_soleus").volume, 1.5);
    assert.equal(audit(w).workingSets, 2);
  }
});

test("Часть движения не равна пику сопротивления; неопределённые углы и неизвестный ROM не дают ложного нуля", () => {
  const w = session("legpress", { pressDepth: "deep" }, { pressDepth: "deep", rom: "shortened_partial" },
    { pressDepth: "deep", rom: "custom" }, { startAngle: 60 });
  const [e] = w.exercises;
  const exercise = exerciseById(e.exerciseId)!;
  assert.equal(setEmphasis(e, e.sets[0], exercise), undefined);
  assert.equal(setEmphasis(e, e.sets[1], exercise)?.source, "recorded");
  assert.equal(audit(w).unratedStretchSets, 2);
  assert.equal(audit(w).stretchStimulusShare, 60.6);
  assert.equal(new Set(e.sets.map(s => lowerBodyGuide(exercise, s.execution)?.peak)).size, 1);
  const report = engine.auditRoutines([{ id: "legs", revision: 1, name: "Ноги", days: [1], notes: "", progression: "repeat",
    repMin: 8, repMax: 10, restSeconds: 90, incrementKg: 2.5, exercises: w.exercises }]);
  assert.deepEqual(report.regions, audit(w).regions);
  assert.equal(report.stretchStimulusShare, audit(w).stretchStimulusShare);
});

test("Рекорды и 1ПМ: свой профиль, без неглубоких повторений даже при унаследованной полной ROM", () => {
  const w = session("squat", { squatDepth: "above" }, { squatDepth: "below" }, { squatDepth: "parallel" });
  const [entry] = w.exercises;
  entry.execution = { rom: "full" };
  const [above, below] = entry.sets;
  assert.equal(TrainingVolume.e1rm(above, entry), null);
  assert.ok(TrainingVolume.e1rm(below, entry));
  const [press] = session("legpress", { pressDepth: "shallow", rom: "full" }).exercises;
  assert.equal(ExecutionIdentity.supportsMax(press, press.sets[0]), false);
  const records = new PersonalRecordsCalculator([w], now).calculateRecords("UTC");
  assert.equal(records.length, 3);
  assert.equal(records.filter(row => row.bestE1rm).length, 2);
  const live = new LivePrDetector([w]);
  const heavier = { ...below, weight: 70 };
  assert.ok(live.checkSet(entry, heavier));
  assert.equal(live.checkSet(entry, { ...heavier, execution: {} }), null);
  assert.equal(live.checkSet(entry, { ...heavier, execution: { squatDepth: "above" } }), null);
});

test("Замена приседа тягой не переносит глубину в ключ рекорда даже при том же правиле веса", () => {
  const [entry] = session("squat", { squatDepth: "above" }, { squatDepth: "below", tempo: "2-1-2" }).exercises;
  entry.execution = { squatDepth: "parallel", rom: "full" };
  const original = structuredClone(entry);
  const swapped = ExerciseSwap.rename(entry, exerciseById("rdl")!);
  assert.deepEqual(swapped.execution, { rom: "full" });
  assert.deepEqual(swapped.sets.map(s => s.execution), [undefined, { tempo: "2-1-2" }]);
  assert.deepEqual(swapped.sets.map(s => [s.done, s.weight, s.reps]), [[true, 60, 8], [true, 60, 8]]);
  const fresh = ExerciseSwap.routineSets(entry.sets, exerciseById("rdl")!);
  assert.deepEqual(fresh.map(s => s.execution), [undefined, { tempo: "2-1-2" }]);
  assert.ok(fresh.every((s, i) => !s.done && !s.weight && s.id !== entry.sets[i].id));
  assert.deepEqual(entry, original);
});

test("Отметка нижнего участка неглубокого движения не означает длинное положение полной амплитуды", () => {
  for (const w of [session("squat", { squatDepth: "above", rom: "lengthened_partial" }),
    session("legpress", { pressDepth: "shallow", rom: "lengthened_partial" })]) {
    const [entry] = w.exercises;
    const exercise = exerciseById(entry.exerciseId)!;
    assert.equal(audit(w).stretchStimulusShare, 0);
    assert.equal(audit(w).workingSets, 1);
    assert.equal(setEmphasis(entry, entry.sets[0], exercise)?.source, "recorded");
    assert.match(lowerBodyGuide(exercise, entry.sets[0].execution)?.length ?? "", /ограниченной глубине/);
  }
});

test("Уточнение стоп не требуется повторно, а название целевой мышцы не подменяет движение", () => {
  const agent = new BiomechanicalMuscleAgent();
  const press = agent.resolveOffline({ queryText: "Жим ногами, носки наружу" });
  assert.equal(press.clarifyingQuestions[0]?.param, "stanceFootHeight");
  const known = agent.resolveOffline({ queryText: "Жим ногами", executionProfile: { footHeight: "mid" } });
  assert.deepEqual(known.clarifyingQuestions, []);
  assert.ok(BiomechanicalMuscleAgent.exerciseMarking(known));
  assert.equal(agent.resolveOffline({ queryText: "Присед для ягодичных" }).solved.regions.quads_vasti, 1);
  assert.equal(agent.resolveOffline({ queryText: "Румынская тяга с гантелями для ягодичных" }).descriptor.profile.implement, "dumbbell");
  assert.equal(agent.resolveOffline({ queryText: "Ягодичный мост" }).solved.regions.glutes_shortened, 1);
});

test("Не переносим модель на архив, чужое упражнение или личную копию", () => {
  const squat = exerciseById("squat")!;
  const profile: Profile = { squatDepth: "below" };
  for (const exercise of [exerciseById("squat", 1), { ...squat, recording: { ...squat.recording, type: "duration" as const } },
    { ...squat, provenance: { ...squat.provenance, reviewStatus: "legacy-unreviewed" as const } }]) {
    assert.equal(techniqueKind(exercise), undefined);
    assert.equal(lowerBodyGuide(exercise, profile), undefined);
  }
  for (const id of ["bench", "rdl", "legcurl-seated", "calf-legpress", "lunge-bar", "row"]) {
    assert.equal(recordedTechnique(exerciseById(id), profile), undefined);
  }
  const agent = new BiomechanicalMuscleAgent();
  for (const name of ["Подъём на носки в жиме ногами", "Жим носками в тренажёре для жима ногами 45°"]) {
    const out = agent.resolveOffline({ queryText: name, executionProfile: { calfKnee: "bent" } });
    assert.equal(out.solved.regions.calves_soleus, 1);
    assert.equal(out.solved.regions.quads_vasti, undefined);
  }
});
