import { isCalendarDate, localDate } from "../lib/calendar";
import { JOINT_ZONES, type JointZone, type PainSeverity } from "./BiomechanicsCatalogV3";
import { BiomechanicsProfileStore } from "./BiomechanicsProfile";
import { BodyMeasurementsStore, type BodyMeasurementEntry } from "./BodyMeasurements";
import { DELOAD_PRESETS, type DeloadMode } from "./DeloadEngine";
import { DeloadPlan, type DeloadPlanRecord } from "./DeloadPlan";
import { ExerciseNotesStore } from "./ExerciseNotesStore";
import { GymInventoryStore, type GymInventory } from "./GymInventory";
import { JointPainStore, type JointPainLog } from "./JointGuardEngine";
import { normalizeLeverMeasurements, type LeverMeasurements } from "./LeverMeasurements";
import { SeriesGoals, type SeriesGoal } from "./SeriesGoals";
import type { BiologicalSex } from "./StrengthForecast";
import type { BigLiftId } from "./StrengthTotal";
import {
  ExerciseAvoidStore,
  type AvoidedExercise,
  type AvoidReason,
} from "./SubstitutionPolicy";
import {
  ALL_WEEKDAYS,
  SupplementsStore,
  type SupplementCategory,
  type SupplementTiming,
  type SupplementsState,
  type UserSupplement,
} from "./Supplements";

const SEX_STORAGE_KEY = "tyaga-dots-sex-v1";
const TARGETS_STORAGE_KEY = "tyaga-lift-targets-v1";
const LIFT_IDS: readonly BigLiftId[] = ["squat", "bench", "deadlift", "ohp"];
const VALID_CATEGORIES: readonly SupplementCategory[] = ["base", "protein", "vitamins", "performance"];
const VALID_AVOID_REASONS: readonly AvoidReason[] = ["pain", "equipment", "dislike", "other"];
const VALID_JOINT_ZONES: readonly JointZone[] = JOINT_ZONES;
const VALID_TIMINGS: readonly SupplementTiming[] = [
  "morning",
  "pre_workout",
  "intra_workout",
  "post_workout",
  "evening",
  "anytime",
];
const MAX_NOTES = 500;
const MAX_STACK = 100;

export interface UserPreferencesPayload {
  gymInventory: GymInventory;
  exerciseNotes: Record<string, string>;
  supplements: SupplementsState;
  dotsSex: BiologicalSex;
  liftTargets: Partial<Record<BigLiftId, number>>;
  seriesGoals?: SeriesGoal[];
  longLevers: boolean;
  biacromialCm: number | null;
  /** Пропуск — старый формат или ещё не измеряли; null — явная очистка. */
  leverMeasurements?: LeverMeasurements | null;
  avoidExercises: AvoidedExercise[];
  jointPainLogs: JointPainLog[];
  deloadPlan: DeloadPlanRecord | null;
  bodyMeasurements: BodyMeasurementEntry[];
}

export interface UserPreferencesMergeResult {
  merged: UserPreferencesPayload;
  notesAdded: number;
  supplementsAdded: number;
  settingsChanged: boolean;
  conflicts: number;
}

type StorageLike = Pick<Storage, "getItem" | "setItem"> & { removeItem?: (key: string) => void };

function defaultStorage(): StorageLike | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

function normalizeSupplement(raw: unknown): UserSupplement | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.id !== "string" || !item.id.trim()) return null;
  if (typeof item.name !== "string" || !item.name.trim()) return null;
  if (typeof item.dose !== "string") return null;

  const category: SupplementCategory = VALID_CATEGORIES.includes(item.category as SupplementCategory)
    ? (item.category as SupplementCategory)
    : "base";
  const timing: SupplementTiming = VALID_TIMINGS.includes(item.timing as SupplementTiming)
    ? (item.timing as SupplementTiming)
    : "morning";
  const parts = SupplementsStore.getDoseParts({
    dose: item.dose,
    doseAmount: typeof item.doseAmount === "number" ? item.doseAmount : undefined,
    doseUnit: item.doseUnit as UserSupplement["doseUnit"],
  });
  const days = Array.isArray(item.days)
    ? [...new Set(item.days.filter((d): d is number => typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 6))].sort()
    : undefined;
  const reminderTime =
    typeof item.reminderTime === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(item.reminderTime.trim())
      ? item.reminderTime.trim()
      : undefined;

  return {
    id: item.id.trim().slice(0, 80),
    ...(typeof item.catalogId === "string" && item.catalogId.trim()
      ? { catalogId: item.catalogId.trim().slice(0, 80) }
      : {}),
    name: item.name.trim().slice(0, 120),
    category,
    dose: SupplementsStore.formatDose(parts.amount, parts.unit),
    doseAmount: parts.amount,
    doseUnit: parts.unit,
    timing,
    ...(days && days.length > 0 && days.length < ALL_WEEKDAYS.length ? { days } : {}),
    ...(reminderTime ? { reminderTime } : {}),
    ...(typeof item.note === "string" && item.note.trim() ? { note: item.note.trim().slice(0, 300) } : {}),
    accent: typeof item.accent === "string" && item.accent.trim() ? item.accent.trim().slice(0, 32) : "#10b981",
    createdAt:
      typeof item.createdAt === "string" && item.createdAt.trim()
        ? item.createdAt.trim().slice(0, 40)
        : "2026-01-01T00:00:00.000Z",
  };
}

/**
 * Deep module owning account-scoped gym preferences: bar/plate inventory,
 * exercise cues, supplements stack/logs, DOTS sex/targets, and biomechanics lever flag.
 */
export class UserPreferences {
  static normalize(input: unknown): UserPreferencesPayload {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("В данных повреждён блок настроек зала");
    }
    const v = input as Record<string, unknown>;
    const rawInv = v.gymInventory && typeof v.gymInventory === "object" && !Array.isArray(v.gymInventory)
      ? (v.gymInventory as Record<string, unknown>)
      : {};
    const gymInventory = GymInventoryStore.normalize(rawInv);

    const exerciseNotes: Record<string, string> = {};
    if (v.exerciseNotes && typeof v.exerciseNotes === "object" && !Array.isArray(v.exerciseNotes)) {
      for (const [k, rawNote] of Object.entries(v.exerciseNotes).slice(0, MAX_NOTES)) {
        if (typeof k === "string" && k.trim() && typeof rawNote === "string" && rawNote.trim()) {
          exerciseNotes[k.trim().slice(0, 120)] = rawNote.trim().slice(0, 300);
        }
      }
    }

    const rawSup = v.supplements && typeof v.supplements === "object" && !Array.isArray(v.supplements)
      ? (v.supplements as Record<string, unknown>)
      : {};
    const stack: UserSupplement[] = Array.isArray(rawSup.stack)
      ? rawSup.stack
          .slice(0, MAX_STACK)
          .map(normalizeSupplement)
          .filter((s): s is UserSupplement => s !== null)
      : [];
    const logs: Record<string, string[]> = {};
    if (rawSup.logs && typeof rawSup.logs === "object" && !Array.isArray(rawSup.logs)) {
      const dates = Object.keys(rawSup.logs).filter(isCalendarDate).sort().slice(-120);
      for (const date of dates) {
        const rawIds = (rawSup.logs as Record<string, unknown>)[date];
        if (Array.isArray(rawIds)) {
          const clean = [...new Set(rawIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0))];
          if (clean.length) logs[date] = clean;
        }
      }
    }

    const dotsSex: BiologicalSex = v.dotsSex === "female" ? "female" : "male";
    const liftTargets: Partial<Record<BigLiftId, number>> = {};
    if (v.liftTargets && typeof v.liftTargets === "object" && !Array.isArray(v.liftTargets)) {
      for (const id of LIFT_IDS) {
        const val = (v.liftTargets as Record<string, unknown>)[id];
        if (typeof val === "number" && Number.isFinite(val) && val >= 20 && val <= 500) {
          liftTargets[id] = Math.round(val * 2) / 2;
        }
      }
    }

    const rawBiacromial =
      typeof v.biacromialCm === "number"
        ? v.biacromialCm
        : typeof v.biacromialCm === "string"
          ? Number(v.biacromialCm.replace(",", "."))
          : NaN;
    const biacromialCm =
      Number.isFinite(rawBiacromial) && rawBiacromial >= 30 && rawBiacromial <= 60
        ? Math.round(rawBiacromial * 10) / 10
        : null;

    const avoidById = new Map<string, AvoidedExercise>();
    if (Array.isArray(v.avoidExercises)) {
      for (const rawAvoid of v.avoidExercises.slice(-60)) {
        if (!rawAvoid || typeof rawAvoid !== "object" || Array.isArray(rawAvoid)) continue;
        const a = rawAvoid as Record<string, unknown>;
        if (typeof a.exerciseId !== "string" || !a.exerciseId.trim()) continue;
        if (typeof a.reason !== "string" || !VALID_AVOID_REASONS.includes(a.reason as AvoidReason)) continue;
        const id = a.exerciseId.trim().slice(0, 120);
        avoidById.set(id, {
          exerciseId: id,
          reason: a.reason as AvoidReason,
          addedAt: typeof a.addedAt === "string" && isCalendarDate(a.addedAt) ? a.addedAt : localDate(),
          ...(typeof a.note === "string" && a.note.trim() ? { note: a.note.trim().slice(0, 140) } : {}),
        });
      }
    }

    const jointPainLogs: JointPainLog[] = [];
    if (Array.isArray(v.jointPainLogs)) {
      for (const rawPain of v.jointPainLogs.slice(-60)) {
        if (!rawPain || typeof rawPain !== "object" || Array.isArray(rawPain)) continue;
        const p = rawPain as Record<string, unknown>;
        if (typeof p.zone !== "string" || !VALID_JOINT_ZONES.includes(p.zone as JointZone)) continue;
        if (p.severity !== 0 && p.severity !== 1 && p.severity !== 2 && p.severity !== 3) continue;
        if (typeof p.timestamp !== "number" || !Number.isFinite(p.timestamp) || p.timestamp < 0) continue;
        jointPainLogs.push({
          zone: p.zone as JointZone,
          severity: p.severity as PainSeverity,
          timestamp: Math.round(p.timestamp),
          ...(p.isAcuteNightOrRadiating === true ? { isAcuteNightOrRadiating: true } : {}),
          ...(typeof p.exerciseId === "string" && p.exerciseId.trim()
            ? { exerciseId: p.exerciseId.trim().slice(0, 120) }
            : {}),
        });
      }
    }

    let deloadPlan: DeloadPlanRecord | null = null;
    if (v.deloadPlan && typeof v.deloadPlan === "object" && !Array.isArray(v.deloadPlan)) {
      const d = v.deloadPlan as Record<string, unknown>;
      if (
        typeof d.mode === "string" &&
        d.mode in DELOAD_PRESETS &&
        typeof d.from === "string" &&
        isCalendarDate(d.from) &&
        typeof d.until === "string" &&
        isCalendarDate(d.until)
      ) {
        const programs = Array.isArray(d.programs)
          ? d.programs.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 40)
          : [];
        const rawSets = d.sets && typeof d.sets === "object" && !Array.isArray(d.sets)
          ? (d.sets as Record<string, unknown>)
          : null;
        const sets =
          rawSets &&
          typeof rawSets.before === "number" &&
          Number.isFinite(rawSets.before) &&
          typeof rawSets.after === "number" &&
          Number.isFinite(rawSets.after)
            ? { before: Math.max(0, Math.round(rawSets.before)), after: Math.max(0, Math.round(rawSets.after)) }
            : undefined;
        deloadPlan = {
          mode: d.mode as DeloadMode,
          from: d.from,
          until: d.until,
          programs,
          ...(sets ? { sets } : {}),
        };
      }
    }

    const leverMeasurements = v.leverMeasurements === null ? null : normalizeLeverMeasurements(v.leverMeasurements);
    const bodyMeasurements = BodyMeasurementsStore.normalizeList(v.bodyMeasurements);

    return {
      gymInventory,
      exerciseNotes,
      supplements: { version: 1, stack, logs },
      dotsSex,
      liftTargets,
      ...(Array.isArray(v.seriesGoals) ? { seriesGoals: SeriesGoals.normalize(v.seriesGoals) } : {}),
      longLevers: v.longLevers === true,
      biacromialCm,
      ...(leverMeasurements !== undefined ? { leverMeasurements } : {}),
      avoidExercises: [...avoidById.values()],
      jointPainLogs,
      deloadPlan,
      bodyMeasurements,
    };
  }

  static readLocal(accountId: string, storage: StorageLike | null = defaultStorage()): UserPreferencesPayload {
    const gymInventory = GymInventoryStore.read(accountId, storage);
    const exerciseNotes = ExerciseNotesStore.readAll(accountId, storage);
    const supplements = SupplementsStore.load(accountId, storage);
    const bio = BiomechanicsProfileStore.read(storage, accountId);
    const avoidExercises = new ExerciseAvoidStore(accountId, () => storage).read();
    const jointPainLogs = JointPainStore.read(storage, Date.now(), accountId);
    const deloadPlan = new DeloadPlan(() => storage, accountId).read(localDate());
    const bodyMeasurements = BodyMeasurementsStore.read(accountId, storage);

    let dotsSex: BiologicalSex = "male";
    const liftTargets: Partial<Record<BigLiftId, number>> = {};
    if (storage) {
      try {
        const rawSex = storage.getItem(`${SEX_STORAGE_KEY}:${accountId}`) ?? storage.getItem(SEX_STORAGE_KEY);
        if (rawSex === "female") dotsSex = "female";
      } catch {
        // ignore storage errors
      }
      try {
        const rawTargets =
          storage.getItem(`${TARGETS_STORAGE_KEY}:${accountId}`) ?? storage.getItem(TARGETS_STORAGE_KEY);
        if (rawTargets) {
          const parsed = JSON.parse(rawTargets) as Record<string, unknown>;
          for (const id of LIFT_IDS) {
            const val = parsed?.[id];
            if (typeof val === "number" && Number.isFinite(val) && val >= 20 && val <= 500) {
              liftTargets[id] = val;
            }
          }
        }
      } catch {
        // ignore storage errors
      }
    }

    return this.normalize({
      gymInventory,
      exerciseNotes,
      supplements,
      dotsSex,
      liftTargets,
      seriesGoals: SeriesGoals.read(accountId, storage),
      longLevers: bio.longLevers,
      biacromialCm: bio.biacromialCm,
      leverMeasurements: bio.measurements ?? (BiomechanicsProfileStore.measurementsCleared(storage, accountId) ? null : undefined),
      avoidExercises,
      jointPainLogs,
      deloadPlan,
      bodyMeasurements,
    });
  }

  static writeLocal(accountId: string, prefs: UserPreferencesPayload, storage: StorageLike | null = defaultStorage()): void {
    const clean = this.normalize(prefs);
    GymInventoryStore.save(clean.gymInventory, accountId, storage);
    ExerciseNotesStore.writeAll(clean.exerciseNotes, accountId, storage);
    SupplementsStore.save(accountId, clean.supplements, storage);
    BiomechanicsProfileStore.save(
      {
        ...(clean.leverMeasurements !== undefined && { measurements: clean.leverMeasurements ?? undefined }),
        longLevers: clean.longLevers,
        biacromialCm: clean.biacromialCm,
      },
      storage,
      accountId,
    );
    new ExerciseAvoidStore(accountId, () => storage).writeAll(clean.avoidExercises);
    JointPainStore.save(clean.jointPainLogs, storage, accountId);
    new DeloadPlan(() => storage, accountId).writeRecord(clean.deloadPlan);
    BodyMeasurementsStore.save(accountId, clean.bodyMeasurements, storage);
    if (storage) {
      try {
        storage.setItem(`${SEX_STORAGE_KEY}:${accountId}`, clean.dotsSex);
        storage.setItem(`${TARGETS_STORAGE_KEY}:${accountId}`, JSON.stringify(clean.liftTargets));
        if (clean.seriesGoals !== undefined) storage.setItem(SeriesGoals.key(accountId), JSON.stringify(clean.seriesGoals));
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("tyaga:preferences-change"));
        }
      } catch {
        // ignore storage errors
      }
    }
  }

  static merge(
    current: UserPreferencesPayload,
    incoming: UserPreferencesPayload,
    replace = false,
  ): UserPreferencesMergeResult {
    const cur = this.normalize(current);
    const inc = this.normalize(incoming);
    let notesAdded = 0;
    let supplementsAdded = 0;
    let settingsChanged = false;
    let conflicts = 0;

    const mergedNotes: Record<string, string> = { ...cur.exerciseNotes };
    for (const [k, val] of Object.entries(inc.exerciseNotes)) {
      if (!(k in mergedNotes)) {
        mergedNotes[k] = val;
        notesAdded++;
      } else if (mergedNotes[k] !== val) {
        conflicts++;
        if (replace) {
          mergedNotes[k] = val;
          settingsChanged = true;
        }
      }
    }

    const mergedStack = [...cur.supplements.stack];
    for (const item of inc.supplements.stack) {
      const idx = mergedStack.findIndex(
        (s) => s.id === item.id || (item.catalogId && s.catalogId === item.catalogId),
      );
      if (idx === -1) {
        mergedStack.push(item);
        supplementsAdded++;
      } else if (JSON.stringify(mergedStack[idx]) !== JSON.stringify(item)) {
        conflicts++;
        if (replace) {
          mergedStack[idx] = item;
          settingsChanged = true;
        }
      }
    }

    const allDates = new Set([
      ...Object.keys(cur.supplements.logs),
      ...Object.keys(inc.supplements.logs),
    ]);
    const mergedLogs: Record<string, string[]> = {};
    for (const d of [...allDates].sort().slice(-120)) {
      const combined = [
        ...new Set([
          ...(cur.supplements.logs[d] ?? []),
          ...(inc.supplements.logs[d] ?? []),
        ]),
      ];
      if (combined.length) {
        mergedLogs[d] = combined;
        if (combined.length > (cur.supplements.logs[d]?.length ?? 0)) settingsChanged = true;
      }
    }

    const mergedTargets: Partial<Record<BigLiftId, number>> = { ...cur.liftTargets };
    for (const id of LIFT_IDS) {
      const incVal = inc.liftTargets[id];
      if (incVal === undefined) continue;
      if (mergedTargets[id] === undefined) {
        mergedTargets[id] = incVal;
        settingsChanged = true;
      } else if (mergedTargets[id] !== incVal) {
        conflicts++;
        if (replace) {
          mergedTargets[id] = incVal;
          settingsChanged = true;
        }
      }
    }

    const goals = new Map(cur.seriesGoals?.map(goal => [goal.context, goal]));
    for (const goal of inc.seriesGoals ?? []) {
      const existing = goals.get(goal.context);
      if (existing) {
        if (existing.load === goal.load && existing.count === goal.count && existing.reps === goal.reps) continue;
        conflicts++;
        if (!replace) continue;
      }
      goals.set(goal.context, goal);
      settingsChanged = true;
    }

    let gymInventory = cur.gymInventory;
    if (
      cur.gymInventory.barWeightKg !== inc.gymInventory.barWeightKg ||
      cur.gymInventory.minPlateKg !== inc.gymInventory.minPlateKg
    ) {
      conflicts++;
      if (replace) {
        gymInventory = inc.gymInventory;
        settingsChanged = true;
      }
    }

    let dotsSex = cur.dotsSex;
    if (cur.dotsSex !== inc.dotsSex) {
      conflicts++;
      if (replace) {
        dotsSex = inc.dotsSex;
        settingsChanged = true;
      }
    }

    let longLevers = cur.longLevers;
    if (cur.longLevers !== inc.longLevers) {
      conflicts++;
      if (replace) {
        longLevers = inc.longLevers;
        settingsChanged = true;
      }
    }

    let biacromialCm = cur.biacromialCm;
    if (biacromialCm === null && inc.biacromialCm !== null) {
      biacromialCm = inc.biacromialCm;
      settingsChanged = true;
    } else if (biacromialCm !== null && inc.biacromialCm !== null && biacromialCm !== inc.biacromialCm) {
      conflicts++;
      if (replace) {
        biacromialCm = inc.biacromialCm;
        settingsChanged = true;
      }
    }

    let leverMeasurements = cur.leverMeasurements;
    const incomingMeasurements = inc.leverMeasurements;
    if (leverMeasurements && incomingMeasurements) {
      for (const key of Object.keys(incomingMeasurements) as (keyof LeverMeasurements)[]) {
        if (leverMeasurements[key] === incomingMeasurements[key]) continue;
        if (leverMeasurements[key] !== undefined) {
          conflicts++;
          if (!replace) continue;
        }
        leverMeasurements[key] = incomingMeasurements[key];
        settingsChanged = true;
      }
    } else if (incomingMeasurements !== undefined && incomingMeasurements !== leverMeasurements) {
      // Явная очистка и восстановление поверх неё — такой же конфликт, как два разных замера.
      if (leverMeasurements !== undefined) conflicts++;
      if (leverMeasurements === undefined || replace) {
        leverMeasurements = incomingMeasurements;
        settingsChanged = true;
      }
    }

    const avoidMap = new Map(cur.avoidExercises.map((a) => [a.exerciseId, a]));
    for (const item of inc.avoidExercises) {
      const existing = avoidMap.get(item.exerciseId);
      if (!existing) {
        avoidMap.set(item.exerciseId, item);
        settingsChanged = true;
      } else if (existing.reason !== item.reason || (existing.note ?? "") !== (item.note ?? "")) {
        conflicts++;
        if (replace) {
          avoidMap.set(item.exerciseId, item);
          settingsChanged = true;
        }
      }
    }

    const painMap = new Map(cur.jointPainLogs.map((p) => [`${p.zone}:${p.timestamp}`, p]));
    for (const item of inc.jointPainLogs) {
      const k = `${item.zone}:${item.timestamp}`;
      if (!painMap.has(k)) {
        painMap.set(k, item);
        settingsChanged = true;
      }
    }

    let deloadPlan = cur.deloadPlan;
    if (!deloadPlan && inc.deloadPlan) {
      deloadPlan = inc.deloadPlan;
      settingsChanged = true;
    } else if (deloadPlan && inc.deloadPlan && JSON.stringify(deloadPlan) !== JSON.stringify(inc.deloadPlan)) {
      conflicts++;
      if (replace) {
        deloadPlan = inc.deloadPlan;
        settingsChanged = true;
      }
    }

    const measMap = new Map(cur.bodyMeasurements.map((m) => [m.date, m]));
    for (const item of inc.bodyMeasurements) {
      const existing = measMap.get(item.date);
      if (!existing) {
        measMap.set(item.date, item);
        settingsChanged = true;
      } else if (JSON.stringify(existing) !== JSON.stringify(item)) {
        conflicts++;
        if (replace) {
          measMap.set(item.date, item);
          settingsChanged = true;
        }
      }
    }

    return {
      merged: {
        gymInventory,
        exerciseNotes: mergedNotes,
        supplements: { version: 1, stack: mergedStack, logs: mergedLogs },
        dotsSex,
        liftTargets: mergedTargets,
        ...(cur.seriesGoals || inc.seriesGoals ? { seriesGoals: SeriesGoals.normalize([...goals.values()]) } : {}),
        longLevers,
        biacromialCm,
        ...(leverMeasurements !== undefined ? { leverMeasurements } : {}),
        avoidExercises: [...avoidMap.values()].slice(-60),
        jointPainLogs: [...painMap.values()].sort((a, b) => a.timestamp - b.timestamp).slice(-60),
        deloadPlan,
        bodyMeasurements: BodyMeasurementsStore.normalizeList([...measMap.values()]),
      },
      notesAdded,
      supplementsAdded,
      settingsChanged,
      conflicts,
    };
  }
}
