import { afterEach, describe, expect, it, vi } from "vitest";
import { createAudioRecovery, saveAudioReport, verifyEngineProgress } from "./recovery.js";

afterEach(() => vi.useRealTimers());
const graph = (...children) => ({ childSynths: () => children });
const backend = (name, forceAudioRebuild = vi.fn(async () => {})) => ({
  family: name === "samples" ? "sample" : "osc",
  usesSharedAudioContext: name === "samples" || name === "fluidsynth",
  audioBackend: name === "samples" ? undefined : name,
  forceAudioRebuild,
  getDiagnostics: () => ({ audioContext: { state: "running", currentTime: 1 } }),
});

describe("built-in audio recovery", () => {
  it("prepares diagnostic copies without letting a failed output block the report", async () => {
    const sonic = { ...backend("supersonic"), prepareDiagnostics: vi.fn(async () => {}) };
    const failed = { ...backend("fluidsynth"), prepareDiagnostics: () => { throw new Error("closed"); } };
    const log = createAudioRecovery();
    await expect(log.prepareReport(graph(sonic, failed))).resolves.toBeUndefined();
    expect(sonic.prepareDiagnostics).toHaveBeenCalledOnce();
    expect(log.report(graph(sonic, failed)).outputs).toHaveLength(2);
  });
  it("rejects a frozen engine even when its context reports running", async () => {
    vi.useFakeTimers();
    const synth = { getDiagnostics: () => ({ engine: { metrics: { engineProcessCount: 84519 } } }) };
    const result = expect(verifyEngineProgress(synth)).rejects.toThrow("processing did not advance");
    await vi.advanceTimersByTimeAsync(1250);
    await result;
  });

  it("accepts an engine only after its processing counter advances", async () => {
    vi.useFakeTimers();
    let count = 1;
    const synth = { getDiagnostics: () => ({ engine: { metrics: { engineProcessCount: count } } }) };
    const result = verifyEngineProgress(synth);
    count++;
    await vi.advanceTimersByTimeAsync(50);
    await result;
  });

  it("rebuilds when a worklet fails cleanup despite a moving context clock", async () => {
    vi.useFakeTimers();
    const context = {
      state: "running", get currentTime() { return Date.now() / 1000; },
      suspend: vi.fn(async () => {}), resume: vi.fn(async () => {}),
    };
    const synth = backend("fluidsynth");
    synth.getAudioContext = () => context;
    synth.clearRecoveryEvents = vi.fn().mockRejectedValueOnce(new Error("Worklet unresponsive")).mockResolvedValue({ droppedEvents: 0 });
    const work = createAudioRecovery().restore(synth);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await work).toEqual([{ backend: "fluidsynth", ok: true }]);
    expect(synth.forceAudioRebuild).toHaveBeenCalledOnce();
    expect(synth.clearRecoveryEvents).toHaveBeenCalledTimes(2);
  });
  it("tracks hide-time muting even when clocks still run and clears it on recovery", async () => {
    const synth = backend("supersonic");
    synth.muteForRecovery = vi.fn();
    synth.fadeAfterRecovery = vi.fn();
    const log = createAudioRecovery();
    log.hide(synth);
    expect(log.needsRestore(synth)).toBe(true);
    await log.restore(synth);
    expect(log.needsRestore(synth)).toBe(false);
  });
  it("fades on hiding before clearing voices and pending events", async () => {
    vi.useFakeTimers();
    const synth = backend("supersonic");
    synth.muteForRecovery = vi.fn();
    synth.allSoundOff = vi.fn();
    synth.clearRecoveryEvents = vi.fn(async () => ({ droppedEvents: 3 }));
    const log = createAudioRecovery();
    log.hide(synth);
    expect(synth.muteForRecovery).toHaveBeenCalledWith(40);
    expect(synth.allSoundOff).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(40);
    expect(synth.allSoundOff).toHaveBeenCalledOnce();
    expect(synth.clearRecoveryEvents).toHaveBeenCalledOnce();
    expect(log.report(synth).events).toContainEqual(
      expect.objectContaining({ name: "hide-events-cleared", droppedEvents: 3 }),
    );
  });
  it("cancels deferred hide cleanup when recovery starts", async () => {
    vi.useFakeTimers();
    const synth = backend("supersonic");
    synth.allSoundOff = vi.fn();
    const log = createAudioRecovery();
    log.hide(synth);
    await log.restore(synth);
    await vi.advanceTimersByTimeAsync(40);
    expect(synth.allSoundOff).toHaveBeenCalledOnce();
  });
  it("starts independent engines immediately and rebinds FluidSynth after samples", async () => {
    let finishSamples;
    const samples = backend(
      "samples",
      vi.fn(
        () =>
          new Promise((resolve) => {
            finishSamples = resolve;
          }),
      ),
    );
    const sonic = backend("supersonic");
    const fluid = backend("fluidsynth");
    const dsf = { ...backend("dsf"), usesSharedAudioContext: true, };
    const external = { family: "mts", forceAudioRebuild: vi.fn() };
    const log = createAudioRecovery();
    const recovering = log.restore(graph(samples, sonic, fluid, dsf, external));
    expect(samples.forceAudioRebuild).toHaveBeenCalledOnce();
    expect(sonic.forceAudioRebuild).toHaveBeenCalledOnce();
    expect(fluid.forceAudioRebuild).not.toHaveBeenCalled();
    expect(dsf.forceAudioRebuild).not.toHaveBeenCalled();
    finishSamples();
    expect((await recovering).every((result) => result.ok)).toBe(true);
    expect(fluid.forceAudioRebuild).toHaveBeenCalledOnce();
    expect(dsf.forceAudioRebuild).toHaveBeenCalled();
    expect(external.forceAudioRebuild).not.toHaveBeenCalled();
  });
  describe("engines sharing the samples' context", () => {
    const setup = ({ restartFails = false } = {}) => {
      const context = {
        state: "running", get currentTime() { return Date.now() / 1000; },
        suspend: vi.fn(async () => { if (restartFails) throw new Error("suspend failed"); }),
        resume: vi.fn(async () => {}),
      };
      let wakeSamples;
      const samples = backend("samples", vi.fn(async () => {}));
      samples.ensureAwake = vi.fn(() => new Promise(resolve => { wakeSamples = resolve; }));
      const fluid = backend("fluidsynth");
      fluid.resumeAfterAudioRestart = vi.fn(async () => {});
      for (const s of [samples, fluid]) s.getAudioContext = () => context;
      return { samples, fluid, wake: () => wakeSamples?.(), synth: graph(samples, fluid) };
    };
    it("recover alongside the samples once the shared restart succeeds", async () => {
      vi.useFakeTimers();
      const { samples, fluid, wake, synth } = setup();
      const log = createAudioRecovery({ parallelSharedEngines: () => true });
      const work = log.restore(synth);
      await vi.advanceTimersByTimeAsync(100);
      expect(samples.ensureAwake).toHaveBeenCalledOnce();
      expect(fluid.resumeAfterAudioRestart).toHaveBeenCalledOnce();
      wake();
      await vi.advanceTimersByTimeAsync(1000);
      expect((await work).every(result => result.ok)).toBe(true);
      expect(log.report(synth).events.some(event => event.name === "shared-engines-parallel")).toBe(true);
    });
    it("wait for the samples on mobile and WebKit", async () => {
      vi.useFakeTimers();
      const { fluid, wake, synth } = setup();
      const work = createAudioRecovery({ parallelSharedEngines: () => false }).restore(synth);
      await vi.advanceTimersByTimeAsync(100);
      expect(fluid.resumeAfterAudioRestart).not.toHaveBeenCalled();
      wake();
      await vi.advanceTimersByTimeAsync(1000);
      expect((await work).every(result => result.ok)).toBe(true);
      expect(fluid.resumeAfterAudioRestart).toHaveBeenCalledOnce();
    });
    it("wait for the samples' rebuild when the shared restart failed", async () => {
      vi.useFakeTimers();
      let finishRebuild;
      const { samples, fluid, synth } = setup({ restartFails: true });
      samples.forceAudioRebuild = vi.fn(() => new Promise(resolve => { finishRebuild = resolve; }));
      const work = createAudioRecovery({ parallelSharedEngines: () => true }).restore(synth);
      await vi.advanceTimersByTimeAsync(100);
      expect(samples.forceAudioRebuild).toHaveBeenCalledOnce();
      expect(fluid.forceAudioRebuild).not.toHaveBeenCalled();
      finishRebuild();
      await vi.advanceTimersByTimeAsync(1000);
      expect((await work).every(result => result.ok)).toBe(true);
      expect(fluid.forceAudioRebuild).toHaveBeenCalledOnce();
    });
  });
  describe("recovery scoped to failed contexts", () => {
    const context = state => {
      const ctx = { state, get currentTime() { return Date.now() / 1000; },
        suspend: vi.fn(async () => { ctx.state = "suspended"; }), resume: vi.fn(async () => { ctx.state = "running"; }) };
      return ctx;
    };
    const engine = (name, ctx) => ({ ...backend(name), getAudioContext: () => ctx,
      muteForRecovery: vi.fn(), allSoundOff: vi.fn(), fadeAfterRecovery: vi.fn() });
    const setup = () => {
      const shared = context("running");
      const own = context("suspended");
      const dsf = { ...engine("dsf", shared), usesSharedAudioContext: true };
      const sonic = engine("supersonic", own);
      const parkedFluid = engine("fluidsynth", shared);
      const synth = { childSynths: () => [dsf, sonic], getRecoveryOutputs: () => [dsf, sonic, parkedFluid] };
      return { shared, own, dsf, sonic, parkedFluid, synth };
    };
    it("restarts only the engines on a stopped context, leaving the others playing", async () => {
      vi.useFakeTimers();
      const { audioAttackAllowed } = await import("./attack-gate.js");
      const { shared, own, dsf, sonic, parkedFluid, synth } = setup();
      const releaseNotes = vi.fn();
      const log = createAudioRecovery();
      const work = log.restore(synth, { contexts: [own], releaseNotes });
      expect(audioAttackAllowed(shared)).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await work).toEqual([{ backend: "supersonic", ok: true }]);
      expect(own.resume).toHaveBeenCalled();
      expect(sonic.fadeAfterRecovery).toHaveBeenCalled();
      for (const call of [shared.suspend, dsf.muteForRecovery, dsf.allSoundOff, parkedFluid.muteForRecovery, releaseNotes])
        expect(call).not.toHaveBeenCalled();
      expect(log.report(synth).events.find(event => event.name === "before-recovery").scoped).toEqual(["supersonic"]);
    });
    it("has nothing to recover when no engine uses the failed context", async () => {
      const { synth, dsf, sonic } = setup();
      expect(await createAudioRecovery().restore(synth, { contexts: [context("suspended")] })).toEqual([]);
      expect(dsf.muteForRecovery).not.toHaveBeenCalled();
      expect(sonic.muteForRecovery).not.toHaveBeenCalled();
    });
    it("recovers everything when the stopped contexts cover every playing engine", async () => {
      vi.useFakeTimers();
      const { shared, own, dsf, synth } = setup();
      const releaseNotes = vi.fn();
      const work = createAudioRecovery().restore(synth, { contexts: [own, shared], releaseNotes });
      await vi.advanceTimersByTimeAsync(1000);
      expect((await work).map(result => result.backend).sort()).toEqual(["dsf", "supersonic"]);
      expect(releaseNotes).toHaveBeenCalledOnce();
      expect(dsf.muteForRecovery).toHaveBeenCalled();
    });
  });
  describe("the record of muted outputs", () => {
    const failing = () => {
      const synth = { ...backend("dsf", vi.fn(async () => { throw new Error("No processor"); })),
        muteForRecovery: vi.fn(), fadeAfterRecovery: vi.fn() };
      return synth;
    };
    it("keeps an engine whose full recovery failed recorded as muted, until one succeeds", async () => {
      const synth = failing();
      const log = createAudioRecovery();
      expect((await log.restore(synth))[0].ok).toBe(false);
      expect(synth.muteForRecovery).toHaveBeenCalled();
      expect(synth.fadeAfterRecovery).not.toHaveBeenCalled();
      expect(log.needsRestore(synth)).toBe(true);
      synth.forceAudioRebuild = vi.fn(async () => {});
      expect((await log.restore(synth))[0].ok).toBe(true);
      expect(synth.fadeAfterRecovery).toHaveBeenCalledOnce();
      expect(log.needsRestore(synth)).toBe(false);
    });
    it("keeps an engine whose targeted recovery failed recorded as muted", async () => {
      const synth = failing();
      const log = createAudioRecovery();
      expect((await log.restore(graph(synth), { engines: [synth] }))[0].ok).toBe(false);
      expect(log.needsRestore(graph(synth))).toBe(true);
    });
    it("records outputs muted and unmuted outside a recovery run", () => {
      const synth = failing();
      const log = createAudioRecovery();
      log.muteOutput(synth, 0);
      expect(synth.muteForRecovery).toHaveBeenCalledWith(0);
      expect(log.needsRestore(synth)).toBe(true);
      log.unmuteOutput(synth, { durationMs: 80 });
      expect(synth.fadeAfterRecovery).toHaveBeenCalledWith({ durationMs: 80 });
      expect(log.needsRestore(synth)).toBe(false);
    });
  });
  describe("one recovery owner per engine", () => {
    // A parked engine whose background rebuild is held until finish().
    const parkedSetup = () => {
      let finish;
      const parked = { ...backend("supersonic", vi.fn(() => new Promise(resolve => { finish = resolve; }))),
        muteForRecovery: vi.fn(), allSoundOff: vi.fn() };
      const playing = backend("dsf");
      let current = [playing];
      const synth = { childSynths: () => current, getRecoveryOutputs: () => [playing, parked] };
      return { parked, playing, synth, finish: () => finish(), activate: () => { current = [playing, parked]; } };
    };
    it("adopts a parked engine's recovery when the engine is in use again", async () => {
      const { parked, synth, finish, activate } = parkedSetup();
      const log = createAudioRecovery();
      await log.restore(synth);
      expect(parked.forceAudioRebuild).toHaveBeenCalledOnce();
      activate();
      const second = log.restore(synth);
      expect(parked.muteForRecovery).toHaveBeenCalledOnce();
      expect(parked.allSoundOff).toHaveBeenCalledOnce();
      finish();
      expect(await second).toEqual([{ backend: "dsf", ok: true }, { backend: "supersonic", ok: true }]);
      expect(parked.forceAudioRebuild).toHaveBeenCalledOnce();
      expect(log.report(synth).events.some(event => event.name === "recovery-adopted" && event.backend === "supersonic")).toBe(true);
    });
    it("rebuilds again after a parked engine's recovery when a full replacement is requested", async () => {
      const { parked, synth, finish, activate } = parkedSetup();
      const log = createAudioRecovery({ recoverSharedContext: async () => ({ state: "running" }) });
      await log.restore(synth);
      activate();
      const replacing = log.restore(synth, { forceRecreate: true });
      await Promise.resolve();
      expect(parked.forceAudioRebuild).toHaveBeenCalledOnce();
      parked.forceAudioRebuild = vi.fn(async () => {});
      finish();
      await replacing;
      expect(parked.forceAudioRebuild).toHaveBeenCalledWith({ forceRecreate: true });
      expect(parked.muteForRecovery).toHaveBeenCalledTimes(2);
      expect(parked.allSoundOff).toHaveBeenCalledTimes(2);
    });
    it("lifts only a parked engine's own block when it recovers", async () => {
      const { audioAttackBlocks, blockAudioAttacks } = await import("./attack-gate.js");
      const { parked, synth, finish } = parkedSetup();
      // Its restart fails, so it waits on the held rebuild.
      const context = { state: "running", get currentTime() { return Date.now() / 1000; },
        suspend: async () => { throw new Error("suspend failed"); } };
      parked.getAudioContext = () => context;
      const log = createAudioRecovery();
      await log.restore(synth);
      expect(audioAttackBlocks(context)).toEqual(["parked-recovery"]);
      blockAudioAttacks(context, "watchdog");
      finish();
      await vi.waitFor(() => expect(audioAttackBlocks(context)).toEqual(["watchdog"]));
    });
  });
  describe("targeted recovery", () => {
    const setup = () => {
      const context = {
        state: "running", get currentTime() { return Date.now() / 1000; },
        suspend: vi.fn(async () => {}), resume: vi.fn(async () => {}),
      };
      const healthy = { ...backend("dsf"), usesSharedAudioContext: true, getAudioContext: () => context,
        muteForRecovery: vi.fn(), allSoundOff: vi.fn() };
      const failed = { ...backend("fluidsynth"), getAudioContext: () => context,
        muteForRecovery: vi.fn(), allSoundOff: vi.fn(), fadeAfterRecovery: vi.fn() };
      return { context, healthy, failed, synth: graph(healthy, failed) };
    };
    it("rebuilds only the failed engine, on its running context, while the others play on", async () => {
      vi.useFakeTimers();
      const { audioAttackAllowed } = await import("./attack-gate.js");
      const { context, healthy, failed, synth } = setup();
      const releaseNotes = vi.fn();
      const work = createAudioRecovery().restore(synth, { engines: [failed], releaseNotes });
      expect(audioAttackAllowed(context)).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await work).toEqual([{ backend: "fluidsynth", ok: true }]);
      expect(failed.forceAudioRebuild).toHaveBeenCalledWith(expect.objectContaining({ sharedContext: context, waitForSilence: true }));
      expect(failed.muteForRecovery).toHaveBeenCalled();
      expect(failed.allSoundOff).toHaveBeenCalled();
      expect(failed.fadeAfterRecovery).toHaveBeenCalled();
      for (const call of [healthy.forceAudioRebuild, healthy.muteForRecovery, healthy.allSoundOff,
        context.suspend, releaseNotes]) expect(call).not.toHaveBeenCalled();
      expect(audioAttackAllowed(context)).toBe(true);
    });
    it("rebuilds an engine on its own context without a shared context", async () => {
      vi.useFakeTimers();
      const { failed } = setup();
      const own = { ...backend("supersonic"), getAudioContext: failed.getAudioContext };
      const work = createAudioRecovery().restore(graph(own), { engines: [own] });
      await vi.advanceTimersByTimeAsync(1000);
      expect(await work).toEqual([{ backend: "supersonic", ok: true }]);
      expect(own.forceAudioRebuild).toHaveBeenCalledWith(expect.objectContaining({ sharedContext: null, waitForSilence: true }));
    });
    it("does not count a wait for silence against an engine's time limit", async () => {
      vi.useFakeTimers();
      const { failed, synth } = setup();
      let silent;
      failed.forceAudioRebuild = vi.fn(async ({ onSilenceWait }) => {
        onSilenceWait(true);
        await new Promise(resolve => { silent = resolve; });
        onSilenceWait(false);
      });
      const log = createAudioRecovery({ timeoutMs: 1000 });
      const onSilenceWait = vi.fn();
      const work = log.restore(synth, { engines: [failed], onSilenceWait });
      await vi.advanceTimersByTimeAsync(60000);
      expect(onSilenceWait.mock.calls).toEqual([[true, "fluidsynth"]]);
      silent();
      await vi.advanceTimersByTimeAsync(1000);
      expect(await work).toEqual([{ backend: "fluidsynth", ok: true }]);
      expect(onSilenceWait.mock.calls).toEqual([[true, "fluidsynth"], [false, "fluidsynth"]]);
      expect(log.report(synth).events.map(event => event.name)).toEqual(
        expect.arrayContaining(["recovery-waiting-for-silence", "recovery-silence-reached"]));
    });
    it("still times out a rebuild that hangs after its wait", async () => {
      vi.useFakeTimers();
      const { failed, synth } = setup();
      failed.forceAudioRebuild = vi.fn(async ({ onSilenceWait }) => {
        onSilenceWait(true);
        onSilenceWait(false);
        await new Promise(() => {});
      });
      const work = createAudioRecovery({ timeoutMs: 1000 }).restore(synth, { engines: [failed] });
      await vi.advanceTimersByTimeAsync(1500);
      expect(await work).toEqual([{ backend: "fluidsynth", ok: false, error: "Audio recovery timed out" }]);
    });
    it("counts an engine turned off during its recovery as abandoned, not failed or muted", async () => {
      const { failed, synth } = setup();
      failed.forceAudioRebuild = vi.fn(async () => { throw new DOMException("FluidSynth was turned off", "AbortError"); });
      const log = createAudioRecovery();
      expect(await log.restore(synth, { engines: [failed] })).toEqual([
        { backend: "fluidsynth", ok: false, abandoned: true, error: "FluidSynth was turned off" }]);
      expect(log.needsRestore(synth)).toBe(false);
    });
    it("reports an engine that is no longer in use", async () => {
      const { failed, healthy } = setup();
      expect(await createAudioRecovery().restore(graph(healthy), { engines: [failed] }))
        .toEqual([{ backend: "built-in audio", ok: false, error: "The failed audio engine is no longer in use" }]);
      expect(failed.forceAudioRebuild).not.toHaveBeenCalled();
    });
  });
  describe("the silent drain", () => {
    const engine = (state, { replaceContext = false } = {}) => {
      const make = (initial = state) => ({
        state: initial, get currentTime() { return Date.now() / 1000; },
        suspend: vi.fn(async function () { this.state = "suspended"; }),
        resume: vi.fn(async function () { this.state = "running"; }),
      });
      let context = make();
      const synth = backend("dsf");
      synth.getAudioContext = () => context;
      synth.resumeAfterAudioRestart = vi.fn(async () => { if (replaceContext) context = make("running"); });
      return synth;
    };
    const drainEvents = async (synth, log = createAudioRecovery()) => {
      vi.useFakeTimers();
      const work = log.restore(synth);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await work).toEqual([{ backend: "dsf", ok: true }]);
      return log.report(synth).events.filter(event => /drain/.test(event.name)).map(event => event.name);
    };
    it("is skipped after a clean pause", async () => {
      expect(await drainEvents(engine("suspended"))).toEqual(["recovery-drain-skipped"]);
      expect(await drainEvents(engine("interrupted"))).toEqual(["recovery-drain-skipped"]);
    });
    it("stays when the context was running, as in a stall", async () => {
      expect(await drainEvents(engine("running"))).toEqual(["recovery-silent-drain"]);
    });
    it("stays when the engine moved to another context", async () => {
      expect(await drainEvents(engine("suspended", { replaceContext: true }))).toEqual(["recovery-silent-drain"]);
    });
    it("stays when the restart failed and the engine was rebuilt", async () => {
      const synth = engine("suspended");
      const context = synth.getAudioContext();
      context.suspend = vi.fn(async () => { throw new Error("suspend failed"); });
      synth.forceAudioRebuild = vi.fn(async () => { context.state = "running"; });
      expect(await drainEvents(synth)).toEqual(["recovery-silent-drain"]);
      expect(synth.forceAudioRebuild).toHaveBeenCalledOnce();
    });
  });
  it("bounds hanging work, continues other engines, and allows another attempt", async () => {
    vi.useFakeTimers();
    const stuck = backend(
      "samples",
      vi.fn(() => new Promise(() => {})),
    );
    const fluid = backend("fluidsynth");
    const log = createAudioRecovery({ timeoutMs: 50 });
    const synth = graph(stuck, fluid);
    const first = log.restore(synth);
    expect(log.restore(synth)).toBe(first);
    await vi.advanceTimersByTimeAsync(51);
    expect(await first).toEqual([
      { backend: "samples", ok: false, error: "Audio recovery timed out" },
      { backend: "fluidsynth", ok: true },
    ]);
    const second = log.restore(synth);
    await vi.advanceTimersByTimeAsync(51);
    await second;
    expect(stuck.forceAudioRebuild).toHaveBeenCalledTimes(2);
  });
  it("replaces the shared context once before rebuilding its engines", async () => {
    let finishContextRecovery;
    const recoverSharedContext = vi.fn(() => new Promise(resolve => { finishContextRecovery = resolve; }));
    const samples = backend("samples");
    const fluid = backend("fluidsynth");
    const dsf = { ...backend("dsf"), usesSharedAudioContext: true };
    const sonic = backend("supersonic");
    const log = createAudioRecovery({ recoverSharedContext });
    const synth = graph(samples, fluid, dsf, sonic);
    const recovering = log.restore(synth, { forceRecreate: true });
    expect(log.restore(synth, { forceRecreate: true })).toBe(recovering);
    expect(recoverSharedContext).toHaveBeenCalledExactlyOnceWith({ forceRecreate: true });
    expect(sonic.forceAudioRebuild).toHaveBeenCalledExactlyOnceWith({ forceRecreate: true });
    for (const child of [samples, fluid, dsf]) expect(child.forceAudioRebuild).not.toHaveBeenCalled();
    const context = { state: "running" };
    finishContextRecovery(context);
    const results = await recovering;
    for (const child of [samples, fluid, dsf])
      expect(child.forceAudioRebuild).toHaveBeenCalledExactlyOnceWith({ sharedContext: context });
    expect(results).toHaveLength(4);
    expect(results.every(result => result.ok)).toBe(true);
  });
  it("recovers a shared worklet without a sample backend", async () => {
    const context = { state: "running" };
    const recoverSharedContext = vi.fn(() => Promise.resolve(context));
    const fluid = backend("fluidsynth");
    const log = createAudioRecovery({ recoverSharedContext });
    expect(await log.restore(fluid, { forceRecreate: true })).toEqual([{ backend: "fluidsynth", ok: true }]);
    expect(recoverSharedContext).toHaveBeenCalledOnce();
    expect(fluid.forceAudioRebuild).toHaveBeenCalledExactlyOnceWith({ sharedContext: context });
  });
  it("rejects an engine that retains a stale context", async () => {
    vi.useFakeTimers();
    const fluid = backend("fluidsynth");
    fluid.getAudioContext = () => ({ state: "running" });
    fluid.fadeAfterRecovery = vi.fn();
    const results = await createAudioRecovery({ recoverSharedContext: async () => ({ state: "running" }) })
      .restore(fluid, { forceRecreate: true });
    expect(results).toEqual([{ backend: "fluidsynth", ok: false,
      error: "Audio engine did not adopt the recovered shared context" }]);
    expect(fluid.fadeAfterRecovery).not.toHaveBeenCalled();
  });
  it.each(["reject", "throw", "interrupted"])("keeps shared engines muted on context failure: %s", async failure => {
    const error = new Error("Context unavailable");
    const recoverSharedContext = vi.fn(() => {
      if (failure === "throw") throw error;
      return failure === "reject" ? Promise.reject(error) : Promise.resolve({ state: "interrupted" });
    });
    const samples = backend("samples"), fluid = backend("fluidsynth"), sonic = backend("supersonic");
    samples.fadeAfterRecovery = vi.fn();
    fluid.fadeAfterRecovery = vi.fn();
    const results = await createAudioRecovery({ recoverSharedContext })
      .restore(graph(samples, fluid, sonic), { forceRecreate: true });
    expect(results.filter(result => !result.ok).map(result => result.backend)).toEqual(["samples", "fluidsynth"]);
    expect(results.find(result => result.backend === "supersonic").ok).toBe(true);
    for (const child of [samples, fluid]) {
      expect(child.forceAudioRebuild).not.toHaveBeenCalled();
      expect(child.fadeAfterRecovery).not.toHaveBeenCalled();
    }
  });
  it("bounds shared-context recovery and ignores a late completion after retry", async () => {
    vi.useFakeTimers();
    let finishOld;
    const replacement = { state: "running" };
    const recoverSharedContext = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
      .mockResolvedValueOnce(replacement);
    const fluid = backend("fluidsynth");
    const log = createAudioRecovery({ timeoutMs: 50, recoverSharedContext });
    const first = log.restore(fluid, { forceRecreate: true });
    await vi.advanceTimersByTimeAsync(51);
    expect(await first).toEqual([{ backend: "fluidsynth", ok: false, error: "Shared audio context recovery timed out" }]);
    expect(fluid.forceAudioRebuild).not.toHaveBeenCalled();
    expect(await log.restore(fluid, { forceRecreate: true })).toEqual([{ backend: "fluidsynth", ok: true }]);
    finishOld({ state: "running" });
    await vi.advanceTimersByTimeAsync(1);
    expect(fluid.forceAudioRebuild).toHaveBeenCalledExactlyOnceWith({ sharedContext: replacement });
  });
  it("reports failures even when resuming resolves without a running context", async () => {
    const synth = backend("fluidsynth");
    synth.getDiagnostics = () => ({ audioContext: { state: "interrupted" } });
    expect((await createAudioRecovery().restore(synth))[0]).toMatchObject({ ok: false });
  });
  it("does not let a silence error block other engines", async () => {
    const synth = backend("supersonic");
    synth.allSoundOff = () => {
      throw new Error("Stale port");
    };
    expect((await createAudioRecovery().restore(synth))[0].ok).toBe(true);
  });
  it("bounds history and captures serialisable engine state without font bytes", () => {
    const log = createAudioRecovery({ historyLimit: 3 });
    for (let n = 0; n < 10; n++) log.record("visibility", { n });
    const report = log.report(graph(backend("samples")), { output_sample: true });
    expect(report.events).toHaveLength(3);
    expect(report.events[0].n).toBe(7);
    expect(JSON.parse(JSON.stringify(report)).schema).toBe("hexatone-audio-recovery/v1");
    expect(report.settings.output_sample).toBe(true);
  });
  it("includes parked engines in recovery without adding them to the live note graph", async () => {
    const parked = backend("supersonic");
    const synth = { childSynths: () => [], getRecoveryOutputs: () => [parked] };
    const log = createAudioRecovery();
    expect(log.snapshot(synth)).toHaveLength(1);
    expect((await log.restore(synth))[0]).toMatchObject({ backend: "supersonic", ok: true });
  });
  it("does not wait for a parked engine before returning the playing engine's result", async () => {
    let finishParked;
    const parked = backend("supersonic", vi.fn(() => new Promise(resolve => { finishParked = resolve; })));
    const playing = backend("dsf");
    const synth = { childSynths: () => [playing], getRecoveryOutputs: () => [playing, parked] };
    const log = createAudioRecovery();
    const results = await log.restore(synth);
    expect(results.map(result => result.backend)).toEqual(["dsf"]);
    expect(parked.forceAudioRebuild).toHaveBeenCalledOnce();
    finishParked();
    await vi.waitFor(() => expect(log.report(synth).events.some(event =>
      event.name === "parked-recovery-result" && event.backend === "supersonic" && event.ok)).toBe(true));
  });

  it("downloads a JSON report and releases its temporary URL", async () => {
    vi.useFakeTimers();
    const create = vi.fn(() => "blob:report");
    const revoke = vi.fn();
    vi.stubGlobal("URL", { createObjectURL: create, revokeObjectURL: revoke });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      saveAudioReport({ schema: "test" });
      expect(create.mock.calls[0][0].type).toBe("application/json");
      expect(click).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(30000);
      expect(revoke).toHaveBeenCalledWith("blob:report");
    } finally {
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("opens a shared context for samples although FluidSynth failed to recover", async () => {
    vi.useFakeTimers();
    const { audioAttackAllowed, audioAttackBlocks } = await import("./attack-gate.js");
    const context = {
      state: "running", get currentTime() { return Date.now() / 1000; },
      suspend: vi.fn(async () => {}), resume: vi.fn(async () => {}),
    };
    const samples = { ...backend("samples"), getAudioContext: () => context };
    const fluid = { ...backend("fluidsynth", vi.fn(async () => { throw new Error("rebuild failed"); })),
      getAudioContext: () => context, muteForRecovery: vi.fn(), fadeAfterRecovery: vi.fn(),
      resumeAfterAudioRestart: vi.fn(async () => { throw new Error("worklet dead"); }) };
    const log = createAudioRecovery();
    const work = log.restore(graph(samples, fluid));
    await vi.advanceTimersByTimeAsync(10000);
    expect(await work).toEqual([{ backend: "samples", ok: true },
      { backend: "fluidsynth", ok: false, error: "rebuild failed" }]);
    // Samples and DSF on the shared context play again; FluidSynth stays
    // muted by its own gate (never faded in), and Retry reports it failed.
    expect(audioAttackBlocks(context)).toEqual([]);
    expect(audioAttackAllowed(context)).toBe(true);
    expect(fluid.muteForRecovery).toHaveBeenCalled();
    expect(fluid.fadeAfterRecovery).not.toHaveBeenCalled();
  });

  it("keeps a context blocked when no engine on it recovered", async () => {
    vi.useFakeTimers();
    const { audioAttackBlocks } = await import("./attack-gate.js");
    const context = { state: "running", currentTime: 5, suspend: vi.fn(async () => {}), resume: vi.fn(async () => {}) };
    const fail = vi.fn(async () => { throw new Error("dead"); });
    const fluid = { ...backend("fluidsynth", fail), getAudioContext: () => context };
    const work = createAudioRecovery().restore(graph(fluid));
    await vi.advanceTimersByTimeAsync(10000);
    expect((await work)[0].ok).toBe(false);
    expect(audioAttackBlocks(context)).toEqual(["recovery"]);
  });
});
