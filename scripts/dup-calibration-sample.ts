/** Reproducible, paired DUP v2 replays. Output contains no diaries, just per-lift counters. */
import { pathToFileURL } from "node:url";
import { lifts, replay, steps, type Exposure, type StressProfile } from "./dup-replay";

export const offsets = [-0.05, 0, 0.05] as const;
export const reporting = ["exact", "noise", "bias+1", "bias-1", "missing"] as const;
export const schedules = ["full", "missed", "rest"] as const;
export const indices = Array.from({ length: 40 }, (_, i) => i + 101);
export function* scenarios(index: number): Generator<StressProfile> {
  const seed = Math.imul(index, 0x9e3779b9) >>> 0;
  const curve = index % 2 ? "log" : "linear";
  for (const step of steps.filter((_, n) => n % 2 === Math.floor((index - 101) / 2) % 2)) {
    for (const growth of [0, 0.006] as const) for (const offset of offsets) {
      for (const error of reporting) for (const schedule of schedules) {
        yield { seed, step, growth, error, curve, offset, schedule };
      }
    }
  }
}

export function setCounts(sets: readonly Exposure[]) {
  const result = { n: sets.length, hit: 0, zero: 0, miss: 0, reps: 0 };
  for (const s of sets) {
    result.reps += s.reps;
    if (s.reps < s.target) result.miss++;
    else if (!s.reserve) result.zero++;
    else if (s.reserve <= 3) result.hit++;
  }
  return result;
}

export function paired(profile: StressProfile) {
  const base = replay(profile, "v2");
  const filter = replay(profile, "v2", true);
  return lifts.map(lift => {
    const run = (r: typeof base) => r.observations.filter(s => s.lift === lift);
    const original = run(base), candidate = run(filter);
    if (original.length !== candidate.length || original.some((s, i) => {
      const t = candidate[i];
      return s.date !== t.date || s.target !== t.target || s.top !== t.top || s.rest !== t.rest;
    })) throw Error("Unpaired prescriptions");
    const next = original.findIndex((s, i) => s.top && s.tmKg !== candidate[i].tmKg);
    const summary = (r: typeof base, sets: Exposure[]) => {
      const { change, error, increases } = r.outcomes[lift];
      if (profile.error === "missing" && (change.up || change.down)) throw Error("TM changed without RIR");
      const top = sets.filter(s => s.top);
      return {
        up: change.up > 0, down: change.down > 0, performance: increases.includes("performance"),
        error: Math.abs(error), top: setCounts(top), back: setCounts(sets.filter(s => !s.top)),
        next: setCounts(next === -1 ? [] : [sets[next]]),
      };
    };
    return { profile, lift, baseline: summary(base, original), candidate: summary(filter, candidate),
      sameLoad: next >= 0 && original[next].weight === candidate[next].weight };
  });
}
export type Comparison = ReturnType<typeof paired>[number];

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const index = Number(process.argv[2]);
  if (!indices.includes(index)) throw Error("Expected a profile index from 101 to 140");
  for (const p of scenarios(index)) console.log(JSON.stringify(paired(p)));
}
