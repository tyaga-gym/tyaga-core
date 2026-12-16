/** Rebuild the stage 13 report only from complete, matched, synthetic samples. */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { offsets, reporting, scenarios, schedules } from "./dup-calibration-sample";
import { lifts, steps } from "./dup-replay";
import { indices, policies, type Comparison, type Policy } from "./dup-start-sample";

const label = {manual:"Вручную", history:"Из журнала", limited:"С ограничением"};
const group = (offset: number) => offset === 0 ? "Точно" : offset < 0 ? "−5 %" : "+5 %";
const pct = (n: number, total = 1) => total ? `${(100*n/total).toFixed(2).replace(".",",")} %` : "—";

type Metric = "first"|"second"|"top"|"back"|"after";
export function summary(rows: readonly Comparison[], arm: Policy) {
  function totals(metric: Metric) {
    let n = 0, hit = 0, zero = 0, miss = 0;
    for (const r of rows) {
      const x = r[arm][metric];
      n += x.n; hit += x.hit; zero += x.zero; miss += x.miss;
    }
    return { n, hit, zero, miss };
  }
  const changed = rows.filter(r => r[arm].tm !== r.manual.tm && r.manual.top.n === 2);
  const same = (r: Comparison,k:Metric) => r.manual[k].kg.every((kg,i) => kg === r[arm][k].kg[i]);
  return { n: rows.length, first: totals("first"), second: totals("second"), top: totals("top"),
    back: totals("back"), after: totals("after"), up: rows.filter(r => r[arm].up).length,
    error: rows.reduce((sum,r) => sum+r[arm].error,0)/rows.length, changed: changed.length,
    firstSame: changed.filter(r => same(r,"first")).length,
    bothSame: changed.filter(r => same(r,"top")).length,
    allSame: changed.filter(r => same(r,"top") && same(r,"back")).length,
    afterTwo: rows.filter(r=>r[arm].after.n === 2).length };
}

export function decisions(rows: readonly Comparison[], arm: Exclude<Policy,"manual">) {
  const failed: string[] = [];
  for (const offset of offsets) {
    const part = rows.filter(r => r.profile.offset === offset);
    const a = summary(part,"manual"), b = summary(part,arm);
    for (const [key,title] of [["top","топы"],["back","откатные"]] as const) {
      if (!a[key].n || a[key].n !== b[key].n) throw Error("Unequal exposure counts");
      for (const [metric,name] of [["hit","меньше попаданий"],["miss","больше недоборов"],["zero","чаще RIR 0"]] as const) {
        if (metric === "hit" ? b[key].hit < a[key].hit : b[key][metric] > a[key][metric]) {
          failed.push(`${group(offset)}, ${title}: ${name}`);
        }
      }
    }
    for (const growth of [0,0.006]) {
      const sub = part.filter(r=>r.profile.growth === growth);
      const diff = summary(sub,arm).error - summary(sub,"manual").error;
      if (diff > 0 || (offset !== 0 && diff === 0)) failed.push(`${group(offset)}, ${growth ? "рост" : "плато"}: ошибка ТМ`);
    }
  }
  if (rows.some(r => r.profile.error === "missing" && (r.eligible || r[arm].up || r[arm].down ||
      JSON.stringify(r.manual) !== JSON.stringify(r[arm])))) failed.push("Изменение без RIR");
  return failed;
}

function load(dir:string, index:number) {
  const lines = readFileSync(`${dir}/${index}.jsonl`,"utf8").trim().split("\n");
  const expected = [...scenarios(index)];
  if (lines.length !== expected.length || lines.length !== 180) throw Error(`Incomplete index ${index}`);
  return lines.flatMap((line,i) => {
    const batch: Comparison[] = JSON.parse(line);
    if (batch.length !== lifts.length || batch.some((r,j) => r.lift !== lifts[j] ||
        JSON.stringify(r.profile) !== JSON.stringify(expected[i]) || policies.some(p=>
          r[p].top.n !== r.selected.dates.length || r[p].back.n !== r.manual.back.n || !Number.isFinite(r[p].error)))) {
      throw Error(`Bad pairing ${index}:${i+1}`);
    }
    return batch;
  });
}

function render(dir:string) {
  const [dev,rows] = [indices.slice(0,4),indices.slice(4)].map(list => list.flatMap(i=>load(dir,i)));
  const out:string[] = [];
  const line = (s="") => out.push(s);
  const table = (head:string[]) => { line(); line(`| ${head.join(" | ")} |`); line(`| ${head.map(()=>"---").join(" | ")} |`); };
  const row = (...values:(number|string)[]) => line(`| ${values.join(" | ")} |`);
  const rate = (x: ReturnType<typeof summary>["top"]) => [x.n,pct(x.hit,x.n),pct(x.zero,x.n),pct(x.miss,x.n),pct(x.n-x.hit-x.zero-x.miss,x.n)] as const;
  const full = rows.filter(r=>r.selected.dates.length===2);
  const available = rows.filter(r=>r.eligible).length;
  const count = (key:"missed"|"short"|"long") => rows.reduce((n,r)=>n+r.selected[key],0);
  const failures = [decisions(rows,"history"),decisions(rows,"limited")];
  line("# DUP v2 · Стартовый ТМ и два следующих занятия");line();
  line(`**${failures.every(f=>f.length) ? "Оба варианта не прошли критерии автоприменения." : "Результат требует отдельного рассмотрения."}** В мастере можно посмотреть журнал и добровольно выбрать источник. Правила прогрессии и действующие циклы не изменены.`);line();
  line(`[Протокол до контроля](dup-start-protocol.md) · ${dev.length/4} отладочных и ${rows.length/4} контрольных сценариев, в каждом три политики с общей историей. Ниже только контроль: ${rows.length} парных сравнений движений на 20 профилях. Это повторные моделирования, а не данные ${rows.length} разных людей. Совпадающие ветви переиспользуют результат.`);line();
  line(`Журнал доступен для ${available} из ${rows.length} движений (${pct(available,rows.length)}). В остальных случаях остаётся ручной ввод. Две даты найдены у ${full.length}, одна у ${rows.filter(r=>r.selected.dates.length===1).length}, ни одной у ${rows.filter(r=>!r.selected.dates.length).length}. До закрытия окон пропущено занятий: ${count("missed")}, исключено за короткий отдых: ${count("short")}, за длинный: ${count("long")}.`);
  line();line("## Проверка порогов");
  for (const [i,arm] of (["history","limited"] as const).entries()) {
    line();line(`**${label[arm]}: не пройдено ${failures[i].length} из 25.** ${failures[i].join("; ") || "Нет нарушений"}.`);
  }
  line();line("По 9 условий на топы и откатные, 6 на ошибку конечного ТМ, 1 на отсутствие RIR. Знаки проверяются до округления. Промах хотя бы в одном условии не компенсируется выигрышем в среднем.");
  line();line("## Две ближайшие сопоставимые даты с начала цикла");line();
  line("Одна строка — все подходы указанного вида; четыре взаимоисключающих исхода. RIR — фактический запас по модели, а не запись человека. Посещения сверяются между политиками по датам, стимулу, цели и отдыху.");
  for (const [k,title] of [["top","Топ-сеты"],["back","Откатные"]] as const) {
    line();line(`### ${title}`);
    table(["Старт","Источник","Сеты","RIR 1–3","RIR 0","Недобор","RIR > 3"]);
    for (const offset of [...offsets,null]) for (const p of policies) {
      row(offset===null ? "Все" : group(offset),label[p],...rate(summary(offset===null?rows:rows.filter(r=>r.profile.offset===offset),p)[k]));
    }
  }
  line();line("### Топ-сеты по датам и только изменённые старты");
  table(["Окно","Источник","Сеты","RIR 1–3","RIR 0","Недобор","RIR > 3"]);
  for (const k of ["first","second"] as const) for (const p of policies) row(k==="first"?"Первая":"Вторая",label[p],...rate(summary(rows,p)[k]));
  for (const p of ["history","limited"] as const) {
    const sub = rows.filter(r=>r[p].tm!==r.manual.tm);
    for (const arm of ["manual",p] as const) row(`ТМ изменён: ${label[p]}`,label[arm],...rate(summary(sub,arm).top));
  }
  line();line("### Шаг оборудования");line();
  line("Только полные окна с разным стартовым ТМ. Сравнивается вес на снаряде с ручной ветвью. Для второй даты на совпадение может повлиять и последующая прогрессия.");
  table(["Шаг, кг","Источник","Изменён ТМ","Первый топ совпал","Оба топа совпали","Все веса совпали"]);
  for (const step of [...steps,null]) for (const p of ["history","limited"] as const) {
    const s = summary(step===null?rows:rows.filter(r=>r.profile.step===step),p);
    row(step??"Все",label[p],s.changed,s.firstSame,s.bothSame,s.allSame);
  }
  line();line("## Что происходит после старта");line();
  line("В каждой ячейке — доля движений хотя бы с одной прибавкой / средняя абсолютная относительная ошибка конечного ТМ против 90 % силы на десятой неделе.");
  table(["Старт","Сила","Вручную","Из журнала","С ограничением"]);
  for (const offset of offsets) for (const growth of [0,0.006]) {
    const sub = rows.filter(r=>r.profile.offset===offset && r.profile.growth===growth);
    row(group(offset),growth?"Рост":"Плато",...policies.map(p=>{const s=summary(sub,p);return `${pct(s.up,s.n)} / ${pct(s.error)}`;}));
  }
  line();line("### Первые два сопоставимых топ-сета с момента вступления первой прибавки в силу");line();
  line("Состав групп разный. Описание, не оценка эффекта прибавки; у поздних прибавок окно может быть неполным.");
  table(["Источник","Была прибавка","Две даты","Сеты","RIR 1–3","RIR 0","Недобор","RIR > 3"]);
  for (const p of policies) { const s = summary(rows,p);row(label[p],s.up,s.afterTwo,...rate(s.after)); }
  line();line("## Разрезы контроля");line();
  line("В ячейке — доля топов в RIR 1–3 / доля недоборов на откатных в первом окне / ошибка конечного ТМ. Оси пересекаются, строки нельзя складывать.");
  table(["Группа","Движений","Вручную","Из журнала","С ограничением"]);
  for (const v of [...reporting,...schedules,...lifts,...steps]) {
    const sub = rows.filter(r=>r.profile.error===v || r.profile.schedule===v || r.lift===v || r.profile.step===v);
    row(typeof v==="number"?`${v} кг`:v,sub.length,...policies.map(p=>{const s=summary(sub,p);return `${pct(s.top.hit,s.top.n)} / ${pct(s.back.miss,s.back.n)} / ${pct(s.error)}`;}));
  }
  line();line("## Воспроизведение");line();
  line("```sh\nmkdir -p artifacts/dup-start/samples\nseq 201 224 | xargs -P 3 -n 1 sh -c 'node --import tsx scripts/dup-start-sample.ts \"$1\" > \"artifacts/dup-start/samples/$1.jsonl\"' _\nnode --import tsx scripts/dup-start-report.ts > docs/dup-start-results.md\n```");
  line();line("Сила задаётся извне. Синтетика не измеряет безопасность, приверженность или причинный эффект нагрузки. Истинный запас и ошибка оценки у реального человека неизвестны. Из эксперимента нельзя вывести, что ручной ввод всегда точнее журнала.");
  return out.join("\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(render(process.argv[2] ?? "artifacts/dup-start/samples"));
