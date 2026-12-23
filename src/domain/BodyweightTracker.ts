import { localDate, browserTimeZone, addCalendarDays } from "../lib/calendar";
import { AdaptiveTdeeEstimator } from "./AdaptiveNutritionEngine";
/**
 * BodyweightTracker
 *
 * OOP Domain Service for bodyweight tracking and exponential moving average (EMA)
 * analytics, inspired by OpenGym.
 *
 * Daily scale weights fluctuate due to water retention, glycogen, sodium, and digestion.
 * The EMA is a visual smoothing aid, not a measurement of tissue or energy balance.
 */

export interface BodyweightEntry {
  id: string;
  date: string; // "YYYY-MM-DD"
  weightKg: number;
  note?: string;
  createdAt: number;
}

export interface BodyweightTrendPoint {
  date: string;
  weightKg: number;
  emaKg: number;
  note?: string;
}

export interface BodyweightStats {
  currentKg: number;
  startKg: number;
  minKg: number;
  maxKg: number;
  averageKg: number;
  totalChangeKg: number;
  count: number;
}

export interface BodyweightGoal {
  targetWeightKg: number | null;
  startWeightKg: number | null;
}

export type BodyweightNeatStatus =
  | "insufficient"
  | "maintenance"
  | "neat_plateau"
  | "optimal_gain"
  | "too_fast"
  | "loss_slow"
  | "loss_optimal"
  | "loss_fast";

export interface BodyweightNeatVerdict {
  status: BodyweightNeatStatus;
  goalMode: "gain" | "loss" | "neutral";
  rateKgPerWeek: number | null;
  ratePctPerWeek: number | null;
  badge: string;
  headline: string;
  detail: string;
  kcalDeltaHint: string | null;
}

export class BodyweightTracker {
  private storageKey: string;
  private goalKey: string;

  constructor(
    private accountId: string,
    private timeZone = browserTimeZone(),
    private adapter?: Pick<Storage,"getItem"|"setItem">,
  ) {
    this.storageKey = `tyaga-bodyweight:${accountId}`;
    this.goalKey = `tyaga-bodyweight-goal:${accountId}`;
  }

  private get storage() { return this.adapter ?? localStorage; }

  public setTimeZone(timeZone: string) {
    if (timeZone) this.timeZone = timeZone;
  }

  /**
   * Возвращает BodyweightTracker из кэша BodyweightJournal.
   * Если есть cloud binding, читается только его снимок; без binding используются
   * unbound/offline-кэши с безопасным фолбэком на legacy-хранилище.
   */
  public static fromSyncedCache(
    accountId: string,
    timeZone = browserTimeZone(),
    storage?: Pick<Storage, "getItem" | "setItem"> | null,
  ): BodyweightTracker {
    const backing = storage !== undefined ? storage : (typeof localStorage === "undefined" ? null : localStorage);
    if (!backing) return new BodyweightTracker(accountId, timeZone);
    let bound: string | null = null;
    try {
      bound = backing.getItem(`tyaga-bodyweight-bound:${accountId}`);
      const candidateKeys = bound
        ? [`tyaga-bodyweight-sync:${accountId}:cloud:${bound}`]
        : [
            `tyaga-bodyweight-sync:${accountId}`,
            `tyaga-bodyweight-sync:${accountId}:cloud:offline`,
          ];
      for (const key of candidateKeys) {
        try {
          const raw = backing.getItem(key);
          if (!raw) continue;
          const parsed = JSON.parse(raw) as { entries?: unknown; goal?: unknown };
          if (parsed && Array.isArray(parsed.entries)) {
            const entriesJson = JSON.stringify(parsed.entries);
            const goalJson = JSON.stringify(
              parsed.goal && typeof parsed.goal === "object"
                ? parsed.goal
                : { targetWeightKg: null, startWeightKg: null },
            );
            return new BodyweightTracker(accountId, timeZone, {
              getItem: (k) => (k.includes("-goal:") ? goalJson : entriesJson),
              setItem: () => {},
            });
          }
        } catch {
          // Continue to the next cache candidate if this entry is unreadable.
        }
      }
    } catch {
      // Fallback to legacy tracker below when the binding marker itself is unreadable.
    }
    if (bound) {
      const emptyGoal = JSON.stringify({ targetWeightKg: null, startWeightKg: null });
      return new BodyweightTracker(accountId, timeZone, {
        getItem: (k) => (k.includes("-goal:") ? emptyGoal : "[]"),
        setItem: () => {},
      });
    }
    return new BodyweightTracker(accountId, timeZone, backing);
  }

  /** Accepts Russian decimal input without accepting trailing junk or non-finite values. */
  static parseWeight(value: string): number {
    const clean = value.trim().replace(",", ".");
    const n = Number(clean);
    if (
      !/^\d+(?:\.\d+)?$/.test(clean) ||
      !Number.isFinite(n) ||
      n < 20 ||
      n > 500
    )
      throw new Error("Введи вес от 20 до 500 кг, например 61,5");
    return Math.round(n * 10) / 10;
  }
  static step(value: string, delta: number) {
    return this.parseWeight(
      String(Math.round((this.parseWeight(value) + delta) * 10) / 10),
    );
  }

  /** Reports unreadable/corrupt storage before a mutation can replace existing bytes. */
  public storageIssue(): string {
    try {
      const entries = this.storage.getItem(this.storageKey),
        goal = this.storage.getItem(this.goalKey);
      if (entries !== null) {
        const data: unknown = JSON.parse(entries);
        if (!Array.isArray(data) || !data.every((e) => this.isEntry(e)))
          return "Сохранённые замеры повреждены. Исходные данные на устройстве не изменены.";
      }
      if (goal !== null && !this.isGoal(JSON.parse(goal)))
        return "Сохранённая цель повреждена. Исходные данные на устройстве не изменены.";
      return "";
    } catch {
      return "Не удалось прочитать замеры на устройстве. Проверь доступ к хранилищу браузера.";
    }
  }

  private requireReadable() {
    const issue = this.storageIssue();
    if (issue) throw new Error(issue);
  }

  public getEntries(): BodyweightEntry[] {
    try {
      const raw = this.storage.getItem(this.storageKey);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (
        !Array.isArray(parsed) ||
        !parsed.every((entry) => this.isEntry(entry))
      )
        return [];
      return parsed.sort((a, b) => a.date.localeCompare(b.date));
    } catch {
      return [];
    }
  }

  private isEntry(value: unknown): value is BodyweightEntry {
    if (!value || typeof value !== "object") return false;
    const entry = value as Record<string, unknown>;
    if (
      typeof entry.date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)
    )
      return false;
    const date = new Date(entry.date);
    return (
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === entry.date &&
      typeof entry.id === "string" &&
      typeof entry.weightKg === "number" &&
      Number.isFinite(entry.weightKg) &&
      entry.weightKg >= 20 &&
      entry.weightKg <= 500 &&
      typeof entry.createdAt === "number" &&
      Number.isFinite(entry.createdAt) &&
      (entry.note === undefined || typeof entry.note === "string")
    );
  }

  public saveEntries(entries: BodyweightEntry[]): void {
    try {
      this.storage.setItem(this.storageKey, JSON.stringify(entries));
    } catch {
      throw new Error(
        "Не удалось сохранить вес на устройстве. Данные в форме сохранены; повтори попытку.",
      );
    }
  }

  public addEntry(weightKg: number, date?: string, note = ""): BodyweightEntry {
    this.requireReadable();
    if (!Number.isFinite(weightKg) || weightKg < 20 || weightKg > 500) {
      throw new Error("Вес тела должен быть от 20 до 500 кг");
    }

    const todayDate = date || localDate(new Date(), this.timeZone);
    const parsed = new Date(todayDate + "T12:00:00Z");
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(todayDate) ||
      !Number.isFinite(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== todayDate ||
      todayDate > localDate(new Date(), this.timeZone)
    )
      throw new Error("Проверь дату взвешивания: она не может быть в будущем");
    const entries = this.getEntries();

    // Check if entry for this date already exists; if so, update it
    const existingIndex = entries.findIndex((e) => e.date === todayDate);

    if (existingIndex >= 0) {
      entries[existingIndex].weightKg = Math.round(weightKg * 10) / 10;
      entries[existingIndex].note = note.trim();
      this.saveEntries(entries);
      return entries[existingIndex];
    }

    const newEntry: BodyweightEntry = {
      id: `bw-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
      date: todayDate,
      weightKg: Math.round(weightKg * 10) / 10,
      note: note.trim(),
      createdAt: Date.now(),
    };

    entries.push(newEntry);
    this.saveEntries(entries);
    return newEntry;
  }

  public removeEntry(id: string): void {
    this.requireReadable();
    const entries = this.getEntries().filter((e) => e.id !== id);
    this.saveEntries(entries);
  }

  /**
   * @deprecated Prefer `getAdaptiveTrend()` for UI/adaptive TDEE alignment (Huber-EWMA + creatine masking).
   * Retained for existing legacy callers and public EMA unit contracts; remove only after migrating all callers/tests.
   * Calculates Exponential Moving Average (EMA) to smooth out daily water weight fluctuations.
   * alpha defaults to 0.25 (~7-day smoothing factor).
   */
  public getTrend(alpha = 0.25): BodyweightTrendPoint[] {
    const entries = this.getEntries();
    if (!entries.length) return [];
    const safeAlpha = Number.isFinite(alpha) ? Math.min(1, Math.max(0.01, alpha)) : 0.25;

    const result: BodyweightTrendPoint[] = [];
    let prevEma = entries[0].weightKg;

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (i === 0) {
        prevEma = e.weightKg;
      } else {
        const days =
          (Date.parse(e.date) - Date.parse(entries[i - 1].date)) / 86400000;
        const effectiveAlpha = 1 - Math.pow(1 - safeAlpha, Math.max(1, days));
        prevEma = effectiveAlpha * e.weightKg + (1 - effectiveAlpha) * prevEma;
      }

      result.push({
        date: e.date,
        weightKg: e.weightKg,
        emaKg: Math.round(prevEma * 10) / 10,
        note: e.note,
      });
    }

    return result;
  }

  /**
   * Unified Huber-smoothed weight trend matching AdaptiveTdeeEstimator (creatine-aware).
   */
  public getAdaptiveTrend(
    creatineStartDate?: string | null,
    creatineStopDate?: string | null,
  ): BodyweightTrendPoint[] {
    const entries = this.getEntries();
    if (!entries.length) return [];
    const noteByDate = new Map(entries.map((e) => [e.date, e.note]));
    return new AdaptiveTdeeEstimator()
      .computeTrendWeight(entries, creatineStartDate, 0.15, 0.008, 0.6, 7, creatineStopDate)
      .map((pt) => ({
        date: pt.date,
        weightKg: pt.rawKg,
        emaKg: Math.round(pt.scaleTrendKg * 10) / 10,
        note: noteByDate.get(pt.date),
      }));
  }

  /**
   * Regresses the last 28 days of actual measurements. Requires 3 dates spanning at least a week.
   */
  public getWeeklyRate(): {
    rateKgPerWeek: number;
    direction: "loss" | "gain" | "maintenance";
    label: string;
  } {
    const all = this.getEntries();
    const cutoff = addCalendarDays(localDate(new Date(), this.timeZone), -27);
    const entries = all.filter((e) => e.date >= cutoff);
    if (
      entries.length < 3 ||
      Date.parse(entries[entries.length - 1].date) -
        Date.parse(entries[0].date) <
        7 * 86400000
    ) {
      return {
        rateKgPerWeek: 0,
        direction: "maintenance",
        label: "Мало данных",
      };
    }

    const xs = entries.map(
      (e) => (Date.parse(e.date) - Date.parse(entries[0].date)) / 86400000,
    );
    const meanX = xs.reduce((n, x) => n + x, 0) / xs.length;
    const meanY = entries.reduce((n, e) => n + e.weightKg, 0) / entries.length;
    const numerator = entries.reduce(
      (n, e, i) => n + (xs[i] - meanX) * (e.weightKg - meanY),
      0,
    );
    const denominator = xs.reduce((n, x) => n + (x - meanX) ** 2, 0);
    const rate = Math.round((numerator / denominator) * 7 * 100) / 100;

    if (rate <= -0.15) {
      return {
        rateKgPerWeek: rate,
        direction: "loss",
        label: `${rate} кг/нед (снижение)`,
      };
    } else if (rate >= 0.15) {
      return {
        rateKgPerWeek: rate,
        direction: "gain",
        label: `+${rate} кг/нед (набор)`,
      };
    } else {
      return {
        rateKgPerWeek: rate,
        direction: "maintenance",
        label: "Удержание веса",
      };
    }
  }

  /**
   * 14-day anti-NEAT trend check (target lean bulk window: 0.25–0.5% body mass/week).
   * Uses two 7-day rolling averages when available, or linear regression over the last 14–21 days.
   */
  public getNeatVerdict(today = localDate(new Date(), this.timeZone)): BodyweightNeatVerdict {
    const entries = this.getEntries().filter((e) => e.date <= today);
    const goal = this.getGoal();
    const latest = entries.at(-1);
    const currentKg = latest?.weightKg ?? null;
    const goalMode: "gain" | "loss" | "neutral" =
      currentKg !== null && goal.targetWeightKg !== null
        ? goal.targetWeightKg > currentKg + 0.5
          ? "gain"
          : goal.targetWeightKg < currentKg - 0.5
            ? "loss"
            : "neutral"
        : "neutral";

    const fmtNum = (n: number) => n.toFixed(2).replace(".", ",");
    const fmtSign = (n: number) => `${n > 0 ? "+" : ""}${fmtNum(n)}`;

    const recent7Start = addCalendarDays(today, -6);
    const prev7Start = addCalendarDays(today, -13);
    const recent7 = entries.filter((e) => e.date >= recent7Start && e.date <= today);
    const prev7 = entries.filter((e) => e.date >= prev7Start && e.date < recent7Start);

    let rateKgPerWeek: number | null = null;

    if (recent7.length >= 2 && prev7.length >= 2) {
      const meanDayRecent =
        recent7.reduce((s, e) => s + Date.parse(e.date) / 86400000, 0) / recent7.length;
      const meanDayPrev =
        prev7.reduce((s, e) => s + Date.parse(e.date) / 86400000, 0) / prev7.length;
      const totalSpanDays =
        (Date.parse(recent7[recent7.length - 1].date) - Date.parse(prev7[0].date)) / 86400000;
      const elapsedDays = meanDayRecent - meanDayPrev;
      if (totalSpanDays >= 7 && elapsedDays >= 3.5) {
        const avgRecent = recent7.reduce((s, e) => s + e.weightKg, 0) / recent7.length;
        const avgPrev = prev7.reduce((s, e) => s + e.weightKg, 0) / prev7.length;
        rateKgPerWeek = Math.round(((avgRecent - avgPrev) / (elapsedDays / 7)) * 100) / 100;
      }
    }
    if (rateKgPerWeek === null) {
      const window21 = entries.filter((e) => e.date >= addCalendarDays(today, -20));
      const spanDays =
        window21.length >= 2
          ? (Date.parse(window21[window21.length - 1].date) - Date.parse(window21[0].date)) / 86400000
          : 0;
      if (window21.length >= 3 && spanDays >= 7) {
        const xs = window21.map((e) => (Date.parse(e.date) - Date.parse(window21[0].date)) / 86400000);
        const meanX = xs.reduce((a, b) => a + b, 0) / xs.length;
        const meanY = window21.reduce((a, e) => a + e.weightKg, 0) / window21.length;
        const num = window21.reduce((a, e, i) => a + (xs[i] - meanX) * (e.weightKg - meanY), 0);
        const den = xs.reduce((a, x) => a + (x - meanX) ** 2, 0);
        if (den > 0) rateKgPerWeek = Math.round((num / den) * 7 * 100) / 100;
      }
    }

    if (rateKgPerWeek === null || currentKg === null) {
      return {
        status: "insufficient",
        goalMode,
        rateKgPerWeek: null,
        ratePctPerWeek: null,
        badge: "Нужно 14 дн.",
        headline: "Анти-NEAT контроль темпа",
        detail:
          "Взвешивайся утром натощак 3+ раза в неделю в течение 14 дней — покажу чистый темп (цель сухого набора: 0,25–0,5 %/нед) и момент, когда нужно поднять калории.",
        kcalDeltaHint: null,
      };
    }

    const ratePctPerWeek = Math.round((rateKgPerWeek / currentKg) * 10000) / 100;
    const rateText = `${fmtSign(rateKgPerWeek)} кг/нед`;
    const pctText = `${fmtSign(ratePctPerWeek)} %/нед`;

    if (goalMode === "loss") {
      if (ratePctPerWeek > -0.25) {
        return {
          status: "loss_slow",
          goalMode,
          rateKgPerWeek,
          ratePctPerWeek,
          badge: "Плато снижения",
          headline: "Вес снижается медленнее 0,25 %/нед",
          detail: `За 14 дней темп ${rateText} (${pctText}). Урежь суточную калорийность на 100–150 ккал или добавь ~1500 шагов в день.`,
          kcalDeltaHint: "−100…150 ккал/сут",
        };
      }
      if (ratePctPerWeek < -1.0) {
        return {
          status: "loss_fast",
          goalMode,
          rateKgPerWeek,
          ratePctPerWeek,
          badge: "Слишком быстро",
          headline: "Снижение быстрее 1 %/нед — риск потери мышц",
          detail: `За 14 дней темп ${rateText} (${pctText}). Слегка подними калории (+150 ккал), чтобы сохранить силовые и мышечную массу.`,
          kcalDeltaHint: "+150 ккал/сут",
        };
      }
      return {
        status: "loss_optimal",
        goalMode,
        rateKgPerWeek,
        ratePctPerWeek,
        badge: "Оптимум",
        headline: `Ровное снижение (${pctText})`,
        detail: `Темп ${rateText} укладывается в безопасное окно 0,25–1 %/нед. Держи текущий дефицит и белок 1,8–2,2 г/кг.`,
        kcalDeltaHint: "Без изменений",
      };
    }

    if (goalMode === "neutral") {
      if (ratePctPerWeek <= -1.0) {
        return {
          status: "loss_fast",
          goalMode,
          rateKgPerWeek,
          ratePctPerWeek,
          badge: "Быстрое снижение",
          headline: `Снижение быстрее 1 %/нед (${pctText})`,
          detail: `За 14 дней темп ${rateText}. Если цель — не агрессивная сушка, добавь калории и белок.`,
          kcalDeltaHint: null,
        };
      }
      if (ratePctPerWeek <= -0.25) {
        return {
          status: "loss_optimal",
          goalMode,
          rateKgPerWeek,
          ratePctPerWeek,
          badge: "Снижение",
          headline: `Плавное снижение веса (${pctText})`,
          detail: `За 14 дней темп ${rateText}. Укажи целевой вес, чтобы получать точные подсказки по калориям.`,
          kcalDeltaHint: null,
        };
      }
      if (rateKgPerWeek > 0.7 || ratePctPerWeek > 0.55) {
        return {
          status: "too_fast",
          goalMode,
          rateKgPerWeek,
          ratePctPerWeek,
          badge: "Быстрый рост",
          headline: `Быстрый набор веса (${pctText})`,
          detail: `За 14 дней темп ${rateText}. Укажи целевой вес, чтобы откалибровать профицит.`,
          kcalDeltaHint: null,
        };
      }
      if (ratePctPerWeek >= 0.25) {
        return {
          status: "optimal_gain",
          goalMode,
          rateKgPerWeek,
          ratePctPerWeek,
          badge: "Плавный рост",
          headline: `Плавный набор веса (${pctText})`,
          detail: `За 14 дней темп ${rateText}. Укажи целевой вес для персональных ориентиров.`,
          kcalDeltaHint: null,
        };
      }
      return {
        status: "maintenance",
        goalMode,
        rateKgPerWeek,
        ratePctPerWeek,
        badge: "Удержание",
        headline: `Вес стабилен (${pctText})`,
        detail: `За 14 дней темп ${rateText} — масса тела удерживается ровно. Укажи целевой вес, если хочешь перейти на набор или сушку.`,
        kcalDeltaHint: "Без изменений",
      };
    }

    // Gain (hypertrophy / lean bulk reference 0.25–0.5%/week)
    if (ratePctPerWeek < 0.25) {
      return {
        status: "neat_plateau",
        goalMode,
        rateKgPerWeek,
        ratePctPerWeek,
        badge: "Плато · NEAT",
        headline: "Темп ниже 0,25 %/нед — подними профицит",
        detail: `За 14 дней темп ${rateText} (${pctText}). При наборе у эктоморфов адаптивный NEAT часто рассеивает профицит — добавь +150–250 ккал за счёт углеводов и жиров, программу менять не нужно.`,
        kcalDeltaHint: "+150…250 ккал/сут",
      };
    }
    if (rateKgPerWeek > 0.7 || ratePctPerWeek > 0.55) {
      return {
        status: "too_fast",
        goalMode,
        rateKgPerWeek,
        ratePctPerWeek,
        badge: "Выше оптимума",
        headline: "Набор слишком быстрый — притормози профицит",
        detail: `За 14 дней темп ${rateText} (${pctText}). Выше 0,5 %/нед (или 0,7 кг/нед) избыток уходит в жир — срежь ~100–150 ккал и перепроверь тренд через 2 недели.`,
        kcalDeltaHint: "−100…150 ккал/сут",
      };
    }
    return {
      status: "optimal_gain",
      goalMode,
      rateKgPerWeek,
      ratePctPerWeek,
      badge: "Сухой набор",
      headline: `Идеальный темп набора (${pctText})`,
      detail: `За 14 дней ${rateText} — точно в целевом окне 0,25–0,5 % массы тела в неделю. Держи текущие калории и белок 1,6–2,2 г/кг.`,
      kcalDeltaHint: "Держать курс",
    };
  }

  public getStats(): BodyweightStats | null {
    const entries = this.getEntries();
    if (!entries.length) return null;

    const weights = entries.map((e) => e.weightKg);
    const minKg = Math.min(...weights);
    const maxKg = Math.max(...weights);
    const sum = weights.reduce((acc, w) => acc + w, 0);
    const averageKg = Math.round((sum / weights.length) * 10) / 10;
    const currentKg = entries[entries.length - 1].weightKg;
    const startKg = entries[0].weightKg;
    const totalChangeKg = Math.round((currentKg - startKg) * 10) / 10;

    return {
      currentKg,
      startKg,
      minKg,
      maxKg,
      averageKg,
      totalChangeKg,
      count: entries.length,
    };
  }

  public getGoal(): BodyweightGoal {
    try {
      const raw = this.storage.getItem(this.goalKey);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (this.isGoal(parsed)) return parsed;
      }
    } catch {
      // fallback
    }
    return { targetWeightKg: null, startWeightKg: null };
  }

  private isGoal(value: unknown): value is BodyweightGoal {
    if (!value || typeof value !== "object") return false;
    const goal = value as Record<string, unknown>;
    return [goal.targetWeightKg, goal.startWeightKg].every(
      (weight) =>
        weight === null ||
        (typeof weight === "number" &&
          Number.isFinite(weight) &&
          weight >= 20 &&
          weight <= 500),
    );
  }

  public setGoal(targetWeightKg: number | null): void {
    this.requireReadable();
    if (
      targetWeightKg !== null &&
      (!Number.isFinite(targetWeightKg) ||
        targetWeightKg < 20 ||
        targetWeightKg > 500)
    )
      throw new Error("Цель: от 20 до 500 кг");
    const currentStats = this.getStats();
    const startWeightKg = currentStats ? currentStats.currentKg : null;
    const goal: BodyweightGoal = { targetWeightKg, startWeightKg };
    try {
      this.storage.setItem(this.goalKey, JSON.stringify(goal));
    } catch {
      throw new Error(
        "Не удалось сохранить вес на устройстве. Данные в форме сохранены; повтори попытку.",
      );
    }
  }
}
