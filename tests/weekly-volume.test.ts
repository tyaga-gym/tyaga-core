import assert from "node:assert/strict";
import test from "node:test";
import { addCalendarDays } from "../src/lib/calendar";
import { makeExerciseEntry, makeSets, makeWorkout } from "../src/lib/model";
import type { Routine } from "../src/lib/types";
import type { AdaptationOptions } from "../src/domain/AdaptiveProgression";
import { exerciseResults } from "../src/domain/ExerciseResults";
import { DEFAULT_GYM_INVENTORY } from "../src/domain/GymInventory";
import { MuscleReadiness } from "../src/domain/MuscleReadiness";
import { reviewProgram, type ReviewInput } from "../src/domain/ProgramReview";
import { SmartCoach } from "../src/domain/SmartCoach";
import { DELOAD_CYCLE, TrainingProgram } from "../src/domain/TrainingProgram";
import { weeklyVolume } from "../src/domain/WeeklyVolume";
import type { VolumeReferenceOverrides } from "../src/domain/VolumeReferences";

const today = "2026-11-10";
const timeZone = "Europe/Saratov";
const now = new Date(`${today}T12:00Z`);
function session(ids: string[], date: string, reps = 10, rir: number | null = 1, count = 3) {
  const w = makeWorkout(ids);
  w.date = date;
  w.timeZone = timeZone;
  w.createdAt = `${date}T09:00Z`;
  w.routineId = "A";
  for (const e of w.exercises) e.sets = makeSets(count, e.exerciseId === "bench" ? 60 : 16, reps, rir).map(s => ({ ...s, done: true }));
  return w;
}
function fixture(ids = ["bench", "fly-db-flat"], reps = [10, 10, 10, 10], count = 3) {
  const exercises = ids.map(id => ({ ...makeExerciseEntry(id), sets: makeSets(count) }));
  const day: Routine = { ...TrainingProgram.empty(), exercises, id: "A", name: "Верх", days: [5], progression: "double", revision: 1 };
  const workouts = reps.map((n, i) => session(ids, addCalendarDays(today, -3 - 7 * (reps.length - i - 1)), n, 1, count));
  return { workouts, routines: [day], nowMs: now.getTime(), timeZone } satisfies ReviewInput;
}
function report(p: ReviewInput, config: Partial<AdaptationOptions> = {}, refs?: VolumeReferenceOverrides) {
  const plan = reviewProgram(p);
  const coach: AdaptationOptions["coach"] = { state: "PEAK_PROGRESSIVE", stateLabel: "По журналу", energyStatus: "unknown", silenceActive: false,
    painExerciseIds: new Set(), readiness: MuscleReadiness.fromWorkoutsV2(p.workouts, plan.from, p.timeZone, new Date(p.nowMs)) };
  return weeklyVolume(p, plan, { coach, inventory: DEFAULT_GYM_INVENTORY, goals: [], ...config }, refs);
}
const chest = (p: ReviewInput, config?: Partial<AdaptationOptions>, refs?: VolumeReferenceOverrides) => report(p, config, refs).items.find(g => g.id === "chest")!;
const kind = (p: ReviewInput, config?: Partial<AdaptationOptions>) => chest(p, config).advice.kind;

test("Стабильная низкая неделя, два плато и сохранённый диапазон → один пробный подход без правки шаблона", () => {
  const p = fixture();
  const before = structuredClone(p);
  const data = report(p);
  const g = chest(p);
  assert.equal(data.items.length, 10);
  assert.deepEqual(data.dates[3], { from: "2026-11-02", through: "2026-11-08" });
  assert.deepEqual(g.weeks.map(w => w.units), [6, 6, 6, 6]);
  assert.deepEqual([g.weeklyBaseline, g.hardBaseline, g.plan.units, g.min, g.recovery?.status], [6, 6, 6, 8, "fresh"]);
  assert.equal(g.advice.kind, "add");
  assert.deepEqual(g.advice.step, { day: "Верх", date: "2026-11-14", before: 3, after: 4, name: "Разведения гантелей лёжа" });
  assert.deepEqual(g.sources.map(s => [s.trend, s.onTarget, s.total, s.strained]), [["plateau", 6, 6, 6], ["plateau", 6, 6, 6]]);
  const live = SmartCoach.analyze(p.workouts, p.routines, today, timeZone, now).v2;
  assert.equal(kind(p, { coach: live }), "add");
  assert.deepEqual(p, before);
  assert.deepEqual(report({ ...p, workouts: [...p.workouts].reverse() }), data);
  assert.doesNotMatch(JSON.stringify(data), /bodyMassKg|biacromialCm|measurements|longLevers|machineInstanceId|createdAt|workouts|routineId/);
});

test("Для ориентира жим даёт 0,5 трицепсу, две дельты не удваивают плечи, стабилизация не считается", () => {
  const p = fixture();
  p.routines[0].days = [0, 3];
  const rows = report(p).items;
  const tri = rows.find(g => g.id === "triceps")!;
  assert.deepEqual(tri.plan, { direct: 0, indirect: 6, units: 3 });
  assert.deepEqual([tri.weeks[3].direct, tri.weeks[3].indirect, tri.weeks[3].hard, tri.advice.kind], [0, 3, 1.5, "observe"]);
  assert.deepEqual(rows.find(g => g.id === "shoulders")!.plan, { direct: 0, indirect: 12, units: 6 });
  assert.equal(rows.find(g => g.id === "back")!.weeks[3].units, 0);
  assert.equal(kind(p), "hold");
});

test("Подтверждённое улучшение, одно движение, спад один раз и запас ниже требуемого не дают прибавки", () => {
  const better = fixture(["bench"], [8, 8, 10, 10]);
  assert.equal(kind(better), "hold");
  assert.match(chest(better).advice.reason, /Растёт/);
  assert.equal(kind(fixture(["bench"])), "hold");
  for (const reps of [[10, 10, 10, 8], [6, 6, 6, 6], [13, 13, 13, 13]]) assert.equal(kind(fixture(undefined, reps)), "hold");
  const failure = fixture();
  for (const w of failure.workouts) w.exercises[0].sets[2].rir = 0;
  assert.equal(chest(failure).weeks[3].failure, 1);
  assert.equal(kind(failure), "hold");
  const mixed = fixture();
  mixed.workouts.slice(-2).forEach(w => w.exercises[0].sets.forEach(s => { s.weight += 2.5; }));
  assert.equal(chest(mixed).sources[0].trend, "load");
  assert.equal(kind(mixed), "hold");
});

test("Повторный спад с накоплением тяжёлой работы: ровно один минус, не повторять снижение из прогрессии", () => {
  const p = fixture(["bench"], [12, 12, 9, 9]);
  assert.equal(kind(p), "recover");
  const extra = session(["fly-db-flat"], "2026-11-05");
  delete extra.routineId;
  p.workouts.push(extra);
  assert.equal(kind(p), "recover", "план уже меньше прошедшей недели");
  p.routines[0].days = [0, 3];
  const g = chest(p);
  assert.deepEqual([g.weeklyBaseline, g.weeks[3].units, g.plan.units], [3, 6, 6]);
  assert.equal(g.advice.kind, "reduce");
  assert.match(g.advice.reason, /тот же шаг/);
  assert.deepEqual([g.advice.step.before, g.advice.step.after, g.advice.step.date], [3, 2, "2026-11-12"]);
  assert.equal(kind(p, { coach: SmartCoach.analyze(p.workouts, p.routines, today, timeZone, now).v2 }), "reduce");
  p.workouts[2].exercises[0].sets.forEach(s => { s.reps = 12; });
  assert.notEqual(kind(p), "reduce");
});

test("Для прибавки нужны свежие данные о работающих мышцах, RIR, непрерывные недели и отсутствие лишней нагрузки", () => {
  const p = fixture();
  const coach = SmartCoach.analyze(p.workouts, p.routines, today, timeZone, now).v2;
  assert.equal(kind(p, { coach: { ...coach, readiness: [] } }), "observe");
  assert.equal(kind(p, { coach: { ...coach, readiness: coach.readiness.filter(r => r.id === "chest") } }), "hold");
  const extra = session(["fly-db-flat"], today, 10, 1, 9);
  delete extra.routineId;
  const loaded = chest({ ...p, workouts: [...p.workouts, extra] });
  assert.equal(loaded.advice.kind, "recover");
  assert.deepEqual([loaded.weeks[3].units, loaded.recent.units], [6, 15]);
  extra.exercises[0].sets[0].rir = null;
  assert.equal(kind({ ...p, workouts: [...p.workouts, extra] }), "observe");
  p.workouts.splice(1, 1);
  assert.equal(chest(p).weeklyBaseline, null);
  assert.equal(kind(p), "observe");
  assert.equal(kind({ ...p, workouts: [] }), "observe");
});

test("Не добавлять при изменении ориентира, запрете, паузе, ограничении инвентаря, разгрузке или личной цели", () => {
  const p = fixture();
  const reference = { mv: 2, mev: 4, mavLow: 6, mavHigh: 8, mrv: 10 };
  assert.equal(chest(p, {}, { chest: reference }).advice.kind, "hold");
  assert.equal(chest(p, {}, { shoulders: { ...reference, mv: 1, mev: 2, mavLow: 2, mavHigh: 3, mrv: 3 } }).advice.kind, "hold");
  const patches: Partial<ReviewInput>[] = [{ resting: true }, { readOnly: true }, { excluded: new Set(["bench"]) }, { available: [] },
    { pain: [{ zone: "elbow", severity: 3, timestamp: now.getTime() }] }, { deloadUntil: today }];
  for (const patch of patches) assert.equal(kind({ ...p, ...patch }), "observe");
  assert.equal(kind({ ...p, energyStatus: "deficit" }), "hold");
  const coach = SmartCoach.analyze(p.workouts, p.routines, today, timeZone, now).v2;
  assert.equal(kind(p, { coach: { ...coach, silenceActive: true } }), "observe");
  const [series] = exerciseResults(p.workouts, { now, timeZone });
  assert.equal(kind(p, { goals: [{ name: "Жим", context: series.context, count: 3, reps: 12, unit: "кг", load: 60 }] }), "observe");
  p.routines[0].cycle = DELOAD_CYCLE;
  assert.equal(kind(p), "observe");
});

test("Факты не включают повторы редакций, ошибочные веса, разминку, пропуски и будущие записи, в том числе в тот же день", () => {
  const p = fixture(["bench"]);
  const w = p.workouts.at(-1)!;
  const s = w.exercises[0].sets;
  const base = s[0];
  s.push(base, { ...base, id: "wu", warmup: true }, { ...base, id: "drop", droppedBy: "stop_set" }, { ...base, id: "unchecked", done: false },
    { ...base, id: "invalid", reps: 0 }, { ...base, id: "empty", weight: 0 }, { ...base, id: "hidden", laidV2: { suppressed: true } });
  p.workouts.push(w);
  assert.equal(chest(p).weeks[3].units, 3);
  p.workouts.push({ ...w, revision: 3, date: today, createdAt: `${today}T12:01Z` });
  const g = chest(p);
  assert.deepEqual([g.weeks[3].units, g.recent.units, g.advice.kind], [0, 0, "observe"]);
});

test("Плато скрывает падение к концу серии: при тех же повторах за неделю не добавляем подходы", () => {
  const p = fixture();
  for (const w of p.workouts) w.exercises[0].sets.forEach((s, i) => { s.reps = 12 - i * 2; });
  const g = chest(p);
  assert.deepEqual(g.sources.map(m => [m.trend, m.fades, m.onTarget]), [["plateau", true, 6], ["plateau", false, 6]]);
  assert.equal(g.advice.kind, "hold");
  assert.match(g.advice.reason, /длительность отдыха/);
});

test("Недельный рост тяжёлой работы учитываем и тогда, когда дополнительный день уже вышел из последних семи дат", () => {
  const p = fixture(["bench"], [12, 12, 9, 9]);
  p.routines[0].days = [0, 3];
  const extra = session(["fly-db-flat"], "2026-11-02");
  delete extra.routineId;
  p.workouts.push(extra);
  const g = chest(p);
  assert.deepEqual([g.weeks[3].hard, g.recent.hard, g.hardBaseline], [6, 3, 3]);
  assert.equal(g.advice.kind, "reduce");
  assert.doesNotMatch(g.advice.reason, /тот же шаг/);
  extra.exercises[0].sets.forEach(s => { s.rir = 5; });
  assert.equal(kind(p), "recover", "изменения общего числа подходов недостаточно");
});

test("Тот же журнал: грудь на плато, сгибатели прогрессируют, плечи только помогают. Замеров в отчёте нет", () => {
  const p = fixture(["bench", "fly-db-flat", "curl-bar"]);
  for (const w of p.workouts.slice(-2)) w.exercises[2].sets.forEach(s => { s.reps = 11; });
  const data = report({ ...p, profile: { longLevers: true, biacromialCm: 47 } });
  const action = (id: string) => data.items.find(g => g.id === id)?.advice.kind;
  assert.deepEqual([action("chest"), action("biceps"), action("shoulders")], ["add", "hold", "observe"]);
  assert.doesNotMatch(JSON.stringify(data), /biacromialCm|measurements|longLevers|profile|bodyMassKg/);
});

test("Календарные границы выбирает часовой пояс профиля, а текущая неполная неделя не попадает в базу", () => {
  const p = { ...fixture(), nowMs: Date.parse("2026-11-08T20:01:00Z") };
  assert.equal(report(p).dates[3].through, "2026-11-08");
  assert.equal(report({ ...p, timeZone: "UTC" }).dates[3].through, "2026-11-01");
  assert.equal(report({ ...p, timeZone: "UTC" }).items.find(i => i.id === "chest")!.weeklyBaseline, null);
});

test("Смена техники, незавершённая попытка, свободные записи и чужая программа не дают назначения", () => {
  for (const key of ["rom", "machine", "free", "other", "superset", "missingRir", "oneSide", "done"]) {
    const p = fixture();
    const w = p.workouts.at(-1)!;
    const e = w.exercises[0];
    if (key === "rom") e.execution = { rom: "shortened_partial" };
    if (key === "machine") e.machineInstanceId = "elsewhere";
    if (key === "free") p.workouts.forEach(v => { delete v.routineId; });
    if (key === "other") p.workouts.forEach(v => { v.routineId = "B"; });
    if (key === "superset") e.supersetId = "pair";
    if (key === "missingRir") e.sets[1].rir = null;
    if (key === "oneSide") e.performedSides = "left";
    if (key === "done") e.sets[0].done = false;
    assert.ok(["observe", "hold"].includes(kind(p)), key);
  }
});
