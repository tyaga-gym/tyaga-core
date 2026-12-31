import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_GYM_INVENTORY } from "../src/domain/GymInventory";
import { LaidV2Log } from "../src/domain/LaidV2Log";
import { liveSetAdvice, type LiveContext } from "../src/domain/LiveSetAdvice";
import { applyLiveAdvice, undoLiveAdvice } from "../src/domain/LiveSetAction";
import { LockScreenWorkout } from "../src/domain/LockScreenWorkout";
import { WorkoutFlow } from "../src/domain/WorkoutFlow";
import { WorkoutSetRest } from "../src/domain/WorkoutSetRest";
import { WorkoutRestTimer as Rest } from "../src/domain/WorkoutRestTimer";
import { newDraft, parseDraft, type Draft } from "../src/lib/draft";
import { DEFAULT_SETTINGS, makeSets, makeWorkout } from "../src/lib/model";

const start = Date.parse("2026-11-10T12:00:00Z");
type Work = [reps: number, rir: number | null, seconds?: number, planned?: number];
function series(...work: Work[]) {
  const w = makeWorkout(["bench"], [], "UTC");
  w.date = "2026-11-10";
  const entry = w.exercises[0];
  entry.repMin = 6;
  entry.sets = makeSets(5, 80, 8, null);
  let d = newDraft(w, false, start), now = start;
  for (const [i, [reps, rir, seconds, planned = 120]] of work.entries()) {
    const s = entry.sets[i];
    const laidV2 = seconds === undefined ? undefined : LaidV2Log.beginAfter(now, now + seconds * 1000);
    now += ((seconds ?? 120) + 30) * 1000;
    entry.sets[i] = WorkoutSetRest.completed({ ...s, reps, rir, laidV2 }, now, planned);
    d = Rest.start({ ...d, lastSetEnd: { at: now, setId: s.id } }, planned, now,
      { exerciseId: entry.exerciseId, setId: entry.sets[i + 1].id }, s.id, { seconds: planned, label: "Отдых" });
  }
  return d;
}
const rows = (d: Draft) => d.workout.exercises[0].sets;
const ctx = (d: Draft): LiveContext => ({ now: d.lastSetEnd!.at, inventory: DEFAULT_GYM_INVENTORY, timeZone: "UTC" });
const advice = (d: Draft) => liveSetAdvice(d, ctx(d))!;
const apply = (d: Draft) => applyLiveAdvice(d, advice(d), ctx(d));

test("Первый рабочий: нижняя граница плана, не разминочный вес и не выдуманный RIR", () => {
  const d = series([8, 2]);
  rows(d).unshift({ ...rows(d)[0], warmup: true, weight: 20, id: "warm", done: false });
  assert.equal(advice(d).number, 1);
  assert.deepEqual(advice(d).decision, { kind: "hold", reason: "baseline" });
  for (const work of [[3, null], [3, 5], [12, 4], [6, 0]] as Work[]) {
    const next = series(work);
    assert.equal(advice(next).decision.kind, "hold");
    assert.equal(apply(next), next);
  }
  const free = series([2, 0]);
  delete free.workout.exercises[0].repMin;
  assert.equal(advice(free).decision.kind, "hold");
});

test("Stop-Set: только следующая нагрузка и последний подход, отмена сохраняет правки в других строках", () => {
  const d = series([2, 0]);
  const before = structuredClone(d);
  const a = advice(d);
  assert.equal(a.decision.kind, "ease");
  const changed = apply(d);
  assert.deepEqual(d, before);
  assert.equal(changed.restUntil, d.restUntil);
  assert.ok(rows(changed)[1].weight < 80);
  assert.equal(rows(changed)[1].reps, 8);
  assert.deepEqual(rows(changed).slice(2, 4), rows(d).slice(2, 4));
  assert.deepEqual(rows(changed)[4], { ...rows(d)[4], droppedBy: "stop_set" });
  assert.equal(applyLiveAdvice(changed, a, ctx(d)), changed);
  rows(changed)[2].reps = 12;
  const undone = undoLiveAdvice(changed, a);
  assert.equal(rows(undone)[1].weight, 80);
  assert.equal(rows(undone)[2].reps, 12);
  assert.equal(rows(undone)[4].droppedBy, undefined);
  rows(changed)[1].weight = 60;
  assert.equal(undoLiveAdvice(changed, a), changed);
});

test("100 с до старта из назначенных 150 — коротко, даже если на галочке прошло 130 и модель даёт норму", () => {
  const d = series([8, 0, undefined, 150], [5, 0, 100]);
  const s = rows(d)[1];
  Object.assign(s.timing!, { restClass: "normal", plannedRestSec: 120, effectiveRestSec: 130 });
  for (const draft of [d, Rest.stop(d), parseDraft(JSON.stringify(d), "restore", ctx(d).now)!]) {
    assert.deepEqual(advice(draft).pause, { actual: 100, planned: 150, kind: "short" });
    assert.equal(advice(draft).decision.kind, "rest");
    assert.equal(apply(draft).workout, draft.workout);
    assert.ok(!JSON.stringify(draft.workout).includes("setPauses"));
  }
});

test("Суммарная пауза не начинается заново и не укорачивает уже продлённый таймер", () => {
  const d = series([8, 2], [4, 0, 40]);
  const now = ctx(d).now + 45_000, a = advice(d);
  assert.ok(a.decision.kind === "rest");
  const changed = applyLiveAdvice(d, a, { ...ctx(d), now });
  assert.equal(Rest.remaining(changed, now), a.decision.seconds - 45);
  assert.equal(changed.restStartedAt, d.restStartedAt);
  assert.equal(changed.restRecommendation, d.restRecommendation);
  assert.equal(changed.setPauses?.at(-1)?.seconds, a.decision.seconds);
  const paused = Rest.togglePause(d, now);
  const extended = applyLiveAdvice(paused, a, { ...ctx(d), now });
  assert.equal(extended.pausedRest, a.decision.seconds - 45);
  assert.equal(extended.restUntil, null);
  for (const other of [Rest.shift(d, 300, now), Rest.stop(d), { ...d, restSourceSetId: "another" },
    { ...d, restFocus: { exerciseId: "bench", setId: "another" } }]) assert.equal(apply(other), other);
});

test("Без старта, при пакетном вводе, подмене пары, простое и ручной паузе не понижаем нагрузку", () => {
  const missing = series([8, 2], [2, 0]);
  assert.deepEqual(advice(missing).decision, { kind: "hold", reason: "unmeasured" });
  const base = series([8, 2], [3, 0, 120]);
  for (const corrupt of [
    (d: Draft) => { d.setPauses = undefined; },
    (d: Draft) => { d.setPauses![0].next = "other"; },
    (d: Draft) => { rows(d)[1].timing!.reliability = "invalid_batch"; },
    (d: Draft) => { rows(d)[1].timing!.idleGapTrimmedSec = 10; },
    (d: Draft) => { rows(d)[1].laidV2!.startedAt! -= 2000; },
    (d: Draft) => { rows(d)[1].laidV2!.rest = { source: "measured", sameSeconds: 120, interveningWork: true }; },
    (d: Draft) => { d.manualPauses = [{ startedAtMs: start + 170000, endedAtMs: start + 180000 }]; },
  ]) {
    const d = structuredClone(base);
    corrupt(d);
    assert.equal(advice(d).pause, undefined);
    assert.equal(advice(d).decision.kind, "hold");
  }
  assert.equal(advice(series([8, 2], [3, 0, 800])).decision.kind, "hold");
  assert.equal(advice(series([8, null], [3, 0, 120])).decision.kind, "hold");
  assert.equal(advice(series([8, 2], [3, null, 120])).decision.kind, "hold");
});

test("При том же числе повторов снижение RIR учитывается, а повтор спада требует двух измеренных пауз", () => {
  assert.equal(advice(series([8, 2], [8, 2, 120])).decision.kind, "hold");
  assert.equal(advice(series([8, 2], [8, 0, 120])).decision.kind, "rest");
  assert.equal(advice(series([8, 2], [8, 0, 120], [8, 0, 120])).decision.kind, "ease");
  for (const seconds of [40, undefined, 750]) {
    assert.equal(advice(series([8, 2], [8, 0, seconds], [8, 0, 120])).decision.kind, "rest");
  }
  assert.equal(advice(series([8, 2], [4, 0, 120], [3, 0, 30])).decision.kind, "rest");
});

test("Устойчивый сильный спад после полного отдыха: досрочный финиш, устойчивый фокус и отмена", () => {
  const d = series([8, 2], [5, 1, 120], [4, 0, 120]);
  const other = makeWorkout(["squat"]).exercises[0];
  d.workout.exercises.push(other);
  d.resumeSet = d.restFocus;
  const a = advice(d);
  assert.equal(a.decision.kind, "finish");
  const changed = apply(d);
  assert.deepEqual(rows(changed).map(s => s.droppedBy), [undefined, undefined, undefined, "stop_set", "stop_set"]);
  assert.equal(changed.restUntil, d.restUntil);
  assert.equal(changed.restFocus?.setId, other.sets[0].id);
  assert.deepEqual(changed.resumeSet, changed.restFocus);
  assert.equal(new WorkoutFlow(changed.workout.exercises).current(rows(d)[3].id)?.set.id, other.sets[0].id);
  assert.equal(advice(changed), undefined);
  const restored = undoLiveAdvice(changed, a);
  assert.deepEqual(rows(restored).map(s => !!s.droppedBy), Array(5).fill(false));
  assert.deepEqual(restored.restFocus, d.restFocus);
  rows(d)[4].weight = 40;
  assert.equal(advice(d).decision.kind, "ease");
});

test("Новая сторона, вариант, вес, ручные цели, другая очерёдность или особый план отменяют старую подсказку", () => {
  const base = series([8, 2], [4, 0, 120]);
  const old = advice(base);
  assert.equal(old.decision.kind, "ease");
  for (const mutate of [
    (d: Draft) => { rows(d)[0].performedSides = "left"; },
    (d: Draft) => { rows(d)[1].execution = { rom: "shortened_partial" }; },
    (d: Draft) => { rows(d)[2].weight = 90; },
    (d: Draft) => { rows(d)[0].weight = NaN; },
    (d: Draft) => { rows(d)[0].done = false; },
    (d: Draft) => { rows(d)[1].kind = "dropset"; },
    (d: Draft) => { rows(d)[0].kind = "myorep"; },
    (d: Draft) => { rows(d)[2].laidV2 = { startedAt: ctx(d).now }; },
    (d: Draft) => { rows(d)[1].laidV2!.suppressed = true; },
    (d: Draft) => { d.manualSetEdits = [{ exerciseId: "bench", setId: rows(d)[2].id, before: { reps: 12 } }]; },
    (d: Draft) => { d.workout.exercises[0].supersetId = "a"; },
    (d: Draft) => { d.workout.name = "[Разгрузка] Жим"; },
    (d: Draft) => { d.workout.notes = "Мягкий возврат в DUP v2"; },
    (d: Draft) => { d.workout.date = "2026-11-07"; },
    (d: Draft) => { d.retro = true; }, (d: Draft) => { d.editing = true; }, (d: Draft) => { d.idleReview = true; },
  ]) {
    const d = structuredClone(base);
    mutate(d);
    assert.equal(advice(d), undefined, String(mutate));
    assert.equal(applyLiveAdvice(d, old, ctx(d)), d);
  }
  for (const guard of [{ readOnly: true }, { blocked: true }, { protectedPlan: true }, { now: start }, { now: ctx(base).now + 900_000 }]) {
    assert.equal(applyLiveAdvice(base, old, { ...ctx(base), ...guard }), base);
  }
});

test("Гравитрон: увеличиваем помощь, а не вес; не придумываем массу тела, шаг или стойку гантелей", () => {
  const d = series([8, 2], [4, 0, 120]);
  const entry = d.workout.exercises[0];
  const c = { ...ctx(d), inventory: { ...DEFAULT_GYM_INVENTORY, stackStepKg: 5 } };
  Object.assign(entry, { exerciseId: "pullup-assisted", machineInstanceId: "a" });
  for (const s of rows(d)) Object.assign(s, { weight: 0, assistanceKg: 20 });
  assert.equal(liveSetAdvice(d, c)!.decision.kind, "hold");
  entry.bodyMassKg = 80;
  assert.equal(apply(d), d);
  const assisted = applyLiveAdvice(d, liveSetAdvice(d, c)!, c);
  assert.equal(rows(assisted)[2].assistanceKg, 25);
  assert.equal(rows(assisted)[2].weight, 0);
  assert.equal(rows(assisted)[3].assistanceKg, 20);
  const db = series([8, 2], [4, 0, 120]);
  db.workout.exercises[0].exerciseId = "flat-db-press";
  for (const s of rows(db)) s.weight = 20;
  assert.equal(apply(db), db);
  const rack = { ...ctx(db), inventory: { ...DEFAULT_GYM_INVENTORY, dumbbellStepsKg: [15, 17.5, 20] } };
  assert.equal(rows(applyLiveAdvice(db, liveSetAdvice(db, rack)!, rack))[2].weight, 17.5);
});

test("Перед финишем обе паузы не короче плана, ослабленный план и неизвестный промежуточный RIR защищены", () => {
  for (const [first, second] of [[95, 120], [120, 119], [120, 60]]) {
    assert.notEqual(advice(series([8, 2], [4, 0, first], [3, 0, second])).decision.kind, "finish");
  }
  const d = series([8, 2], [4, null, 120], [3, 0, 120]);
  assert.deepEqual(advice(d).decision, { kind: "hold", reason: "missingRir" });
  d.effortFloor = 3;
  assert.equal(advice(parseDraft(JSON.stringify(d), "restore", ctx(d).now)!), undefined);
});

test("Один промах не снимает подход повторно после восстановления; смена техники и ручная правка закрывают отмену", () => {
  const d = series([2, 0]);
  for (const s of rows(d)) s.weight = DEFAULT_GYM_INVENTORY.barWeightKg;
  const changed = apply(d);
  assert.equal(rows(changed)[1].weight, DEFAULT_GYM_INVENTORY.barWeightKg);
  assert.equal(rows(changed).filter(s => s.droppedBy).length, 1);
  const restored = parseDraft(JSON.stringify(changed), "restore", ctx(d).now);
  assert.ok(restored);
  assert.equal(apply(restored), restored);
  const original = series([8, 2], [4, 0, 120]);
  const a = advice(original);
  const edited = apply(original);
  const next = rows(edited)[2];
  next.execution = { rom: "shortened_partial" };
  assert.equal(undoLiveAdvice(edited, a), edited);
  delete next.execution;
  edited.manualSetEdits = [{ exerciseId: "bench", setId: next.id, before: { reps: next.reps } }];
  next.reps = 5;
  assert.equal(undoLiveAdvice(edited, a), edited);
});

test("Экран блокировки: время галочки, а не открытия; снятый подход не попадает в очередь и не принимается повторно", () => {
  const d = series();
  const account = "athlete", options = { settings: DEFAULT_SETTINGS };
  const plan = LockScreenWorkout.plan(d, account, options, start)!;
  const event = { accountId: account, startedAt: start, workoutId: d.workout.id, id: "tap", completedAt: start + 30_000, step: plan.steps[0] };
  const next = LockScreenWorkout.apply(d, account, [event], start + 60_000)!;
  assert.equal(rows(next)[0].timing?.completedAtMs, event.completedAt);
  assert.equal(next.setPauses?.[0].seconds, plan.steps[0].restSeconds);
  assert.equal(LockScreenWorkout.apply(next, account, [event], start + 60_000), next);
  rows(d)[0].droppedBy = "stop_set";
  assert.equal(LockScreenWorkout.plan(d, account, { ...options, selectedSetId: event.step.setId }, start)?.steps.length, 4);
  assert.deepEqual(LockScreenWorkout.applyResult(d, account, [event], start + 60_000).rejectedIds, ["tap"]);
});
