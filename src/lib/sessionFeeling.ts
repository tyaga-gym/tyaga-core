// Личная отметка на устройстве. В данные тренировки, экспорт и ленту напарников не попадает.
const key = (account: string, id: string) => `tyaga-session-feel-v1:${account}:${encodeURIComponent(id)}`;
export const feelings = ["Не отмечено", "Очень тяжело", "Тяжело", "Обычно", "Хорошо", "Отлично"];

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function feeling(account: string, id: string, storage?: Store) {
  if (!account || !id) return 0;
  try {
    const n = Number((storage ?? localStorage).getItem(key(account, id)));
    return Number.isInteger(n) && n > 0 && n < feelings.length ? n : 0;
  } catch { return 0; }
}

export function saveFeeling(account: string, id: string, n: number, storage?: Store) {
  if (!account || !id || !Number.isInteger(n) || n < 0 || n >= feelings.length) return false;
  try {
    const store = storage ?? localStorage;
    if (n) store.setItem(key(account, id), String(n));
    else store.removeItem(key(account, id));
    if (typeof window !== "undefined") window.dispatchEvent(new Event("tyaga:feel"));
    return true;
  } catch { return false; }
}
