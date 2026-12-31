import assert from "node:assert/strict";
import test from "node:test";
import { armReach, personalArmGuide, relativeGrip, upperBodyGuide } from "../src/domain/ArmGuide";
import { BiomechanicsProfileStore } from "../src/domain/BiomechanicsProfile";
import { BiomechanicalMuscleAgent } from "../src/domain/BiomechanicalMuscleAgent";
import { ExerciseSwap } from "../src/domain/ExerciseSwap";
import { ExecutionProfile } from "../src/domain/ExecutionProfile";
import { ExecutionIdentity } from "../src/domain/ExecutionIdentity";
import { HistoryInsights } from "../src/domain/HistoryInsights";
import { KinematicMuscleSolver } from "../src/domain/KinematicMuscleSolver";
import { SEED_KINEMATICS_74 } from "../src/domain/KinematicSeed74";
import { regionalVolume, volumeEntry } from "../src/domain/RegionalVolume";
import { hasCatalogGeometry, recordedTechnique, ROW_GRIPS, techniqueNote, withSetTechnique } from "../src/domain/SetTechnique";
import { exerciseById, makeWorkout, type ExecutionProfile as Profile } from "../src/lib/model";

const measurements = { upperArmCm: 40, forearmCm: 30, armCm: 78 };
const bio = { longLevers: false, biacromialCm: 40, measurements };
const press = { pressElbows: "moderate", gripWidthCm: 60, elbowFlexionDeg: 90 } as const;

test("Сгибание от прямой руки: длина до запястья, не до хвата. Пропуски не заполняются", () => {
  assert.equal(armReach(measurements, 0)?.reach, 70);
  assert.equal(armReach(measurements, 90)?.reach, 50);
  assert.equal(armReach(measurements, 90)?.difference, 20);
  assert.equal(armReach({ upperArmCm: 35, forearmCm: 35 }, 90)?.reach.toFixed(1), "49.5");
  for (const angle of [undefined, -1, 150.5, 151, NaN, Infinity]) assert.equal(armReach(measurements, angle), undefined);
  assert.equal(armReach({ forearmCm: 30, armCm: 78 }, 90), undefined);
  assert.equal(armReach({ ...measurements, upperArmCm: 0 }, 90), undefined);
  for (const upperArmCm of [10, 25.3, 65]) for (const forearmCm of [10, 28.1, 65]) {
    let last = Infinity;
    for (let angle = 0; angle <= 150; angle++) {
      const model = armReach({ upperArmCm, forearmCm }, angle)!;
      assert.ok(model.reach > 0 && model.reach < last && model.difference >= 0);
      assert.ok(Math.abs(model.reach ** 2 - (upperArmCm ** 2 + forearmCm ** 2 + 2 * upperArmCm * forearmCm * Math.cos(angle * Math.PI / 180))) < 1e-8);
      last = model.reach;
    }
  }
});

test("Вертикальное предплечье — отдельное условие: разная высота кисти при одинаковом расстоянии до плеча", () => {
  const other = { ...bio, measurements: { upperArmCm: 30, forearmCm: 40 } };
  const first = personalArmGuide("bench", press, bio)!;
  const second = personalArmGuide("bench", press, other)!;
  assert.equal(first.cue, second.cue);
  assert.match(first.explanation, /Если предплечье вертикально.*30 см выше плеча/);
  assert.match(second.explanation, /40 см выше плеча/);
  const wide = personalArmGuide("bench", { ...press, gripWidthCm: 110 }, other)!;
  assert.match(wide.explanation, /модель с вертикальным предплечьем не подходит/);
  assert.doesNotMatch(wide.explanation, /выше плеча/);
  assert.doesNotMatch(personalArmGuide("row", press, other)!.explanation, /вертикально|выше плеча/);
});

test("Отношение ширин и смещение каждой кисти не задают локти или образцовый хват", () => {
  assert.deepEqual(relativeGrip(60, 40), { ratio: 1.5, offset: 10 });
  assert.deepEqual(relativeGrip(40, 50), { ratio: 0.8, offset: -5 });
  assert.deepEqual(relativeGrip(40.5, 40.5), { ratio: 1, offset: 0 });
  for (const shoulder of [undefined, 0, NaN, 61]) assert.equal(relativeGrip(60, shoulder), undefined);
  assert.equal(relativeGrip(151, 40), undefined);
  const tip = personalArmGuide("bench", press, bio)!;
  assert.match(tip.cue, /1,50× ширины плеч.*10 см наружу.*90°.*50 см.*20 см/);
  assert.doesNotMatch(tip.cue, /норма|безопас|рекоменду|оптимал|%/);
  assert.match(tip.explanation, /не ход грифа/);
  const shoulders = { biacromialCm: 40 };
  assert.equal(personalArmGuide("bench", { grip: "узкий" }, shoulders), undefined);
  assert.equal(personalArmGuide("bench", {}, { biacromialCm: null, measurements: { armCm: 66 } }), undefined);
  assert.match(personalArmGuide("bench", {}, bio)!.cue, /укажи сгибание локтя внизу жима/);
  assert.match(personalArmGuide("row", {}, bio)!.cue, /в конце тяги/);
  assert.match(personalArmGuide("db-row", press, { biacromialCm: null, measurements: { upperArmCm: 40 } })!.cue, /длину предплечья/);
  assert.match(personalArmGuide("row", { gripWidthCm: 40 }, shoulders)!.cue, /Кисти на ширине плеч/);
});

test("Фильтр техники: опора, один снаряд, независимые локти, старая траектория только из известного шаблона", () => {
  const mixed: Profile = { ...press, elbowPath: "tucked", benchAngle: 30, torsoAngle: 45 };
  const read = (id: string, p = mixed) => recordedTechnique(exerciseById(id), p);
  for (const id of ["bench", "incline-bar"]) assert.deepEqual(read(id), { ...press, benchAngle: 30 });
  assert.deepEqual(read("close-grip-bench"), press);
  for (const id of ["flat-db-press", "incline-db", "row-single-cable", "db-row"]) {
    assert.equal(read(id)?.gripWidthCm, undefined);
    assert.equal(read(id)?.elbowFlexionDeg, 90);
    assert.doesNotMatch(personalArmGuide(id, mixed, bio)!.cue, /ширины плеч/);
  }
  assert.deepEqual(read("row-bent-bar"), { torsoAngle: 45, elbowPath: "tucked", gripWidthCm: 60, elbowFlexionDeg: 90 });
  assert.deepEqual(read("row", { gripWidthCm: 60 }), { gripWidthCm: 60 });
  assert.equal(read("row-chest-supported", { grip: ROW_GRIPS.wide, gripWidthCm: 60 })?.elbowPath, "flared");
  assert.equal(read("row-chest-supported", { grip: ROW_GRIPS.wide, elbowPath: "tucked" })?.elbowPath, "tucked");
  assert.equal(read("row", { grip: ROW_GRIPS.wide }), undefined);
  for (const id of ["squat", "legpress", "lat-pulldown", "dip-weighted", "ohp", "chest-press-machine"]) {
    assert.equal(read(id, press), undefined);
    assert.equal(upperBodyGuide(id, press, bio), undefined);
  }
  const bench = exerciseById("bench")!;
  assert.equal(recordedTechnique({ ...bench, catalogRevision: 1 }, press), undefined);
  assert.equal(recordedTechnique({ ...bench, custom: { familyId: bench.familyId, declaredZones: ["chest"] } }, press), undefined);
});

test("Акцент жима и тяги: ширина не меняет скамью, замеры не меняют роли и объём", () => {
  const guide = (id: string, p: Profile) => upperBodyGuide(id, p, bio)!;
  assert.match(guide("bench", { ...press, benchAngle: 60 }).accent, /передней дельте/);
  assert.match(guide("incline-bar", press).accent, /верх груди/);
  assert.match(guide("bench", { ...press, gripWidthCm: 38 }).path, /трицепс может участвовать/);
  assert.doesNotMatch(guide("incline-bar", { ...press, gripWidthCm: 38 }).path, /трицепс может участвовать/);
  assert.match(guide("bench", { pressElbows: "tucked" }).path, /трицепсу/);
  assert.match(guide("bench", { pressElbows: "flared" }).path, /грудные/);
  assert.match(guide("row", { elbowPath: "flared" }).accent, /Задняя дельта/);
  assert.match(guide("row", { elbowPath: "tucked" }).accent, /широчайшие/);
  assert.match(guide("bench", { ...press, rom: "shortened_partial" }).length, /сокращённой/);
  const [entry] = makeWorkout(["bench"]).exercises;
  entry.execution = { ...press, tempo: "3-0-1" };
  const first = entry.sets[0];
  const changed = withSetTechnique(first, { gripWidthCm: 40.5, elbowFlexionDeg: 0 });
  const reset = withSetTechnique(changed, { gripWidthCm: undefined });
  const key = (set: typeof first) => ExecutionIdentity.key(entry, set);
  assert.equal(new Set([first, changed, reset].map(key)).size, 3);
  assert.equal(key(withSetTechnique(reset, { elbowFlexionDeg: undefined })), key(first));
  assert.equal(ExecutionIdentity.profile(entry, reset)?.gripWidthCm, 60);
  assert.match(ExecutionIdentity.describe(entry, changed), /умеренно разведены · Хват 40,5 см · Сгибание локтя 0°/);
  assert.match(techniqueNote(press), /Хват 60 см/);
  assert.equal(hasCatalogGeometry(exerciseById("bench"), { elbowFlexionDeg: 0 }), false);
  const entries = [first, changed, reset].map(set => volumeEntry(entry, set));
  const report = regionalVolume(entries);
  assert.equal(report.workingSets, 3);
  assert.equal(report.unratedStretchSets, 3);
  const chest = report.volumes.find(r => r.region === "chest_mid_lower")!;
  assert.equal(chest.direct, 3);
  assert.equal(chest.sources.length, 3);
  assert.equal(report.volumes.find(r => r.region === "triceps_lateral_medial")!.indirect, 3);
  assert.doesNotMatch(JSON.stringify(entries), /upperArmCm|forearmCm|biacromialCm|measurements/);
  const swapped = ExerciseSwap.rename({ ...entry, sets: [changed] }, exerciseById("row-bent-bar")!);
  assert.deepEqual(swapped.execution, { tempo: "3-0-1" });
  assert.equal(swapped.sets[0].execution, undefined);
  assert.equal(ExerciseSwap.routineSets([changed], exerciseById("rdl")!)[0].execution, undefined);
});

test("Карточка не выдаёт отличающийся хват или угол одного подхода за общую технику", () => {
  const [e] = makeWorkout(["bench"]).exercises;
  e.execution = { ...press };
  e.sets[1].execution = { ...press, gripWidthCm: 40, elbowFlexionDeg: 0 };
  const snapshot = structuredClone(e);
  const cue = (i?: number) => BiomechanicsProfileStore.workoutCue(exerciseById("bench"), bio, e, i == null ? undefined : e.sets[i]);
  assert.match(cue(0)!, /1,50×.*50 см/);
  assert.match(cue(1)!, /1,00×.*70 см/);
  assert.match(cue()!, /разная техника/);
  assert.doesNotMatch(cue()!, /1,50×|1,00×|90°|50 см|укажи сгибание/);
  assert.deepEqual(e, snapshot);
  e.sets[1].warmup = true;
  assert.equal(cue(), cue(0));
  assert.doesNotMatch(BiomechanicsProfileStore.workoutCue(exerciseById("bench"), { longLevers: true, biacromialCm: 42 }, e)!, /около 63 см/);
});

test("Рекорд сравнивает только одинаковую технику, смена личных замеров меняет подсказку, но не историю", () => {
  const log = (day: number, weight: number, plan?: Profile, actual?: Profile) => {
    const time = new Date(Date.UTC(2026, 9, day, 12));
    const w = makeWorkout(["bench"], [], "UTC", true, time);
    const [e] = w.exercises;
    e.execution = plan;
    e.sets = [{ ...e.sets[0], done: true, warmup: false, weight, reps: 5, rir: 1, execution: actual }];
    return w;
  };
  const old = log(1, 50);
  const planned = log(2, 60, press);
  const narrow = log(3, 70, press, { gripWidthCm: 40 });
  const repeat = log(4, 65, undefined, press);
  const history = [repeat, narrow, planned, old];
  const snapshot = structuredClone(history);
  const records = HistoryInsights.records(history);
  assert.deepEqual([...records.keys()], [repeat.id]);
  const insights = HistoryInsights.exercises(repeat, history);
  assert.equal(insights[0].previousDate, planned.date);
  const cue = (width: number) => BiomechanicsProfileStore.workoutCue(exerciseById("bench"), { ...bio, biacromialCm: width }, repeat.exercises[0]);
  assert.notEqual(cue(40), cue(45));
  assert.deepEqual(HistoryInsights.records(history), records);
  assert.deepEqual(HistoryInsights.exercises(repeat, history), insights);
  assert.deepEqual(history, snapshot);
});

test("Строгий парсер параметров и защита от переноса антропометрии в технику", () => {
  for (const p of [{ gripWidthCm: 4.9 }, { gripWidthCm: 150.1 }, { gripWidthCm: 40.56 }, { gripWidthCm: "50" },
    { elbowFlexionDeg: null }, { elbowFlexionDeg: -1 }, { elbowFlexionDeg: 151 }, { elbowFlexionDeg: 90.5 },
    { pressElbows: "__proto__" }, { pressElbows: "" }, { pressElbows: ["flared"] }]) assert.throws(() => ExecutionProfile.parse(p));
  assert.deepEqual(ExecutionProfile.parse({ ...bio, ...press, ...measurements }), press);
  for (const p of [{ gripWidthCm: 5, elbowFlexionDeg: 0 }, { gripWidthCm: 150, elbowFlexionDeg: 150 }]) assert.deepEqual(ExecutionProfile.parse(p), p);
});

test("Агент: только жимы и горизонтальные тяги, траектория имеет приоритет над хватом, но не над углом", () => {
  const a = new BiomechanicalMuscleAgent();
  const resolve = (queryText: string) => a.resolveOffline({ queryText });
  const variant = (q: string) => BiomechanicalMuscleAgent.armGuideVariant(resolve(q));
  assert.equal(variant("Жим штанги лёжа"), "bench");
  assert.equal(variant("Жим штанги лёжа узким хватом"), "close-grip-bench");
  assert.equal(variant("Жим штанги лёжа узким хватом в Смите"), undefined);
  assert.equal(resolve("Жим лёжа, 30 кг, хват 45 см, локти 45°").descriptor.geometry.benchAngleDeg, 0);
  assert.equal(resolve("Жим на скамье 45°, хват 30 см").descriptor.geometry.benchAngleDeg, 45);
  assert.equal(resolve("Жим штанги под 60°").descriptor.geometry.benchAngleDeg, 60);
  assert.equal(variant("Жим лёжа на скамье с обратным наклоном"), undefined);
  assert.equal(variant("Жим гантелей лёжа"), "flat-db-press");
  assert.equal(variant("Тяга гантели в наклоне"), "db-row");
  assert.equal(resolve("Тяга гантели в наклоне").descriptor.profile.laterality, "unilateral");
  assert.equal(variant("Тяга штанги в наклоне"), "row-bent-bar");
  for (const q of ["Гакк-присед", "тяга верхнего блока", "lat-pulldown", "Жим лёжа в Смите", "ohp", "dip-weighted", "Жим", "Тяга в тренажёре"]) assert.equal(variant(q), undefined, q);
  const apply = KinematicMuscleSolver.applyExecutionProfile;
  const row = SEED_KINEMATICS_74.row;
  assert.deepEqual(apply(row, press), row);
  assert.equal(apply(row, { grip: ROW_GRIPS.wide, elbowPath: "tucked" }).geometry.shoulderPlaneDeg, 15);
  assert.equal(apply(row, { elbowPath: "flared", shoulderPlaneDeg: 20 }).geometry.shoulderPlaneDeg, 20);
  assert.deepEqual(apply(SEED_KINEMATICS_74.bench, { elbowPath: "tucked", ...press }), SEED_KINEMATICS_74.bench);
});
