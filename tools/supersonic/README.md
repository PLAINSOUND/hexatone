# SuperSonic / native SuperCollider comparison

Comparison laboratory using pinned SuperSonic 0.106.3 packages. The separate lab
does not modify Hexatone's audio context or routing. An experimental integrated
output is now available separately in I/O (see below).
Use one laboratory tab at a time; its dedicated group/node range is shared by
instances. Start with low listening volume.

## Integrated Hexatone output (experimental)

Run `yarn install` and `yarn supersonic:assets` for local development.
The tested custom core, SynthDefs and corresponding source archives are committed
under `vendor/supersonic/`. Staging verifies their SHA-256 manifest and copies them,
the matching vendored client and licences into ignored `public/supersonic/`.
Both packages are local file dependencies on the committed vendor distribution,
keeping the client matched to the custom DFM1 core.
After regenerating the vendor bundle, run `yarn install` to refresh those file
dependencies and the lockfile before staging or building.

### 0.106.3 upgrade (2026-12-21)

The client and DFM1 core use SuperSonic `2cbb6a2ee` and its pinned Clockwork
`a8ccc959`. The 0.105 registration patch still applies unchanged. Keep the
per-node release ordering guard in Hexatone. The new `clock.settled()` API
addresses clock startup and recovery, while consecutive cues can still read
the same audio block during playback.

### 0.105 upgrade (2026-12-09)

0.105 follows SuperCollider 3.15: `LocalIn`, `LocalOut` and `LocalBuf` only
work in version 3 SynthDefs, and released SuperCollider (3.14.1 here) writes
version 2. The string and formant retrigger loops therefore no longer use
`LocalIn`/`LocalOut`: recurring articulations are sequenced with
`DemandEnvGen`, which works in every SynthDef version and on native scsynth.
Do not add `LocalIn`, `LocalOut` or `LocalBuf` to SuperSonic SynthDefs until
they are compiled as version 3. See
`_codex/supersonic-105-localin-regression.md`.

`browser-smoke.mjs dfm1 <mode> cycles` passes in both transports. The
`envelopes` option samples one moment of a randomly timed cycle and fails
intermittently with both the old and new SynthDefs; judge it over several runs.

The client and DFM1 core are built together from SuperSonic
`468afc743cde5e7532184aac9874d487c6d85a93` and Clockwork
`9723b75bf64a14522f920d831f84e48e3f70cb3f`, using `build-dfm1-105.sh` and
`dfm1-registration-105.patch` (the registration patch was rebased onto 0.105;
`dfm1-interface.patch` is unchanged). The toolchain pins match 0.99.
The client API used by Hexatone is unchanged. 0.105 adds `getAudioSource()` and
the `audio:source` event (`device`, `none` or `requests`), which Hexatone does
not use yet. `package-assets.mjs` now clears `vendor/supersonic/sources/` before
copying, so earlier versions' build scripts are not left in the bundle.

### 0.99 upgrade (2026-11-18)

The client and DFM1 core are built together from SuperSonic
`ddf37085585a0aa6df6cbc4bb36689ae02b75330` and Clockwork
`d6f7b25e37cdaea9c0570e779b9b7a9fdb717965`. Audio reports include bounded
`dispatch.queueRefusals` records and cumulative counts for `/clockwork/error`
(`ring full`, `too big`, `no instance`). These messages are not retried automatically.
The existing SynthDef reload and acknowledged purge/clearSched recovery remain.

For Windows comparisons, export an Audio diagnostics report before and after
live playing, Snap playback, PANIC, and switching away from/back to the browser.
Compare device output progress, engine metrics, attack acknowledgements, server
failures, and queue refusals. A node acknowledgement measures a server reply,
not speaker latency. Test both SharedArrayBuffer and postMessage where available;
record browser/version and the transport actually selected.

### 0.97 upgrade (2026-11-15)

Pinned SuperSonic `590f8a276229679e7007caea4d935228da7468b4` and Clockwork
`1887876ce84e8fdc0ca18c6154cddf8ae8561fad`. The engine module is now
`clockwork-scsynth.wasm`. DFM1 registration uses the World's interface table;
`dfm1-interface.patch` changes only plugin dispatch-table ownership, leaving
its filter calculations unchanged. Keep client, core, sources and manifest together.

Diagnostics include a bounded device-output scope summary (peak, RMS,
non-finite samples and sample-clock progress) in both postMessage and SAB modes.
Saving a report requests a fresh scope copy and waits 100 ms, without delaying
note playback. This measures the engine output before Hexatone's recovery gate;
it does not measure browser buffering or audible speaker latency. The new
native device-dropout counters are unavailable in browser builds.
The acknowledged purge plus explicit `/clearSched` barrier remains in place.

Verification passed: custom DFM1 output, timed attacks, cancellation and device
scopes in postMessage and SAB modes; dev and production adapter suspend/resume,
two hard rebuilds, PANIC cancellation, fresh attacks and natural release shutdown.
The production report confirms an advancing scope clock. All 3,097 unit tests,
ESLint for the changed code and the production build passed. Browser probes used
headless Brave; Safari/iOS audible latency still requires manual testing.

### 0.94 upgrade (2026-11-02)

Pinned SuperSonic `7af16e099e7fed76255bad1f41267cd7ed0d7f0b` and Clockwork
`7d664bbb644ffefd68562ee5200b0cc4b74f114d`. The DFM1 registration patch is
adapted to the current declarations; the original TJUGens DSP sources are
unchanged. Client, custom core, source archives, manifest and UI label move
together to 0.94. Retain the explicit `/clearSched` cancellation barrier until
its removal is independently justified by browser tests.

Verification passed: DFM1 browser probes in postMessage and SAB modes (four
instruments, timed attacks and cancellation), production-adapter suspend/resume,
two hard rebuilds, PANIC cancellation, fresh attacks after PANIC, and natural
release shutdown. All 2,976 unit tests, lint and the production build passed.
Browser checks used headless Brave; Safari responsiveness remains a manual test.

### 0.92 upgrade verification (2026-10-26)

The client and original DFM1 core are built together at SuperSonic
`7af16e099e7fed76255bad1f41267cd7ed0d7f0b`, with Clockwork
`7d664bbb644ffefd68562ee5200b0cc4b74f114d`. The extension patch applies unchanged.
All four layers render finite, nonzero audio in postMessage and SAB modes, and
the running engine reports 0.92.0. Timed attacks and `/clearSched` cancellation
pass in both modes. The production-path adapter passes suspend/resume, timed
attacks after resume and two hard rebuilds, PANIC and graceful release/draining.

An integration regression was reproduced and fixed: 0.92's `purge()` can retain
future bundles still in the input ring, allowing them to start after PANIC.
Hexatone now follows the purge acknowledgement with an ordered `/clearSched`
before sending cleanup and fresh attacks. The probe checks silence and an empty
voice tree after cancellation, then verifies a fresh timed attack still plays.
The clock API remains `sonic.clock.now() + delay`; it now reads the engine's
published audio clock. No wall-clock offset is added by Hexatone.

Real-device sustained sequence playback, desktop switching and phone lock/unlock
still require manual testing; these automated probes do not reproduce the exact
reported 0.90 sequence failure or measure speaker latency.

### 0.90 upgrade verification (2026-10-12)

The custom DFM1 core and client were rebuilt together at the pinned 0.90 tag.
Hexatone retains its acknowledged purge barrier and existing recovery policy.
All four layers rendered finite, nonzero audio in postMessage and SAB modes;
the smoke test confirms the running engine reports 0.90.0 and that `/clearSched`
cancels a timed attack after a control attack successfully starts. Natural and
quick-release envelopes, integrated recovery/PANIC/draining, and the production
build passed. Real-device sustain toggling and phone lock/unlock remain the
manual merge gate.

`yarn build` stages automatically, including in GitHub Pages CI. No Rust,
Emscripten or SuperCollider installation is required for ordinary deployment.
Pages serves the source archives alongside the engine at
`/hexatone/supersonic/sources/`; see `/hexatone/supersonic/README.md`.

Maintainers changing DSP must rebuild the core or recompile SynthDefs as described
below, test them, then run `node tools/supersonic/package-assets.mjs` and commit
the updated vendor bundle/manifest together with the source edits. Run staging
again before testing the integrated output. Generated working files remain ignored.

Enable **OSC** in I/O. **Local SuperSonic
(experimental)** and Retrigger default on; raster-only release defaults off.
The four layer faders, quick-release and retrigger
controls are shared with the external backend. Unchecking restores the external
bridge URL. A destination change panics the old output, then the normal live
output handoff replays held voices after the new candidate is ready. Other
outputs and logical held-note state are retained. Restore I/O also stores this
choice. Local mode creates no WebSocket connection.

Ordinary output-off releases voices and keeps the old engine alive until its
tails end; it rejects new notes while draining. Future attacks are purged before
the gates are released. PANIC also stops these retired engines. An eight-second
cleanup fallback and a four-retiring-engine limit bound resources during rapid
toggles. Changing local/external destination still uses immediate panic.

One local engine owns four layer groups and an isolated audio context; no
application-wide audio context or server root is shared with the comparison lab.
Sequencer timestamps are converted to the audio clock. Local PANIC clears queued
events, and disposal closes the engine/context and removes gesture listeners.
Failed/stale candidates use the normal async output cleanup path. Missing assets
or definitions fail visibly in the console rather than silently substituting a
different filter. This first integration needs real-device/mobile and fast
polyphonic playback testing; it is not yet a replacement for the native setup.

Regression checks: `yarn test src/shared/audio/supersonic src/shared/audio/osc/index.test.js
src/shared/audio/use-synth-wiring-lifecycle.test.jsx`. With Vite on port 5176, run
`node tools/supersonic/integration-smoke.mjs` (or set `HEXATONE_TEST_URL`).

For the Pages production-path check, build with `VITE_BASE_PATH=/hexatone/ yarn build`,
serve with `VITE_BASE_PATH=/hexatone/ yarn preview --host 127.0.0.1 --port 5176`,
then run `HEXATONE_TEST_URL=http://127.0.0.1:5176/hexatone node tools/supersonic/integration-smoke.mjs --production`.
This uses the actual bundled adapter and checks audible output, scheduled-note
cancellation, PANIC, smooth release and engine disposal. The browser test needs
the upstream Playwright installation described below; ordinary CI builds do not.

## Prepare

Run `yarn install`, then compile the existing Lumatone definitions:

```sh
/Applications/SuperCollider.app/Contents/MacOS/sclang -D tools/supersonic/compile.scd
```

On another OS use the installed `sclang` executable with the same arguments.
The compiler requires the same extensions as your normal SuperCollider setup,
including DFM1. It does not boot an audio server. Generated files are ignored by
Git; regenerate after changing the source. The fixed language random seed keeps
compile-time choices reproducible. Audio noise/Dust remain stochastic.

Run `yarn start` and open `/supersonic-lab.html` on the displayed localhost URL.
Select **Local build + DFM1** (build instructions below), or the stock package for
comparison, then click **Boot SuperSonic and check definitions**. Reload the page
to change cores. The log reports each definition's
load result individually: native compilation does not prove browser compatibility.
No CDN or downloaded sound pack is used. Core WASM assets remain separately served
from node_modules or the ignored generated directory, not bundled into the application.

## Build the DFM1 core

Toolchain versions are recorded in `TOOLCHAIN.md`. Fetch the pinned sources once:

```sh
git clone https://github.com/samaaron/supersonic.git tools/supersonic/upstream-106
git -C tools/supersonic/upstream-106 checkout 2cbb6a2eec440bd20f85b457f580d4aacb986cb0
git -C tools/supersonic/upstream-106 submodule update --init --recursive
git clone https://github.com/supercollider/sc3-plugins.git tools/supersonic/sc3-plugins
git -C tools/supersonic/sc3-plugins checkout fa926d6b554acef35b2fd9deb2f996085fa86bd7
```

Run `npm ci` inside `tools/supersonic/upstream-106`. Activate the installed Emscripten
SDK in the build shell (`source /Users/marcsabat/Dev/emsdk/emsdk_env.sh` on this
machine), with Rust/Cargo on PATH. Before applying the extension, the optional
unmodified comparison core can be built and saved from the upstream directory:

```sh
bash scripts/build-web.sh --release
mkdir -p ../generated/baseline-core
cp -R packages/supersonic-scsynth-core/. ../generated/baseline-core/
```

Then from Hexatone's root:

```sh
bash tools/supersonic/build-dfm1-106.sh
node tools/supersonic/browser-smoke.mjs dfm1
node tools/supersonic/browser-smoke.mjs dfm1 sab
```

The script checks source revisions, applies `dfm1-registration.patch`, and copies
the eight original TJUGens/DFM1 source files into the static plugin build. The interface adapter is then applied; no filter DSP is substituted or changed. The resulting core is saved under
`generated/dfm1-core`; the npm-installed core remains untouched. The build can be
repeated with the patch already applied. Do not overwrite the baseline with a
patched build. Source checkouts and binaries are ignored by Git.

The smoke test uses upstream's installed Playwright dependency and local Brave;
set `HEXATONE_BROWSER` to another Chromium executable if needed. It renders each
instrument, checks finite nonzero output, and exercises parameter changes and
cleanup. This is not a native/browser waveform-equivalence or latency test.

DFM1 is GPL-licensed: its licence is copied to `DFM1-COPYING` beside the core's
licence. Any distribution of this custom binary must also meet the applicable
source-distribution requirements; retain the pinned sources and integration patch.
The current toolchain emits a nonfatal Rust debug-stripping warning about missing
`libLLVM.dylib`; both builds completed despite it.

## Native comparison

1. In SuperCollider open and evaluate `tools/supersonic/native.scd` as a saved file.
   It loads the SAME compiled files into the default server; it does not replace
   the existing `pluck`, `string`, `formant` or `tone` definitions.
2. Note the server port printed in SuperCollider (normally 57110).
3. Run `yarn osc-bridge` in another terminal.
4. Enter that native server port in the page, then connect the bridge.
5. Select browser or native destination, choose a sound and press Attack. Change
   frequency, mod, filter, level and retrigger settings while sounding.
   Release ends the gate; PANIC frees only the laboratory group, including tails.

Changing destination clears both comparison groups to avoid overlapping A/B tails.
Native replies are not forwarded by the existing bridge: watch the SC post window
for load/node errors. A connected WebSocket is NOT confirmation of a running server.
If the bridge drops while native notes are held, stop those notes in SuperCollider;
unload cleanup cannot be guaranteed after a connection is lost.

This is manual A/B, not a synchronised latency benchmark. Use matching hardware
sample rate, comparable output levels and the same audio device. Built-in formant
filters are randomly selected per attack from Hexatone's vocal preset table on
both destinations. Separate attacks may therefore use different vowels; they are
not an identical-preset A/B test. Formant uses its gradual one-shot envelope and
automatically frees itself on completion when Retrigger is off. Retrigger applies
to both Buzz and Formant; the old Sustain control is retired.
Recompile definitions and reload them on both destinations after this change.
No external four-server OSC dispatcher is needed for this test.

The shared Lumatone definitions cycle independently per layer and per held note.
Each envelope finishes, then waits a random interval before restarting. Buzz
re-excites Pluck each time (rather than merely modulating a decaying excitation),
with a 3–6 s swell, 1–3 s plateau, 3–6 s decay and 1–4 s gap, randomly varied
per cycle (the quicker non-retriggered shape is unchanged). Formant cycles last 8–16 s with
1–9 s gaps, and choose fresh vocal filters each time. Non-cycling formants retain
the shorter live-playing envelope. FormantTable is required by sclang at compile
time; its 25 presets become SynthDef constants, not a runtime browser extension.
This is inspired by ElectricTanpura's Pbinds, not an exact reproduction: it uses
one bounded voice per layer/note, without their overlapping stereo child voices.
All recurrence lives in the DSP graph, with no main-thread timers or animation
frames. Note-off stops recurrence and retains the natural/quick-release policy.
Saved Sustain settings are ignored. Re-evaluate
`Synths/SuperCollider-OSC/LumatoneSynths.scd` in the native setup
after updating; recompile/stage local definitions and reload Hexatone for WASM.
`node tools/supersonic/browser-smoke.mjs dfm1 postMessage envelopes` additionally
checks the held attack and natural versus overridden note-off lifetimes.
Use `node tools/supersonic/browser-smoke.mjs dfm1 postMessage cycles` for the
longer recurrence check: it renders each layer for 44 seconds and checks later
audible cycles, quiet gaps and release cleanup. Both passed on 2026-09-27.

## Limits and next gate

Verified on 2026-09-26: installed SuperCollider 3.14.1 compiled all five definitions.
The unmodified local core booted in headless Brave at 48 kHz using postMessage;
string and formant rendered, while pluck and tone failed with
`UGen 'DFM1' not installed.` With the original DFM1 compiled in, all four
instruments loaded and rendered finite, nonzero audio without server errors in
both postMessage and SharedArrayBuffer modes.
The page
checks server failure replies plus a sync barrier because loadSynthDef's promise
alone resolved even for these failures. No filter substitution has been made.
Audible native/browser comparison and mobile performance remain user test steps.
Three adapter tests, ESLint for the prototype, credits check and production build passed.

- The comparison page has a single logical note at a time, with normal release
  overlap. The integrated output uses OSC's existing polyphonic voice interface.
  No cyclic child-voice generation or SoundFont layer yet.
- Uses legacy instrument controls, not a new universal pressure mapping.
- Natural browser node completion clears the laboratory's active node reference.
  Native completion cannot be observed through the one-way bridge; late updates
  to naturally completed native plucks can report a missing node harmlessly.
- The separate prototype context is deliberate. Production integration must use
  shared audio ownership and preserve Hexatone's mobile recovery and sound handoff.
- Next gate: confirm compatible definitions and audible A/B behaviour, then add
  recorded expression trajectories and bounded polyphonic comparison tests before
  exposing SuperSonic as an ordinary Hexatone output.

See ../../codex/planning/SUPERSONIC_SYNTHDEF_IMPLEMENTATION_NOTES.md for the DSP
comparison and articulation recommendations. The client and core dependency
licences are supplied in their installed packages. The 0.106.3 distribution is
AGPL-3.0-or-later; the linked scsynth and original DFM1 also retain their supplied
GPL licences. Corresponding source archives are included in the vendor bundle.
