import assert from "node:assert/strict";
import test from "node:test";
import { addCalendarDays } from "../src/lib/calendar";
import { makeExerciseEntry, makeSets, makeWorkout, type Routine } from "../src/lib/model";
import { adaptationJournal } from "../src/domain/AdaptationHistory";
import { DEFAULT_GYM_INVENTORY } from "../src/domain/GymInventory";
import { mesocyclePlanner, type BlockLength } from "../src/domain/Mesocycle";
import { reviewProgram, type ReviewInput } from "../src/domain/ProgramReview";
import { SmartCoach } from "../src/domain/SmartCoach";
import { DELOAD_CYCLE, TrainingProgram } from "../src/domain/TrainingProgram";

const today = "2026-11-10";
const date = (delta: number) => addCalendarDays(today, delta);
function fixture(ids = ["bench"], reps = [8, 8, 10, 10], rir = [1, 1, 1, 1]) {
  const exercises = ids.map(id => ({ ...makeExerciseEntry(id), sets: makeSets(3) }));
  const routine: Routine = { ...TrainingProgram.empty(), exercises, id: "A", name: "Верх", days: [5], progression: "double", revision: 1 };
  const workouts = reps.map((n, i) => {
    const w = makeWorkout(ids);
    w.routineId = "A";
    w.date = date(-3 - 7 * (reps.length - i - 1));
    w.createdAt = `${w.date}T08:00Z`;
    w.notes = "private note";
    for (const e of w.exercises) e.sets = makeSets(3, e.exerciseId === "fly-db-flat" ? 16 : 60, n, rir[i]).map(s => ({ ...s, done: true }));
    return w;
  });
  return { routines: [routine], workouts, nowMs: Date.parse(`${today}T12:00Z`), timeZone: "Europe/Saratov" } satisfies ReviewInput;
}
function report(p: ReviewInput, length: BlockLength = 4, reset = false) {
  const plan = reviewProgram(p);
  const now = new Date(p.nowMs);
  const journal = adaptationJournal(p.workouts, plan.from, p.timeZone, now);
  const coach = SmartCoach.analyze(journal, [...p.routines], plan.from, p.timeZone, now).v2;
  return mesocyclePlanner(p, plan, { coach, inventory: DEFAULT_GYM_INVENTORY, goals: [] })(length, reset);
}
function tired(ids = ["bench", "squat"]) {
  return fixture(ids, [8, 8, 8, 8], [3, 3, 1, 1]);
}

test("Четыре недели роста → сверка, а не обязательная разгрузка. Новый блок и срок — только сценарий", () => {
  const p = fixture();
  const old = structuredClone(p);
  const b = report(p);
  assert.deepEqual([b.mode, b.consecutive, b.review?.from, b.next?.date, b.next?.sets], ["work", 4, "2026-11-09", "2026-11-21", 3]);
  assert.deepEqual(b.evidence[0].totals, [24, 24, 30, 30]);
  assert.equal(b.evidence[0].trend, "moreReps");
  assert.deepEqual(b.weeks.map(w => w.stage), ["review", "restart"]);
  assert.equal(b.preview, undefined);
  assert.equal(report(p, 5).weeks[0].number, 5);
  const reset = report(p, 3, true);
  assert.deepEqual(reset.weeks.map(w => w.stage), ["entry", "work", "consolidate", "review", "restart"]);
  assert.equal(reset.next?.date, "2026-12-12");
  assert.deepEqual(report({ ...p, workouts: [...p.workouts].reverse() }), b);
  assert.deepEqual(p, old);
  assert.doesNotMatch(JSON.stringify(b), /private note|machineInstanceId|profile|createdAt|measurements|workouts|bodyMassKg|routineId/);
});

test("Стойкое плато → тот же разовый шаг недельного объёма, а не повышение во всех будущих неделях", () => {
  const p = fixture(["bench", "fly-db-flat"], [10, 10, 10, 10]);
  const b = report(p, 5);
  assert.equal(b.step?.date, "2026-11-14");
  assert.deepEqual([b.step?.before, b.step?.after, b.step?.kind], [3, 4, "add"]);
  assert.deepEqual(b.weeks.map(w => w.sets), [6, 6, 6]);
  assert.match(b.next!.focus, /двух сопоставимых/);
  assert.equal(report({ ...p, energyStatus: "deficit" }).step, undefined);
});

test("1ПМ и запас снижаются в двух движениях → расчёт только на следующие семь дат, в том числе понедельник", () => {
  const p = tired();
  p.routines[0].days = [0, 3];
  const b = report(p, 5, true);
  assert.equal(b.mode, "deload", b.reason);
  assert.deepEqual(b.preview, { from: today, through: date(6), before: 12, after: 8, rir: 3 });
  assert.deepEqual(b.signals, ["S1_e1rm_drop", "S2_rir_drift"]);
  assert.deepEqual(b.weeks.flatMap(w => w.sessions.filter(s => s.lighter).map(s => s.date)), [date(2), date(6)]);
  assert.deepEqual(b.weeks.flatMap(w => w.sessions.map(s => s.adjusted)), [undefined, 4, 4, undefined]);
  assert.deepEqual(b.evidence[0].reserve, ["3", "3", "1", "1"]);
  assert.equal(b.next?.date, date(9));
  assert.equal(b.canPlan, false);
  assert.equal(b.step, undefined);
  assert.equal(b.review, undefined);
});

test("Спад в одном движении не пересчитывает всю неделю даже при двух сигналах", () => {
  for (const p of [tired(["bench"]), fixture(["bench"], [10, 10, 7, 7])]) {
    const b = report(p, 5, true);
    assert.equal(b.mode, "local");
    assert.equal(b.review?.from, "2026-11-09");
    assert.equal(b.reset, false);
    assert.equal(b.preview, undefined);
    assert.equal(b.step, undefined);
  }
});

test("Ручная разгрузка уже идёт; занятие после окончания не облегчается, даты не сдвигаются выбором длины", () => {
  const p = tired();
  p.routines[0].days = [1, 4];
  const b = report({ ...p, deloadUntil: date(2) }, 3, true);
  assert.equal(b.mode, "manual");
  assert.equal(b.next?.date, date(3));
  assert.equal(b.preview, undefined);
  assert.deepEqual(b.weeks[0].sessions.map(s => s.lighter), [true, false]);
  assert.equal(b.weeks[0].sets, 12);
});

test("Фаза при переносе берётся с исходной даты; встроенный цикл не получает второй схемы", () => {
  const p = fixture();
  p.routines[0].cycle = DELOAD_CYCLE;
  p.routines[0].occurrenceOverrides = [{ from: date(4), to: date(9) }];
  const b = report(p);
  assert.equal(b.mode, "cycle");
  assert.deepEqual(b.weeks[1].sessions.map(s => [s.date, s.sets, s.deload]), [[date(9), 1, true], [date(11), 3, false]]);
  assert.equal(b.next, undefined);
  assert.equal(b.review, undefined);
  assert.equal(b.preview, undefined);
  p.routines[0].cycle = undefined;
  p.routines[0].occurrenceOverrides = [];
  p.routines[0].days = [];
  p.routines[0].eightDayCycle = { start: date(-1), day: 1 };
  const shifted = report(p);
  assert.equal(shifted.mode, "cycle");
  assert.deepEqual(shifted.weeks.slice(0, 3).map(w => w.sessions[0].date), [date(-1), date(7), date(15)]);
});

test("Перенос, пропуск, выполненное занятие и повторная дата не увеличивают число будущих подходов", () => {
  const p = fixture();
  const last = p.workouts.at(-1)!;
  last.programDate = date(4);
  p.routines[0].occurrenceOverrides = [{ from: date(11), to: null }, { from: date(18), to: date(25) }];
  const b = report(p, 3, true);
  assert.equal(b.weeks[0].pending, 0);
  assert.equal(b.weeks[0].sessions[0].logged, true);
  assert.deepEqual(b.weeks.slice(1, 4).map(w => w.stage), ["empty", "empty", "entry"]);
  assert.equal(b.weeks[3].pending, 6);
  assert.equal(b.weeks[3].number, 1);
});

test("После разгрузки или паузы — сначала возврат. Пробел в журнале обрывает отсчёт, свободные занятия его не восполняют", () => {
  const p = fixture();
  delete p.workouts[1].routineId;
  assert.equal(report(p).consecutive, 2);
  const last = p.workouts.at(-1)!;
  last.name = "Верх [Разгрузка]";
  assert.equal(report(p).mode, "return");
  assert.equal(report(p).consecutive, 0);
  last.name = "Верх";
  last.notes = "Разгрузочная неделя 5 из 5";
  assert.equal(report(p).mode, "return");
  p.workouts.pop();
  const b = report(p);
  assert.equal(b.mode, "return");
  assert.equal(b.step, undefined);
  assert.equal(b.preview, undefined);
});

test("Только факты последней редакции: без разминок, неотмеченных, скрытых, нулевых, повторов и будущих правок", () => {
  const p = fixture();
  const w = p.workouts.at(-1)!;
  const s = w.exercises[0].sets;
  const base = s[0];
  s.push(base, { ...base, id: "warm", warmup: true }, { ...base, id: "skip", done: false }, { ...base, id: "zero", weight: 0 },
    { ...base, id: "drop", droppedBy: "stop_set" }, { ...base, id: "hide", laidV2: { suppressed: true } });
  p.workouts.push(w);
  assert.equal(report(p).past.at(-1)!.sets, 3);
  p.workouts.push({ ...w, revision: 9, date: today, createdAt: `${today}T12:01Z` });
  const b = report(p);
  assert.equal(b.past.at(-1)!.sets, 0);
  assert.equal(b.current.sets, 0);
  assert.equal(b.consecutive, 0);
});

test("Пустой журнал, неизвестный RIR или другая техника не дают расчёт снижения. Недели зависят от пояса", () => {
  const p = tired();
  const empty = report({ ...p, workouts: [] });
  assert.equal(empty.mode, "baseline");
  assert.equal(empty.weeks[0].stage, "entry");
  const missing = p.workouts[0].exercises[0].sets[0];
  missing.rir = null;
  assert.equal(report(p).preview, undefined);
  missing.rir = 3;
  p.workouts[0].exercises[0].execution = { rom: "shortened_partial" };
  assert.equal(report(p).preview, undefined);
  p.nowMs = Date.parse("2026-11-08T20:01Z");
  assert.equal(report(p).current.from, "2026-11-09");
  assert.equal(report({ ...p, timeZone: "UTC" }).current.from, "2026-11-02");
});

test("Отдых, личные ограничения, боль и просмотр отключают даже расчёт облегчения, шаблон без дат не становится блоком", () => {
  const p = tired();
  const patches: Partial<ReviewInput>[] = [{ resting: true }, { readOnly: true }, { available: [] }, { excluded: new Set(["bench"]) },
    { pain: [{ zone: "elbow", severity: 3, timestamp: p.nowMs }] }];
  for (const patch of patches) {
    const b = report({ ...p, ...patch });
    assert.equal(b.mode, "pause");
    assert.deepEqual([b.preview, b.step, b.next, b.review, b.canPlan], [undefined, undefined, undefined, undefined, false]);
  }
  p.routines[0].days = [];
  assert.equal(report({ ...p, templateId: "A" }).mode, "empty");
  assert.deepEqual(report(p).weeks, []);
});
