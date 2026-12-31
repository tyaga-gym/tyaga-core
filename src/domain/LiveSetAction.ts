import type { Draft } from "../lib/draft";
import { LaidV2Log } from "./LaidV2Log";
import { liveSetAdvice, type LiveContext, type LiveSetAdvice } from "./LiveSetAdvice";
import { ManualSetEdits } from "./ManualSetEdits";
import { WorkoutFlow } from "./WorkoutFlow";

/** A target is a TOTAL from the last checkmark. Never restart, unpause, or shorten a timer. */
export function extendLiveRest(draft: Draft, advice: LiveSetAdvice, now: number): Draft {
  const { decision, at, source, next } = advice;
  if (decision.kind !== "rest" || draft.restSourceSetId !== source || draft.restFocus?.setId !== next ||
      draft.restStartedAt !== at || now < at || (draft.restUntil === null && draft.pausedRest === null)) return draft;
  const deadline = at + decision.seconds * 1000;
  const current = draft.pausedRest !== null ? now + draft.pausedRest * 1000 : draft.restUntil!;
  if (current >= deadline || deadline <= now) return draft;
  const seconds = Math.ceil((deadline - now) / 1000);
  return { ...draft, restPlannedSec: decision.seconds,
    ...(draft.pausedRest !== null ? { pausedRest: seconds } : { restUntil: deadline }),
    setPauses: draft.setPauses?.map(p => p.source === source && p.next === next && p.at === at ? { ...p, seconds: decision.seconds } : p),
  };
}

/** Re-evaluate the exact suggestion at tap time. Never use propagation or edit a completed result. */
export function applyLiveAdvice(draft: Draft, advice: LiveSetAdvice, context: LiveContext): Draft {
  const { decision, source, next } = advice;
  if (decision.kind === "hold" || JSON.stringify(liveSetAdvice(draft, context)) !== JSON.stringify(advice)) return draft;
  if (decision.kind === "rest") return extendLiveRest(draft, advice, context.now);
  const dropped = decision.kind === "finish" ? decision.drop : decision.drop ? [decision.drop] : [];
  if (!dropped.length && decision.kind === "ease" && decision.kg === undefined) return draft;
  const exercises = draft.workout.exercises.map(entry => !entry.sets.some(s => s.id === source) ? entry : {
    ...entry, sets: entry.sets.map(s => {
      if (dropped.includes(s.id)) return { ...s, droppedBy: "stop_set" as const };
      if (s.id === next && decision.kind === "ease" && decision.kg !== undefined) return LaidV2Log.withLoad(entry, s, decision.kg);
      return s;
    }),
  });
  const target = new WorkoutFlow(exercises).after(source)?.position;
  const focus = target && { exerciseId: target.entry.exerciseId, setId: target.set.id };
  return { ...draft, workout: { ...draft.workout, exercises },
    ...(draft.restFocus && dropped.includes(draft.restFocus.setId) ? { restFocus: focus } : {}),
    ...(draft.resumeSet && dropped.includes(draft.resumeSet.setId) ? { resumeSet: focus } : {}),
  };
}

/** Only revert the changed fields while this is still the latest result. Keep clock and unrelated edits. */
export function undoLiveAdvice(draft: Draft, advice: LiveSetAdvice): Draft {
  const { decision, at, next, source } = advice;
  if ((decision.kind !== "ease" && decision.kind !== "finish") || draft.lastSetEnd?.setId !== source ||
      draft.lastSetEnd.at !== at || draft.editing || draft.retro || draft.manualDuration || draft.effortFloor) return draft;
  const dropped = decision.kind === "finish" ? decision.drop : decision.drop ? [decision.drop] : [];
  const entry = draft.workout.exercises.find(e => e.sets.some(s => s.id === source && s.done));
  const row = entry?.sets.find(s => s.id === next);
  if (!entry || !row || row.done || row.laidV2?.startedAt || row.warmup || row.laidV2?.plan ||
      LaidV2Log.context(entry, row) !== advice.execution ||
      ManualSetEdits.unchecked(new WorkoutFlow([entry]).positions, draft.manualSetEdits).some(p => p.set.id === next) ||
      dropped.some(id => !entry.sets.some(s => s.id === id && s.droppedBy === "stop_set" && !s.done && !s.laidV2?.startedAt)) ||
      (decision.kind === "ease" && (row.droppedBy || LaidV2Log.load(entry, row) !== (decision.kg ?? advice.load)))) return draft;
  const sets = entry.sets.map(s => {
    if (dropped.includes(s.id)) return { ...s, droppedBy: undefined };
    return s === row && decision.kind === "ease" && decision.kg !== undefined ? LaidV2Log.withLoad(entry, s, advice.load) : s;
  });
  const focus = { exerciseId: entry.exerciseId, setId: next };
  return { ...draft, workout: { ...draft.workout, exercises: draft.workout.exercises.map(e => e === entry ? { ...e, sets } : e) },
    ...(decision.kind === "finish" && draft.restSourceSetId === source ? { restFocus: focus } : {}),
    ...(decision.kind === "finish" ? { resumeSet: focus } : {}),
  };
}
