# debug README

## Enable or disable a diagnostic trace

Open Hexatone on the Vite dev server and use the browser console. These four
traces are off by default. Production builds ignore their flags, and URL query
parameters cannot enable them.

| Trace | Console storage key |
|---|---|
| MIDI restore | `hexatone_debug_midi_restore` |
| Sequence runtime | `hexatone_debug_sequence_runtime` |
| Sequencer crashes | `hexatone_debug_sequencer_crash` |
| Timed transport | `hexatone_debug_timed_transport` |

To trace MIDI restore from startup, run the following in the console.

```js
localStorage.setItem("hexatone_debug_midi_restore", "true");
location.reload();
```

The flag persists for that origin across reloads. When finished, remove the
same key and reload. Substitute any key from the table to control its trace independently.

```js
localStorage.removeItem("hexatone_debug_midi_restore");
location.reload();
```

## Audio recovery report and touch latency

The audio popup's Report action exports bounded session diagnostics, including
module import URLs/stages/durations and pending imports before engine creation.
Vite-managed imports use a `module:` source identifier rather than pretending
it is the generated chunk URL; recent resource timings accompany import failures.
Installed engine health checks continue while another engine is loading.

SOUNDS → Diagnostics → Measure audio latency is off by default and resets on
reload. While off, timing hooks return immediately and input capture listeners,
the 25 ms timer probe, and the long-task observer are absent. Switching the toggle
clears latency history. Recovery history remains capped at 180 events, runtime
engine events at 120, and enabled latency/timer histories at 180/120 respectively.

`runtime.touchLatency` records synchronous canvas touch attacks for DSF, Samples,
FluidSynth and SuperSonic, once per backend per gesture. `inputAgeMs` estimates
event delivery age; `dispatchMs` measures handler entry to backend submission.
`estimatedOutputMs` adds scheduled delay and browser-reported base/output latency;
it is null when output latency is unavailable or the context is not running.
It is not a speaker measurement and excludes envelopes and unmeasured engine queues.
All four engines report input-to-output first signal and 1% full-scale attack level
from quiet, before master gain and device buffering. A missing crossing has no numeric latency.
FluidSynth additionally reports render-block queue lateness; SuperSonic reports
node-start acknowledgement delay (including return-message delivery).
Deferred attacks and sequence playback are not attributed to a recent touch.
Long main-thread tasks are included where the browser supports that observer.

`runtime.acousticProbes` are speaker-to-microphone round trips of played clicks.
`runtime.eventToSound` comes from Measure event-to-sound delay: while it listens,
each played note (touch, mouse, keyboard or MIDI note-on) is paired with the next
onset the microphone hears that lasts at least 25 ms, so key, button and tap noise
is ignored. Delays run from the input event's timestamp to the processing of the
onset and include microphone input buffering and the speaker-to-microphone distance.
Use a sustained sound with a fast attack and play single notes about a second apart.
No pitches, raw controller payloads or audio assets are recorded.

Hexatone currently exposes the following debug controls.

1. Log-category flags via `localStorage` / `sessionStorage`
2. Dev-server diagnostic traces enabled through the browser console
3. Console globals for reading persisted diagnostics
4. Crash-oriented sequencer commit tracing

## 1. Log Categories

These are controlled by the storage key:

```js
localStorage.setItem("hexatone_debug", "midi");
```

You can enable multiple categories with commas:

```js
localStorage.setItem("hexatone_debug", "midi,MIDImonitoring,osc");
```

Or everything:

```js
localStorage.setItem("hexatone_debug", "all");
```

To clear:

```js
localStorage.removeItem("hexatone_debug");
sessionStorage.removeItem("hexatone_debug");
```

### Available categories

- `audio`
  Sample-synth / `AudioContext` lifecycle logging.

- `controllers`
  Controller-specific lifecycle logging such as Exquis App Mode recovery.

- `lifecycle`
  App lifecycle and service-worker style events.

- `midi`
  WebMIDI access / enable / restore path logging.

- `MIDImonitoring`
  Incoming MIDI event logging from controller inputs.

- `midijitter`
  Input-to-output timing trace logs.

- `osc`
  OSC synth, live hex, and voice-pool transport logging.

- `oscjitter`
  OSC jitter-specific logging.

## 2. Timed Transport Diagnostics

Enable from the dev server browser console.

```js
localStorage.setItem("hexatone_debug_timed_transport", "true");
```


These diagnostics persist structured timing samples into `sessionStorage` under:

```txt
hexatone_timed_transport_diagnostics
```

### Console global

```js
globalThis.__hexatoneTimedTransportDiagnostics;
```

Available methods:

```js
globalThis.__hexatoneTimedTransportDiagnostics?.get();
globalThis.__hexatoneTimedTransportDiagnostics?.getPersisted();
globalThis.__hexatoneTimedTransportDiagnostics?.reset();
```

Copy the complete persisted report as formatted JSON:

```js
copy(
  JSON.stringify(
    globalThis.__hexatoneTimedTransportDiagnostics?.getPersisted(),
    null,
    2,
  ),
);
```

Notes:

- `get()` returns the in-memory summary for the current page session.
- `getPersisted()` flushes pending buffered entries and returns the persisted session snapshot.
- `reset()` clears the current diagnostics buffer and persisted copy.
- While timed playback is running, `ui-commit` and `ui-frame-sample` entries
  sample sequencer commit latency, frame intervals, mounted row counts, scroll
  position, and the cost of taking the measurement.
- `manual-cue-frame` entries aggregate rapid manual cue triggers once per
  animation frame. `queueDepth` is the number of triggers received before that
  frame, `triggerIntervalMs` is their shortest interval, `durationMs` is the
  slowest synchronous playback application, and `frameIntervalMs` is the delay
  from the first trigger to presentation of the frame.
- Live sampling does not traverse the DOM or read row geometry. It reports
  `mountedNodeCount` from the deduplicated, connected row-ref registry and keeps
  `visibleRowCount` null because exact viewport visibility would require live
  geometry reads; absent values are kept as null rather than coerced to zero.
- `runtime-rebuild` entries identify playback runtime-instance changes that
  occur while the transport is running. The summary exposes these under
  `ui` and `runtimeRebuildCount` in the same TimedTransport report.
- Lateness summaries exclude entries without a lateness measurement and expose
  the number of actual measurements as `latenessSampleCount`.
- Healthy UI sampling is capped at once per second; commits of at least 16 ms
  and frame intervals of at least 50 ms are retained immediately.
- Hot-path entries are buffered and written to `sessionStorage` at most once every two seconds.
- Pending entries are also flushed on `pagehide`; a renderer crash may lose at most the newest two-second window.
- When disabled, the persisted snapshot and console global are removed.

## 3. MIDI Restore Diagnostics

Enable from the dev server browser console.

```js
localStorage.setItem("hexatone_debug_midi_restore", "true");
```


These diagnostics persist structured MIDI restore / rebind events into `sessionStorage` under:

```txt
hexatone_midi_restore_diagnostics
```

### Console global

```js
globalThis.__hexatoneMidiRestoreDiagnostics;
```

Available methods:

```js
globalThis.__hexatoneMidiRestoreDiagnostics?.getPersisted();
globalThis.__hexatoneMidiRestoreDiagnostics?.reset();
```

Notes:

- This is intended only for reload / restore / device-rebind tracing.
- The global exists only when explicitly enabled.
- When disabled, stale persisted MIDI-restore data is removed automatically.

## 4. Sequence Runtime Diagnostics

Enable from the dev server browser console.

```js
localStorage.setItem("hexatone_debug_sequence_runtime", "true");
```


These diagnostics persist structured sequencer runtime build timings into `sessionStorage` under:

```txt
hexatone_sequence_runtime_diagnostics
```

### Console global

```js
globalThis.__hexatoneSequenceRuntimeDiagnostics;
```

Available methods:

```js
globalThis.__hexatoneSequenceRuntimeDiagnostics?.getPersisted();
globalThis.__hexatoneSequenceRuntimeDiagnostics?.getRebuildReport();
globalThis.__hexatoneSequenceRuntimeDiagnostics?.reset();
```

Notes:

- This tracks expensive sequencer derivation steps such as event, cue, timeline, and repeat-section building.
- `getRebuildReport()` provides compact changed-dependency counts and playback-token transitions without requiring DevTools objects to be expanded manually.
- Runtime entries are buffered and persisted once per synchronous build burst to avoid synchronous storage churn during playback.
- It also records total runtime build durations, first-frame latency after sequencer edit commits, and first-scroll response timing in the sequencer list.
- It is intended to stay off during normal use.

## Typical examples

Enable MIDI input tracing:

```js
localStorage.setItem("hexatone_debug", "midi,MIDImonitoring");
```

Enable transport timing diagnostics:

```js
localStorage.setItem("hexatone_debug_timed_transport", "true");
```

Read the last persisted timed-transport summary:

```js
globalThis.__hexatoneTimedTransportDiagnostics?.getPersisted();
```

Enable sequencer runtime profiling:

```js
localStorage.setItem("hexatone_debug_sequence_runtime", "true");
```

Enable MIDI restore diagnostics:

```js
localStorage.setItem("hexatone_debug_midi_restore", "true");
```

Read the persisted sequence-runtime summary:

```js
globalThis.__hexatoneSequenceRuntimeDiagnostics?.getPersisted();
```

## 5. Sequencer Crash Diagnostics

Enable from the dev server browser console.

```js
localStorage.setItem("hexatone_debug_sequencer_crash", "true");
```


These diagnostics persist the last few sequencer bar-relative event commits plus
any uncaught browser `error` / `unhandledrejection` that follows into
`sessionStorage` under:

```txt
hexatone_sequencer_crash_diagnostics
```

### Console global

```js
globalThis.__hexatoneSequencerCrashDiagnostics;
```

Available methods:

```js
globalThis.__hexatoneSequencerCrashDiagnostics?.getPersisted();
globalThis.__hexatoneSequencerCrashDiagnostics?.reset();
```

Typical workflow:

```js
localStorage.setItem("hexatone_debug_sequencer_crash", "true");
location.reload();
```

After an `Aw, Snap` or reload, inspect:

```js
globalThis.__hexatoneSequencerCrashDiagnostics?.getPersisted();
```

Copy the complete post-crash report as formatted JSON:

```js
copy(
  JSON.stringify(
    globalThis.__hexatoneSequencerCrashDiagnostics?.getPersisted(),
    null,
    2,
  ),
);
```

Notes:

- This is aimed at sequencer timing edits, especially Bar/Beat/Num/Den commits.
- For note events it records the committed draft fields plus resolved absolute time.
- Entries are buffered and persisted at most once every two seconds, and empty context fields are omitted.
- Uncaught errors and unhandled rejections bypass the buffer and persist immediately.
- If an uncaught runtime error or rejection happens after that, the persisted log should show both the last commit context and the exception details.

## Menus that close by themselves

```js
localStorage.setItem("hexatone_debug", "menus");
```

Open a menu and wait for it to close. The console logs, with milliseconds since
opening: focus moving away (and the stack of any `focus()`/`blur()` call), the
menu or an ancestor being removed or restyled, option changes, scrolling, the
menu moving, window blur/focus/resize, and MIDI port changes. Watching ends on a
choice, after 15 s, or when another menu opens.
