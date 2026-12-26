import { checkpointDraft, parseDraft, type Draft } from "../lib/draft";
import { isCalendarDate } from "../lib/calendar";
import type { Workout } from "../lib/types";
import type { JournalBackup } from "./JournalBackup";
import { ImportChunks } from "./ImportChunks";

type Journal = ReturnType<typeof JournalBackup.create>;
type Volume = { id: string; index: number; total: number };
export type ArchivePart = Partial<Journal> & {
  format: string; version: number; exportedAt: string;
  workouts: Workout[]; draft?: Draft; volume?: Volume;
};
const utf8 = new TextEncoder();
const checkError = "Не совпала контрольная сумма копии. Выбери исходный файл без изменений.";

/** A copy is a workout, not an invitation, a tab claim or an Android alarm. */
export function draftForBackup(draft: Draft): Draft {
  const parsed = parseDraft(JSON.stringify(draft), "handoff");
  const setIds = new Set<string>();
  const validId = (id: string) => typeof id === "string" && !!id.trim() && !id.includes("\0");
  if (!parsed || !isCalendarDate(parsed.workout.date) || !validId(parsed.workout.id) ||
    parsed.workout.exercises.some(e => {
      const def = e.externalDefinition;
      if (!validId(e.exerciseId) || (e.displayNameSnapshot !== undefined && typeof e.displayNameSnapshot !== "string") ||
          (def && (def.id !== e.exerciseId || typeof def.name !== "string" || !def.recording ||
            !Array.isArray(def.primary) || !Array.isArray(def.secondary) || !Array.isArray(def.muscles)))) return true;
      return e.sets.some(s => {
        if (!validId(s.id) || setIds.has(s.id)) return true;
        setIds.add(s.id);
        return false;
      });
    })) {
    throw new Error("Не удалось прочитать черновик тренировки. Проверь файл копии.");
  }
  const { workout, startedAt, editing, manualDuration, clock, retro, resumeSet, exerciseNote, repeatRir, effortFloor } =
    checkpointDraft(parsed, Date.now(), true);
  return { workout, startedAt, editing, manualDuration, clock, retro, resumeSet, exerciseNote, repeatRir, effortFloor,
    restUntil: null, pausedRest: null };
}

/** Never grant a portable file permission to edit an existing workout by id. */
export function restoreDraft(input: Draft, idMap: Record<string, string> = {}): Draft {
  const d = draftForBackup(input);
  const mapped = (id: string) => Object.hasOwn(idMap, id) ? idMap[id] : id;
  const { updatedAt: _updated, ...workout } = d.workout;
  return {
    ...d, editing: false, restored: true, startedAt: Date.now(),
    workout: { ...workout, revision: 0, id: crypto.randomUUID(),
      exercises: workout.exercises.map(e => ({ ...e, exerciseId: mapped(e.exerciseId) })) },
    ...(d.resumeSet ? { resumeSet: { ...d.resumeSet, exerciseId: mapped(d.resumeSet.exerciseId) } } : {}),
    ...(d.exerciseNote ? { exerciseNote: { ...d.exerciseNote, exerciseId: mapped(d.exerciseNote.exerciseId) } } : {}),
  };
}

export function draftArchive(draft: Draft): ArchivePart {
  return { format: "tyaga-backup", version: 6, exportedAt: new Date().toISOString(), workouts: [], draft: draftForBackup(draft) };
}

/** Each volume can be opened separately. Never silently truncate a large journal. */
export function archiveParts(journal: Journal, draft: Draft | null, maxBytes = ImportChunks.maxNativeBytes): ArchivePart[] {
  const { workouts, ...metadata } = journal;
  const first: ArchivePart = { ...metadata, version: 6, workouts: [], ...(draft ? { draft: draftForBackup(draft) } : {}) };
  const parts: ArchivePart[] = [first];
  // Includes the checksum, volume metadata and separators, even for four-byte UTF-8 characters.
  const budget = (part: ArchivePart) => maxBytes - 256 - utf8.encode(JSON.stringify(part)).length;
  let available = budget(first);
  if (available < 0) throw new Error("Данные без тренировок превышают размер одной копии. Файл не создан.");
  for (const w of workouts) {
    const bytes = utf8.encode(JSON.stringify(w)).length + 1;
    if (available < bytes || parts[parts.length - 1].workouts.length >= ImportChunks.maxNativeWorkouts) {
      const next = { format: first.format, version: 6, exportedAt: first.exportedAt, workouts: [] };
      available = budget(next);
      if (available < bytes) throw new Error("Одна тренировка не помещается в файл. Копия не создана.");
      parts.push(next);
    }
    parts[parts.length - 1].workouts.push(w);
    available -= bytes;
  }
  if (parts.length > 1) {
    const id = crypto.randomUUID();
    parts.forEach((part, i) => { part.volume = { id, index: i + 1, total: parts.length }; });
  }
  return parts;
}

async function hash(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", utf8.encode(text));
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
}

/** Corruption check, not an authenticity claim. The order of fields is part of the v6 format. */
export async function sealArchive(part: ArchivePart) {
  const json = JSON.stringify(part);
  const file = `${json.slice(0, -1)},"sha256":"${await hash(json)}"}`;
  if (utf8.encode(file).length > ImportChunks.maxNativeBytes) throw new Error("Файл копии превышает 32 МБ.");
  return file;
}

export function decodeBackup(text: string): Record<string, unknown> {
  if (text.length > ImportChunks.maxNativeBytes || utf8.encode(text).length > ImportChunks.maxNativeBytes)
    throw new Error("Файл больше 32 МБ. Для большого журнала выбери одну часть копии.");
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new Error("Не удалось прочитать JSON."); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Нужна резервная копия Тяги в формате JSON.");
  return data as Record<string, unknown>;
}

export async function openArchive(text: string) {
  const { sha256, ...data } = decodeBackup(text);
  if (data.version === 6 || sha256 !== undefined) {
    if (data.version !== 6 || data.format !== "tyaga-backup" || typeof sha256 !== "string" ||
        sha256 !== await hash(JSON.stringify(data))) throw new Error(checkError);
    return { data, verified: true };
  }
  // Emergency downloads made before v6 contained only a raw draft.
  if (data.workout && data.version === undefined && !data.workouts)
    return { data: { version: 5, workouts: [], draft: data }, verified: false };
  return { data, verified: false };
}
