import type { Workout } from "../lib/types";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type PendingItem = {
  workout: Workout;
  queuedAt: string;
  /** Последний отказ сервера (конфликт версий, 4xx): тренировка остаётся в очереди, данные не теряются. */
  error?: string;
  /** 409 содержит полную серверную запись либо явный null, если запись удалили. */
  conflict?: { current: Workout | null; copyId: string };
};
export type PendingDecision = "server" | "copy";
export type QueueChange = "saved" | "stale" | "failed";

/**
 * Завершённые тренировки, которые не удалось отправить из-за отсутствия связи (R03-REQ04).
 * Лежат на устройстве, привязаны к аккаунту, переживают перезагрузку и уходят на сервер сами.
 * Повторная отправка безопасна: `PUT /api/workouts` с тем же id и тем же содержимым возвращает уже
 * записанную тренировку (сервер сравнивает содержимое), поэтому дублей нет. Сохраняется ровно то
 * содержимое, которое отправлялось, — без пересчёта длительности.
 */
export class PendingWorkouts {
  constructor(
    private storage: () => Store | null = () => (typeof localStorage === "undefined" ? null : localStorage),
    private accountId: string,
  ) {}

  static key(accountId: string) {
    return `tyaga-pending-workouts:${accountId}`;
  }
  private store() {
    try { return this.storage(); } catch { return null; }
  }

  private read(): PendingItem[] | null {
    try {
      const store = this.store();
      if (!store) return null;
      const raw = store.getItem(PendingWorkouts.key(this.accountId));
      const items = raw === null ? [] : JSON.parse(raw) as PendingItem[];
      return Array.isArray(items) && items.every((i) => i && typeof i.workout?.id === "string") ? items : null;
    } catch { return null; }
  }
  list(): PendingItem[] { return this.read() ?? []; }
  private write(items: PendingItem[]) {
    try {
      const store = this.store();
      if (!store) return false;
      if (!items.length) store.removeItem(PendingWorkouts.key(this.accountId));
      else store.setItem(PendingWorkouts.key(this.accountId), JSON.stringify(items));
      return true;
    } catch { return false; }
  }

  /** Ставит тренировку в очередь (та же тренировка заменяется). `false` — хранилище не приняло. */
  add(workout: Workout, now = new Date()) {
    const items = this.read();
    if (!items) return false;
    const prior = items.find((i) => i.workout.id === workout.id);
    if (prior?.conflict) return false;
    // Ответ на предыдущий PUT не должен убрать новую правку даже в той же миллисекунде.
    const queuedAt = new Date(Math.max(+now, (Date.parse(prior?.queuedAt ?? "") || 0) + 1)).toISOString();
    return this.write([...items.filter((i) => i !== prior), { workout, queuedAt }]);
  }
  /** Удаление и повторная постановка в ту же миллисекунду могут дать одинаковый queuedAt. */
  private static matches(item: PendingItem, id: string, expected?: string | PendingItem) {
    if (item.workout.id !== id) return false;
    if (expected === undefined) return true;
    if (typeof expected === "string") return item.queuedAt === expected;
    return item.queuedAt === expected.queuedAt && JSON.stringify(item.workout) === JSON.stringify(expected.workout);
  }
  private change(id: string, expected: string | PendingItem | undefined, replace: (item: PendingItem) => PendingItem | null | undefined): QueueChange {
    const items = this.read();
    if (!items) return "failed";
    const at = items.findIndex((i) => PendingWorkouts.matches(i, id, expected));
    if (at < 0) return "stale";
    const next = replace(items[at]);
    if (next === undefined) return "stale";
    if (next === null) items.splice(at, 1);
    else items[at] = next;
    return this.write(items) ? "saved" : "failed";
  }
  remove(id: string, expected?: string | PendingItem) {
    return this.change(id, expected, (item) => item.conflict ? undefined : null);
  }
  fail(id: string, message: string, expected?: string | PendingItem, current?: Workout | null) {
    return this.change(id, expected, (item) => item.conflict ? undefined : {
      ...item, error: message,
      ...(current === undefined ? {} : { conflict: { current, copyId: crypto.randomUUID() } }),
    });
  }
  clearError(id: string) {
    return this.change(id, undefined, (item) => item.conflict ? undefined : { ...item, error: undefined });
  }
  /** Одной записью либо принимаем сервер, либо заменяем устаревший PUT на неизменяемый PUT копии.
   * Никаких запросов до успешной записи: при квоте/старом диалоге выбор не совершён. */
  resolve(expected: PendingItem, decision: PendingDecision): QueueChange {
    return this.change(expected.workout.id, expected.queuedAt, (item) => {
      if (!item.conflict || item.conflict.copyId !== expected.conflict?.copyId) return undefined;
      if (decision === "server") return null;
      const workout: Workout = { ...item.workout, id: item.conflict.copyId, revision: 0,
        name: `${item.workout.name.slice(0, 112)} (копия)`, createdAt: item.queuedAt };
      delete workout.updatedAt;
      return { workout, queuedAt: item.queuedAt };
    });
  }

  /** Конфликты не переотправляются даже вручную: сначала нужен выбор версии. */
  async send(put: (workout: Workout) => Promise<Workout>, onSent: (saved: Workout) => void, manual = false) {
    let sent = 0;
    const items = this.read();
    if (!items) return { sent, storageError: true };
    for (const expected of items) {
      if (expected.conflict || (expected.error && !manual)) continue;
      // Пока ждали предыдущий PUT, другую запись могли удалить, изменить или пометить конфликтной.
      const latest = this.read();
      if (!latest) return { sent, storageError: true };
      const item = latest.find((i) => PendingWorkouts.matches(i, expected.workout.id, expected));
      if (!item || item.conflict || (item.error && !manual)) continue;
      let saved: Workout;
      try {
        saved = await put(item.workout);
      } catch (e) {
        if (PendingWorkouts.isRetryable(e) || PendingWorkouts.needsSignIn(e)) break;
        const apiError = e as { status?: number; data?: { current?: Workout | null } } | null;
        const current = apiError?.status === 409 ? apiError.data?.current : undefined;
        const result = this.fail(item.workout.id, e instanceof Error ? e.message : "Сервер не принял тренировку", expected,
          current === null || (current?.id === item.workout.id && Array.isArray(current.exercises)) ? current : undefined);
        if (result === "failed") return { sent, storageError: true };
        continue;
      }
      const result = this.remove(item.workout.id, expected);
      if (result === "failed") return { sent, storageError: true };
      if (result === "saved") { onSent(saved); sent++; }
    }
    return { sent, storageError: false };
  }

  /**
   * Журнал для экрана: тренировка из очереди заменяет серверную с тем же id (правка, ещё не ушедшая),
   * если сервер не успел записать более новую ревизию (потерянный ответ на отправку).
   */
  static merge(stored: Workout[], items: PendingItem[]) {
    if (!items.length) return stored;
    const queued = new Map(items.map((i) => [i.workout.id, i.workout]));
    const kept = stored.filter((w) => {
      const q = queued.get(w.id);
      return !q || (w.revision ?? 0) > (q.revision ?? 0);
    });
    const shown = items.map((i) => i.workout).filter((q) => !kept.some((w) => w.id === q.id));
    return [...shown, ...kept].sort((a, b) => b.date.localeCompare(a.date));
  }

  /**
   * Ошибка «нет связи или сервер недоступен» — тренировку нужно оставить в очереди и повторить.
   * Отказ сервера (4xx) повторять молча нельзя: он останется в очереди с понятной ошибкой.
   */
  static isRetryable(error: unknown) {
    if (!(error instanceof Error) || error.name === "AbortError" || (error as { deviceWriteFailed?: boolean }).deviceWriteFailed) return false;
    const status = (error as { status?: unknown }).status;
    return typeof status !== "number" || status === 408 || status === 429 || status >= 500;
  }
  /** Сессия истекла: отправка подождёт нового входа, ошибкой это не считается. */
  static needsSignIn(error: unknown) {
    return (error as { status?: unknown } | null)?.status === 401;
  }
}
