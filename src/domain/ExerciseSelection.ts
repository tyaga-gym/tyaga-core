import { addCalendarDays } from "../lib/calendar";
import { entrySpec, EXERCISES, exerciseForEntry, progressKey } from "../lib/catalog";
import type { Routine, Workout, WorkoutExercise } from "../lib/types";
import { adaptationJournal, completePlanVisit } from "./AdaptationHistory";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { exerciseEffectiveness, type EffectRow } from "./ExerciseEffectiveness";
import { findFits, matchesLimit } from "./ExerciseFit";
import { fitCue } from "./ExerciseFitCues";
import { regularSet, resultContext } from "./ExerciseResults";
import { editorialTechnique } from "./LowerBodyTechnique";
import { mechanicalProfile, type MechanicalProfile } from "./MechanicalPairs";
import { phaseHistory } from "./PhaseHistory";
import type { ProgramReview, ReviewInput } from "./ProgramReview";
import { reviewRestrictions } from "./ReviewChanges";
import { workRows, type ReviewLine } from "./ReviewEvidence";

// Сначала разрешаем редакции всего журнала. Перенос записи в другой день программы
// не должен оставлять её старую версию ни в источниках, ни в оценке результата.
function dayHistory(input: ReviewInput, today: string, from: string) {
  const now = new Date(input.nowMs);
  const { timeZone } = input;
  const byDay = new Map<string, Workout[]>();
  for (const w of adaptationJournal(input.workouts, today, timeZone, now, from)) {
    if (!w.routineId) continue;
    const group = byDay.get(w.routineId) ?? [];
    group.push(w);
    byDay.set(w.routineId, group);
  }
  const cache = new Map<string, Map<string, EffectRow>>();
  return (day: Routine, entry: WorkoutExercise): { effect?: EffectRow; mismatch?: string } => {
    const rows = workRows(entry);
    const source = exerciseForEntry(entry);
    if (!rows.length || entry.externalDefinition || !editorialTechnique(source) || source.catalogRevision !== entry.catalogRevision) {
      return { mismatch: "Для этой версии упражнения нет проверенных правил сравнения." };
    }
    const context = resultContext(entry, rows[0], source.recording);
    if (day.exercises.filter(e => e.exerciseId === entry.exerciseId).length !== 1 || entry.supersetId ||
      rows.some(s => !regularSet(s) || s.laidV2?.plan || !ExecutionIdentity.supportsMax(entry, s) || resultContext(entry, s, source.recording) !== context)) {
      return { mismatch: "Сверь строки плана. Повторы упражнения, разные варианты техники, частичную амплитуду и особые серии не объединяем." };
    }
    const own = byDay.get(day.id) ?? [];
    if (!cache.has(day.id)) {
      const report = exerciseEffectiveness(own, { today, timeZone, now });
      cache.set(day.id, new Map(report.rows.map(r => [r.series.key, r])));
    }
    const effect = cache.get(day.id)!.get(progressKey(entry, rows[0]));
    if (!effect || effect.series.context !== context) {
      return { mismatch: "Нет совпадения с этим днём программы. Проверь технику, сторону, станцию и способ записи веса." };
    }
    if (!effect.issue || effect.issue === "history") {
      const selected = new Set(effect.visits.map(v => v.workout));
      const first = effect.visits[0].workout.date;
      if (effect.visits.some(v => !completePlanVisit(v, entry.exerciseId, rows.length)) || own.some(w => w.date >= first &&
        !selected.has(w) && w.exercises.some(e => e.exerciseId === entry.exerciseId && e.sets.some(s => !s.warmup)))) {
        return { mismatch: "Состав рабочих подходов в журнале отличается от плана или по ходу серии менялся вариант. Не сравниваем часть занятия с целым." };
      }
    }
    return { effect };
  };
}

// Ощущения относятся только к показанным занятиям. Старые отметки до паузы
// не должны объяснять нынешнее плато, даже если у них совпал ключ техники.
function phaseFor(effect: EffectRow, today: string, pause?: string) {
  if (effect.issue && effect.issue !== "history") return;
  const { visits, series } = effect;
  const proof = new Set(visits);
  const byLoad = new Map([...series.byLoad].map(([load, list]) => [load, list.filter(v => proof.has(v))]));
  return phaseHistory({ ...series, byLoad }, { today, pause });
}

function alternative(input: ReviewInput, entry: WorkoutExercise, model: MechanicalProfile,
  exclude: Set<string>, duplicates: Set<string>, improvingPeer: boolean) {
  const source = exerciseForEntry(entry);
  if (!source || model.issue || model.range !== "full" || model.side !== "both") return;
  const execution = ExecutionIdentity.profile(entry, workRows(entry)[0]);
  const { profile = {}, available, limits, nowMs, focus } = input;
  const fits = findFits({ source, execution, profile, pool: EXERCISES, excluded: exclude, nowMs }, { available, limits });
  const support = fitCue(source, profile, execution)?.advantage;
  for (const { exercise, cue, gear, force, limit } of fits.items) {
    const sample = { id: "preview", done: false, warmup: false, weight: 0, reps: 1, rir: null };
    const next = mechanicalProfile({ ...entrySpec(exercise.id), sets: [sample] }, [sample]);
    if (!next || next.issue || (next.duplicateKey && duplicates.has(next.duplicateKey))) continue;
    // Совпадения общей зоны или одного движителя недостаточно. Сохраняем ВСЕ прямые цели.
    if (next.areas.length !== model.areas.length || next.areas.some(a => !model.areas.some(b => a.region === b.region)) ||
      (focus && !next.areas.some(a => a.region === focus))) continue;
    const contrast = next.areas.find(a => model.areas.some(b => a.region === b.region && a.position !== b.position));
    const differentForce = (model.free && next.cable) || (model.cable && next.free);
    const machine = model.free && next.machine;
    const reason = (!support && cue?.advantage) || (contrast && `${contrast.label}: ${contrast.reason}`) ||
      (improvingPeer && differentForce && "Вместо второго похожего движения можно сравнить вертикальную тягу веса и тягу вдоль троса.") ||
      (improvingPeer && machine && "Вместо второго похожего движения со свободным весом можно проверить траекторию тренажёра.");
    if (reason) return { id: exercise.id, name: exercise.name, gear, force, limit, reason, cue: cue?.text };
  }
}

export type SelectionKind = "keep" | "check" | "consider" | "observe";
export type SelectionRow = {
  line: ReviewLine; kind: SelectionKind; reason: string; model?: MechanicalProfile;
  cue?: ReturnType<typeof fitCue>; phase?: ReturnType<typeof phaseFor>; effect?: EffectRow;
  peers: ReviewLine[]; option?: ReturnType<typeof alternative>;
};

/** Разбор строк уже показанной недели. У подбора нет черновика и переноса весов.
 * Результат упражнения сравнивается только с его же историей, а не с весом соседа. */
export function exerciseSelection(input: ReviewInput, plan: ProgramReview) {
  const today = plan.from;
  const from = addCalendarDays(today, -83);
  const history = dayHistory(input, today, from);
  const blocked = reviewRestrictions(plan.recovery, input);
  const exclude = new Set([...blocked, ...(input.excluded ?? []), ...plan.lines.map(l => l.id)]);
  const duplicates = new Set<string>();
  type Candidate = Pick<SelectionRow, "line" | "effect" | "model"> & { entry?: WorkoutExercise; pause?: string; mismatch?: string };
  const candidates = plan.lines.map((line): Candidate => {
    const days = input.routines.filter(d => d.id === line.routineId);
    const day = days.length === 1 ? days[0] : undefined;
    const entry = day?.exercises[line.index];
    if (!entry || !day || entry.exerciseId !== line.id) return { line, mismatch: "Не удалось однозначно определить версию программы." };
    const rows = workRows(entry);
    const model = mechanicalProfile(entry, rows);
    if (model?.duplicateKey) duplicates.add(model.duplicateKey);
    const pause = plan.alert ?? plan.pause ?? (day.cycle || day.periodization || day.eightDayCycle ? "Этим днём управляет цикл. Показываем только записи."
      : input.excluded?.has(line.id) ? "Упражнение исключено из рекомендаций."
      : blocked.has(line.id) ? "Сначала проверь восстановление и отметки о дискомфорте. Советы по движению приостановлены."
      : !model ? "Нет проверенного описания механики движения."
      : input.limits?.some(k => !matchesLimit(line.id, model.resistance.group, k)) ? "Упражнение не проходит выбранные ограничения движения." : undefined);
    return { line, entry, model, pause, ...history(day, entry) };
  });
  const rows = candidates.map(({ line, entry, model, pause, effect, mismatch }): SelectionRow => {
    const peers = plan.groups.find(g => g.rows.includes(line))?.rows.filter(l => l !== line) ?? [];
    const phase = effect && phaseFor(effect, today, pause);
    const cue = !pause && entry && !mismatch && fitCue(exerciseForEntry(entry), input.profile ?? {}, ExecutionIdentity.profile(entry, workRows(entry)[0]));
    const base = { line, peers, model, effect, phase, cue: cue || undefined };
    const decide = (kind: SelectionKind, reason: string, option?: SelectionRow["option"]): SelectionRow => ({ ...base, kind, reason, option });
    if (pause || mismatch || !entry || !model || !effect || effect.issue) return decide("observe", pause ?? mismatch ?? "");
    if (effect.kind === "gain") return decide("keep", "Прибавка удержалась в двух последних тренировках без потери повторов или запаса в других подходах.");
    if (effect.kind === "reserve") return decide("keep", "Вес и повторы те же, но запас вырос. Это повод сохранить вариант и продолжить наблюдение.");
    if (effect.kind === "plateau") {
      const peer = candidates.find(c => peers.includes(c.line) && !c.pause && c.effect?.kind === "gain");
      if (peers.length && !peer) return decide("check", "У похожих движений нет явного лидера по динамике. Проверь, разные ли у них задачи, прежде чем менять одно из них.");
      const option = alternative(input, entry, model, exclude, duplicates, !!peer);
      if (option) return decide("consider", peer ? `В похожем упражнении «${peer.line.name}» есть прибавка. Если задачи совпадают, можно оставить его и сравнить другой вариант вместо этого.`
        : "Если цель — прибавить, а не удержать результат, можно сравнить другой вариант после проверки техники и восстановления.", option);
      return decide("check", "Сверь цель, технику и восстановление. Подходящей замены с явным отличием при текущих условиях нет.");
    }
    if (effect.kind === "loss") return decide("check", "В двух последних тренировках результат ниже. Сначала сверь отдых, нагрузку и самочувствие: спад не доказывает, что упражнение не подходит.");
    if (phase?.trial) return decide("check", "Трудный участок повторяется. Сначала проверь движение на разминке, не меняя упражнение.");
    return decide("check", effect.kind === "steady" ? "Результат держится. Для вывода о плато не хватает времени или усилия близко к пределу."
      : "Изменения веса, повторов и запаса не дают однозначного результата. Сравни следующие занятия в тех же условиях.");
  });
  return { rows, from, through: today };
}
