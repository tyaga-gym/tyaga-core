import test from "node:test";
import assert from "node:assert/strict";
import { BiomechanicsEngine } from "../src/domain/BiomechanicsEngine";
import { EquipmentStepPolicy } from "../src/domain/EquipmentStepPolicy";
import { IntraSessionAutoregulator } from "../src/domain/IntraSessionAutoregulator";
import { LaidDupPlan } from "../src/domain/LaidDupPlan";
import { LaidV2Log } from "../src/domain/LaidV2Log";
import { LaidV2Progression } from "../src/domain/LaidV2Progression";
import { buildAuxProgressionHint } from "../src/domain/laidDupGuidance";
import { ProgressionEngine, toProgressionInventory } from "../src/domain/ProgressionEngine";
import { TrainingProgram } from "../src/domain/TrainingProgram";
import { makeExerciseEntry, makeSets } from "../src/lib/model";
import type { Routine, SetEntry, Workout } from "../src/lib/types";

const START = "2026-11-30";
const MAXES = { squat: 100, bench: 80, deadlift: 120, ohp: 50 };

function makeCycle() {
  return LaidDupPlan.routines({
    version: "v2",
    maxes: MAXES,
    extras: true,
    light: true,
    startMonday: START,
  });
}

function logSet(
  base: SetEntry,
  patch: Partial<SetEntry>,
  opts: { measured?: boolean; restSeconds?: number; rirSource?: "explicit" } = {},
): SetEntry {
  const restSeconds = opts.restSeconds ?? LaidV2Log.target(base)?.restSeconds ?? 90;
  const rirSource = opts.rirSource ?? (patch.rir === null || patch.rir === undefined ? undefined : "explicit");
  const laidV2: NonNullable<SetEntry["laidV2"]> = {
    ...base.laidV2,
    ...(rirSource ? { rirSource } : {}),
    startedAt: 10_000_000,
    endedAt: 10_010_000,
    ...(opts.measured === false
      ? {}
      : {
          rest: {
            source: "measured" as const,
            ...(base.laidV2?.plan?.index === 0
              ? { globalSeconds: restSeconds, warmupSeconds: restSeconds }
              : { sameSeconds: restSeconds }),
          },
        }),
  };
  if (!rirSource) delete laidV2.rirSource;
  if (opts.measured === false) delete laidV2.rest;
  return {
    ...base,
    done: true,
    ...patch,
    laidV2,
  };
}

function completeDay(
  cycle: Routine[],
  routine: Routine,
  date: string,
  history: Workout[],
  custom: Record<string, (sets: SetEntry[]) => SetEntry[]> = {},
): Workout {
  const w = new TrainingProgram(routine).start(history, "UTC", date, date, { cycle });
  return {
    ...w,
    exercises: w.exercises.map((e) => {
      const fn = custom[e.exerciseId];
      if (fn) return { ...e, sets: fn(e.sets) };
      return {
        ...e,
        sets: e.sets.map((s) =>
          logSet(s, {
            weight: s.weight || 40,
            rir: 2,
          }),
        ),
      };
    }),
  };
}

test("Week 1 target.loadKg=0 accessories and Pull 2 are comparable and progress into Week 2", () => {
  const cycle = makeCycle();
  const push2 = cycle.find((r) => r.periodization!.day === "push2")!;
  const pull2 = cycle.find((r) => r.periodization!.day === "pull2")!;
  const legs1 = cycle.find((r) => r.periodization!.day === "legs1")!;

  const w1Legs1 = completeDay(cycle, legs1, "2026-11-30", [], {
    "leg-extension": (sets) =>
      sets.map((s, idx) => logSet(s, { weight: 40, reps: idx === 0 ? 16 : 15, rir: 3 })),
  });
  const legExtW1 = w1Legs1.exercises.find((e) => e.exerciseId === "leg-extension")!;
  assert.equal(LaidV2Progression.loadComparable(legExtW1, legExtW1.sets[0]), true);
  assert.equal(LaidV2Progression.upgradeAllowed(legExtW1, legExtW1.sets[0]), true);

  // Push 2 W1 incline-db (12 reps) at 20 kg x 16 reps, RIR 3 -> W2 (6 reps) must scale weight UP (> 20 kg)
  const w1Push2 = completeDay(cycle, push2, "2026-12-05", [w1Legs1], {
    "incline-db": (sets) => sets.map((s) => logSet(s, { weight: 20, reps: 16, rir: 3 })),
  });
  // Pull 2 W1 row-chest-supported (10/12 reps) at 50 kg x 16 reps, RIR 3 -> W2 (6/8 reps) must scale UP (> 50 kg)
  const w1Pull2 = completeDay(cycle, pull2, "2026-12-06", [w1Legs1, w1Push2], {
    "row-chest-supported": (sets) => sets.map((s) => logSet(s, { weight: 50, reps: 16, rir: 3 })),
  });
  // Mid-week W2 session so there is no 7-day detraining gap before 2026-12-13
  const w2Legs1 = completeDay(cycle, legs1, "2026-12-07", [w1Legs1, w1Push2, w1Pull2]);

  const hist = [w1Legs1, w1Push2, w1Pull2, w2Legs1];
  const w2Push2 = new TrainingProgram(push2).start(hist, "UTC", "2026-12-12", "2026-12-12", { cycle });
  const inclineW2 = w2Push2.exercises.find((e) => e.exerciseId === "incline-db")!;
  assert.ok(inclineW2.sets[0].weight > 20, `expected incline-db W2 > 20 kg after 20x16 RIR3, got ${inclineW2.sets[0].weight}`);

  const w2Pull2 = new TrainingProgram(pull2).start(hist, "UTC", "2026-12-13", "2026-12-13", { cycle });
  const rowW2 = w2Pull2.exercises.find((e) => e.exerciseId === "row-chest-supported")!;
  assert.ok(rowW2.sets[0].weight > 50, `expected pull2 row W2 > 50 kg after 50x16 RIR3, got ${rowW2.sets[0].weight}`);
});

test("upgradeAllowed and waveLoad accept RIR >= 4 (2+ RIR) and 15+ reps without stalling weight", () => {
  const cycle = makeCycle();
  const pull2 = cycle.find((r) => r.periodization!.day === "pull2")!;
  const push2 = cycle.find((r) => r.periodization!.day === "push2")!;
  const inv = toProgressionInventory();

  const startedPull2 = new TrainingProgram(pull2).start([], "UTC", "2026-12-06", "2026-12-06", { cycle });
  const facepull = startedPull2.exercises.find((e) => e.exerciseId === "facepull-er")!;
  const baseFp = facepull.sets[0];
  const fpSetRir4 = logSet(
    {
      ...baseFp,
      laidV2: {
        plan: {
          ...baseFp.laidV2!.plan!,
          target: { ...baseFp.laidV2!.plan!.target, loadKg: 50 },
        },
      },
    },
    { weight: 50, reps: 20, rir: 4 },
  );
  assert.equal(LaidV2Progression.upgradeAllowed(facepull, fpSetRir4), true);

  // waveLoad on 16+ reps with RIR 2..4 must scale weight up instead of returning undefined
  const startedPush2 = new TrainingProgram(push2).start([], "UTC", "2026-12-05", "2026-12-05", { cycle });
  const incline = startedPush2.exercises.find((e) => e.exerciseId === "incline-db")!;
  const incBase = incline.sets[0];
  const inc16Rir4 = logSet(
    {
      ...incBase,
      laidV2: {
        plan: {
          ...incBase.laidV2!.plan!,
          target: { ...incBase.laidV2!.plan!.target, loadKg: 20 },
        },
      },
    },
    { weight: 20, reps: 16, rir: 4 },
  );
  const scaled = LaidV2Progression.waveLoad(incline, inc16Rir4, 8, inv);
  assert.ok(scaled !== undefined && scaled > 20 && scaled <= 24, `expected waveLoad > 20 kg for 20x16 RIR4 -> 8, got ${scaled}`);

  // RIR 0 must never scale weight up
  const incRir0 = logSet(inc16Rir4, { weight: 20, reps: 16, rir: 0 });
  const rir0Load = LaidV2Progression.waveLoad(incline, incRir0, 8, inv);
  assert.ok(rir0Load === undefined || rir0Load <= 20);
});

test("adaptV2AuxSets handles machine-stack/DB >10% step guard, never clamps achieved 15+ reps downward, and keeps clean heavier overrides", () => {
  const cycle = makeCycle();
  const legs1 = cycle.find((r) => r.periodization!.day === "legs1")!;
  const inv = toProgressionInventory(); // 5 kg machine stack step

  const started = new TrainingProgram(legs1).start([], "UTC", "2026-11-30", "2026-11-30", { cycle });
  const legExt = started.exercises.find((e) => e.exerciseId === "leg-extension")!; // 12-15, machine_stack

  // 1. User did 40 kg x 16, RIR 3 on Set 1 (and 16 across sets): 40 -> 45 is +12.5% (>10%), so effectiveRepMax = 17.
  // Next session must progress to 17 reps at 40 kg, NOT clamp 16 down to 15!
  const prev16 = legExt.sets.map((s) =>
    logSet(
      { ...s, laidV2: { plan: { ...s.laidV2!.plan!, target: { ...s.laidV2!.plan!.target, loadKg: 40 } } } },
      { weight: 40, reps: 16, rir: 3 },
    ),
  );
  const adapted17 = LaidDupPlan.adaptV2AuxSets({
    day: "legs1",
    entry: { ...legExt, sets: prev16 },
    inWave: 1,
    version: "v2",
    previousSets: prev16,
    inv,
  });
  assert.equal(adapted17.sets[0].weight, 40);
  assert.equal(adapted17.sets[0].reps, 17);
  assert.equal(adapted17.repMax, 17);

  // 2. Once user hits 40 kg x 17 cleanly (RIR 2+), weight steps up to 45 kg and reps reset to 12 (repMin)
  const prev17 = legExt.sets.map((s) =>
    logSet(
      { ...s, laidV2: { plan: { ...s.laidV2!.plan!, target: { ...s.laidV2!.plan!.target, loadKg: 40 } } } },
      { weight: 40, reps: 17, rir: 2 },
    ),
  );
  const adapted45 = LaidDupPlan.adaptV2AuxSets({
    day: "legs1",
    entry: { ...legExt, sets: prev17 },
    inWave: 2,
    version: "v2",
    previousSets: prev17,
    inv,
  });
  assert.equal(adapted45.sets[0].weight, 45);
  assert.equal(adapted45.sets[0].reps, 12);
  assert.equal(adapted45.repMax, 15);

  // 3. Without "Начать подход" (rest === undefined), user did 40 kg x 16, RIR 3: weight holds at 40 kg, reps must NOT drop to 15!
  const prevNoRest = legExt.sets.map((s) =>
    logSet(
      { ...s, laidV2: { plan: { ...s.laidV2!.plan!, target: { ...s.laidV2!.plan!.target, loadKg: 40 } } } },
      { weight: 40, reps: 16, rir: 3 },
      { measured: false },
    ),
  );
  const adaptedNoRest = LaidDupPlan.adaptV2AuxSets({
    day: "legs1",
    entry: { ...legExt, sets: prevNoRest },
    inWave: 2,
    version: "v2",
    previousSets: prevNoRest,
    inv,
  });
  assert.equal(adaptedNoRest.sets[0].weight, 40);
  assert.ok(adaptedNoRest.sets[0].reps >= 16, `expected reps >= 16 when weight didn't increase, got ${adaptedNoRest.sets[0].reps}`);

  // 3b. Set 0 hits baseRepMax (15 reps) at RIR 3 while Set 1..2 only hit 12 -> groupReady=false; even from a repMin=12 template, Set 0 must NOT regress to 12!
  const mixedSets = legExt.sets.map((s, idx) =>
    logSet(
      { ...s, laidV2: { plan: { ...s.laidV2!.plan!, target: { ...s.laidV2!.plan!.target, loadKg: 50 } } } },
      { weight: 50, reps: idx === 0 ? 15 : 12, rir: 3 },
    ),
  );
  const adaptedMixed = LaidDupPlan.adaptV2AuxSets({
    day: "legs1",
    entry: { ...legExt, sets: legExt.sets.map((s) => ({ ...s, weight: 50, reps: 12 })) },
    inWave: 1,
    version: "v2",
    previousSets: mixedSets,
    inv,
  });
  assert.equal(adaptedMixed.sets[0].weight, 50);
  assert.equal(adaptedMixed.sets[0].reps, 15);
  assert.equal(adaptedMixed.sets[1].reps, 13);

  // 4. Clean heavier override (target 25 kg -> user lifted 30 kg x 14, RIR 2 with measured rest) keeps 30 kg
  const incline = makeExerciseEntry("incline-db");
  const inclineEntry = new TrainingProgram(
    cycle.find((r) => r.periodization!.day === "push1")!,
  ).start([], "UTC", "2026-12-01", "2026-12-01", { cycle }).exercises.find((e) => e.exerciseId === "incline-db")!;
  assert.ok(incline);
  const cleanHeavier = inclineEntry.sets.map((s) =>
    logSet(
      { ...s, laidV2: { plan: { ...s.laidV2!.plan!, target: { ...s.laidV2!.plan!.target, loadKg: 25 } } } },
      { weight: 30, reps: 10, rir: 2 },
    ),
  );
  const kept30 = LaidDupPlan.adaptV2AuxSets({
    day: "push1",
    entry: { ...inclineEntry, sets: cleanHeavier },
    inWave: 1,
    version: "v2",
    previousSets: cleanHeavier,
    inv,
  });
  assert.equal(kept30.sets[0].weight, 30);
});

test("LaidV2Progression.restAdvice offers actionable increase after easy 15+ rep Set 1 on accessories, while staying conservative on top % sets and long rest", () => {
  const cycle = makeCycle();
  const legs1 = cycle.find((r) => r.periodization!.day === "legs1")!;
  const started = new TrainingProgram(legs1).start([], "UTC", "2026-11-30", "2026-11-30", { cycle });
  const legExt = started.exercises.find((e) => e.exerciseId === "leg-extension")!;
  const set1 = logSet(legExt.sets[0], { weight: 40, reps: 18, rir: 3 });
  const set2 = legExt.sets[1];
  const advice = LaidV2Progression.restAdvice(legExt, set1, set2, toProgressionInventory());
  assert.ok(advice !== null, "expected intra-session advice after 40x18 RIR 3 on 12-15 target");
  assert.ok(advice.increase !== undefined && advice.increase > 40, `expected suggested weight > 40, got ${advice.increase}`);

  // Even without "Начать подход" (rest === undefined), an unmistakable overshoot (18 reps RIR 3 on 12-15) offers adjustment
  const set1NoRest = logSet(legExt.sets[0], { weight: 40, reps: 18, rir: 3 }, { measured: false });
  const adviceNoRest = LaidV2Progression.restAdvice(legExt, set1NoRest, set2, toProgressionInventory());
  assert.ok(adviceNoRest?.increase !== undefined && adviceNoRest.increase > 40);

  // Percentage main lift top set keeps backoff sets on plan
  const squat = started.exercises.find((e) => e.exerciseId === "squat")!;
  const squatDone = logSet(squat.sets[0], { weight: squat.sets[0].weight, reps: squat.sets[0].reps + 2, rir: 3 });
  const squatAdvice = LaidV2Progression.restAdvice(squat, squatDone, squat.sets[1], toProgressionInventory());
  assert.equal(squatAdvice?.increase, undefined);
});

test("buildAuxProgressionHint respects LaidV2Log.effectiveRir, gym inventory steps, and assisted_bodyweight", () => {
  const entry = {
    exerciseId: "leg-extension",
    repMin: 12,
    repMax: 15,
    sets: makeSets(3, 40, 12),
  };
  // Unconfirmed v2 RIR (missing rirSource) must NOT trigger raise_weight
  const unconfirmed = makeSets(3, 40, 15, 2).map((s) => ({ ...s, done: true, laidV2: {} }));
  assert.equal(buildAuxProgressionHint(entry, unconfirmed), null);

  // With explicit rirSource and 17+ reps on 40 kg (5 kg stack = +12.5% -> effectiveRepMax = 17), suggests 45 kg
  const confirmed17 = makeSets(3, 40, 17, 2).map((s) => ({
    ...s,
    done: true,
    laidV2: { rirSource: "explicit" as const },
  }));
  const hint = buildAuxProgressionHint(entry, confirmed17, toProgressionInventory());
  assert.equal(hint?.kind, "raise_weight");
  assert.equal(hint?.suggestedWeightKg, 45);
});

test("BiomechanicsEngine.auditLaidCycle does not falsely flag DUP v2 Pull 2 (row-chest-supported) -> Legs 1 as axial hinge before legs", () => {
  const cycle = makeCycle();
  const audit = BiomechanicsEngine.auditLaidCycle(cycle, [], "2026-12-14");
  assert.ok(
    !audit.topSetFeedback.some((s) => s.id === "laid-pull-before-legs"),
    `unexpected laid-pull-before-legs warning in DUP v2 3+1+3: ${JSON.stringify(audit.topSetFeedback)}`,
  );
});

test("LaidV2Progression.lastSlotSets deduplicates revisions and returns the latest workout revision", () => {
  const cycle = makeCycle();
  const legs1 = cycle.find((r) => r.periodization!.day === "legs1")!;
  const wV0 = completeDay(cycle, legs1, "2026-11-30", [], {
    "leg-extension": (sets) => sets.map((s) => logSet(s, { weight: 35, reps: 12, rir: 2 })),
  });
  const wV1: Workout = {
    ...wV0,
    revision: 1,
    exercises: wV0.exercises.map((e) =>
      e.exerciseId === "leg-extension"
        ? { ...e, sets: e.sets.map((s) => ({ ...s, weight: 45, reps: 15 })) }
        : e,
    ),
  };
  const refEntry = legs1.exercises.find((e) => e.exerciseId === "leg-extension")!;
  const found = LaidV2Progression.lastSlotSets(
    [wV0, wV1],
    refEntry,
    legs1.periodization!.cycleId,
    "legs1",
    "2026-12-07",
    "2026-12-07",
  );
  assert.equal(found[0]?.weight, 45);
});

test("EquipmentStepPolicy: resolves 35-50% jump via set-by-set ladder, caps >50% at physiological repCap (30/35), and handles assisted_bodyweight net load", () => {
  const stack5 = toProgressionInventory({ stackStepKg: 5 });
  // 10 -> 15 kg (+50%) on 8-12: analytical trigger = 27 <= 30 -> ladder_first_set (breaks >35% deadlock!)
  const ladderPol = EquipmentStepPolicy.resolve({
    loadMode: "machine_stack",
    currentLoadKg: 10,
    baseRepMin: 8,
    baseRepMax: 12,
    inventory: stack5,
  });
  assert.equal(ladderPol.strategy, "ladder_first_set");
  assert.equal(ladderPol.effectiveRepMax, 27);
  assert.equal(ladderPol.canStepUp, true);

  // 2 -> 4 kg (+100%) on 12-15: capped at 30 with intensify_or_swap (never climbs to 200!)
  const extremePol = EquipmentStepPolicy.resolve({
    loadMode: "per_implement",
    currentLoadKg: 2,
    baseRepMin: 12,
    baseRepMax: 15,
    inventory: toProgressionInventory({ dumbbellStepsKg: [2, 4, 6, 8] }),
  });
  assert.equal(extremePol.strategy, "intensify_or_swap");
  assert.equal(extremePol.effectiveRepMax, 30);
  assert.equal(extremePol.canStepUp, false);

  // Calves get 35 repCap
  assert.equal(EquipmentStepPolicy.repCapForExercise({ primary: ["calves"] }), 35);
  assert.equal(EquipmentStepPolicy.repCapForExercise({ primary: ["quads"] }), 30);

  // Assisted bodyweight: BW=80, assist=10 -> net=70, step=5 -> 5/70=7.1% <= 10% -> direct to 5 kg!
  const assistPol = EquipmentStepPolicy.resolve({
    loadMode: "assisted_bodyweight",
    currentLoadKg: 10,
    bodyMassKg: 80,
    baseRepMin: 6,
    baseRepMax: 10,
    inventory: stack5,
    requireBodyMass: true,
  });
  assert.equal(assistPol.candidateLoadKg, 5);
  assert.equal(assistPol.strategy, "direct");
  assert.equal(assistPol.canStepUp, true);
  assert.equal(assistPol.repBonus, 0);

  // ProgressionEngine.recommendDdpSets also respects physiological cap and intensify_or_swap on >50% jump
  const ddpExtreme = ProgressionEngine.recommendDdpSets({
    previousSets: [{ weight: 2, reps: 30, rir: 2 }],
    repMin: 12,
    repMax: 15,
    loadMode: "per_implement",
    inventory: toProgressionInventory({ dumbbellStepsKg: [2, 4, 6] }),
  });
  assert.equal(ddpExtreme[0].recommendedWeight, 2);
  assert.equal(ddpExtreme[0].recommendedReps, 30);
  assert.equal(ddpExtreme[0].reasonCode, "equipment_jump_too_large_intensify");
});

test("adaptV2AuxSets: analyzeSetGroup blocks fatigue dropoff bump, protects ramp_up, and runs ladder_first_set + multi-session ladder progression", () => {
  const cycle = makeCycle();
  const legs1 = cycle.find((r) => r.periodization!.day === "legs1")!;
  const started = new TrainingProgram(legs1).start([], "UTC", START, START, { cycle });
  const legExt = started.exercises.find((e) => e.exerciseId === "leg-extension")!;
  const stack5 = toProgressionInventory({ stackStepKg: 5 });

  // 1. Fatigue dropoff [60, 60, 50] on straight-sets plan (60 planned on all 3) must NOT bump 60 -> 65
  const dropoffPrev = legExt.sets.map((s, idx) =>
    logSet(
      { ...s, laidV2: { plan: { ...s.laidV2!.plan!, target: { ...s.laidV2!.plan!.target, loadKg: 60 } } } },
      { weight: idx < 2 ? 60 : 50, reps: 15, rir: 2 },
    ),
  );
  const dropoffOut = LaidDupPlan.adaptV2AuxSets({
    day: "legs1",
    entry: legExt,
    inWave: 1,
    version: "v2",
    previousSets: dropoffPrev,
    inv: stack5,
  });
  assert.equal(dropoffOut.sets[0].weight, 60);

  // 2. Ramp-up [50, 50, 60] must NOT downgrade 60 -> 55
  const rampPrev = legExt.sets.map((s, idx) =>
    logSet(
      { ...s, laidV2: { plan: { ...s.laidV2!.plan!, target: { ...s.laidV2!.plan!.target, loadKg: idx < 2 ? 50 : 60 } } } },
      { weight: idx < 2 ? 50 : 60, reps: 15, rir: 2 },
    ),
  );
  const rampOut = LaidDupPlan.adaptV2AuxSets({
    day: "legs1",
    entry: legExt,
    inWave: 1,
    version: "v2",
    previousSets: rampPrev,
    inv: stack5,
  });
  assert.equal(rampOut.sets[2].weight, 60);

  // 3. Ladder first set on 10 -> 15 kg (+50%) in 8-12: when all 3 sets hit 27 @ RIR 2, Set 0 advances to 15 x 8 while Sets 1-2 stay 10 kg
  const latPulldown = { ...makeExerciseEntry("lat-pulldown"), repMin: 8, repMax: 12 };
  const pull2 = cycle.find((r) => r.periodization!.day === "pull2")!;
  const pull2Start = new TrainingProgram(pull2).start([], "UTC", START, START, { cycle });
  const latEntry = pull2Start.exercises.find((e) => e.exerciseId === "lat-pulldown")!;
  assert.ok(latPulldown);
  const prev27 = latEntry.sets.map((s) =>
    logSet(
      { ...s, laidV2: { plan: { ...s.laidV2!.plan!, target: { ...s.laidV2!.plan!.target, loadKg: 10, min: 8, max: 12 } } } },
      { weight: 10, reps: 27, rir: 2 },
    ),
  );
  const ladderStep1 = LaidDupPlan.adaptV2AuxSets({
    day: "pull2",
    entry: latEntry,
    inWave: 1,
    version: "v2",
    previousSets: prev27,
    inv: stack5,
  });
  assert.deepEqual(
    ladderStep1.sets.map((s) => [s.weight, s.reps]),
    [
      [15, 8],
      [10, 27],
      [10, 27],
      [10, 27],
    ],
  );

  // 4. Next session: planned ladder [15, 10, 10, 10] completed cleanly (Set 0 >= 8, Set 1 >= 27) -> Set 1 steps up to 15 x 8!
  const prevLadder = latEntry.sets.map((s, idx) =>
    logSet(
      {
        ...s,
        laidV2: {
          plan: {
            ...s.laidV2!.plan!,
            target: { ...s.laidV2!.plan!.target, loadKg: idx === 0 ? 15 : 10, min: 8, max: 12 },
          },
        },
      },
      { weight: idx === 0 ? 15 : 10, reps: idx === 0 ? 9 : 27, rir: 2 },
    ),
  );
  const ladderStep2 = LaidDupPlan.adaptV2AuxSets({
    day: "pull2",
    entry: latEntry,
    inWave: 2,
    version: "v2",
    previousSets: prevLadder,
    inv: stack5,
  });
  assert.deepEqual(
    ladderStep2.sets.map((s) => s.weight),
    [15, 15, 10, 10],
  );
  assert.equal(ladderStep2.sets[1].reps, 8);
});

test("5-state restAdvice distinguishes first_set from Set 2+ unknown rest and caps intra-session jump at 15%", () => {
  const cycle = makeCycle();
  const legs1 = cycle.find((r) => r.periodization!.day === "legs1")!;
  const started = new TrainingProgram(legs1).start([], "UTC", START, START, { cycle });
  const legExt = started.exercises.find((e) => e.exerciseId === "leg-extension")!;
  const stack5 = toProgressionInventory({ stackStepKg: 5 });

  // Set 1 (index 0) without timer -> state="first_set"; 40 -> 45 is 12.5% <= 15% -> actionable increase
  const set1NoRest = logSet(legExt.sets[0], { weight: 40, reps: 18, rir: 3 }, { measured: false });
  assert.equal(LaidV2Progression.restState(set1NoRest), "first_set");
  assert.equal(LaidV2Progression.restAdvice(legExt, set1NoRest, legExt.sets[1], stack5)?.increase, 45);

  // Set 2 (index 1) without timer -> state="unknown" -> NEVER emits auto increase button, only soft reminder + targetReps
  const set2NoRest = logSet(legExt.sets[1], { weight: 40, reps: 18, rir: 3 }, { measured: false });
  assert.equal(LaidV2Progression.restState(set2NoRest), "unknown");
  const unknownAdvice = LaidV2Progression.restAdvice(legExt, set2NoRest, legExt.sets[2], stack5);
  assert.ok(unknownAdvice !== null);
  assert.equal(unknownAdvice.increase, undefined);
  assert.equal(unknownAdvice.targetReps, 18);
  assert.match(unknownAdvice.text, /пауза не замерена/i);

  // Normal rest with 25% jump (20 -> 25 kg) exceeds 15% intra-session cap -> falls back to targetReps instead of +25%
  const set2Normal20 = logSet(
    { ...legExt.sets[1], laidV2: { plan: { ...legExt.sets[1].laidV2!.plan!, target: { ...legExt.sets[1].laidV2!.plan!.target, loadKg: 20 } } } },
    { weight: 20, reps: 18, rir: 3 },
  );
  const cappedAdvice = LaidV2Progression.restAdvice(legExt, set2Normal20, legExt.sets[2], stack5);
  assert.equal(cappedAdvice?.increase, undefined);
  assert.equal(cappedAdvice?.targetReps, 18);
});

test("rawWeekStart handles deload at week 0 and deduplicates deloadWeeks; waveLoad PW_45 has zero IEEE-754 drift; IntraSessionAutoregulator is sqrt-free", () => {
  // rawWeekStart([0], 0) === 1 (never lands on deload week 0!)
  assert.equal(LaidDupPlan.rawWeekStart({ deloadWeeks: [0], version: "v2" }, 0), 1);
  assert.equal(LaidDupPlan.rawWeekStart({ deloadWeeks: [0, 1], version: "v2" }, 0), 2);
  assert.equal(LaidDupPlan.weekPosition({ deloadWeeks: [4, 4], version: "v2" }, 5).week, 4);

  // Integer PW_45 waveLoad identity: 7.5 kg with equal effective reps and 2.5 kg step stays exact 7.5 kg (0 float64 drift)
  const idRes = LaidV2Progression.waveLoadIntegerCg({
    prevCg: 750,
    prevReps: 1,
    rir10: 20,
    targetReps: 1,
    targetRir10: 20,
    stepCg: 250,
    minLoadCg: 250,
  });
  assert.equal(idRes.snappedCg, 750);

  // Dynamic targetRir: lower targetRir produces heavier or equal target weight
  const lowRir = LaidV2Progression.waveLoadIntegerCg({
    prevCg: 6000,
    prevReps: 10,
    rir10: 20,
    targetReps: 8,
    targetRir10: 5,
    stepCg: 250,
    minLoadCg: 2000,
  });
  const highRir = LaidV2Progression.waveLoadIntegerCg({
    prevCg: 6000,
    prevReps: 10,
    rir10: 20,
    targetReps: 8,
    targetRir10: 35,
    stepCg: 250,
    minLoadCg: 2000,
  });
  assert.ok(lowRir.snappedCg > highRir.snappedCg);

  // Square-root-free IntraSessionAutoregulator.classifyStatus monotonicity & exactness
  assert.equal(IntraSessionAutoregulator.classifyStatus(2, 20, -120).status, "deadzone");
  assert.equal(IntraSessionAutoregulator.classifyStatus(2, 20, -150).status, "fatigued");
  assert.equal(IntraSessionAutoregulator.classifyStatus(2, 5, -100).status, "deadzone");
  assert.equal(IntraSessionAutoregulator.classifyStatus(2, 5, -250).dropLastSet, true);
  assert.equal(IntraSessionAutoregulator.classifyStatus(1, 5, -250).dropLastSet, false);

  // TrainingProgram.start isolates DUP v2 even if routine.progression was manually switched to "double"
  const cycle = makeCycle();
  const legs1Double: Routine = { ...cycle.find((r) => r.periodization!.day === "legs1")!, progression: "double" };
  const push1 = cycle.find((r) => r.periodization!.day === "push1")!;
  const w1 = completeDay(cycle, legs1Double, START, [], {
    "leg-extension": (sets) => sets.map((s) => logSet(s, { weight: 40, reps: 15, rir: 2 })),
  });
  const mid = completeDay(cycle, push1, "2026-12-03", [w1]);
  const w2Start = new TrainingProgram(legs1Double).start([w1, mid], "UTC", "2026-12-07", "2026-12-07", { cycle });
  const w2Ext = w2Start.exercises.find((e) => e.exerciseId === "leg-extension")!;
  // Must stay at 40 kg (waiting for extended 17 reps), never polluted by pre-withLaid +2.5 kg bump to 42.5 kg!
  assert.equal(w2Ext.sets[0].weight, 40);

  // v2TmLiftDecision safety vetoes
  const baseTm = {
    fromWeek: 4,
    inDeload: false,
    hasOldStage: false,
    oldStageHalfKg: 0,
    hasPreviousPair: false,
    resetWeek: -1,
    jointGuardBlocked: false,
    fatigueBlocked: false,
    confirmedDir: "up" as const,
    needsConfirmation: false,
    automatic: false,
    deficit: false,
    minGainBp: 400,
    minDelta100: 350,
    currentTmHalfKg: 200,
    maxJumpBp: 0,
    peakJumpBlocked: false,
  };
  assert.equal(LaidDupPlan.v2TmLiftDecision({ ...baseTm, jointGuardBlocked: true }).status, "unchanged");
  assert.equal(LaidDupPlan.v2TmLiftDecision({ ...baseTm, resetWeek: 4 }).status, "unchanged");
  assert.equal(LaidDupPlan.v2TmLiftDecision({ ...baseTm, deficit: true, minGainBp: 250 }).status, "unchanged");
  assert.equal(LaidDupPlan.v2TmLiftDecision({ ...baseTm, fatigueBlocked: true }).status, "unchanged");
  assert.equal(LaidDupPlan.v2TmLiftDecision({ ...baseTm, fromWeek: 6, peakJumpBlocked: true }).status, "unchanged");
  assert.deepEqual(LaidDupPlan.v2TmLiftDecision(baseTm), { status: "increased", nextTmHalfKg: 205 });
});
