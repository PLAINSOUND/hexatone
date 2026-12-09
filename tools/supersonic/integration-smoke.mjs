/** Exercises Hexatone's real local OSC adapter against a running Vite server. */
import { chromium } from "./upstream-105/node_modules/playwright/index.mjs";
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
const production = process.argv.includes("--production");
const productionChunk = production
  ? (await readdir(new URL("../../build/assets/", import.meta.url))).find(name => /^supersonic_synth-.*\.js$/.test(name))
  : null;
const browser = await chromium.launch({
  executablePath: process.env.HEXATONE_BROWSER ?? "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  headless: true, args: ["--autoplay-policy=no-user-gesture-required"],
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => { errors.push(error.message); console.error(error.stack); });
  page.on("console", message => {
    if (["warning", "error"].includes(message.type())) console.error(message.text());
  });
  const base = process.env.HEXATONE_TEST_URL ?? "http://127.0.0.1:5176";
  await page.goto(production ? `${base}/` : `${base}/supersonic-lab.html`);
  await page.waitForLoadState("networkidle");
  const result = await page.evaluate(async (moduleUrl) => {
    // The app can also initialise its own outputs. Observe the test engine's
    // context explicitly instead of whichever context was constructed last.
    const analysers = new Map();
    const originalConnect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (...args) {
      if (this instanceof AudioWorkletNode) {
        const analyser = this.context.createAnalyser();
        analysers.set(this.context, analyser);
        originalConnect.call(this, analyser);
      }
      return originalConnect.apply(this, args);
    };
    const module = await import(moduleUrl);
    const create_supersonic_synth = module.create_supersonic_synth ?? Object.values(module).find(value => typeof value === "function");
    const synth = await create_supersonic_synth(undefined, undefined, [0.03, 0.03, 0.03, 0.03]);
    await synth.prepare();
    let context = synth.getAudioContext();
    let analyser = analysers.get(context);
    const note = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    note.noteOn();
    synth.applyZoneModwheel(60);
    await new Promise(resolve => setTimeout(resolve, 800));
    const data = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(data);
    const peak = Math.max(...data.map(Math.abs));
    await synth.prepareDiagnostics();
    const deviceOutput = synth.getDiagnostics().engine.deviceOutput;
    await context.suspend();
    await synth.prepare();
    const resumedState = context.state;
    // The reported failure affected timed sequence attacks while live attacks
    // still worked. Exercise timed notes after both resume and hard recovery.
    synth.allSoundOff();
    const resumedNote = synth.makeHex({ x: 2, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    resumedNote.noteOn(performance.now() + 150);
    await new Promise(resolve => setTimeout(resolve, 500));
    analyser.getFloatTimeDomainData(data);
    const resumedScheduledPeak = Math.max(...data.map(Math.abs));
    const resumedAttacks = synth.getDiagnostics().engine.dispatch.recentAttacks
      .filter(attack => attack.timestamped);
    const resumedScheduledStarted = resumedAttacks.length === 4 &&
      resumedAttacks.every(attack => attack.acknowledgedAtMs != null);
    // A stalled/silent engine Retry rebuilds its isolated context. Check two
    // consecutive rebuilds, not just the first successful boot.
    const recoveryPeaks = [];
    const retiredStates = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      synth.allSoundOff();
      const oldContext = context;
      await synth.forceAudioRebuild();
      context = synth.getAudioContext();
      analyser = analysers.get(context);
      synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1)
        .noteOn(performance.now() + 150);
      await new Promise(resolve => setTimeout(resolve, 800));
      analyser.getFloatTimeDomainData(data);
      recoveryPeaks.push(Math.max(...data.map(Math.abs)));
      retiredStates.push(oldContext.state);
    }
    const future = synth.makeHex({ x: 1, y: 0 }, 700, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    future.noteOn(performance.now() + 150);
    synth.allSoundOff();
    await new Promise(resolve => setTimeout(resolve, 400));
    analyser.getFloatTimeDomainData(data);
    const panicPeak = Math.max(...data.map(Math.abs));
    const panicDiagnostics = synth.getDiagnostics();
    // A fresh timed attack immediately following PANIC must survive its
    // barrier, even though the cancelled attack above must never start.
    synth.allSoundOff();
    const fresh = synth.makeHex({ x: 3, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    fresh.noteOn(performance.now() + 150);
    await new Promise(resolve => setTimeout(resolve, 500));
    analyser.getFloatTimeDomainData(data);
    const postPanicPeak = Math.max(...data.map(Math.abs));
    synth.shutdown({ panic: true });
    await new Promise(resolve => setTimeout(resolve, 100));
    const contextState = context.state;
    // Use a sustained string: the saw's short release can finish before this
    // wall-clock observation when headless audio renders ahead.
    const smooth = await create_supersonic_synth(undefined, undefined, [0, 0.1, 0, 0]);
    await smooth.prepare();
    context = smooth.getAudioContext();
    analyser = analysers.get(context);
    smooth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1).noteOn();
    await new Promise(resolve => setTimeout(resolve, 800));
    smooth.shutdown();
    await new Promise(resolve => setTimeout(resolve, 50));
    analyser.getFloatTimeDomainData(data);
    const releasePeak = Math.max(...data.map(Math.abs));
    const releaseState = context.state;
    const deadline = performance.now() + 9000;
    while (context.state !== "closed" && performance.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return { peak, deviceOutput, resumedState, resumedScheduledPeak, resumedScheduledStarted,
      recoveryPeaks, retiredStates, panicPeak, panicDiagnostics, postPanicPeak, contextState,
      releasePeak, releaseState, drainedState: context.state };
  }, production ? `${base}/assets/${productionChunk}` : "/src/shared/audio/supersonic/index.js");
  console.log(JSON.stringify(result, null, 2));
  assert(result.peak > 0 && result.peak < 1);
  assert.equal(result.deviceOutput.status, "ready");
  assert(result.deviceOutput.peak > 0 && result.deviceOutput.peak < 1);
  assert.equal(result.deviceOutput.nonFiniteSamples, 0);
  assert.equal(result.deviceOutput.clockAdvanced, true);
  assert.equal(result.resumedState, "running");
  assert(result.resumedScheduledPeak > 0 && result.resumedScheduledStarted);
  assert(result.recoveryPeaks.every(peak => peak > 0 && peak < 1));
  assert.deepEqual(result.retiredStates, ["closed", "closed"]);
  assert(result.panicPeak < 0.00001);
  assert.equal(result.panicDiagnostics.engine.nodes.count, 5);
  assert.equal(result.panicDiagnostics.engine.info.version, "0.99.0");
  assert.deepEqual(result.panicDiagnostics.engine.dispatch.queueRefusals.counts, {});
  assert.equal(result.panicDiagnostics.engine.dispatch.queueRefusals.sendErrorCount, 0);
  assert(result.postPanicPeak > 0 && result.postPanicPeak < 1);
  assert.equal(result.contextState, "closed");
  assert(result.releasePeak > 0);
  assert.equal(result.releaseState, "running");
  assert.equal(result.drainedState, "closed");
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
