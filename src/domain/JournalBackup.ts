import type {
  BiologicalSex,
  DailyNutritionLog,
  DupDayType,
  FfmFormula,
  GoalMode,
  NeatLevel,
  NutritionState,
  TrainingLevel,
} from "./AdaptiveNutritionEngine";
import type { EnergyStatus } from "./DeloadEngine";
import { isCalendarDate } from "../lib/calendar";
import { BodyweightDocument } from "./BodyweightDocument";
import type { BodyweightEntry, BodyweightGoal } from "./BodyweightTracker";
import { UserPreferences, type UserPreferencesMergeResult, type UserPreferencesPayload } from "./UserPreferences";
import type { ProductData, Settings, Workout } from "../lib/types";
import { THEMES, type ThemeId } from "../lib/theme";
const VALID_SEX: readonly BiologicalSex[] = ["male", "female"];
const VALID_FFM: readonly FfmFormula[] = ["janmahasatian", "boer"];
const VALID_NEAT: readonly NeatLevel[] = ["sedentary", "light", "moderate", "active", "very_active"];
const VALID_LEVEL: readonly TrainingLevel[] = ["novice", "intermediate", "advanced"];
const VALID_GOALS: readonly GoalMode[] = ["lean_bulk", "recomp", "maintenance", "mini_cut", "cut"];
const VALID_DAY_TYPES: readonly DupDayType[] = ["legs", "push", "pull", "rest", "deload"];
const VALID_ENERGY: readonly EnergyStatus[] = ["deficit", "maintenance", "optimal_surplus", "high_surplus", "unknown"];
export type NutritionMergeResult = {
  state: NutritionState;
  added: number;
  same: number;
  conflictDates: string[];
  profileUpdated: boolean;
};
export type ProfileBackup = {
  displayName: string;
  timeZone: string;
  bodyMassKg: number | null;
};
export type WeightBackup = { entries: BodyweightEntry[]; goal: BodyweightGoal };
export class JournalBackup {
  static weights(value: unknown): WeightBackup {
    if (!value || typeof value !== "object")
      throw new Error("Не удалось прочитать вес в резервной копии");
    const v = value as Record<string, unknown>;
    if (!Array.isArray(v.entries) || v.entries.length > 10000)
      throw new Error("Проверь список взвешиваний в копии");
    const entries = v.entries.map((e) => {
      if (!e || typeof e !== "object") throw new Error("Повреждён замер веса");
      const date = (e as BodyweightEntry).date;
      return BodyweightDocument.value(`weight:${date}`, e) as BodyweightEntry;
    });
    if (new Set(entries.map((e) => e.date)).size !== entries.length)
      throw new Error("В копии повторяются даты взвешиваний");
    const goal = BodyweightDocument.value("goal", v.goal);
    if (!goal) throw new Error("В копии повреждена цель веса");
    return {
      entries: entries.sort((a, b) => a.date.localeCompare(b.date)),
      goal: goal as BodyweightGoal,
    };
  }
  static merge(
    current: BodyweightEntry[],
    incoming: BodyweightEntry[],
    replace = false,
  ) {
    const result = new Map(current.map((e) => [e.date, e]));
    const conflictDates: string[] = [];
    let added = 0,
      same = 0;
    for (const entry of incoming) {
      const existing = result.get(entry.date);
      if (!existing) {
        added++;
        result.set(entry.date, entry);
      } else if (
        existing.weightKg === entry.weightKg &&
        (existing.note ?? "") === (entry.note ?? "")
      )
        same++;
      else {
        conflictDates.push(entry.date);
        if (replace) result.set(entry.date, entry);
      }
    }
    return {
      entries: [...result.values()].sort((a, b) =>
        a.date.localeCompare(b.date),
      ),
      added,
      same,
      conflictDates,
    };
  }
  static theme(value: unknown): ThemeId | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !THEMES.some((t) => t.id === value))
      throw new Error("В копии неизвестная тема");
    return value as ThemeId;
  }
  static profile(value: unknown): ProfileBackup | undefined {
    if (value === undefined) return undefined;
    if (!value || typeof value !== "object")
      throw new Error("В копии повреждён профиль");
    const p = value as ProfileBackup;
    if (
      typeof p.displayName !== "string" ||
      !p.displayName.trim() ||
      p.displayName.length > 80 ||
      typeof p.timeZone !== "string" ||
      (p.bodyMassKg !== null &&
        (!Number.isFinite(p.bodyMassKg) ||
          p.bodyMassKg < 20 ||
          p.bodyMassKg > 500))
    )
      throw new Error("Проверь имя, часовой пояс и массу в копии");
    try {
      new Intl.DateTimeFormat("ru", { timeZone: p.timeZone });
    } catch {
      throw new Error("В копии неизвестный часовой пояс");
    }
    return {
      displayName: p.displayName.trim(),
      timeZone: p.timeZone,
      bodyMassKg: p.bodyMassKg,
    };
  }
  static nutrition(value: unknown): NutritionState | undefined {
    if (value === undefined) return undefined;
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("В копии повреждён раздел питания");
    const v = value as Record<string, unknown>;
    if (!v.profile || typeof v.profile !== "object" || Array.isArray(v.profile))
      throw new Error("В копии повреждён профиль питания");
    const p = v.profile as Record<string, unknown>;
    if (typeof p.sex !== "string" || !VALID_SEX.includes(p.sex as BiologicalSex))
      throw new Error("Проверь пол в профиле питания копии");
    const inRange = (n: unknown, min: number, max: number) =>
      typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
    if (
      !inRange(p.ageYears, 14, 100) ||
      !inRange(p.heightCm, 120, 240) ||
      !inRange(p.weightKg, 30, 300)
    )
      throw new Error("Проверь возраст, рост и вес в профиле питания копии");
    if (p.bodyFatPct !== undefined && p.bodyFatPct !== null && !inRange(p.bodyFatPct, 4, 55))
      throw new Error("Проверь процент жира в профиле питания копии");
    if (p.ffmFormula !== undefined && !VALID_FFM.includes(p.ffmFormula as FfmFormula))
      throw new Error("Проверь формулу расчёта в профиле питания копии");
    if (p.neatLevel !== undefined && !VALID_NEAT.includes(p.neatLevel as NeatLevel))
      throw new Error("Проверь уровень активности в профиле питания копии");
    if (p.weeklyTrainingSessions !== undefined && !inRange(p.weeklyTrainingSessions, 0, 14))
      throw new Error("Проверь частоту тренировок в профиле питания копии");
    if (p.trainingLevel !== undefined && !VALID_LEVEL.includes(p.trainingLevel as TrainingLevel))
      throw new Error("Проверь уровень подготовки в профиле питания копии");
    if (typeof v.goalMode !== "string" || !VALID_GOALS.includes(v.goalMode as GoalMode))
      throw new Error("Проверь цель питания в копии");
    if (typeof v.phaseStartedDate !== "string" || !isCalendarDate(v.phaseStartedDate))
      throw new Error("Проверь дату начала фазы питания в копии");
    if (
      v.creatineStartDate !== undefined &&
      v.creatineStartDate !== null &&
      (typeof v.creatineStartDate !== "string" || !isCalendarDate(v.creatineStartDate))
    )
      throw new Error("Проверь дату начала креатина в копии");
    if (
      v.creatineStopDate !== undefined &&
      v.creatineStopDate !== null &&
      (typeof v.creatineStopDate !== "string" || !isCalendarDate(v.creatineStopDate))
    )
      throw new Error("Проверь дату отмены креатина в копии");
    if (v.currentTargetKcal !== undefined && v.currentTargetKcal !== null && !inRange(v.currentTargetKcal, 1000, 7000))
      throw new Error("Проверь целевую калорийность в копии");
    if (v.lastEnergyStatus !== undefined && !VALID_ENERGY.includes(v.lastEnergyStatus as EnergyStatus))
      throw new Error("Проверь статус энергии в копии");
    if (!Array.isArray(v.logs) || v.logs.length > 3660)
      throw new Error("Проверь список записей питания в копии");
    const byDate = new Map<string, DailyNutritionLog>();
    for (const rawLog of v.logs) {
      if (!rawLog || typeof rawLog !== "object" || Array.isArray(rawLog))
        throw new Error("Повреждена запись дневника питания в копии");
      const l = rawLog as Record<string, unknown>;
      if (typeof l.date !== "string" || !isCalendarDate(l.date))
        throw new Error("Проверь дату записи питания в копии");
      if (byDate.has(l.date))
        throw new Error("В копии повторяются даты дневника питания");
      if (!inRange(l.caloriesKcal, 0, 15000))
        throw new Error("Проверь калории в дневнике питания копии");
      const optMacro = (val: unknown) =>
        val === undefined || val === null ? undefined : inRange(val, 0, 3000) ? Math.round(val as number) : null;
      const proteinG = optMacro(l.proteinG);
      const fatG = optMacro(l.fatG);
      const carbsG = optMacro(l.carbsG);
      if (proteinG === null || fatG === null || carbsG === null)
        throw new Error("Проверь макросы в дневнике питания копии");
      if (l.dayType !== undefined && !VALID_DAY_TYPES.includes(l.dayType as DupDayType))
        throw new Error("Проверь тип дня питания в копии");
      const partialLog = Boolean(l.partialLog);
      byDate.set(l.date, {
        date: l.date,
        caloriesKcal: Math.round(l.caloriesKcal as number),
        ...(proteinG !== undefined ? { proteinG } : {}),
        ...(fatG !== undefined ? { fatG } : {}),
        ...(carbsG !== undefined ? { carbsG } : {}),
        dayType: (l.dayType as DupDayType | undefined) ?? "push",
        partialLog,
        ...(!partialLog && l.dayClosed ? { dayClosed: true } : {}),
      });
    }
    return {
      profile: {
        sex: p.sex as BiologicalSex,
        ageYears: Math.round(p.ageYears as number),
        heightCm: Math.round((p.heightCm as number) * 10) / 10,
        weightKg: Math.round((p.weightKg as number) * 10) / 10,
        bodyFatPct:
          p.bodyFatPct === null || p.bodyFatPct === undefined
            ? null
            : Math.round((p.bodyFatPct as number) * 10) / 10,
        ffmFormula: (p.ffmFormula as FfmFormula | undefined) ?? "janmahasatian",
        neatLevel: (p.neatLevel as NeatLevel | undefined) ?? "moderate",
        weeklyTrainingSessions:
          p.weeklyTrainingSessions === undefined
            ? 5.25
            : Math.round((p.weeklyTrainingSessions as number) * 100) / 100,
        trainingLevel: (p.trainingLevel as TrainingLevel | undefined) ?? "intermediate",
        longLevers: Boolean(p.longLevers),
      },
      goalMode: v.goalMode as GoalMode,
      phaseStartedDate: v.phaseStartedDate,
      creatineStartDate: (v.creatineStartDate as string | null | undefined) ?? null,
      ...(typeof v.creatineStopDate === "string" ? { creatineStopDate: v.creatineStopDate } : {}),
      carbCyclingEnabled: v.carbCyclingEnabled !== false,
      currentTargetKcal:
        v.currentTargetKcal === null || v.currentTargetKcal === undefined
          ? null
          : Math.round(v.currentTargetKcal as number),
      lastEnergyStatus: (v.lastEnergyStatus as EnergyStatus | undefined) ?? "unknown",
      logs: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    };
  }
  static mergeNutrition(
    current: NutritionState | null,
    incoming: NutritionState,
    replace = false,
  ): NutritionMergeResult {
    const base = current && !replace ? current : incoming;
    const profileUpdated =
      current === null ||
      (replace && JSON.stringify({ ...current, logs: [] }) !== JSON.stringify({ ...incoming, logs: [] }));
    const result = new Map((current?.logs ?? []).map((l) => [l.date, l]));
    const conflictDates: string[] = [];
    let added = 0;
    let same = 0;
    for (const log of incoming.logs) {
      const existing = result.get(log.date);
      if (!existing) {
        added++;
        result.set(log.date, log);
      } else if (
        existing.caloriesKcal === log.caloriesKcal &&
        (existing.proteinG ?? null) === (log.proteinG ?? null) &&
        (existing.fatG ?? null) === (log.fatG ?? null) &&
        (existing.carbsG ?? null) === (log.carbsG ?? null) &&
        (existing.dayType ?? "push") === (log.dayType ?? "push") &&
        Boolean(existing.partialLog) === Boolean(log.partialLog) &&
        Boolean(existing.dayClosed && !existing.partialLog) === Boolean(log.dayClosed && !log.partialLog)
      ) {
        same++;
      } else {
        conflictDates.push(log.date);
        if (replace) result.set(log.date, log);
      }
    }
    return {
      state: {
        profile: base.profile,
        goalMode: base.goalMode,
        phaseStartedDate: base.phaseStartedDate,
        creatineStartDate: base.creatineStartDate,
        ...(base.creatineStopDate ? { creatineStopDate: base.creatineStopDate } : {}),
        carbCyclingEnabled: base.carbCyclingEnabled,
        currentTargetKcal: base.currentTargetKcal,
        lastEnergyStatus: base.lastEnergyStatus,
        logs: [...result.values()].sort((a, b) => a.date.localeCompare(b.date)),
      },
      added,
      same,
      conflictDates,
      profileUpdated,
    };
  }
  static preferences(value: unknown): UserPreferencesPayload | undefined {
    if (value === undefined) return undefined;
    return UserPreferences.normalize(value);
  }
  static mergePreferences(
    current: UserPreferencesPayload,
    incoming: UserPreferencesPayload,
    replace = false,
  ): UserPreferencesMergeResult {
    return UserPreferences.merge(current, incoming, replace);
  }
  static create(
    workouts: Workout[],
    settings: Settings,
    product: ProductData,
    weights: WeightBackup,
    theme: ThemeId,
    profile?: ProfileBackup,
    nutrition?: NutritionState,
    preferences?: UserPreferencesPayload,
  ) {
    return {
      format: "tyaga-backup",
      version: 5,
      analysisVersion: 2,
      e1rmFormulaVersion: "anchored-exp-1",
      exportedAt: new Date().toISOString(),
      workouts,
      settings,
      machines: product.machines ?? [],
      routines: product.routines,
      customExercises: product.customExercises,
      favorites: product.favorites,
      bodyweight: weights,
      theme,
      profile,
      ...(nutrition ? { nutrition } : {}),
      ...(preferences ? { preferences } : {}),
    };
  }
}
