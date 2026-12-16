/** Run: npx tsx scripts/dup-matrix-audit.ts > docs/dup-matrix-results.md */
import { pathToFileURL } from "node:url";
import { variants } from "./dup-matrices";
import { errors, lifts, replay, steps, type Observation, type Profile } from "./dup-replay";

export function* profiles(samples: number): Generator<Profile> {
  for (let i = 1; i <= samples; i++) {
    const seed = Math.imul(i, 0x9e3779b9) >>> 0;
    for (const step of steps) for (const growth of [0, 0.006] as const) {
      for (const error of errors) for (const curve of ["linear", "log"] as const) yield { seed, step, growth, error, curve };
    }
  }
}

export class Bucket {
  total = 0; hit = 0; missed = 0; zero = 0;
  eligible = 0; calibrated = 0; prior = 0; current = 0; fitted = 0; matched = 0;
  flat = 0; flatUp = 0; growing = 0; growthUp = 0; firstWeeks = 0; down = 0;

  observe(s: Observation) {
    this.total++;
    if (s.reps < s.target) this.missed++;
    else if (!s.reserve) this.zero++;
    else if (s.reserve <= 3) this.hit++;
    if (s.estimate) {
      this.eligible++;
      this.current += s.estimate.error;
      this.prior += s.estimate.priorError;
      if (s.estimate.fittedError !== null) {
        this.calibrated++;
        this.fitted += s.estimate.fittedError;
        this.matched += s.estimate.error;
      }
    }
  }

  track(growth: number, change: ReturnType<typeof replay>["changes"]["bench"]) {
    if (growth === 0) {
      this.flat++;
      if (change.up) this.flatUp++;
    } else {
      this.growing++;
      if (change.firstWeek !== null) {
        this.growthUp++;
        this.firstWeeks += change.firstWeek;
      }
    }
    if (change.down) this.down++;
  }
}

const rate = (n: number, d: number, factor = 100) => d ? (n * factor / d).toFixed(2).replace(".", ",") : "—";
const sets = (b: Bucket) => [b.total, rate(b.hit,b.total), rate(b.zero,b.total), rate(b.missed,b.total),
  rate(b.total - b.hit - b.zero - b.missed,b.total)];
const progression = (b: Bucket) => [b.flat, rate(b.flatUp,b.flat), rate(b.growthUp,b.growing), rate(b.firstWeeks,b.growthUp,1), rate(b.down,b.flat+b.growing)];
const accuracy = (b: Bucket) => [b.eligible, rate(b.current,b.eligible), rate(b.prior,b.eligible), b.calibrated, rate(b.matched,b.calibrated), rate(b.fitted,b.calibrated)];
const names = { bench: "Жим лёжа", ohp: "Жим стоя", squat: "Присед", deadlift: "Трэп-гриф" };

export function audit(samples = 16): string {
  const data = new Map<string, Bucket>();
  function bucket(key: string) {
    if (!data.has(key)) data.set(key, new Bucket());
    return data.get(key)!;
  }
  let runs = 0;
  const training = new Set([...profiles(samples)].map(p => p.seed));
  for (const profile of profiles(2 * samples)) for (const variant of variants) {
    const { observations, changes } = replay(profile, variant);
    runs++;
    const cohort = training.has(profile.seed) ? "initial" : "new";
    const shared = [variant, variant + cohort, variant + profile.step, variant + profile.error, variant + profile.curve].map(bucket);
    for (const s of observations) {
      for (const b of shared) b.observe(s);
      const role = s.top ? "top" : "back";
      bucket(variant + role).observe(s);
      bucket(variant + cohort + role).observe(s);
      bucket(variant + s.lift).observe(s);
      bucket(variant + s.lift + s.wave + role).observe(s);
      if (s.top && s.wave === 3 && s.stimulus === "S") bucket(variant + "peak").observe(s);
    }
    for (const lift of lifts) {
      for (const b of shared) b.track(profile.growth, changes[lift]);
      bucket(variant + lift).track(profile.growth, changes[lift]);
    }
  }
  const lines = ["# DUP v2 · сравнение матриц на синтетических журналах", "",
    `**${runs} прогонов** = (2 × ${samples}) профилей × 4 шага × 2 темпа × 4 варианта RIR × 2 кривые × ${variants.length} матрицы. Это повторные измерения одних и тех же профилей, не независимые атлеты.`, "",
    "Воспроизвести: `npx tsx scripts/dup-matrix-audit.ts > docs/dup-matrix-results.md`. [Условия эксперимента и ограничения](./dup-fix-tracker.md#matrix-lab). Не рекомендации по весам.", "",
    "## Исходные и отложенные профили", "",
    `Первые ${samples} профилей использовались для выбора четвёртого варианта (cautious). Вторые ${samples} — проверка без дальнейшей настройки. Обе группы синтетические, с теми же допущениями. Далее выборки объединены.`, "",
    "## Назначения", "", "Проценты от назначенных неразгрузочных подходов. Первые три категории требуют всех повторов. Недобор считается отдельно, включая ноль выполненных. Запас — из модели, не из сообщения атлета.", ""];
  const setHeader = ["Выборка", "Матрица", "Подходов", "RIR 1–3, %", "RIR 0, %", "Недобор, %", "RIR ≥4, %"];
  const head = (cols: string[]) => lines.push(`| ${cols.join(" | ")} |`, `|${cols.map(() => "---").join("|")}|`);
  function row(label: string, key: string, fields: typeof sets) {
    for (const v of variants) lines.push(`| ${label} | ${v} | ${fields(bucket(v + key)).join(" | ")} |`);
  }
  head(setHeader);
  row("Исходные · топ", "initialtop", sets); row("Исходные · откатные", "initialback", sets);
  row("Новые · топ", "newtop", sets); row("Новые · откатные", "newback", sets);
  row("Топ", "top", sets); row("Откатные", "back", sets); row("Топ S, волна 3", "peak", sets);
  for (const curve of ["linear", "log"]) row(curve, curve, sets);
  for (const step of steps) row(`Шаг ${step} кг`, String(step), sets);
  lines.push("", "## Автокоррекция по движениям", "",
    "Единица — одно движение за цикл. N отдельно для каждого темпа. «+» — хотя бы одна прибавка ТМ, «−» — хотя бы одно снижение (оба темпа). Первая неделя — средняя календарная неделя вступления прибавки в силу **только среди циклов с прибавкой при росте**. Нет события — не нулевая задержка. Прибавка при плато не доказывает прирост силы.", "");
  head(["Выборка", "Матрица", "N / темп", "+ при плато, %", "+ при росте, %", "Первая нед.", "−, %"]);
  row("Исходные", "initial", progression); row("Новые", "new", progression);
  row("Все", "", progression);
  for (const lift of lifts) row(names[lift], lift, progression);
  for (const error of errors) row(error, error, progression);
  for (const step of steps) row(`Шаг ${step} кг`, String(step), progression);
  lines.push("", "## Кривая повторений", "", "Средняя абсолютная процентная ошибка e1RM. Первые две оценки — на всех подходящих топах; последние две — строго на одних и тех же следующих топах после калибровки. Прочерк — нет наблюдений.", "");
  head(["Выборка", "Матрица", "Топы", "estimateV2, %", "k отчёта, %", "После подбора k", "estimateV2, %", "Личный k, %"]);
  row("Все", "", accuracy);
  for (const lift of lifts) row(names[lift], lift, accuracy);
  for (const curve of ["linear", "log"]) row(curve, curve, accuracy);
  lines.push("", "## По движениям, волнам и ролям", "");
  for (const lift of lifts) {
    lines.push(`### ${names[lift]}`, ""); head(setHeader);
    for (const wave of [1,2,3]) for (const role of ["top","back"]) row(`${wave} · ${role === "top" ? "топ" : "откатные"}`, lift + wave + role, sets);
    lines.push("");
  }
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(audit().trimEnd());
