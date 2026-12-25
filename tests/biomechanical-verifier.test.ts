import test from "node:test";
import assert from "node:assert/strict";
import { BiomechanicalVerifier } from "../src/domain/BiomechanicalVerifier";
import type { KinematicDescriptor, SolverOutput } from "../src/domain/KinematicTypesV4";

test("INV-05 sets calves_soleus region even when soleus is already primary and gastrocnemius is clean", () => {
  const verifier = new BiomechanicalVerifier();
  const descriptor: KinematicDescriptor = {
    actions: { ankle_plantarflexion: 0.9 },
    geometry: {
      shoulderPlaneDeg: 30,
      shoulderFlexionDeg: 0,
      forearmRotation: "neutral",
      benchAngleDeg: 0,
      torsoAngleDeg: 90,
      hipFlexionDeg: 90,
      kneeFlexionDeg: 90,
      stanceFootHeight: "mid",
      stanceWidth: "shoulder",
    },
    profile: {
      supportType: "machine_guided",
      loadVector: "lever_arc",
      peakTorqueZone: "lengthened",
      laterality: "bilateral",
      implement: "machine",
      rom: "full",
    },
  };
  const rawOutput: SolverOutput = {
    muscles: {
      soleus: { role: "primary", weight: 1.0, score: 1.0 },
      gastrocnemius: { role: "stabilizer", weight: 0.0, score: 0.15 },
    },
    primaryMuscles: ["soleus"],
    assistantMuscles: [],
    stabilizerMuscles: ["gastrocnemius"],
    zones10: { calves: 1.0 },
    regions: {},
    axialLoadMultiplier: 0.15,
    jointRisk: { lumbar: 0, shoulder_anterior: 0, elbow: 0, knee_patellar: 0, wrist: 0 },
    longLeverRiskDelta: { lumbar: 0, shoulder_anterior: 0, elbow: 0, knee_patellar: 0, wrist: 0 },
    resistanceProfile: "lengthened",
    stretchScore: 2,
    sfrBase: 8.5,
    sfrLongLevers: 8.5,
  };

  const result = verifier.verifyAndCorrect(descriptor, rawOutput);
  assert.equal(result.passed, true);
  assert.equal(result.status, "auto_corrected");
  assert.ok(result.violations.some((v) => v.code === "INV-05_GASTROC_ACTIVE_INSUFFICIENCY"));
  assert.equal(result.correctedResult.regions.calves_soleus, 1.0);
  assert.equal(result.correctedResult.regions.calves_gastroc, undefined);
});
