import assert from "node:assert/strict";
import test from "node:test";
import { EXERCISE_PROFILES_V3 } from "../src/domain/BiomechanicsCatalogV3";
import { editorialTechnique } from "../src/domain/LowerBodyTechnique";
import { resistanceNotes } from "../src/domain/ResistanceCatalog";
import { exerciseById } from "../src/lib/catalog";
import type { Exercise } from "../src/lib/types";

function notes(id: string) {
  const result = resistanceNotes(exerciseById(id));
  assert.ok(result, id);
  return result;
}

test("Сопротивление: каждый редакционный профиль V3 разобран без числовых оценок и предсказаний пика", () => {
  for (const id of Object.keys(EXERCISE_PROFILES_V3)) {
    const exercise = exerciseById(id);
    assert.ok(exercise, id);
    if (!editorialTechnique(exercise)) {
      assert.equal(resistanceNotes(exercise), undefined, id);
      continue;
    }
    const result = notes(id);
    assert.deepEqual(Object.keys(result).sort(), ["force", "group", "length", "limit"], id);
    assert.ok(result.group.trim());
    const parts = [result.force, result.length, result.limit];
    assert.equal(new Set(parts).size, 3, id);
    for (const text of parts) {
      assert.match(text, /[а-яё]/iu, id);
      assert.doesNotMatch(text, /\d|%|пик|максимальн|стимул|безопас|опасн|риск|SFR|undefined/i, id);
    }
  }
});

test("Группа сравнения следует движению, а не хвату, тренажёру или области зачёта объёма", () => {
  const groups = [
    ["curl", "curl-bar", "curl-preacher-ez", "curl-incline-db", "curl-reverse-ez", "hammer", "hammer-seated", "curl-cable", "curl-preacher-machine"],
    ["lateral", "lateral-cable-single", "lateral-machine"],
    ["bench", "incline-bar", "flat-db-press", "incline-db", "close-grip-bench", "chest-press-machine", "incline-chest-press-machine", "pushup"],
    ["dip-bodyweight", "dip-weighted", "seated-dip-machine"],
    ["fly", "high-cable-fly", "pec-deck-fly", "fly-db-flat"],
    ["ohp-bar", "ohp", "push-press", "shoulder-press-machine"],
    ["row", "row-v-grip", "row-single-cable", "db-row", "row-bent-bar", "row-yates", "row-chest-supported", "t-bar-row", "landmine-row", "meadows-row", "hammer-row-machine"],
    ["lat-pulldown", "pulldown-reverse", "pulldown-neutral", "pullup", "pullup-weighted", "pullup-assisted"],
    ["triceps-push", "extension-v-pushdown", "triceps-db", "extension-overhead-cable", "french-press-cable", "skullcrusher-ez"],
    ["rdl", "db-rdl", "deadlift-stiff"], ["deadlift-bar", "trap-bar-deadlift"], ["legcurl-seated", "legcurl-prone"],
    ["squat", "front-squat", "goblet", "smith-squat", "hack-squat", "pendulum-squat", "legpress", "body-squat"],
    ["calf-standing", "calf-standing-machine", "calf-legpress", "calf-seated"],
  ];
  for (const ids of groups) assert.equal(new Set(ids.map(id => notes(id).group)).size, 1, ids.join(", "));
  assert.equal(new Set(groups.map(([id]) => notes(id).group)).size, groups.length);
});

test("Сгибание рук: вертикаль свободного веса, трос и рычаг Скотта не взаимозаменяемы", () => {
  assert.match(notes("curl").force, /гантел.*горизонтальн.*локт/);
  assert.match(notes("curl-bar").limit, /гриф.*кисти.*между руками/);
  assert.match(notes("curl-cable").force, /линия троса.*локт/);
  assert.match(notes("curl-preacher-ez").force, /вертикаль EZ-грифа/);
  assert.match(notes("curl-preacher-machine").limit, /кулачка.*неизвестны/);
  assert.equal(notes("curl-preacher-ez").length, notes("curl-preacher-machine").length);
  assert.match(notes("curl-incline-db").length, /за корпус удлиняет бицепс/);
  assert.match(notes("curl-incline-db").force, /под локтем.*рычаг мал/);
});

test("Одинаковое положение плеча не задаёт момент: важны снаряд, опора и направление тяги", () => {
  assert.match(notes("lateral").force, /гантел.*рычаг.*мал/);
  assert.match(notes("lateral-cable-single").force, /трос.*поперёк/);
  assert.match(notes("lateral-machine").force, /Валик.*локоть или предплечье/);
  assert.match(notes("fly").force, /трос.*уровне груди/i);
  assert.match(notes("high-cable-fly").force, /верхнему блоку/);
  assert.match(notes("fly-db-flat").force, /гантель/);
  assert.match(notes("pec-deck-fly").limit, /рычаги.*кулачка/);
  assert.match(notes("incline-bar").force, /вниз.*спинке/);
  assert.match(notes("incline-db").force, /каждой гантели/);
  assert.match(notes("incline-chest-press-machine").limit, /передаточное отношение/);
  assert.match(notes("landmine-row").force, /блинов.*шарнира/);
  assert.match(notes("pullup-assisted").limit, /помощь, а не отягощение/);
  assert.match(notes("extension-overhead-cable").force, /верхнему блоку/);
  assert.match(notes("french-press-cable").force, /нижнему блоку/);
});

test("Ноги: положение колена, бедра и голеностопа отдельно от рычагов внешней силы", () => {
  assert.match(notes("rdl").force, /таз.*вертикали штанги/);
  assert.match(notes("db-rdl").force, /гантели.*вдоль бёдер/);
  assert.equal(notes("db-rdl").length, notes("rdl").length);
  assert.match(notes("legcurl-seated").length, /длиннее, чем лёжа/);
  assert.match(notes("legcurl-prone").length, /короче, чем сидя/);
  assert.match(notes("calf-seated").length, /колено укорачивает икроножную/);
  assert.match(notes("calf-legpress").force, /Платформа.*стоп/);
  assert.match(notes("pendulum-squat").limit, /геометрия рычага/);
});

test("Архивы, внешние, свои, непроверенные, на время и неизвестные варианты не наследуют текст по совпадению имени или ID", () => {
  const e = exerciseById("bench")!;
  const source: Exercise["source"] = {
    provider: "wger", release: "test", importedAt: "2026-01-01",
    record: { id: e.id, sourceId: 1, uuid: "test", contentHash: "test", name: e.name, nameEn: e.nameEn, language: "ru",
      instructions: "", category: "", equipment: [], muscles: [], secondaryMuscles: [], aliases: [], variationGroup: null,
      sourceUpdatedAt: "", attributions: [], adaptation: "", loggable: true },
  };
  const excluded: (Exercise | undefined)[] = [
    undefined, exerciseById("bench", 1), { ...e, catalogRevision: 1 }, { ...e, source },
    { ...e, custom: { familyId: e.familyId, declaredZones: e.primary, basedOnExerciseId: e.id } },
    { ...e, recording: { ...e.recording, type: "duration" } },
    { ...e, provenance: { ...e.provenance, reviewStatus: "source-unreviewed" } },
    { ...e, provenance: { ...e.provenance, reviewStatus: "user-declared" } },
    { ...e, provenance: { ...e.provenance, reviewStatus: "legacy-unreviewed" } },
    { ...e, id: "unknown" }, { ...e, id: "constructor" }, { ...e, id: "__proto__" },
  ];
  for (const exercise of excluded) assert.equal(resistanceNotes(exercise), undefined);
  const first = notes(e.id);
  first.force = "Изменено в клиенте";
  assert.notEqual(notes(e.id).force, first.force);
});
