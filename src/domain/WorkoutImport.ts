import {
  JournalBackup,
  type WeightBackup,
  type ProfileBackup,
} from "./JournalBackup";
import type { ThemeId } from "../lib/theme";
import type { NutritionState } from "./AdaptiveNutritionEngine";
import type { UserPreferencesPayload } from "./UserPreferences";
import type { Exercise, Routine, Settings, Workout, MachineInstance, ExecutionProfile } from "../lib/types";
import { ImportChunks } from "./ImportChunks";
import { normalizeEffortPhase } from "./EffortPhase";
import { decodeBackup, draftForBackup, openArchive } from "./JournalArchive";
import type { Draft } from "../lib/draft";
import { normalizeSearch } from "../lib/search";
import { isCalendarDate } from "../lib/calendar";
export type ImportFormat = "strong" | "hevy" | "fitnotes" | "tyaga";
export type ImportOptions = {
  dateOrder: "dmy" | "mdy";
  weightUnit: "kg" | "lb";
  distanceUnit: "km" | "m" | "mi";
  timeZone: string;
};
export type ImportedSet = {
  id?: string;
  hardestPhase?: import("../lib/types").EffortPhase;
  weight: number;
  reps: number;
  rir: number | null;
  warmup: boolean;
  done: boolean;
  durationSeconds?: number;
  distanceKm?: number;
  performedSides?: "both" | "left" | "right";
  execution?: ExecutionProfile;
  kind?: import("../lib/types").SetKind;
  assistanceKg?: number;
  laidV2?: import("../lib/types").V2SetLog;
};
export type ImportedExercise = {
  sourceName: string;
  displayName: string;
  exerciseId?: string;
  definition?: Exercise;
  type: "reps" | "duration";
  sets: ImportedSet[];
  equipmentNote?: string;
  performedSides?: "both" | "left" | "right";
  bodyMassKg?: number;
  machineInstanceId?: string;
  machineSnapshot?: MachineInstance;
  execution?: ExecutionProfile;
  supersetId?: string;
  catalogRevision?: 1 | 2 | 3;
  muscleModelRevision?: 1;
  repMin?: number;
  repMax?: number;
  progressionNote?: string;
};
export type ImportedWorkout = {
  sourceKey: string;
  nativeId?: string;
  analysisVersion?: 1 | 2;
  createdAt?: string;
  name: string;
  date: string;
  duration: number;
  notes: string;
  timeZone: string;
  exercises: ImportedExercise[];
  routineId?: string;
  programDate?: string;
  restSeconds?: number;
  wearable?: Workout["wearable"];
};
export type ImportPreview = {
  draft?: Draft;
  verified?: boolean;
  format: ImportFormat;
  workouts: ImportedWorkout[];
  exerciseNames: string[];
  setCount: number;
  warnings: string[];
  extras?: {
    machines?: MachineInstance[];
    routines: Routine[];
    customExercises: Exercise[];
    favorites: string[];
    settings?: Settings;
    bodyweight?: WeightBackup;
    theme?: ThemeId;
    profile?: ProfileBackup;
    nutrition?: NutritionState;
    preferences?: UserPreferencesPayload;
  };
};
const months = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
function unitFactor(value: string, kind: "weight" | "distance") {
  const key = value.trim().toLowerCase();
  const factors: Record<string, number> =
    kind === "weight"
      ? {
          kg: 1,
          kgs: 1,
          kilogram: 1,
          kilograms: 1,
          кг: 1,
          lb: 0.45359237,
          lbs: 0.45359237,
          pound: 0.45359237,
          pounds: 0.45359237,
        }
      : {
          km: 1,
          kilometer: 1,
          kilometers: 1,
          kilometre: 1,
          kilometres: 1,
          км: 1,
          m: 0.001,
          meter: 0.001,
          meters: 0.001,
          metre: 0.001,
          metres: 0.001,
          м: 0.001,
          mi: 1.609344,
          mile: 1.609344,
          miles: 1.609344,
        };
  if (!Object.hasOwn(factors, key))
    throw new Error(
      `Неизвестная единица ${kind === "weight" ? "веса" : "дистанции"} «${value}»`,
    );
  return factors[key];
}
function day(value: string, order: "dmy" | "mdy") {
  const iso = value.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  const european = value.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
  const english = value.match(/^(\d{1,2})\s+([a-z]{3,9})\s+(\d{4})/i);
  let y: number, m: number, d: number;
  if (iso) {
    y = +iso[1];
    m = +iso[2];
    d = +iso[3];
  } else if (european) {
    y = +european[3];
    m = order === "dmy" ? +european[2] : +european[1];
    d = order === "dmy" ? +european[1] : +european[2];
  } else if (english) {
    y = +english[3];
    m = months.indexOf(english[2].slice(0, 3).toLowerCase()) + 1;
    d = +english[1];
  } else
    throw new Error(
      `Не удалось прочитать дату «${value}». Выбери порядок дня и месяца или используй ГГГГ-ММ-ДД.`,
    );
  const result = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const parsed = new Date(result + "T12:00:00Z");
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== result) {
    if (european && m > 12 && d >= 1 && d <= 12) {
      throw new Error(
        `Некорректная дата «${value}»: похоже, в файле сначала ${order === "dmy" ? "месяц (ММ/ДД)" : "день (ДД/ММ)"} — переключи порядок дат.`,
      );
    }
    throw new Error(`Некорректная дата «${value}».`);
  }
  return result;
}
function numeric(value: string, fallback = 0) {
  if (!value.trim()) return fallback;
  const result = Number(value.trim().replace(",", "."));
  if (!Number.isFinite(result) || result < 0)
    throw new Error(`Некорректное число «${value}».`);
  return result;
}
function seconds(value: string) {
  if (!value.trim()) return 0;
  if (/^\d+(\.\d+)?$/.test(value.trim())) return Math.round(Number(value));
  if (/^\d+:\d{2}(:\d{2})?$/.test(value.trim()))
    return value
      .trim()
      .split(":")
      .reduce((a, b) => a * 60 + Number(b), 0);
  const units = [
    ...value.matchAll(
      /(\d+(?:\.\d+)?)\s*(h(?:ours?)?|m(?:in(?:utes?)?)?|s(?:ec(?:onds?)?)?)/gi,
    ),
  ];
  if (!units.length)
    throw new Error(`Не удалось прочитать длительность «${value}».`);
  return Math.round(
    units.reduce(
      (total, m) =>
        total +
        Number(m[1]) * ({ h: 3600, m: 60, s: 1 }[m[2][0].toLowerCase()] ?? 1),
      0,
    ),
  );
}
export class CsvTable {
  parse(text: string): string[][] {
    text = text.replace(/^\uFEFF/, "");
    const first = text.split(/\r?\n/)[0];
    const separator =
      first.split(";").length > first.split(",").length ? ";" : ",";
    const rows: string[][] = [];
    let row: string[] = [],
      cell = "",
      quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '"') {
        if (quoted && text[i + 1] === '"') {
          cell += '"';
          i++;
        } else if (!cell || quoted) quoted = !quoted;
        else cell += c;
      } else if (c === separator && !quoted) {
        row.push(cell);
        cell = "";
      } else if ((c === "\n" || c === "\r") && !quoted) {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(cell);
        if (row.some((v) => v.trim())) rows.push(row);
        row = [];
        cell = "";
      } else cell += c;
    }
    if (quoted) throw new Error("CSV содержит незакрытые кавычки.");
    row.push(cell);
    if (row.some((v) => v.trim())) rows.push(row);
    if (rows.length < 2) throw new Error("В CSV нет записей тренировок.");
    const badRowIndex = rows.findIndex((r) => r.length !== rows[0].length);
    if (badRowIndex !== -1)
      throw new Error(
        `В строке ${badRowIndex + 1} CSV отличается число столбцов (${rows[badRowIndex].length} вместо ${rows[0].length}). Проверь файл экспорта.`,
      );
    if (rows.length > 20001)
      throw new Error("В одном файле поддерживается до 20 000 подходов.");
    return rows;
  }
}
// JSON has no runtime type guarantees. Check identifiers and shapes used by the
// preview before grouping sessions or passing nested values to React.
function checkBackupWorkouts(workouts: Workout[]) {
  const ids = new Set<string>();
  for (const [index, w] of workouts.entries()) {
    if (typeof w?.id !== "string" || !w.id.trim() || w.id.length > 80)
      throw new Error(`Проверь идентификатор тренировки №${index + 1} в копии.`);
    const id = w.id.trim();
    if (ids.has(id))
      throw new Error(`В копии повторяется идентификатор тренировки №${index + 1}.`);
    ids.add(id);
    if (
      typeof w.name !== "string" || !w.name.trim() ||
      typeof w.date !== "string" || !isCalendarDate(w.date) ||
      (w.notes !== undefined && typeof w.notes !== "string") ||
      !Array.isArray(w.exercises) || !w.exercises.length || w.exercises.length > 30 ||
      w.exercises.some((e) =>
        typeof e?.exerciseId !== "string" || !e.exerciseId.trim() ||
        (e.displayNameSnapshot !== undefined && typeof e.displayNameSnapshot !== "string") ||
        (e.externalDefinition !== undefined && !e.externalDefinition?.recording) ||
        !Array.isArray(e.sets) || !e.sets.length || e.sets.length > 30 ||
        e.sets.some((s) => !s || typeof s !== "object" || Array.isArray(s)),
      )
    ) throw new Error(`Проверь данные тренировки №${index + 1} в копии.`);
  }
}
export class WorkoutImport {
  constructor(private options: ImportOptions) {}
  async read(text: string, format: ImportFormat): Promise<ImportPreview> {
    if (format !== "tyaga") return this.parse(text, format);
    const { data, verified } = await openArchive(text);
    return this.native(data, verified);
  }
  parse(text: string, format: ImportFormat): ImportPreview {
    if (format === "tyaga") return this.native(decodeBackup(text), false);
    if (text.length > ImportChunks.maxCsvBytes || new TextEncoder().encode(text).length > ImportChunks.maxCsvBytes)
      throw new Error("Размер файла — не более 10 МБ.");
    const [header, ...rows] = new CsvTable().parse(text);
    const columns = header.map((h) => normalizeSearch(h).replace(/ /g, "_"));
    const lookup = (row: string[], ...keys: string[]) => {
      for (const key of keys) {
        const i = columns.indexOf(key);
        if (i !== -1) return row[i];
      }
      return "";
    };
    const required =
      format === "hevy"
        ? ["start_time", "exercise_title"]
        : format === "strong"
          ? ["date", "exercise_name"]
          : ["date", "exercise"];
    if (required.some((k) => !columns.includes(k)))
      throw new Error(
        `Это не CSV ${format}. Не найдены столбцы ${required.join(", ")}.`,
      );
    const sessions = new Map<string, ImportedWorkout>();
    rows.forEach((row, index) => {
      try {
        const start = lookup(row, "start_time", "date"),
          date = day(start, this.options.dateOrder);
        const title =
          lookup(row, "title", "workout_name") || `Тренировка ${date}`;
        const sourceName = lookup(
          row,
          "exercise_title",
          "exercise_name",
          "exercise",
        ).trim();
        if (!sourceName || sourceName.length > 120)
          throw new Error("Проверь название упражнения (до 120 символов)");
        const key = format + "|" + start + "|" + title;
        let workout = sessions.get(key);
        if (!workout) {
          let duration = 0;
          const rawDuration = lookup(row, "duration");
          if (rawDuration) duration = seconds(rawDuration) / 60;
          else {
            const end = lookup(row, "end_time");
            if (end) {
              const diff = Date.parse(end) - Date.parse(start);
              if (Number.isFinite(diff) && diff >= 0) duration = diff / 60000;
            }
          }
          workout = {
            sourceKey: key,
            name: title.slice(0, 120),
            date,
            duration: Math.min(1440, Math.max(0, Math.round(duration))),
            notes: lookup(row, "workout_notes", "description", "notes").slice(
              0,
              2000,
            ),
            timeZone: this.options.timeZone,
            exercises: [],
          };
          sessions.set(key, workout);
        }
        const weightRaw = numeric(
          lookup(row, "weight_kg", "weight_kgs", "weight_lb", "weight_lbs", "weight"),
        );
        const unit = columns.some((c) => c === "weight_kg" || c === "weight_kgs")
          ? "kg"
          : columns.some((c) => c === "weight_lb" || c === "weight_lbs")
            ? "lb"
            : lookup(row, "weight_unit").toLowerCase() ||
              this.options.weightUnit;
        const weight =
          Math.round(weightRaw * unitFactor(unit, "weight") * 10000) / 10000;
        const reps = numeric(lookup(row, "reps")),
          duration = seconds(
            lookup(row, "duration_seconds", "time_s", "seconds", "time"),
          );
        const distance = numeric(
          lookup(
            row,
            "distance_km",
            "distance_m",
            "distance_miles",
            "distance",
          ),
        );
        const distanceUnit = columns.includes("distance_km")
          ? "km"
          : columns.includes("distance_m")
            ? "m"
            : columns.includes("distance_miles")
              ? "mi"
              : lookup(row, "distance_unit").toLowerCase() ||
                this.options.distanceUnit;
        const distanceKm = distance * unitFactor(distanceUnit, "distance");
        const type = reps > 0 ? "reps" : "duration";
        if (type === "duration" && duration === 0)
          throw new Error("У подхода нет ни повторов, ни времени");
        let exercise = workout.exercises.find(
          (e) => e.sourceName === sourceName && e.type === type,
        );
        if (!exercise) {
          exercise = { sourceName, displayName: sourceName, type, sets: [] };
          workout.exercises.push(exercise);
        }
        if (workout.exercises.length > 30 || exercise.sets.length >= 30)
          throw new Error(
            "Поддерживается до 30 упражнений и 30 подходов на упражнение в сессии",
          );
        const rpe = lookup(row, "rpe").trim(),
          setType = lookup(row, "set_type", "set_order").toLowerCase();
        const effort = rpe ? numeric(rpe) : null;
        if (effort !== null && effort > 10)
          throw new Error("RPE должен быть от 0 до 10");
        const rir = effort === null ? null : 10 - effort;
        exercise.sets.push({
          weight,
          reps: type === "duration" ? 1 : reps,
          rir,
          warmup: /warm|размин|^w$/.test(setType),
          done: true,
          ...(type === "duration"
            ? {
                durationSeconds: duration,
                ...(distance > 0
                  ? { distanceKm: Math.round(distanceKm * 10000) / 10000 }
                  : {}),
              }
            : {}),
        });
      } catch (e) {
        throw new Error(
          `Строка ${index + 2}: ${e instanceof Error ? e.message : "неверные данные"}`,
          { cause: e },
        );
      }
    });
    const workouts = [...sessions.values()];
    if (workouts.length > 2000)
      throw new Error("В одном импорте поддерживается до 2 000 тренировок.");
    return this.preview(format, workouts, [
      "Веса неизвестных вариантов сохраняются буквально. Дистанции приводятся к км, время — к секундам.",
      "RPE, если он записан, преобразуется в RIR как 10 − RPE. Если усилие не записано, RIR остаётся пустым и не попадает в фильтр ≤3 RIR.",
    ]);
  }
  private native(raw: Record<string, unknown>, verified: boolean): ImportPreview {
    if (!verified && (raw.version === 6 || raw.sha256 !== undefined))
      throw new Error("Перед восстановлением нужно проверить контрольную сумму.");
    const data = raw as {
      draft?: Draft;
      volume?: { index: number; total: number };
      format?: unknown;
      version?: number;
      workouts?: Workout[];
      machines?: MachineInstance[];
      routines?: Routine[];
      customExercises?: Exercise[];
      favorites?: string[];
      settings?: Settings;
      bodyweight?: unknown;
      theme?: unknown;
      profile?: unknown;
      nutrition?: unknown;
      preferences?: unknown;
    };
    if (
      (data.format !== undefined && !(typeof data.format === "string" && data.format.startsWith("tyaga"))) ||
      typeof data.version !== "number" ||
      ![1, 2, 3, 4, 5, 6].includes(data.version) ||
      !Array.isArray(data.workouts)
    )
      throw new Error("Это не поддерживаемый экспорт Тяги (версии 1–6).");
    if (data.workouts.length > ImportChunks.maxNativeWorkouts)
      throw new Error(`В одной части копии может быть до ${ImportChunks.maxNativeWorkouts} тренировок. Выбери отдельную часть.`);
    const draft = data.draft === undefined ? undefined : draftForBackup(data.draft);
    checkBackupWorkouts(data.workouts);
    if (data.routines !== undefined && (!Array.isArray(data.routines) || data.routines.some(r => !r || typeof r.id !== "string" || typeof r.name !== "string" || !Array.isArray(r.exercises))))
      throw new Error("Проверь список программ в копии.");
    if (data.customExercises !== undefined && (!Array.isArray(data.customExercises) || data.customExercises.some(e => !e || typeof e.id !== "string" || !e.recording)))
      throw new Error("Проверь личные упражнения в копии.");
    const ids = new Set<string>();
    for (const w of data.workouts) {
      if (!w || typeof w.id !== "string" || !w.id.trim() || typeof w.name !== "string" ||
          typeof w.date !== "string" || typeof (w.notes ?? "") !== "string" || !Number.isFinite(w.duration ?? 0) ||
          !Array.isArray(w.exercises) || w.exercises.length > 30 ||
          w.exercises.some(e => !e || typeof e.exerciseId !== "string" || typeof (e.displayNameSnapshot ?? "") !== "string" ||
            !Array.isArray(e.sets) || e.sets.length > 30 || e.sets.some(s => !s || typeof s !== "object") ||
            (e.externalDefinition && !e.externalDefinition.recording)))
        throw new Error("В копии повреждена запись тренировки. Проверь исходный файл.");
      if (ids.has(w.id)) throw new Error("В копии повторяется идентификатор тренировки. Проверь исходный файл.");
      ids.add(w.id);
    }
    const workouts: ImportedWorkout[] = data.workouts.map((w: Workout) => ({
      sourceKey: `tyaga|${w.id}`,
      nativeId: w.id,
      analysisVersion: w.analysisVersion,
      ...(w.createdAt !== undefined ? { createdAt: w.createdAt } : {}),
      name: w.name,
      date: w.date,
      duration: w.duration,
      notes: w.notes,
      timeZone: w.timeZone ?? this.options.timeZone,
      routineId: w.routineId,
      ...(w.programDate !== undefined ? { programDate: w.programDate } : {}),
      restSeconds: w.restSeconds,
      wearable: w.wearable,
      exercises: w.exercises.map((e) => ({
        sourceName: e.displayNameSnapshot ?? e.exerciseId,
        displayName: e.displayNameSnapshot ?? e.exerciseId,
        exerciseId: e.exerciseId,
        definition: e.externalDefinition,
        type: e.externalDefinition?.recording.type ?? "reps",
        sets: e.sets.map(normalizeEffortPhase),
        catalogRevision: e.catalogRevision ?? 1,
        muscleModelRevision: e.muscleModelRevision,
        equipmentNote: e.equipmentNote,
        performedSides: e.performedSides,
        bodyMassKg: e.bodyMassKg,
        machineInstanceId: e.machineInstanceId,
        machineSnapshot: e.machineSnapshot,
        execution: e.execution,
        supersetId: e.supersetId,
        ...(e.repMin !== undefined ? { repMin: e.repMin } : {}),
        ...(e.repMax !== undefined ? { repMax: e.repMax } : {}),
        ...(e.progressionNote !== undefined ? { progressionNote: e.progressionNote } : {}),
      })),
    }));
    if (
      !draft && !workouts.length &&
      !(
        data.machines?.length ||
        data.routines?.length ||
        data.customExercises?.length ||
        data.favorites?.length ||
        data.settings ||
        data.bodyweight ||
        data.nutrition ||
        data.preferences
      )
    )
      throw new Error("Экспорт пуст.");
    const result = this.preview("tyaga", workouts, [
      "Существующие записи не заменяются. Версии упражнения и исходные правила веса сохраняются.",
    ]);
    result.verified = verified;
    if (draft) result.draft = draft;
    if (data.volume && verified) {
      const { index, total } = data.volume;
      if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || index < 1 || index > total)
        throw new Error("У копии повреждён номер части.");
      result.warnings.unshift(`Часть ${index} из ${total}. Восстанови все части по очереди, начиная с первой.`);
    }
    result.extras = {
      machines: Array.isArray(data.machines) ? data.machines : [],
      routines: Array.isArray(data.routines) ? data.routines : [],
      customExercises: Array.isArray(data.customExercises)
        ? data.customExercises
        : [],
      favorites: Array.isArray(data.favorites) ? data.favorites : [],
      settings: data.settings,
      bodyweight:
        data.bodyweight === undefined
          ? undefined
          : JournalBackup.weights(data.bodyweight),
      theme: JournalBackup.theme(data.theme),
      profile: JournalBackup.profile(data.profile),
      nutrition: JournalBackup.nutrition(data.nutrition),
      preferences: JournalBackup.preferences(data.preferences),
    };
    return result;
  }
  private preview(
    format: ImportFormat,
    workouts: ImportedWorkout[],
    warnings: string[],
  ): ImportPreview {
    return {
      format,
      workouts,
      exerciseNames: [
        ...new Set(
          workouts.flatMap((w) => w.exercises.map((e) => e.sourceName)),
        ),
      ],
      setCount: workouts.reduce(
        (n, w) => n + w.exercises.reduce((m, e) => m + e.sets.length, 0),
        0,
      ),
      warnings,
    };
  }
}
