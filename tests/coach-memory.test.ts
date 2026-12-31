import assert from "node:assert/strict";
import test from "node:test";
import { addCalendarDays, localDate } from "../src/lib/calendar";
import { makeExerciseEntry, makeSets, makeWorkout, type Routine, type Workout } from "../src/lib/model";
import { adaptiveProgression } from "../src/domain/AdaptiveProgression";
import { coachMemory, trialPrefill } from "../src/domain/CoachMemory";
import { exerciseResults } from "../src/domain/ExerciseResults";
import { seriesGuidance } from "../src/domain/ExerciseProgress";
import { toProgressionInventory } from "../src/domain/ProgressionEngine";
import { coachingPlan } from "../src/domain/CoachingPlan";
import { parseTrials, type CoachTrial } from "../src/domain/CoachTrials";
import { DEFAULT_GYM_INVENTORY } from "../src/domain/GymInventory";
import { reviewProgram, type ReviewInput } from "../src/domain/ProgramReview";
import { SmartCoach } from "../src/domain/SmartCoach";
import { DELOAD_CYCLE, TrainingProgram } from "../src/domain/TrainingProgram";
import { weeklyVolume } from "../src/domain/WeeklyVolume";

const today = "2026-11-10";
const date = (delta: number) => addCalendarDays(today, delta);
const timeZone = "Europe/Saratov";
const at = (delta: number, hour = 12) => Date.parse(`${date(delta)}T${hour}:00Z`);
function session(delta: number, reps: number[], options: { ids?: string[]; load?: number; rir?: number; rest?: number } = {}) {
  const w = makeWorkout(options.ids ?? ["bench"]);
  w.date = date(delta);
  w.timeZone = timeZone;
  w.createdAt = `${w.date}T10:00Z`;
  w.notes = "private note";
  w.routineId = "A";
  w.revision = 1;
  for (const e of w.exercises) e.sets = makeSets(reps.length, options.load ?? (e.exerciseId === "bench" ? 60 : 16), 10, options.rir ?? 2)
    .map((s, i) => ({ ...s, done: true, reps: reps[i], ...(i && options.rest ? { laidV2: { startedAt: at(delta, 10) + i * 120000,
      rest: { source: "measured" as const, sameSeconds: options.rest, globalSeconds: options.rest } } } : {}) }));
  return w;
}
function plan(values = [8, 8, 9, 9], ids = ["bench"], rir = 2) {
  const day: Routine = { ...TrainingProgram.empty(), exercises: ids.map(id => makeExerciseEntry(id)), id: "A", name: "Верх", days: [5],
    progression: "double", repMin: 8, repMax: 12, incrementKg: 2.5, revision: 1 };
  const workouts = values.map((n, i) => session(-3 - (values.length - i - 1) * 7, [n, n, n], { ids, rir }));
  return { workouts, routines: [day], nowMs: at(0), timeZone } satisfies ReviewInput;
}
function setup(p: ReviewInput, trials: CoachTrial[] = []) {
  const review = reviewProgram(p);
  const memory = coachMemory(p, trials);
  const coach = SmartCoach.analyze(p.workouts, [...p.routines], review.from, timeZone, new Date(p.nowMs), undefined, undefined, { lesson: memory.lesson }).v2;
  const options = { coach, lesson: memory.lesson, inventory: DEFAULT_GYM_INVENTORY, goals: [] };
  const report = coachingPlan(p, review, options, memory);
  return { ...report, ...memory, coach, review, options, progress: adaptiveProgression(p, review, options) };
}
const select = (p: ReviewInput) => setup(p).choices[0].trial;
const status = (p: ReviewInput, t: CoachTrial) => coachMemory(p, [t]).history[0]?.status;
const first = (p: ReviewInput, w: Workout) => { p.workouts.push(w); p.nowMs = at(4); };
const check = (p: ReviewInput, w: Workout) => { p.workouts.push(w); p.nowMs = at(11); };

test("Один выбранный повтор: проба и проверка по двум датам, без записи в план и без второго совета", () => {
  const p = plan();
  const snapshot = structuredClone(p);
  const t = select(p);
  assert.deepEqual(t.change, { kind: "reps", reps: 10, set: 1 });
  assert.deepEqual([t.baseDate, t.first.date, t.check.date], [date(-3), date(4), date(11)]);
  assert.deepEqual(p, snapshot);
  assert.doesNotMatch(JSON.stringify(t), /notes|execution|mass|pain|samples|workouts|private note|machine|Верх/);
  const s = setup(p, [t]);
  assert.deepEqual([s.history[0].status, s.choices.length, s.progress.rows[0].advice.kind], ["chosen", 0, "observe"]);
  first(p, session(4, [10, 9, 9]));
  assert.equal(status(p, t), "tried");
  check(p, session(11, [10, 10, 9]));
  assert.equal(status(p, t), "confirmed");
  assert.equal(coachMemory(p, [t]).lesson("A", "bench", "reps")?.level, "mixed");
  assert.deepEqual(coachMemory(p, []).history, []);
  assert.equal(coachMemory(p, []).lesson("A", "bench", "reps"), undefined);
});

test("Вес: новый вес, полная серия и запас дважды; при нуле тренер откладывает именно этот шаг", () => {
  const p = plan([8, 9, 12, 12]);
  const t = select(p);
  assert.deepEqual(t.change, { kind: "weight", reps: 8, load: 62.5 });
  const saved = setup(p, [t]);
  assert.deepEqual(saved.coach.weightIncreaseRecommendations, []);
  const trial = trialPrefill(coachMemory({ ...p, nowMs: at(4) }, [t]), "A", date(4));
  const other = { ...session(1, [12, 12, 12], { load: 90 }), routineId: "B" };
  const draft = (incrementKg: number) => new TrainingProgram({ ...p.routines[0], incrementKg })
    .start([...p.workouts, other], timeZone, date(4), date(4), { trial }).exercises[0].sets[0];
  assert.equal(draft(2.5).weight, 62.5);
  assert.equal(draft(2.5).rir, null);
  assert.equal(draft(5).weight, 60);
  first(p, session(4, [8, 8, 8], { load: 62.5 }));
  check(p, session(11, [9, 8, 8], { load: 62.5 }));
  assert.equal(status(p, t), "confirmed");
  p.workouts.at(-1)!.exercises[0].sets[2].rir = 0;
  const m = coachMemory(p, [t]);
  assert.equal(m.history[0].status, "cost");
  assert.equal(m.lesson("A", "bench", "weight", 2.5)?.level, "wait");
  assert.equal(m.lesson("A", "bench", "weight", 5), undefined);
  assert.equal(m.lesson("A", "bench", "reps"), undefined);
  assert.equal(m.lesson("B", "bench", "weight", 2.5), undefined);
  assert.equal(m.lesson("A", "squat", "weight", 2.5), undefined);
  assert.equal(coachMemory({ ...p, nowMs: at(25) }, [t]).lesson("A", "bench", "weight", 2.5)?.level, "mixed");
});

test("Перерасчёт после исправления, удаления, новой версии в будущем и изменения исходной тренировки", () => {
  const p = plan();
  const t = select(p);
  first(p, session(4, [10, 9, 9]));
  const confirmation = session(11, [10, 9, 9]);
  check(p, confirmation);
  const corrected = structuredClone(confirmation);
  corrected.revision = 2;
  corrected.exercises[0].sets[1].rir = 0;
  p.workouts.unshift(corrected);
  assert.equal(status(p, t), "cost");
  corrected.date = date(15);
  assert.equal(status(p, t), "tried");
  p.workouts.shift();
  assert.equal(status(p, t), "confirmed");
  p.workouts.pop();
  p.nowMs = at(14);
  assert.equal(status(p, t), "expired");
  p.workouts.push(confirmation);
  p.workouts[3].revision = 2;
  assert.equal(status(p, t), "missing");
  p.workouts.splice(3, 1);
  assert.equal(status(p, t), "missing");
});

test("Пустая дата не заменяется более удачной. Неполные, смешанные и изменённые серии не голосуют", () => {
  const source = plan();
  const t = select(source);
  for (const problem of ["date", "load", "set", "side", "partial", "rir", "unchecked", "drop", "deload", "extra", "duplicate", "intermediate", "routine", "station", "weight"]) {
    const p = structuredClone(source);
    const w = session(4, [10, 9, 9]);
    const e = w.exercises[0], s = e.sets[0];
    if (problem === "date") w.programDate = date(3);
    if (problem === "load") e.sets.forEach(x => { x.weight += 5; });
    if (problem === "set") e.sets[1].reps++;
    if (problem === "side") e.performedSides = "right";
    if (problem === "partial") s.execution = { rom: "shortened_partial" };
    if (problem === "rir") s.rir = null;
    if (problem === "unchecked") s.done = false;
    if (problem === "drop") s.droppedBy = "stop_set";
    if (problem === "deload") w.name = "Верх [Разгрузка]";
    if (problem === "extra") e.sets.push({ ...s, id: "extra" });
    if (problem === "duplicate") p.workouts.push(session(4, [10, 9, 9]));
    if (problem === "intermediate") p.workouts.push(session(7, [9, 9, 9]));
    if (problem === "routine") w.routineId = "B";
    if (problem === "station") e.machineInstanceId = "another";
    if (problem === "weight") e.sets[2].weight = 0;
    first(p, w); check(p, session(11, [10, 9, 9]));
    assert.equal(status(p, t), problem === "routine" ? "expired" : "different", problem);
    assert.equal(coachMemory(p, [t]).lesson("A", "bench", "reps"), undefined);
  }
});

test("Объём: один дополнительный подход не считается прогрессом; проверяем возврат к исходной схеме", () => {
  const ids = ["bench", "fly-db-flat"];
  const p = plan([10, 10, 10, 10], ids, 1);
  const t = select(p);
  assert.deepEqual([t.change.kind, t.exercise, t.count], ["add", "fly-db-flat", 3]);
  const chosen = setup(p, [t]);
  assert.ok(!weeklyVolume(p, chosen.review, chosen.options).items.some(g => g.advice.kind === "add"));
  first(p, session(4, [10, 10, 10, 10], { ids: [t.exercise], rir: 1 }));
  const w = session(11, [10, 10, 10], { ids: [t.exercise], rir: 1 });
  check(p, w);
  assert.equal(status(p, t), "mixed");
  w.exercises[0].sets[0].reps = 11;
  assert.equal(status(p, t), "confirmed");
  w.exercises[0].sets.push({ ...w.exercises[0].sets[0], id: "4" });
  assert.equal(status(p, t), "different");
});

test("Отдых: только замеры старта с одинаковыми условиями, не время таймера и не чужая работа", () => {
  const p = plan();
  p.workouts = [-24, -17, -10, -3].map(d => session(d, [10, 9, 8], { rest: 75, rir: 1 }));
  const t = select(p);
  assert.deepEqual(t.change, { kind: "rest", seconds: 135 });
  first(p, session(4, [10, 10, 10], { rest: 145, rir: 1 }));
  check(p, session(11, [10, 10, 10], { rest: 135, rir: 1 }));
  assert.equal(status(p, t), "confirmed");
  const s = p.workouts.at(-1)!.exercises[0].sets[1];
  s.laidV2!.rest = { source: "measured", sameSeconds: 140, globalSeconds: 140, interveningWork: true };
  assert.equal(status(p, t), "different");
  delete s.laidV2;
  assert.equal(status(p, t), "different");
  const q = plan();
  q.workouts = [-24, -17, -10, -3].map(d => session(d, [10, 9, 8], { rir: 1 }));
  assert.ok(!setup(q).choices.some(c => c.trial.change.kind === "rest"));
});

test("Две независимые пробы меняют приоритет. Истечение срока, смена техники и диапазона отменяют вывод", () => {
  const p = plan();
  const t = select(p);
  first(p, session(4, [10, 9, 9]));
  check(p, session(11, [10, 9, 9]));
  p.nowMs = at(14);
  const later = setup(p, [t]).choices[0].trial;
  assert.equal(later.change.kind, "reps");
  assert.equal(later.first.date, date(18));
  const target = [10, 9, 9];
  if (later.change.kind === "reps") target[later.change.set - 1]++;
  p.workouts.push(session(18, target), session(25, target));
  p.nowMs = at(28);
  const learned = () => setup(p, [later, t]);
  assert.equal(learned().lesson("A", "bench", "reps")?.level, "prefer");
  assert.match(learned().progress.rows[0].advice.reason, /2 из 2/);
  assert.equal(learned().choices[0].lesson?.level, "prefer");
  p.routines[0].repMax = 15;
  assert.equal(learned().lesson("A", "bench", "reps"), undefined);
  p.routines[0].repMax = 12;
  p.routines[0].exercises[0].execution = { rom: "shortened_partial" };
  assert.equal(learned().lesson("A", "bench", "reps"), undefined);
  p.nowMs = at(130);
  assert.deepEqual(learned().history, []);
});

test("Привязка к исходной дате переноса, уже выполненный слот и запись до выбора в тот же день", () => {
  const p = plan();
  p.routines[0].occurrenceOverrides = [{ from: date(4), to: date(3) }];
  const t = select(p);
  assert.deepEqual(t.first, { date: date(3), original: date(4) });
  first(p, session(3, [10, 9, 9]));
  assert.equal(status(p, t), "different");
  p.workouts.at(-1)!.programDate = date(4);
  assert.equal(status(p, t), "tried");
  const q = plan();
  q.routines[0].days = [1, 4];
  const now = select(q);
  assert.equal(now.first.date, today);
  q.workouts.push(session(0, [10, 9, 9]));
  assert.equal(status(q, now), "different");
  q.workouts.at(-1)!.createdAt = `${today}T13:00Z`;
  assert.equal(status(q, now), "chosen");
  q.nowMs = at(0, 14);
  assert.equal(status(q, now), "tried");
  assert.ok(!setup(q).choices.some(c => c.trial.first.date === today));
});

test("Пауза, облегчение, цикл, личная цель, ограничения и дефицит не обходятся обучением", () => {
  const p = plan();
  for (const patch of [{ resting: true }, { readOnly: true }, { deloadUntil: date(3) }, { excluded: new Set(["bench"]) }, { energyStatus: "deficit" as const }]) {
    assert.equal(setup({ ...p, ...patch }).choices.length, 0);
  }
  const r = setup(p);
  const options = { ...r.options, coach: { ...r.coach, painExerciseIds: new Set(["bench"]) } };
  assert.equal(coachingPlan(p, r.review, options, r).choices.length, 0);
  p.routines[0].cycle = DELOAD_CYCLE;
  assert.equal(setup(p).choices.length, 0);
  assert.equal(setup(plan([9, 9])).choices.length, 0);
});

test("Тяжёлая первая проба не подталкивает к повтору, а перенесённая дата не заменяет выбранную", () => {
  const p = plan();
  const t = select(p);
  first(p, session(4, [10, 9, 9], { rir: 0 }));
  const one = setup(p, [t]);
  assert.equal(one.active?.status, "tried");
  assert.ok(one.active?.caution && one.pause);
  assert.equal(one.lesson("A", "bench", "reps")?.level, "pending");
  p.routines[0].occurrenceOverrides = [{ from: date(11), to: date(12) }];
  const moved = setup(p, [t]);
  assert.equal(moved.history[0].status, "different");
  assert.equal(moved.active, undefined);
  assert.equal(moved.lesson("A", "bench", "reps"), undefined);
});

test("Смена времени отдыха одновременно с прогрессией не подтверждает эффект повтора", () => {
  const p = plan();
  p.workouts[3] = session(-3, [9, 9, 9], { rest: 90 });
  const t = select(p);
  first(p, session(4, [10, 9, 9], { rest: 150 }));
  check(p, session(11, [10, 9, 9], { rest: 150 }));
  assert.equal(status(p, t), "different");
  p.workouts[3] = { ...session(-3, [9, 9, 9], { rest: 120 }), id: t.base };
  assert.equal(status(p, t), "confirmed");
});

test("После спада реальная прибавка откладывается, удаление проверки возвращает исходную подсказку", () => {
  const p = plan();
  const t = select(p);
  first(p, session(4, [10, 9, 9]));
  check(p, session(11, [10, 10, 9]));
  p.workouts.at(-2)!.exercises[0].sets[0].rir = 0;
  p.workouts.push(session(18, [10, 10, 10]));
  p.nowMs = at(21);
  const withTrial = setup(p, [t]);
  assert.equal(withTrial.history[0].status, "cost");
  assert.equal(withTrial.progress.rows[0].advice.kind, "recover");
  assert.match(withTrial.progress.rows[0].advice.reason, /не повторяем/);
  assert.equal(withTrial.choices.length, 0);
  assert.equal(setup(p).progress.rows[0].advice.kind, "reps");
});

test("Сокращение объёма: проверяем возврат третьего подхода, не приписываем успех двум коротким сериям", () => {
  const p = plan([12, 12, 9, 9], ["bench"], 1);
  const extra = session(-5, [10, 10, 10], { ids: ["fly-db-flat"], rir: 1 });
  delete extra.routineId;
  p.workouts.push(extra);
  p.routines[0].days = [0, 3];
  const t = select(p);
  assert.equal(t.change.kind, "reduce");
  assert.deepEqual([t.first.date, t.check.date], [date(2), date(6)]);
  p.workouts.push(session(2, [9, 9]), session(6, [10, 10])); p.nowMs = at(6);
  assert.equal(status(p, t), "different");
  p.workouts.pop(); p.workouts.push(session(6, [10, 9, 9]));
  assert.equal(status(p, t), "confirmed");
});

test("Цель достигнута в пробе: сила, итоги и запуск не прибавляют вес на дате проверки, RIR не наследуется", () => {
  const p = plan([9, 9, 12, 12]);
  for (const w of p.workouts.slice(-2)) w.exercises[0].sets[2].reps = 11;
  const t = select(p);
  assert.deepEqual(t.change, { kind: "reps", reps: 12, set: 3 });
  const program = new TrainingProgram(p.routines[0]);
  const before = structuredClone(p.routines);
  p.nowMs = at(4);
  const initial = trialPrefill(coachMemory(p, [t]), "A", date(4));
  assert.ok(initial);
  assert.equal(program.start(p.workouts, timeZone, date(4), date(4), { trial: initial }).exercises[0].sets[0].rir, null);
  first(p, session(4, [12, 12, 12]));
  p.nowMs = at(11);
  const memory = coachMemory(p, [t]);
  const trial = trialPrefill(memory, "A", date(11));
  assert.equal(trial?.referenceDate, date(4));
  assert.equal(trial?.allowedIncrease, undefined);
  assert.equal(trialPrefill(memory, "A", date(10)), undefined);
  assert.equal(trialPrefill(memory, "B", date(11)), undefined);
  assert.equal(trialPrefill(memory, "A", date(11), date(9)), undefined);
  const series = exerciseResults(p.workouts, { timeZone, now: new Date(p.nowMs) })[0];
  const context = { routines: p.routines, today: date(11), inventory: toProgressionInventory(DEFAULT_GYM_INVENTORY), pause: null };
  assert.equal(seriesGuidance(series, context).step.kind, "weight");
  const protectedStep = seriesGuidance(series, { ...context, lesson: memory.lesson }).step;
  assert.equal(protectedStep.kind, "hold");
  assert.match(protectedStep.reason, /Идёт проверка/);
  const actual = program.start(p.workouts, timeZone, date(11), date(11), { trial }).exercises[0];
  assert.equal(actual.progressionNote, undefined);
  assert.deepEqual(actual.sets.map(s => [s.weight, s.reps, s.rir, s.done]), Array(3).fill([60, 12, null, false]));
  const ordinary = program.start(p.workouts, timeZone, date(11), date(11)).exercises[0];
  assert.deepEqual(ordinary.sets.map(s => [s.weight, s.reps, s.rir]), Array(3).fill([62.5, 8, 2]));
  assert.deepEqual(p.routines, before);
});

test("Проверка с выбранным комплектом продолжается только при наличии нужного инвентаря", () => {
  const p: ReviewInput = { ...plan(), available: ["barbell", "bench", "rack"] };
  const t = select(p);
  assert.equal(setup(p, [t]).pause, undefined);
  assert.match(setup({ ...p, available: ["dumbbell"] }, [t]).pause ?? "", /на паузе/);
});

test("Позднее сохранение не превращает уже выполненные подходы в пробу", () => {
  const p = plan();
  p.routines[0].days = [1, 4];
  const t = select(p);
  const w = session(0, [10, 9, 9]);
  w.createdAt = `${today}T13:00Z`;
  w.exercises[0].sets[0].laidV2 = { startedAt: at(0, 10), endedAt: at(0, 11), rirSource: "explicit" };
  p.workouts.push(w);
  p.nowMs = at(0, 14);
  assert.equal(status(p, t), "different");
  delete w.exercises[0].sets[0].laidV2;
  w.wearable = { provider: "apple-health", sourceName: "Часы", activityType: "HKWorkoutActivityTypeTraditionalStrengthTraining",
    startedAt: `${today}T11:50Z`, endedAt: `${today}T13:00Z`, importedAt: `${today}T13:20Z`, heartRateSamples: 0 };
  assert.equal(status(p, t), "different");
  w.wearable.startedAt = `${today}T12:15Z`;
  assert.equal(status(p, t), "tried");
});

test("Разбор памяти отклоняет неверные типы, пересечения и дубли; не доверяет сохранённым успехам", () => {
  const t = select(plan());
  for (const bad of [null, {}, false, { ...t, min: 99 }, { ...t, at: NaN }, { ...t, check: t.first },
    { ...t, chosen: "2026-13-40" }, { ...t, change: { kind: "rest", seconds: 117 } }]) assert.equal(parseTrials([bad]), null);
  assert.equal(parseTrials([t, t]), null);
  assert.equal(parseTrials([t, { ...t, at: t.at + 1 }]), null);
  assert.deepEqual(parseTrials([{ ...t, status: "confirmed", token: "sensitive" }]), [t]);
  assert.equal(localDate(new Date(t.at), timeZone), t.chosen);
});
