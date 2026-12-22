# Plainsound Hexatone

[PLAY PLAINSOUND HEXATONE](https://hexatone.plainsound.org)

[Try the development preview](https://plainsound.github.io/hexatone)

[User Manual](./usermanual.md)

[Developer Quickstart](./DEVELOPER_QUICKSTART.md)

[App Context and Transition Map](./docs/app-context.md)

<!-- BEGIN GENERATED CREDITS: edit src/credits-content.js -->

Design by [Siemen Terpstra](http://siementerpstra.com/) based on [Erv Wilson's microtonal keyboard designs](https://www.anaphoria.com/wilsonkeyboard.html) (1967-), inspired by [R.H.M. Bosanquet](https://en.wikipedia.org/wiki/Robert_Holford_Macdowall_Bosanquet)'s [Generalised Keyboard](https://en.wikipedia.org/wiki/Generalized_keyboard) (1873) and Ivo Salzinger's *Tastatura Nova Perfecta* (1721).

Initial development by James Fenn with additions and modifications from [Brandon Lewis](http://brandlew.com/), [Bo Constantinsen](http://whatmusicreallyis.com/), [Chengu Wang](https://sites.google.com/site/wangchengu/), [Ashton Snelgrove](https://ashton.snelgrove.science). Sampling credits to Scott Thompson, Tim Kahn, Carlos Vaquero, Dr. Ozan Yarman, Lars Palo, and Soni Musicae. Thanks to the open-source communities behind [SuperCollider](https://supercollider.github.io/), [SuperSonic](https://github.com/samaaron/supersonic), and [FluidSynth](https://www.fluidsynth.org/) for the audio engines used in Hexatone.

Current version 3.3.5 (17 December 2026) made by [Marc Sabat](https://www.plainsound.org), released under [GPL-3.0](https://www.gnu.org/licenses/gpl-3.0.en.html). Open source code at [github.com/PLAINSOUND/hexatone](https://github.com/PLAINSOUND/hexatone). Join the community on [discord](https://discord.gg/NGVTmDFPtf).

The text font with embedded HEJI accidentals (Plainsound Sans) is designed by Thomas Nicholson. Unicode data for copying/pasting may be found at [w3c-cg.github.io/smufl/latest/tables](https://w3c-cg.github.io/smufl/latest/tables/extended-helmholtz-ellis-accidentals-just-intonation.html).

**Support our open access content with a [donation](https://ko-fi.com/plainsound).**<br>
cc 2026 [PLAINSOUND MUSIC EDITION](https://www.plainsound.org)

<!-- END GENERATED CREDITS -->

## Current State

Hexatone **3.3.4** is the stable release dated 11 December 2026. The [dev build](https://plainsound.github.io/hexatone) provides the latest development version.

The seven sidebar tabs, in order, are **HEXATONE** (tuning and layout), **SEQUENCER** (capture, edit, and play sequences), **SOUNDS** (instruments and sound presets), **MIDI** (controllers and external routing), **BIND** (keyboard and MIDI assignments), **CALC** (HEJI pitch calculations), and **MANUAL**. SOUNDS and MIDI also show the transport when a sequence is loaded.

Features include:

- isomorphic hexagonal layout
- rational / just intonation with automatic HEJI notation
- HEJI spelling controls with editable notation reference, ratio / cents offset, spelling frequency, and scale-degree-0 frequency
- a HEJI entry palette for building and copying exact spellings up to 47-limit
- built-in tunings, Scala import/export, and user presets
- built-in and user sequence libraries with save, load, export and an optional default sound embedded in each sequence
- user libraries of tunings, sequences, sounds and keybinding sets, with import, export and one-file workspace export and import
- scale degree filters saved with each tuning, shown as Lumatone key colours or used as a Continuum raster
- scale editing, including note names and colours
- live retuning of scale degrees and reference frequency
- rationalisation and modulation
- MPE-aware MIDI input with automatic mapping of 2D controller geometries
- MIDI Output (MTS, MPE, and monophonic single-channel MIDI with optional portamento)
- snapshots for comparing chords and tunings
- a Sequencer tab for editing snapshots into cue-based event sequences with bars, tempo markers, repeats, manual arpeggiation, and timed playback
- editable HEJI and Scala note pitches in the sequencer, resolved through each snapshot's stored notation and reference frame
- an independent HEJI Calculator with spelling, octave, ratio/cents input, frequency, nearest MIDI note and nearby rational pitches
- sound and MIDI adjustments while playing from a controller or running a sequence
- computer-keyboard playing and sustain retained while using non-typing SOUNDS, MIDI, and Scale Settings controls
- Lumatone wheel/pedal timbre selection with soft pickup, sequencer timbre shaping, and optional Eagan Matrix Brightness / Tilt EQ control

PLAINSOUND HEXATONE can be used entirely in the browser:

- input with mouse / touch / computer keyboard
- output using polyphonic DSF synthesis, built-in samples, the FluidSynth SoundFont player, and SuperCollider sounds through SuperSonic
- SUSTAIN, OCT, MOD controls
- retuning and scale editing using drag and drop
- scale rationalisation to user chosen parameters
- snapshots
- bar-, snapshot-, and cue-based sequence editing and playback
- manual snapshot and cue navigation alongside timed sequence playback
- repeat-aware playback with start- and end-repeat markers

Hexatone also supports:

- WebMIDI with optional SysEx
- MIDI Input mapped either to the chosen hex layout or to nearest scale degree
- controller recognition and geometry-aware mapping
- LED feedback on supported controllers
- MTS and MPE output routings
- OSC -> SuperCollider output through a local bridge in a cloned repo
- Experimental browser-local SuperSonic + DFM1 in **Built-in scsynth**, sharing layer controls with the external OSC backend

The **SOUNDS** tab provides four independently enabled engines: **DSF Synthesis**, **Samples**, the **SoundFont Player**, and **scsynth**. Choose **Default**, **Reed Organ**, **Hammond**, **Baroque Organ**, **Harpsichord**, or **Test Tone**, then adjust and save your own sound. An asterisk marks unsaved edits; ⟳ reloads the selected sound. Toggling an engine off and on preserves its working settings.

DSF offers volume and timbre envelopes, harmonic partials, ISO-226 compensation, and expressive velocity/pressure controls. FluidSynth loads the supplied SoundFonts or local `.sf2` / `.sf3` files, with browser storage for reuse. Baroque Organ prefers the full Organ bank on desktop and the smaller Principal bank on phones and tablets. The scsynth section layers Pluck, Saw, Reed, Buzz, and Formant through browser-local **SuperSonic** or a local **OSC bridge**.

In **Load SoundFonts**, preload the banks you plan to play. Both SoundFont menus use the same status labels. **(loaded)** means ready in player memory, and **(available)** means a browser copy can be loaded. A sound preset can select its bank automatically. Resident banks support live switching. A cold load can wait for held notes to release, and the latest sound selection takes precedence. The shared **Change patches immediately and rearticulate** preference controls whether held notes finish with their original sound or retrigger when the new sound is ready.

The **MIDI** tab contains controller settings and external output routing. Haken Continuum's incoming MPE bend range follows the editable MIDI Input setting, including 0 for no bending. Sound and MIDI restoration can be controlled separately.

To bind a control, right-click or Option-click a sound fader, engine checkbox, or the User Sounds menu. Choose **Listen for keybinding…** or the desired menu action, move a MIDI control or press a key, then confirm the mapping. Bound controls turn green. In **BIND**, edit assignments, save named controller setups, and import or export them as JSON. For the built-in playing shortcuts, see [Keyboard Bindings](./Keyboard%20Bindings.md).

Hexatone is a live performance and composition companion to [Scale Workshop](https://scaleworkshop.plainsound.org).

See also [usermanual.md](./usermanual.md).  
For local setup and development commands, see [DEVELOPER_QUICKSTART.md](./DEVELOPER_QUICKSTART.md).

## Isomorphic Keyboards

[Wikipedia](https://en.wikipedia.org/wiki/Isomorphic_keyboard)

[The Music Notation Project Wiki](http://musicnotation.org/wiki/instruments/isomorphic-instruments/)

[AltKeyboards](http://www.altkeyboards.com/instruments/isomorphic-keyboards)

## Version history

### 3.3.5 _(17 December 2026, dev)_

- Workspace files: `Export Workspace` and `Import Workspace`, in `Export & Reload Options` (formerly Restore on Reload), save and open all four user libraries (tunings, sequences, sounds, keybinding sets) with the item open in each. Export can first save unsaved work in each tab. Import shows a preview and lets you add to, replace or skip each library, keeps keybindings pointing at renamed tunings and sounds, and can open the file's selected items. Each tab's `Open File(s)` also reads its own library from a workspace file.
- The four libraries now import and export the same way. Import adds and never overwrites (a taken or built-in name becomes `Name 2`), skips unreadable files and names them in a report. `Export` asks `Save first?` when there are unsaved changes, and `Export All` writes a whole library.
- Each user library can be sorted A–Z or kept in a custom order (↑ ↓ beside the menu); Next/Previous keybindings and exports follow the menu order.
- Scale Degree Filters, above the scale table, edit the tuning's filters and choose one active filter for all controllers. The Lumatone and Continuum panels choose from the same filters and decide whether to apply them; `All Keys Dark`, `Include Degree 0` and the raster options stay per controller. `Auto-Generate from Snapshots` and `Select with Snapshot` are global. Earlier settings carry over.
- The HEJI Anchor appears in Scale Settings only while Key Labels are set to HEJI.
- Scala imports take their name from the first comment line only when it names a .scl or .ascl file; otherwise from the file name.
- Fixed a built-in sound showing as edited before a SoundFont was loaded.
- Even row spacing in the library fieldsets and in Copy & Insert.
- Shared tuning URLs now include the short description, modulation library, Exquis layout steps and controller-specific anchors.
- Opening a URL with unrelated query parameters now restores saved settings normally. Editing a tuning preserves those parameters.
- LinnStrument: the Control Port stays visible in Bypass, with the User Firmware Mode status (active or disabled) right below it. The Sequential row follows Input Mode. In Bypass, `Channel Allocation` sits in the MPE section and decides MPE: Channel Per Note (the default, 48-semitone range with a custom 1600-cent interval) turns it on, Single Channel and Channel Per Row turn it off. Its channel and bend fields appear right below. `X Spike Reduction` now also filters the ordinary pitch bend outside User Firmware (off by default).
- LinnStrument User Firmware: a new note waits up to 15 ms for the pad's first X position, so Follow Scale and Geometry Row glides start on pitch instead of scooping.
- MIDI In has its own MPE Manager channel (1, 16 or Off), separate from MIDI Out. LinnStrument defaults to Manager Off with channels 1–16.
- BIND: Listen no longer learns a release, a duplicate assignment runs once, and held bindings end on disconnect, PANIC and focus loss. MIDI notes trigger commands at any velocity.
- MIDI fader fine adjustment now uses Ctrl instead of Shift, and picks up values changed elsewhere.
- Generic MIDI Keyboard: `Channel Pressure → Most Recent Note` sends channel pressure only to the newest note (built-in sounds and MIDI outputs), so replaying a note revoices a chord. New notes start at the held pressure; a note exposed by a release fades to it over `Pressure Fade`. It never applies to MPE input.
- Pitch bend and wheel settings (Pitch Bending Interval, MPE Pitch Bend Range, MPE member and manager channels, Most Recent Note, handoff portamento, Pitch Wheel Range) are remembered per controller and mode. MPE Pitch Bend Range 0 now means no bend on every MPE controller. With MPE input, bends follow MPE Pitch Bend Range unless `Custom Pitch Bending Interval` is ticked; a controller with an interval saved before this change starts with it ticked. Changing wheel routing, range or LinnStrument allocation while playing no longer leaves notes bent, and the hidden legacy wheel modes are retired.
- MIDI output: real-time MTS no longer drops notes above MIDI 119 by ten octaves, sends one attack when a note is bent before it starts, never re-attacks during a bend, a stolen voice can no longer retune its replacement, and the standard pitch wheel no longer bends MIDI Out MTS notes twice (raw bend and retuning). MPE output plays, announces and panics exactly the zone the MIDI tab shows, including after a Manager Channel change; Manager `None` sends no zone-wide messages instead of using an invalid channel, and a Haken input no longer changes the MPE output's Message Style or ranges. MPE voice stealing and carrier changes no longer release a scheduled attack before it sounds. Live MPE attacks now follow the MIDI timing offset, and a held bend reaches the channel before the attack. With `Most Recent Note`, the pitch wheel now bends MPE output notes (it was ignored when MPE was the only output), and LinnStrument User Firmware slides and MPE pre-bends reach MPE output too. MTS bulk maps: a chord sends one dynamic map instead of one per note, no map is sent after an output is turned off, and a static map carrier retuned by the sequencer PITCH is restored with its next attack. A disconnected or failing MIDI port no longer stops the other outputs from playing, releasing or panicking, and its voices are still freed. Monophonic output at PB Range 0 centres a bend left by its previous setting, and an MTS or MPE output deselected while it loads no longer sends its setup messages. MTS voice stealing and retuning respect scheduled attacks: a stolen carrier is released after its attack and the new note follows, a note stolen before it starts never sounds, and a large retune before the onset changes its tuning instead of restarting it. Rebuilding or adding an output while the wheel is moved no longer bends MTS twice (interval wheel, FluidSynth mirror) or adds a raw bend under Most Recent Note. When MPE steals a voice whose attack is still scheduled, the new note's pitch bend and attack wait for the stolen note's release, and MTS, MPE and Mono finish every release, panic and shutdown step even if one MIDI send fails. The pitch wheel now bends MPE output notes on their own member channels at the Pitch Wheel Range (or interval), like the built-in sounds, instead of a manager-channel bend that some receivers ignore. A new MPE note on a channel whose release is still scheduled waits for that release, MTS tuning for a scheduled note always arrives before its attack, a dynamic bulk map replacing a stolen carrier waits for that carrier's release, and MPE panic sends every message even if one fails. Turning MIDI off no longer leaves MTS or Mono notes hanging when their release was scheduled for later.
- Faster sound and tuning navigation. Knob sweeps through instruments and SoundFont programs settle on the last choice without overriding a newer menu pick or sound recall, and fader displays redraw once per frame.

### 3.3.4 _(11 December 2026)_

- Timing faders for each built-in engine, below its switch, line up attacks when engines are layered (−50 to +50 ms in 0.1 ms steps). They are saved with User Sounds; external MIDI outputs have their own Timing fader in MIDI Output.
- Faster start: built-in tunings, the MPE, MTS, OSC and monophonic outputs, and Web MIDI now load only when needed. The main download is about a fifth smaller.
- Live MIDI input reads each port's messages directly, with less work per message. Audio Diagnostics (development builds) report MIDI input rates and handler times.
- The audio banner asks you to tap anywhere when audio has not started or has stopped; if an engine fails to start, it offers Retry and Report.
- On laptops, Default, Baroque Organ and Harpsichord prefer the full SoundFont, which has more presets; phones prefer the smaller banks. Each falls back to the other.
- Load SoundFonts offers Download to Device for every hosted bank. The SoundFont memory budget is fixed per device, and Unload All and Remove All act on every bank.
- If a sound needs a SoundFont this browser doesn’t have, a notice offers Load SoundFonts or Don’t use FluidSynth.
- Fixed restored tunings showing as edited after a reload when a MIDI controller connected after the tuning was restored.

### 3.3.3 _(9 December 2026)_

- SuperSonic updated to 0.105 with DFM1. Buzz and Formant retrigger is now sequenced without SuperCollider local-bus feedback, so held notes keep repeating in SuperSonic 0.105 and in native SuperCollider.
- Fixed growing audio delay in Safari on macOS and iOS after loading a SoundFont. Banks now load while audio is briefly paused, so no engine is left playing late.
- SuperSonic is ready to play about half a second sooner after it starts. Other engines start on the audio system's own signals instead of fixed waits.
- Lighter audio processing for DSF, FluidSynth and sampled instruments, and notes start before the pressed key is redrawn.
- Audio Diagnostics (development builds) add stall and microphone round-trip tests, SoundFont load timings, and per-note and engine start details in saved reports.

### 3.3.2 _(7 December 2026)_

- Added DSF Expression Modes: Bypass, Envelopes, Pressure, and Handoff. Pressure shapes volume response and timbre with aftertouch; Handoff transfers volume control from the envelope to pressure. Shared controls stay aligned across modes.
- Buzz and Formant now keep their usual first envelope when **Retrigger while held** is enabled. The second articulation follows sooner, and later repeats gradually reach the full held envelope. Switching the option during a note preserves the current attack.
- Sampled instruments have adjustable attack and release.
- New Default sound and updated built-in sounds. Release velocity also shapes the release when pressure controls volume.
- When a SoundFont exceeds FluidSynth's memory allotment, Hexatone offers to increase it or to extract a single preset.
- Manual: touchscreen gesture settings for Windows.

### 3.3.1 _(3 December 2026)_

- Fixed an off-pitch attack when a non-MPE controller’s pitch wheel was held off-centre with Bypass Bend enabled. New notes now start at the tuned pitch in most-recent-note mode.

### 3.3.0 _(3 December 2026)_

- Assign MIDI and keyboard controls directly from the sidebar and save or recall mappings in BIND. Controller presets include Exquis and Novation Launch Control XL 3.
- Preload SoundFonts for live patch changes, restore available banks across sessions, and choose whether sustained notes keep their original sound or rearticulate.
- Manual sequencer cues coordinate the four built-in sound engines. Master volume and mute can also be mapped to a controller.
- The external SuperCollider OSC bridge defaults to a secure local WebSocket for Safari and other browsers.

### 3.3 RC6 _(27 November 2026)_

- separate SOUNDS and MIDI tabs, with named sound presets, save/copy/import/export, dirty indicators, and recall
- expanded DSF synthesis with independent volume and timbre ADSRs, partial count, ISO-226 compensation, and expression amounts
- cached SoundFont recall, preserved working settings across output toggles, and smaller-bank preference for mobile Baroque Organ
- computer-keyboard playing and sustain continue during non-typing sound, MIDI, and TuneCell edits
- tuning-specific Exquis layouts with a separate controller layout override
- corrected FluidSynth pitch-bend scaling and Haken Continuum's editable incoming range, including zero
- consolidated sound capture and loading, safer asynchronous state handling, and streamlined documentation

### 3.3 RC5 _(27 October 2026)_

- Snap playback highlights matching visible hexes, retaining legato and overlapping notes
- FluidSynth pressure and Expression Y attenuation smoothing, with 0–500 ms controls and a shared minimum time
- SuperSonic updated to 0.99 with DFM1 and queue-refusal diagnostics
- Exquis App Mode octave, bend-bypass, sustain, and last-played-key anchor buttons, with restored lighting on resume
- bend bypass tracks expression and glides between bent and unbent pitches; Exquis non-MPE input ignores pitch bend
- Lumatone automatic sending initialises the full layout and colours, including on return from 2D bypass
- corrected snapshot range deletion, palette following, and octave annotations in snapped note names
- compact MIDI Output controls and Continuum minimum note duration up to 200 ms

### 3.3 RC4 _(8 October 2026)_

- refined audio startup and recovery feedback, warm backend switching, and SoundFont offline storage
- always-open sequence playback rows and next-frame manual-trigger feedback simplify playback following

### 3.3 RC3 _(17 September 2026)_

- built-in audio sections now precede MIDI setup and routing in I/O, with a FluidSynth SoundFont player and experimental browser-local SuperSonic layers
- SoundFont loading distinguishes downloads from stored-copy loading, remembers bank-specific presets, and offers file saving and browser offline storage
- independent Monophonic Single-Channel MIDI output with last-note priority, automatic carrier selection, and optional pitch/timbre/pressure portamento
- Portamento Time spans 0–500 ms; output faders share consistent readout widths and alignment
- phone preset hex sizing uses display dimensions, preserving normal sizes in split laptop windows

### 3.3 RC2 _(30 August 2026)_

Hexatone 3.3 RC2 expands the Sequencer, adds I/O and CALCULATOR workspaces, and refines notation, editing and live performance. September development focuses on reducing repeated computation and improving responsiveness on slower computers.

**IO and sound design**

- sound selection, MIDI connections and output routing are available in a dedicated I/O tab
- timed sequences continue playing while switching to IO to adjust sounds and routing
- outputs can be enabled or disabled during playback; a newly selected sampled instrument takes over once loaded
- Snapshots and Modulation History palettes remain accessible in the other applicable workspaces
- selected built-in timbres use pitch-tracking mod-wheel filters for a more consistent response across registers
- `Restore SOUND settings on reload` and `Restore MIDI settings on reload` independently control sound and MIDI restoration, separately from tuning/sequence restoration; MIDI permissions and available ports still determine which connections can be restored
- a shared audio popup offers Enable Audio or Restore Audio when needed, with diagnostic report export

**Timbre controllers**

- Lumatone input offers `Mod Wheel → Timbre` (CC1, on by default) and `Foot Controller → Timbre` (CC4, off by default)
- with both selected, soft pickup lets the inactive controller take over when it reaches or crosses the current timbre value, avoiding an abrupt jump
- Lumatone CC4 is calibrated to its usable pedal range: input 18 and below maps to 0, input 125 and above maps to 127, with linear scaling between them; calibration precedes pickup and applies to CC4 forwarding as well
- `Sequencer Timbre Control` is enabled by default and follows the selected timbre source; disable it to retain recorded sequence timbre unchanged
- the Eagan Matrix option is now named `Pedal/Wheel → Brightness + Tilt EQ`; it follows Lumatone's selected sources and pickup, sending CC13 and CC83 and updating both displayed faders
- other controllers retain their existing CC1 timbre path; general user-defined bindings and calibration remain planned, not yet available

**HEJI Calculator**

- a separate calculation workspace starts from the loaded tuning's reference information and can be edited independently
- linked reference, 1/1 and spelling frequencies update together
- enter a HEJI spelling with octave or a Scala ratio/cents pitch relative to an offset from the notation anchor
- calculated data includes ratios and cents relative to the offset, HEJI anchor, reference and 1/1, plus frequency and nearest MIDI note
- enharmonic MIDI spellings and tuning deviations are individually selectable for copying
- optional octave normalisation and spelling/deviation display controls
- nearby rational pitches relative to `Offset`, with configurable search limits and ordering by cents deviation, harmonic radius from Offset (including powers of 2) or odd radius from Offset (ignoring powers of 2)

The Sequencer supports editable snapshots, cues, bars, tempo changes, and repeat markers in a unified event list. Captured snapshots can be expanded into individual note events whose snapshot membership, position offset, MIDI¢, Hz, displayed name, bar-relative position, and expression data can be edited directly. Bars and time signatures may be placed between snapshots,
tempo markers support immediate and gradual changes, and repeat markers can loop between sequence positions.

The `PLAY FROM` transport can locate a start position by bar, snapshot, or cue, and `Auto-Scroll` keeps the event list aligned with the playhead. Sequences may be explored by triggering snapshots or cues manually, stepping through them in sequence, or by using `TIMED PLAYBACK`. Manual snapshot triggering and stepping support arpeggiation with adjustable spread, timing, and decay. Snapshot and cue triggering offer a `Legato` option to sustain common tones. `TIMED PLAYBACK` also provides live controls for `SPEED` scaling and `PITCH` transposition.

User sequences can be named, saved, reopened, exported, and continued later, with their musical material and structural settings preserved. The event list supports range-based copying and insertion, while its compact and virtualized layout keeps long sequences practical on desktop and mobile displays.

The HEJI workspace has also been expanded significantly. Spelling is now tied to an explicit reference model based on `Notation (Spelling)`, `Ratio/Cents from 1/1`, `Spelling Frequency`, and the frequency of scale degree `0`. The HEJI palette can construct tempered or exact spellings, calculate cents deviations automatically for exact HEJI accidentals, and copy combined notation-plus-cents strings for reuse in the scale table. Auto-colours and key labels are now more tightly aligned with exact interval identity, giving a more coherent rational pitch workspace across notation, colour, and tuning.

**Sequencer**

- added a dedicated Sequencer tab for editing captured snapshots as event-based sequences
- snapshot rows can now be expanded into editable note events with per-event:
  - snapshot number
  - position offset within the snapshot
  - note on / note off triggers
  - MIDI¢
  - Hz
  - displayed note name
  - bar / beat / numerator / denominator timing
  - note-on velocity
  - note-off velocity
  - pressure
  - timbre
- generated `CUE` structure follows event positions within and across snapshots
- `BAR` support includes:
  - manual bar creation at explicit positions between snapshots
  - optional automatic bar creation before snapshots
  - time signatures may include any natural number as numerator or denominator
- looping:
  - start repeat and end repeat markers may be placed anywhere in sequence position space
  - end-repeat markers carry repeat counts, defaulting to `2x`
  - `Play Repeats` option allows repeat playback to be bypassed
- `PLAY FROM` provides bar, snapshot, and cue navigation with manual stepping and Play/Pause controls
  - selecting a snapshot or using the snapshot arrows arms Snapshot playback
  - selecting a cue, choosing a bar, or using the cue arrows arms Cue playback
  - a highlight shows which target the PLAY button will trigger
  - cue rows provide immediate play and stop controls
  - stepping beyond the end returns the transport to the sequence start
- `TIMED PLAYBACK` provides start, play/pause, stop, and end controls, following the sequence‘s bars, tempo markings, and repeats
- either Stop button returns to the selected start or the most recent manual/timed handoff point. In both Novation XL3 setups, button 14 pauses on the first press and returns there on the second
- `Auto-Scroll` keeps the event list aligned with manual navigation and timed playback
- tempo markers have editable beat units and bpm, supporting immediate and gradual tempo changes
- `SPEED` scales the tempo of timed playback from `0.5x` to `2x`, while `PITCH` transposes by up to `±1200 cents`
- `Legato` playback sustains common tones between snapshots or cues
- `Snap Sequence to Current Hexatone Tuning` remaps sequence pitches to the closest notes in the current live tuning
- manual snapshot arpeggiation includes:
  - `Off`, `Per Snapshot`, and `All Snapshots` modes
  - a per-snapshot `Chord` / `Arp` setting
  - adjustable initial spread, spread variation, timing variation, decay, and decay variation
  - overlapping arpeggiations with legato or rearticulated playback
- snapshot ranges can be selected, copied, inserted, or deleted
  - copied ranges may optionally include associated bars, tempo markers, and repeats
  - insertion may preserve or reset sequence-position offsets
- added a built-in sequence library alongside saved user sequences
- user sequences can be named, described, saved, reopened, and exported
- unsaved, saved-clean, and saved-dirty states are reflected in the user-sequence workflow
- option-drag snapshot duplication and expanded drag / reorder support
- improved rendering and scrolling performance for long event lists
- snapshots retain their own pitch reference frames, allowing sequences to combine material from different tunings
- HEJI and Scala pitch edits update note spelling, MIDI¢ and Hz together, with preview, commit and revert controls
- typed HEJI names support octave numbers, OpenType accidental ligatures, and tempered spellings with cents deviations

**HEJI notation and pitch model**

- HEJI spelling controls are now always exposed in the scale settings workflow
- added a HEJI entry palette up to 47-limit for building and copying exact spellings
- typed HEJI input in the scale table now resolves through a central pitch model and prefers exact ratio matches where possible
- introduced shared `PitchStructure` and `pitch_frame` groundwork to unify:
  - spelling
  - monzo structure
  - ratios
  - cents
  - frequency
- HEJI anchor derivation, typed HEJI resolution, and notation-centred colour logic are now more tightly aligned

**Auto-colours and JI workflow**

- substantial rework of HEJI-aware auto-colour generation
- improved D-centred interpretation of chromatic / diatonic 5-limit and 7-limit chains
- preserved stable mixed-prime colours across changing `3` exponents
- added non-octave-equave handling that bypasses chromatic darkening where that distinction is not musically meaningful
- expanded user-editable prime-family palette workflow

**Performance and reactivity**

- indexed HEJI spelling candidates and reused notation-frame data reduce repeated pitch-resolution work
- settings restore once on mount, and unchanged settings and sequence revisions avoid redundant storage writes
- offscreen keyboard painting is culled and label measurements are cached with font-load invalidation
- scale editors avoid unrelated rerenders; whole-scale rationalisation runs in a worker with progress, cancellation and stale-result protection
- sequence scrolling uses cached row sizes and indexed viewport lookup; display-only changes reuse compiled playback data
- live SPEED changes preserve musical position and correctly adjust the next playback deadline
- slider previews are coalesced to visual frames while final pitch edits always commit
- synchronous chord operations share sample/OSC timestamps and batch MPE recovery-state storage while retaining immediate note-off dispatch
- improved touch handling and keyboard redraw behaviour

These changes have regression coverage for timing, cache invalidation, persistence, worker lifecycle and output transactions. JavaScript lint, CSS lint, the full test suite and the production build passed under Node 24.19.0 on macOS on 7 September 2026. Browser and hardware latency on slower Windows machines remains a separate playback-testing task.

### 3.3 RC1 _(4 August 2026)_

First release candidate for 3.3. [Release commit](https://github.com/PLAINSOUND/hexatone/commit/c6739fde)

### 3.2.3 _(documented as stable by 13 June 2026)_

**Live performance architecture**

- added browser request for low(er)-latency AudioContext operation
- refined on-screen hex guessing to respect angle of rotation and visible canvas
- added a Rastered Notes mode for Haken Continuum which triggers scale degrees with UX controls for Glide Shaping, Minimum Note Duration, Minimum Retrigger interval, and Raster Stability, as well as a momentary pedal (default CC 67) for switching between Rastered Attack + Pitch Bend and Rastered Notes
- added Quick Release for the SuperCollider SynthDefs to reduce tail overlap in Raster to Notes
- architectural separation of `Keys` into smaller runtime modules, moving MIDI input, expression handling, snapshots, MTS output, controller maps, and settings-impact classification out of the canvas path
- reduced full `Keys` reconstruction to true tuning/layout changes; most live performance settings, including MIDI input device now update through targeted runtime paths instead of interrupting the keyboard
- controller geometry changes now rebuild only the controller map, preserving the active `Keys` runtime

**Controller and LED feedback refinements**

- refined Auto Send Colours for Lumatone, Exquis, and LinnStrument
- improved Lumatone, Exquis, and LinnStrument output-port matching
- `Input Mode` is now remembered per detected or selected controller
  - known 2D geometries use `MIDI to Hex Layout`
  - Haken Continuum uses `MIDI to Nearest Scale Degree`
- expanded LinnStrument User Firmware response shaping:
  - `X Spike Reduction` for rejecting noisy raw `X` excursions under light pressure
  - `X Input Smoothing` for event-driven per-pad smoothing without `requestAnimationFrame` or timer dependence
  - `Row Glide Shaping` for moving between near-linear glide and more quantised row transitions
  - cleaner note attack and release behavior through temporary note-on quantise assist and low-pressure release hold

**Scale workspace and rationalisation**

- exact interval parsing and workspace groundwork
- rationalisation integrated into the scale-table workflow
- support for exact ratios, cents, and EDO steps in the scale table
- clearer distinction between preserving existing ratios and re-searching a scale from pitch targets
- scale-size growth pads new degrees by repeating the equave, inheriting degree-0 names and colours
- `Sort Degrees Ascending` reorders interior scale degrees
- interior scale degrees can now be drag-reordered or deleted directly by clicking the degree

**Live tuning workflow**

- live retuning of individual degrees and reference frequency
- smooth compare/save/revert tuning workflow
- snapshots for capturing and replaying absolute-pitch chords across tuning changes
- sustain/latch and OCT controls for live testing and performance

**Notation and JI direction**

- HEJI and reference-frame groundwork in the notation layer
- increasing emphasis on exact interval identity and rational interpretation
- JI Modulation from a source note to a target with handoff, tracked in a Modulation History palette

**MIDI / controller system**

- WebMIDI permissions are user-selectable; SysEx is optional
- controller-aware geometry mapping and manual override
- Input Mode settings for:
  - MIDI to hex layout
  - MIDI to nearest scale degree
- MPE input and expression support
- LED-capable controller integration

**Outputs**

- built-in sample synth
- MTS Real-Time MIDI
- MTS bulk-dump tuning-map
- MPE
- OSC -> SuperCollider via local `yarn osc-bridge`

**Controller status**

Supported or actively integrated controllers include:

- **Lumatone**
- **Exquis**
- **LinnStrument**
- **Haken Continuum**
- **Tonal Plexus**
- **C-Thru AXIS-49**
- **TS41 MIDI Keyboard**

Other controller paths remain exploratory or less tested. Continuum MPE+ high resolution X/Y/Z data is supported (Pitch Bend Range 96, CC 87 used for one-shot LSB data staging), and this controller can move between Rastered Attack + Pitch Bend and Rastered Notes.

### Local development

Use Node 24 and Yarn 4; `.nvmrc` pins the currently verified Node version and `package.json` selects Yarn. With nvm installed:

```sh
nvm use
corepack enable
yarn install
yarn start
```

Useful commands:

```sh
yarn lint
yarn lint:css
yarn test
yarn start
yarn build
yarn osc-bridge
```

### 3.1.0 _(15 April 2026)_

**WebMIDI and Sysex made User-Selectable**

**Controller database reactivity based on mode 2D geometry or bypass**

**TuneCell smoothing rebuilt**

**MIDI input — scale target mode:** new Input Mode selector in MIDI settings: _MIDI to Hex Layout_ (existing behaviour) or _MIDI to Nearest Scale Degree_. In scale mode, incoming MIDI pitch is matched to the closest degree of the active scale by cent distance, across any tuning or equave. User-configurable tolerance (default 25¢) and out-of-tolerance behaviour (Accept Best / Discard). Geometry, anchor, and transposition controls are hidden when scale mode is active.

**MTS output — Dynamic Bulk Dump:** new transport mode for synths that accept MTS bulk dumps but not single-note real-time SysEx. On each note-on, the carrier slot is patched in a maintained 128-note map and the full dump is sent before triggering the note. Shares carrier selection and MTS encoding with the existing real-time mode.

**MTS output — Centred Static Bulk Dump:** the static 128-note map is now automatically centred around the screen's central degree (`center_degree`). The centring algorithm searches MIDI notes 57–72 (A3–C5) for the note whose 12-EDO pitch class best matches the central pitch, maximising usable keyboard coverage. Sustained notes are protected from mid-phrase map updates; Auto-Send option resends the map whenever relevant settings change.

**Expression:** mod wheel (CC1) is now routed to the sample synth's lowpass filter, matching the MPE slide (CC74) path. Channel pressure (aftertouch) now broadcasts to all sounding voices simultaneously by default (was recency-stack only). Both are also forwarded to MIDI and MPE outputs.

**iOS fix:** audio now starts on the first touch without requiring the refresh button.

**Changed octave-to-equave hardcoded logic to allow user-specified behaviour for other scales (no transposition, transposition by a specified number of scale degrees, or by equave)**

**Independent retuneability of all scale degrees and reference**

**Fixed input interoperability logic (mouse, touch, computer keyboard, MIDI)**

**Added MPE input mode with per-voice pitch bend and pressure routing**

**Under the hood fixes: refactored persistence and loading logic. Preparing for integration of scale math with xen-devs.**

**Supported 2D isomorphic controller geometries (auto-detected by MIDI device name):**

- **Lumatone** https://www.lumatone.io/ — 280-key isomorphic surface, 5 blocks × 56 keys, channels 1–5 encode block position (0-55)
- **C-Thru AXIS-49** https://www.c-thru-music.com/cgi/?page=prod_axis-49 — 14×7 isomorphic hexes, selfless mode (ch 1, notes 1–98)
- **TS41 MIDI Keyboard** https://tristanbay.com/gear/ts41-midi-keyboard/ — 41-EDO Bosanquet layout, single channel (ch 1, notes 1–126)
- **Exquis (Intuitive Instruments)** https://dualo.com/en/welcome/ — 61-note isomorphic hex grid, Rainbow Layout (Preset 6), MPE output on ch 2–15
- **Tonal Plexus** https://hpi.zentral.zone/tonalplexus - (ch 3-14, layout for 205edo)

**In progress but untested:**

- **C-Thru AXIS-64** — 16×8 variant of the AXIS-49 layout, not tested
- **Roger Linn Design LinnStrument 128** — 16×8 grid, one row per channel (ch 1–8), full MPE support
- **Ableton Push 2 / Push 3** — 8×8 isomorphic pad grid, single channel, default 4ths tuning
- **Novation Launchpad (Pro / X / Mini mk3)** — 8×8 grid in programmer mode

---

### 3.0.2 _(20 March 2026)_

Major reactivity fixes; MTS & MPE functionality expanded; scale resizing and Divide Octave/Equave features.

### 3.0.1 _(14 March 2026)_

Updated UX; added latch sustain; moveable central scale degree.

### Version 3.0.0 _(early 2026)_

Added Scala/JSON IO; user presets; polyphonic aftertouch response with built-in sounds.

### Version 2 _(2022–2026)_

Marc Sabat forked Ashton Snelgrove's webpack rebuild with rudimentary MIDI and began Hexatone develpment from the former "Terpstra Keyboard". Renaming to acknowledge Erv Wilson's central contribution to the hexagonal 2D layout. Added full MIDI input and output path; Lumatone plug-and-play compatibility with channels-to-equaves logic; reshaped built-in presets; user-switchable Built-In/MTS/normal MIDI output options. Added and edited samples.

### Version 1 _(2016)_

[Terpstra Keyboard](http://terpstrakeyboard.com/) — hexagonal keyboard proof of concept that helped kickstart the Lumatone.
