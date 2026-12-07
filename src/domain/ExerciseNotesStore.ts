const STORAGE_PREFIX = "tyaga-exercise-notes-v1";
const MAX_NOTE_LENGTH = 300;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

function storageKey(accountId?: string): string {
  const scope = accountId?.trim() || "local";
  return `${STORAGE_PREFIX}:${scope}`;
}

/**
 * Закреплённые технические заметки к упражнениям (настройки сиденья, высота блока, хват, ориентиры).
 * Переносятся между тренировками и поддерживают уточнение под конкретный тренажёр.
 */
export class ExerciseNotesStore {
  static entryKey(exerciseId: string, machineInstanceId?: string): string {
    return machineInstanceId ? `${exerciseId}@${machineInstanceId}` : exerciseId;
  }

  static readAll(
    accountId?: string,
    storage: StorageLike | null = defaultStorage(),
  ): Record<string, string> {
    if (!storage) return {};
    try {
      const raw = storage.getItem(storageKey(accountId));
      if (!raw) return {};
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const clean: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof k === "string" && typeof v === "string" && v.trim()) {
          clean[k] = v.trim().slice(0, MAX_NOTE_LENGTH);
        }
      }
      return clean;
    } catch {
      return {};
    }
  }

  static get(
    exerciseId: string,
    accountId?: string,
    machineInstanceId?: string,
    storage: StorageLike | null = defaultStorage(),
  ): string {
    const all = this.readAll(accountId, storage);
    if (machineInstanceId) {
      const specific = all[this.entryKey(exerciseId, machineInstanceId)];
      if (specific) return specific;
    }
    return all[exerciseId] ?? "";
  }

  static set(
    exerciseId: string,
    note: string,
    accountId?: string,
    machineInstanceId?: string,
    storage: StorageLike | null = defaultStorage(),
  ): string {
    const clean = note.trim().slice(0, MAX_NOTE_LENGTH);
    const key = this.entryKey(exerciseId, machineInstanceId);
    const all = this.readAll(accountId, storage);
    if (clean) {
      all[key] = clean;
    } else {
      delete all[key];
    }
    try {
      storage?.setItem(storageKey(accountId), JSON.stringify(all));
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("tyaga:exercise-notes-change"));
      }
    } catch {
      // Ignore storage quota or private mode failures
    }
    return clean;
  }

  static writeAll(
    notes: Record<string, string>,
    accountId?: string,
    storage: StorageLike | null = defaultStorage(),
  ): Record<string, string> {
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(notes)) {
      if (typeof k === "string" && typeof v === "string" && v.trim()) {
        clean[k] = v.trim().slice(0, MAX_NOTE_LENGTH);
      }
    }
    try {
      storage?.setItem(storageKey(accountId), JSON.stringify(clean));
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("tyaga:exercise-notes-change"));
      }
    } catch {
      // Ignore storage quota or private mode failures
    }
    return clean;
  }
}
