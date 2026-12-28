import { it } from "vitest";
import fs from "fs";
import { createScaleWorkspace, normalizeWorkspaceForKeys } from "../tuning/workspace.js";
import { applyIncomingSnapMoves, followIncomingRelease, recordIncomingSnapEntry, snapIncomingNote } from "./incoming-snap-drift.js";
import { frameCentsOf, stepCents as tuningStepCents } from "./incoming-snap-settings.js";
import tree from "../../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/81-47-limit-256-sabat-the-tree.json";
import set55 from "../../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/55-19-limit-256.json";

const OUT = process.env.ZZ_OUT;
const walk = (set, runtime, seed0, voicesAt, spread) => {
  const tuning = normalizeWorkspaceForKeys(createScaleWorkspace(set));
  const n = tuning.scale.length;
  const keys = {
    tuning,
    inputRuntime: { incomingSnap: true, incomingSnapProtect: "quarter", incomingSnapAdapt: "auto", incomingSnapDrift: 14,
      incomingSnapDeviation: 18, incomingSnapRadius: "prime", incomingSnapModDepth: 100, incomingSnapModCost: 1, ...runtime },
    state: { activeMidi: new Map(), sustainedNotes: [] },
    _placeScaleSteps: steps => ({ steps, coords: { steps } }),
    hexCoordsToCents: coords => [tuningStepCents(tuning, coords.steps), null, coords.steps, 0, n,
      tuningStepCents(tuning, coords.steps - 1), tuningStepCents(tuning, coords.steps + 1)],
    hexOff: () => {},
  };
  let seed = seed0;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const retune = function (value) { this.cents = value; };
  const voices = [...voicesAt];
  const order = [];
  const log = [];
  const r = x => Math.round(x * 1e6) / 1e6;
  for (let t = 0; t < 300; t++) {
    if (order.length >= voices.length) { keys.state.activeMidi.delete(order.shift()); followIncomingRelease(keys); }
    voices[t % voices.length] += Math.round((random() - 0.5) * spread);
    const pitch = tuningStepCents(tuning, voices[t % voices.length]) + (random() - 0.5) * 20;
    const snap = snapIncomingNote(keys, t, pitch);
    const hex = { _incomingSnap: true, release: false, _incomingSnapCents: pitch, _incomingSnapSteps: snap.steps,
      cents: tuningStepCents(tuning, snap.steps) + frameCentsOf(snap.frame), coords: { steps: snap.steps }, retune };
    hex._baseCents = hex.cents;
    keys.state.activeMidi.set(t, hex);
    recordIncomingSnapEntry(keys, hex, snap.frame);
    snap.settle?.();
    applyIncomingSnapMoves(keys, snap.moves);
    log.push([snap.steps, snap.frame?.key ?? null, (snap.moves ?? []).map(m => [m.steps, m.frame?.key ?? null]),
      [...keys.state.activeMidi.values()].map(h => r(h.cents)), keys._incomingSnapFrame?.key ?? null]);
  }
  return log;
};

it("baseline", () => {
  const configs = [];
  for (const adapt of ["new", "auto", "all"])
    for (const sub of [0, 2, 6])
      for (const cost of [0, 1])
        for (const stab of adapt === "all" ? [0, 70, 100] : [0])
          configs.push({ incomingSnapAdapt: adapt, incomingSnapSubstitute: sub, incomingSnapModCost: cost, incomingSnapStability: stab });
  for (const adapt of ["new", "auto", "all"]) configs.push({ incomingSnapAdapt: adapt, incomingSnapModDepth: 0 });
  configs.push({ incomingSnapAdapt: "auto", incomingSnapFirstPull: 14, incomingSnapSubstitute: 2 });
  configs.push({ incomingSnapAdapt: "auto", incomingSnapHomeward: 0 });
  configs.push({ incomingSnapAdapt: "auto", incomingSnapRadius: "harmonic", incomingSnapProtect: "half" });
  const out = {};
  for (const [name, set, voicesAt, spread] of [["tree", tree, [0, 32, 61], 14], ["tree4", tree, [0, 20, 47, 81], 20], ["s55", set55, [0, 22, 40], 10]])
    for (const config of configs)
      for (const seed of [1, 7]) out[`${name} ${seed} ${JSON.stringify(config)}`] = walk(set, config, seed, voicesAt, spread);
  fs.writeFileSync(OUT, JSON.stringify(out));
});
