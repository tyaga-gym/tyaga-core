// ============================================================================
// TYAGA — NutritionAggregation (Correlated Error Model, Day Status & DUP Day)
// Zero-deps deterministic aggregator shared by tyaga-api, Telegram bot & PWA:
//   - 1-factor intra-day correlated error: V_rand + S_corr^2 (PSD guaranteed)
//   - hasMergeAmbiguity guard (never silently double-counts manual + item entries)
//   - 5-state day_status machine (open / closed_explicit / closed_auto / incomplete_*)
//   - Weighted training-day classifier (legs / pull / push / rest / deload)
//   - IANA timezone log_date resolver with 00:00–03:59 physiological-day rule
// ============================================================================

import { addCalendarDays } from "../lib/calendar";
import { exerciseForEntry } from "../lib/catalog";
import type { Routine, Workout } from "../lib/types";
import type { DupDayType } from "./AdaptiveNutritionEngine";
import type {
  DailyNutritionAggregate,
  DayCompletionStatus,
  FoodEntry,
  MacroProfile,
} from "./NutritionVerifier";

const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

const PHOTO_SOURCES = new Set(["photo_plate", "llm_fallback_est"]);
const WEIGHED_SOURCES = new Set(["verified_barcode", "weighed_db", "label_ocr"]);

export interface RecomputeAggregateOptions {
  trainingDayType?: DupDayType;
  dayStatus?: DayCompletionStatus;
  revision?: number;
  updatedAtMs?: number;
  /** Explicit resolution for legacy_manual_total + item coexistence. */
  mergeResolution?: "keep_manual" | "add_items";
}

/**
 * Recomputes daily nutrition totals and 1-factor correlated error terms:
 *   varRandDay   = sum_i (1 - rho_i) * sigma_i^2
 *   sdCorrDay    = sum_i sqrt(rho_i) * sigma_i
 *   sigmaKcalDay = sqrt(varRandDay + sdCorrDay^2)
 */
export function recomputeDailyNutritionAggregate(
  userId: string,
  logDate: string,
  entries: readonly FoodEntry[],
  options: RecomputeAggregateOptions = {},
): DailyNutritionAggregate {
  const active = entries.filter(
    (e) => e.userId === userId && e.logDate === logDate && e.deletedAtMs === null,
  );
  const manualEntries = active.filter((e) => e.entryKind === "legacy_manual_total");
  const itemEntries = active.filter((e) => e.entryKind !== "legacy_manual_total");

  const hasManual = manualEntries.length > 0;
  const hasItems = itemEntries.length > 0;
  const hasMergeAmbiguity = hasManual && hasItems && !options.mergeResolution;

  let chosen: readonly FoodEntry[] = active;
  let entryMode: DailyNutritionAggregate["entryMode"] = "entries";

  if (hasManual && !hasItems) {
    chosen = manualEntries;
    entryMode = "manual_override";
  } else if (hasManual && hasItems) {
    if (options.mergeResolution === "add_items") {
      chosen = active;
      entryMode = "hybrid_legacy";
    } else {
      // Safe default: never silently double-count until user confirms
      chosen = manualEntries;
      entryMode = "hybrid_legacy";
    }
  }

  const totals: MacroProfile = {
    kcal: 0,
    proteinG: 0,
    fatG: 0,
    carbsG: 0,
    fiberG: 0,
    polyolsG: 0,
    alcoholG: 0,
  };
  let varRandDay = 0;
  let sdCorrDay = 0;
  let confWeightedNum = 0;
  let photoKcal = 0;
  let weighedKcal = 0;
  let latestUpdated = options.updatedAtMs ?? 0;

  for (const e of chosen) {
    totals.kcal += e.macros.kcal;
    totals.proteinG += e.macros.proteinG;
    totals.fatG += e.macros.fatG;
    totals.carbsG += e.macros.carbsG;
    totals.fiberG += e.macros.fiberG || 0;
    totals.polyolsG += e.macros.polyolsG || 0;
    totals.alcoholG += e.macros.alcoholG || 0;

    const rho = Math.max(0, Math.min(1, e.rhoIntra));
    const effectiveSigma =
      e.sourceCvOverride !== undefined && e.sourceCvOverride !== null && Number.isFinite(e.sourceCvOverride) && e.sourceCvOverride > 0
        ? e.macros.kcal * Math.min(0.35, Math.max(0.03, e.sourceCvOverride))
        : e.sigmaKcal;
    const sigma = Math.max(0, effectiveSigma);
    varRandDay += (1 - rho) * sigma * sigma;
    sdCorrDay += Math.sqrt(rho) * sigma;

    confWeightedNum += e.macros.kcal * Math.max(0, Math.min(1, e.confidence));
    if (PHOTO_SOURCES.has(e.sourceType)) photoKcal += e.macros.kcal;
    if (WEIGHED_SOURCES.has(e.sourceType)) weighedKcal += e.macros.kcal;
    if (e.updatedAtMs > latestUpdated) latestUpdated = e.updatedAtMs;
  }

  const sigmaKcalDay = Math.sqrt(varRandDay + sdCorrDay * sdCorrDay);
  const totalKcal = totals.kcal;
  const weightedConfidence = totalKcal > 0 ? confWeightedNum / totalKcal : 0;
  const photoKcalShare = totalKcal > 0 ? photoKcal / totalKcal : 0;
  const weighedKcalShare = totalKcal > 0 ? weighedKcal / totalKcal : 0;

  return {
    userId,
    logDate,
    entryMode,
    totals: {
      kcal: round1(totals.kcal),
      proteinG: round1(totals.proteinG),
      fatG: round1(totals.fatG),
      carbsG: round1(totals.carbsG),
      fiberG: round1(totals.fiberG),
      polyolsG: round1(totals.polyolsG),
      alcoholG: round1(totals.alcoholG),
    },
    entriesCount: itemEntries.length,
    dayStatus: options.dayStatus ?? "open",
    trainingDayType: options.trainingDayType ?? "push",
    varRandDay: round2(varRandDay),
    sdCorrDay: round2(sdCorrDay),
    sigmaKcalDay: round1(sigmaKcalDay),
    weightedConfidence: round2(weightedConfidence),
    photoKcalShare: round3(photoKcalShare),
    weighedKcalShare: round3(weighedKcalShare),
    hasMergeAmbiguity,
    revision: options.revision ?? 1,
    updatedAtMs: latestUpdated,
    deletedAtMs: active.length === 0 ? (options.updatedAtMs ?? null) : null,
  };
}

/** Minimum plausible full-day calories before auto-closing at 03:30 local time. */
export function computePlausibleMinKcal(
  bmrKcal: number,
  targetKcal: number | null | undefined,
): number {
  const fromBmr = Number.isFinite(bmrKcal) && bmrKcal > 0 ? 0.55 * bmrKcal : 800;
  const fromTarget =
    targetKcal !== undefined && targetKcal !== null && Number.isFinite(targetKcal) && targetKcal > 0
      ? 0.45 * targetKcal
      : 800;
  return Math.round(Math.max(800, fromBmr, fromTarget));
}

/**
 * 5-state day completion automaton (spec §5.3).
 * Prevents forgotten dinners (e.g. 1150 kcal from breakfast+lunch) from poisoning Kalman TDEE.
 */
export function evaluateDayCompletionStatus(input: {
  currentStatus: DayCompletionStatus;
  kcal: number;
  entriesCount: number;
  entryMode: DailyNutritionAggregate["entryMode"];
  bmrKcal: number;
  targetKcal?: number | null;
  isNightCutoff: boolean;
  explicitAction?: "close" | "incomplete" | "reopen";
}): DayCompletionStatus {
  if (input.explicitAction === "incomplete") return "incomplete_explicit";
  if (input.explicitAction === "reopen") return "open";
  if (input.explicitAction === "close") {
    return input.kcal >= 400 ? "closed_explicit" : "incomplete_explicit";
  }

  // Explicit user decisions are sticky (except late snacks keep closed_explicit valid)
  if (input.currentStatus === "closed_explicit" || input.currentStatus === "incomplete_explicit") {
    return input.currentStatus;
  }

  const plausibleMin = computePlausibleMinKcal(input.bmrKcal, input.targetKcal);
  const hasManualTotal = input.entryMode === "manual_override" || input.entryMode === "hybrid_legacy";
  const singleEntryTooLow =
    !hasManualTotal &&
    input.entriesCount === 1 &&
    input.targetKcal !== undefined &&
    input.targetKcal !== null &&
    input.targetKcal > 0 &&
    input.kcal < 0.65 * input.targetKcal;

  const qualifiesAutoClose =
    (hasManualTotal && input.kcal >= 800) ||
    (!hasManualTotal && input.entriesCount >= 2 && input.kcal >= plausibleMin) ||
    (!hasManualTotal && input.entriesCount === 1 && input.kcal >= plausibleMin && !singleEntryTooLow);

  if (!input.isNightCutoff) {
    // Late backdated additions can promote incomplete_auto -> closed_auto
    if (input.currentStatus === "incomplete_auto" && qualifiesAutoClose) return "closed_auto";
    // Deleting entries below threshold demotes closed_auto -> incomplete_auto
    if (input.currentStatus === "closed_auto" && !qualifiesAutoClose) return "incomplete_auto";
    return input.currentStatus;
  }

  return qualifiesAutoClose ? "closed_auto" : "incomplete_auto";
}

const LEG_ZONES = new Set(["quads", "hamstrings", "glutes", "calves", "legs", "adductors"]);
const PULL_ZONES = new Set(["back", "lats", "traps", "biceps", "forearms", "lowerBack", "upperBack", "rearDelts"]);
const PUSH_ZONES = new Set(["chest", "shoulders", "triceps"]);
const HEAVY_LEG_PATTERNS = /(присед|становая|тяга.*румын|жим ногами|squat|deadlift|leg press)/iu;

/**
 * Deterministic DUP day-type classifier from real workouts / routines (spec §5.1).
 * Priority: isDeloadWeek -> actual workout on dateIso -> planned routine -> rest.
 */
export function classifyTrainingDayFromWorkouts(
  dateIso: string,
  workouts: readonly Workout[],
  routines: readonly Routine[] = [],
  isDeloadWeek = false,
): DupDayType {
  if (isDeloadWeek) return "deload";

  const dayWorkouts = workouts.filter((w) => w.date === dateIso);
  let legsScore = 0;
  let pullScore = 0;
  let pushScore = 0;
  let workingSetsTotal = 0;

  const addZoneScore = (zone: string, weight: number) => {
    if (LEG_ZONES.has(zone)) legsScore += weight;
    else if (PULL_ZONES.has(zone)) pullScore += weight;
    else if (PUSH_ZONES.has(zone)) pushScore += weight;
  };

  if (dayWorkouts.length > 0) {
    for (const w of dayWorkouts) {
      for (const entry of w.exercises ?? []) {
        const sets = (entry.sets ?? []).filter((s) => !s.warmup && s.kind !== "warmup" && s.done !== false);
        if (sets.length === 0) continue;
        workingSetsTotal += sets.length;
        const ex = exerciseForEntry(entry);
        const name = ex?.name ?? "";
        const heavyBonus = HEAVY_LEG_PATTERNS.test(name) ? 1.2 : 1.0;
        for (const zone of ex?.primary ?? []) {
          addZoneScore(zone, sets.length * 1.0 * (LEG_ZONES.has(zone) ? heavyBonus : 1.0));
        }
        for (const zone of ex?.secondary ?? []) {
          addZoneScore(zone, sets.length * 0.35 * (LEG_ZONES.has(zone) ? heavyBonus : 1.0));
        }
      }
    }
  } else {
    // Fallback to routine scheduled on same weekday when no workout logged yet
    const [y, m, d] = dateIso.split("-").map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
    const planned = routines.find((r) => {
      const days = (r as { days?: number[] }).days;
      return Array.isArray(days) && days.includes(weekday);
    });
    if (!planned) return "rest";
    for (const item of planned.exercises ?? []) {
      const plannedSets = Math.max(1, (item.sets ?? []).length || 3);
      workingSetsTotal += plannedSets;
      const ex = exerciseForEntry(item);
      const name = ex?.name ?? "";
      const heavyBonus = HEAVY_LEG_PATTERNS.test(name) ? 1.2 : 1.0;
      for (const zone of ex?.primary ?? []) {
        addZoneScore(zone, plannedSets * 1.0 * (LEG_ZONES.has(zone) ? heavyBonus : 1.0));
      }
      for (const zone of ex?.secondary ?? []) {
        addZoneScore(zone, plannedSets * 0.35 * (LEG_ZONES.has(zone) ? heavyBonus : 1.0));
      }
    }
  }

  if (workingSetsTotal < 3) return "rest";
  const total = legsScore + pullScore + pushScore;
  if (total <= 0) return "push";
  if (legsScore / total >= 0.35 || legsScore >= 6) return "legs";
  if (pullScore / total >= 0.45 || (pushScore > 0 && pullScore >= pushScore * 1.25)) return "pull";
  return "push";
}

/** Formats UTC ms into local YYYY-MM-DD, HH:mm, hour, and tz offset minutes in IANA timezone. */
export function localClockInTimeZone(
  nowMs: number,
  timeZone: string,
): { dateIso: string; hhmm: string; hour: number; tzOffsetMin: number } {
  let safeTz = timeZone;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: safeTz }).format(nowMs);
  } catch {
    safeTz = "Europe/Moscow";
  }
  const d = new Date(nowMs);
  const dateIso = new Intl.DateTimeFormat("en-CA", {
    timeZone: safeTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
  const timeParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: safeTz,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const hRaw = Number(timeParts.find((p) => p.type === "hour")?.value ?? "0");
  const hour = hRaw === 24 ? 0 : hRaw;
  const minute = Number(timeParts.find((p) => p.type === "minute")?.value ?? "0");
  const hhmm = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

  // Compute offset minutes via UTC vs localized wall clock
  const utcParts = new Date(Date.UTC(
    Number(dateIso.slice(0, 4)),
    Number(dateIso.slice(5, 7)) - 1,
    Number(dateIso.slice(8, 10)),
    hour,
    minute,
    0,
  ));
  const tzOffsetMin = Math.round((utcParts.getTime() - Math.floor(nowMs / 60000) * 60000) / 60000);
  return { dateIso, hhmm, hour, tzOffsetMin };
}

/**
 * Resolves physiological log_date using IANA TZ and the 00:00–03:59 late-snack rule:
 * if yesterday is still open and today has 0 entries, attribute to yesterday with a hint.
 */
export function resolveLocalLogDate(
  nowMs: number,
  timeZone: string,
  yesterdayOpen: boolean,
  todayEntriesCount: number,
): {
  logDate: string;
  rolledToYesterday: boolean;
  localTimeHhmm: string;
  tzOffsetMin: number;
  calendarToday: string;
} {
  const clock = localClockInTimeZone(nowMs, timeZone);
  const shouldRoll = clock.hour >= 0 && clock.hour < 4 && yesterdayOpen && todayEntriesCount === 0;
  return {
    logDate: shouldRoll ? addCalendarDays(clock.dateIso, -1) : clock.dateIso,
    rolledToYesterday: shouldRoll,
    localTimeHhmm: clock.hhmm,
    tzOffsetMin: clock.tzOffsetMin,
    calendarToday: clock.dateIso,
  };
}
