import { entryName, exerciseForEntry } from "../lib/catalog";
import type { SetEntry, Workout, WorkoutExercise } from "../lib/types";
import { EXERCISE_PROFILES_V3 } from "./BiomechanicsCatalogV3";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { gearFor, gearNames } from "./ExerciseGear";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { directPositions, type LengthEntry } from "./MuscleLengthMap";
import { hasCatalogGeometry } from "./SetTechnique";

// Совпадение целей и формы типовой кривой недостаточно. Группы ниже допускают сравнение
// разных снарядов при одной опоре и направлении силы, но не взаимозаменяемость рабочих весов.
const variants = new Map([
  ["bench", "flat-db-press"], ["incline-bar", "incline-db"], ["rdl", "db-rdl"], ["curl-bar", "curl"],
].flatMap(([a, b]) => [[a, a] as const, [b, a] as const]));

function geometry(entry: WorkoutExercise, set: SetEntry) {
  const profile = ExecutionIdentity.profile(entry, set);
  const standardAngle = profile?.benchAngle != null && hasCatalogGeometry(exerciseForEntry(entry), { benchAngle: profile.benchAngle });
  const fields = Object.entries(profile ?? {}).filter(([key, value]) => value != null && value !== "" && key !== "tempo" &&
    !(key === "rom" && value === "full") && !(key === "benchAngle" && standardAngle));
  return JSON.stringify([set.performedSides ?? entry.performedSides ?? "both", set.durationSeconds != null,
    fields.sort(([a], [b]) => a.localeCompare(b))]);
}

function stationKey(entry: WorkoutExercise) {
  const id = entry.machineInstanceId?.trim();
  const saved = entry.machineSnapshot;
  if (!id || (saved && saved.id !== id)) return;
  // Идентификатор не сообщает кривую сопротивления. Неравные калибровки не объединяем даже на одной станции.
  return JSON.stringify([id, saved?.model?.id, saved?.stationId, saved?.model?.mechanism, saved?.model?.loadSemantics,
    saved?.calibration?.stackRatio, saved?.calibration?.pulleyRatio]);
}

type Model = NonNullable<ReturnType<typeof directPositions>>;
export function mechanicalProfile(entry: WorkoutExercise, sets: SetEntry[], known?: Model) {
  const set = sets[0];
  if (!set) return;
  const exercise = exerciseForEntry(entry);
  const gear = gearFor(exercise);
  const model = known ?? directPositions(entry, exercise, set);
  if (!gear || !model) return;
  const id = entry.exerciseId;
  const meta = EXERCISE_PROFILES_V3[id];
  const { areas, resistance } = model;
  const side = set.performedSides ?? entry.performedSides ?? "both";
  const shape = geometry(entry, set);
  const mixed = sets.some(s => s !== set && geometry(entry, s) !== shape);
  const p = ExecutionIdentity.profile(entry, set);
  const range = p?.rom ?? "full";
  const apparatus = gear.includes("machine") || gear.includes("cable");
  const station = stationKey(entry);
  const issue = mixed ? "В одной строке меняются техника, амплитуда или сторона. Сравни подходы по отдельности."
    : range === "custom" || p?.startAngle != null || p?.endAngle != null ? "Своя амплитуда или углы без общей шкалы не позволяют сравнить весь повтор."
    : !ExecutionIdentity.supportsMax(entry, set) && range === "full" ? "При ограниченной глубине сравнение полной траектории ненадёжно."
    : areas.some(a => a.position === "unknown") ? "Не для всех прямых целей известно положение мышцы."
    : undefined;
  const flags = areas.map(a => `${a.region}:${a.position}`).sort();
  const uncertainSetup = !!entry.equipmentNote?.trim() || (apparatus ? !station : !!(entry.machineInstanceId || entry.machineSnapshot));
  const duplicateKey = issue || uncertainSetup || range !== "full" || side !== "both" ? undefined
    : JSON.stringify([variants.get(id) ?? id, resistance.group, meta.resistanceProfile, flags, shape, station]);
  const equipment = gear.length ? gear.map(key => gearNames[key]).join(" · ") : "Без обязательного инвентаря";
  const technique = mixed ? "Разные настройки подходов" : ExecutionIdentity.describe(entry, set);
  return { id, name: entryName(entry), areas, resistance, equipment, technique, issue, mixed, side, range,
    apparatus, station, duplicateKey, shape, uncertainSetup, cable: gear.includes("cable"),
    machine: gear.includes("machine"), free: gear.some(k => k === "barbell" || k === "dumbbell" || k === "ez"),
    key: JSON.stringify([id, entry.catalogRevision, shape, station, entry.equipmentNote, mixed, issue]) };
}

export type MechanicalProfile = NonNullable<ReturnType<typeof mechanicalProfile>>;
export type PairSource = Pick<LengthEntry, "workout" | "setId" | "number" | "rir" | "name">;
export type MechanicalItem = {
  profile: MechanicalProfile; count: number; sessions: Set<string>; day?: string; sources?: PairSource[];
  entries?: Set<WorkoutExercise>;
};
export type PairKind = "similar" | "different" | "unknown";
type Verdict = { kind: PairKind; reason: string };
const unknown = (reason: string): Verdict => ({ kind: "unknown", reason });
const different = (reason: string): Verdict => ({ kind: "different", reason });

/** Сначала проверяем общую задачу. Различие поз можно описать даже на двух неизвестных
 * машинах, но из этого не следует ни различие их кривых, ни преимущество одного варианта. */
function compare(a: MechanicalProfile, b: MechanicalProfile, sameSession: boolean): Verdict | undefined {
  if (!a.mixed && !b.mixed && a.side !== b.side) return;
  if (a.id === b.id && !sameSession && a.key === b.key) return;
  const common = a.areas.flatMap(left => {
    const right = b.areas.find(r => r.region === left.region);
    return right ? [{ left, right }] : [];
  });
  const motion = a.resistance.group === b.resistance.group;
  if (!motion && !common.length) return;
  if (a.issue || b.issue) return unknown(a.issue ?? b.issue!);
  if (a.duplicateKey && a.duplicateKey === b.duplicateKey) {
    if (!sameSession && a.id === b.id) return;
    return { kind: "similar", reason: a.id === b.id
      ? "Один вариант записан отдельными упражнениями с одинаковыми условиями. Проверь назначение этих серий."
      : "Совпадают движение, опора, направление силы и акцент длины. Гриф связывает руки, а гантели движутся независимо." };
  }
  const contrast = common.find(({ left, right }) => left.position !== right.position);
  if (contrast) {
    const opposite = contrast.left.position !== "neutral" && contrast.right.position !== "neutral";
    return different(`${contrast.left.label}: ${opposite ? "один вариант смещает работу к более длинному положению, второй — к более короткому." : "явный акцент длины есть только у одного варианта."}`);
  }
  if (a.range !== b.range) return different("Записаны разные участки амплитуды. Совпадение на части повтора не означает совпадения всей траектории.");
  if (a.range !== "full") return unknown("Отмечен один тип частичной амплитуды, но точные границы движения неизвестны.");
  if (!motion) return different("Есть общая прямая цель, но движения разные. Сравни опору и направление усилия в описаниях ниже.");
  if (common.length !== a.areas.length || common.length !== b.areas.length) {
    return different("Движение похоже, но различаются прямые цели. Участие мышцы в качестве помощника не заменяет прямую работу.");
  }
  if (a.shape !== b.shape) return unknown("Настройки техники отличаются. Без общей траектории нельзя считать эти варианты дублями.");
  if ((a.cable && b.free) || (b.cable && a.free)) {
    return different("Свободный вес тянет вниз, а трос — к блоку. Даже в одинаковой позе плечо силы может отличаться.");
  }
  const ids = new Set([a.id, b.id]);
  if (ids.has("squat") && ids.has("legpress")) {
    return different("В приседе удерживаешь корпус под штангой, в жиме ногами спина опирается на спинку. Профиль сопротивления платформы по весу не определить.");
  }
  if (ids.has("barbell-hip-thrust") && ids.has("glute-bridge")) {
    return different("Упор лопатками в скамью вместо пола меняет исходное положение таза и доступную амплитуду даже при том же акценте на ягодицы.");
  }
  if (ids.has("ohp-bar") && ids.has("ohp")) {
    return different("В жиме стоя корпус без опоры. В жиме гантелей сидя спинка поддерживает корпус, а руки могут двигаться независимо.");
  }
  if (a.apparatus || b.apparatus) {
    if (a.station && b.station && a.station !== b.station) return unknown("Разные станции или калибровки. По делениям стека нельзя сравнить сопротивление по ходу движения.");
    if (a.machine && b.machine) return unknown("У тренажёров могут различаться опоры, рычаги и передача. Для сравнения нужна кривая конкретной машины.");
    if (a.machine || b.machine) return unknown("Тренажёр задаёт свою траекторию. Без данных о рычагах нельзя приравнять его сопротивление к другому варианту.");
    return unknown("Угол троса зависит от высоты блока и положения тела. Одинаковое название станции не подтверждает одинаковую линию тяги.");
  }
  if (a.uncertainSetup || b.uncertainSetup) return unknown("Есть отдельная настройка оборудования. По одной пометке нельзя подтвердить одинаковые условия.");
  if (a.side !== "both") return unknown("Записана только одна сторона. Полное совпадение упражнений не оцениваем.");
  return unknown("Общей цели и типа движения недостаточно. Сверь опору, положение снаряда и траекторию.");
}

function describe(item: MechanicalItem) {
  const { profile: p, count, day, sources } = item;
  return { name: p.name, count, day, sources, equipment: p.equipment, technique: p.technique,
    areas: p.mixed ? [] : p.areas, force: p.resistance.force, limit: p.resistance.limit };
}

export function mechanicalPairs(items: MechanicalItem[]) {
  const pairs = [];
  const shown = items.slice(0, 80); // Ограничиваем число комбинаций в больших импортированных журналах.
  const cards = shown.map(describe);
  for (const [i, a] of shown.entries()) {
    const dates = [...a.sessions];
    const single = a.entries?.size === 1 ? [...a.entries][0] : undefined;
    for (let j = i + 1; j < shown.length; j++) {
      const b = shown[j];
      if (single && b.entries?.size === 1 && b.entries.has(single)) continue;
      const sameSession = dates.some(id => b.sessions.has(id));
      const verdict = compare(a.profile, b.profile, sameSession);
      if (!verdict) continue;
      const onlyTogether = sameSession && dates.length === 1 && b.sessions.size === 1;
      pairs.push({ ...verdict, sameSession, onlyTogether, total: a.count + b.count, left: cards[i], right: cards[j] });
    }
  }
  const rank = { similar: 0, different: 1, unknown: 2 };
  pairs.sort((a, b) => rank[a.kind] - rank[b.kind] || Number(b.sameSession) - Number(a.sameSession) || b.total - a.total);
  return { pairs, omitted: items.length - shown.length };
}
export type PairReport = ReturnType<typeof mechanicalPairs>;

/** Сначала собираем именно упражнения, а не все сочетания подходов. Первое появление
 * варианта в разных занятиях — частота, вторая строка в том же занятии — отдельная серия. */
export function journalPairs(rows: LengthEntry[], hardOnly = false) {
  const entries = hardOnly ? rows.filter(row => AnalyticsFacts.isHard(row)) : rows;
  const sessions = new Map<Workout, Map<WorkoutExercise, typeof entries>>();
  let unmapped = 0;
  for (const row of entries) {
    if (!row.model) { unmapped++; continue; }
    let lines = sessions.get(row.workout);
    if (!lines) { lines = new Map(); sessions.set(row.workout, lines); }
    const sources = lines.get(row.entry) ?? [];
    sources.push(row);
    lines.set(row.entry, sources);
  }
  const items = new Map<string, MechanicalItem & { sources: PairSource[]; entries: Set<WorkoutExercise> }>();
  for (const [workout, lines] of sessions) {
    const seen = new Map<string, number>();
    for (const [entry, rows] of lines) {
      const byShape = new Map<string, typeof entries>();
      for (const row of rows) {
        const shape = geometry(entry, row.set);
        const subset = byShape.get(shape) ?? [];
        subset.push(row);
        byShape.set(shape, subset);
      }
      for (const subset of byShape.values()) {
        const profile = mechanicalProfile(entry, [subset[0].set], subset[0].model);
        if (!profile) { unmapped += subset.length; continue; }
        const ordinal = seen.get(profile.key) ?? 0;
        seen.set(profile.key, ordinal + 1);
        const key = JSON.stringify([profile.key, ordinal]);
        let item = items.get(key);
        if (!item) {
          item = { profile, count: 0, sessions: new Set(), entries: new Set(), sources: [] };
          items.set(key, item);
        }
        item.entries.add(entry);
        item.count += subset.length;
        item.sessions.add(workout.id);
        for (const { setId, number, rir, name } of subset) item.sources.push({ workout, setId, number, rir, name });
      }
    }
  }
  return { ...mechanicalPairs([...items.values()]), unmapped, total: entries.length };
}
