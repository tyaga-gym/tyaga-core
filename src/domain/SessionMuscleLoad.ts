import { ANATOMICAL_MUSCLES, MUSCLES } from "../data/muscles";
import { calendarWeek, isCalendarDate, localDate } from "../lib/calendar";
import { entryName, exerciseForEntry } from "../lib/catalog";
import type { ExecutionProfile, Muscle, SetEntry, Settings, Workout, WorkoutExercise } from "../lib/types";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { groupZone, setEmphasis } from "./MuscleEmphasis";
import { SetCompleteness } from "./SetCompleteness";
import { targetVolumeRoles } from "./TargetVolumeRoles";
import { TrainingAnalytics } from "./TrainingAnalytics";

export type MuscleContribution = {
  name: string;
  direct: boolean;
  count: number;
  planned: number;
  recorded: { lengthened: number; shortened: number };
  catalog: { lengthened: number; shortened: number; mid: number; flat: number };
};

export type SessionZone = {
  id: Muscle;
  name: string;
  direct: number;
  indirect: number;
  directPlan: number;
  indirectPlan: number;
  equivalents: number;
  close: number;
  missingRir: number;
  timed: number;
  weeklyDirect: number;
  goal: number;
  overlap: string[];
  sources: MuscleContribution[];
};

const anatomy = new Map(ANATOMICAL_MUSCLES.map(m => [m.id, m]));

/** Меняем только ROM одной исходной строки. Сброс снова наследует настройки упражнения. */
export function withSetRom(set: SetEntry, rom: ExecutionProfile["rom"]): SetEntry {
  const execution = { ...set.execution };
  if (rom) execution.rom = rom;
  else delete execution.rom;
  const result = { ...set };
  if (Object.keys(execution).length) result.execution = execution;
  else delete result.execution;
  return result;
}

/** Счётчики списка — не факты. Например, у ещё пустого подхода может не быть повторов. */
export function sessionMuscleLoad(workout: Workout, history: Workout[], settings: Settings, now = new Date()) {
  const timeZone = workout.timeZone ?? settings.timeZone;
  const eligible = isCalendarDate(workout.date) && workout.date <= localDate(now, timeZone);
  const prior = new TrainingAnalytics(eligible ? history.filter(w => w.id !== workout.id) : [], {
    from: eligible ? calendarWeek(workout.date).from : undefined, through: workout.date, timeZone, now,
  }).zoneLoad(settings);
  const byZone = new Map<Muscle, SessionZone>(prior.map(m => [m.id, {
    id: m.id, name: m.name, weeklyDirect: m.direct, goal: m.goal,
    direct: 0, indirect: 0, directPlan: 0, indirectPlan: 0, equivalents: 0, close: 0, missingRir: 0, timed: 0,
    sources: [], overlap: [],
  }]));
  const facts = new AnalyticsFacts([workout], { timeZone, now }).sets();
  const valid = new Map(facts.map(f => [f.set.id, f]));
  const seen = new Set<string>();
  const participants = new Map<string, string>();
  const stabilizers = new Map<Muscle, number>();
  const editable: { entry: WorkoutExercise; set: SetEntry; number: number }[] = [];
  let done = 0, planned = 0, unmapped = 0, invalid = 0;
  for (const entry of workout.exercises) {
    const exercise = exerciseForEntry(entry);
    const { primary, secondary } = targetVolumeRoles(exercise);
    const roles = [...primary, ...secondary];
    const sources = roles.map(id => {
      const zone = byZone.get(id)!;
      const source: MuscleContribution = { name: entryName(entry), direct: primary.includes(id), count: 0, planned: 0,
        recorded: { lengthened: 0, shortened: 0 }, catalog: { lengthened: 0, shortened: 0, mid: 0, flat: 0 } };
      return { zone, source };
    });
    const stable = new Set<Muscle>();
    const active = [];
    for (const m of exercise?.muscles ?? []) {
      const info = anatomy.get(m.muscleId);
      if (!info) continue;
      if (m.role === "stabilizer") stable.add(info.zone);
      else if (roles.includes(info.zone)) active.push(info);
    }
    let number = 0;
    for (const row of entry.sets) {
      if (row.warmup || seen.has(row.id)) continue;
      seen.add(row.id);
      number++;
      planned++;
      for (const { zone, source } of sources) {
        if (++source.planned === 1) zone.sources.push(source);
        if (source.direct) zone.directPlan++;
        else zone.indirectPlan++;
      }
      if (!row.done || !eligible) continue;
      const fact = valid.get(row.id);
      if (!fact || fact.entry !== entry || (exercise && SetCompleteness.missing(exercise, fact.set))) {
        invalid++;
        continue;
      }
      done++;
      if (!exercise || !roles.length) unmapped++;
      if (!exercise) continue;
      const { set } = fact;
      const timed = AnalyticsFacts.isTimed(set, exercise);
      if (!timed && primary.length) editable.push({ entry, set: row, number });
      const emphasis = setEmphasis(entry, set, exercise);
      for (const { zone, source } of sources) {
        source.count++;
        if (source.direct) {
          zone.direct++;
          zone.weeklyDirect++;
          if (emphasis?.targets.some(g => groupZone[g] === zone.id)) {
            const { position } = emphasis;
            if (emphasis.source === "catalog") source.catalog[position]++;
            else if (position === "lengthened" || position === "shortened") source.recorded[position]++;
          }
        } else zone.indirect++;
        zone.equivalents += source.direct ? 1 : 0.5;
        if (timed) zone.timed++;
        else if (set.rir === null) zone.missingRir++;
        else if (set.rir <= 2) zone.close++;
      }
      for (const id of stable) stabilizers.set(id, (stabilizers.get(id) ?? 0) + 1);
      // Одна зона может включать разные мышцы. Совпадение названия зоны ещё не означает пересечения.
      const side = set.performedSides ?? entry.performedSides ?? "both";
      for (const muscle of active) {
        for (const half of side === "both" ? ["left", "right"] : [side]) {
          const key = `${muscle.id}:${half}`;
          const previous = participants.get(key);
          if (previous !== undefined && previous !== entry.exerciseId) {
            const zone = byZone.get(muscle.zone)!;
            if (!zone.overlap.includes(muscle.name)) zone.overlap.push(muscle.name);
          }
          participants.set(key, entry.exerciseId);
        }
      }
    }
  }
  const zones = [...byZone.values()].filter(z => z.sources.length)
    .sort((a, b) => b.equivalents - a.equivalents || b.directPlan - a.directPlan);
  const stabilization = MUSCLES.filter(m => stabilizers.has(m.id)).map(m => ({ name: m.name, count: stabilizers.get(m.id)! }));
  return { zones, stabilization, eligible, editable, planned, done, unmapped, invalid };
}
