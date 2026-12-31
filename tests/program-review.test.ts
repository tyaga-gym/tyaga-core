import test from "node:test";
import assert from "node:assert/strict";
import { reviewProgram, prepareReviewDraft, type ReviewInput } from "../src/domain/ProgramReview";
import { TrainingProgram, DELOAD_CYCLE } from "../src/domain/TrainingProgram";
import { makeExerciseEntry, makeSets, makeWorkout, type Routine } from "../src/lib/model";
import { EXERCISES } from "../src/lib/catalog";
import { HypertrophyAuditEngine } from "../src/domain/HypertrophyAuditEngine";
import { gearFor } from "../src/domain/ExerciseGear";
import { LaidDupPlan } from "../src/domain/LaidDupPlan";

const nowMs = Date.parse("2026-11-09T12:00Z");
const base = { timeZone: "Europe/Saratov", nowMs, workouts: [] };
function day(ids: string[], days = [0], name = "План"): Routine {
  return { ...TrainingProgram.empty(), id: name, name, revision: 1, days, exercises: ids.map(id => makeExerciseEntry(id)) };
}
const opts = (d: Routine, patch: Partial<ReviewInput> = {}): ReviewInput => ({ ...base, routines: [d], ...patch });
const analyze = (d: Routine, patch: Partial<ReviewInput> = {}) => reviewProgram(opts(d, patch));
const legs = { measurements: { femurCm: 52.3, tibiaCm: 41.1, ankleLeftCm: 4, ankleRightCm: 6 } };

test("Семь местных дат: без двойного подсчёта истории, повторов шаблона и неназначенных программ", () => {
  const r = day(["bench"], [0, 1, 4]);
  const template = day(["flat-db-press", "bench"], [], "Без дат");
  const input = opts(r, { routines: [r, r, template], nowMs: Date.parse("2026-11-08T21:30Z") });
  const report = reviewProgram(input);
  assert.deepEqual([report.from, report.through, report.total, report.groups.length], ["2026-11-09", "2026-11-15", 9, 0]);
  assert.ok(report.areas.find(a => a.region === "chest_mid_lower")!.adjacent);
  assert.equal(report.templates.length, 1);
  const single = reviewProgram({ ...input, templateId: template.id });
  assert.equal(single.total, 6);
  assert.equal(single.groups.length, 1);
  assert.ok(single.template && !single.changes.length);
  assert.equal(reviewProgram({ ...input, templateId: "неизвестный" }).total, 0);
  assert.deepEqual(reviewProgram({ ...base, routines: [] }).changes, []);
});

test("Прямые и косвенные подходы согласованы со штатным аудитом, техника каждой строки важнее общей", () => {
  const r = day(["bench", "db-row", "squat"], [0, 2]);
  const [chest, back, squat] = r.exercises;
  chest.execution = { benchAngle: 30 };
  chest.sets[1].execution = { benchAngle: 0 };
  chest.sets[2].warmup = true;
  back.sets[0].performedSides = "left";
  back.sets[0].execution = { rom: "shortened_partial" };
  back.sets[1].execution = { elbowPath: "flared" };
  back.sets[2].droppedBy = "stop_set";
  squat.sets[0].execution = { rom: "shortened_partial" };
  const report = analyze(r);
  const standard = new HypertrophyAuditEngine().auditRoutines([r], { weekFrom: report.from, nowMs });
  assert.equal(report.total, 14);
  for (const a of report.areas) {
    const existing = standard.regions.find(x => x.region === a.region)!;
    assert.deepEqual([a.direct, a.indirect, a.units], [existing.direct, existing.indirect, Math.round(existing.modelVolume * 100) / 100]);
    assert.equal(a.sources.reduce((v, s) => v + s.count, 0), a.direct + a.indirect);
  }
  assert.equal(report.areas.find(a => a.region === "chest_upper")!.direct, 2);
  assert.ok(!report.changes.length);
});

test("Сходство не выводится из одной мышцы: углы, другая поза, профиль сопротивления и разные стороны существенны", () => {
  for (const ids of [["bench", "incline-bar"], ["legcurl-seated", "legcurl-prone"], ["lateral", "lateral-cable-single"],
    ["curl-preacher-ez", "curl-incline-db"], ["row", "row-v-grip"]]) assert.equal(analyze(day(ids)).groups.length, 0);
  const d = day(["bench", "flat-db-press"], [0, 3]);
  const [pair] = analyze(d).groups;
  assert.ok(pair.sameSession);
  assert.equal(pair.total, 12);
  d.exercises[1].sets[0].execution = { benchAngle: 30 };
  assert.equal(analyze(d).groups.length, 0);
  const same = analyze(d, { routines: [day(["bench"]), day(["bench"], [4], "Ещё")] });
  assert.equal(same.groups.length, 0);
  const split = analyze(d, { routines: [day(["bench"]), day(["flat-db-press"], [4], "Ещё")] });
  assert.equal(split.groups.length, 1);
  assert.equal(split.groups[0].sameSession, false);
});

test("Неизвестная длина не значит короткая, обычный подход не значит длинный; ягодичные сравниваются в одной шкале", () => {
  const d = day(["rdl", "glute-bridge", "legcurl-prone", "curl"]);
  const report = analyze(d);
  const glutes = report.positions.find(p => p.label === "Ягодицы")!;
  assert.deepEqual([glutes.long, glutes.short, glutes.bias], [3, 3, undefined]);
  assert.equal(report.positions.find(p => p.label === "Бицепс")!.neutral, 3);
  assert.equal(report.positions.find(p => p.region === "hams_knee_flexion")!.bias, "short");
  d.exercises[2].sets[1].execution = { rom: "custom" };
  const changed = analyze(d).positions.find(p => p.region === "hams_knee_flexion")!;
  assert.deepEqual([changed.unknown, changed.short, changed.bias], [1, 2, undefined]);
});

test("Правка с переносом одного подхода: сохраняет схему других строк, показывает потери и пересчитывает все даты", () => {
  const d = day(["bench", "flat-db-press"]);
  d.exercises[1].sets[2].weight = 72;
  d.exercises[1].sets[2].reps = 12;
  d.exercises[1].repMin = 8; d.exercises[1].repMax = 15;
  const before = structuredClone(d);
  const input = opts(d, { focus: "chest_upper", available: ["incline", "dumbbell"] });
  const [change] = reviewProgram(input).changes;
  assert.ok(change.transfer);
  assert.equal(change.nextId, "incline-db");
  assert.deepEqual(change.effects.map(e => [e.before, e.after]), [[6, 5.5], [3, 3.5]]);
  const draft = prepareReviewDraft(input, change)!;
  assert.deepEqual(draft.exercises.map(e => e.sets.length), [3, 2, 1]);
  assert.deepEqual(draft.exercises[1].sets, before.exercises[1].sets.slice(0, 2));
  const last = draft.exercises[2];
  assert.deepEqual([last.repMin, last.repMax, last.sets[0].weight, last.sets[0].reps], [8, 15, 0, 12]);
  assert.notEqual(last.sets[0].id, before.exercises[1].sets[2].id);
  assert.deepEqual(d, before);
  const twice = day(["legcurl-prone"], [0, 3]);
  const first = analyze(twice).changes[0];
  assert.equal(first.nextId, "legcurl-seated");
  assert.equal(first.line.dates.length, 2);
  const after = analyze(prepareReviewDraft(opts(twice), first)!);
  const ham = after.positions.find(p => p.region === "hams_knee_flexion")!;
  assert.deepEqual([after.total, ham.long, ham.short, ham.bias], [6, 2, 4, undefined]);
  assert.deepEqual(first.positionEffect?.rows, [
    { position: "short", before: 6, after: ham.short }, { position: "long", before: 0, after: ham.long },
  ]);
});

test("Один шаблон два дня подряд или дважды в одну дату не получает новую прямую цель в оба занятия", () => {
  const d = day(["squat", "hack-squat"], [0, 3]);
  const focus = "quads_rectus_femoris";
  assert.ok(analyze(d, { focus }).changes.length > 0);
  d.days = [0, 1];
  assert.deepEqual(analyze(d, { focus }).changes, []);
  d.occurrenceOverrides = [{ from: "2026-11-10", to: "2026-11-09" }];
  assert.deepEqual(analyze(d, { focus }).changes, []);
});

test("Профиль даёт опору, не приказ. Запреты, комплект, приоритет и перепроверка черновика не обходятся", () => {
  const d = day(["squat"]);
  const profile = structuredClone(legs);
  const input = opts(d, { profile, available: ["machine"], limits: ["supported"] });
  assert.ok(!analyze(d).changes.some(c => c.kind === "support"));
  const report = reviewProgram(input);
  const change = report.changes.find(c => c.kind === "support")!;
  assert.equal(change.nextId, "hack-squat");
  assert.match(change.reason, /Бедро длиннее голени/);
  assert.match(change.cue!, /левую пятку/);
  assert.equal(prepareReviewDraft(input, change)!.exercises[0].exerciseId, "hack-squat");
  assert.doesNotMatch(JSON.stringify([report, prepareReviewDraft(input, change)]), /measurements|femurCm|52\.3|41\.1|ankleLeftCm/);
  assert.deepEqual(legs, profile);
  for (const patch of [{ resting: true }, { available: [] }, { focus: "chest_upper" as const }, { readOnly: true },
    { limits: ["squat"] as const }, { excluded: new Set(["hack-squat"]) }, { routines: [{ ...d, revision: 2 }] },
    { deloadUntil: report.from }, { routines: [d, d] }, { routines: [{ ...d, cycle: DELOAD_CYCLE }] },
    { pain: [{ zone: "knee_patellar" as const, timestamp: nowMs, severity: 2 as const }] }]) {
    assert.equal(prepareReviewDraft({ ...input, ...patch }, change), undefined, JSON.stringify(patch));
  }
});

test("Дискомфорт и восстановление: учтён только последний завершённый факт, без старого дубля, разминки и будущего", () => {
  const d = day(["legcurl-prone"]);
  const w = makeWorkout(["legcurl-prone"], [], "UTC", false, new Date(nowMs - 3600000));
  w.exercises[0].sets = makeSets(12, 45, 10).map(s => ({ ...s, done: true, rir: 0 }));
  const heavy = analyze(d, { workouts: [w, w] });
  assert.equal(heavy.recovery.find(r => r.label.includes("бедра"))!.direct, 12);
  assert.equal(heavy.changes.length, 0);
  const future = { ...w, revision: 10, date: "2026-11-10" };
  const warmup = structuredClone(w);
  warmup.exercises[0].sets.forEach((s, i) => { if (i % 2) s.warmup = true; else s.done = false; });
  for (const workouts of [[future, w], [warmup]]) {
    const plan = analyze(d, { workouts });
    assert.equal(plan.hasHistory, false);
    assert.equal(plan.changes.length, 1);
  }
  const pain = [{ zone: "elbow" as const, severity: 1 as const, isAcuteNightOrRadiating: true, timestamp: nowMs }];
  assert.match(analyze(d, { pain }).alert!, /обратись к врачу/);
  assert.equal(analyze(d, { pain }).changes.length, 0);
  assert.equal(analyze(d, { pain: [{ ...pain[0], timestamp: nowMs - 15 * 86400000 }] }).changes.length, 1);
});

test("Непроверенные упражнения, особые циклы и режимы не получают редакторскую правку", () => {
  const r = day(["legcurl-prone", "bench"]);
  r.exercises[1].catalogRevision = 1;
  const report = analyze(r);
  assert.deepEqual([report.total, report.unknown, report.changes.length], [6, 3, 0]);
  const hidden = day(["legcurl-prone"]);
  hidden.exercises[0].sets[0].laidV2 = { suppressed: true };
  assert.equal(analyze(hidden).total, 2);
  const dup = LaidDupPlan.routines({ startMonday: "2026-11-09", maxes: { bench: 80, deadlift: 140, squat: 100, ohp: 60 }, extras: true, light: false });
  const cycle = reviewProgram({ ...base, routines: dup });
  assert.ok(cycle.sessions.length && cycle.sessions.every(s => s.locked));
  assert.equal(cycle.changes.length, 0);
  assert.ok(cycle.pause);
});

test("Обход каталога: пересчёт изменённого плана совпадает с объявленными дельтами, ни одной лишней строки или потери прямой цели", () => {
  let count = 0;
  for (const exercise of EXERCISES) {
    const d = day([exercise.id], [0, 4]);
    const input = opts(d, { profile: { ...legs, longLevers: true } });
    const before = reviewProgram(input);
    for (const change of before.changes) {
      const draft = prepareReviewDraft(input, change)!;
      assert.deepEqual(change.gear, gearFor(EXERCISES.find(e => e.id === change.nextId)));
      assert.ok(draft && draft.exercises.length === new Set(draft.exercises.map(e => e.exerciseId)).size);
      const after = analyze(draft);
      assert.equal(after.total, before.total);
      assert.equal(after.unknown, 0);
      for (const a of before.areas) {
        const b = after.areas.find(x => x.region === a.region)!;
        if (a.direct > 0) assert.ok(b.direct > 0);
        assert.equal(change.effects.find(x => x.label === a.label)?.after ?? a.units, b.units, `${exercise.id}:${a.label}`);
      }
      count++;
    }
  }
  assert.ok(count >= 12, String(count));
});
