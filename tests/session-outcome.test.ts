import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, exerciseById, makeWorkout, type Workout } from "../src/lib/model";
import { SmartCoach } from "../src/domain/SmartCoach";
import { feeling, saveFeeling } from "../src/lib/sessionFeeling";
import { SessionReport } from "../src/domain/SessionReport";
import { SessionComparison } from "../src/domain/SessionComparison";
import { HistoryInsights } from "../src/domain/HistoryInsights";
import { ProgressOverview } from "../src/domain/ProgressOverview";
import { sessionResults } from "../src/domain/ExerciseResults";
import { achievements, measuredPause, sameEffortChange, workSummary, weeklyLoad, storyRows } from "../src/domain/SessionOutcome";

function session(day: string, ids = ["bench"], kg = 80): Workout {
  const w = makeWorkout(ids, [], "UTC");
  w.date = "2026-10-" + day;
  w.createdAt = w.date + "T12:00:00Z";
  w.duration = 40;
  for (const e of w.exercises) e.sets = e.sets.map(s => ({ ...s, weight: kg, reps: 8, done: true }));
  return w;
}

test("Состав тренировки изменился: новые приседания не дают прибавку в жиме", () => {
  const a = session("01"), b = session("08", ["bench", "squat"]);
  b.exercises[1].sets.forEach(s => { s.weight = 100; });
  const report = SessionComparison.compare(b, [a,b], "UTC")!;
  assert.equal(report.volumeDeltaKg, 2400);
  assert.deepEqual(report.commonVolume, { before: 1920, after: 1920, count: 1, delta: 0 });
  assert.equal(report.exercises[0].trend, "same");
});

test("Дубликат с завышенным весом, разминка и пропуск не меняют рекорд, изображение и объём", () => {
  const old = session("01"), w = session("08");
  const [a,b,c] = w.exercises[0].sets;
  w.exercises[0].sets = [a, {...a,weight:200}, {...b,done:false,weight:210}, {...c,warmup:true}];
  const saved = structuredClone(w);
  const totals = workSummary([w], "UTC");
  assert.equal(totals.reps, 8);
  assert.equal(totals.sets, 1);
  assert.equal(totals.kg, 640);
  assert.equal(storyRows(totals)[0].mark, "80 кг");
  assert.equal(HistoryInsights.records([old,w]).has(w.id), false);
  assert.equal(HistoryInsights.exercises(w,[old,w])[0].record, false);
  assert.deepEqual(w, saved);
});

test("Рекорд на дату не зависит от будущих и специальных подходов", () => {
  const a = session("01"), b = session("08",["bench"],85), c = session("15",["bench"],90);
  b.exercises[0].sets[1].kind = "dropset";
  b.exercises[0].sets[1].weight = 200;
  const result = (w:Workout) => achievements(sessionResults(w, [c,a,b], "UTC")[0]);
  assert.deepEqual(result(a).labels, []);
  assert.ok(result(b).labels.includes("Рекорд веса"));
  assert.ok(result(b).labels.includes("Рекорд расчётного 1ПМ"));
  assert.equal(result(b).best?.set.weight, 85);
});

test("ID не задаёт хронологию тренировок с одинаковым или неизвестным временем", () => {
  const a = session("08"), b = session("08",["bench"],100);
  a.id = "a"; b.id = "b";
  for (const stamp of [a.createdAt, undefined]) {
    a.createdAt = stamp;
    assert.equal(HistoryInsights.previous(b,[b,a]), null);
    assert.equal(HistoryInsights.exercises(b,[b,a])[0].record, false);
    assert.equal(HistoryInsights.records([b,a]).has(b.id), false);
  }
  a.createdAt = "2026-10-08T07:00:00Z";
  assert.equal(HistoryInsights.previous(b,[a,b]), a);
  assert.equal(HistoryInsights.records([b,a]).has(b.id), true);
});

test("Неделя с понедельника до рассматриваемой записи: без будущего и устаревших редакций", () => {
  const a = session("06"), b = session("08"), c = session("08");
  c.createdAt = c.date + "T18:00:00Z";
  const all = [a,a,b,c,session("09")];
  const count = () => weeklyLoad(b, all, DEFAULT_SETTINGS).find(m => m.id === "chest")?.weeklyDirect;
  assert.equal(count(), 6);
  all.push({...a,revision:3,date:"2026-10-09"});
  assert.equal(count(), 3);
  assert.equal(HistoryInsights.previous(b,all), null);
  assert.equal(HistoryInsights.totals([a,a]).minutes, 40);
});

test("Архивная планка: фактические секунды не превращаются в повторы", () => {
  const w = session("08",["pushup"],0), e = w.exercises[0];
  const def = exerciseById("pushup")!;
  e.exerciseId = "custom:hold:1";
  e.catalogRevision = 3;
  e.externalDefinition = { ...def, id:e.exerciseId, name:"Планка", catalogRevision:3,
    custom:{familyId:"hold",declaredZones:["core"]}, recording:{...def.recording,type:"duration",e1rmEligible:false} };
  e.sets = [{...e.sets[0], reps:0, durationSeconds:60}];
  assert.equal(new SessionReport(w).sets.working, 1);
  const x = workSummary([w],"UTC");
  assert.equal(x.seconds, 60);
  assert.equal(x.reps, 0);
  assert.equal(x.kg, 0);
  assert.equal(storyRows(x)[0].mark, "60 с");
  assert.equal(e.sets[0].reps, 0);
  e.sets[0].durationSeconds = 0;
  assert.equal(workSummary([w],"UTC").sets, 0);
  const b = session("08");
  b.exercises[0].sets.forEach(s => { s.reps = 0; });
  assert.equal(workSummary([b],"UTC").sets, 0);
});

test("Собственный вес, неизвестная помощь и явно записанный ноль различаются", () => {
  const w = session("08",["pullup-assisted","pushup"],0);
  const [a,b,c] = w.exercises[0].sets;
  delete a.assistanceKg;
  b.assistanceKg = 15;
  c.done = false;
  const rows = () => storyRows(workSummary([w],"UTC"));
  assert.equal(rows()[0].mark, "15 кг помощи");
  assert.equal(rows()[1].mark, "24 повт.");
  a.assistanceKg = 0;
  assert.equal(rows()[0].mark, "0 кг помощи");
});

test("Запас — отдельный сигнал, пропущенный RIR не заменяется нулём", () => {
  const a = session("01"), b = session("08");
  a.exercises[0].sets.forEach(s => { s.rir = 0; });
  const result = () => {
    const series = sessionResults(b,[a],"UTC")[0];
    return sameEffortChange(series,series.top[0],series.top[1]);
  };
  assert.match(result() ?? "",/Больше запаса/);
  b.exercises[0].sets[1].rir = null;
  assert.equal(result(), null);
});

test("Отдых не берём из таймера, ручной оценки или через постороннюю работу", () => {
  const s = session("08").exercises[0].sets[0];
  assert.equal(measuredPause(s), null);
  s.laidV2 = {rest:{source:"manual",category:"normal"}};
  assert.equal(measuredPause(s), null);
  s.laidV2.rest = {source:"measured",sameSeconds:95};
  assert.equal(measuredPause(s), 95);
  s.laidV2.rest = {source:"measured",sameSeconds:95,globalSeconds:25};
  assert.equal(measuredPause(s), null);
  s.laidV2.rest = {source:"measured",sameSeconds:95,interveningWork:true};
  assert.equal(measuredPause(s), null);
});

test("30 и 90 дней — точные календарные периоды", () => {
  assert.equal(ProgressOverview.days("30d",[],"UTC"), 30);
  assert.equal(ProgressOverview.days("90d",[],"UTC"), 90);
});

test("Сравнение не выбирает произвольный прошлый раз, но знает исторический максимум", () => {
  const a = session("01"), b = session("01", ["bench"], 85), current = session("08", ["bench"], 90);
  for (const stamp of [a.createdAt, undefined]) {
    a.createdAt = stamp;
    for (const prior of [[a,b], [b,a]]) {
      const report = SessionComparison.compare(current, prior, "UTC")!;
      assert.equal(report.previousId, undefined);
      assert.equal(report.exercises.length, 0);
      assert.ok(report.baselines[0].records.includes("Рекорд веса"));
    }
  }
  a.createdAt = a.date + "T13:00:00Z";
  assert.equal(SessionComparison.compare(current, [a,b], "UTC")?.previousId, a.id);
});

test("В отчёте за воскресенье только две полные недели; разные число подходов и условия не сравниваем", () => {
  const a = session("05"), b = session("18"), c = session("19");
  const history = [a,b,c];
  const now = new Date("2026-10-25T13:00:00Z");
  const report = ProgressOverview.lastFullWeek(history, "2026-10-25", "UTC", now);
  assert.deepEqual([report.previousStart, report.previousEnd, report.start, report.end], ["2026-10-05", "2026-10-11", "2026-10-12", "2026-10-18"]);
  assert.deepEqual([report.workouts, report.previousWorkouts, report.sets], [1,1,3]);
  const matching = () => ProgressOverview.comparableSeries(history, report.start, report.end, report.previousStart, "UTC", now);
  assert.equal(matching()[0].after.workout, b);
  b.exercises[0].sets[1].done = false;
  assert.equal(matching().length, 0);
  b.exercises[0].sets[1].done = true;
  history.push(session("18"));
  assert.equal(matching().length, 0);
});

test("Плато не объявляем по произвольной последней записи за день", () => {
  const workouts = ["01", "08", "15", "22", "22"].map(d => session(d));
  for (const w of workouts) w.exercises[0].sets.forEach(s => { s.rir = 1; });
  const trends = () => ProgressOverview.lastFullWeek(workouts, "2026-10-26", "UTC", new Date("2026-10-26T14:00Z")).trends;
  assert.equal(trends().flagged, 0);
  assert.equal(trends().rows[0].kind, "ambiguous");
  assert.equal(trends().rows[0].visits.length, 5);
  workouts.pop();
  assert.equal(trends().flagged, 1);
});

test("Оценку нельзя прочесть из другого аккаунта, сброс удаляет отметку", () => {
  const map = new Map<string,string>();
  const storage = { getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string,v: string) => map.set(k,v), removeItem: (k: string) => map.delete(k) };
  assert.ok(saveFeeling("me","day:1",2,storage));
  assert.equal(feeling("me","day:1",storage), 2);
  assert.equal(feeling("you","day:1",storage), 0);
  assert.equal(feeling("me:day","1",storage), 0);
  assert.equal(saveFeeling("me","day:1",6,storage), false);
  assert.equal(saveFeeling("me","day:1",3,{...storage,setItem: () => { throw new Error("quota"); }}), false);
  assert.equal(feeling("me","day:1",storage), 2);
  assert.ok(saveFeeling("me","day:1",0,storage));
  assert.equal(map.size, 0);
});

test("Оценка 1–2 останавливает прибавку сегодня, не переходит к другому пользователю или на следующий день", t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const w = session("08");
  let score = "2";
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => key === `tyaga-session-feel-v1:me:${w.id}` ? score : null,
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const coach = (account = "me", date = w.date) => SmartCoach.analyze([w], [], date, "UTC", new Date(date + "T13:00:00Z"), account).v2;
  assert.equal(coach().silenceActive, true);
  assert.equal(coach().stateLabel, "Тренировка далась тяжело");
  assert.equal(coach("other").silenceActive, false);
  assert.equal(coach("me", "2026-10-09").silenceActive, false);
  score = "3";
  assert.equal(coach().silenceActive, false);
});
