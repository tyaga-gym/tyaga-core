import test from "node:test";
import assert from "node:assert/strict";
import { EXERCISES, makeWorkout, progressKey, type Workout } from "../src/lib/model";
import { personalTrends } from "../src/domain/PersonalTrends";

const today = "2026-11-10";
const zone = "Europe/Saratov";
const now = new Date("2026-11-09T20:30:00Z");
const dates = ["2026-10-19", "2026-10-26", "2026-11-02", "2026-11-09"];
const report = (history: Workout[]) => personalTrends(history, today, zone, now);
function sessions(reps = [8, 8, 8, 8], ids = ["bench"]) {
  return dates.map((date, i) => {
    const w = makeWorkout(ids, [], zone);
    w.date = date;
    w.createdAt = `${date}T10:00:00Z`;
    for (const entry of w.exercises) {
      entry.sets = entry.sets.slice(0, 3).map((s, j) => ({ ...s, weight: 80, reps: j === 2 ? reps[i] : 8, done: true, rir: 1 }));
    }
    return w;
  });
}
const lastSet = (w: Workout) => w.exercises[0].sets[2];
const kind = (logs: Workout[]) => report(logs).rows[0].kind;

test("Личная динамика: спад в конце обеих серий, исходные даты, вариант и полный источник без мутации", () => {
  const logs = sessions([8, 7, 6, 5]);
  for (const w of logs) {
    const entry = w.exercises[0];
    entry.execution = { grip: "Узкий хват" };
    entry.sets.push({ ...entry.sets[0], id: "lighter", weight: 60, reps: 15 });
    entry.sets.unshift({ ...entry.sets[0], id: "warm", warmup: true, weight: 90 });
  }
  const copy = structuredClone(logs);
  const { rows, flagged, comparable } = report([...logs].reverse());
  assert.deepEqual([flagged, comparable, rows[0].kind], [1, 1, "fewer"]);
  assert.deepEqual(rows[0].visits.map(v => v.total), [24, 23, 22, 21]);
  assert.deepEqual(rows[0].visits.map(v => v.workout.date), dates);
  assert.equal(rows[0].visits[3].workout, logs[3]);
  assert.equal(rows[0].visits[3].sets[2].id, logs[3].exercises[0].sets[3].id);
  assert.equal(rows[0].series.key, progressKey(logs[3].exercises[0]));
  assert.deepEqual(logs, copy);
});

test("Одна неудача, пересекающиеся пары и компенсация повторов между позициями не дают вывода", () => {
  assert.equal(kind(sessions([8, 8, 8, 5])), "variable");
  assert.equal(kind(sessions([8, 6, 6, 5])), "variable");
  const logs = sessions([8, 8, 5, 5]);
  for (const w of logs.slice(2)) w.exercises[0].sets[0].reps = 9;
  assert.equal(kind(logs), "variable");
  const shuffled = sessions([7, 7, 8, 8]);
  for (const w of shuffled.slice(2)) w.exercises[0].sets[1].reps = 7;
  assert.equal(kind(shuffled), "variable");
  assert.equal(kind(sessions([5, 5, 7, 8])), "moreReps");
});

test("Плато только при устойчивом малом запасе; больше RIR не означает ухудшение, пропуск — не ноль", () => {
  const logs = sessions();
  assert.equal(kind(logs), "plateau");
  for (const w of logs) for (const s of w.exercises[0].sets) s.rir = 2;
  assert.equal(kind(logs), "reserve");
  for (const w of logs.slice(2)) lastSet(w).rir = 3;
  assert.equal(kind(logs), "moreReserve");
  for (const w of logs.slice(2)) lastSet(w).reps--;
  assert.equal(kind(logs), "variable");
  lastSet(logs[0]).rir = null;
  assert.equal(kind(logs), "unknownEffort");
  assert.equal(report(logs).comparable, 0);
  for (const w of logs) for (const s of w.exercises[0].sets) s.rir = 4;
  assert.equal(kind(logs), "reserve");
  for (const w of logs) for (const s of w.exercises[0].sets) s.rir = 0;
  assert.equal(kind(logs), "fewer");
});

test("Нет подбора выгодного веса: смена отметки, длины серии, варианта и станции разделены", () => {
  const logs = sessions([8, 8, 6, 6]);
  for (const w of logs.slice(2)) for (const set of w.exercises[0].sets) set.weight = 82.5;
  assert.equal(kind(logs), "mixedLoad");
  const short = sessions();
  lastSet(short[3]).done = false;
  assert.equal(kind(short), "mixedCount");
  const split = sessions();
  for (const w of split.slice(2)) for (const set of w.exercises[0].sets) set.execution = { rom: "lengthened_partial" };
  assert.deepEqual(report(split).rows.map(r => [r.visits.length, r.comparable]), [[2, false], [2, false]]);
  const machine = sessions(undefined, ["triceps-push"]);
  assert.equal(kind(machine), "station");
  for (const w of machine) w.exercises[0].machineInstanceId = "one";
  assert.equal(kind(machine), "plateau");
  machine[3].exercises[0].machineInstanceId = "two";
  assert.equal(report(machine).comparable, 0);
});

test("Вес тела, помощь и дополнительная нагрузка: сверяем и массу на момент занятия", () => {
  const assisted = EXERCISES.find(e => e.recording.loadMode === "assisted_bodyweight")!;
  const logs = sessions(undefined, [assisted.id]);
  for (const w of logs) {
    const entry = w.exercises[0];
    entry.machineInstanceId = "same";
    for (const set of entry.sets) { set.assistanceKg = 20; set.weight = 0; }
  }
  assert.equal(kind(logs), "bodyMass");
  for (const w of logs) w.exercises[0].bodyMassKg = 80;
  assert.equal(kind(logs), "plateau");
  logs[1].exercises[0].bodyMassKg = 78;
  assert.equal(kind(logs), "bodyMass");
  logs[1].exercises[0].bodyMassKg = 80;
  for (const set of logs[3].exercises[0].sets) set.assistanceKg = 15;
  assert.equal(kind(logs), "mixedLoad");
});

test("Четыре даты за пять недель, охват от 14 дней, свежесть, часовой пояс, актуальная версия и особые подходы", () => {
  const logs = sessions();
  const duplicate = { ...logs[3], id: "duplicate", createdAt: "2026-11-09T16:00:00Z" };
  assert.equal(kind([...logs.slice(1), duplicate]), "insufficient");
  assert.equal(report([...logs, duplicate]).rows[0].visits[3].workout, duplicate);
  const compact = sessions().map((w, i) => ({ ...w, date: `2026-11-0${i + 1}` }));
  assert.equal(kind(compact), "insufficient");
  const old = sessions().map((w, i) => ({ ...w, date: ["2026-10-06", "2026-10-13", "2026-10-20", "2026-10-27"][i] }));
  assert.equal(kind(old), "stale");
  logs[0].date = "2026-10-07";
  logs[3].date = today;
  assert.equal(kind(logs), "plateau");
  assert.equal(personalTrends(logs, today, "UTC", now).comparable, 0);
  assert.equal(kind([...logs, { ...logs[3], date: "2026-11-11", revision: 3 }]), "insufficient");
  logs[0].date = "2026-10-06";
  assert.equal(kind(logs), "insufficient");
  const rest = sessions();
  rest[1].name = "Ноги [Разгрузка]";
  assert.equal(kind(rest), "insufficient");
  const special = sessions();
  for (const s of special[1].exercises[0].sets) s.kind = "dropset";
  assert.equal(kind(special), "insufficient");
  assert.deepEqual(report([]).rows, []);
});

test("По мышцам: только основные группы и два разных упражнения, а не число подходов или хватов", () => {
  const bench = sessions();
  for (const w of bench) {
    const entry = w.exercises[0];
    entry.sets.push(...entry.sets.map(s => ({ ...s, id: `other-${s.id}`, execution: { grip: "Узкий хват" } })));
  }
  const single = report(bench);
  assert.equal(single.flagged, 2);
  assert.deepEqual(single.groups.map(g => [g.id, g.total, g.comparable, g.signal]), [["chest", 1, 1, false]]);
  const pair = sessions(undefined, ["bench", "incline-bar"]);
  const chest = () => report(pair).groups.find(g => g.id === "chest")!;
  assert.equal(chest().signal, true);
  assert.equal(chest().flagged, 2);
  for (const w of pair.slice(2)) w.exercises[1].sets[1].reps++;
  assert.equal(chest().signal, false);
  assert.equal(chest().flagged, 1);
  pair[1].exercises[1].sets[0].rir = null;
  assert.deepEqual([chest().total, chest().comparable, chest().signal], [2, 1, false]);
});
