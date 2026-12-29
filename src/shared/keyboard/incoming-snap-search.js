// Live Snap Chord Drift: placing the sounding chord and new notes, at home or
// in a modulation frame (see incoming-snap-drift.js for the behaviour).

import { chordFalseFifthsOctaves } from "../tuning/adaptive/protect.js";
import { chooseChordSteps, chordSearchWithinBudget } from "../tuning/adaptive/chord-search.js";
import { enharmonicSubstitute, framesAtDepth, framesContaining, stepInFrame, stepMonzo } from "../tuning/adaptive/frames.js";
import { findNearestDegree } from "../input/scale-mapper.js";
import {
  INCOMING_AUTO_MAX_MOVE, INCOMING_FRAME_EVENT, INCOMING_PAUSE_MS, adaptsAll, collectionOf, costOf, depthOf, deviationOf, driftOf, frameCentsOf, homewardOf,
  frameAt, frameOf, protectOf, radiusOf, resolveFrame, soundingMonzo, stabilityOf, stepCents, substituteOf,
} from "./incoming-snap-settings.js";
import { better, evaluator, resultCents, soundingCents } from "./incoming-snap-evaluate.js";

// At most this many frames are tried per chord besides home and the current
// one: a count, not a clock, so the same notes and settings give the same result.
export const MAX_FRAMES_TRIED = 48;
// Enharmonic Substitution's pivot reads the held notes in home and at most
// this many of the simplest frames (each a lookup per held note).
export const PIVOT_FRAMES = 500;

const snapped = hex => hex && !hex.release && hex._incomingSnap &&
  Number.isFinite(hex._incomingSnapCents) && Number.isFinite(hex._incomingSnapSteps);

// A note's pitch and key are relative to the modulation it started in
// (hex._modulationCents): notes of an earlier one sound on but take no part.
const sameModulation = (keys, hex) =>
  Math.abs((hex._modulationCents ?? 0) - Number(keys._activeFrame?.()?.transpositionCents ?? 0)) < 1e-6;

/**
 * Incoming snapped notes sounding now in the current modulation, held and
 * sustained; all movable in "all". `everyModulation`: notes of any.
 */
export function soundingChord(keys, movable, { everyModulation = false } = {}) {
  const snappedHere = hex => snapped(hex) && (everyModulation || sameModulation(keys, hex));
  const held = [...(keys.state.activeMidi?.entries?.() ?? [])]
    .filter(([, hex]) => snappedHere(hex))
    .map(([notePlayed, hex]) => ({ hex, notePlayed, movable }));
  const heldHexes = new Set(held.map(entry => entry.hex));
  // sustainedNotes holds [hex, release velocity] pairs.
  const sustained = (keys.state.sustainedNotes ?? []).map(([hex]) => hex)
    .filter(hex => snappedHere(hex) && !heldHexes.has(hex))
    .map(hex => ({ hex, notePlayed: null, movable }));
  // Played-pitch order, so the same notes always form the same chord.
  return [...held, ...sustained].sort((a, b) => a.hex._incomingSnapCents - b.hex._incomingSnapCents);
}

/**
 * Chord Drift and Interval Deviation as measured from the played pitches, for
 * frames away from home (within a frame the search would relax them to its
 * own nearest keys, which can lie far from what is played). Home's nearest
 * keys set the floor, as they always pass at home. `searched[i]`: note i may move.
 */
function playedLimits(keys, played, searched, drift = driftOf(keys.inputRuntime)) {
  const runtime = keys.inputRuntime;
  const homeMoves = played.map(pitch => {
    const nearest = findNearestDegree(pitch, keys.tuning.scale, keys.tuning.equivInterval);
    return nearest ? stepCents(keys.tuning, nearest.steps) - pitch : 0;
  });
  const meanOf = moves => {
    const list = moves.filter((_, i) => searched[i]);
    return list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : 0;
  };
  const maxOf = moves => Math.max(0, ...moves.filter((_, i) => searched[i]).map(Math.abs));
  const mean = Math.max(drift, Math.abs(meanOf(homeMoves)));
  const note = Math.max(drift + deviationOf(runtime), maxOf(homeMoves));
  // `cents`: what each note sounds (its key plus its own frame).
  const withinCents = cents => {
    const moves = cents.map((value, i) => value - played[i]);
    return Math.abs(meanOf(moves)) <= mean + 1e-6 && maxOf(moves) <= note + 1e-6;
  };
  return { mean, note, withinCents };
}

/**
 * The chord placed in one frame: steps are keys of the scale, sounding the
 * frame's transposition higher, measured by the evaluator. Null when the frame
 * cannot hold a note that keeps its pitch. `limits` (frames away from home):
 * passed to the chord search, and give the result's `fits`. `hold` (cents,
 * Auto Adapt): movable sounding notes stay within it of the pitch they sound
 * now, in place of Stability. `ev`: the caller's evaluator for this chord, reused.
 */
function solveInFrame(keys, chord, newPitches, collection, frame, { limits = null, hold = null, ev: given = null } = {}) {
  const runtime = keys.inputRuntime;
  const drift = driftOf(runtime);
  // New Notes and Auto Adapt keep fifths and octaves before the other protected ratios.
  const tuning = { ...keys.tuning, chordRadius: radiusOf(runtime), chordProtect: protectOf(runtime),
    chordIntervalDeviation: deviationOf(runtime), chordFifthsFirst: !adaptsAll(runtime) };
  const offset = frameCentsOf(frame);
  const pitches = [...chord.map(entry => entry.hex._incomingSnapCents), ...newPitches].map(pitch => pitch - offset);
  // A note that keeps its pitch needs a key for it in this frame.
  const keepStep = entry => collection
    ? stepInFrame(collection, frame, soundingMonzo(collection, entry.hex))
    : entry.hex._incomingSnapSteps;
  // Past the search budget only the new notes are placed (on their nearest
  // keys): sounding notes stay, rather than all falling to their nearest keys.
  // (At 0 drift every note takes its nearest key.)
  const overBudget = drift > 0 && pitches.length >= 2 &&
    !chordSearchWithinBudget(pitches.length, tuning.scale.length, drift, tuning.equivInterval ?? 1200);
  const movable = chord.map(entry => entry.movable && !overBudget);
  const fixed = [...chord.map((entry, i) => movable[i] ? null : keepStep(entry)), ...newPitches.map(() => null)];
  if (chord.some((_, i) => !movable[i] && fixed[i] == null)) return null;
  // Notes that stay where they are count as held pairs, as in the Sequencer.
  const held = fixed.map(step => step != null);
  // Measured as the notes sound (see incoming-snap-evaluate.js); the caller's
  // evaluator, unless the search budget fixed notes it counts as movable.
  const ev = given && !(overBudget && chord.some(entry => entry.movable)) ? given
    : evaluator(keys, collection, chord.map((entry, i) => ({ ...entry, movable: movable[i] })), newPitches, { hold });
  const result = steps => ev.evaluate({ steps, frame }, limits);
  if (hold != null && movable.some(Boolean)) {
    // Auto Adapt: anchored where the notes sound now; keeping them all is a choice.
    // Chord Drift's mean limit widens to the move allowed, or it would forbid the fix.
    const reach = Math.max(drift, hold);
    const anchors = [...chord.map(entry => soundingCents(keys, collection, entry.hex) - offset), ...newPitches.map(() => null)];
    const keeps = [...chord.map(keepStep), ...newPitches.map(() => null)];
    const stay = chord.every((_, i) => keeps[i] != null)
      ? chooseChordSteps(pitches, tuning, reach, keeps.map(step => step != null), keeps) : null;
    return result(chooseChordSteps(pitches, tuning, reach, held, fixed,
      { soundingCents: anchors, stay, limits, holdCents: hold }));
  }
  // Stability: moving sounding notes must earn it; keeping them is always a choice.
  const stability = movable.some(Boolean) ? stabilityOf(runtime) : 0;
  if (!(stability > 0)) return result(chooseChordSteps(pitches, tuning, drift, held, fixed, { limits }));
  // Anchors: the pitch each sounding note got when it was played.
  const anchors = [...chord.map(entry => Number.isFinite(entry.hex._incomingSnapEntryCents)
    ? entry.hex._incomingSnapEntryCents - offset : null), ...newPitches.map(() => null)];
  const entrySteps = [...chord.map(entry => collection && entry.hex._incomingSnapEntryMonzo
    ? stepInFrame(collection, frame, entry.hex._incomingSnapEntryMonzo)
    : collection ? null : entry.hex._incomingSnapEntrySteps ?? entry.hex._incomingSnapSteps), ...newPitches.map(() => null)];
  const stay = chord.every((_, i) => entrySteps[i] != null)
    ? chooseChordSteps(pitches, tuning, drift, entrySteps.map(step => step != null), entrySteps) : null;
  return result(chooseChordSteps(pitches, { ...tuning, chordStability: stability }, drift, held, fixed,
    { soundingCents: anchors, stay, limits }));
}

/**
 * Without a frame collection (a degree previewed off its ratio, Depth 0): the
 * frame the fixed notes still sound in, when they share one, so they keep
 * their pitch; else home (null).
 */
function frameWithoutCollection(chord) {
  const frames = chord.filter(entry => !entry.movable).map(entry => entry.hex._incomingSnapFrame ?? null);
  if (!frames.length || !frames[0] || !frameCentsOf(frames[0])) return null;
  return frames.every(frame => frame && Math.abs(frameCentsOf(frame) - frameCentsOf(frames[0])) < 1e-9) ? frames[0] : null;
}

/**
 * Enharmonic Substitution: in a frame away from home, each movable note
 * placed anew (a new note, or a sounding one that changes pitch) whose
 * spelling is too complex takes
 * its substitute's key and frame (result.frames), if one lies within the
 * window and the chord, as it then sounds, still keeps every limit the frame's
 * chord kept: Stability (or `hold`, Auto Adapt), Chord Drift (`limits`),
 * Interval Deviation, no new crossing, and no more Protect Simple Ratios
 * excess. Where the frame's chord was already past a limit, no worse. The
 * chord stays in its frame; its radius is that of the pitches that sound.
 * `count`: the frames Modulation Depth allows.
 */
function substituted(keys, collection, chord, ev, result, count, limits = null) {
  const runtime = keys.inputRuntime;
  const window = substituteOf(runtime);
  if (!(window > 0) || result.frame === collection.home) return result;
  const steps = [...result.steps];
  // Each note's own frame: held notes of a mixed chord (solveAcrossFrames) keep theirs.
  const frames = steps.map((_, i) => frameAt(result, i));
  const original = resultCents(keys, { steps, frames });
  const cents = [...original];
  let excess = result.excess;
  let changed = false;
  for (let i = 0; i < steps.length; i++) {
    // A note kept where it sounds keeps its pitch.
    if (i < chord.length && !chord[i].movable) continue;
    const monzo = stepMonzo(collection, frames[i], steps[i]);
    if (i < chord.length) {
      const now = soundingMonzo(collection, chord[i].hex);
      if (now && now.every((e, p) => e === monzo[p])) continue;
    }
    const substitute = enharmonicSubstitute(collection, monzo, window, count, radiusOf(runtime));
    if (!substitute) continue;
    const next = [...cents];
    next[i] = stepCents(keys.tuning, substitute.steps) + frameCentsOf(substitute.frame);
    if (!ev.keepsLimits(i, next, original, limits)) continue;
    const nextExcess = ev.excessOf(next);
    if (nextExcess > excess + 1e-7) continue;
    steps[i] = substitute.steps;
    frames[i] = substitute.frame;
    cents[i] = next[i];
    excess = nextExcess;
    changed = true;
  }
  return changed ? ev.evaluate({ steps, frame: result.frame, frames }, limits) : result;
}

/**
 * Steps (and frame) for the sounding chord followed by the new pitches.
 * `hold` (cents, Auto Adapt): only results keeping movable notes within it of
 * where they sound now; null when there is none. `simplerThan` (a frame):
 * only home and frames nearer home than it. `accept`: only results it returns
 * true for are choices.
 */
export function solve(keys, chord, newPitches = [], { hold = null, simplerThan = null, accept = null } = {}) {
  const collection = collectionOf(keys);
  if (!collection) {
    const result = solveInFrame(keys, chord, newPitches, null, frameWithoutCollection(chord), { hold });
    return hold != null && !result?.holds ? null : result;
  }
  const runtime = keys.inputRuntime;
  // Past the search budget sounding notes stay where they sound, in every
  // frame and fallback below (solveInFrame decides the same for each frame).
  const notes = chord.length + newPitches.length;
  if (driftOf(runtime) > 0 && notes >= 2 && chord.some(entry => entry.movable) &&
    !chordSearchWithinBudget(notes, keys.tuning.scale.length, driftOf(runtime), keys.tuning.equivInterval ?? 1200)) {
    chord = chord.map(entry => ({ ...entry, movable: false }));
  }
  // Stability (All Notes Adapt) is absolute: a frame whose chord moves a
  // sounding note past its limit is not a choice (see the end).
  const stable = hold == null && stabilityOf(runtime) > 0 && chord.some(entry => entry.movable);
  const cost = costOf(runtime);
  const count = driftOf(runtime) > 0 ? framesAtDepth(collection, depthOf(runtime)) : 0;
  // Only this collection's own frames: a note's frame left over from other
  // Modulation Steps is not part of the pool.
  const inPool = frame => frame.index <= count && collection.byKey.get(frame.key) === frame &&
    (!simplerThan || frame.radius < simplerThan.radius - 1e-9);
  const home = collection.home;
  const current = resolveFrame(collection, keys._incomingSnapFrame);
  const ev = evaluator(keys, collection, chord, newPitches, { hold, cost });
  const { played } = ev;
  const limits = playedLimits(keys, played, played.map((_, i) => i >= chord.length || chord[i].movable),
    hold != null ? Math.max(driftOf(runtime), hold) : driftOf(runtime));
  let best = null;
  const tried = new Set();
  const consider = frame => {
    if (tried.has(frame.key)) return;
    tried.add(frame.key);
    const away = frame !== home;
    const inFrame = solveInFrame(keys, chord, newPitches, collection, frame, { limits: away ? limits : null, hold, ev });
    if (!inFrame || ((hold != null || stable) && !inFrame.holds) || !inFrame.fits) return;
    const result = substituted(keys, collection, chord, ev, inFrame, count, away ? limits : null);
    if (accept && !accept(result)) return;
    if (!best || better(result, best)) best = result;
  };
  // A single movable survivor has no intervals to optimise. Prefer home
  // whenever Stability allows the move, even at zero modulation cost.
  if (chord.length === 1 && chord[0].movable && !newPitches.length && hold == null) {
    consider(home);
    if (best?.holds) return best;
  }
  // Home first, so a tie goes home rather than staying away.
  consider(home);
  if (current !== home && inPool(current)) consider(current);
  if (count > 0) {
    let budget = MAX_FRAMES_TRIED;
    // Frames holding a tone of the chord now (or the last chord) come first.
    const context = chord.length
      ? chord.map(entry => soundingMonzo(collection, entry.hex))
      : keys._incomingSnapLastMonzos ?? [];
    const connected = [...new Set(context.flatMap(monzo => framesContaining(collection, monzo)).filter(inPool))]
      .sort((a, b) => a.index - b.index);
    const connectedKeys = new Set(connected.map(frame => frame.key));
    // The rest of the pool, read in place: the collection can hold tens of
    // thousands of frames, and only the budget's worth is ever tried.
    // Pull Home's limit holds here too: frames are sorted by radius, so the
    // first one as far from home as `simplerThan` ends the tier.
    function* rest() {
      for (let i = 0, n = Math.min(count, collection.frames.length); i < n; i++) {
        const frame = collection.frames[i];
        if (simplerThan && !(frame.radius < simplerThan.radius - 1e-9)) return;
        if (!connectedKeys.has(frame.key) && inPool(frame)) yield frame;
      }
    }
    search: for (const tier of [connected, rest()]) {
      for (const frame of tier) {
        // Sorted by radius from home: nothing later in the tier can win
        // unless it keeps Interval Deviation, protected pairs, or Stability
        // that the best breaks.
        if (best && best.violation <= 1e-7 && best.excess <= 1e-7 && best.holds && cost * frame.radius >= best.score) break;
        if (budget-- <= 0) break search;
        consider(frame);
      }
    }
  }
  // No frame keeps Stability's limit: the sounding notes stay where they sound.
  if (!best && stable) return solve(keys, chord.map(entry => ({ ...entry, movable: false })), newPitches, { simplerThan });
  if (hold != null || simplerThan) return best;
  // New Notes Adapt may hold notes only the current frame can sound.
  // Then the current frame regardless of the limits: better than misplacing them.
  if (!best && current !== home) best = solveInFrame(keys, chord, newPitches, collection, current);
  // Held notes in frames no one frame holds (Enharmonic Substitution).
  // Also when the best chord breaks Interval Deviation or pitch order: the
  // new notes may keep them against held notes that sound in other frames.
  if ((!best || best.violation > 1e-7) && chord.length && chord.every(entry => !entry.movable)) {
    const across = solveAcrossFrames(keys, chord, newPitches, collection, current, { limits, cost, count });
    if (across && (!best || better(across, best))) best = across;
  }
  // Stuck, or drifted into an impure chord: the new notes may pivot to another frame (Enharmonic Substitution).
  if (newPitches.length && chord.length && chord.every(entry => !entry.movable)) {
    const turned = pivot(keys, chord, newPitches, collection, best, { limits, cost, count });
    if (turned) best = turned;
  }
  return best ?? solveInFrame(keys, chord, newPitches, null, frameWithoutCollection(chord));
}

/**
 * Enharmonic Substitution's pivot, where a pumping progression held over
 * common tones is stuck (nothing keeps Interval Deviation and pitch order) or
 * Chord Drift forces an impure chord (a kleisma pump, say): the
 * held notes keep sounding where they are, but each may be read as a key of
 * another frame within the substitution window of it (225/224 in 53-Tertial
 * input of The Tree). The new notes are placed in that frame against those
 * readings, and the chord's frame becomes it, so what follows is found from
 * there. Its intervals with the held notes are off by at most the window;
 * once those are released, the chord sounds as placed. Home first, then the
 * PIVOT_FRAMES simplest frames within Modulation Depth. Scored as read in its
 * frame (radius plus Modulation Cost × its distance from home; `radius` stays
 * that of what sounds); Interval Deviation, Chord Drift, and Protect Simple
 * Ratios are measured as it sounds, and it wins only by the ranking
 * (`better`). Stuck, it must keep every pair of new notes and held notes
 * within Interval Deviation and in order: a smaller breach is not worth a
 * remote frame. Otherwise only a reading simpler than the best chord sounds.
 * Returns the result or null.
 */
function pivot(keys, chord, newPitches, collection, best, { limits, cost, count }) {
  const runtime = keys.inputRuntime;
  const window = substituteOf(runtime);
  const home = collection.home;
  if (!(window > 0)) return null;
  // Stuck: nothing keeps Interval Deviation and pitch order. Otherwise only a
  // reading simpler than the best chord sounds (Chord Drift forcing an impure
  // one, as a kleisma pump does): a pivot that only nears home would trade
  // pure chords for it.
  const stuck = !best || best.violation > 1e-7;
  const simplerThanBest = radius => stuck || (Number.isFinite(radius) && radius < (best.radius ?? Infinity) - 1e-9);
  const heldFrames = chord.map(entry => frameOf(collection, entry.hex));
  const { scale, equivInterval } = keys.tuning;
  const sounding = chord.map(entry => soundingCents(keys, collection, entry.hex));
  // Each held note's key in `frame` within the window, else null (null when every one already sounds there).
  const readingsIn = frame => {
    let moved = false;
    const steps = [];
    for (let i = 0; i < chord.length; i++) {
      const found = findNearestDegree(sounding[i] - frameCentsOf(frame), scale, equivInterval);
      if (!found) return null;
      const off = Math.abs(stepCents(keys.tuning, found.steps) + frameCentsOf(frame) - sounding[i]);
      if (off > window + 1e-9) return null;
      if (off > 1e-6 || heldFrames[i] !== frame) moved = true;
      steps.push(found.steps);
    }
    return moved ? steps : null;
  };
  const ev = evaluator(keys, collection, chord, newPitches, { cost });
  const finite = value => Number.isFinite(value) ? value : Infinity;
  const wins = result => !best || (better(result, best) && !(Math.abs(result.violation - best.violation) <= 1e-7 &&
    Math.abs(result.excess - best.excess) <= 1e-7 && result.holds === best.holds && !(finite(result.score) < finite(best.score) - 1e-9)));
  let chosen = null;
  let budget = MAX_FRAMES_TRIED;
  const candidates = [home, ...collection.frames.slice(0, Math.min(count, collection.frames.length, PIVOT_FRAMES))];
  for (const frame of candidates) {
    const against = chosen ?? best;
    // Sorted by radius: nothing later scores lower once Cost alone passes the best.
    if (frame !== home && against && against.violation <= 1e-7 && against.excess <= 1e-7 && cost * frame.radius >= finite(against.score)) break;
    const readings = readingsIn(frame);
    if (!readings) continue;
    if (frame !== home && budget-- <= 0) break;
    const read = chord.map((entry, i) => ({ ...entry, movable: false,
      hex: { ...entry.hex, _incomingSnapSteps: readings[i], _incomingSnapFrame: frame } }));
    const inFrame = solveInFrame(keys, read, newPitches, collection, frame);
    if (!inFrame || !simplerThanBest(inFrame.radius)) continue;
    const placed = inFrame.steps.slice(chord.length);
    const result = ev.evaluate({ steps: [...chord.map(entry => entry.hex._incomingSnapSteps), ...placed], frame,
      frames: [...heldFrames, ...newPitches.map(() => frame)] }, frame === home ? null : limits);
    if (!result.fits || (best && result.violation > 1e-7)) continue;
    // New notes spelled too complex in the pivot frame substitute as in any frame
    // (it keeps every limit the pivot kept). Scored as read in the pivot frame;
    // its radius stays that of what sounds.
    const final = { ...substituted(keys, collection, chord, ev, result, count, frame === home ? null : limits),
      score: finite(inFrame.radius) + cost * (frame.radius ?? 0), pivot: true };
    if (wins(final) && (!chosen || better(final, chosen))) chosen = final;
  }
  return chosen;
}

/**
 * Held notes no one frame holds keep their keys and frames; the new notes are
 * placed in the current frame, a held note's, or home, each against the held
 * notes it can sound. As in any frame: away from home within Chord Drift and
 * Interval Deviation of what is played (`limits`), Enharmonic Substitution for
 * the new notes, and the least Protect Simple Ratios excess, then the lowest
 * radius (of every pitch that sounds) plus `cost` times the frame's, wins.
 * A frame's search sees only the held notes it holds, so where its keys break
 * Interval Deviation or pitch order with another, each new note also tries
 * its frame's other keys within Chord Drift (nearestAcrossFrames).
 */
function solveAcrossFrames(keys, chord, newPitches, collection, current, { limits, cost, count }) {
  const ev = evaluator(keys, collection, chord, newPitches, { cost });
  const heldFrames = chord.map(entry => frameOf(collection, entry.hex));
  const candidates = [...new Map([current, ...heldFrames, collection.home]
    .filter(Boolean).map(frame => [frame.key, frame])).values()];
  let best = null;
  for (const frame of candidates) {
    const kept = chord.filter(entry => stepInFrame(collection, frame, soundingMonzo(collection, entry.hex)) != null);
    const inFrame = solveInFrame(keys, kept, newPitches, collection, frame);
    if (!inFrame) continue;
    const steps = [...chord.map(entry => entry.hex._incomingSnapSteps), ...inFrame.steps.slice(kept.length)];
    const frames = [...heldFrames, ...newPitches.map(() => frame)];
    const away = frame !== collection.home;
    let measured = ev.evaluate({ steps, frame, frames }, away ? limits : null);
    if (measured.violation > 1e-7) measured = nearestAcrossFrames(keys, ev, measured, chord.length, newPitches, away ? limits : null);
    if (!measured.fits) continue;
    const result = substituted(keys, collection, chord, ev, measured, count, away ? limits : null);
    if (!best || better(result, best)) best = result;
  }
  return best;
}

/**
 * `measured` (a mixed-frame result) with each new note in turn moved to the
 * key of its frame within Chord Drift of its pitch that ranks best against
 * the whole chord (fitting `limits` first, then `better`).
 */
function nearestAcrossFrames(keys, ev, measured, held, newPitches, limits) {
  const drift = driftOf(keys.inputRuntime) + 1e-6;
  const { scale, equivInterval } = keys.tuning;
  let best = measured;
  newPitches.forEach((pitch, k) => {
    const i = held + k;
    const frame = best.frames[i];
    const found = findNearestDegree(pitch - frameCentsOf(frame), scale, equivInterval);
    if (!found) return;
    const at = steps => stepCents(keys.tuning, steps) + frameCentsOf(frame);
    for (const direction of [-1, 1]) {
      for (let step = direction < 0 ? found.steps : found.steps + 1; Math.abs(at(step) - pitch) <= drift; step += direction) {
        if (step === best.steps[i]) continue;
        const steps = [...best.steps];
        steps[i] = step;
        const candidate = ev.evaluate({ steps, frame: best.frame, frames: best.frames }, limits);
        if ((candidate.fits && !best.fits) || (candidate.fits === best.fits && better(candidate, best))) best = candidate;
      }
    }
  });
  return best;
}

/** False octaves and fifths among played pitches, given the cents each note sounds at. */
const falseFifthsOctaves = (keys, played, values) => chordFalseFifthsOctaves(played, values, protectOf(keys.inputRuntime));
const playedOf = (chord, newPitches) => [...chord.map(entry => entry.hex._incomingSnapCents), ...newPitches];

/**
 * Auto Adapt's fix: sounding notes (and the new pitches, placed again) move
 * so fewer played octaves and fifths sound false, each sounding note at most
 * INCOMING_AUTO_MAX_MOVE from where it sounds now (a frame may come nearer).
 * First one of the notes in a false pair (fewest moved), then all of those
 * notes, then every sounding note; within a stage, fewest false pairs left,
 * then the smallest total move. No fix may make Interval Deviation or pitch
 * order worse than `before` (cents, without the fix), over every pair of notes.
 * `breaks`: the false pairs now. Returns { result, chord } (chord marks the
 * notes that move), or null.
 */
function fixFifthsOctaves(keys, chord, newPitches, breaks, before) {
  const collection = collectionOf(keys);
  const now = chord.map(entry => soundingCents(keys, collection, entry.hex));
  const played = playedOf(chord, newPitches);
  const every = evaluator(keys, collection, chord.map(entry => ({ ...entry, movable: true })), newPitches);
  const violation = every.violationOf(before) + 1e-7;
  const drift = driftOf(keys.inputRuntime) + 1e-6;
  const involved = [...new Set(breaks.flat().filter(i => i < chord.length))].sort((a, b) => a - b);
  const all = chord.map((_, i) => i);
  const stages = [involved.map(i => [i]), involved.length > 1 ? [involved] : [], involved.length < all.length ? [all] : []];
  for (const subsets of stages) {
    let best = null;
    for (const subset of subsets) {
      const movable = new Set(subset);
      const trial = chord.map((entry, i) => ({ ...entry, movable: movable.has(i) }));
      const fixed = solve(keys, trial, newPitches, { hold: INCOMING_AUTO_MAX_MOVE });
      if (!fixed) continue;
      const values = resultCents(keys, fixed);
      // A note moved in place, and each new note, stays within Chord Drift of
      // what is played (the search allows 64/63 here; home keys may lie further).
      const strays = (value, i) => (i >= now.length || Math.abs(value - now[i]) > 1e-6) && !(Math.abs(value - played[i]) <= drift);
      if (values.some(strays) || every.violationOf(values) > violation) continue;
      const left = falseFifthsOctaves(keys, played, values).length;
      if (left >= breaks.length) continue;
      const move = now.reduce((sum, cents, i) => sum + Math.abs(values[i] - cents), 0);
      if (!best || left < best.left || (left === best.left && move < best.move - 1e-7)) {
        best = { left, move, result: fixed, chord: trial };
      }
    }
    if (best) return { result: best.result, chord: best.chord };
  }
  return null;
}

/**
 * New Notes Adapt, and Auto Adapt: sounding notes keep their keys. In Auto
 * (fifths and octaves ranked first), a false 2/1 or 3/2 (or octave compound)
 * the new notes cannot avoid is fixed by moving sounding notes
 * (fixFifthsOctaves). Returns { result, chord } (chord marks the notes that may move).
 */
export function solveNewNotes(keys, chord, newPitches, auto = false) {
  const fixedChord = chord.map(entry => ({ ...entry, movable: false }));
  const result = solve(keys, fixedChord, newPitches);
  if (!auto || !chord.length || !result) return { result, chord: fixedChord };
  const breaks = falseFifthsOctaves(keys, playedOf(fixedChord, newPitches), resultCents(keys, result));
  const placed = (breaks.length && fixFifthsOctaves(keys, chord, newPitches, breaks, resultCents(keys, result))) || { result, chord: fixedChord };
  return homeward(keys, chord, newPitches, placed) ?? placed;
}

/**
 * Auto Adapt's pull home: with the chord away from home, every sounding note
 * may retune in place by up to Pull Home (homewardOf), if that places it
 * at home or in a simpler frame with a better result, its pitches no less
 * simple against 1/1 (`unison`): a move that keeps the chord but shifts it
 * off 1/1 (C 1/1, E♭ 7/6, F♯ 7/5 up 385/384 into the 11/9 frame) is no pull
 * home. Otherwise notes kept
 * from a frame would keep the chord in frames holding them. No extra charge:
 * staying away already pays Modulation Cost × the frame's distance from home.
 * `placed`: { result, chord } as placed without it. Returns the homeward
 * placement, or null.
 */
function homeward(keys, chord, newPitches, placed) {
  const collection = collectionOf(keys);
  const frame = placed.result?.frame;
  // At Cost 0 frames are free: nothing pulls home. Pull Home 0 turns it off.
  const reach = homewardOf(keys.inputRuntime);
  if (!collection || !chord.length || !frame || frame === collection.home || !(costOf(keys.inputRuntime) > 0) ||
    !(reach > 0)) return null;
  const movable = chord.map(entry => ({ ...entry, movable: true }));
  // Home keys may lie further than Chord Drift from what is played (a home
  // chord always passes); the pull home never goes there.
  const drift = driftOf(keys.inputRuntime) + 1e-6;
  const played = [...chord.map(entry => entry.hex._incomingSnapCents), ...newPitches];
  const unison = placed.result.unison;
  // Each frame is held to these rules, so a barred one does not hide another that keeps them.
  const accept = result => !(Number.isFinite(result.unison) && Number.isFinite(unison) && result.unison > unison + 1e-9) &&
    resultCents(keys, result).every((cents, i) => Math.abs(cents - played[i]) <= drift);
  const result = solve(keys, movable, newPitches, { hold: reach, simplerThan: frame, accept });
  return result && better(result, placed.result) ? { result, chord: movable } : null;
}

/**
 * Auto Adapt, after a release: the notes still sounding may hold a false
 * octave or fifth the released note forced; fix it in place if a small move
 * can. Away from home, they may then move home (homeward). Returns
 * { result, chord } or null when nothing changes.
 */
export function fixSoundingFifthsOctaves(keys, chord) {
  if (!chord.length) return null;
  const collection = collectionOf(keys);
  const breaks = chord.length < 2 ? []
    : falseFifthsOctaves(keys, playedOf(chord, []), chord.map(entry => soundingCents(keys, collection, entry.hex)));
  const fixed = breaks.length
    ? fixFifthsOctaves(keys, chord, [], breaks, chord.map(entry => soundingCents(keys, collection, entry.hex))) : null;
  // At home already, nothing pulls: skip the searches.
  const current = keys._incomingSnapFrame;
  if (!fixed && (!collection || !current || current.index === 0)) return null;
  // The notes left, where they sound: the pull home starts from there.
  const stay = fixed ?? { result: solve(keys, chord.map(entry => ({ ...entry, movable: false }))), chord };
  const home = collection?.home;
  // The notes left all sound at home already: the chord goes home with them.
  const returned = !fixed && stay.result?.frame === home && keys._incomingSnapFrame && keys._incomingSnapFrame !== home
    ? stay : null;
  return homeward(keys, chord, [], stay) ?? fixed ?? returned;
}

/**
 * Remember the chord's frame and pitches (tier one of the next search) and
 * announce a new frame. Call once the notes sound. `newCount`: new notes at
 * the end of the result.
 */
export function settleFrame(keys, chord, result, newCount = 0) {
  // A chord sounded in this phrase (First Note Pull then stops), with or without frames.
  if (chord.length + newCount >= 2) keys._incomingSnapPhraseChord = true;
  const collection = collectionOf(keys);
  // A chord placed without frames (Modulation Depth 0) replaces the last
  // chord too: an older one must not come back when frames return.
  if (!collection && chord.length + newCount >= 2) {
    keys._incomingSnapLastChord = null;
    keys._incomingSnapLastMonzos = null;
    keys._incomingSnapPhraseFrame = null;
  }
  if (!collection || !result?.frame) return;
  const previous = keys._incomingSnapFrame?.key;
  keys._incomingSnapFrame = result.frame;
  const count = chord.length + newCount;
  // The frame First Note Pull keeps a melody in: the chord's, or where a release
  // left its notes. A lone new note does not change it.
  if (chord.length || newCount >= 2) keys._incomingSnapPhraseFrame = result.frame;
  // A lone note keeps the last chord as its context (lastChordContext); a chord replaces it.
  if (count >= 2) {
    const kept = i => i < chord.length && !chord[i].movable;
    keys._incomingSnapLastMonzos = result.steps.slice(0, count)
      .map((step, i) => kept(i) ? soundingMonzo(collection, chord[i].hex) : stepMonzo(collection, frameAt(result, i), step));
    keys._incomingSnapLastChord = { collection, notes: result.steps.slice(0, count).map((step, i) => kept(i)
      ? { steps: chord[i].hex._incomingSnapSteps, frame: chord[i].hex._incomingSnapFrame ?? null }
      : { steps: step, frame: frameAt(result, i) }) };
  }
  if (previous !== result.frame.key) announceFrame(keys);
}

/**
 * Nothing sounds and the last release was INCOMING_PAUSE_MS or more ago: a new
 * phrase starts clean, at home and without the last chord's context.
 */
export function startCleanAfterPause(keys) {
  const releasedAt = keys._incomingSnapReleasedAt;
  if (releasedAt == null || Date.now() - releasedAt < INCOMING_PAUSE_MS || soundingChord(keys, false, { everyModulation: true }).length) return;
  forgetSnapContext(keys);
}

/**
 * Drop the last chord's context and return to the home frame. Also called
 * when the modulation frame changes (the context was placed in the old one),
 * and when PANIC or a lost input ends the notes.
 */
export function forgetSnapContext(keys) {
  keys._incomingSnapReleasedAt = null;
  keys._incomingSnapLastChord = null;
  keys._incomingSnapPhraseChord = false;
  keys._incomingSnapPhraseFrame = null;
  keys._incomingSnapLastMonzos = null;
  if (!keys._incomingSnapFrame || keys._incomingSnapFrame.index === 0) return;
  // No frame is home (resolveFrame). The frames are not looked up here: that
  // may build them, which PANIC must not wait for.
  keys._incomingSnapFrame = null;
  announceFrame(keys, HOME_FRAME);
}

// Home, as announced without a frame collection.
const HOME_FRAME = { ratioText: "1/1", cents: 0, index: 0 };
// The frame last announced, for a settings panel opened later, and the keyboard that announced it.
let announcedFrame = null;
let announcedBy = null;
/** The frame live Snap is in now, as last announced (null: none yet). */
export const incomingSnapFrameNow = () => announcedFrame;

const dispatchFrame = () => {
  if (typeof globalThis.dispatchEvent !== "function" || typeof CustomEvent !== "function") return;
  globalThis.dispatchEvent(new CustomEvent(INCOMING_FRAME_EVENT, { detail: announcedFrame }));
};

/** Tell the settings panel which frame live Snap is in. */
function announceFrame(keys, frame = keys._incomingSnapFrame) {
  // Cents as the ratio reads, in [0, 1200).
  announcedFrame = frame ? { ratioText: frame.ratioText, cents: ((frame.cents % 1200) + 1200) % 1200, index: frame.index } : null;
  announcedBy = keys;
  dispatchFrame();
}

/** A keyboard taken down: its frame is no longer shown (a new keyboard starts with none). */
export function forgetAnnouncedFrame(keys) {
  if (announcedBy !== keys) return;
  announcedFrame = null;
  announcedBy = null;
  dispatchFrame();
}

/** The sounding notes whose key or frame the result changes (a note without a frame is at home). */
export const movesFor = (chord, result) => chord
  .map((entry, i) => ({ ...entry, steps: result.steps[i], frame: frameAt(result, i) }))
  .filter(({ movable, steps, frame, hex }) => movable && (steps !== hex._incomingSnapSteps ||
    Math.abs(frameCentsOf(frame) - frameCentsOf(hex._incomingSnapFrame)) > 1e-9 ||
    (hex._incomingSnapFrame != null && hex._incomingSnapFrame.key !== frame?.key)));
