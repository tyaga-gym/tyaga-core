import assert from "node:assert/strict";
import test from "node:test";
import { BiomechanicsProfileStore } from "../src/domain/BiomechanicsProfile";
import { JournalBackup } from "../src/domain/JournalBackup";
import { measurementSummary, parseLeverInput } from "../src/domain/LeverMeasurements";
import { UserPreferences } from "../src/domain/UserPreferences";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
}

const sample = { femurCm: 45.5, tibiaCm: 40, torsoCm: 55, armCm: 60, ankleLeftCm: 0, ankleRightCm: 8.3 };
const prefs = (leverMeasurements?: unknown) => UserPreferences.normalize({ leverMeasurements });

test("Замеры рычагов: старый формат, некорректный блок и явная очистка различаются", () => {
  for (const raw of [undefined, [], false, {}, { extra: 1 }, { armCm: "50" }, { tibiaCm: 14.9 }, { ankleRightCm: 30.1 }]) {
    assert.equal(Object.hasOwn(prefs(raw), "leverMeasurements"), false);
  }
  assert.equal(prefs(null).leverMeasurements, null);
  assert.deepEqual(prefs({ femurCm: 15, armCm: 100, ankleLeftCm: 0, ankleRightCm: 30, tibiaCm: 40.55, extra: 1 }).leverMeasurements,
    { femurCm: 15, armCm: 100, ankleLeftCm: 0, ankleRightCm: 30 });
});

test("Плечо и предплечье: границы и десятые, сравнение только двух замеров одной руки", () => {
  for (const key of ["upperArmCm", "forearmCm"] as const) {
    assert.equal(parseLeverInput(key, " "), undefined);
    assert.equal(parseLeverInput(key, "10"), 10);
    assert.equal(parseLeverInput(key, "65,0"), 65);
    assert.equal(parseLeverInput(key, " 34,5 "), 34.5);
    assert.equal(parseLeverInput(key, "27.1"), 27.1);
    for (const raw of ["0", "9,9", "65.1", "27,25", "2e1", "33 см"]) assert.equal(parseLeverInput(key, raw), null);
    for (const invalid of [0, 9.9, 65.1, 21.22, NaN, "30", null]) {
      assert.deepEqual(prefs({ ...sample, [key]: invalid }).leverMeasurements, sample);
    }
  }
  const summary = (upperArmCm?: number, forearmCm?: number) => measurementSummary({ upperArmCm, forearmCm }).join(" ");
  assert.match(summary(34.5, 27.1), /Плечо на 7,4 см длиннее предплечья.*запястье примерно на 27,1 см выше локтя/);
  assert.match(summary(26.5, 27.1), /на 0,6 см короче предплечья/);
  assert.match(summary(28, 28), /одинаковой длины/);
  assert.match(summary(34.5), /длину предплечья/);
  assert.match(summary(undefined, 27.1), /длину плеча/);
  assert.doesNotMatch(summary(34.5), /выше локтя|длиннее|короче/);
});

test("Сегменты руки, длина до хвата и ширина плеч независимы, в том числе при выключенном режиме", () => {
  const store = memoryStorage();
  const id = "upper-profile";
  const read = () => BiomechanicsProfileStore.read(store, id);
  const settings = { longLevers: false, biacromialCm: 40.5 };
  const segments = { upperArmCm: 34.5, forearmCm: 27.1 };
  // Старый профиль с длиной до хвата не даёт ни длину плеча, ни длину предплечья.
  store.setItem(`tyaga-biomechanics-profile-v1:${id}`, JSON.stringify({ ...settings, measurements: sample }));
  assert.deepEqual(read(), { ...settings, measurements: sample });
  const merged = JournalBackup.mergePreferences(UserPreferences.readLocal(id, store), prefs(segments));
  assert.deepEqual(merged.merged.leverMeasurements, { ...sample, ...segments });
  assert.equal(merged.conflicts, 0);
  UserPreferences.writeLocal(id, merged.merged, store);
  assert.deepEqual(read(), { ...settings, measurements: { ...sample, ...segments } });
  assert.equal(BiomechanicsProfileStore.trySave({ ...settings, measurements: { ...segments, forearmCm: 65.1 } }, store, id), null);
  assert.deepEqual(read().measurements, { ...sample, ...segments });
  BiomechanicsProfileStore.save({ ...settings, measurements: segments }, store, id);
  assert.deepEqual(read(), { ...settings, measurements: segments });
  const restored = JournalBackup.preferences(JSON.parse(JSON.stringify(UserPreferences.readLocal(id, store))))!;
  assert.deepEqual(restored.leverMeasurements, segments);
  assert.equal(restored.biacromialCm, 40.5);
  assert.equal(restored.longLevers, false);
  BiomechanicsProfileStore.save({ ...settings, biacromialCm: null }, store, id);
  assert.deepEqual(read(), { longLevers: false, biacromialCm: null, measurements: segments });
  BiomechanicsProfileStore.save({ ...settings, measurements: undefined }, store, id);
  assert.deepEqual(read(), settings);
  assert.equal(UserPreferences.readLocal(id, store).leverMeasurements, null);
});

test("Профиль, настройки и резервная копия: замеры принадлежат только своему аккаунту, старый снимок их не сбрасывает", () => {
  const store = memoryStorage();
  const read = (id: string) => UserPreferences.readLocal(id, store);
  const profile = { longLevers: true, biacromialCm: 41.5, measurements: sample };
  BiomechanicsProfileStore.save(profile, store, "a");
  assert.deepEqual(read("a").leverMeasurements, sample);
  assert.equal(Object.hasOwn(read("b"), "leverMeasurements"), false);
  const restored = JournalBackup.preferences(JSON.parse(JSON.stringify(read("a"))))!;
  const newStore = memoryStorage();
  UserPreferences.writeLocal("a", restored, newStore);
  assert.deepEqual(BiomechanicsProfileStore.read(newStore, "a"), profile);
  UserPreferences.writeLocal("a", UserPreferences.normalize({ biacromialCm: 39, longLevers: false }), store);
  assert.deepEqual(BiomechanicsProfileStore.read(store, "a"), { ...profile, biacromialCm: 39, longLevers: false });
  UserPreferences.writeLocal("b", prefs({ armCm: 59 }), store);
  UserPreferences.writeLocal("a", prefs(null), store);
  assert.equal(BiomechanicsProfileStore.read(store, "a").measurements, undefined);
  assert.equal(read("a").leverMeasurements, null);
  UserPreferences.writeLocal("a", prefs(), store);
  assert.equal(read("a").leverMeasurements, null);
  assert.deepEqual(read("b").leverMeasurements, { armCm: 59 });
  assert.equal(store.getItem(BiomechanicsProfileStore.key()), null);
  UserPreferences.writeLocal("fresh", prefs(null), store);
  assert.equal(read("fresh").leverMeasurements, null);
});

test("Импорт замеров дополняет пропуски, отдельно разрешает конфликты и учитывает явное удаление", () => {
  const local = prefs({ femurCm: 45, ankleLeftCm: 0 });
  const incoming = prefs({ femurCm: 50, ankleRightCm: 5 });
  const kept = JournalBackup.mergePreferences(local, incoming);
  assert.deepEqual(kept.merged.leverMeasurements, { femurCm: 45, ankleLeftCm: 0, ankleRightCm: 5 });
  assert.equal(kept.settingsChanged, true);
  assert.equal(kept.conflicts, 1);
  const replaced = JournalBackup.mergePreferences(local, incoming, true);
  assert.deepEqual(replaced.merged.leverMeasurements, { femurCm: 50, ankleLeftCm: 0, ankleRightCm: 5 });
  assert.deepEqual(local.leverMeasurements, { femurCm: 45, ankleLeftCm: 0 });
  assert.deepEqual(JournalBackup.mergePreferences(local, prefs(), true).merged.leverMeasurements, local.leverMeasurements);
  assert.equal(JournalBackup.mergePreferences(local, local).settingsChanged, false);
  assert.equal(JournalBackup.mergePreferences(prefs(), local).settingsChanged, true);
  assert.deepEqual(JournalBackup.mergePreferences(local, prefs(null)).merged.leverMeasurements, local.leverMeasurements);
  assert.equal(JournalBackup.mergePreferences(local, prefs(null), true).merged.leverMeasurements, null);
  assert.equal(JournalBackup.mergePreferences(prefs(null), local).merged.leverMeasurements, null);
  assert.deepEqual(JournalBackup.mergePreferences(prefs(null), local, true).merged.leverMeasurements, local.leverMeasurements);
});
