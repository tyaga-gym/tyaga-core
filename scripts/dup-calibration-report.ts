/** Run `node --import tsx scripts/dup-calibration-report.ts [samples-directory]`.
 * Without a directory this generates all paired replays in memory. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { indices, offsets, paired, reporting, scenarios, schedules, setCounts, type Comparison } from "./dup-calibration-sample";
import { lifts, steps } from "./dup-replay";

function load(index: number, directory?: string) {
  const profiles = Array.from(scenarios(index));
  if (!directory) return profiles.flatMap(paired);
  const lines = readFileSync(join(directory, `${index}.jsonl`), "utf8").trim().split("\n");
  if (lines.length !== profiles.length) throw Error(`Missing pairs in ${index}`);
  return lines.flatMap((line, i) => {
    const pairs = JSON.parse(line) as Comparison[];
    if (pairs.length !== lifts.length || pairs.some((p, j) =>
      p.lift !== lifts[j] || JSON.stringify(p.profile) !== JSON.stringify(profiles[i]))) throw Error(`Wrong profile: ${index}:${i}`);
    return pairs;
  });
}

type Arm = Comparison["baseline"];
export function summarize(pairs: Comparison[]) {
  const count = (key: "baseline" | "candidate") => {
    const result = { n: pairs.length, up: 0, down: 0, performance: 0, error: 0,
      top: setCounts([]), back: setCounts([]), next: setCounts([]) };
    for (const pair of pairs) {
      const arm = pair[key];
      result.up += +arm.up;
      result.down += +arm.down;
      result.performance += +arm.performance;
      result.error += arm.error;
      for (const k of ["top", "back", "next"] as const) {
        const t = result[k], s = arm[k];
        t.n += s.n;
        t.hit += s.hit;
        t.zero += s.zero;
        t.miss += s.miss;
        t.reps += s.reps;
      }
    }
    return result;
  };
  const a = count("baseline"), b = count("candidate");
  if (!pairs.length || a.top.n !== b.top.n || a.back.n !== b.back.n || a.next.n !== b.next.n) throw Error("Unpaired set counts");
  return { a, b };
}

const pct = (n: number) => (n * 100).toFixed(2).replace(".", ",") + "%";
const rate = (n: number, d: number) => d ? pct(n / d) : "—";
const pairRate = (a: number, b: number, n: number) => `${rate(a,n)} → ${rate(b,n)}`;
const liftTitles = { bench: "Жим лёжа", ohp: "Жим стоя", squat: "Присед", deadlift: "Трэп-гриф" };
const reportTitles = { exact: "Точный RIR", noise: "Шум ±1", "bias+1": "RIR +1", "bias-1": "RIR −1", missing: "Нет RIR" };
const scheduleTitles = { full: "Все занятия", rest: "Разный отдых", missed: "Пропуски" };

type Group = [string, Comparison[]];
const gateGroups = (rows: Comparison[]): Group[] => [
  ["Все", rows],
  ...lifts.map((l): Group => [liftTitles[l], rows.filter(x => x.lift === l)]),
  ...steps.map((s): Group => [`Шаг ${String(s).replace(".", ",")} кг`, rows.filter(x => x.profile.step === s)]),
];

export function failures({ a, b }: ReturnType<typeof summarize>, growing: boolean, strict: boolean) {
  const reasons = [];
  if (growing ? b.up < a.up : (strict ? b.up >= a.up : b.up > a.up)) reasons.push("прибавки");
  for (const k of ["top", "back"] as const) {
    if (b[k].miss > a[k].miss) reasons.push(`недобор: ${k}`);
    if (b[k].zero > a[k].zero) reasons.push(`RIR 0: ${k}`);
  }
  return reasons;
}

const head = "| Срез | Движений | С прибавкой | Со снижением | С прибавкой по динамике¹ | Ошибка ТМ² |\n|---|---:|---|---|---|---|";
function row(name: string, rows: Comparison[]) {
  const { a, b } = summarize(rows);
  return `| ${name} | ${a.n} | ${pairRate(a.up,b.up,a.n)} | ${pairRate(a.down,b.down,a.n)} | ${pairRate(a.performance,b.performance,a.n)} | ${pairRate(a.error,b.error,a.n)} |`;
}
function setRow(label: string, a: Arm["top"], b: Arm["top"]) {
  return `| ${label} | ${a.n} | ${a.reps} → ${b.reps} | ${pairRate(a.hit,b.hit,a.n)} | ${pairRate(a.miss,b.miss,a.n)} | ${pairRate(a.zero,b.zero,a.n)} |`;
}
const setHead = "| Выборка | Подходов | Повторов | RIR 1–3 | Недобор | План при RIR 0 |\n|---|---:|---|---|---|---|";
const offsetLabel = (n: number) => n === 0 ? "Верный старт" : n < 0 ? "ТМ −5%" : "ТМ +5%";

export function report(rows: Comparison[]) {
  const dev = rows.filter(x => indices.slice(0, 8).some(i => x.profile.seed === (Math.imul(i, 0x9e3779b9) >>> 0)));
  const control = rows.filter(x => !dev.includes(x));
  const main = control.filter(x => x.profile.offset === 0);
  const gate = ["| Контроль, верный старт | Сила | Прибавки | Топ: недобор | Топ: RIR 0 | Откат: недобор | Откат: RIR 0 | Провал |", "|---|---|---|---|---|---|---|---|"];
  const sections: string[] = [];
  let failed = 0;
  for (const growth of [0, 0.006]) {
    const trend = growth ? "Рост" : "Плато";
    const data = control.filter(x => x.profile.growth === growth);
    const current = main.filter(x => x.profile.growth === growth);
    for (const [label, group] of gateGroups(current)) {
      const totals = summarize(group);
      const errs = failures(totals, !!growth, label === "Все");
      if (errs.length) failed++;
      const { a, b } = totals;
      const sets = (["top", "back"] as const).map(k => `${a[k].miss} → ${b[k].miss} | ${a[k].zero} → ${b[k].zero}`);
      gate.push(`| ${label} | ${trend} | ${a.up} → ${b.up} из ${a.n} | ${sets.join(" | ")} | ${errs.join(", ") || "—"} |`);
    }
    sections.push(`## ${trend} · ${growth ? "+0,6% каждую неделю" : "базовая сила постоянна"}`, "", head);
    for (const offset of offsets) sections.push(row(offsetLabel(offset), data.filter(x => x.profile.offset === offset)));
    sections.push("", "### Верный старт · по одному изменяемому фактору", "", head);
    for (const error of reporting) sections.push(row(reportTitles[error], current.filter(x => x.profile.error === error)));
    for (const schedule of schedules) sections.push(row(scheduleTitles[schedule], current.filter(x => x.profile.schedule === schedule)));
    sections.push("", "### Все назначения и первая разница в ТМ", "", setHead);
    const { a, b } = summarize(current);
    sections.push(setRow("Все топ-сеты", a.top,b.top), setRow("Все откатные", a.back,b.back),setRow("Первый топ с разным ТМ", a.next,b.next));
    const same = current.filter(x => x.sameLoad).length;
    if (same < a.next.n) {
      const changed = summarize(current.filter(x => !x.sameLoad && x.baseline.next.n));
      sections.push(setRow("Из них с разным весом",changed.a.next,changed.b.next));
    }
    sections.push("", `ТМ различался на будущей дате в ${a.next.n} из ${a.n} пар. Из них у ${same} вес после округления совпал (${rate(same,a.next.n)}).`, "");
  }
  const sets = summarize(rows).a;
  const devNormal = dev.filter(x => x.profile.offset === 0);
  return ["# DUP v2 · проверка фильтра прибавок", "", `**${failed ? "Не заменять действующий алгоритм" : "Критерии стенда выполнены, нужен отдельный аудит"}.** Не пройдено строк: ${failed} из ${gate.length - 2}. [Протокол и пороги](./dup-calibration-protocol.md) · [решение](./dup-fix-tracker.md#calibration-lab).`, "",
    `${rows.length / 4} пар десятинедельных циклов (${rows.length / 2} прогонов), ${rows.length} пар «движение за цикл», ${2 * (sets.top.n + sets.back.n)} рабочих назначений вне разгрузки. 8 синтетических профилей для отладки и 32 новых для контроля. По 180 условий на профиль, без реальных журналов. Повторные условия одного профиля зависимы.`, "",
    "Везде **действующая v2 → фильтр**. Ниже только контроль, кроме отдельного блока отладки. Каждая доля прибавок или снижений — хотя бы одно изменение на движение за цикл. Это не доля атлетов. Один цикл может включать оба направления. Пропущенные тренировки не добавляют подходов. В режиме разного отдыха изменена только пауза перед топом.", "",
    "¹ На обеих датах улучшились фактические веса или повторы относительно более ранних подходов того же типа без ухудшения остальных показателей. Метка не доказывает прирост силы. В базе подсчитана постфактум на момент предложения и не участвует в решении. ² Средняя абсолютная относительная ошибка итогового ТМ против 90% базовой силы последней недели.", "",
    "## Условия допуска · целые числа", "", ...gate, "", ...sections,
    "## Отладка · не входит в контроль", "", head, row("Плато", devNormal.filter(x => !x.profile.growth)), row("Рост", devNormal.filter(x => x.profile.growth)), "",
    "## Воспроизведение", "", "Node.js 24, из корня проекта: `node --import tsx scripts/dup-calibration-report.ts`. Для параллельного запуска — по одному `node --import tsx scripts/dup-calibration-sample.ts N > DIR/N.jsonl` для каждого N от 101 до 140, затем `node --import tsx scripts/dup-calibration-report.ts DIR`. Файлы должны быть получены из одной версии кода.", ""].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(report(indices.flatMap(i => load(i, process.argv[2]))));
}
