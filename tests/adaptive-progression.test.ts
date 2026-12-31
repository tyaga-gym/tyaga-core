import assert from "node:assert/strict";
import test from "node:test";
import { addCalendarDays } from "../src/lib/calendar";
import { makeExerciseEntry, makeSets, makeWorkout } from "../src/lib/model";
import type { Routine, Workout } from "../src/lib/types";
import { adaptiveProgression, type AdaptationOptions } from "../src/domain/AdaptiveProgression";
import { exerciseResults } from "../src/domain/ExerciseResults";
import { MuscleReadiness } from "../src/domain/MuscleReadiness";
import { reviewProgram, type ReviewInput } from "../src/domain/ProgramReview";
import { DEFAULT_GYM_INVENTORY } from "../src/domain/GymInventory";
import { SmartCoach } from "../src/domain/SmartCoach";
import { DELOAD_CYCLE, TrainingProgram } from "../src/domain/TrainingProgram";

const today = "2026-11-10";
const now = new Date(`${today}T12:00Z`);
const timeZone = "Europe/Saratov";
function plan(id = "bench", results = [8, 9, 12, 12], rir = 2, count = 3, age = 3) {
  const entry = makeExerciseEntry(id);
  entry.sets = makeSets(count);
  const day: Routine = { ...TrainingProgram.empty(), exercises: [entry], id: "A", name: "Верх", days: [1, 4], progression: "double", revision: 1 };
  const workouts = results.map((reps, i) => {
    const w = makeWorkout([id]);
    w.routineId = day.id;
    w.date = addCalendarDays(today, -age - (results.length - i - 1) * 7);
    w.timeZone = timeZone;
    w.createdAt = `${w.date}T10:00:00Z`;
    w.exercises[0].sets = makeSets(count, 60, reps, rir).map(s => ({ ...s, done: true }));
    return w;
  });
  return { workouts, routines: [day], nowMs: now.getTime(), timeZone } satisfies ReviewInput;
}
function report(input: ReviewInput, patch: Partial<AdaptationOptions> = {}) {
  const coach: AdaptationOptions["coach"] = { state: "PEAK_PROGRESSIVE", stateLabel: "По журналу", energyStatus: "unknown",
    readiness: MuscleReadiness.fromWorkoutsV2(input.workouts, today, timeZone, now), painExerciseIds: new Set(), silenceActive: false };
  return adaptiveProgression(input, reviewProgram(input), { coach, inventory: { ...DEFAULT_GYM_INVENTORY, stackStepKg: 5 }, goals: [], ...patch });
}
const first = (input: ReviewInput, patch?: Partial<AdaptationOptions>) => report(input, patch).rows[0];
const last = (w: Workout[]) => w.at(-1)!.exercises[0];

test("Одна рекомендация на повторяющийся день. Две полные серии на потолке → реальный шаг, без правки журнала", () => {
  const p = plan();
  const before = structuredClone(p);
  const { rows, groups } = report(p);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].trend, "moreReps");
  assert.equal(rows[0].advice.kind, "weight");
  assert.deepEqual([rows[0].advice.load, rows[0].advice.reps], [62.5, 8]);
  assert.deepEqual(rows[0].samples.map(v => v.reps), [[8, 8, 8], [9, 9, 9], [12, 12, 12], [12, 12, 12]]);
  assert.equal(groups.find(g => g.id === "chest")?.signal, "single");
  assert.deepEqual(p, before);
  assert.deepEqual(report({ ...p, workouts: [...p.workouts].reverse() }), { ...report(p), rows });
  const alt = plan("bench", [8, 8, 10, 10]);
  for (const w of alt.workouts.slice(-2)) w.exercises[0].sets[1].reps = 9;
  const step = first(alt).advice;
  assert.equal(step.kind, "reps");
  assert.deepEqual([step.set, step.reps], [2, 10]);
});

test("Прибавка повторов с потерей запаса, смешанные веса и падение в последнем подходе — не прогресс всей серии", () => {
  const p = plan();
  for (const w of p.workouts.slice(-2)) w.exercises[0].sets[1].rir = 1;
  assert.equal(first(p).trend, "variable");
  assert.equal(first(p).advice.kind, "hold");
  last(p.workouts).sets[2].weight = 55;
  assert.equal(first(p).advice.kind, "observe");
  const q = plan("bench", [8, 10, 12, 12]);
  last(q.workouts).sets[2].reps = 11;
  assert.equal(first(q).advice.kind, "hold");
  const reserve = plan("bench", [10, 10, 10, 10]);
  for (const w of reserve.workouts.slice(-2)) w.exercises[0].sets[2].rir = 3;
  assert.equal(first(reserve).trend, "moreReserve");
  assert.equal(first(plan("bench", [8, 9, 10, 12])).advice.kind, "hold");
});

test("Новая отметка подтверждена дважды: больший вес без потери повторов, а у гравитрона — меньше помощи", () => {
  const p = plan("bench", [10, 10, 10, 10]);
  for (const w of p.workouts.slice(-2)) w.exercises[0].sets.forEach(s => { s.weight += 2.5; });
  assert.equal(first(p).trend, "load");
  last(p.workouts).sets[2].reps = 8;
  assert.equal(first(p).trend, "variable");
  const pull = plan("pullup-assisted", [12, 12, 12, 12]);
  for (const e of [...pull.routines[0].exercises, ...pull.workouts.map(w => w.exercises[0])]) {
    e.machineInstanceId = "P";
    e.bodyMassKg = 82;
  }
  pull.workouts.forEach((w, i) => w.exercises[0].sets.forEach(s => { s.weight = 0; s.assistanceKg = i < 2 ? 25 : 20; }));
  const row = first(pull);
  assert.equal(row.trend, "load");
  assert.equal(row.unit, "кг помощи");
  assert.equal(row.advice.kind, "weight");
  assert.equal(row.advice.load, 15);
  assert.equal(first(pull, { currentBodyweightKg: 80 }).advice.kind, "observe");
  assert.match(first(pull, { inventory: DEFAULT_GYM_INVENTORY }).advice.reason, /шаг стека/);
  const nearMass = structuredClone(pull);
  for (const w of nearMass.workouts) w.exercises[0].sets.forEach(s => { s.assistanceKg = 75; });
  assert.equal(first(nearMass).advice.kind, "hold");
  last(nearMass.workouts).sets.forEach(s => { s.assistanceKg = 85; });
  assert.equal(first(nearMass).advice.kind, "observe");
  delete pull.workouts[0].exercises[0].bodyMassKg;
  assert.equal(first(pull).advice.kind, "observe");
  delete pull.routines[0].exercises[0].machineInstanceId;
  assert.equal(first(pull).samples.length, 0);
});

test("Односторонняя серия и калибровка станции не переносятся между вариантами", () => {
  const p = plan("db-row", [8, 8, 9, 9]);
  for (const e of [...p.routines[0].exercises, ...p.workouts.map(w => w.exercises[0])]) e.performedSides = "left";
  const left = first(p);
  assert.deepEqual([left.side, left.perSide, left.advice.kind], ["left", true, "reps"]);
  p.routines[0].exercises[0].performedSides = "right";
  assert.equal(first(p).samples.length, 0);
  const machine = plan("lat-pulldown");
  machine.routines[0].incrementKg = 5;
  assert.match(first(machine).advice.reason, /тренажёр/);
  for (const e of [...machine.routines[0].exercises, ...machine.workouts.map(w => w.exercises[0])]) {
    e.machineInstanceId = "M";
    e.machineSnapshot = { id: "M", nickname: "Станция", gym: "Зал", aliases: [], revision: 1, calibration: { stackRatio: 1 },
      model: { id: "model", manufacturer: "M", model: "A", mechanism: "cable", loadSemantics: "stack_marking" } };
  }
  assert.equal(first(machine).advice.kind, "weight");
  assert.equal(first(machine, { inventory: DEFAULT_GYM_INVENTORY }).advice.kind, "hold");
  last(machine.workouts).machineSnapshot!.calibration = { stackRatio: 0.5 };
  assert.equal(first(machine).samples.length, 0);
});

test("Отказы, пропуски, разминка, неизвестный RIR и плановые отметки не становятся выполненной целью", () => {
  for (const key of ["skipped", "unchecked", "drop", "warmup", "unknown", "failure", "suppressed", "deload", "short", "duplicate", "other technique"]) {
    const p = plan();
    const e = last(p.workouts);
    const s = e.sets[2];
    if (key === "skipped") s.droppedBy = "stop_set";
    if (key === "unchecked") s.done = false;
    if (key === "drop") s.kind = "dropset";
    if (key === "warmup") s.warmup = true;
    if (key === "unknown") s.rir = null;
    if (key === "failure") s.rir = 0;
    if (key === "suppressed") s.laidV2 = { suppressed: true };
    if (key === "deload") p.workouts.at(-1)!.name += " [Разгрузка]";
    if (key === "short") s.execution = { rom: "shortened_partial" };
    if (key === "duplicate") s.id = e.sets[0].id;
    if (key === "other technique") s.execution = { benchAngle: 40 };
    assert.ok(["observe", "hold"].includes(first(p).advice.kind), key);
  }
  const p = plan();
  last(p.workouts).sets.unshift({ ...makeSets(1, 20, 10, null)[0], warmup: true, done: true });
  assert.equal(first(p).advice.kind, "weight");
});

test("День программы, свободная серия и архив другого плана не смешиваются. Одинаковая дата не доказывает две попытки", () => {
  const p = plan();
  p.workouts.forEach(w => { w.routineId = "B"; });
  assert.equal(first(p).samples.length, 0);
  p.workouts.forEach(w => { delete w.routineId; });
  assert.equal(first(p).free, true);
  p.routines[0].historyScope = "routine";
  assert.equal(first(p).samples.length, 0);
  p.workouts.at(-1)!.routineId = "A";
  assert.equal(first(p).samples.length, 1);
  p.workouts.push({ ...p.workouts.at(-1)!, id: "second" });
  assert.equal(first(p).advice.kind, "observe");
  const mixed = plan();
  mixed.workouts.push({ ...mixed.workouts.at(-1)!, id: "duplicate-date" });
  assert.match(first(mixed).advice.reason, /порядок/);
});

test("Нельзя пропустить неудачную попытку между двумя удачными или определить первую серию по ID", () => {
  for (const kind of ["skipped", "deload", "ambiguous", "failedLatest"]) {
    const p = plan("bench", [12, 12]);
    const extra = structuredClone(p.workouts[0]);
    extra.id = `A-${kind}`;
    if (kind !== "ambiguous") {
      extra.date = addCalendarDays(today, kind === "failedLatest" ? -1 : -5);
      extra.createdAt = `${extra.date}T10:00:00Z`;
      if (kind === "deload") extra.name += " (разгрузка)";
      else extra.exercises[0].sets.forEach(s => { s.done = false; });
    }
    p.workouts.push(extra);
    assert.equal(first(p).advice.kind, "observe", kind);
    assert.equal(first(p).trend, "insufficient");
  }
  const q = plan("bench", [12, 12]);
  assert.equal(first(q).advice.kind, "weight");
  assert.equal(first(q).trend, "insufficient");
});

test("Сначала ревизия, затем время. Будущая замена удаляет прежний факт. Длинный перерыв исключает совет", () => {
  const p = plan();
  const original = p.workouts.at(-1)!;
  p.workouts.push(original, { ...original, revision: 3, date: today, createdAt: `${today}T12:01Z` });
  assert.equal(first(p).samples.length, 3);
  assert.equal(first(p).advice.kind, "hold");
  assert.match(first(plan("bench", [12, 12], 2, 3, 14)).advice.reason, /свеж/);
  const gap = plan("bench", [12, 12]);
  gap.workouts[0].date = addCalendarDays(today, -20);
  assert.match(first(gap).advice.reason, /перерыв/);
});

test("Условия программы, подлинная цель и оборудование ограничивают шаг, не присваивая себе старый рекорд", () => {
  const p = plan();
  const [series] = exerciseResults(p.workouts, { now, timeZone });
  const goal = { name: "Жим", context: series.context, load: 60, reps: 12, count: 3, unit: "кг" };
  assert.equal(first(p, { goals: [goal] }).advice.kind, "weight");
  assert.equal(first(p, { goals: [{ ...goal, count: 4 }] }).advice.kind, "hold");
  assert.equal(first(p, { inventory: { ...DEFAULT_GYM_INVENTORY, minPlateKg: 2.5 } }).advice.kind, "hold");
  const db = plan("flat-db-press");
  assert.equal(first(db).advice.kind, "hold");
  assert.equal(first(db, { inventory: { ...DEFAULT_GYM_INVENTORY, dumbbellStepsKg: [60, 62.5] } }).advice.kind, "weight");
  p.routines[0].progression = "repeat";
  assert.equal(first(p).advice.kind, "hold");
});

test("Местная усталость не равна спаду. Лишь повторный спад при дополнительной тяжёлой работе даёт минус одну строку", () => {
  const p = plan("bench", [12, 12, 9, 9], 1);
  assert.equal(first(p).trend, "fewer");
  assert.equal(first(p).advice.kind, "recover");
  const extra = plan("flat-db-press", [10], 2, 3, 5).workouts[0];
  p.workouts.push(extra);
  const coach = SmartCoach.analyze(p.workouts, p.routines, today, timeZone, now).v2;
  const step = first(p, { coach }).advice;
  assert.equal(step.kind, "reduce");
  assert.equal(step.count, 2);
  const heavy = plan("bench", [8, 8, 12, 12], 2, 12, 0);
  assert.equal(first(heavy).advice.kind, "recover");
  assert.equal(first(p, { coach: { ...coach, silenceActive: true } }).advice.kind, "recover");
});

test("Плато: замена только после шести недель, не для базы, с фильтрами и без переноса веса", () => {
  const results = Array(7).fill(10);
  assert.equal(first(plan("bench", results, 1)).advice.kind, "hold");
  assert.equal(first(plan("curl-bar", results.slice(1), 1)).advice.kind, "hold");
  const p = plan("curl-bar", results, 1);
  const row = first(p);
  assert.equal(row.trend, "plateau");
  assert.equal(row.advice.kind, "rotate");
  assert.ok(!("load" in row.advice));
  const excluded = new Set([row.advice.nextId]);
  const next = first({ ...p, excluded }).advice;
  assert.ok(next.kind !== "rotate" || !excluded.has(next.nextId));
  assert.notEqual(first({ ...p, available: [] }).advice.kind, "rotate");
  assert.equal(first({ ...p, energyStatus: "deficit" }).advice.kind, "hold");
});

test("Приоритет ограничений: боль, восстановление, возраст, смешанные циклы, приватность", () => {
  const p = plan();
  for (const patch of [{ resting: true }, { readOnly: true }, { deloadUntil: today }, { excluded: new Set(["bench"]) },
    { pain: [{ zone: "elbow" as const, timestamp: now.getTime(), severity: 3 as const }] }]) {
    assert.equal(first({ ...p, ...patch }).advice.kind, "observe");
  }
  const locked = { ...p.routines[0], id: "locked", cycle: DELOAD_CYCLE };
  const data = report({ ...p, routines: [...p.routines, locked], profile: { measurements: { femurCm: 52.3 } } });
  assert.equal(data.rows.find(r => r.routineId === "locked")?.advice.kind, "observe");
  assert.equal(data.rows.find(r => r.routineId === "A")?.advice.kind, "weight");
  assert.doesNotMatch(JSON.stringify(data), /measurements|femurCm|52\.3|machineSnapshot|workouts|bodyMassKg|createdAt|notes/);
});

test("Сигнал группы требует двух разных основных движений, а не второго дня или помогающей роли", () => {
  const a = plan();
  const b = plan("flat-db-press");
  b.routines[0].id = "B";
  b.workouts.forEach(w => { w.routineId = "B"; });
  const data = { ...a, routines: [...a.routines, ...b.routines], workouts: [...a.workouts, ...b.workouts] };
  const groups = report(data).groups;
  assert.equal(groups.find(g => g.id === "chest")?.signal, "improving");
  assert.equal(groups.find(g => g.id === "triceps")?.signal, "single");
  last(b.workouts).sets[0].rir = 0;
  assert.equal(report(data).groups.find(g => g.id === "chest")?.signal, "mixed");
});
