import test from "node:test";
import assert from "node:assert/strict";
import { exerciseSelection } from "../src/domain/ExerciseSelection";
import { reviewProgram, type ReviewInput } from "../src/domain/ProgramReview";
import { DELOAD_CYCLE, TrainingProgram } from "../src/domain/TrainingProgram";
import { addCalendarDays } from "../src/lib/calendar";
import { makeExerciseEntry, makeWorkout, type Routine, type Workout } from "../src/lib/model";

const nowMs = Date.parse("2026-11-10T12:00Z");
const timeZone = "Europe/Saratov";
const profile = { biacromialCm: 40, measurements: { femurCm: 52, tibiaCm: 40 } };
function plan(ids = ["squat"], id = "А"): Routine {
  return { ...TrainingProgram.empty(), id, name: `День ${id}`, revision: 1, days: [0], exercises: ids.map(k => makeExerciseEntry(k)) };
}
function journal(day: Routine, gains: string[] = [], n = 7) {
  return Array.from({ length: n }, (_, i) => {
    const w = makeWorkout([], [], timeZone);
    w.routineId = day.id;
    w.date = addCalendarDays("2026-11-06", 7 * (i + 1 - n));
    w.createdAt = `${w.date}T10:00Z`;
    w.exercises = structuredClone(day.exercises);
    for (const e of w.exercises) for (const [k, s] of e.sets.entries()) {
      s.weight = 60;
      s.reps = 8 + (gains.includes(e.exerciseId) && k === 1 ? i : 0);
      s.rir = 1;
      s.done = true;
      s.id = `${w.id}:${e.exerciseId}:${k}`;
    }
    return w;
  });
}
const report = (d: Routine, workouts = journal(d), patch: Partial<ReviewInput> = {}) => {
  const input = { routines: [d], nowMs, timeZone, profile, workouts, ...patch };
  return exerciseSelection(input, reviewProgram(input));
};

test("Сохранить прибавку: хват по подходу, повторяющаяся фаза, полная тренировка и подсказка без подмены техники", () => {
  const d = plan(["bench"]);
  d.days = [0, 3];
  d.exercises[0].execution = { gripWidthCm: 60 };
  for (const s of d.exercises[0].sets) s.execution = { gripWidthCm: 50 };
  const log = journal(d, ["bench"]);
  for (const w of log) {
    const e = w.exercises[0];
    e.sets[0].hardestPhase = "early";
    e.sets.unshift({ ...e.sets[0], id: "warm", warmup: true, weight: 20, hardestPhase: "finish" });
  }
  const before = structuredClone([d, log]);
  const { rows, from, through } = report(d, [...log, log[0]].reverse());
  const [r] = rows;
  assert.deepEqual([from, through, rows.length, r.line.dates.length, r.kind, r.effect?.kind, r.option], ["2026-08-19", "2026-11-10", 1, 2, "keep", "gain", undefined]);
  assert.match(r.cue!.text, /Хват шире плеч/);
  assert.equal(r.cue!.basis, "measurements");
  assert.deepEqual(r.phase?.repeat, { phase: "early", count: 5 });
  assert.match(r.phase!.trial!.drill, /паузу у груди/);
  assert.equal(r.effect!.visits.at(-1)!.workout, log.at(-1));
  assert.equal(r.effect!.visits.at(-1)!.sets[0].id, log.at(-1)!.exercises[0].sets[1].id);
  assert.deepEqual([d, log], before);
});

test("Только после шести недель плато: та же прямая работа, другая опора. Не приписываем личный эффект по замерам", () => {
  const d = plan();
  const log = journal(d);
  const r = report(d, log).rows[0];
  assert.equal(r.kind, "consider");
  assert.equal(r.option?.id, "hack-squat");
  assert.match(r.option!.reason, /Бедро длиннее голени/);
  assert.equal(r.effect!.visits.length, 7);
  assert.equal(report(d, log, { excluded: new Set(["hack-squat"]) }).rows[0].option?.id, "legpress");
  assert.equal(report(d, log.slice(1)).rows[0].kind, "check");
  assert.equal(report(d, log.slice(2)).rows[0].kind, "observe");
  for (const patch of [{ profile: {} }, { profile: { measurements: { femurCm: 52 } } }, { available: [] },
    { focus: "chest_upper" as const }, { excluded: new Set(["hack-squat", "legpress"]) }]) {
    const row = report(d, log, patch).rows[0];
    assert.deepEqual([row.kind, row.option], ["check", undefined]);
  }
  assert.equal(report(d, journal(d, ["squat"])).rows[0].kind, "keep");
});

test("Одинаковые движения в разные дни: не складываем прогресс, не предлагаем заменить оба и не возвращаем дубль", () => {
  const d = plan(["bench"]), b = plan(["flat-db-press"], "Б");
  const routines = [d, b];
  const { rows } = report(d, [...journal(d, ["bench"]), ...journal(b)], { routines });
  assert.deepEqual(rows.map(r => [r.kind, r.peers.length]), [["keep", 1], ["consider", 1]]);
  assert.equal(rows[1].option?.id, "chest-press-machine");
  assert.match(rows[1].reason, /похожем упражнении/);
  assert.deepEqual(report(d, [...journal(d), ...journal(b)], { routines }).rows.map(r => r.kind), ["check", "check"]);
  const c = plan(["chest-press-machine"], "В");
  assert.equal(report(d, [...journal(d, ["bench"]), ...journal(b)], { routines: [...routines, c] }).rows[1].option, undefined);
});

test("Другая длина мышцы: на одной станции можно оценить историю, без станции или при изменении калибровки — нет", () => {
  const d = plan(["legcurl-prone"]);
  assert.equal(report(d).rows[0].effect?.issue, "station");
  d.exercises[0].machineInstanceId = "one";
  const log = journal(d);
  const r = report(d, log).rows[0];
  assert.equal(r.option?.id, "legcurl-seated");
  assert.match(r.option!.reason, /бедра|бедро/);
  log[6].exercises[0].machineSnapshot = { id: "one", calibration: { stackRatio: 2 } } as NonNullable<typeof d.exercises[0]["machineSnapshot"]>;
  assert.equal(report(d, log).rows[0].kind, "observe");
});

test("Отдельные дни, свободные занятия, будущая правка и старые редакции не дополняют недостающую историю", () => {
  const day = plan();
  const log = journal(day, ["squat"], 6);
  const other = journal(plan(["squat"], "Б"), ["squat"]);
  const free = journal(day, ["squat"]).map(w => ({ ...w, routineId: undefined }));
  for (const routineId of ["Б", undefined, day.id]) {
    const correction = { ...log[0], revision: 5, routineId, date: routineId === day.id ? "2026-11-11" : log[0].date };
    const r = report(day, [...other, ...log, ...free, correction]).rows[0];
    assert.equal(r.kind, "observe");
    assert.equal(r.effect?.visits.length, 5);
    assert.ok(r.effect!.visits.every(v => v.workout.routineId === day.id));
  }
  assert.equal(report(day, [...other, ...free]).rows[0].effect, undefined);
  assert.equal(report(day, log, { routines: [day, day] }).rows[0].kind, "observe");
});

test("Отдельный вариант не присваивает себе результат всей строки; не пропускаем смену техники, пропуски и особые серии", () => {
  const d = plan();
  const checks: ((w: Workout) => void)[] = [w => w.exercises[0].sets.push({ ...w.exercises[0].sets[1], execution: { tempo: "310" }, id: "extra" }),
    w => w.exercises[0].execution = { tempo: "210" }, w => { w.exercises[0].sets[0].done = false; },
    w => { w.exercises[0].sets[1].rir = null; }, w => { w.exercises[0].supersetId = "A"; }];
  for (const change of checks) {
    const log = journal(d, ["squat"]);
    change(log[6]);
    assert.equal(report(d, log).rows[0].kind, "observe", String(change));
  }
  const log = journal(d, ["squat"]);
  d.exercises[0].sets.pop();
  assert.equal(report(d, log).rows[0].kind, "observe");
  d.exercises[0].sets[0].execution = { tempo: "210" };
  assert.equal(report(d).rows[0].kind, "observe");
});

test("Границы безопасности: пауза, разгрузка, исключения, дискомфорт, цикл и шаблон — без советов и экспериментов", () => {
  const d = plan();
  const log = journal(d);
  for (const w of log) w.exercises[0].sets[0].hardestPhase = "start";
  const patches: Partial<ReviewInput>[] = [{ resting: true }, { readOnly: true }, { deloadUntil: "2026-11-10" },
    { excluded: new Set(["squat"]) }, { pain: [{ zone: "elbow", severity: 3, timestamp: nowMs }] },
    { pain: [{ zone: "knee_patellar", severity: 2, timestamp: nowMs }] }, { limits: ["squat"] },
    { routines: [{ ...d, cycle: DELOAD_CYCLE }, plan(["bench"], "Б")] }, { routines: [{ ...d, days: [] }], templateId: d.id }];
  for (const patch of patches) {
    const r = report(d, log, patch).rows.find(r => r.line.id === "squat")!;
    assert.deepEqual([r.kind, r.option, r.cue, r.phase?.trial], ["observe", undefined, undefined, undefined], JSON.stringify(patch));
    assert.ok(r.reason);
  }
});

test("Не объявляем спад или трудную фазу причиной замены и не переносим старые отметки на последние занятия", () => {
  const d = plan(["bench"]);
  const log = journal(d, [], 9);
  for (const [i, w] of log.entries()) {
    w.exercises[0].sets[0].reps = 15 - i;
    w.exercises[0].sets[0].hardestPhase = i < 3 ? "finish" : undefined;
  }
  const loss = report(d, log).rows[0];
  assert.deepEqual([loss.kind, loss.effect?.kind, loss.phase, loss.option], ["check", "loss", undefined, undefined]);
  for (const w of log) w.exercises[0].sets[0].hardestPhase = "early";
  assert.equal(report(d, log).rows[0].option, undefined);
  const short = report(d, log.slice(-4)).rows[0];
  assert.equal(short.phase?.repeat?.phase, "early");
  assert.equal(short.kind, "observe");
});
