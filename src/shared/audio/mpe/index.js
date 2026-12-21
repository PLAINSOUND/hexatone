/**
 * mpe_synth — MPE output.
 *
 * Key design decisions:
 *
 * PB → noteOn timing:
 *   makeHex prepares pitch bend; noteOn commits the note. Snapshot chords can
 *   pass one shared Web MIDI timestamp so every member attack reaches the
 *   driver together after all voices have been allocated.
 *
 * Release tails:
 *   After noteOff, a channel stays in RELEASING state for releaseGuardMs (default
 *   500ms). No PB reset is sent during this window — the tail decays undisturbed
 *   at the note's own pitch. The channel becomes IDLE when the guard expires, and
 *   the correct PB is set before the next noteOn that uses it.
 *
 * Voice stealing:
 *   Prefers IDLE > oldest-RELEASING > oldest-SOUNDING.
 *   Optional closestPitchSteal mode (useful for slow-release microtonal presets)
 *   selects the SOUNDING channel whose bend is nearest to the incoming note's
 *   bend, minimising the audible pitch jump on the stolen tail.
 */

import { getOutputTransaction } from "../../midi/output-transaction.js";
import { allowsPerformanceCC } from "../../midi/performance-cc-policy.js";
import { runOutputCleanup, silentOutputHex } from "../output-lifecycle.js";
import { midiOutputDiagnosticId } from "../output-diagnostics.js";

import { VoicePool } from "../../polyphony/voice-pool-oldest.js";
import { scalaToCents } from "../../tuning/parse-scale.js";
import { traceMidiOutput } from "../../../debug/midi-jitter.js";
import { sendMpeZonePitchBendRange } from "../../midi/rpn.js";
import { createAutoMpeYzScheduler } from "./auto-yz.js";

// PB and noteOn are sent in the same synchronous call — the MIDI driver
// processes them in FIFO order, so PB always arrives before noteOn.
// noteOff is NEVER delayed — delaying it risks stuck notes.
const RELEASE_GUARD_MS = 500;
const ACTIVE_MPE_NOTES_STORAGE_PREFIX = "hexatone_active_mpe_notes:";

function activeMpeNotesStorageKey(midiOutput) {
  const outputIdentity = midiOutput?.id ?? midiOutput?.name ?? "default";
  return `${ACTIVE_MPE_NOTES_STORAGE_PREFIX}${String(outputIdentity)}`;
}

function readStoredMpeNotes(midiOutput) {
  try {
    const stored = globalThis.sessionStorage?.getItem(activeMpeNotesStorageKey(midiOutput));
    const parsed = stored ? JSON.parse(stored) : {};
    if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(([channel, note]) => {
        const channel0 = Number(channel);
        return (
          Number.isInteger(channel0) &&
          channel0 >= 0 &&
          channel0 <= 15 &&
          Number.isInteger(note) &&
          note >= 0 &&
          note <= 127
        );
      }),
    );
  } catch {
    return {};
  }
}

function writeStoredMpeNotes(midiOutput, notesByChannel) {
  try {
    const storage = globalThis.sessionStorage;
    if (!storage) return;
    const key = activeMpeNotesStorageKey(midiOutput);
    if (Object.keys(notesByChannel).length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(notesByChannel));
  } catch {
    // MIDI output must remain usable when storage is unavailable or full.
  }
}

function readPersistedMpeNotes(midiOutput) {
  const transaction = getOutputTransaction();
  if (!transaction) return readStoredMpeNotes(midiOutput);
  const key = activeMpeNotesStorageKey(midiOutput);
  if (!transaction.data.has(key)) transaction.data.set(key, readStoredMpeNotes(midiOutput));
  return transaction.data.get(key);
}
function writePersistedMpeNotes(midiOutput, notesByChannel) {
  const transaction = getOutputTransaction();
  if (!transaction) return writeStoredMpeNotes(midiOutput, notesByChannel);
  const key = activeMpeNotesStorageKey(midiOutput);
  transaction.data.set(key, notesByChannel);
  transaction.finalizers.set(key, () => writeStoredMpeNotes(midiOutput, transaction.data.get(key)));
}

function rememberMpeNoteOn(midiOutput, channel0, note) {
  const notesByChannel = readPersistedMpeNotes(midiOutput);
  notesByChannel[channel0] = note;
  writePersistedMpeNotes(midiOutput, notesByChannel);
}

function forgetMpeNote(midiOutput, channel0, note) {
  const notesByChannel = readPersistedMpeNotes(midiOutput);
  if (Number(notesByChannel[channel0]) !== note) return;
  delete notesByChannel[channel0];
  writePersistedMpeNotes(midiOutput, notesByChannel);
}

function releasePersistedMpeNotes(midiOutput) {
  if (!midiOutput) return;
  const notesByChannel = readPersistedMpeNotes(midiOutput);
  runOutputCleanup([
    ...Object.entries(notesByChannel).map(([channel, note]) =>
      () => midiOutput.send([0x80 + Number(channel), note, 0])),
    () => writePersistedMpeNotes(midiOutput, {}),
  ]);
}

function calculateFreqAtCentralDegree(fundamental, reference_degree, center_degree, scale) {
  let ref_cents = 0;
  if (reference_degree > 0) ref_cents = scalaToCents(scale[reference_degree - 1]); // cents from 1/1 to reference degree
  let center_cents = 0;
  if (center_degree > 0) center_cents = scalaToCents(scale[center_degree - 1]); // cents from 1/1 to center degree
  return fundamental * Math.pow(2, (center_cents - ref_cents) / 1200);
}

function freqToMidiAndCents(freq, center_degree, channel, scale, mode) {
  let center_cents = 0;
  if (center_degree > 0) center_cents = scalaToCents(scale[center_degree - 1]);
  const targetMidi = 69 + 12 * Math.log2(freq / 440) - center_cents * 0.01; // MIDIcents

  let note, deviation;
  if (mode === "Ableton_workaround") {
    // Start from the nearest MIDI note to the target, then offset by channel index
    // so the note's value mod 16 matches the 0-indexed channel.
    // Channels 0–7  add  0..+7  semitones (offset = c)
    // Channels 8–15 add -8..-1  semitones (offset = c - 16)
    // This keeps the played note within ±8 semitones (half an octave) of the
    // target, with pitch bend correcting the remainder.
    const c = channel - 1; // 0-indexed
    const nearestNote = Math.max(0, Math.min(127, Math.round(targetMidi)));
    const channelOffset = c - 16 * Math.floor(c / 8); // 0..+7 or -8..-1
    note = Math.max(0, Math.min(127, nearestNote + channelOffset));
    deviation = (targetMidi - note) * 100.0;
  } else {
    note = Math.max(0, Math.min(127, Math.round(targetMidi)));
    deviation = (targetMidi - note) * 100.0;
  }
  return { note, deviation };
}

function deviationToBend(cents_offset, bendRange) {
  const ratio = cents_offset / (bendRange * 100);
  const raw = Math.round(ratio * 8192);
  const clamped = Math.max(-8192, Math.min(8191, raw));
  return clamped + 8192; // unsigned 0–16383
}

function deviationToBend21(cents_offset, bendRange) {
  const ratio = cents_offset / (bendRange * 100);
  const raw = Math.round(ratio * 1048576);
  const clamped = Math.max(-1048576, Math.min(1048448, raw));
  return clamped + 1048576; // unsigned 0–2097024
}

function sendBend(midi_output, channel0, bend, timestamp) {
  const lsb = bend & 0x7f;
  const msb = (bend >> 7) & 0x7f;
  const message = [0xe0 + channel0, lsb, msb];
  if (Number.isFinite(Number(timestamp))) midi_output.send(message, Number(timestamp));
  else midi_output.send(message);
}

function sendMpePlusLsb(midi_output, channel0, value, timestamp) {
  const message = [0xb0 + channel0, 87, value & 0x7f];
  if (Number.isFinite(Number(timestamp))) midi_output.send(message, Number(timestamp));
  else midi_output.send(message);
}

function sendBend21(midi_output, channel0, bend21, timestamp) {
  sendMpePlusLsb(midi_output, channel0, bend21 & 0x7f, timestamp);
  sendBend(midi_output, channel0, (bend21 >> 7) & 0x3fff, timestamp);
}

function traceMpePitchbend(channel, note, value) {
  traceMidiOutput("mpePitchbendOut", {
    family: "mpe",
    channel,
    note,
    value,
  });
}

function createMpePlusPitchBendScheduler(midi_output) {
  // `at` places the bend inside a timed carrier change; otherwise it waits
  // only for the channel to be free.
  const send = (hex, value, at) => {
    if (!hex.release) {
      const c = hex.channel - 1;
      sendBend21(midi_output, c, value, at ?? hex._channelFreeAt?.());
      hex._lastSentBend21 = value;
      hex._lastSentBend = (value >> 7) & 0x3fff;
      traceMpePitchbend(hex.channel, hex.note, value);
    }
  };

  return {
    enqueue(hex, value) {
      send(hex, value);
    },
    sendImmediate(hex, value, at) {
      send(hex, value, at);
    },
    cancel() {},
    clear() {},
  };
}

function send14BitCc(midi_output, channel0, cc, value14) {
  sendMpePlusLsb(midi_output, channel0, value14 & 0x7f);
  midi_output.send([0xb0 + channel0, cc & 0x7f, (value14 >> 7) & 0x7f]);
}

function send14BitChannelPressure(midi_output, channel0, value14) {
  sendMpePlusLsb(midi_output, channel0, value14 & 0x7f);
  midi_output.send([0xd0 + channel0, (value14 >> 7) & 0x7f]);
}

function sendMpePanic(
  midi_output,
  masterChannel0,
  voiceIds,
  { lastNotesByChannel = [], resetExpression = false } = {},
) {
  if (!midi_output) return;
  const messages = [];
  for (const { channel0, note } of lastNotesByChannel) {
    if (!Number.isInteger(channel0) || !Number.isInteger(note)) continue;
    messages.push([0x80 + channel0, Math.max(0, Math.min(127, note)), 0]);
  }
  if (resetExpression) {
    for (const channel of voiceIds) {
      const channel0 = channel - 1;
      messages.push([0xb0 + channel0, 74, 0], [0xd0 + channel0, 0]);
    }
  }
  const channels = new Set([
    ...(masterChannel0 >= 0 ? [masterChannel0] : []),
    ...voiceIds.map((channel) => channel - 1),
  ]);
  for (const channel0 of channels) {
    messages.push([0xb0 + channel0, 123, 0], [0xb0 + channel0, 120, 0]); // All Notes/Sound Off
  }
  // Some MPE receivers do not treat channel-mode CC120/123 as a complete
  // zone clear. Release the exact voices retained from this page (or a crashed
  // predecessor) before sending the standard channel-mode fallback. Every
  // message is attempted even if one fails; the failures are reported together.
  runOutputCleanup([
    () => releasePersistedMpeNotes(midi_output),
    ...messages.map((message) => () => midi_output.send(message)),
  ]);
}

export const create_mpe_synth = async (
  midi_output,
  master_ch,
  lo_ch,
  hi_ch,
  fundamental = 440,
  reference_degree = 0,
  center_degree = 0,
  midiin_anchor_note = 60,
  scale,
  mpe_mode = "Ableton_workaround",
  bendRange = 48,
  bendRangeManager = 2,
  _equivSteps = 12,
  _equave = 2,
  releaseGuardMs = RELEASE_GUARD_MS, // ms — should match your synth's longest release
  closestPitchSteal = true, // steal closest-pitch SOUNDING voice
  mpePlusPitchBendEnabled = false,
  autoGenerateMpeYzEnabled = false,
) => {
  if (!midi_output) return null;

  const actualBendRange = mpe_mode === "Ableton_workaround" ? 48 : bendRange || 48;
  const managerBendRange = mpe_mode === "Ableton_workaround" ? 2 : bendRangeManager || 2;
  const masterCh = master_ch != "-1" ? parseInt(master_ch) - 1 : -1;
  const voiceIds = [];
  for (let ch = lo_ch; ch <= hi_ch; ch++) voiceIds.push(ch);

  const pool = new VoicePool(voiceIds, releaseGuardMs, closestPitchSteal);
  const diagnosticId = midiOutputDiagnosticId("MPE Out", midi_output, `${lo_ch}–${hi_ch}`);
  const deferredTimers = new Set();
  let shuttingDown = false;
  const scheduleDeferred = (callback, delayMs) => {
    const timerId = setTimeout(() => {
      deferredTimers.delete(timerId);
      if (!shuttingDown) callback();
    }, delayMs);
    deferredTimers.add(timerId);
    return timerId;
  };

  const freqAtCentral = calculateFreqAtCentralDegree(
    fundamental,
    reference_degree,
    center_degree,
    scale,
  );
  const midiNoteForDegree0 = midiin_anchor_note;

  // A browser renderer crash cannot run beforeunload or component teardown.
  // Clear the configured MPE zone on every fresh session so an external synth
  // cannot retain note-ons whose owning browser process no longer exists.
  sendMpePanic(midi_output, masterCh, voiceIds);

  // Send MPE-zone and pitch-bend configuration immediately.
  sendMpeZonePitchBendRange(midi_output, {
    managerChannel0: masterCh,
    memberChannels0: voiceIds.map((channel) => channel - 1),
    memberBendRange: actualBendRange,
    managerBendRange,
  });

  // Centre every member channel on startup so the first note cannot inherit a
  // stale bend from an earlier MPE session.
  for (const ch of voiceIds) {
    const c = ch - 1;
    midi_output.send([0xe0 + c, 0, 64]); // 8192 = centred
  }
  // PB centre reset — deferred so old release tails finish first
  scheduleDeferred(() => {
    for (const ch of voiceIds) {
      const c = ch - 1;
      if (pool.getChannelState(ch) === "IDLE") {
        midi_output.send([0xe0 + c, 0, 64]); // 8192 = centred
      }
    }
  }, releaseGuardMs);

  const activeHexes = new Set();
  const mpePlusPitchBendScheduler = createMpePlusPitchBendScheduler(midi_output);
  const autoMpeYzScheduler = createAutoMpeYzScheduler(midi_output);
  let mpePlusPitchBendDefault = mpePlusPitchBendEnabled === true;
  let autoGenerateMpeYzDefault = autoGenerateMpeYzEnabled === true;
  // Every voice and step is attempted even if one send fails (a disconnected
  // port); the failures are then reported together.
  const releaseAllVoices = () => runOutputCleanup([
    ...[...activeHexes].map((hex) => () => hex.noteOff(0)),
    () => mpePlusPitchBendScheduler.clear(),
    ...voiceIds.map((channel) => () => autoMpeYzScheduler.reset(channel)),
  ]);

  return {
    family: "mpe",
    diagnosticId,
    makeHex: (
      coords,
      cents,
      steps,
      equaves,
      equivSteps,
      cents_prev,
      cents_next,
      note_played,
      velocity_played,
      _bend,
      _degree0toRef_ratio,
      _playbackOptions,
    ) => {
      if (shuttingDown) return silentOutputHex(coords, cents);
      const hex = new MpeHex(
        coords,
        cents,
        velocity_played,
        steps,
        center_degree,
        midi_output,
        pool,
        freqAtCentral,
        midiNoteForDegree0,
        actualBendRange,
        mpe_mode,
        scale,
        note_played,
        masterCh,
        mpePlusPitchBendDefault,
        mpePlusPitchBendScheduler,
        autoGenerateMpeYzDefault,
        autoMpeYzScheduler,
        scheduleDeferred,
      );
      if (hex._stolenVoiceKey) {
        const victim = [...activeHexes].find(
          (candidate) => candidate === hex._stolenVoiceKey,
        );
        victim?._invalidateDisplacedVoice();
      }
      hex.diagnosticId = diagnosticId;
      activeHexes.add(hex);
      const originalNoteOff = hex.noteOff.bind(hex);
      hex.noteOff = (release_velocity, timestamp) => {
        originalNoteOff(release_velocity, timestamp);
        activeHexes.delete(hex);
      };
      return hex;
    },

    /** Clear every voice channel and the manager channel with CC123 + CC120. */
    allSoundOff: () => {
      // Invalidate worker/timer generations first, then discard Web MIDI data
      // already queued with future timestamps. PANIC deliberately owns the
      // whole configured output at this point.
      runOutputCleanup([
        () => autoMpeYzScheduler.clear(),
        () => {
          if (typeof midi_output.clear !== "function") return;
          midi_output.clear();
          // The queued attacks and releases are gone, so no channel waits for them.
          clearChannelBusy(pool);
          for (const hex of activeHexes) {
            hex._channelFreeTimestamp = null;
            hex._noteOnTimestamp = null;
          }
        },
        () => sendMpePanic(midi_output, masterCh, voiceIds, {
          lastNotesByChannel: voiceIds.map((channel) => ({
            channel0: channel - 1,
            note: pool.getLastNote(channel),
          })),
          resetExpression: true,
        }),
      ]);
    },

    applyControllerState: (state = {}, { eaganModwheelBrightness = false } = {}) => {
      if (!midi_output || masterCh < 0) return;
      const ccValues = state.ccValues || {};
      for (const [cc, value] of Object.entries(ccValues)) {
        if (!allowsPerformanceCC(cc)) continue;
        if (Number(cc) === 1 && eaganModwheelBrightness) {
          for (const mapped of [13, 83])
            midi_output.send([0xb0 + masterCh, mapped, Math.max(0, Math.min(127, value))]);
          continue;
        }
        midi_output.send([0xb0 + masterCh, Number(cc) & 0x7f, Math.max(0, Math.min(127, value))]);
      }
      if (state.channelPressure != null) {
        midi_output.send([0xd0 + masterCh, Math.max(0, Math.min(127, state.channelPressure))]);
      }
      // The pitch wheel bends each MPE note on its own channel, never the
      // manager channel: receivers that ignore a manager bend still follow it.
    },

    releaseAll: releaseAllVoices,

    shutdown: ({ disconnected = false } = {}) => {
      if (shuttingDown) return;
      // Permission shutdown clears the port's future queue first. Its pending
      // attacks no longer exist, so release owned notes immediately as well.
      const voices = [...activeHexes];
      runOutputCleanup([
        // A timestamped Note Off may already have removed its hex from the
        // active set. Clearing the port queue cancels that release too.
        ...(disconnected ? voiceIds.map((channel) => () => {
          const note = pool.getLastNote(channel);
          if (pool.getChannelState(channel) === "RELEASING" && note != null) {
            midi_output.send([0x80 + channel - 1, note, 0]);
          }
        }) : []),
        () => { if (disconnected) for (const hex of voices) hex._noteOnTimestamp = null; },
        ...voices.map((hex) => () => hex.noteOff(0)),
        // Timers and schedulers stop even when a send above failed.
        () => {
          shuttingDown = true;
          for (const timerId of deferredTimers) clearTimeout(timerId);
          deferredTimers.clear();
        },
        () => mpePlusPitchBendScheduler.clear(),
        ...voiceIds.map((channel) => () => {
          const channel0 = channel - 1;
          midi_output.send([0xb0 + channel0, 74, 0]);
          midi_output.send([0xd0 + channel0, 0]);
        }),
        () => autoMpeYzScheduler.shutdown(),
      ]);
    },

    setMpePlusPitchBendEnabled: (enabled) => {
      mpePlusPitchBendDefault = enabled === true;
      for (const hex of activeHexes) hex.setMpePlusPitchBendEnabled(enabled);
    },

    setAutoGenerateMpeYzEnabled: (enabled) => {
      autoGenerateMpeYzDefault = enabled === true;
      for (const hex of activeHexes) hex.setAutoGenerateMpeYzEnabled(enabled);
    },
  };
};

// When each member channel is free for a new voice: the time its last Note
// Off is scheduled for. A voice released ahead of its scheduled attack stays
// the channel's owner until then, through the pool's RELEASING state.
const channelBusyUntil = new WeakMap();
function markChannelBusy(pool, channel, at) {
  if (!channelBusyUntil.has(pool)) channelBusyUntil.set(pool, new Map());
  const busy = channelBusyUntil.get(pool);
  busy.set(channel, Math.max(busy.get(channel) ?? 0, at));
}
function clearChannelBusy(pool) {
  channelBusyUntil.delete(pool);
}
function channelFreeTimestamp(pool, channel) {
  return channelBusyUntil.get(pool)?.get(channel) ?? null;
}

function MpeHex(
  coords,
  cents,
  velocity_played,
  steps,
  center_degree,
  midi_output,
  pool,
  freqAtCentral,
  midiNoteForDegree0,
  bendRange,
  mode,
  scale,
  note_played,
  masterCh,
  mpePlusPitchBendEnabled,
  mpePlusPitchBendScheduler,
  autoGenerateMpeYzEnabled,
  autoMpeYzScheduler,
  scheduleDeferred,
) {
  this.coords = coords;
  this.cents = cents;
  this.supportsMpeTimbre = true;
  this.steps = steps;
  this.center_degree = center_degree;
  this.release = false;
  this.midi_output = midi_output;
  this.pool = pool;
  this.freqAtCentral = freqAtCentral;
  this.midiNoteForDegree0 = midiNoteForDegree0;
  this.bendRange = bendRange;
  this.mode = mode;
  this.scale = scale;
  this.velocity = Math.max(1, Math.min(127, velocity_played || 72));
  this.note_played = note_played;
  this.mpePlusPitchBendEnabled = mpePlusPitchBendEnabled === true;
  this.mpePlusPitchBendScheduler = mpePlusPitchBendScheduler;
  this.autoGeneratesMpeYZ = autoGenerateMpeYzEnabled === true;
  this.autoMpeYzScheduler = autoMpeYzScheduler;
  this.scheduleDeferred = scheduleDeferred;
  this._lastSentBend = null;
  this._lastSentBend21 = null;
  this._lastSentAftertouch = null;
  this._lastSentAftertouch14 = null;
  this._lastSentCc74 = null;
  this._lastSentCc7414 = null;
  this._noteOnSent = false;
  this._noteOnTimestamp = null;
  // masterCh is 0-indexed (same as c = channel - 1); -1 means no manager channel.
  this.masterCh = masterCh ?? -1;

  // Calculate the pitch we need before allocating, so closestPitchSteal can use it
  const freq = freqAtCentral * Math.pow(2, cents / 1200);
  const midiPitch = 69 + 12 * Math.log2(freq / 440);
  // channel not yet known, use placeholder 1 for Ableton mode (corrected below)
  const { note: noteGuess } = freqToMidiAndCents(freq, center_degree, 1, scale, mode);
  const bendGuess = deviationToBend((midiPitch - noteGuess) * 100, bendRange);

  const {
    slot,
    allocationToken,
    stolen,
    stolenVoiceKey,
    stolenSlot,
    stolenNote,
    retrigger,
  } = pool.noteOn(coords, bendGuess, noteGuess, midiPitch, this);

  this.channel = slot; // 1-based
  this.allocationToken = allocationToken;
  // A previous voice whose release is still scheduled owns the channel until it.
  const busyUntil = channelFreeTimestamp(pool, slot);
  if (busyUntil != null && busyUntil > performance.now()) this._channelFreeTimestamp = busyUntil;
  this._stolenCoords = stolen;
  this._stolenVoiceKey = stolenVoiceKey;

  // Recalculate with actual channel (matters for Ableton_workaround mode)
  const { note, deviation } = freqToMidiAndCents(freq, center_degree, this.channel, scale, mode);
  this.note = note;
  this.bend = deviationToBend(deviation, bendRange);
  this.bend21 = deviationToBend21(deviation, bendRange);
  const c = this.channel - 1;

  // For all cases: send noteOff on the outgoing voice (if any), then
  // PB + noteOn on the new channel. No CC120 — let the synth's release
  // envelope run naturally. A brief pitch shift on a dying tail is less
  // disruptive than a hard cut that can destabilise soft synth patches.
  if (retrigger) {
    // Same coords re-pressed while still held: the pool reused the same channel.
    // Send noteOff for the previously-held note so the synth doesn't stack voices.
    const prevNote = pool.getLastNote(this.channel);
    midi_output.send([0x80 + c, prevNote, 0]);
  } else if (stolenSlot !== null && stolenNote != null) {
    // SOUNDING steal: send noteOff so the release envelope runs. A victim
    // whose attack is still scheduled releases after it, never before; one
    // whose attack was never sent needs no release (its noteOn is dropped).
    const victim = stolenVoiceKey instanceof MpeHex ? stolenVoiceKey : null;
    if (!victim || victim._noteOnSent) {
      const at = victim?._pendingOnsetGuard() ?? null;
      const message = [0x80 + (stolenSlot - 1), stolenNote, 0];
      if (at == null) midi_output.send(message);
      else midi_output.send(message, at);
      forgetMpeNote(midi_output, stolenSlot - 1, stolenNote);
      // The channel is this voice's only after that release: its bend and
      // attack wait for it, so the stolen attack never sounds with this bend.
      if (at != null) this._channelFreeTimestamp = Math.max(this._channelFreeTimestamp ?? 0, at);
    }
  }
  // RELEASING reuse: tail already decaying — no message needed,
  // new PB will briefly affect it but it's already quiet.

  // PB then noteOn — FIFO order guarantees PB arrives first
  if (this.mpePlusPitchBendEnabled) {
    this._sendMpePlusPitchBend(this.bend21, { immediate: true });
  } else {
    sendBend(midi_output, c, this.bend, this._channelFreeAt());
    this._lastSentBend = this.bend;
    traceMidiOutput("mpePitchbendOut", {
      family: "mpe",
      channel: this.channel,
      note: this.note,
      value: this.bend,
    });
  }
  pool.setLastBend(this.channel, this.bend);
  pool.setLastNote(this.channel, this.note);
  pool.setLastPitch(this.channel, midiPitch);
  // Construction only prepares the voice. The caller commits the attack with
  // noteOn(timestamp), so the MIDI timing offset applies and any pre-bend
  // applied in between reaches the channel before the Note On.
}

MpeHex.prototype.noteOn = function (timestamp) {
  if (this.release || this._noteOnSent) return;
  // A voice stolen before its deferred attack never sounds on its old channel.
  if (this.pool?.owns && !this._ownsVoiceChannel()) return;
  const c = this.channel - 1;
  const requested = Number.isFinite(Number(timestamp)) ? Number(timestamp) : undefined;
  const freeAt = this._channelFreeAt();
  const at = freeAt == null ? requested : Math.max(requested ?? 0, freeAt);
  const message = [0x90 + c, this.note, this.velocity];
  if (at == null) this.midi_output.send(message);
  else this.midi_output.send(message, at);
  this._noteOnSent = true;
  this._noteOnTimestamp = at ?? null;
  rememberMpeNoteOn(this.midi_output, c, this.note);
  traceMidiOutput("mpeNoteOn", {
    family: "mpe",
    channel: this.channel,
    note: this.note,
    value: this.velocity,
  });
  if (this.autoGeneratesMpeYZ) {
    this.autoMpeYzScheduler?.onset(this.channel, this.velocity, at);
  }
};

MpeHex.prototype.transitionSnapshotExpression = function (note, durationMs) {
  if (!this.autoGeneratesMpeYZ || this.release || !this._ownsVoiceChannel()) return false;
  const velocity = Math.max(
    1,
    Math.min(127, Number(note?.attackVelocity ?? note?.velocity ?? this.velocity) || this.velocity),
  );
  const pressure = Number.isFinite(note?.pressure14)
    ? Number(note.pressure14) >> 7
    : Number(note?.pressure) || 0;
  this.velocity = velocity;
  this.autoMpeYzScheduler?.continuation(
    this.channel,
    velocity,
    pressure,
    Math.max(0, Number(durationMs) || 0),
  );
  return true;
};

// A release (or carrier change) for an attack still scheduled in the future
// must land just after it, never before.
MpeHex.prototype._pendingOnsetGuard = function () {
  const now =
    typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Infinity;
  return this._noteOnTimestamp != null && this._noteOnTimestamp > now
    ? this._noteOnTimestamp + 0.5
    : null;
};

// A voice that stole a channel whose attack is still scheduled sends on it
// only after that voice's release, which lands just after the stolen attack.
MpeHex.prototype._channelFreeAt = function () {
  if (this._channelFreeTimestamp == null) return undefined;
  const now =
    typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Infinity;
  return this._channelFreeTimestamp > now ? this._channelFreeTimestamp : undefined;
};

MpeHex.prototype._ownsVoiceChannel = function () {
  return this.pool?.owns?.(this.coords, this.channel, this.allocationToken, this) === true;
};

MpeHex.prototype._invalidateDisplacedVoice = function () {
  this.mpePlusPitchBendScheduler?.cancel(this);
  this.release = true;
  if (!Number.isFinite(this._displacedAt)) {
    this._displacedAt =
      typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Date.now();
  }
};

MpeHex.prototype.hasDisplacedVoice = function () {
  return !this._ownsVoiceChannel();
};

MpeHex.prototype.displacedVoiceAt = function () {
  return Number.isFinite(this._displacedAt) ? this._displacedAt : Infinity;
};

/**
 * Restore a logically retained sequencer note after MPE voice stealing.
 * Recovery is deliberately admission-only: it may consume an idle/releasing
 * channel, but it must never steal another sounding voice. New attacks have
 * already been committed before the sequencer invokes this method.
 */
MpeHex.prototype.recoverDisplacedVoice = function (note = null, timestamp) {
  if (this._ownsVoiceChannel()) return true;
  if (!this.pool?.canAllocateWithoutSoundingSteal?.()) return false;

  const velocity = Number(note?.attackVelocity ?? note?.velocity);
  if (Number.isFinite(velocity)) this.velocity = Math.max(1, Math.min(127, Math.round(velocity)));

  const freq = this.freqAtCentral * Math.pow(2, this.cents / 1200);
  const midiPitch = 69 + 12 * Math.log2(freq / 440);
  const { note: noteGuess } = freqToMidiAndCents(
    freq,
    this.center_degree,
    1,
    this.scale,
    this.mode,
  );
  const bendGuess = deviationToBend((midiPitch - noteGuess) * 100, this.bendRange);
  const allocation = this.pool.noteOn(this.coords, bendGuess, noteGuess, midiPitch, this);
  // The availability check and allocation run synchronously. Keep this guard
  // defensive in case the pool policy changes later.
  if (allocation.stolen != null) return false;

  this.channel = allocation.slot;
  this.allocationToken = allocation.allocationToken;
  this._stolenCoords = null;
  const tuned = freqToMidiAndCents(freq, this.center_degree, this.channel, this.scale, this.mode);
  this.note = tuned.note;
  this.bend = deviationToBend(tuned.deviation, this.bendRange);
  this.bend21 = deviationToBend21(tuned.deviation, this.bendRange);
  this.release = false;
  this._displacedAt = null;
  this._noteOnSent = false;
  this._noteOnTimestamp = null;
  this._lastSentAftertouch = null;
  this._lastSentAftertouch14 = null;
  this._lastSentCc74 = null;
  this._lastSentCc7414 = null;

  const channel0 = this.channel - 1;
  if (this.mpePlusPitchBendEnabled) {
    this._sendMpePlusPitchBend(this.bend21, { immediate: true });
  } else {
    sendBend(this.midi_output, channel0, this.bend);
    this._lastSentBend = this.bend;
  }
  this.pool.setLastBend(this.channel, this.bend);
  this.pool.setLastNote(this.channel, this.note);
  this.pool.setLastPitch(this.channel, midiPitch);
  this.noteOn(timestamp);
  return true;
};

MpeHex.prototype.noteOff = function (release_velocity, timestamp) {
  if (this.release) return;
  // A stolen MPE hex still exists in higher-level legato registries, but its
  // channel now belongs to another note. It must never note-off that owner.
  if (!this._ownsVoiceChannel()) {
    this._invalidateDisplacedVoice();
    return;
  }
  const c = this.channel - 1;
  const vel = release_velocity != null ? release_velocity : this.velocity;
  this.mpePlusPitchBendScheduler?.cancel(this);
  // Send noteOff immediately — no PB reset during the release tail
  const requestedAt = Number.isFinite(Number(timestamp)) ? Number(timestamp) : null;
  const pendingOnsetGuard = this._pendingOnsetGuard();
  const at =
    requestedAt == null
      ? pendingOnsetGuard
      : pendingOnsetGuard == null
        ? requestedAt
        : Math.max(requestedAt, pendingOnsetGuard);
  const message = [0x80 + c, this.note, vel];
  // A failed send (disconnected port) must still free the channel below.
  let sendError = null;
  try {
    if (at == null) this.midi_output.send(message);
    else this.midi_output.send(message, at);
  } catch (error) { sendError = error; }
  if (at != null && at > performance.now()) markChannelBusy(this.pool, this.channel, at);
  forgetMpeNote(this.midi_output, c, this.note);
  traceMidiOutput("mpeNoteOff", {
    family: "mpe",
    channel: this.channel,
    note: this.note,
    value: vel,
  });
  if (this.autoGeneratesMpeYZ) {
    this.autoMpeYzScheduler?.release(this.channel, vel, at ?? undefined);
  }
  // Mark RELEASING in pool (starts the guard timer)
  this.pool.noteOff(this.coords, this.allocationToken, this);
  // Guard against aftertouch arriving after release
  this.release = true;

  // After the release tail decays, reset PB to centre only if this exact
  // allocation generation still owns the pending release. This keeps channels
  // clean without resetting one that was reallocated in the meantime.
  const channel = this.channel;
  const allocationToken = this.allocationToken;
  const pool = this.pool;
  const midi_out = this.midi_output;
  this.scheduleDeferred(() => {
    if (pool.completeRelease(channel, allocationToken)) {
      try { midi_out.send([0xe0 + c, 0, 64]); } // PB centred (8192)
      catch { /* the port is gone; nothing left to centre */ }
    }
  }, pool._releaseGuardMs + 10);
  if (sendError) throw sendError;
};

/**
 * Retune a held note to newCents.
 * Sends a single pitch bend update — no interpolation timers.
 * The UI interaction already provides natural rate limiting.
 * If the MIDI note number needs to change, sends noteOff → PB → noteOn
 * using WebMIDI timestamps.
 *
 * @param {number}  newCents  - Target pitch in cents from freqAtCentral.
 * @param {boolean} bendOnly  - When true (controller expression bend), never change
 *                              the MIDI note number — only clamp and send pitch bend.
 *                              Prevents reattack when the bend crosses a semitone boundary.
 */
MpeHex.prototype.retune = function (newCents, bendOnly = false) {
  // Guard: never retune a released note. The TuneCell glide rAF can outlive
  // noteOff (it's not cancelled on latch toggle), so without this check:
  //  - PB messages continue to a RELEASING channel → audible pitch bend on tail
  //  - A note-number change triggers noteOff+noteOn on a RELEASING channel → ghost note
  if (this.release) return;
  // Voice stealing removes this coordinate from the pool before reassigning
  // the channel. A stale sequencer voice must not bend the replacement note.
  if (!this._ownsVoiceChannel()) {
    this._invalidateDisplacedVoice();
    return;
  }
  this.cents = newCents;

  const freq = this.freqAtCentral * Math.pow(2, newCents / 1200);
  const { note, deviation } = freqToMidiAndCents(
    freq,
    this.center_degree,
    this.channel,
    this.scale,
    this.mode,
  );
  const c = this.channel - 1;

  if (!bendOnly && note !== this.note) {
    // Scale/tuning change: note number must change — noteOff → PB → noteOn.
    //
    // Unlike the constructor — where PB_GUARD_MS is needed because there is a JS return
    // between the PB send and the noteOn call — here all three messages are sent in the
    // same synchronous call. The MIDI driver processes them in FIFO order, so PB arrives
    // before noteOn without any scheduling gap.
    //
    // Using PB_GUARD_MS here creates a 2ms window where a sustainOff noteOff (sent
    // without a timestamp) can arrive at the driver BEFORE the scheduled noteOn, leaving
    // the rescheduled note stuck. Removing the timestamp eliminates that race entirely.
    const newBend = deviationToBend(deviation, this.bendRange);
    const newBend21 = deviationToBend21(deviation, this.bendRange);
    // Not attacked yet: noteOn will send the new carrier. Attack scheduled
    // in the future: move it just after that attack, never before it.
    const attacked = this._noteOnSent;
    const at = attacked ? this._pendingOnsetGuard() : this._channelFreeAt() ?? null;
    const send = message => (at == null ? this.midi_output.send(message) : this.midi_output.send(message, at));
    if (attacked) {
      send([0x80 + c, this.note, this.velocity]);
      forgetMpeNote(this.midi_output, c, this.note);
      traceMidiOutput("mpeNoteOff", {
        family: "mpe",
        channel: this.channel,
        note: this.note,
        value: this.velocity,
      });
    }
    this.note = note;
    this.bend = newBend;
    this.bend21 = newBend21;
    this.pool.setLastBend(this.channel, this.bend);
    this.pool.setLastNote(this.channel, this.note);
    if (this.mpePlusPitchBendEnabled) {
      this._sendMpePlusPitchBend(this.bend21, { immediate: true, at: at ?? undefined });
    } else {
      sendBend(this.midi_output, c, this.bend, at ?? undefined);
      this._lastSentBend = this.bend;
      traceMidiOutput("mpePitchbendOut", {
        family: "mpe",
        channel: this.channel,
        note: this.note,
        value: this.bend,
      });
    }
    if (!attacked) return;
    send([0x90 + c, this.note, this.velocity]);
    if (at != null) this._noteOnTimestamp = at;
    rememberMpeNoteOn(this.midi_output, c, this.note);
    traceMidiOutput("mpeNoteOn", {
      family: "mpe",
      channel: this.channel,
      note: this.note,
      value: this.velocity,
    });
  } else {
    // Same note, or bendOnly: send PB only, clamped to ±8192. No reattack.
    // When bendOnly, recompute deviation against the locked note (this.note) rather
    // than the newly-computed note, preserving center_degree correction by using
    // the already-corrected targetMidi from freqToMidiAndCents.
    const bendDeviation = bendOnly ? deviation + (note - this.note) * 100 : deviation;
    const newBend = deviationToBend(bendDeviation, this.bendRange);
    const newBend21 = deviationToBend21(bendDeviation, this.bendRange);
    this.bend = newBend;
    this.bend21 = newBend21;
    this.pool.setLastBend(this.channel, this.bend);
    if (this.mpePlusPitchBendEnabled) {
      if (this._lastSentBend21 !== this.bend21) {
        this._sendMpePlusPitchBend(this.bend21);
      }
    } else if (this._lastSentBend !== this.bend) {
      sendBend(this.midi_output, c, this.bend, this._channelFreeAt());
      this._lastSentBend = this.bend;
      traceMidiOutput("mpePitchbendOut", {
        family: "mpe",
        channel: this.channel,
        note: this.note,
        value: this.bend,
      });
    }
  }
  this.pool.setLastPitch(this.channel, 69 + 12 * Math.log2(freq / 440));
};

// Sequencer PITCH keeps the allocated MPE note/channel sounding and expresses
// the absolute target through its configured bend range.
MpeHex.prototype.sequenceRetune = function (newCents) {
  this.retune(newCents, true);
};

MpeHex.prototype.setMpePlusPitchBendEnabled = function (enabled) {
  const next = enabled === true;
  if (this.mpePlusPitchBendEnabled === next) return;
  this.mpePlusPitchBendScheduler?.cancel(this);
  this.mpePlusPitchBendEnabled = next;
  this._lastSentBend21 = next ? this.bend21 : null;
};

MpeHex.prototype.setAutoGenerateMpeYzEnabled = function (enabled) {
  const next = enabled === true;
  if (this.autoGeneratesMpeYZ === next) return;
  this.autoGeneratesMpeYZ = next;
  if (next && !this.release && this._ownsVoiceChannel()) {
    this.autoMpeYzScheduler?.onset(this.channel, this.velocity);
  } else if (!next && this._ownsVoiceChannel()) {
    this.autoMpeYzScheduler?.reset(this.channel);
  }
};

MpeHex.prototype._sendMpePlusPitchBend = function (bend21, { immediate = false, at } = {}) {
  if (this.release) return;
  if (immediate) this.mpePlusPitchBendScheduler?.sendImmediate(this, bend21, at);
  else this.mpePlusPitchBendScheduler?.enqueue(this, bend21);
};

MpeHex.prototype.aftertouch = function (value, value14 = null, context = null) {
  if (this.release) return;
  if (!this._ownsVoiceChannel()) {
    this._invalidateDisplacedVoice();
    return;
  }
  if (this.autoGeneratesMpeYZ) {
    const pressure = Number.isFinite(value14) ? value14 >> 7 : value;
    // Sequence snapshots normally carry an explicit zero-pressure default
    // immediately after note-on. That is not pressure activity and must not
    // erase the generated velocity onset. A captured non-zero value is real
    // expression and does shape the generated envelope.
    if (context?.initialSnapshotExpression && pressure <= 0) return;
    this.autoMpeYzScheduler?.pressure(this.channel, pressure, this.velocity);
    return;
  }
  const c = this.channel - 1;
  if (Number.isFinite(value14)) {
    const next = Math.max(0, Math.min(16256, value14));
    if (this._lastSentAftertouch14 === next) return;
    send14BitChannelPressure(this.midi_output, c, next);
    traceMidiOutput("mpeAftertouchOut", {
      family: "mpe",
      channel: this.channel,
      note: this.note,
      value: next,
    });
    this._lastSentAftertouch14 = next;
    this._lastSentAftertouch = (next >> 7) & 0x7f;
    return;
  }
  const next = Math.max(0, Math.min(127, value));
  if (this._lastSentAftertouch === next && this._lastSentAftertouch14 == null) return;
  this.midi_output.send([0xd0 + c, next]);
  traceMidiOutput("mpeAftertouchOut", {
    family: "mpe",
    channel: this.channel,
    note: this.note,
    value: next,
  });
  this._lastSentAftertouch = next;
  this._lastSentAftertouch14 = null;
};

MpeHex.prototype.applySnapshotPressure = function (value, value14 = null) {
  this.aftertouch(value, value14, { initialSnapshotExpression: true });
};

MpeHex.prototype.applyNormalizedSnapshotPressure = function (value) {
  this.applySnapshotPressure(expressionToMidi(value), this.mpePlusPitchBendEnabled
    ? expressionToMidi(value, MIDI_EXPRESSION_14_MAX) : null);
};
MpeHex.prototype.applyNormalizedSnapshotTimbre = function (value) {
  this.polyTimbre(expressionToMidi(value), this.mpePlusPitchBendEnabled
    ? expressionToMidi(value, MIDI_EXPRESSION_14_MAX) : null);
};

// pressure: channel pressure on the voice's own channel (same as aftertouch for MPE).
MpeHex.prototype.pressure = function (value, value14 = null) {
  this.aftertouch(value, value14);
};

// cc74: brightness / timbre — per-voice CC on the voice channel (MPE dimension 3).
MpeHex.prototype.cc74 = function (value, value14 = null) {
  if (this.release) return;
  if (!this._ownsVoiceChannel()) {
    this._invalidateDisplacedVoice();
    return;
  }
  // Auto Y/Z owns both expression dimensions. Incoming CC74 is intentionally
  // ignored so a stored snapshot's default timbre=0 cannot erase its generated
  // velocity onset.
  if (this.autoGeneratesMpeYZ) return;
  const c = this.channel - 1;
  if (Number.isFinite(value14)) {
    const next = Math.max(0, Math.min(16256, value14));
    if (this._lastSentCc7414 === next) return;
    send14BitCc(this.midi_output, c, 74, next);
    traceMidiOutput("mpeCC74Out", {
      family: "mpe",
      channel: this.channel,
      note: this.note,
      value: next,
    });
    this._lastSentCc7414 = next;
    this._lastSentCc74 = (next >> 7) & 0x7f;
    return;
  }
  const next = Math.max(0, Math.min(127, value));
  if (this._lastSentCc74 === next && this._lastSentCc7414 == null) return;
  this.midi_output.send([0xb0 + c, 74, next]);
  traceMidiOutput("mpeCC74Out", {
    family: "mpe",
    channel: this.channel,
    note: this.note,
    value: next,
  });
  this._lastSentCc74 = next;
  this._lastSentCc7414 = null;
};

MpeHex.prototype.mpeTimbre = function (value, value14 = null) {
  this.cc74(value, value14);
};

MpeHex.prototype.polyTimbre = function (value, value14 = null) {
  this.cc74(value, value14);
};

// modwheel: CC1 — zone-wide, sent on manager channel.
MpeHex.prototype.modwheel = function (value) {
  if (this.release || !this._ownsVoiceChannel()) return;
  if (this.masterCh < 0) return;
  this.midi_output.send([0xb0 + this.masterCh, 1, Math.max(0, Math.min(127, value))]);
};

// expression: CC11 — zone-wide, sent on manager channel.
MpeHex.prototype.expression = function (value) {
  if (this.release || !this._ownsVoiceChannel()) return;
  if (this.masterCh < 0) return;
  this.midi_output.send([0xb0 + this.masterCh, 11, Math.max(0, Math.min(127, value))]);
};

export default create_mpe_synth;
import { expressionToMidi, MIDI_EXPRESSION_14_MAX } from "../../../sequencer_tab/snapshot-expression.js";
