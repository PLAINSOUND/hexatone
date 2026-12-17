# Command Bindings Plan

Date: 2026-06-28
Updated: 2026-09-16 — per-controller CC-forwarding maps and implemented safe defaults
Status: proposed implementation plan

## Aim

Add a unified command-binding system so Hexatone actions can be assigned to:

- keyboard shortcuts
- MIDI note/button triggers
- MIDI CC/button triggers

The user-facing pattern should be:

1. choose a command such as `Sequencer Transport > Next Cue`
2. click `Learn`
3. send a keyboard or MIDI input
4. review the captured binding
5. `Commit` or `Cancel`

This must work without firing the command accidentally while the binding is
being learned.

## Scope

The first command-dispatch slice should target sequencer transport actions.
The expanded plan also establishes a shared MIDI-input policy and a dedicated
BINDINGS tab for commands, continuous parameters and explicit output forwarding.
These are separate implementation stages, not a requirement to build everything
before transport bindings can be used.

Recommended starter commands:

- `sequencer.transport.nextCue`
- `sequencer.transport.previousCue`
- `sequencer.transport.nextSnapshot`
- `sequencer.transport.previousSnapshot`
- `sequencer.transport.playStop`
- `sequencer.transport.reset`
- `sequencer.transport.playFromCurrentCue`
- `sequencer.transport.playFromCurrentSnapshot`

Later command groups may include:

- modulation actions
- octave controls
- sustain / panic
- snapshot capture
- transport seeking
- workspace switching (including IO, Calculator, Manual and Bindings)
- global actions shared across tabs

After the transport slice, add `global.snapshot.capture`, `global.panic`,
`global.sustain.toggle`, `layout.octave.up`, `layout.octave.down`, and
`workspace.switch.<tab>`. Resolve these to existing app actions, retaining their
current playback/stop behaviour and availability rules rather than implementing
alternate tab-specific versions.

## Existing Code To Reuse

Hexatone already has pieces of the required machinery:

- app-level sequencer handlers in [src/app.jsx](../../src/app.jsx)
- keyboard listeners in [src/keyboard/keys.js](../../src/keyboard/keys.js) and
  [src/hooks/use-synth-wiring.js](../../src/hooks/use-synth-wiring.js)
- MIDI control input in
  [src/input/keys-midi-listeners.js](../../src/input/keys-midi-listeners.js)
- a learn/capture pattern for anchor learning in
  [src/keyboard/use-keyboard-actions.js](../../src/keyboard/use-keyboard-actions.js),
  [src/hooks/use-settings-change.js](../../src/hooks/use-settings-change.js), and
  `keys.js`

This feature should generalize that pattern rather than introducing another
isolated learn mechanism.

## Design Rule

Separate:

- what a command is
- how a binding is stored
- how an incoming event is matched
- what runtime callback is invoked

That keeps the UI, persistence, matching, and execution logic cleanly
separated.

## Proposed Architecture

### 1. Command Registry

Create a canonical command registry.

Recommended file:

- `src/commands/registry.js`

Each command entry should include:

- `id`
- `group`
- `label`
- `description`
- `availability(context)` optional

Example:

```js
{
  id: "sequencer.transport.nextCue",
  group: "Sequencer Transport",
  label: "Next Cue",
  description: "Advance the sequencer cue playhead by one cue."
}
```

The registry is the single source of truth for the UI and dispatcher.

### 2. Binding Registry

Create normalized persisted bindings, using a store with create, edit, enable,
disable and delete operations.

Recommended file:

- `src/commands/bindings-store.js`

Early command-only example (illustrates matching fields, not the final storage
schema; the stable-ID record format below supersedes this command-keyed object):

```js
{
  "sequencer.transport.nextCue": [
    {
      type: "keyboard",
      key: "ArrowRight",
      shift: false,
      alt: false,
      ctrl: false,
      meta: false
    },
    {
      type: "midi_cc",
      deviceId: "input-id",
      channel: 1,
      cc: 20,
      valueMode: "edge_rising"
    }
  ]
}
```

Design notes:

- allow multiple bindings per command
- allow both keyboard and MIDI bindings on the same command
- MIDI `deviceId` should be optional so a binding may be global or device-scoped
- first version does not need presets or per-sequence binding banks

### 3. Input Normalization

Create a common normalized event format for matching.

Recommended file:

- `src/commands/matchers.js`

Keyboard normalized event:

```js
{
  family: "keyboard",
  key: "ArrowRight",
  shift: false,
  alt: false,
  ctrl: false,
  meta: false
}
```

MIDI note/button event:

```js
{
  family: "midi_note",
  deviceId: "...",
  channel: 1,
  note: 60,
  velocity: 127
}
```

MIDI CC/button event:

```js
{
  family: "midi_cc",
  deviceId: "...",
  channel: 1,
  cc: 20,
  value: 127
}
```

### 4. Learn Runtime

Create a dedicated binding-learn runtime.

Recommended file:

- `src/commands/learn-runtime.js`

State machine:

- `idle`
- `listening`
- `captured`

Behavior:

- `Learn` starts capture mode
- first qualifying input is normalized and stored as a pending capture
- the matching command does not fire while learning
- user explicitly commits or cancels

This is important because transport commands will otherwise accidentally step
or start playback during learning.

### 5. Dispatcher

Create a command dispatcher that resolves a normalized input event to a command
and invokes the correct app-level handler.

Recommended file:

- `src/commands/dispatcher.js`

`app.jsx` should own the actual command implementations because it already owns
the sequencer transport callbacks and playhead state.

Example handler map:

```js
{
  "sequencer.transport.nextCue": () => onStepSequenceMarker(1),
  "sequencer.transport.previousCue": () => onStepSequenceMarker(-1),
  "sequencer.transport.nextSnapshot": () => onStepSequence(1),
  "sequencer.transport.previousSnapshot": () => onStepSequence(-1),
  "sequencer.transport.playStop": () => { ... },
  "sequencer.transport.reset": () => playSequencePosition(-1, null),
}
```

## UI Plan

Add a list-based binding editor first.

Recommended location: a dedicated `BINDINGS` tab, with groups for commands,
continuous parameters, pedals and explicit forwarding. IO retains port selection
and controller-specific configuration; BINDINGS defines what inputs do.

Each row:

- command label
- current binding text
- `Learn`
- `Clear`

Nice-to-have later:

- group filter
- keyboard-only / MIDI-only filter
- duplicate binding warnings

## MIDI Learn Source

### App-shell and editor integration

Mount `src/commands/tab.jsx` as a top-level workspace in `src/app.jsx`, not as
a Hexatone settings panel. The tab is an editor, not the owner of active bindings:
dispatch, enabled bindings and pending release ownership survive tab changes.
Cancel an unfinished Learn session when leaving its editor; do not leave hidden
capture active. Changing tabs must not implicitly clear committed bindings.

Provide three sections:

1. **Learn:** destination chooser, source scope, Listen, captured-event preview,
   Commit and Cancel. Capture is only a draft until committed.
2. **Bindings:** group/device filters and rows with enabled checkbox, destination,
   source/trigger summary, Edit and Delete. Editing a binding uses a draft;
   Cancel preserves the previous working assignment.
3. **Command Browser:** searchable registered actions, descriptions and reasons
   an action is currently unavailable.

Use `src/commands/app-command-context.js` to expose stable callbacks and current
context to the dispatcher. Use one `availability(context)` convention throughout
the registry; do not mix it with the earlier plan's `enabled(context)` spelling.
Command execution goes through existing transport, snapshot, octave, workspace
and panic handlers. Continuous destinations use registered parameter adapters
with explicit ranges and backend capabilities, never arbitrary settings writes.

Gradually migrate existing hardcoded shortcuts through this same dispatcher.
During migration, each input has one execution owner so a legacy listener and
a new binding cannot both fire. Suppress keyboard auto-repeat for discrete
commands by default; momentary bindings track both keydown and keyup. Reuse
typing guards and preserve physical-key release tracking when modifiers change.
Releases for actions already engaged must still work while a text field is focused.

Browser keyboard events and WebMIDI are the supported input sources. USB or
Bluetooth controllers are supported only when exposed through these interfaces;
do not imply arbitrary HID/Bluetooth capture. An `Any enabled input` source
option is explicit and opt-in, not permission to monitor every enumerated port.

Canonical persisted record example:

```js
{
  version: 1,
  bindings: [{
    id: "binding-uuid",
    enabled: true,
    trigger: {
      family: "midi_cc",
      deviceId: "input-id",
      deviceName: "Controller name", // display/reconnection hint, not unique identity
      channel: 1,
      cc: 20,
      valueMode: "edge_rising"
    },
    destination: {
      type: "command",
      commandId: "sequencer.transport.nextCue"
    },
    consume: true
  }]
}
```

Persist records independently of the tab component. Validate schema/version,
message ranges and destination IDs on load; retain unknown/unavailable bindings
as disabled records with an explanation rather than executing an unsafe fallback.
Import/export and per-sequence banks remain later extensions.

The existing performance-input integration point is
[src/input/keys-midi-listeners.js](../../src/input/keys-midi-listeners.js),
because it already centralizes incoming control data.

For bindings from additional devices, introduce an app-owned input router with
one subscription per enabled source. Binding input must work without a Keys
canvas instance and must not duplicate the performance listener's dispatch.
Additional sources are explicitly enabled; do not subscribe to every port by
default, particularly virtual ports used for Hexatone output.

The first version should capture:

- MIDI `noteon`
- MIDI `controlchange`
- possibly `programchange` later

Recommended first rule:

- note/button bindings trigger on `noteon`
- CC bindings trigger on a rising edge or value transition above a threshold

This avoids repeated command firing from continuous CC streams.

## Keyboard Learn Source

Use a single top-level listener, not scattered component listeners.

The listener must ignore:

- text inputs
- textareas
- contenteditable areas
- browser-reserved modified shortcuts where appropriate

This should follow the same guard style already used for existing keyboard
shortcuts.

## Persistence

Bindings should be user-persistent and not tied to a tuning preset by default.

Recommended persistence target:

- the existing user/settings persistence layer

Suggested registry key:

- `command_bindings`

The first version does not need:

- sequence-specific binding banks
- controller-specific preset overlays
- import/export UI

Those can be layered later if the base registry is clean.

## Conflict Policy

First version should be simple:

- allow duplicate bindings
- on capture, warn if the binding is already used elsewhere
- let the user decide whether to replace or keep both

This is better than silently stealing bindings.

## Execution Policy

Important rule:

- matching a binding should dispatch a command
- commands should not be encoded directly into the low-level MIDI/keyboard input
  handlers

That way timed transport, manual transport, and future controllers all share
the same command surface.

## Recommended First Slice

### Step 1

Create:

- `src/commands/registry.js`
- `src/commands/bindings-store.js`
- `src/commands/matchers.js`
- `src/commands/learn-runtime.js`

### Step 2

Wire sequencer transport commands only in `app.jsx`.

### Step 3

Add keyboard binding support.

### Step 4

Add MIDI note and MIDI CC binding support.

### Step 5

Add list-based UI with `Learn`, `Commit`, `Cancel`, `Clear`.

## Risks

- accidental command execution during learn mode
- continuous CC spam if edge detection is not normalized
- scattered shortcut logic if dispatcher ownership is unclear
- binding drift if command ids are not treated as stable API

## Success Criteria

The feature is successful when:

- a user can bind `Next Cue` to a key or MIDI button
- learning does not trigger the command while listening
- bindings survive reload
- the same command can be triggered by either keyboard or MIDI
- the system can be extended to future commands without redesign

## Performance Input and Forwarding Policy

### Motivation and current status

The Continuum/Eagan Matrix investigation exposed a feedback risk: engine-state
reports received from UM-ONE were forwarded to an output routed back to the same
instrument. A message being a valid MIDI CC does not make it a performance input
or justify forwarding it.

The implemented Continuum-specific policy admits CC1, 2, 3, 4, 7, 11 and 74;
CC87 is consumed for MPE+ decoding. The assigned Raster/Bend pedal is learned
and consumed locally, without forwarding. Other CCs are excluded from normal
handling and cached-state replay. This applies to detected and explicitly
selected Continuums, not to UM-ONE ports indiscriminately.

The global automatic-forwarding filter now admits only CC1, 2, 3, 4, 7, 11,
64, 66, 67 and 74. It also filters controller-state caching/replay, including
backend replay of older state. Channel-mode messages such as CC126 (Mono On /
Poly Off) cannot pass automatically. Hexatone-generated tuning configuration,
PANIC and profile-specific MPE+ decoding remain separate. The broader bindings
and internal-action policy below remains proposed.
Exquis currently has a learnable Sustain assignment (default CC33); its temporary
Mod/Timbre assignment was removed. Ordinary CC1 and finger CC74 remain separate
inputs, although they currently share the built-in sample filter destination.

### Per-controller CC-forwarding map (KEYBINDINGS/BINDINGS work)

Provide a user-editable forwarding map for each controller/source profile, rather
than one global switch. Show CC number, standard name, forwarding checkbox and
destination/channel scope. Users can enable or disable individual controls;
disabling forwarding must not disable learning or an independently assigned
internal Hexatone action.

- On a new generic profile, check the currently allowed controls by default:
  **CC1, 2, 3, 4, 7, 11, 64, 66, 67 and 74**. All others start unchecked.
  CC3 is retained for compatibility as an assignable control, not given an
  invented standard function.
- Provide **Reset to controller defaults**, preserving profile exceptions:
  Continuum pedals and engine telemetry remain excluded; CC87 remains dedicated
  to MPE+ decoding. Display locally consumed/protocol-reserved controls clearly.
- Exquis sustain is mapped from the learned source CC (default CC33) to CC64
  before applying the forwarding map. Show both source and effective control;
  do not forward a second raw CC33 copy. Local sustain remains independent.
- Existing destination rules still apply: a checked CC74 does not introduce
  channel-wide timbre forwarding to MTS. State exactly which outputs accept it.
- Put channel-mode commands (CC124–127), bank selection and other configuration
  controls in an advanced, explicitly confirmed section. Never enable them on
  import, discovery or reset. RPN/NRPN requires a structured binding, not isolated
  constituent CC checkboxes that could corrupt configuration protocols.
- Persist maps per controller/source independently of tuning and sequence files,
  using the binding store and safe device-identity matching described below.
  A map change applies to live forwarding and cached-state replay together;
  disabling a control invalidates its forwarded cache. Release owned pedal state
  safely before disabling or rerouting an engaged pedal.
- Compile the map when edited; forwarding must remain a constant-time lookup
  without storage writes, UI redraws or synth rebuilds per incoming event.

Acceptance tests: generic checked defaults, independent controller profiles,
save/reload, Exquis remapping, Continuum exceptions, blocked mode-message replay,
destination-specific CC74 handling, and disabling/rerouting a held pedal safely.

### Three independent decisions

For each incoming message, distinguish:

1. **Receive/decode:** recognise the controller protocol and retain source,
   channel, timing and resolution.
2. **Act internally:** update a Hexatone command or performance parameter.
3. **Send externally:** emit an explicitly defined output action, or forward an
   explicitly permitted message to selected destinations.

An internal action must not implicitly echo the original message. A synth backend
may generate MIDI/OSC as the implementation of that action; this is distinct from
raw forwarding and must not result in a second copy of the same control.

### Recommended default inputs

| Message | Intended default |
|---|---|
| Note On/Off, attack/release velocity | Normal tuning, articulation and voice lifecycle |
| Pitch Bend | Selected input mode, channel scope and bend range |
| Channel/polyphonic pressure | Selected pressure mapping |
| CC74 | Per-note timbre for MPE; explicit zone/channel mapping otherwise |
| CC1 | Zone-wide modulation, respecting sequence-timbre preferences |
| CC11 | Performance expression |
| CC7 | Performance-volume multiplier, separate from saved IO volume |
| CC2, CC3, CC4 | Recognised candidates for breath/assignable/foot control; explicit destination, not universal raw forwarding |
| CC64 | Sustain with controller-profile ownership |
| CC66 | Sostenuto: valid pedal option, but full internal semantics must be implemented before advertised |
| CC67 | Soft pedal: valid pedal option; effect depends on the instrument/backend |
| MPE+ and other controller extensions | Profile-specific decoding, never unrestricted raw forwarding |

Preserve existing working mappings through explicit compatibility profiles during
migration. Recognition alone does not imply that every backend implements a CC.
Label unsupported internal destinations rather than silently claiming an effect.

Unassigned CCs, bank/program changes, clock and transport messages are ignored by
default. External clock/transport requires explicit enablement. SysEx, RPN/NRPN
and controller configuration remain in their dedicated protocol handlers; generic
Learn must not break a multi-message protocol by capturing one constituent byte.
Handle supported reset/all-notes-off requests as scoped internal release actions,
not blindly echoed packets. Global PANIC remains a separate deliberate command.

### Pedals: choose who owns the behaviour

Sustain, sostenuto and soft pedal are useful forwarding options, but should not
be treated as interchangeable with internal pedal actions.

- **Hexatone-owned sustain:** Hexatone retains voices and emits their releases
  when the pedal lifts. Do not also sustain the same destination through raw CC64.
- **Receiver-owned sustain:** forward CC64 to the selected capable destination;
  deliver note-offs normally so its synth owns the sustain behaviour.
- **Sostenuto:** internal ownership captures only voices held at engagement;
  receiver ownership forwards CC66. These require distinct lifecycle tests.
- **Soft pedal:** bind to an implemented internal sound parameter or forward CC67
  to a synth that supports it. Do not assume a universal volume or filter effect.
- **Continuum:** its own sustain/sostenuto can delay outgoing Note Off already.
  Preserve this profile exception; do not add a second sustain stage by default.
- **Raster/Bend pedal:** local-only, default CC67, with CC68 another user-preferred
  choice. The user's hardware assignment must avoid unintended engine actions.
  Other channel-1 controls can be learned for local commands without being echoed;
  learning does not undo whatever the hardware itself does with that control.

For mixed destinations, ownership must be resolved per route; do not offer a
receiver-owned mode until the note-release path supports that separation.
Pedal release, source disconnection, binding removal and switching assignments
while held must release owned state safely. Track voice identity rather than
deduplicating repeated notes by pitch or canvas coordinate.

### Binding model extensions

#### Control calibration

Add per-controller, per-binding calibration for continuous controls: learned or
editable input minimum/maximum, endpoint dead zones, inversion and output range.
Show raw and calibrated values with a Reset option. Validate that minimum is
below maximum; clamp and quantise to the destination's legal range (7-bit MIDI
CC is 0–127, never 128). Persist calibration with the binding/profile.

Apply calibration before soft pickup, curves and destination routing so pickup
compares values in the same effective range. Re-arm pickup when calibration
changes; do not produce an abrupt output jump merely from editing calibration.
Keep Learn/diagnostic access to the original raw values.

Immediate compatibility case: Lumatone CC4 pedals may not cover the full range.
The temporary implementation clamps raw values at/below 18 to 0 and at/above
125 to 127, linearly scaling between them before timbre pickup or CC4 forwarding.
Replace these fixed endpoints with editable calibration when bindings ship;
do not apply this hardware-specific correction to other controllers or CC1.

Extend the earlier command-only schema with stable binding IDs and destination
types: `command`, `parameter`, and `forward`. Each entry specifies:

- source port (or explicitly selected source group), channel and message type;
- CC/note identifier and optional edge/threshold rules;
- destination command, parameter, or explicit output port/channel/CC;
- continuous, momentary, toggle or relative-encoder interpretation;
- range, inversion, curve and optional soft takeover;
- enabled state and whether the matched input is consumed;
- pedal ownership where applicable.

Permit deliberate fan-out, but require confirmation for overlapping actions.
In particular, warn when one input both operates an internal pedal and forwards
that pedal to the same destination. No silent double execution. The earlier
duplicate-binding policy remains appropriate for unrelated command targets,
not for conflicting voice-lifecycle ownership.

Bindings may listen to a controller other than the main playing surface. Resolve
saved device identities carefully after reconnect or browser changes; ambiguous
matches stay disabled until confirmed. Never silently substitute an output loopback
port. Keep bindings user-local and independent of tuning/sequence files by default.

### Matching order and runtime cost

1. Decode controller protocol and discard known telemetry.
2. Capture qualifying Learn input without executing or forwarding that input;
   continue necessary releases for already-held notes/pedals.
3. Match explicit bindings and consume locally reserved controller commands.
4. Apply unconsumed default performance actions from the active profile.
5. Emit only the resulting backend actions and explicit forwarding routes.

Compile matching tables when bindings change; index by source/channel/message.
No UI state update, storage write, full binding scan or synth reconstruction for
every event. Preserve event timestamps and high-resolution expression. Throttle
only visual diagnostics, never musical triggers or releases.

Cache only approved semantic performance state, scoped to source and destination.
Apply the same policy to live messages and state restoration. Revalidate old
cached values after profile/binding changes; do not replay engine reports or
one-shot commands when changing sounds or outputs.

### Diagnostics, rollout and acceptance

Provide an opt-in, bounded monitor showing source, message and disposition:
`decoded`, `handled`, `bound`, `forwarded`, or `ignored`, with a reason. Keep it
off the normal performance hot path. It should reveal why a fader has no effect
without requiring unrestricted MIDI Thru as a workaround.

Recommended rollout:

1. Retain the Continuum filter and document current controller exceptions.
2. Introduce shared policy evaluation for live input and state restoration,
   preserving existing behaviour through explicit migration defaults.
3. Build the original transport-command slice and app-owned multi-source router.
4. Add continuous parameters and pedal ownership with backend capability checks.
5. Add explicit advanced forwarding and conflict diagnostics.

Test at least: Continuum feedback traffic; ordinary CC1/74 and MPE+ expression;
pedal repeats and release on disconnect; sostenuto held-note capture; no duplicate
internal/forwarded pedal action; no engine CCs in state replay; unrelated controller
profiles unchanged; Learn cancellation and release safety; multi-port bindings
without a canvas; rapid cue triggering without playback churn.
