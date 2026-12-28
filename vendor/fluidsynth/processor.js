import createFluidSynth from "./fluidsynth.js";

const SOUNDFONT_CACHE_BUDGET = 2048 * 1024 * 1024; // Estimated native sample bytes.
// Memory estimates, in multiples of the SoundFont file size. A resident bank
// holds its samples in the WebAssembly heap (about the file size). While a
// bank loads, the file itself is in MEMFS as well; once FluidSynth has read
// every sample (dynamic sample loading is off) the file is deleted. So a load
// needs twice its file size; a loaded bank keeps once.
const RESIDENT_FACTOR = 1;
const LOADING_FACTOR = 2;
const MIDI_CHANNELS = 256;
// FluidSynth rejects synth.sample-rate above 96 kHz and then keeps its default
// rate, which detunes every note. Above that, render at the context rate
// divided by a power of two and upsample to the context rate.
const MAX_SYNTH_RATE = 96000;
function renderFactorFor(rate) {
  let factor = 1;
  while (rate / factor > MAX_SYNTH_RATE && factor < 128) factor *= 2;
  return factor;
}
const isAttack = event => event.command
  ? event.command.op === "on" && event.command.b > 0
  : event.data?.[0] >> 4 === 9 && event.data?.[2] > 0;

// AudioWorkletGlobalScope does not consistently expose Performance. Emscripten
// uses this clock during SoundFont loading. Keep elapsed time nondecreasing if
// the wall clock changes; MIDI scheduling still uses audio frames below.
if (typeof globalThis.performance === "undefined") {
  const origin = Date.now();
  let elapsed = 0;
  globalThis.performance = { now: () => (elapsed = Math.max(elapsed, Date.now() - origin)) };
}

class FluidSynthProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.module = null;
    this.synth = null;
    this.blockSize = 128;
    this.midiQueue = [];
    this.midiSequence = 0;
    const budget = options.processorOptions.soundfontCacheBudget;
    this.soundfontCacheBudget = Number.isSafeInteger(budget) && budget > 0 ? budget : SOUNDFONT_CACHE_BUDGET;
    this.latencyDiagnostics = !!options.processorOptions.latencyDiagnostics;
    this.diagnosticSilentFrames = 0;
    this.diagnosticOnsets = [];
    // Health for the page's watchdog: rendered blocks, reported every 32
    // blocks (as DSF does), and one report when rendering fails, which would
    // otherwise be silence the page cannot tell from a quiet passage.
    this.renderedBlocks = 0;
    this.renderFailures = 0;
    this.renderFailureReported = false;
    this.port.onmessage = ({ data }) => this.handleMessage(data);
    this.initialize(options.processorOptions.wasmBytes);
  }

  async initialize(wasmBytes) {
    try {
      const module = await createFluidSynth({ wasmBinary: wasmBytes, locateFile: () => "" });
      if (this.disposed) return;
      this.module = module;
      this.renderFactor = renderFactorFor(sampleRate);
      this.synth = this.module._ps_create(sampleRate / this.renderFactor);
      if (!this.synth) throw new Error("FluidSynth instance creation failed");
      this.initializeChannelTunings();

      this.leftPointer = this.module._malloc(this.blockSize * Float32Array.BYTES_PER_ELEMENT);
      this.rightPointer = this.module._malloc(this.blockSize * Float32Array.BYTES_PER_ELEMENT);
      this.sysexPointer = this.module._malloc(8192);
      this.handledPointer = this.module._malloc(Int32Array.BYTES_PER_ELEMENT);
      if (!this.leftPointer || !this.rightPointer || !this.sysexPointer || !this.handledPointer) {
        throw new Error("Could not allocate FluidSynth render/message buffers");
      }
      this.port.postMessage({ type: "ready" });
    } catch (error) {
      this.port.postMessage({ type: "error", message: String(error), stack: error?.stack });
    }
  }

  initializeChannelTunings() {
    // MTS tuning programs are seven-bit; the upper 128 channels use bank 1.
    for (let channel = 0; channel < MIDI_CHANNELS; channel++) {
      const result = this.module._ps_activate_tuning(this.synth, channel, channel >> 7, channel & 127, 0);
      if (result !== 0) throw new Error(`Activating MTS tuning map ${channel} failed: ${result}`);
    }
  }

  applySmoothing() {
    if (this.smoothing && this.module._ps_set_smoothing(this.synth,
      this.smoothing.pressureMs, this.smoothing.expressionMs, this.smoothing.minimumMs ?? 0) !== 0) {
      throw new Error("FluidSynth smoothing configuration failed");
    }
    this.smoothingPending = false;
  }

  setReverbSend(value) {
    this.reverbSend = Math.max(0, Math.min(127, Math.round(Number(value) || 0)));
    for (const channel of this.usedChannels ?? []) {
      this.module._ps_cc(this.synth, channel, 91, this.reverbSend);
    }
  }

  handleMessage(message) {
    if (message?.type === "latency-diagnostics") {
      this.latencyDiagnostics = !!message.enabled;
      this.diagnosticSilentFrames = 0;
      this.diagnosticOnsets = [];
      return;
    }
    if (message?.type === "dispose") {
      if (this.disposed) return;
      this.disposed = true;
      this.midiQueue = [];
      this.pendingSoundfont = null;
      this.diagnosticOnsets = [];
      const before = this.memorySizes();
      if (this.synth) this.module._ps_destroy(this.synth);
      this.synth = null;
      for (const pointer of [this.leftPointer, this.rightPointer, this.sysexPointer, this.handledPointer]) {
        if (pointer) this.module._free(pointer);
      }
      let soundfontFileRemoved = true;
      const paths = this.soundfontFiles?.size
        ? [...this.soundfontFiles.values()].map(file => file.path).filter(Boolean) : ["/hexatone-soundfont.sf2"];
      for (const path of paths) {
        try { this.module?.FS.unlink(path); }
        catch { if (this.soundfontFileBytes > 0) soundfontFileRemoved = false; }
      }
      this.soundfontFiles?.clear();
      this.soundfontCache?.clear();
      this.retiredSoundfonts?.clear();
      this.soundfontFileBytes = soundfontFileRemoved ? 0 : this.soundfontFileBytes;
      const afterFree = this.memorySizes();
      this.module = null;
      this.soundfontId = null;
      this.leftPointer = this.rightPointer = this.sysexPointer = this.handledPointer = 0;
      this.heldKeys?.clear();
      this.usedChannels?.clear();
      this.channelFades?.clear();
      this.channelVolumes = undefined;
      this.port.onmessage = null;
      this.port.postMessage({ type: "processor-disposed", frame: currentFrame,
        memory: { before, afterFree, moduleReferenceReleased: true, soundfontFileRemoved,
          meaning: "Heap capacity is not live allocation size. Dropping references does not confirm browser memory reclamation." } });
      return;
    }
    if (!this.module || !this.synth || !message) return;
    try {
      if (message.type === "set-reverb") {
        this.setReverbSend(message.value);
        return;
      }
      if (message.type === "set-smoothing") {
        const time = (value) => Number.isFinite(Number(value))
          ? Math.max(0, Math.min(500, Math.round(Number(value)))) : 0;
        // An enabled time is at least the minimum; 0 stays off.
        const minimumMs = Math.min(100, time(message.minimumMs));
        const floor = (value) => { const ms = time(value); return ms > 0 ? Math.max(ms, minimumMs) : 0; };
        const next = { pressureMs: floor(message.pressureMs), expressionMs: floor(message.expressionMs), minimumMs };
        if (this.smoothing?.pressureMs === next.pressureMs && this.smoothing?.expressionMs === next.expressionMs && this.smoothing?.minimumMs === next.minimumMs) return;
        this.smoothing = next;
        // Messages may arrive in a burst after suspension or during a drag.
        // Never do per-voice native settings work for every queued message.
        this.smoothingPending = true;
        return;
      }
      if (message.type === "release-for-shutdown") {
        this.pendingSoundfont = null;
        this.releasing = true;
        this.silentReleaseFrames = 0;
        this.midiQueue = [];
        this.diagnosticOnsets = [];
        this.diagnosticSilentFrames = 0;
        for (const channel of this.usedChannels ?? []) {
          this.module._ps_cc(this.synth, channel, 64, 0);
          this.module._ps_cc(this.synth, channel, 66, 0);
          // Release only rendered attacks. Scanning all possible channel/key pairs
          // blocks the audio thread and can interrupt the very tail we need.
          for (const key of this.heldKeys?.get(channel) ?? []) this.module._ps_note_off(this.synth, channel, key);
        }
        this.heldKeys?.clear();
        return;
      }
      if (this.releasing) return;
      if (message.type === "cancel-owner-events") {
        this.midiQueue = this.midiQueue.filter(event => !(event.owner === message.owner &&
          (message.scope == null || (event.scope === message.scope && event.generation === message.generation)) &&
          (message.voice == null || event.voice === message.voice) &&
          !(message.scope != null && (event.command?.op === "off" || event.command?.op === "fadeOff"))));
        return;
      }
      if (message.type === "clear-recovery-events") {
        this.channelFades?.clear();
        const droppedEvents = this.midiQueue.length;
        this.midiQueue = [];
        this.diagnosticOnsets = [];
        this.diagnosticSilentFrames = 0;
        for (let channel = 0; channel < MIDI_CHANNELS; channel++) this.module._ps_cc(this.synth, channel, 120, 0);
        this.heldKeys?.clear();
        this.port.postMessage({ type: "recovery-cleared", droppedEvents });
        return;
      }
      // The main thread suspends every audio context, then asks for the
      // staged bank: the native load then blocks no render call.
      if (message.type === "commit-pending-soundfont") {
        if (this.pendingSoundfont && (message.requestId == null ||
            this.pendingSoundfont.requestId === message.requestId)) this.commitPendingBank();
        else this.port.postMessage({ type: "soundfont-commit-skipped", requestId: message.requestId });
        return;
      }
      // Audio could not be paused for the commit: keep the staged bank and
      // offer it again after a delay.
      if (message.type === "defer-pending-soundfont") {
        const pending = this.pendingSoundfont;
        if (!pending || (message.requestId != null && pending.requestId !== message.requestId)) return;
        if (message.giveUp) {
          this.pendingSoundfont = null;
          this.notifySoundfontCache();
          this.port.postMessage({ type: "soundfont-switch-error", requestId: pending.requestId,
            message: message.reason || "The SoundFont could not be loaded." });
          return;
        }
        pending.commitRequested = false;
        // Waiting for other engines to fall silent: tell the requester once.
        if (message.waiting && !pending.waitReported) {
          pending.waitReported = true;
          this.port.postMessage({ type: "soundfont-waiting", requestId: pending.requestId });
        }
        pending.nextCommitFrame = currentFrame + Math.ceil(sampleRate * Math.max(0, message.retryAfterMs ?? 1000) / 1000);
        return;
      }
      if (message.type === "cancel-pending-soundfont") {
        if (message.requestId != null && this.pendingSoundfont?.requestId !== message.requestId) return;
        this.pendingSoundfont = null;
        this.notifySoundfontCache();
        return;
      }
      if (message.type === "unpin-soundfonts") {
        for (const [id, bank] of this.soundfontFiles ?? []) {
          if (message.cacheKey ? bank.cacheKey === message.cacheKey : bank.pinned) {
            if (message.cacheKey) (this.retiredSoundfonts ??= new Set()).add(id);
            bank.pinned = false;
            bank.evictOnIdle = true;
          }
        }
        if (!this.collectRetiredSoundfonts(true)) this.notifySoundfontCache();
        return;
      }
      if (message.type === "select-cached-soundfont") {
        // A newer choice replaces a chosen bank still waiting, but not a bank
        // prepared in the background: that one keeps waiting for silence.
        if (!this.pendingSoundfont?.prepareOnly) this.pendingSoundfont = null;
        const id = this.soundfontCache?.get(message.cacheKey);
        const bank = this.soundfontFiles?.get(id);
        if (bank) {
          if (message.prepareOnly) {
            bank.pinned = true;
            bank.evictOnIdle = false;
          }
          else this.activateBank(id, bank, message);
        }
        this.notifySoundfontCache();
        this.port.postMessage({ type: "soundfont-cache-result", requestId: message.requestId,
          hit: !!bank, ...(bank ? { soundfontId: id, presets: bank.presets,
            selectedPreset: this.selectedProgram } : {}) });
        return;
      }
      if (message.type === "make-soundfont-room") {
        this.pendingSoundfont = message;
        return;
      }
      if (message.type === "load-soundfont" || message.type === "replace-soundfont") {
        const residentId = message.reuseAllowed ? this.soundfontCache?.get(message.cacheKey) : null;
        const resident = this.soundfontFiles?.get(residentId);
        if (resident) {
          this.pendingSoundfont = null;
          if (message.prepareOnly) {
            resident.pinned = true;
            resident.evictOnIdle = false;
          }
          else this.activateBank(residentId, resident, message);
          this.notifySoundfontCache();
          this.port.postMessage({ type: "soundfont-loaded", requestId: message.requestId,
            cacheKey: message.cacheKey, soundfontId: residentId, presets: resident.presets, selectedPreset: this.selectedProgram, cached: true });
          return;
        }
        if (message.waitForSilence) {
          this.pendingSoundfont = message;
          this.port.postMessage({ type: "soundfont-staged", cacheKey: message.cacheKey, requestId: message.requestId, deferred: true });
          this.notifySoundfontCache();
        } else {
          this.pendingSoundfont = null;
          this.loadSoundfont(message);
        }
        return;
      }

      if (message.type === "select-program") {
        const result = this.soundfontFiles?.get(this.soundfontId)?.presets.some(
          preset => preset.bank === message.bank && preset.program === message.program) ? 0 : -1;
        if (result === 0) this.selectedProgram = { bank: message.bank, program: message.program };
        this.port.postMessage({ ...message, type: "program-selected", result });
        return;
      }

      if (message.type === "midi" || message.type === "midi-batch") {
        const events = message.type === "midi-batch" ? message.events : [message];
        for (const event of events) {
          this.midiQueue.push({ data: event.data, command: event.command, owner: event.owner,
            touchTrace: event.touchTrace,
            scope: event.scope, generation: event.generation, voice: event.voice,
            frame: Number.isFinite(event.frame) ? event.frame : currentFrame,
            sequence: this.midiSequence++ });
        }
        this.midiQueue.sort((a, b) => a.frame - b.frame || a.sequence - b.sequence);
      }
    } catch (error) {
      this.port.postMessage({ type: "error", message: String(error), stack: error?.stack });
    }
  }

  notifySoundfontCache() {
    const keys = [];
    const preparedKeys = [];
    const restartEntries = [];
    let estimatedBytes = 0;
    let preparedBytes = 0;
    for (const [id, bank] of this.soundfontFiles ?? []) {
      estimatedBytes += bank.bytes * RESIDENT_FACTOR;
      if (bank.cacheKey && this.soundfontCache?.get(bank.cacheKey) === id) {
        keys.push(bank.cacheKey);
        if (!bank.evictOnIdle) restartEntries.push([bank.cacheKey, bank.lastUsed ?? 0]);
        if (bank.pinned) {
          preparedKeys.push(bank.cacheKey);
          preparedBytes += bank.bytes * RESIDENT_FACTOR;
        }
      }
    }
    this.port?.postMessage({ type: "soundfont-cache", keys, preparedKeys, restartEntries, estimatedBytes, preparedBytes,
      budgetBytes: this.soundfontCacheBudget ?? SOUNDFONT_CACHE_BUDGET,
      supportsBankReservation: true, stagedBytes: this.pendingSoundfont?.bytes?.byteLength ?? 0, ...this.memorySizes() });
  }

  activateBank(id, bank, message) {
    const requested = typeof message.preferredPreset === "string" ? message.preferredPreset.split(":").map(Number) : null;
    const preset = bank.presets.find(p => p.bank === requested?.[0] && p.program === requested?.[1]) ?? bank.presets[0];
    if (!message.retainSoundingVoices) {
      this.setReverbSend(message.reverbSend ?? this.reverbSend ?? 20);
    }
    this.retiredSoundfonts ??= new Set();
    if (this.soundfontId != null && this.soundfontId !== id) this.retiredSoundfonts.add(this.soundfontId);
    this.retiredSoundfonts.delete(id);
    this.soundfontId = id;
    this.selectedProgram = { bank: preset.bank, program: preset.program };
    bank.lastUsed = this.bankUseCounter = (this.bankUseCounter ?? 0) + 1;
  }

  commitPendingBank() {
    const message = this.pendingSoundfont;
    if (!message) return;
    this.pendingSoundfont = null;
    try {
      if (message.type === "make-soundfont-room") {
        const extra = message.fileBytes * LOADING_FACTOR;
        const budget = this.soundfontCacheBudget ?? SOUNDFONT_CACHE_BUDGET;
        this.evictionBlockedBy = null;
        if (extra <= budget) this.collectRetiredSoundfonts(true, extra, true);
        const fits = (this.soundfontFileBytes ?? 0) * RESIDENT_FACTOR + extra <= budget;
        this.port.postMessage({ type: "soundfont-room-result", requestId: message.requestId, fits,
          ...(fits ? {} : { blockedBy: extra > budget ? "too-large" : this.evictionBlockedBy ?? "in-use" }) });
        return;
      }
      // Load Now commits before release tails have ended. A bank that needs
      // another unloaded (possible only in silence) waits for this worklet's
      // silence instead of failing: it stays staged and is offered again
      // with "soundfont-commit-ready".
      // A bank too large even alone fails at once instead.
      const budget = this.soundfontCacheBudget ?? SOUNDFONT_CACHE_BUDGET;
      const loading = (message.bytes?.byteLength ?? 0) * LOADING_FACTOR;
      if (message.waitForSilence && !message.prepareOnly && message.bytes && loading <= budget &&
          (this.soundfontFileBytes ?? 0) * RESIDENT_FACTOR + loading > budget &&
          (this.lastOutputSounding || this.module._ps_active_voice_count(this.synth) !== 0)) {
        // Load Now was pressed already: no second wait notice.
        message.commitRequested = false;
        message.waitReported = true;
        this.pendingSoundfont = message;
        this.port.postMessage({ type: "soundfont-commit-skipped", requestId: message.requestId });
        return;
      }
      this.port.postMessage({ type: "soundfont-loading", requestId: message.requestId });
      this.loadSoundfont({ ...message, deferredCommit: true });
      this.collectRetiredSoundfonts(true);
    } catch (error) {
      this.port.postMessage({ type: "soundfont-switch-error", requestId: message.requestId, message: String(error),
        ...(error?.blockedBy ? { blockedBy: error.blockedBy } : {}) });
    }
  }

  loadSoundfont(message) {
    // A prepared bank never becomes current, so it may be sent as a first
    // load and commit after another bank has become current.
    if (this.soundfontId != null && message.type !== "replace-soundfont" && !message.prepareOnly)
      throw new Error("Use replace-soundfont to change the loaded SoundFont");
    const allowEvictPrepared = message.waitForSilence && !message.prepareOnly;
    if (message.prepareOnly || allowEvictPrepared) {
      const extra = message.bytes.byteLength * LOADING_FACTOR;
      const budget = this.soundfontCacheBudget ?? SOUNDFONT_CACHE_BUDGET;
      if (message.prepareOnly && extra <= budget) this.collectRetiredSoundfonts(true, extra);
      const required = extra + (message.prepareOnly ? (this.soundfontFileBytes ?? 0) * RESIDENT_FACTOR : 0);
      if (required > budget) {
        const mib = 1024 * 1024;
        throw Object.assign(new Error(`SoundFont memory budget exceeded (${Math.ceil(required / mib)} MiB estimated, ` +
          `${Math.floor(budget / mib)} MiB allowed). Unload banks or choose a smaller bank.`),
        { blockedBy: extra > budget ? "too-large" : "in-use" });
      }
      if (allowEvictPrepared) {
        this.evictionBlockedBy = null;
        this.collectRetiredSoundfonts(true, extra, true);
        if ((this.soundfontFileBytes ?? 0) * RESIDENT_FACTOR + extra > budget)
          throw Object.assign(new Error(this.evictionBlockedBy === "sounding"
            ? "SoundFont memory budget exceeded: notes still sounding."
            : "SoundFont memory budget exceeded: banks still in use."),
          { blockedBy: this.evictionBlockedBy === "sounding" ? "sounding" : "in-use" });
      }
    }
    const previousId = this.soundfontId;
    const previousBytes = this.soundfontFileBytes ?? 0;
    // Unique paths prevent FluidSynth's sample cache from confusing two banks.
    const path = `/hexatone-soundfont-${this.soundfontSequence = (this.soundfontSequence ?? 0) + 1}.sf2`;
    const loadStartedAt = Date.now();
    this.port.postMessage({ type: "memory-snapshot", phase: "before-soundfont-load",
      inputBytes: message.bytes.byteLength, memory: this.memorySizes() });
    let soundfontId;
    let residentPath = path;
    try {
      // The sender transferred this bank buffer. MEMFS can retain it directly.
      this.module.FS.writeFile(path, new Uint8Array(message.bytes), { canOwn: true });
      this.soundfontFileBytes = previousBytes + message.bytes.byteLength;
      const fileReadyAt = Date.now();
      const pathPointer = this.module.stringToNewUTF8(path);
      try { soundfontId = this.module._ps_load_soundfont(this.synth, pathPointer); }
      finally { this.module._free(pathPointer); }
      if (soundfontId < 0) throw new Error(`FluidSynth SoundFont load failed: ${soundfontId}`);
      const bankReadyAt = Date.now();
      const presets = this.readPresets(soundfontId);
      if (!presets.length) throw new Error("The selected SoundFont contains no presets");
      // FluidSynth has read every sample and closed the file (dynamic sample
      // loading is off), so the file copy only doubles the bank's memory.
      try { this.module.FS.unlink(path); residentPath = null; }
      catch { /* Kept: dispose or eviction retries. */ }
      const bank = { path: residentPath, bytes: message.bytes.byteLength, presets, cacheKey: message.cacheKey,
        pinned: message.prepareOnly === true && message.pinned !== false };
      if (message.prepareOnly) {
        this.retiredSoundfonts ??= new Set();
        this.retiredSoundfonts.add(soundfontId);
        bank.lastUsed = this.bankUseCounter = (this.bankUseCounter ?? 0) + 1;
      } else this.activateBank(soundfontId, bank, message);
      this.soundfontFiles ??= new Map();
      this.soundfontFiles.set(soundfontId, bank);
      this.soundfontCache ??= new Map();
      if (message.cacheKey) {
        const previous = this.soundfontFiles.get(this.soundfontCache.get(message.cacheKey));
        if (previous) { previous.pinned = false; previous.evictOnIdle = true; }
        this.soundfontCache.set(message.cacheKey, soundfontId);
      }
      // Publish residency and pin state before acknowledging this load. In
      // particular, restoring the next bank must see the bank just loaded.
      if (!message.cacheKey || !this.collectRetiredSoundfonts(true, 0, allowEvictPrepared)) this.notifySoundfontCache();
      // Keep the synth, tuning maps, held keys and queued releases intact.
      // Program selection affects only future note-ons in FluidSynth.
      this.port.postMessage({ type: "soundfont-loaded", soundfontId, presets,
        loadTimingMs: { virtualFile: fileReadyAt - loadStartedAt,
          nativeLoad: bankReadyAt - fileReadyAt, presetSetup: Date.now() - bankReadyAt },
        memory: this.memorySizes(), selectedPreset: this.selectedProgram,
        cacheKey: message.cacheKey, requestId: message.requestId, deferredCommit: !!message.deferredCommit });
    } catch (error) {
      // Even an unused failed bank waits for an idle synth: native lazy unload
      // uses threads, so the adapter deliberately refuses it while voices play.
      if (soundfontId >= 0 && this.module._ps_unload_soundfont(this.synth, soundfontId) !== 0) {
        this.soundfontFiles ??= new Map();
        this.soundfontFiles.set(soundfontId, { path: residentPath, bytes: message.bytes.byteLength });
        this.retiredSoundfonts ??= new Set();
        this.retiredSoundfonts.add(soundfontId);
      } else {
        try { this.module.FS.unlink(path); } catch { /* No file if creation failed. */ }
        this.soundfontFileBytes = previousBytes;
      }
      throw error;
    }
  }

  collectRetiredSoundfonts(force = false, extra = 0, allowEvictPrepared = false) {
    const replacing = allowEvictPrepared && extra > 0;
    if ((!this.retiredSoundfonts?.size && !replacing) || (!force && currentFrame < (this.nextBankCleanupFrame ?? 0))) return;
    this.nextBankCleanupFrame = currentFrame + Math.ceil(sampleRate / 4);
    // Wait for release tails too. This conservative test avoids the native
    // lazy-unload timer, which requires threads unavailable in this WASM build.
    if (this.lastOutputSounding || this.module._ps_active_voice_count(this.synth) !== 0) {
      this.evictionBlockedBy = "sounding";
      return;
    }
    let estimate = this.soundfontFileBytes * RESIDENT_FACTOR + extra;
    let changed = false;
    let candidates = [...(this.retiredSoundfonts ?? [])].sort((a, b) =>
      Number(Boolean(this.soundfontFiles?.get(a)?.pinned)) - Number(Boolean(this.soundfontFiles?.get(b)?.pinned)) ||
      (this.soundfontFiles?.get(a)?.lastUsed ?? 0) - (this.soundfontFiles?.get(b)?.lastUsed ?? 0));
    const deficit = estimate - (this.soundfontCacheBudget ?? SOUNDFONT_CACHE_BUDGET);
    if (replacing && deficit > 0) {
      if (this.soundfontId != null && !candidates.includes(this.soundfontId)) candidates.push(this.soundfontId);
      candidates = candidates.filter(id =>
        !this.midiQueue?.some(event => event.command?.patchProgram?.soundfontId === id));
      const bytes = id => (this.soundfontFiles.get(id)?.bytes ?? 0) * RESIDENT_FACTOR;
      if (candidates.reduce((sum, id) => sum + bytes(id), 0) < deficit) {
        this.evictionBlockedBy = "in-use";
        return;
      }
      // Prefer a single bank. Among sufficient banks, take the least recently
      // used. If several are needed, largest first minimizes the number lost.
      candidates.sort((a, b) => {
        const aFits = bytes(a) >= deficit;
        const bFits = bytes(b) >= deficit;
        if (aFits !== bFits) return aFits ? -1 : 1;
        if (!aFits && bytes(a) !== bytes(b)) return bytes(b) - bytes(a);
        return (this.soundfontFiles.get(a)?.lastUsed ?? 0) - (this.soundfontFiles.get(b)?.lastUsed ?? 0);
      });
    }
    for (const id of candidates) {
      const cached = this.soundfontFiles?.get(id);
      if (cached?.pinned && !allowEvictPrepared) continue;
      if (!cached?.evictOnIdle && cached?.cacheKey && this.soundfontCache?.get(cached.cacheKey) === id &&
          estimate <= (this.soundfontCacheBudget ?? SOUNDFONT_CACHE_BUDGET)) continue;
      if (this.midiQueue?.some(event => event.command?.patchProgram?.soundfontId === id)) continue;
      if (this.module._ps_unload_soundfont(this.synth, id) !== 0) continue;
      this.retiredSoundfonts?.delete(id);
      if (id === this.soundfontId) {
        this.soundfontId = null;
        this.selectedProgram = null;
        this.port.postMessage({ type: "soundfont-unloaded", soundfontId: id });
      }
      changed = true;
      if (cached && this.soundfontCache?.get(cached.cacheKey) === id) this.soundfontCache.delete(cached.cacheKey);
      const file = this.soundfontFiles?.get(id);
      if (file) {
        try {
          if (file.path) this.module.FS.unlink(file.path);
          this.soundfontFiles.delete(id);
          this.soundfontFileBytes = Math.max(0, this.soundfontFileBytes - file.bytes);
          estimate -= file.bytes * RESIDENT_FACTOR;
        } catch { /* Dispose retries file cleanup. */ }
      }
    }
    if (changed) this.notifySoundfontCache();
    return changed;
  }

  memorySizes() {
    return { wasmHeapCapacityBytes: this.module?.HEAPU8?.buffer?.byteLength ?? null,
      soundfontFileBytes: this.soundfontFileBytes ?? 0 };
  }

  readPresets(soundfontId) {
    const count = this.module._ps_get_preset_count(this.synth, soundfontId);
    if (count < 0) throw new Error(`FluidSynth preset enumeration failed: ${count}`);
    const capacity = 256;
    const name = this.module._malloc(capacity);
    const bank = this.module._malloc(Int32Array.BYTES_PER_ELEMENT);
    const program = this.module._malloc(Int32Array.BYTES_PER_ELEMENT);
    if (!name || !bank || !program) throw new Error("Could not allocate preset enumeration buffers");
    try {
      return Array.from({ length: count }, (_, index) => {
        const result = this.module._ps_get_preset_info(
          this.synth, soundfontId, index, name, capacity, bank, program,
        );
        if (result !== 0) throw new Error(`FluidSynth preset ${index} lookup failed: ${result}`);
        return {
          name: this.module.UTF8ToString(name),
          bank: this.module.HEAP32[bank >>> 2],
          program: this.module.HEAP32[program >>> 2],
        };
      });
    } finally {
      this.module._free(name);
      this.module._free(bank);
      this.module._free(program);
    }
  }

  dispatchMidi(data) {
    if (!data?.length) return;
    const bytes = Array.from(data, (byte) => Number(byte) & 0xff);
    if (bytes[0] === 0xf0) {
      const payload = bytes.slice(1, bytes.at(-1) === 0xf7 ? -1 : undefined);
      if (!payload.length || payload.length > 8192) return;
      this.module.HEAPU8.set(payload, this.sysexPointer);
      this.module.HEAP32[this.handledPointer >>> 2] = 0;
      this.module._ps_sysex(this.synth, this.sysexPointer, payload.length, this.handledPointer);
      return;
    }

    const status = bytes[0] & 0xf0;
    const channel = bytes[0] & 0x0f;
    const a = bytes[1] ?? 0;
    const b = bytes[2] ?? 0;
    if (status === 0x80 || (status === 0x90 && b === 0)) this.dispatchCommand({ channel, op: "off", a });
    else if (status === 0x90) this.dispatchCommand({ channel, op: "on", a, b });
    else if (status === 0xb0) this.module._ps_cc(this.synth, channel, a, b);
    else if (status === 0xd0) this.module._ps_channel_pressure(this.synth, channel, a);
    else if (status === 0xa0) this.module._ps_key_pressure(this.synth, channel, a, b);
    else if (status === 0xe0) this.module._ps_pitch_bend(this.synth, channel, (a & 127) | ((b & 127) << 7));
  }

  dispatchCommand({ channel, op, a = 0, b = 0, patchProgram }) {
    if (op === "volume") {
      // Include channels in their release tail. New attacks initialize their own CC7.
      for (const used of this.usedChannels ?? []) {
        if (!this.channelFades?.has(used)) this.dispatchCommand({ channel: used, op: "cc", a: 7, b });
      }
      return;
    }
    if (!Number.isInteger(channel) || channel < 0 || channel >= MIDI_CHANNELS) return;
    if (op === "fadeOff") {
      this.channelFades ??= new Map();
      this.channelFades.set(channel, { key: a, volume: this.channelVolumes?.[channel] ?? 100, frame: currentFrame });
      return;
    }
    if (op === "on" || (op === "cc" && a === 120)) this.channelFades?.delete(channel);
    if (op === "cc" && a === 7) {
      this.channelVolumes ??= [];
      this.channelVolumes[channel] = b;
    }
    if (op === "on" && b > 0) {
      let program = patchProgram ?? (this.selectedProgram && { soundfontId: this.soundfontId, ...this.selectedProgram });
      if (program && !this.soundfontFiles?.has(program.soundfontId)) {
        // The note asked for a bank that is no longer resident (a deferred
        // patch whose bank was since evicted). Play it on the current bank
        // rather than drop it, and tell the main thread to update its patch.
        const current = this.selectedProgram && this.soundfontFiles?.has(this.soundfontId)
          ? { soundfontId: this.soundfontId, ...this.selectedProgram } : null;
        this.reportRejectedAttack(current ? "stale-soundfont" : "no-soundfont", { channel, key: a, program });
        if (!current) return;
        program = current;
      }
      if (program) {
        this.channelPrograms ??= [];
        const current = this.channelPrograms[channel];
        if (current?.soundfontId !== program.soundfontId || current.bank !== program.bank || current.program !== program.program) {
          const result = this.module._ps_select_program(this.synth, channel, program.soundfontId, program.bank, program.program);
          if (result !== 0) {
            // The bank is resident but the preset could not be selected.
            this.reportRejectedAttack("preset-selection-failed", { channel, key: a, program, result });
            return;
          }
          this.channelPrograms[channel] = program;
        }
      }
      this.usedChannels ??= new Set();
      this.usedChannels.add(channel);
      this.heldKeys ??= new Map();
      if (!this.heldKeys.has(channel)) this.heldKeys.set(channel, new Set());
      this.heldKeys.get(channel).add(a);
    } else if (op === "off" || (op === "on" && b === 0)) this.heldKeys?.get(channel)?.delete(a);
    else if (op === "cc" && (a === 120 || a === 123)) this.heldKeys?.delete(channel);
    const functions = { on: "_ps_note_on", off: "_ps_note_off", cc: "_ps_cc",
      bend: "_ps_pitch_bend", pressure: "_ps_channel_pressure" };
    const fn = functions[op];
    if (!fn) return;
    const result = this.module[fn](this.synth, channel, a, b);
    if (op === "on" && b > 0 && result !== 0 && result != null)
      this.reportRejectedAttack("note-on-failed", { channel, key: a, program: this.channelPrograms?.[channel], result });
    return result;
  }

  // A note that cannot sound is reported, so the main thread can record it and
  // correct its patch. Bounded: at most one message per 100 ms.
  reportRejectedAttack(reason, { channel, key, program, result = null }) {
    this.rejectedAttacks = (this.rejectedAttacks ?? 0) + 1;
    const frame = currentFrame;
    if (frame < (this.nextRejectReportFrame ?? 0)) return;
    this.nextRejectReportFrame = frame + Math.ceil(sampleRate / 10);
    this.port.postMessage({ type: "attack-rejected", reason, channel, key,
      requestedSoundfontId: program?.soundfontId ?? null, bank: program?.bank ?? null, program: program?.program ?? null,
      currentSoundfontId: this.soundfontId ?? null, nativeResult: result, count: this.rejectedAttacks });
  }

  // Linear interpolation from the synth rate to the context rate, continuous
  // across blocks. The images it leaves start above 44 kHz, beyond hearing.
  upsample(source, target, factor, side) {
    let previous = this.upsampled[side];
    for (let i = 0, k = 0; i < source.length; i++) {
      const next = source[i];
      const step = (next - previous) / factor;
      for (let j = 1; j <= factor; j++) target[k++] = previous + step * j;
      previous = next;
    }
    this.upsampled[side] = previous;
  }

  // Once per processor: the page marks it failed and offers recovery.
  reportRenderFailure(reason, detail) {
    if (this.renderFailureReported) return;
    this.renderFailureReported = true;
    this.port.postMessage({ type: "render-failed", reason, ...detail, frame: currentFrame });
  }

  process(_inputs, outputs) {
    if (this.disposed) {
      if (!this.stopReported) {
        this.stopReported = true;
        this.port.postMessage({ type: "processing-stopped", frame: currentFrame });
        this.port.close();
      }
      return false;
    }
    const channels = outputs[0];
    if (!channels?.length) return true;
    const frames = channels[0].length;
    if (!this.module || !this.synth || frames !== this.blockSize) {
      channels.forEach((channel) => channel.fill(0));
      if (this.module && this.synth) this.reportRenderFailure("block-size", { frames });
      return true;
    }
    if (this.smoothingPending && !this.releasing && currentFrame >= (this.nextSmoothingFrame ?? 0)) {
      this.smoothingPending = false;
      this.nextSmoothingFrame = currentFrame + Math.ceil(sampleRate / 30);
      try { this.applySmoothing(); }
      catch (error) {
        // A control failure must not escape process() and kill the worklet.
        this.port.postMessage({ type: "error", message: String(error) });
      }
    }
    const pending = this.pendingSoundfont;
    // Leave near-term attacks on the current patch. A named cold recall can
    // wait for a gap without fading, cutting notes or holding the MIDI queue.
    let attackDue = false;
    if (pending) {
      for (const event of this.midiQueue) {
        if (event.frame > currentFrame + frames) break;
        if (isAttack(event)) { attackDue = true; break; }
      }
    }
    if (pending && !attackDue && !this.lastOutputSounding &&
        this.module._ps_active_voice_count(this.synth) === 0) {
      if (!pending.commitOnRequest) this.commitPendingBank();
      else if (!pending.commitRequested && currentFrame >= (pending.nextCommitFrame ?? 0)) {
        pending.commitRequested = true;
        this.port.postMessage({ type: "soundfont-commit-ready", requestId: pending.requestId });
      }
    }
    else if (pending && !pending.waitReported) {
      pending.waitReported = true;
      this.port.postMessage({ type: "soundfont-waiting", requestId: pending.requestId });
    }
    let consumed = 0;
    let touchTraces = null; // allocated only when a traced event is due
    while (consumed < this.midiQueue.length && this.midiQueue[consumed].frame <= currentFrame) {
      try {
        const event = this.midiQueue[consumed];
        const result = event.command ? this.dispatchCommand(event.command) : this.dispatchMidi(event.data);
        if (event.touchTrace != null) (touchTraces ??= []).push({ type: "touch-rendered", id: event.touchTrace,
          attack: { channel: event.command?.channel, key: event.command?.a, velocity: event.command?.b,
            requestedProgram: event.command?.patchProgram ?? this.selectedProgram,
            channelProgram: this.channelPrograms?.[event.command?.channel] ?? null,
            nativeNoteOnResult: result ?? null,
            activeSynthVoices: this.module._ps_active_voice_count?.(this.synth) ?? null },
          lateFrames: Math.max(0, currentFrame - event.frame), sampleRate,
          audioTime: currentFrame / sampleRate });
      }
      catch (error) { this.port.postMessage({ type: "error", message: String(error) }); }
      consumed++;
    }
    if (consumed) this.midiQueue.splice(0, consumed);
    if (this.channelFades?.size) {
      for (const [channel, fade] of this.channelFades) {
        const elapsedMs = Math.floor((currentFrame - fade.frame) * 1000 / sampleRate);
        const volume = Math.max(0, fade.volume - elapsedMs);
        this.module._ps_cc(this.synth, channel, 7, volume);
        if (volume === 0) {
          this.dispatchCommand({ channel, op: "off", a: fade.key });
          this.dispatchCommand({ channel, op: "cc", a: 120 });
        }
      }
    }
    const factor = this.renderFactor ?? 1;
    const synthFrames = frames / factor;
    const result = this.module._ps_render(this.synth, this.leftPointer, this.rightPointer, synthFrames);
    if (result !== 0) {
      channels.forEach((channel) => channel.fill(0));
      if (++this.renderFailures >= 32) this.reportRenderFailure("render", { result });
      return true;
    }
    this.renderFailures = 0;
    if (++this.renderedBlocks % 32 === 0)
      this.port.postMessage({ type: "render-stats", blocks: this.renderedBlocks, frame: currentFrame });
    try { this.collectRetiredSoundfonts(); }
    catch (error) { this.port.postMessage({ type: "error", message: String(error) }); }
    // Reuse the heap views; WASM memory growth replaces the buffer.
    const heap = this.module.HEAPF32;
    if (this.outputViewBuffer !== heap.buffer || this.outputViewFrames !== synthFrames) {
      const left = this.leftPointer >>> 2;
      const right = this.rightPointer >>> 2;
      this.leftView = heap.subarray(left, left + synthFrames);
      this.rightView = heap.subarray(right, right + synthFrames);
      this.outputViewBuffer = heap.buffer;
      this.outputViewFrames = synthFrames;
    }
    if (factor === 1) {
      channels[0].set(this.leftView);
      if (channels[1]) channels[1].set(this.rightView);
    } else {
      this.upsampled ??= [0, 0];
      this.upsample(this.leftView, channels[0], factor, 0);
      if (channels[1]) this.upsample(this.rightView, channels[1], factor, 1);
    }
    // Voice count excludes reverb tails. Cold loading and cache eviction must
    // also wait for the audible output to settle.
    this.lastOutputSounding = false;
    outputScan: for (const channel of channels) {
      for (let i = 0; i < frames; i++) if (Math.abs(channel[i]) > 0.000001) {
        this.lastOutputSounding = true;
        break outputScan;
      }
    }
    // Optional diagnostic only: do not scan audio or read the wall clock when
    // disabled. An onset in an already sounding mixture cannot be attributed
    // to an individual key, so only observe attacks following 20 ms of silence.
    if (this.latencyDiagnostics) {
      this.diagnosticOnsets ??= [];
      if (touchTraces && (this.diagnosticSilentFrames ?? 0) >= sampleRate * 0.02) {
        for (const trace of touchTraces) {
          if (this.diagnosticOnsets.length < 64)
            this.diagnosticOnsets.push({ id: trace.id, expires: currentFrame + sampleRate * 2 });
        }
      }
      const threshold = 0.00001;
      let first = -1;
      onsetScan: for (let i = 0; i < frames; i++) {
        for (let ch = 0; ch < channels.length; ch++) if (Math.abs(channels[ch][i]) > threshold) { first = i; break onsetScan; }
      }
      this.diagnosticOnsets = this.diagnosticOnsets.filter(trace => trace.expires >= currentFrame);
      if (first >= 0) {
        const renderedAtEpochMs = this.diagnosticOnsets.length ? Date.now() : null;
        for (const trace of this.diagnosticOnsets) this.port.postMessage({ type: "touch-first-signal",
          id: trace.id, renderedAtEpochMs, audioTime: (currentFrame + first) / sampleRate, threshold });
        this.diagnosticOnsets = [];
        this.diagnosticSilentFrames = 0;
      } else this.diagnosticSilentFrames = (this.diagnosticSilentFrames ?? 0) + frames;
    }
    if (this.releasing) {
      // Include the rendered effects tail, not merely the note-off commands.
      const silent = channels.every(channel => channel.every(value => Math.abs(value) < 0.000001));
      this.silentReleaseFrames = silent ? this.silentReleaseFrames + frames : 0;
      if (this.silentReleaseFrames >= sampleRate / 4 && !this.releaseComplete) {
        this.releaseComplete = true;
        this.port.postMessage({ type: "release-complete" });
      }
    }
    if (touchTraces) for (const trace of touchTraces) this.port.postMessage({ ...trace, renderedAtEpochMs: Date.now() });
    return true;
  }

}

registerProcessor("hexatone-fluidsynth", FluidSynthProcessor);
