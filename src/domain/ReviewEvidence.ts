import { entryName, exerciseForEntry } from "../lib/catalog";
import { daysBetween } from "../lib/calendar";
import type { Routine, SetEntry, WorkoutExercise } from "../lib/types";
import { AUDITED_REGIONS, EXERCISE_PROFILES_V3, REGION_META, type AuditedHypertrophyRegion as Region } from "./BiomechanicsCatalogV3";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { regionsFor, setExecutionWeight, volumeEntry } from "./RegionalVolume";
import { reviewLength } from "./ReviewLength";
import { fitCue } from "./ExerciseFitCues";
import type { BiomechanicsProfile } from "./BiomechanicsProfile";

export type ReviewSlot = { routine: Routine; date: string; originalDate: string; protected: boolean };
export type Position = ReturnType<typeof reviewLength>["position"];
export type ReviewSource = { name: string; day: string; count: number; position?: Position; reason?: string };
export type ReviewArea = {
  region: Region; label: string; direct: number; indirect: number; units: number; reference: number;
  sources: ReviewSource[]; dates: string[]; adjacent: boolean;
};
export type ReviewPositions = { region: Region; label: string; long: number; short: number; neutral: number; unknown: number;
  bias?: "long" | "short"; sources: ReviewSource[] };
export type ReviewLine = {
  id: string; name: string; routineId: string; day: string; index: number; dates: string[]; count: number;
  cue?: string; direct: Region[]; similar: boolean;
};
export type ReviewGroup = { rows: ReviewLine[]; sameSession: boolean; total: number; regions: Region[] };

export const workRows = (entry: WorkoutExercise) => entry.sets.filter(s => !s.warmup && !s.droppedBy && !s.laidV2?.suppressed);
export const positionKey = (region: Region) => region === "glutes_shortened" ? "glutes_stretched" : region;
const audited = new Set<string>(AUDITED_REGIONS);
export function reviewRoles(entry: WorkoutExercise, set: SetEntry) {
  const roles = regionsFor(volumeEntry(entry, set));
  return roles.flatMap(({ region, weight }) => audited.has(region) ? [{ region: region as Region, weight }] : []);
}
function addSource(list: ReviewSource[], data: ReviewSource) {
  const existing = list.find(s => s.name === data.name && s.day === data.day && s.position === data.position && s.reason === data.reason);
  if (existing) existing.count += data.count;
  else list.push(data);
}

/** Одна строка в нескольких днях расписания — частота, а не несколько упражнений-дублей. */
export function reviewEvidence(slots: ReviewSlot[], profile: Partial<BiomechanicsProfile>) {
  const areas = new Map<Region, ReviewArea>(AUDITED_REGIONS.map(region => [region, {
    region, label: REGION_META[region].label, reference: REGION_META[region].minSets,
    direct: 0, indirect: 0, units: 0, sources: [], dates: [], adjacent: false,
  }]));
  const positions = new Map<Region, ReviewPositions>();
  const signatures = new Map<string, ReviewLine[]>();
  const lines = new Map<string, ReviewLine>();
  const sessions = [];
  let total = 0, unknown = 0;
  for (const { routine, date, originalDate, protected: locked } of slots) {
    let count = 0;
    for (const [index, raw] of routine.exercises.entries()) {
      const entry = raw.catalogRevision == null && !raw.externalDefinition ? { ...raw, catalogRevision: 2 as const } : raw;
      const rows = workRows(entry);
      if (!rows.length) continue;
      count += rows.length;
      const exercise = exerciseForEntry(entry);
      const item = volumeEntry(entry, rows[0]);
      if (!exercise || item.unreviewed || !Object.hasOwn(EXERCISE_PROFILES_V3, exercise.id)) { unknown += rows.length; continue; }
      const id = exercise.id;
      const meta = EXERCISE_PROFILES_V3[id];
      const key = JSON.stringify([routine.id, index, id]);
      const day = routine.name;
      const name = entryName(entry);
      const existing = lines.get(key);
      const direct = new Set<Region>();
      const signature = new Set<string>();
      let comparable = true;
      for (const set of rows) {
        const weight = Math.round(setExecutionWeight(entry, set) * 100) / 100;
        const execution = ExecutionIdentity.profile(entry, set);
        if (weight !== 1 || execution?.rom === "custom" || execution?.startAngle != null || execution?.endAngle != null) comparable = false;
        const flags: string[] = [];
        for (const role of reviewRoles(entry, set)) {
          const region = role.region;
          const area = areas.get(region)!;
          area.units += weight * role.weight;
          const source = { name, day, count: 1 };
          if (role.weight !== 1) {
            area.indirect++;
            addSource(area.sources, { ...source, reason: "Косвенно" });
            continue;
          }
          direct.add(region);
          area.direct++;
          if (!area.dates.includes(date)) area.dates.push(date);
          addSource(area.sources, { ...source, reason: "Напрямую" });
          const focus = positionKey(region);
          if (!positions.has(focus)) positions.set(focus, { region: focus,
            label: focus === "glutes_stretched" ? "Ягодицы" : focus === "biceps_stretch" ? "Бицепс" : area.label,
            long: 0, short: 0, neutral: 0, unknown: 0, sources: [] });
          const position = positions.get(focus)!;
          const result = reviewLength(entry, set, region);
          position[result.position]++;
          addSource(position.sources, { ...source, ...result });
          flags.push(`${region}:${result.position}`);
        }
        // Разные акценты строк, стороны и заданная пользователем геометрия не считаются взаимозаменяемыми.
        const geometry = Object.entries(execution ?? {}).filter(([k, v]) => k !== "tempo" && !(k === "rom" && v === "full"))
          .sort(([a], [b]) => a.localeCompare(b));
        signature.add(JSON.stringify([meta.family, meta.resistanceProfile, flags.sort(), geometry]));
      }
      if (existing) { existing.dates.push(date); existing.count += rows.length; continue; }
      const cue = fitCue(exercise, profile, ExecutionIdentity.profile(entry, rows[0]));
      const line: ReviewLine = { id, name, routineId: routine.id, day, index, dates: [date], count: rows.length,
        cue: cue?.text, direct: [...direct], similar: false };
      lines.set(key, line);
      if (comparable && signature.size === 1 && direct.size) {
        const token = [...signature][0];
        const group = signatures.get(token) ?? [];
        group.push(line);
        signatures.set(token, group);
      }
    }
    total += count;
    sessions.push({ day: routine.name, date, originalDate, count, locked });
  }
  const groups: ReviewGroup[] = [];
  for (const rows of signatures.values()) {
    if (rows.length < 2) continue;
    const sameSession = new Set(rows.map(r => r.routineId)).size < rows.length;
    if (!sameSession && new Set(rows.map(r => r.id)).size === 1) continue;
    for (const row of rows) row.similar = true;
    groups.push({ rows, sameSession, total: rows.reduce((sum, r) => sum + r.count, 0), regions: rows[0].direct });
  }
  groups.sort((a, b) => Number(b.sameSession) - Number(a.sameSession) || b.total - a.total);
  for (const area of areas.values()) {
    area.units = Math.round(area.units * 100) / 100;
    area.adjacent = area.dates.some((day, i) => i > 0 && daysBetween(area.dates[i - 1], day) === 1);
  }
  for (const p of positions.values()) {
    // Три подхода с одним явным акцентом и ни одного с противоположным — повод проверить, не обязательная пропорция.
    if (p.unknown || p.neutral) continue;
    if (p.long >= 3 && !p.short) p.bias = "long";
    if (p.short >= 3 && !p.long) p.bias = "short";
  }
  return { sessions, total, unknown, lines: [...lines.values()], areas: [...areas.values()], positions: [...positions.values()], groups };
}
