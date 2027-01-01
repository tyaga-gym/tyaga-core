import { daysBetween } from "../lib/calendar";
import { entrySpec, EXERCISES, exerciseById } from "../lib/catalog";
import type { Routine, WorkoutExercise } from "../lib/types";
import { REGION_META, type AuditedHypertrophyRegion as Region } from "./BiomechanicsCatalogV3";
import type { BiomechanicsProfile } from "./BiomechanicsProfile";
import { matchesLimit, type FitLimit } from "./ExerciseFit";
import { fitCue } from "./ExerciseFitCues";
import { gearFor, hasGear, type Gear } from "./ExerciseGear";
import { ExerciseSwap } from "./ExerciseSwap";
import { JointGuardEngine, type JointPainLog } from "./JointGuardEngine";
import { MuscleReadiness, type MuscleReadinessV2Item } from "./MuscleReadiness";
import { resistanceNotes } from "./ResistanceCatalog";
import { positionKey, reviewRoles, workRows, type reviewEvidence, type ReviewArea, type ReviewLine } from "./ReviewEvidence";
import { reviewLength } from "./ReviewLength";

export type ReviewOptions = {
  nowMs: number; profile?: Partial<BiomechanicsProfile>; excluded?: ReadonlySet<string>; pain?: readonly JointPainLog[];
  available?: readonly Gear[]; limits?: readonly FitLimit[]; focus?: Region;
};
export type ReviewChange = {
  line: ReviewLine; revision: number; nextId: string; nextName: string; gear: readonly Gear[]; transfer: boolean;
  reason: string; cue?: string; region: Region; kind: "coverage" | "length" | "support";
  positionEffect?: { label: string; rows: { position: ReturnType<typeof reviewLength>["position"]; before: number; after: number }[] };
  effects: { label: string; before: number; after: number }[];
};

type Evidence = ReturnType<typeof reviewEvidence>;
const rounded = (n: number) => Math.round(n * 100) / 100;

// Нестандартные строки, циклы и индивидуальная техника требуют ручной правки, не массового сброса.
function simple(entry: WorkoutExercise) {
  return !entry.supersetId && !entry.externalDefinition && !entry.equipmentNote && !entry.machineInstanceId && !entry.machineSnapshot
    && !entry.progressionNote && !entry.execution && (!entry.performedSides || entry.performedSides === "both")
    && entry.sets.length > 0 && entry.sets.every(s => !s.done && !s.droppedBy && !s.laidV2 && !s.timing && !s.warmup
      && (!s.kind || s.kind === "normal") && !s.execution && !s.performedSides && s.reps >= 1);
}
function availableDay(day: Routine) {
  return !day.cycle && !day.periodization && !day.eightDayCycle;
}

export function reviewRestrictions(recovery: readonly Pick<MuscleReadinessV2Item, "id">[], options: ReviewOptions) {
  const { profile = {}, pain = [], nowMs } = options;
  const guard = new JointGuardEngine();
  const tired = new Set(recovery.map(r => r.id));
  const blocked = new Set<string>();
  for (const e of EXERCISES) {
    if ((pain.length && guard.evaluateExerciseSafety(e.id, pain, profile.longLevers === true, nowMs).action !== "allow") ||
      (tired.size && [...MuscleReadiness.muscleRolesV2(e)].some(([id, role]) => role.dynamic && tired.has(id)))) blocked.add(e.id);
  }
  return blocked;
}

/** Один вариант меняет только одну строку одного шаблона. Никакого суммирования взаимоисключающих сценариев. */
export function reviewChanges(plan: Evidence, days: Routine[], readiness: MuscleReadinessV2Item[], options: ReviewOptions) {
  const { profile = {}, excluded, available, limits, focus } = options;
  const used = new Set(plan.lines.map(line => line.id));
  const blocked = reviewRestrictions(readiness.filter(r => r.residualLoadIndex !== null && !r.canTrain), options);
  const pool = EXERCISES.flatMap(e => {
    if (used.has(e.id) || blocked.has(e.id) || excluded?.has(e.id) || e.recording.type === "duration" || !hasGear(e, available)) return [];
    const notes = resistanceNotes(e);
    if (!notes || limits?.some(key => !matchesLimit(e.id, notes.group, key))) return [];
    const row = { id: "preview", done: false, warmup: false, reps: 1, weight: 0, rir: null };
    const entry = { ...entrySpec(e.id), sets: [row] };
    const roles = reviewRoles(entry, row);
    const targets = roles.filter(r => r.weight === 1).map(r => r.region);
    if (!targets.length || (focus && !targets.includes(focus))) return [];
    return [{ e, targets, roles, entry, group: notes.group, cue: fitCue(e, profile) }];
  });
  const zones = new Map(plan.areas.map(a => [a.region, a]));
  const ranked: { change: ReviewChange; gain: number; advantage: boolean; cost: number }[] = [];
  for (const line of plan.lines) {
    const day = days.find(d => d.id === line.routineId);
    const current = day?.exercises[line.index];
    if (!day || !current || !availableDay(day) || !simple(current) || !line.direct.length || blocked.has(line.id)) continue;
    const source = exerciseById(line.id);
    if (!source || source.recording.type === "duration" || current.exerciseId !== line.id) continue;
    const notes = resistanceNotes(source);
    if (!notes) continue;
    const before = reviewRoles(current.catalogRevision == null ? { ...current, catalogRevision: source.catalogRevision } : current, current.sets[0]);
    const support = fitCue(source, profile)?.advantage;
    for (const { e, targets, roles, entry, group, cue } of pool) {
      if (day.exercises.some(row => row.exerciseId === e.id)) continue;
      const sameTargets = targets.length === line.direct.length && targets.every(id => line.direct.includes(id));
      const supported = group === notes.group && sameTargets && !!cue?.advantage && !support;
      const target = targets.find(id => {
        if (focus && focus !== id) return false;
        return line.direct.some(old => REGION_META[old].cluster === REGION_META[id].cluster
          && old.startsWith("glutes_") === id.startsWith("glutes_"));
      });
      if (!target) continue;
      const area = zones.get(target)!;
      const prior = before.find(r => r.region === target)?.weight ?? 0;
      const length = reviewLength(entry, entry.sets[0], target);
      const positions = plan.positions.find(p => p.region === positionKey(target));
      const bias = positions?.bias;
      const opposite = line.direct.some(id => positionKey(id) === positionKey(target)) &&
        ((bias === "long" && length.position === "short") || (bias === "short" && length.position === "long"));
      const varied = opposite || (line.similar && sameTargets && !!positions?.neutral && !positions.unknown
        && !positions.long && !positions.short && length.position === "long");
      const gap = area.units < area.reference && prior < 1;
      if (!varied && !gap && !supported) continue;
      // Не меняем всю единственную прямую работу на другую зону. Перенос одной строки сохраняет её в плане.
      for (const transfer of [false, true]) {
        if (transfer && (current.sets.length < 2 || day.exercises.length >= 30 || (!varied && !gap))) continue;
        if (!transfer && !line.similar && !supported && !opposite) continue;
        const n = transfer ? line.dates.length : line.count;
        if (opposite && bias && positions && positions[bias] <= n) continue;
        const changes = new Map<Region, number>();
        for (const r of before) changes.set(r.region, -n * r.weight);
        for (const r of roles) changes.set(r.region, (changes.get(r.region) ?? 0) + n * r.weight);
        let cost = 0;
        const effects: ReviewChange["effects"] = [];
        for (const [region, delta] of changes) {
          if (!delta) continue;
          const a = zones.get(region)!;
          const after = rounded(a.units + delta);
          if (delta < 0) cost += Math.max(0, Math.min(a.reference, a.units) - after) / a.reference;
          effects.push({ label: a.label, before: a.units, after });
        }
        if (line.direct.some(id => !targets.includes(id) && zones.get(id)!.direct <= n)) continue;
        const gain = gap ? improvement(area, n * (1 - prior)) : 0;
        if (cost > 0 && gain <= cost && !(transfer && sameTargets && varied)) continue;
        // Новая прямая цель может столкнуться и с другим днём, и со вторым запуском этого же шаблона.
        if (targets.some(id => !line.direct.includes(id) && line.dates.some((date, i) =>
          (i > 0 && daysBetween(line.dates[i - 1], date) <= 1) ||
          zones.get(id)!.dates.some(d => Math.abs(daysBetween(date, d)) <= 1)))) continue;
        // varied требует однородного исходного положения: либо только один акцент, либо только нейтральное.
        const previous = bias ?? "neutral";
        const positionEffect: ReviewChange["positionEffect"] = varied && positions ? { label: positions.label, rows: [
          { position: previous, before: positions[previous], after: positions[previous] - n },
          { position: length.position, before: positions[length.position], after: positions[length.position] + n },
        ] } : undefined;
        const reason = varied ? length.reason : gap
          ? `Больше прямой работы: ${area.label.toLocaleLowerCase("ru")}. ${prior ? "Сейчас это движение нагружает участок косвенно." : "Сейчас это движение направлено на другой участок."}`
          : cue!.advantage!;
        const change: ReviewChange = { line, revision: day.revision, nextId: e.id, nextName: e.name, gear: gearFor(e)!, transfer,
          region: target, kind: varied ? "length" : gap ? "coverage" : "support", positionEffect, effects, reason,
          cue: cue ? [cue.advantage !== reason && cue.advantage, cue.text].filter(Boolean).join(" ") : undefined };
        ranked.push({ change, cost, gain, advantage: !!cue?.advantage });
      }
    }
  }
  ranked.sort((a, b) => Number(a.cost > 0) - Number(b.cost > 0) || Number(b.change.line.similar) - Number(a.change.line.similar)
    || Number(b.change.kind === "length") - Number(a.change.kind === "length") || (b.gain - b.cost) - (a.gain - a.cost)
    || Number(b.advantage) - Number(a.advantage) || Number(a.change.transfer) - Number(b.change.transfer)
    || b.change.line.index - a.change.line.index || a.change.nextName.localeCompare(b.change.nextName, "ru"));
  const result: ReviewChange[] = [];
  for (const { change } of ranked) {
    if (result.some(c => c.region === change.region || c.line === change.line || c.nextId === change.nextId)) continue;
    result.push(change);
    if (result.length === 3) break;
  }
  return result;
}
function improvement(area: ReviewArea, delta: number) {
  return Math.min(area.reference - area.units, delta) / area.reference;
}

/** Только для перепроверенного варианта. Исходная программа остаётся базой отмены редактора. */
export function reviewDraft(day: Routine, change: ReviewChange): Routine | undefined {
  const { line, nextId, revision, transfer } = change;
  const current = day.exercises[line.index];
  const next = exerciseById(nextId);
  if (!availableDay(day) || day.id !== line.routineId || day.revision !== revision || !current || current.exerciseId !== line.id
    || !simple(current) || !next || !gearFor(next) || next.recording.type === "duration" || day.exercises.some(e => e.exerciseId === nextId)
    || (transfer && (workRows(current).length < 2 || day.exercises.length >= 30))) return;
  const rows = transfer ? current.sets.slice(-1) : current.sets;
  const replacement: WorkoutExercise = { ...entrySpec(nextId), sets: ExerciseSwap.routineSets(rows, next),
    repMin: current.repMin, repMax: current.repMax };
  const exercises = day.exercises.slice();
  if (transfer) exercises.splice(line.index, 1, { ...current, sets: current.sets.slice(0, -1) }, replacement);
  else exercises[line.index] = replacement;
  return { ...day, exercises };
}
