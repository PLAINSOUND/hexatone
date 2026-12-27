// MTS output: real-time single-note tuning and static/dynamic bulk maps.
// Owns external-device voice allocation, tuning and note transport.
// Monophonic MIDI, MPE and built-in FluidSynth have separate backends.

import { VoicePool } from "../../polyphony/voice-pool-nearest.js";
import { buildBulkDumpMessage, centsToMTS } from "../../tuning/mts-format.js";
import { buildTuningMapEntries } from "../../tuning/tuning-map.js";
import { traceMidiOutput } from "../../../debug/midi-jitter.js";
import { sendRpn } from "../../midi/rpn.js";
import { allowsPerformanceCC } from "../../midi/performance-cc-policy.js";
import { getOutputTransaction } from "../../midi/output-transaction.js";
import { midiOutputDiagnosticId } from "../output-diagnostics.js";
import { runOutputCleanup } from "../output-lifecycle.js";
function safeSend(midi_output, bytes) {
  if (!midi_output || typeof midi_output.send !== "function") return;
  midi_output.send(bytes);
}

export const tuningmap = new Array(128);
for (let i = 0; i < 128; i++) {
  tuningmap[i] = [i, 0, 0];
}

export const create_mts_synth = async ({
  outputMode,
  tuningContext,
  legacyInput,
  getDynamicBulkConfig = null,
}) => {
  const {
    output: midi_output,
    channel,
    midiMapping: midi_mapping,
    transportMode,
    velocity,
    sysexType: sysex_type,
    deviceId: device_id,
    mapNumber,
    isFluidsynthMirror = false,
    mapName,
    anchorNote,
    pitchBendRange = 2,
  } = outputMode;
  const { fundamental, degree0toRefAsArray, scale, equivInterval, name } = tuningContext;
  const { midiin_device, midiin_anchor_note } = legacyInput;

  // ── Voice pools — one instance per synth, reset on each create_mts_synth call ──
  // MTS1: all 128 MIDI notes available as carriers
  const pool_mts1 = new VoicePool(Array.from({ length: 128 }, (_, i) => i));
  const pool_mts_bulk_dynamic = new VoicePool(
    Array.from({ length: 128 }, (_, i) => i),
    750,
  );

  // MTS2 (Pianoteq): low pool notes 23–88, high pool notes 89–106
  const pool_mts2_low = new VoicePool(Array.from({ length: 66 }, (_, i) => i + 23));
  const pool_mts2_high = new VoicePool(Array.from({ length: 18 }, (_, i) => i + 89));

  // sysex_type: 127 = real-time (0x7F), 126 = non-real-time (0x7E)
  const sysex_rt = (sysex_type != null ? sysex_type : 127) & 0x7f;
  const sysex_dev_id = (device_id != null ? device_id : 127) & 0x7f;
  const dynamicEntries =
    midi_mapping === "MTS_BULK" &&
    transportMode === "bulk_dynamic_map" &&
    scale &&
    degree0toRefAsArray
      ? buildTuningMapEntries(
          anchorNote ?? midiin_anchor_note ?? 60,
          scale,
          equivInterval,
          fundamental,
          degree0toRefAsArray,
        )
      : null;
  const dynamicTransport =
    midi_mapping === "MTS_BULK" && transportMode === "bulk_dynamic_map" && dynamicEntries
      ? createBulkDynamicTransport({
          midi_output,
          channel,
          velocity,
          device_id: sysex_dev_id,
          map_number: mapNumber ?? 0,
          name: mapName ?? name ?? "",
          entries: dynamicEntries,
          pool: pool_mts_bulk_dynamic,
          fundamental,
          getDynamicBulkConfig,
          getProtectedEntries: () =>
            [...activeHexes]
              .filter((hex) => !hex.release && hex.mts?.length >= 4)
              .map((hex) => ({
                carrier: hex.mts[0],
                triplet: [hex.mts[1], hex.mts[2], hex.mts[3]],
              })),
        })
      : null;

  if (midi_output && channel != null && channel >= 0) {
    sendRpn(midi_output, channel, 0, 0, pitchBendRange, 0);
    if (isFluidsynthMirror) {
      sendRpn(midi_output, channel, 0, 4, 0, 0);
      sendRpn(midi_output, channel, 0, 3, mapNumber ?? 0, 0);
    }
  }

  const activeHexes = new Set();
  // Static map carriers the sequencer PITCH retuned on the receiver, by carrier.
  const staticRetunedCarriers = new Map();
  // Note Offs scheduled for later, by carrier: a permission shutdown clears
  // the port's queue, so it sends them again at once.
  const pendingReleases = new Map();
  let closed = false;
  // Every voice is attempted even if one send fails; failures are reported together.
  const releaseOwnedNotes = () => runOutputCleanup([...activeHexes].map((hex) => () => hex.noteOff(0)));
  const diagnosticId = midiOutputDiagnosticId("MTS Out", midi_output, (channel ?? -1) + 1);

  return {
    family: "mts",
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
      bend,
      degree0toRef_ratio,
    ) => {
      let hex;
      if (midi_mapping === "MTS_BULK") {
        if (transportMode === "bulk_dynamic_map") {
          hex = new DynamicBulkHex(
            coords,
            cents,
            steps,
            equaves,
            note_played,
            velocity_played,
            velocity,
            midi_output,
            channel,
            dynamicTransport,
            degree0toRef_ratio,
            fundamental,
            cents_prev,
            cents_next,
          );
        } else {
          hex = new StaticBulkHex(
            coords,
            cents,
            steps,
            equaves,
            note_played,
            velocity_played,
            velocity,
            midi_output,
            channel,
            anchorNote ?? midiin_anchor_note,
            degree0toRef_ratio,
            fundamental,
            sysex_dev_id,
            mapNumber,
            staticRetunedCarriers,
          );
        }
      } else {
        hex = new MidiHex(
          coords,
          cents,
          steps,
          equaves,
          equivSteps,
          cents_prev,
          cents_next,
          note_played,
          velocity_played,
          bend,
          degree0toRef_ratio,
          midiin_device,
          midiin_anchor_note,
          midi_output,
          channel,
          midi_mapping,
          velocity,
          fundamental,
          pool_mts1,
          pool_mts2_low,
          pool_mts2_high,
          sysex_rt,
          sysex_dev_id,
          mapNumber,
        );
      }
      // Only the MIDI Out port itself receives the forwarded pitch wheel.
      hex.receivesRawWheel = transportMode === "single_note_realtime" && !isFluidsynthMirror;
      hex.diagnosticId = diagnosticId;
      activeHexes.add(hex);
      let released = false;
      const originalNoteOn = hex.noteOn.bind(hex);
      hex.noteOn = (timestamp) => {
        if (closed || released) return;
        hex._queuedAttackAt = timestamp != null && Number.isFinite(Number(timestamp))
          ? Number(timestamp) : null;
        return originalNoteOn(timestamp);
      };
      const originalNoteOff = hex.noteOff.bind(hex);
      hex.noteOff = (release_velocity, timestamp) => {
        if (released) return;
        released = true;
        // Web MIDI has no owner-scoped cancellation. An immediate release
        // cannot precede an already queued attack: retire it just afterwards,
        // without clearing another backend's events on the same MIDI port.
        let at = timestamp != null && Number.isFinite(Number(timestamp))
          ? Number(timestamp) : undefined;
        const attackAt = hex._queuedAttackAt;
        if (attackAt != null && attackAt > performance.now()) {
          at = Math.max(at ?? performance.now(), attackAt + 1);
        }
        try {
          originalNoteOff(release_velocity, at);
          const carrier = hex.steps ?? hex.carrier;
          if (at != null && at > performance.now() && carrier != null) pendingReleases.set(carrier, at);
        } finally {
          activeHexes.delete(hex);
        }
      };
      return hex;
    },

    allSoundOff: () => {
      if (!midi_output || channel == null || channel < 0) return;
      // CC123 alone can retain pedal-held voices. Panic must also silence
      // voices whose host records were lost, on this backend's channel only.
      runOutputCleanup([
        releaseOwnedNotes,
        ...[64, 66, 123, 120].map((cc) => () => safeSend(midi_output, [0xb0 + channel, cc, 0])),
      ]);
    },

    applyControllerState: (state = {}) => {
      if (!midi_output || channel == null || channel < 0) return;
      const ccValues = state.ccValues || {};
      for (const [cc, value] of Object.entries(ccValues)) {
        if (!allowsPerformanceCC(cc)) continue;
        safeSend(midi_output, [
          0xb0 + channel,
          Number(cc) & 0x7f,
          Math.max(0, Math.min(127, value)),
        ]);
      }
      if (state.channelPressure != null) {
        safeSend(midi_output, [0xd0 + channel, Math.max(0, Math.min(127, state.channelPressure))]);
      }
      // Same owner rule as the live wheel: the FluidSynth mirror and an
      // interval wheel are retuned per note, never bent by the raw wheel.
      if (state.pitchBend14 != null && !isFluidsynthMirror && state.mtsRawWheel !== false) {
        const bend = Math.max(0, Math.min(16383, state.pitchBend14));
        safeSend(midi_output, [0xe0 + channel, bend & 0x7f, (bend >> 7) & 0x7f]);
      }
    },

    releaseAll: releaseOwnedNotes,
    shutdown: ({ disconnected = false } = {}) => {
      if (closed) return;
      closed = true;
      // No map may follow shutdown: it could overwrite the next output's tuning.
      dynamicTransport?.dispose();
      const time = performance.now();
      const pending = disconnected ? [...pendingReleases] : [];
      runOutputCleanup([
        ...pending.map(([carrier, at]) => () => {
          if (at > time) safeSend(midi_output, [0x80 + channel, carrier, 0]);
        }),
        () => {
          if (!disconnected) return;
          pendingReleases.clear();
          // Attacks queued for later are gone too: release them now.
          for (const hex of activeHexes) hex._queuedAttackAt = null;
        },
        releaseOwnedNotes,
      ]);
    },
  };
};

export const keymap = new Array(128);
for (let i = 0; i < 2048; i++) {
  keymap[i] = [i % 128, 0, 0, 0, 0, 0, 0];
}

// Guard delay between sending a bulk-dump retune and the following noteOn in
// Dynamic Bulk Dump mode. Leave at 0 for immediate trigger; increase slightly
// if a target synth needs time to apply the incoming map before sounding.
const MTS_BULK_GUARD_MS = 0;

// Real-time single-note tuning for a pitch in cents from middle C. Pitches
// outside MIDI notes 0–127 clamp to the ends of the range (never wrap).
function realtimeTuning(refCents) {
  return centsToMTS(refCents * 0.01 + 60, 0);
}

// A scheduled attack that has not sounded yet: a release or a steal of its
// carrier must come after it, never before (MIDI cannot unsend it).
function pendingAttackAt(hex) {
  const at = hex?._queuedAttackAt;
  return at != null && at > performance.now() ? at : null;
}

function MidiHex(
  coords,
  cents,
  steps,
  equaves,
  equivSteps,
  cents_prev,
  cents_next,
  note_played,
  velocity_played,
  bend,
  degree0toRef_ratio,
  midiin_device,
  midiin_anchor_note,
  midi_output,
  channel,
  midi_mapping,
  velocity,
  fundamental,
  pool_mts1,
  pool_mts2_low,
  pool_mts2_high,
  sysex_rt,
  sysex_dev_id,
  mapNumber,
) {
  let anchorMidiNote = midiin_anchor_note;
  if (anchorMidiNote > 127) anchorMidiNote = 127;
  else if (anchorMidiNote < 0) anchorMidiNote = 0;

  let split = channel;
  let steps_cycle;
  let mts = [];
  let bend_down = 0;
  let bend_up = 0;

  if (channel >= 0) {
    if (midi_mapping === "MTS1" || midi_mapping === "MTS2") {
      const ref = fundamental / degree0toRef_ratio;
      const ref_offset = 1200 * Math.log2(ref / 261.6255653); // compensated to tempered C at 4409, so correct MTS is sent to 440. Hz tuned (default) instruments, allowing app to globally change the Kammerton
      const ref_cents = cents + ref_offset; // cents from C@A-440

      bend_up = cents_next - cents;
      bend_down = cents - cents_prev;

      // Calculate target pitch in cents
      // This is what we want to hear, in cents from reference
      const targetMIDIFloat = ref_cents * 0.01 + 60; // absolute Cents in MIDI terms
      //console.log("target:", targetMIDIFloat);

      // Ideal MIDI note (the natural pitch we want to match timbre-wise)
      const idealNote = Math.max(0, Math.min(Math.round(targetMIDIFloat), 127));
      //console.log("MidiHex idealNote:", idealNote);

      // Choose pool based on mapping and target note
      let pool;
      if (midi_mapping === "MTS1") {
        pool = pool_mts1;
      } else {
        // MTS2: route to appropriate pool based on ideal note
        pool = idealNote <= 88 ? pool_mts2_low : pool_mts2_high;
      }

      // Note-number-aware allocation!
      const {
        slot,
        stolen,
        stolenKey,
        distance: _distance,
        retrigger: _retrigger,
      } = pool.noteOn(coords, targetMIDIFloat, this);

      // A stolen voice releases its carrier. One whose attack was never sent
      // needs no release (its noteOn is dropped); one still scheduled releases
      // just after it, and this voice's tuning and attack follow that release.
      if (stolen !== null) {
        const victim = stolenKey instanceof MidiHex ? stolenKey : null;
        if (!victim || victim._attacked) {
          const victimAt = pendingAttackAt(victim);
          const message = [128 + channel, slot, velocity];
          if (victimAt == null) midi_output.send(message);
          else {
            midi_output.send(message, victimAt + 0.5);
            this._attackGuardAt = victimAt + 1;
          }
        }
      }

      // Carrier slot, then the target pitch in the shared MTS encoding.
      mts[0] = slot;
      mts.push(...realtimeTuning(ref_cents));

      steps_cycle = mts[0];
      tuningmap[mts[0]] = [mts[1], mts[2], mts[3]];

      if (note_played != null) {
        keymap[note_played] = [mts[0], mts[1], mts[2], mts[3], bend_down, bend_up, channel];
      }

      this._pool = pool;
      this._poolSlot = slot;
    }

    this.coords = coords;
    this.cents = cents;
    this.isMtsOutput = true;
    this.bend_down = bend_down;
    this.bend_up = bend_up;
    this.equaves = equaves;
    this.release = false;
    this.velocity = velocity_played > 0 ? velocity_played : velocity;
    this.note_played = note_played;
    this.midiin_device = midiin_device;
    this.midiin_anchor_note = anchorMidiNote;
    this.midi_output = midi_output;
    this.channel = split;
    this.steps = steps_cycle;
    this.mts = mts;
    this.sysex_rt = sysex_rt != null ? sysex_rt : 127;
    this.sysex_dev_id = sysex_dev_id != null ? sysex_dev_id : 127;
    this.mapNumber = mapNumber != null ? mapNumber & 0x7f : 0;
    this.fundamental = fundamental; // needed for retune
    this.degree0toRef_ratio = degree0toRef_ratio; // needed for retune
  } else {
    //console.log("Please choose an output channel!");
  }
}

MidiHex.prototype.noteOn = function (timestamp) {
  // A voice stolen before its attack never sounds: its carrier is not its own.
  if (this._pool && !this._pool.ownsVoice(this._poolSlot, this)) {
    this._queuedAttackAt = null;
    return;
  }
  this._attacked = true;
  this._lastSentMts = this.mts.join(",");
  const requested = Number.isFinite(Number(timestamp)) ? Number(timestamp) : null;
  const guard = this._attackGuardAt != null && this._attackGuardAt > performance.now()
    ? this._attackGuardAt : null;
  const at = guard == null ? requested : Math.max(requested ?? 0, guard);
  this._queuedAttackAt = at;
  const send = (message, when = at) => {
    if (when == null) this.midi_output.send(message);
    else this.midi_output.send(message, when);
  };
  // The tuning always precedes the attack. It goes now, or just after a
  // stolen voice's release when one is pending on this carrier; a later
  // retune before the onset (_pendingTuningAt) still lands before the attack.
  const tuningAt = guard == null ? null : guard - 0.5;
  if (this.mts.length > 0) {
    // F0 <rt> <device_id> 08 02 00 01 <slot> <note> <fine_msb> <fine_lsb> F7
    // rt: single-note real-time MUST always be 0x7F (not affected by sysex_type setting)
    send([
      0xf0,
      127,
      this.sysex_dev_id,
      0x08,
      0x02,
      this.mapNumber, // needs to have tuning map number
      0x01,
      this.mts[0],
      this.mts[1],
      this.mts[2],
      this.mts[3],
      0xf7,
    ], tuningAt);
    traceMidiOutput("mtsRetuneOut", {
      family: "mts",
      channel: this.channel,
      note: this.steps,
      carrier: this.mts[0],
    });
  }
  send([144 + this.channel, this.steps, this.velocity]);
  traceMidiOutput("mtsNoteOn", {
    family: "mts",
    channel: this.channel,
    note: this.steps,
    carrier: this.mts[0],
    value: this.velocity,
  });
};

MidiHex.prototype.aftertouch = function (value) {
  // Polyphonic key pressure on the carrier note.
  if (this.midi_output && this.steps != null && this._pool?.ownsVoice(this._poolSlot, this)) {
    this.midi_output.send([0xa0 + this.channel, this.steps, Math.max(0, Math.min(127, value))]);
    traceMidiOutput("mtsAftertouchOut", {
      family: "mts",
      channel: this.channel,
      note: this.steps,
      carrier: this.mts[0],
      value: Math.max(0, Math.min(127, value)),
    });
  }
};

// pressure: channel pressure on the output channel (coarser than poly AT, but widely supported).
MidiHex.prototype.pressure = function (value) {
  if (this.release || !this.midi_output || !this._pool?.ownsVoice(this._poolSlot, this)) return;
  this.midi_output.send([0xd0 + this.channel, Math.max(0, Math.min(127, value))]);
  traceMidiOutput("mtsPressureOut", {
    family: "mts",
    channel: this.channel,
    note: this.steps,
    carrier: this.mts[0],
    value: Math.max(0, Math.min(127, value)),
  });
};

// cc74: brightness / timbre on the output channel.
MidiHex.prototype.cc74 = function (value) {
  if (this.release || !this.midi_output || !this._pool?.ownsVoice(this._poolSlot, this)) return;
  this.midi_output.send([0xb0 + this.channel, 74, Math.max(0, Math.min(127, value))]);
  traceMidiOutput("mtsCC74Out", {
    family: "mts",
    channel: this.channel,
    note: this.steps,
    carrier: this.mts[0],
    value: Math.max(0, Math.min(127, value)),
  });
};

// modwheel: CC1 on the output channel.
MidiHex.prototype.modwheel = function (value) {
  if (!this.midi_output || !this._pool?.ownsVoice(this._poolSlot, this)) return;
  this.midi_output.send([0xb0 + this.channel, 1, Math.max(0, Math.min(127, value))]);
};

// expression: CC11 on the output channel.
MidiHex.prototype.expression = function (value) {
  if (!this.midi_output || !this._pool?.ownsVoice(this._poolSlot, this)) return;
  this.midi_output.send([0xb0 + this.channel, 11, Math.max(0, Math.min(127, value))]);
};

MidiHex.prototype.noteOff = function (release_velocity, timestamp) {
  if (this._pool && !this._pool.ownsVoice(this._poolSlot, this)) {
    this.release = true;
    return;
  }
  const velocity = release_velocity != null ? release_velocity : this.velocity;
  const message = [128 + this.channel, this.steps, velocity];
  // A failed send (disconnected port) must still return the slot below.
  let sendError = null;
  try {
    if (Number.isFinite(Number(timestamp))) this.midi_output.send(message, Number(timestamp));
    else this.midi_output.send(message);
  } catch (error) { sendError = error; }
  traceMidiOutput("mtsNoteOff", {
    family: "mts",
    channel: this.channel,
    note: this.steps,
    carrier: this.mts[0],
    value: velocity,
  });
  this.release = true;

  // Return slot to pool
  if (this._pool) {
    this._pool.noteOff(this.coords, this);
  }
  if (sendError) throw sendError;
};

// Minimum jump (in cents) that triggers the noteOff → retune → noteOn pattern.
// Smooth TuneCell drags are always well below this; octave shifts (±1200¢) are always above.
const MTS_JUMP_THRESHOLD_CENTS = 400;

/**
 * Retune a held note to a new cents value.
 *
 * Small jumps (TuneCell / FundamentalTuneCell drags, < MTS_JUMP_THRESHOLD_CENTS):
 *   Send the MTS sysex immediately. Pointer events fire at ~60 fps; the event
 *   stream itself is the glide. No setTimeout, no overlapping chains.
 *
 * Large jumps (octave shift, ≥ MTS_JUMP_THRESHOLD_CENTS):
 *   noteOff → MTS retune sysex → noteOn in one synchronous FIFO burst.
 *   The MIDI driver preserves message order, so the tuning message still lands
 *   before the restarted note. Avoiding a timestamped delayed noteOn removes
 *   the race where a real key release can arrive before the scheduled restart
 *   and leave the last retuned note stuck.
 */
MidiHex.prototype.retune = function (newCents, bendOnly = false) {
  if (this.release || !this._pool?.ownsVoice(this._poolSlot, this)) return;
  const delta = Math.abs(newCents - this.cents);
  this.cents = newCents;
  // Before the attack, noteOn sends the tuning with the note: nothing to send.
  if (!this._attacked) {
    this._encodeMtsTuning(newCents);
    this._updateKeymap();
    return;
  }
  // A scheduled attack has not sounded: retune it before its onset, never restart it.
  if (pendingAttackAt(this) != null) {
    this._sendMtsTuning(newCents, this._pendingTuningAt());
    this._updateKeymap();
    return;
  }

  // Bends (controller glides, wheel) never rearticulate, however far they go.
  if (!bendOnly && delta >= MTS_JUMP_THRESHOLD_CENTS) {
    // Large jump: silence the note, retune, restart — avoids audible pitch-
    // glide artefacts when the synth hears the old pitch while ringing.
    this.midi_output.send([0x80 + this.channel, this.steps, this.velocity]);
    traceMidiOutput("mtsNoteOff", {
      family: "mts",
      channel: this.channel,
      note: this.steps,
      carrier: this.mts[0],
      value: this.velocity,
    });
    this._sendMtsTuning(newCents);
    this.midi_output.send([0x90 + this.channel, this.steps, this.velocity]);
    traceMidiOutput("mtsNoteOn", {
      family: "mts",
      channel: this.channel,
      note: this.steps,
      carrier: this.mts[0],
      value: this.velocity,
    });
  } else {
    this._sendMtsTuning(newCents);
  }
  this._updateKeymap();
};

// Sequencer PITCH retunes the already-sounding carrier in place. The encoded
// MTS tuning note may cross semitone boundaries; the MIDI carrier itself stays
// on, so no noteOff/noteOn pair is required.
MidiHex.prototype.sequenceRetune = function (newCents) {
  if (this.release || !Number.isFinite(Number(newCents))) return;
  // A displaced voice must not retune the carrier its replacement now owns.
  if (!this._pool?.ownsVoice(this._poolSlot, this)) return;
  this.cents = Number(newCents);
  if (!this._attacked) {
    this._encodeMtsTuning(this.cents);
    this._updateKeymap();
    return;
  }
  this._sendMtsTuning(this.cents, pendingAttackAt(this) == null ? null : this._pendingTuningAt());
  this._updateKeymap();
};

// A retune before a scheduled onset: now, or after a pending stolen voice's
// release but before this attack (its first tuning goes at guard - 0.5).
MidiHex.prototype._pendingTuningAt = function () {
  const guard = this._attackGuardAt;
  return guard != null && guard > performance.now() ? guard - 0.25 : null;
};

/**
 * Send MTS tuning message for given cents value.
 */
MidiHex.prototype._encodeMtsTuning = function (cents) {
  // Frequency at degree 0 from the fundamental (applied at the reference degree).
  const ref = this.fundamental / this.degree0toRef_ratio;
  const ref_offset = 1200 * Math.log2(ref / 261.6255653);
  this.mts.splice(1, 3, ...realtimeTuning(cents + ref_offset));
};

MidiHex.prototype._sendMtsTuning = function (cents, timestamp = null) {
  if (this.release) return;
  this._encodeMtsTuning(cents);

  const encoded = this.mts.join(",");
  if (encoded === this._lastSentMts) return;
  this._lastSentMts = encoded;

  // Send real-time single-note tuning message
  const message = [
    0xf0,
    127,
    this.sysex_dev_id,
    0x08,
    0x02,
    this.mapNumber, // needs to have tuning map number
    0x01,
    this.mts[0],
    this.mts[1],
    this.mts[2],
    this.mts[3],
    0xf7,
  ];
  if (timestamp == null) this.midi_output.send(message);
  else this.midi_output.send(message, timestamp);
  traceMidiOutput("mtsRetuneOut", {
    family: "mts",
    channel: this.channel,
    note: this.steps,
    carrier: this.mts[0],
  });
};

/**
 * Update keymap with current tuning.
 */
MidiHex.prototype._updateKeymap = function () {
  if (this.note_played != null) {
    keymap[this.note_played] = [
      this.mts[0],
      this.mts[1],
      this.mts[2],
      this.mts[3],
      this.bend_down,
      this.bend_up,
      this.channel,
    ];
  }
};

function createBulkDynamicTransport({
  midi_output,
  channel,
  velocity,
  device_id,
  map_number,
  name,
  entries,
  pool,
  getDynamicBulkConfig,
  getProtectedEntries,
}) {
  let currentEntries = entries.map((entry) => [...entry]);

  // Pending timer handle for retune coalescing — null when no dump is scheduled.
  let _retunePending = null;
  let disposed = false;
  // Attacks of one output transaction (a chord): one map, then every attack.
  let batch = null;
  const batchKey = {};
  // Times maps are already queued for, still ahead. A map sent earlier than
  // one of them would be overwritten by that older map, so each is followed,
  // at its own time, by the current map as it stands then.
  const queuedDumpAts = new Set();
  // Carriers handed from a scheduled note to its replacement, by carrier:
  // { at, triplet }. A map sent before `at` keeps the earlier note's tuning.
  const handovers = new Map();

  const cancelRetune = () => {
    if (_retunePending === null) return;
    clearTimeout(_retunePending);
    _retunePending = null;
  };

  // The map as the receiver should hold it at `time`.
  const buildDumpFor = (time) => {
    const protectedEntries = getProtectedEntries ? getProtectedEntries() : [];
    const entriesForDump = currentEntries.map((entry) => [...entry]);
    for (const entry of protectedEntries) {
      if (entry?.carrier == null || !entry.triplet) continue;
      entriesForDump[entry.carrier] = [...entry.triplet];
    }
    for (const [carrier, handover] of handovers) {
      if (time < handover.at) entriesForDump[carrier] = [...handover.triplet];
    }
    const liveConfig = getDynamicBulkConfig ? getDynamicBulkConfig() : null;
    const dump = buildBulkDumpMessage(
      liveConfig?.deviceId ?? device_id,
      liveConfig?.mapNumber ?? map_number,
      liveConfig?.name ?? name,
      entriesForDump,
    );
    return [0xf0, ...dump, 0xf7];
  };

  const sendBulkDump = (at = null) => {
    if (disposed) return;
    const now = performance.now();
    for (const [carrier, handover] of handovers) {
      if (handover.at <= now) handovers.delete(carrier);
    }
    const sentAt = at ?? now;
    const message = buildDumpFor(sentAt);
    if (at == null) midi_output.send(message);
    else midi_output.send(message, at);
    // Each map already queued for later holds older tuning: follow it with
    // the current map as it stands at that time.
    for (const queued of [...queuedDumpAts].sort((a, b) => a - b)) {
      if (queued <= now) queuedDumpAts.delete(queued);
      else if (queued > sentAt) midi_output.send(buildDumpFor(queued), queued);
    }
    if (at != null && at > now) queuedDumpAts.add(at);
    traceMidiOutput("mtsBulkDumpOut", {
      family: "mts_bulk",
      channel,
    });
  };

  const sendAttack = ({ carrier, velocity: noteVelocity, timestamp }) => {
    const noteOnVelocity = noteVelocity > 0 ? noteVelocity : velocity;
    const at = Number.isFinite(Number(timestamp))
      ? Number(timestamp)
      : MTS_BULK_GUARD_MS > 0
        ? performance.now() + MTS_BULK_GUARD_MS
        : undefined;
    const message = [0x90 + channel, carrier, noteOnVelocity];
    if (at == null) midi_output.send(message);
    else midi_output.send(message, at);
    traceMidiOutput("mtsBulkNoteOn", {
      family: "mts_bulk",
      channel,
      carrier,
      value: noteOnVelocity,
    });
  };

  const flushBatch = () => {
    const attacks = batch;
    batch = null;
    if (!attacks || disposed) return;
    cancelRetune();
    // A replacement waits for its stolen carrier's scheduled attack and release.
    // The chord shares that one map, so every attack follows it.
    const dumpAts = attacks.map((attack) => attack.dumpAt).filter((at) => at != null);
    const dumpAt = dumpAts.length ? Math.max(...dumpAts) : null;
    if (dumpAt != null) {
      for (const attack of attacks) {
        const handover = handovers.get(attack.carrier);
        if (handover) handover.at = Math.max(handover.at, dumpAt);
      }
    }
    sendBulkDump(dumpAt);
    if (dumpAt != null) {
      for (const attack of attacks) {
        const requested = Number.isFinite(Number(attack.timestamp)) ? Number(attack.timestamp) : 0;
        attack.timestamp = Math.max(requested, dumpAt + 0.25);
        attack.onScheduled?.(attack.timestamp);
      }
    }
    attacks.forEach(sendAttack);
  };

  return {
    allocate(coords, targetMidiFloat, voiceKey) {
      return pool.noteOn(coords, targetMidiFloat, voiceKey);
    },
    release(coords, voiceKey) {
      return pool.noteOff(coords, voiceKey);
    },
    owns(slot, voiceKey) {
      return pool.ownsVoice(slot, voiceKey);
    },
    noteOn(attack) {
      if (disposed) return;
      // Any pending coalesced retune is superseded by the attack's dump.
      cancelRetune();
      // A stolen carrier keeps its scheduled note's tuning until the handover.
      if (attack.dumpAt != null && attack.dumpAt > performance.now()) {
        handovers.set(attack.carrier, {
          at: attack.dumpAt,
          triplet: [...currentEntries[attack.carrier]],
        });
      }
      currentEntries[attack.carrier] = [...attack.triplet];
      const transaction = getOutputTransaction();
      if (transaction) {
        (batch ??= []).push(attack);
        transaction.finalizers.set(batchKey, flushBatch);
        return;
      }
      sendBulkDump(attack.dumpAt ?? null);
      sendAttack(attack);
    },
    noteOff({ carrier, velocity: noteVelocity, timestamp }) {
      // A release of a carrier still waiting in the chord must follow its attack.
      const waiting = batch?.find((attack) => attack.carrier === carrier);
      if (waiting) {
        flushBatch();
        if (Number.isFinite(Number(waiting.timestamp)) && waiting.timestamp > performance.now()) {
          const requested = Number.isFinite(Number(timestamp)) ? Number(timestamp) : 0;
          timestamp = Math.max(requested, waiting.timestamp + 1);
        }
      }
      const message = [0x80 + channel, carrier, noteVelocity != null ? noteVelocity : velocity];
      if (Number.isFinite(Number(timestamp))) midi_output.send(message, Number(timestamp));
      else midi_output.send(message);
      traceMidiOutput("mtsBulkNoteOff", {
        family: "mts_bulk",
        channel,
        carrier,
        value: noteVelocity != null ? noteVelocity : velocity,
      });
    },
    retune({ carrier, triplet }) {
      // Update the map immediately so the latest pitch is always in currentEntries,
      // but coalesce the bulk dump to at most one send per timer turn.
      currentEntries[carrier] = [...triplet];
      if (disposed) return;
      if (_retunePending === null) {
        _retunePending = setTimeout(() => {
          _retunePending = null;
          sendBulkDump();
        }, 0);
      }
    },
    setEntry({ carrier, triplet }) {
      currentEntries[carrier] = [...triplet];
    },
    // Cancels pending maps and attacks; only Note Offs are sent afterwards.
    dispose() {
      disposed = true;
      batch = null;
      handovers.clear();
      cancelRetune();
    },
  };
}

function buildDynamicBulkAllocation({
  coords,
  voiceKey,
  cents,
  _cents_prev,
  _cents_next,
  degree0toRef_ratio,
  fundamental,
  transport,
}) {
  const ref = fundamental / degree0toRef_ratio;
  const ref_offset = 1200 * Math.log2(ref / 261.6255653);
  const ref_cents = cents + ref_offset;
  const targetMIDIFloat = ref_cents * 0.01 + 60;
  const idealNote = Math.max(0, Math.min(Math.round(targetMIDIFloat), 127));
  const allocation = transport.allocate(coords, targetMIDIFloat, voiceKey);
  const carrier = allocation.slot;
  const triplet = centsToMTS(carrier, (targetMIDIFloat - carrier) * 100);
  return {
    carrier,
    triplet,
    ref_cents,
    targetMIDIFloat,
    idealNote,
    stolenSlot: allocation.stolenSlot,
    stolen: allocation.stolen,
    stolenKey: allocation.stolenKey ?? null,
  };
}

/**
 * DynamicBulkHex — current transport behind the MTS bulk dump section.
 * Uses MTS1-like carrier allocation but sends a full bulk dump before noteOn.
 */
function DynamicBulkHex(
  coords,
  cents,
  steps,
  equaves,
  note_played,
  velocity_played,
  velocity,
  midi_output,
  channel,
  transport,
  degree0toRef_ratio,
  fundamental,
  cents_prev,
  cents_next,
) {
  this.coords = coords;
  this.cents = cents;
  this.isMtsOutput = true;
  this.release = false;
  this._noteOffCalled = false;
  this.midi_output = midi_output;
  this.channel = channel;
  this.velocity = velocity_played > 0 ? velocity_played : velocity;
  this.note_played = note_played;
  this.transport = transport;
  this.degree0toRef_ratio = degree0toRef_ratio;
  this.fundamental = fundamental;
  this.cents_prev = cents_prev;
  this.cents_next = cents_next;
  this.mts = [];
}

DynamicBulkHex.prototype.noteOn = function (timestamp) {
  if (this.channel >= 0 && this.midi_output && this.transport) {
    const allocation = buildDynamicBulkAllocation({
      coords: this.coords,
      voiceKey: this,
      cents: this.cents,
      cents_prev: this.cents_prev,
      cents_next: this.cents_next,
      degree0toRef_ratio: this.degree0toRef_ratio,
      fundamental: this.fundamental,
      transport: this.transport,
    });

    this.carrier = allocation.carrier;
    this.mts = [allocation.carrier, ...allocation.triplet];
    let at = timestamp;
    let dumpAt = null;
    if (allocation.stolenSlot !== null) {
      // A stolen voice still to sound releases after its attack, and this
      // attack follows that release on the shared carrier.
      const victimAt = pendingAttackAt(allocation.stolenKey);
      this.transport.noteOff({ carrier: allocation.stolenSlot, velocity: this.velocity,
        timestamp: victimAt == null ? undefined : victimAt + 0.5 });
      if (victimAt != null) {
        const requested = Number.isFinite(Number(timestamp)) ? Number(timestamp) : 0;
        at = Math.max(requested, victimAt + 1);
        // The map retuning the carrier follows the stolen release, before this attack.
        dumpAt = victimAt + 0.75;
        this._queuedAttackAt = at;
      }
    }
    this.transport.noteOn({
      coords: this.coords,
      carrier: allocation.carrier,
      triplet: allocation.triplet,
      velocity: this.velocity,
      timestamp: at,
      dumpAt,
      // A chord's shared map can move this attack later; its release follows it.
      onScheduled: (scheduledAt) => { this._queuedAttackAt = scheduledAt; },
    });
  }
};

DynamicBulkHex.prototype.noteOff = function (release_velocity, timestamp) {
  if (this._noteOffCalled) return;
  this._noteOffCalled = true;
  this.release = true;
  if (this.channel >= 0 && this.midi_output && this.transport && this.carrier != null) {
    const vel = release_velocity != null ? release_velocity : this.velocity;
    if (!this.transport.owns(this.carrier, this)) return;
    try {
      this.transport.noteOff({ carrier: this.carrier, velocity: vel, timestamp });
    } finally {
      this.transport.release(this.coords, this);
    }
  }
};

DynamicBulkHex.prototype.aftertouch = function (value) {
  if (this.release || !this.midi_output || !this._ownsCarrier()) return;
  this.midi_output.send([0xa0 + this.channel, this.carrier, Math.max(0, Math.min(127, value))]);
  traceMidiOutput("mtsBulkAftertouchOut", {
    family: "mts_bulk",
    channel: this.channel,
    carrier: this.carrier,
    value: Math.max(0, Math.min(127, value)),
  });
};

DynamicBulkHex.prototype.pressure = function (value) {
  if (this.release || !this.midi_output || !this._ownsCarrier()) return;
  this.midi_output.send([0xd0 + this.channel, Math.max(0, Math.min(127, value))]);
  traceMidiOutput("mtsBulkPressureOut", {
    family: "mts_bulk",
    channel: this.channel,
    carrier: this.carrier,
    value: Math.max(0, Math.min(127, value)),
  });
};

DynamicBulkHex.prototype.cc74 = function (value) {
  if (this.release || !this.midi_output || !this._ownsCarrier()) return;
  this.midi_output.send([0xb0 + this.channel, 74, Math.max(0, Math.min(127, value))]);
  traceMidiOutput("mtsBulkCC74Out", {
    family: "mts_bulk",
    channel: this.channel,
    carrier: this.carrier,
    value: Math.max(0, Math.min(127, value)),
  });
};

DynamicBulkHex.prototype.modwheel = function (value) {
  if (!this.midi_output || !this._ownsCarrier()) return;
  this.midi_output.send([0xb0 + this.channel, 1, Math.max(0, Math.min(127, value))]);
};

DynamicBulkHex.prototype.expression = function (value) {
  if (!this.midi_output || !this._ownsCarrier()) return;
  this.midi_output.send([0xb0 + this.channel, 11, Math.max(0, Math.min(127, value))]);
};

DynamicBulkHex.prototype.retune = function (newCents) {
  if (this.release || !this.transport || this.carrier == null || !this._ownsCarrier()) return;
  this.cents = newCents;
  const targetMIDIFloat =
    (newCents + 1200 * Math.log2(this.fundamental / this.degree0toRef_ratio / 261.6255653)) * 0.01 +
    60;
  const triplet = centsToMTS(this.carrier, (targetMIDIFloat - this.carrier) * 100);
  this.mts = [this.carrier, ...triplet];
  this.transport.setEntry?.({ carrier: this.carrier, triplet });
  // Bulk-dump mode is now deliberately non-live for held-note retuning:
  // TuneCell drags, held-note glides, and recency wheel retune must not flood
  // the synth with repeated full-map traffic. We keep the local cents/MTS state
  // current so OCT-triggered bulk resends and later noteOn dumps reflect the
  // heard pitch without sending live bulk traffic on every retune gesture.
};

// Sequencer PITCH is intentionally different from general tuning edits: it is
// a performance control, so a held bulk-map carrier must receive a live map
// update. The transport coalesces a chord's updates into one dump.
DynamicBulkHex.prototype.sequenceRetune = function (newCents) {
  if (this.release || !this.transport || this.carrier == null || !this._ownsCarrier()) return;
  this.cents = newCents;
  const targetMIDIFloat =
    (newCents + 1200 * Math.log2(this.fundamental / this.degree0toRef_ratio / 261.6255653)) * 0.01 +
    60;
  const triplet = centsToMTS(this.carrier, (targetMIDIFloat - this.carrier) * 100);
  this.mts = [this.carrier, ...triplet];
  this.transport.retune?.({ carrier: this.carrier, triplet });
};

DynamicBulkHex.prototype._ownsCarrier = function () {
  return this.carrier != null && this.transport?.owns?.(this.carrier, this) === true;
};

/**
 * StaticBulkHex — sequential playback against a pre-sent centered bulk map.
 */
function StaticBulkHex(
  coords,
  cents,
  steps,
  equaves,
  note_played,
  velocity_played,
  velocity,
  midi_output,
  channel,
  anchor,
  degree0toRef_ratio,
  fundamental,
  sysex_dev_id,
  mapNumber,
  retunedCarriers = null,
) {
  this.coords = coords;
  this.cents = cents;
  this.isMtsOutput = true;
  this.release = false;
  this._noteOffCalled = false;
  this.midi_output = midi_output;
  this.channel = channel;
  this.velocity = velocity_played > 0 ? velocity_played : velocity;
  this.note_played = note_played;
  this._retunedCarriers = retunedCarriers;
  this.carrier = Math.max(0, Math.min(anchor + steps, 127));
  this.degree0toRef_ratio = degree0toRef_ratio;
  this.fundamental = fundamental;
  this.sysex_dev_id = sysex_dev_id != null ? sysex_dev_id : 127;
  this.mapNumber = mapNumber != null ? mapNumber & 0x7f : 0;
  this.mts = null;
  this._updateMts(cents);
  // The carrier's pitch in the installed map, before any bend or PITCH.
  this._mapMts = this.mts ? [...this.mts] : null;
}

StaticBulkHex.prototype._updateMts = function (cents) {
  if (this.degree0toRef_ratio == null || this.fundamental == null) return;
  const targetMIDIFloat =
    (cents + 1200 * Math.log2(this.fundamental / this.degree0toRef_ratio / 261.6255653)) * 0.01 +
    60;
  const triplet = centsToMTS(this.carrier, (targetMIDIFloat - this.carrier) * 100);
  this.mts = [this.carrier, ...triplet];
};

StaticBulkHex.prototype._sendSingleNoteTuning = function (mts, timestamp) {
  const message = [0xf0, 127, this.sysex_dev_id, 0x08, 0x02, this.mapNumber, 0x01,
    mts[0], mts[1], mts[2], mts[3], 0xf7];
  if (Number.isFinite(Number(timestamp))) this.midi_output.send(message, Number(timestamp));
  else this.midi_output.send(message);
  traceMidiOutput("mtsRetuneOut", { family: "mts_bulk", channel: this.channel, carrier: this.carrier });
};

StaticBulkHex.prototype.noteOn = function (timestamp) {
  if (this.channel >= 0 && this.midi_output) {
    // A sequencer PITCH left this carrier retuned on the receiver: restore its
    // map pitch with the attack (sending it earlier would bend a release tail).
    const retuned = this._retunedCarriers?.get(this.carrier);
    if (retuned && this._mapMts) {
      this._retunedCarriers.delete(this.carrier);
      if (retuned.some((value, index) => value !== this._mapMts[index])) {
        this._sendSingleNoteTuning(this._mapMts, timestamp);
      }
    }
    const message = [0x90 + this.channel, this.carrier, this.velocity];
    if (Number.isFinite(Number(timestamp))) this.midi_output.send(message, Number(timestamp));
    else this.midi_output.send(message);
    traceMidiOutput("mtsStaticNoteOn", {
      family: "mts_static",
      channel: this.channel,
      carrier: this.carrier,
      value: this.velocity,
    });
  }
};

StaticBulkHex.prototype.noteOff = function (release_velocity, timestamp) {
  if (this._noteOffCalled) return;
  this._noteOffCalled = true;
  this.release = true;
  if (this.channel >= 0 && this.midi_output) {
    const vel = release_velocity != null ? release_velocity : this.velocity;
    const message = [0x80 + this.channel, this.carrier, vel];
    if (Number.isFinite(Number(timestamp))) this.midi_output.send(message, Number(timestamp));
    else this.midi_output.send(message);
    traceMidiOutput("mtsStaticNoteOff", {
      family: "mts_static",
      channel: this.channel,
      carrier: this.carrier,
      value: vel,
    });
  }
};

StaticBulkHex.prototype.aftertouch = function (value) {
  if (this.release || !this.midi_output) return;
  this.midi_output.send([0xa0 + this.channel, this.carrier, Math.max(0, Math.min(127, value))]);
  traceMidiOutput("mtsStaticAftertouchOut", {
    family: "mts_static",
    channel: this.channel,
    carrier: this.carrier,
    value: Math.max(0, Math.min(127, value)),
  });
};

StaticBulkHex.prototype.pressure = function (value) {
  if (this.release || !this.midi_output) return;
  this.midi_output.send([0xd0 + this.channel, Math.max(0, Math.min(127, value))]);
  traceMidiOutput("mtsStaticPressureOut", {
    family: "mts_static",
    channel: this.channel,
    carrier: this.carrier,
    value: Math.max(0, Math.min(127, value)),
  });
};

StaticBulkHex.prototype.cc74 = function (value) {
  if (this.release || !this.midi_output) return;
  this.midi_output.send([0xb0 + this.channel, 74, Math.max(0, Math.min(127, value))]);
  traceMidiOutput("mtsStaticCC74Out", {
    family: "mts_static",
    channel: this.channel,
    carrier: this.carrier,
    value: Math.max(0, Math.min(127, value)),
  });
};

StaticBulkHex.prototype.modwheel = function (value) {
  if (!this.midi_output) return;
  this.midi_output.send([0xb0 + this.channel, 1, Math.max(0, Math.min(127, value))]);
};

StaticBulkHex.prototype.expression = function (value) {
  if (!this.midi_output) return;
  this.midi_output.send([0xb0 + this.channel, 11, Math.max(0, Math.min(127, value))]);
};

StaticBulkHex.prototype.retune = function (newCents) {
  // Static bulk mode does not emit per-note transport traffic here, but it
  // does keep its current cents/MTS state up to date so held-slot-protected
  // bulk resends can reflect the pitch the user is actually hearing.
  if (typeof newCents === "number") {
    this.cents = newCents;
    this._updateMts(newCents);
  }
};

// A static bulk map normally avoids live map traffic. The sequencer PITCH
// fader is an explicit exception: send a real-time single-note MTS update for
// this already-sounding carrier. The receiver's map now differs, so the
// carrier's next attack restores it.
StaticBulkHex.prototype.sequenceRetune = function (newCents) {
  if (this.release || !Number.isFinite(Number(newCents))) return;
  this.retune(Number(newCents));
  if (!this.midi_output || !Array.isArray(this.mts) || this.mts.length < 4) return;
  this._sendSingleNoteTuning(this.mts);
  this._retunedCarriers?.set(this.carrier, [...this.mts]);
};

// centsToMTS is imported from mts-helpers.js above and re-exported here
// for any external callers that import it from this module.
export { centsToMTS };

export function mtsToMidiFloat(mts) {
  return mts[0] + mts[1] / 128 + mts[2] / 16384;
}
