# User Manual

Updated: 2026-12-28

## About

Plainsound Hexatone is an open-source microtonal keyboard and sequencer. Play and retune sounds with touch, computer keyboard, or MIDI. Use built-in synths or route tuning to external programs. The HEXATONE tab is a tuning workspace based on a two-dimensional hexagonal pitch layout invented by Erv Wilson. SEQUENCER edits and plays chords captured in HEXATONE. SOUNDS and MIDI hold settings for built-in synths and connect MIDI input and output devices. BIND stores computer keyboard and MIDI controller assignments. CALC makes JI calculations: HEJI spelling, frequency, cents deviation, and rationalisation.

## Features

- customisable keyboard layouts and tunings
- play with touch, mouse, computer keyboard, and MIDI
- built-in synths: DSF synthesis, samples, a SoundFont player, and five SuperCollider layers
- a scale table: any degree as reference note, any pitch at any frequency, play scales of any size in any octave
- JI tools: rationalisation, modulation to any scale degree, automatic HEJI notation, and key colours from each ratio’s primes
- MIDI input from keyboards, MPE devices, and controllers such as Haken Continuum, Exquis, LinnStrument, and Lumatone, with their layouts matched on screen
- tuning for external synths and DAWs: single-channel MIDI, MTS, MPE, and OSC to SuperCollider
- sequencer and calculator

## Quick Start

- choose a tuning
- if audio needs a tap to start, an alert appears
- play with touch, mouse, or computer keyboard
  - on Windows touchscreens, turn off two-finger press-and-hold, as well as three- and four-finger gestures in *Settings → Bluetooth & devices → Touch*
- try `OCT` and `SUSTAIN`
- in HEXATONE tab, open the toggle beside `Scale Settings` to show `Scale Table`; drag the arrow icon to retune a degree while sustaining, or click the arrow for a list of nearby rational pitches
- capture sounding notes as a snapshot with the on-screen button or *Enter*
- in SEQUENCER, choose a built-in sequence; step through it with `PLAY FROM`, arrow keys, or play it with `TIMED PLAYBACK`
- in SOUNDS, select `Change patches immediately and rearticulate` to try other sounds while playing: change DSF envelopes, a Samples `Instrument`, a SoundFont (`Load SoundFonts`), or the scsynth layers and `Brightness`
- use *… more* for help on the current tab

## Sequencing

- *Enter* captures sounding or sustained notes as a snapshot. The `SNAPSHOTS` palette plays them; drag to reorder, × to delete. `Snap to current tuning` compares the chord in different tunings.
- A sequence is a numbered set of snapshots, with cues, bars, tempo markers, and repeat markers. Sequences are kept in the browser and can be saved and loaded as .json files.
- A snapshot is a chord or note collection with its expression. It plays as a whole or arpeggiated. Snapshots are renumbered when reordered.
- In SEQUENCER, edit each snapshot’s pitches, note positions, and expression.
- Moving a note’s start or end away from its snapshot position creates a cue. Cues follow one global order, so a cue can combine notes from several snapshots.
- Compare the built-in sequences: “Seeds of Skies, Alibis” arpeggiates its snapshots; in “FALL”, cues unfold chords into counterpoint, with changing time signatures and tuplets; in “Fleeting flight sleeping woke”, overlapping single note snapshots form cues, and tempo changes are sudden or gradual.
- Bars can be generated only at snapshot boundaries. A bar’s time signature is a fraction of a whole note: 6/7 is six beats of 1/7 of a whole note, i.e., of a septuplet across four quarters.
- A tempo marker can sit anywhere, and includes a beat fraction and tempo, for example 1/4 = 60 bpm. Click its label to connect it to neighbouring tempi (see [Tempo Markers](#manual-tempo-markers)).
- Repeat markers can sit anywhere. The end marker holds the repeat count (default 2×).
- Events at one position play in this order: note-offs of earlier notes, repeat end, repeat start, tempo, bar, note-ons, new note-offs. Notes are listed highest first, as in staff notation.
- Bars, tempo, and repeat markers organise navigation and timed playback; they don’t contain notes. Moving a snapshot keeps the proportions of its events; their speed depends on how many snapshots fill a bar and on its time signature.

## Components

### Keyboard Canvas

The canvas draws the scale on a hexagonal layout set by the central degree, hex size, scale steps right and down-right, and rotation (degrees clockwise). For labels and colours, see [Key Labels](#manual-key-labels) and [Key Colours](#manual-key-colours).

### Sidebar Settings

The sidebar has a tab for each part of Hexatone; each is described in its own section: [HEXATONE](#manual-hexatone-tab), [SEQUENCER](#manual-sequencer-tab), [SOUNDS and MIDI](#manual-sounds-and-midi-tabs), [BIND](#manual-bind-tab), and [CALC](#manual-calc-tab). MANUAL holds this guide.

### Performance Controls

Buttons along the bottom, with key commands (see [Mouse, Touch, Computer Keyboard](#manual-mouse-touch-computer-keyboard)):

- `SNAPSHOT` (*Enter*) captures the notes being played or sustained
  - the `SNAPSHOTS` palette plays and stops them; drag to reorder, × to delete
  - `Snap to current tuning` plays the chord on the nearest notes of the current scale (see [Edit & Play](#manual-edit-play))
  - edit snapshots in SEQUENCER
- `OCT` changes the octave, with the on-screen arrows or a binding. Click `OCT` to toggle immediate shifting of sounding notes.
- `SUSTAIN` (*Shift+Space*) latches sustain; replaying a sustained note releases it
  - *Shift+note key* latches one note; replay it or click its hex to release it
  - hold *Space* for momentary sustain (like a pedal)
  - releasing *Space* also clears the latch and Shift-latched notes

  - a MIDI pedal, *Space*, and the latch combine: notes are released when none holds. Binding a pedal to SUSTAIN makes each press toggle the latch. PANIC clears all three.
- `MOD` (*Backquote*, or *°* on some keyboards) switches modulation mode on and off; see [Modulation](#manual-modulation)
- `PANIC` (*Backspace*, *Delete*, or *Shift+Backspace*) stops all notes
- the fader above these controls sets Master Volume (double-click for 0 dB); `MUTE` silences all output. Right-click either to bind it.

## HEXATONE tab

HEXATONE holds tunings: presets, the scale table, including pitch-related key colours and labels, and the layout in two dimensions.

`Keep screen awake while playing` (also in SEQUENCER, SOUNDS, and MIDI) asks the browser to stop the screen locking while you play. Locking yourself or power saving settings can still interrupt audio.

### Mouse, Touch, Computer Keyboard

Click or tap the hexes to play. The computer keyboard plays the canvas; *H* plays the central degree. *Shift+note key* latches or releases a note.

`Computer Keyboard Plays Canvas`, at the bottom of Built-in & User Keybindings in BIND, switches this on and off; *F8* toggles it at any time. With a keyboard attached, a keyboard icon above the snapshot button ◉ shows the state (struck through when off); click to toggle, right-click to bind. The setting is saved with each keybinding setup.

| Key | While on |
| --- | --- |
| note keys | play; *Shift+note* latches or releases |
| *Space* | hold to sustain, release to unlatch |
| *←/→* | previous / next cue |
| *↑/↓* | previous / next snapshot |
| *Esc* | stop manual or timed playback and rewind to the beginning |
| *Enter* | snapshot, while notes sound |
| *Backspace* | PANIC |
| *Backquote*, ISO key beside left *Shift* | MOD |

With the switch off, the keyboard plays nothing and is free for user bindings. *F8*, *Shift+Space* (sustain latch), and *Delete* or *Shift+Backspace* (PANIC) always work. A binding on a built-in key overrides it, except for *F8* and *Shift+Backspace*. On some setups to access function keys a user may need to press *Fn*.

With the switch on, certain keystrokes are overridden by sidebar selection. Typing in a field or dialog does not play notes. Controls clicked or touched leave the keyboard playing; reached with *Tab*, they accept *Space*, *Enter*, and the arrows. A focused fader may be set using arrows, *Home*, and *End*. On the workspace tabs, *Left* and *Right* move focus and *Enter* or *Space* opens the tab. *Esc* cancels a field edit or releases focus before it rewinds playback.

Opening a menu or switching windows releases notes held on the computer keyboard; latched, sustained, MIDI, mouse, and touch notes keep sounding.

### Presets

Hexatone includes built-in and user tunings. Import a Scala file (.scl), a Hexatone tuning (.json), or a folder of them.

- make a scale in Scala or Scale Workshop and import it
- edit `Name and Description`, save it as a user tuning, and try other `Hexatone Layout` settings
- tune scale degrees against drones, held chords, or other instruments
- compare `Rationalisation Settings`
- export a .json file to share or reimport

### Scale Settings / Hexatone Layout

`Scale Settings` includes controls for automatic Key Colours and HEJI Spelling, the `Scale Degree Filters`, and the `Scale Table`. `Hexatone Layout` shows the mapping to the canvas, rotation, `Central Scale Degree`, and `Hex Size` (minimum 12; phones draw large hexes smaller without changing the setting).

- give a frequency (Hz) to any scale degree, to 1/1, or to the `HEJI Anchor`; the three update each other
- change the scale size
- set the equave, where the pattern repeats, in the last row of the scale table
- divide any interval into equal steps
- set `Modulation Style` (see [Modulation](#manual-modulation))
- edit key colours and labels, or derive them (see [Key Colours](#manual-key-colours) and [Key Labels](#manual-key-labels))

### Modulation

`MOD` (*Backquote*, or *°* on some keyboards) starts a modulation:

- a played or sounding note is the source
- a second, overlapping note selects the target; it does not sound
- the target degree takes the source’s frequency, and the scale is transposed with it
- `Modulation Style`:
  - `Moveable Do / Fixed Layout` shifts the scale’s frequency; the layout stays
  - `Fixed Do / Moveable Layout` keeps the source note in place with the target’s degree, re-anchoring the layout
- the `MODULATION HISTORY` palette shows the total `1/1 Shift` in cents and each modulation: source → target, cents, steps taken, and arrows to repeat the step either way. A path back at zero can be deleted with × or kept.
- a binding (BIND) to a modulation's arrows follows its number in the palette: deleting a row renumbers the rows after it, and their bindings with them
- a modulation is its two degrees, the interval between them, and, for `Fixed Do / Moveable Layout`, the key step from one to the other. When degrees are added, removed, or reordered, a modulation whose two pitches are still in the scale follows them to their new degrees by itself. When a degree it uses is retuned, it is marked `Interval changed`: `Keep` takes the interval the degrees have now, × deletes it. When a degree it uses is removed, it is marked `Degree missing`. While marked, its cents are struck out, its arrows step only back to 0, and `Commit` waits. At 0, a degree that has its interval (one added later, say) is offered as `→`, applied only when chosen. When only the layout's steps changed, the key step is found again by itself, or the modulation is marked `Layout changed` if the new layout has no key that far away
- notation follows modulation
- reset returns to the saved tuning
- `Save` keeps the tuning as at home, with its modulation history; opening a new Scala file starts without one
- `Commit` (in the `1/1 Shift` row) writes the modulation into the tuning: counts return to 0; pitch, layout, spelling, colours, and the history stay. With `Fixed Do / Moveable Layout` the layout's shift becomes the `Central Scale Degree`. `Save` to keep the result

### Key Colours

`Key Colours` sets the colours on the keyboard and in the scale table:

- `Manual`: stored colours; edit, compare, and commit keys in the scale table
- `Auto`: colours for JI pitches from their primes, interval structure, and the Bosanquet layout of diatonic and chromatic notes; save your own palettes alongside the defaults
- `Spectrum`: a continuous spectrum around a central hue
- colours from `Auto` or `Spectrum` can be committed and edited by hand

### JI Palette by Primes

Key colours show the primes of JI pitches:

| Prime | Colour |
| --- | --- |
| 3° | white / black & tonal shadings based on higher primes |
| 5° | ivory |
| 7° | pink |
| 11° | bright green |
| 13° | bright violet |
| 17° | grey |
| 19° | cyan |
| 23° | dark green |
| 29° | indigo |
| 31° | turquoise |
| 37° | silver |
| 41° | dark rose |
| 43° | amber |
| 47° | magenta |

Combinations of primes blend and saturate these colours.

### Key Labels

`Key Labels` shows `Blank Keys`, `Scale Degrees`, `Scala Data`, `Scale Cents`, `Names`, or `HEJI`, each with optional `Equave Numbers`.

HEJI labels follow the spelling settings below, with JI accidentals or tempered accidentals plus cents. Primes above 47 and irrational pitches get tempered accidentals with cents. Labels update after tuning edits and modulation; editing a HEJI label retunes the scale. HEJI names for non-octave equaves are not yet available.

### HEJI Spelling

The `HEJI Anchor (Spelling with 0¢ Deviation)` fields appear in Scale Settings when `Key Labels` is `HEJI`. The anchor is a spelled pitch with 0¢ deviation. It need not be in the scale, but is defined relative to 1/1. If that relationship is a ratio, rational degrees get HEJI accidentals (unless `Tempered Accidentals Only`); otherwise notation uses tempered accidentals with cents.

Four linked fields; editing one updates the others:

- `Notation (Spelling)`: the anchor’s note name and accidental
- `Ratio/Cents from 1/1`: the interval from 1/1 to the anchor
- `Spelling Frequency`: the anchor’s frequency
- `Frequency of 1/1`

Changing `Ratio/Cents from 1/1` respells the anchor but keeps the spelling of 1/1, even via cents and back.

### HEJI Palette

The `HEJI Notation Palette` builds accidentals to paste into the scale table. The `12edo` row gives tempered accidentals with cents typed by hand; the other rows give exact HEJI accidentals up to the 47-limit, with cents calculated from the anchor. `Decimal Places` sets the cents precision; `Copy` copies notation and cents; `Clear` resets.

### Scale Degree Filters

`Scale Degree Filters`, above the scale table, holds the tuning's named filters: sets of scale degrees within one equave (the equave counts as degree 0; higher degrees fold down). Filters are saved with the tuning. The menu sets the active filter for all controllers; each applies it in its own way (Lumatone key colours, Continuum raster). `Filter Name` and `Filtered Scale Degrees` edit the selected filter: `Save` rewrites it, `Save as new` adds one, the arrows reorder. `Trim` removes degrees a smaller scale no longer has. Filters from older versions are listed below until saved into a tuning or deleted.

`Auto-Generate from Snapshots` adds a filter for each captured snapshot. With it on, `Select with Snapshot` chooses a snapshot's filter whenever it plays. Snapshots without notes keep the current filter. Both options are global and also appear in the controller panels.

### The Scale Table

The scale table accepts ratios (5/4), cents (386.3), edo steps (`7\12`), frequencies in Hz, and HEJI notation when `Key Labels` is `HEJI`. It also offers rationalisation (see [Rationalisation](#manual-rationalisation)), retuning (see [TuneCell](#manual-tunecell)), and manual key colours.

- `Sort Degrees Ascending` keeps degree 0 and the equave in place
- click a degree to select it; drag to reorder; delete with ×
- `Add Scale Degree` adds copies of the equave to edit; to shrink or expand the scale to a specific size, change `Scale Size` at the top of `Scale Settings`

### Rationalisation

Rationalisation suggests simple ratios for tuned scale degrees, within the search settings.

- `Keep existing ratios` works around ratios you have committed
- `Find new ratios` searches afresh

`Rationalisation Settings` set the search: symmetric, overtonal, or custom (an exponent range above and below each prime), prime and odd limits, and tolerance in cents.

### TuneCell

The small control beside each scale entry and the reference frequency:

- drag sideways to retune while notes sustain
- tap to show rationalisation suggestions for that degree; tap again to close
- compare with the original (⟳)
- keep the change (✓), or while comparing, revert (x)

On a phone, swiping up or down scrolls the table.

An unsaved change is dropped when you type a new value for that degree, collapse `Scale Settings`, sort, move, or delete degrees, change the reference frequency, or load another tuning. Unsaved key colours are dropped when you collapse `Scale Settings`, rearrange degrees, or load another tuning.

## SEQUENCER tab

The sequencer plays snapshots, cues, and timed playback of the whole timeline (see [Sequencing](#manual-sequencing)).

- load a built-in sequence such as “FALL” and scroll to `Edit & Play`
- it starts at position 1.000000 with a repeat start, a tempo (1/4 = 58 bpm), a bar (1/1), the `Reference` marker (A4 = 441 Hz = 27/16 = HEJI A natural) – toggle to transpose or respell the sequence –, followed by snapshot 1
- click a snapshot to select it, drag to move, *Option*-drag to duplicate; the selection also appears in `Copy & Insert`
- in a selected snapshot:
  - edit note timing, pitch, and expression; the arrows show more fields
  - move a note before or after the snapshot position to create cues; pitch and expression edits apply to both its rows
  - change the `Snap` number field to move a note to another snapshot number
  - use `Names` to select one of the built-in snapshot name settings or choose User Labels to enter a custom name; the reset button reverts the User Label to HEJI accidental note names
  - play, stop, or arpeggiate the snapshot
- add bars (between snapshots), repeats, and tempo changes; click a tempo label to start, join, or end a ramp
- step with `PLAY FROM` (see [Transport](#manual-transport)), or play with `TIMED PLAYBACK`, adjusted by `SPEED` and `PITCH`
- `Snap Sequence to Current Hexatone Tuning` (see [Edit & Play](#manual-edit-play))

### User Sequences

`User Sequences` saves, loads, copies, and exports sequences. A sequence holds its snapshots, note edits, markers, label mode, name, description, auto-bar preference, and arpeggiation and legato settings. Tuning snap is a runtime setting and is not saved.

With `Include Sound` on, `Save`, `Save as copy`, and `Export .json` embed the current sound, and refresh (⟳) reloads both. With it off, **Save removes any embedded sound from the sequence**; copies and exports leave it out. The current sound and User Sounds library are not changed.

A sequence recalls a built-in sound by ID and keeps a full copy as backup, used if the built-in changes or is missing. SoundFont files are separate.

An imported sequence with a sound opens at once when the current sequence has no unsaved changes; otherwise choose it from the menu. Choosing another sequence with unsaved changes asks once whether to discard them.

### Snapshots

- `Capture`, `Append Empty Snapshot(s)` (number beside the button), and `Clear All`
- an empty snapshot serves as a rest, a structural position, or a timed sustain
- each snapshot's `chord`/`arp` box applies when `Snapshot Arpeggiation` is `Per Snapshot`

### Copy & Insert

- select a range with `Start` and `End`
- `Reverse Range` reverses the passage; a descending range may also be selected, and is marked as reversed. Reverse Snapshot are *not* a musical retrograde: note offsets within snapshots remain as composed. Reversed copies mirror bars, complete repeats, and tempo changes; an accelerando becomes a ritardando
- `Bars`, `Repeats`, and `Tempi` choose which markers to include (disabled when the sequence has none). With Bars included, deleting removes bars inside the range only
- transformations apply when copying, moving, or applying: `Reset Note Offsets` (starts 0, ends 1), `Snap to Current Tuning` (writes the snapped pitches and reference, kept when playback Snap is off), `Arpeggiation` (chord or arp for all), and `Transposition`
- `Transposition` takes Scala intervals (`3/2`, `27/28`, `-50.0`); blank is no change. Ratios keep exact reference and HEJI anchor relationships; cents shift the reference frequency. Later snapshots keep their references
- `Delete Bars/Repeats/Tempi` removes the checked marker types; `Add Bars Before Snapshots` fills missing bars with the meter beside it. To replace meters, select both and include Bars
- `Apply Changes in Place` edits the selection. `Undo` and `Redo` cover the last range edit; a new edit clears them
- `Copy` stores the transformed selection until the next Copy
- choose `Insert at` (snapshot or bar). `Move Selection` moves the selection; `Insert Copy` inserts the stored copy. Ranges with bars need a bar boundary
- `Delete All Selected Events in Range` asks, then removes the range and checked markers
- transformations reset after applying, moving, inserting, deleting, or loading; Include choices stay

Only complete repeat pairs travel with the selection; skipped signs are listed. Tempo ramps crossing the boundary are trimmed, and the destination tempo resumes after an inserted tempo passage.

#### Create Events

Expand `Copy & Insert` to create markers. Tempo and repeat positions can be fractional (2.5).

- **Tempo** — `Add Tempo` sets an immediate tempo. `Initiate Tempo Change` ends a gradual change from the previous tempo. For both endpoints, check `Gradual Transition to` and enter a later end position to enable `Add Ramp`; the end follows the start until edited. Existing markers at those positions are updated.
- **Bars** — `Add Bar` uses the entered position and meter. The automatic bar checkbox in `Snapshots` applies only to new snapshots.
- **Repeats** — set a `Start Marker` and/or `End Marker` position, choose the *total* number of plays (default 2× plays a passage and then repeats the passage *once*). A lone end marker repeats from the beginning or the previous repeat end.

### Edit & Play

`Names` labels snapshots as `User Labels`, `Note Names`, `Frequencies (Hz)`, `MIDIcents`, `Chord Intervals from Lowest Note (¢)`, `Chord Proportions`, or `Odd Partial Proportions`

`Snapshot Arpeggiation` applies to manual stepping by snapshot. It spreads note-ons and note-offs over `Initial Spread`, shaped by `Spread Variation` and `Timing Variation` (how much the notes' timed positions shape the arpeggio). Notes at the same position arpeggiate upward. `Decay` is immediate, timed up to 10 s, or sustained, and starts when the next snapshot is triggered; `Decay Variation` varies it, so arpeggios can overlap.

`Legato` (`Off`, `Per Note`, or `All Common Tones`) stops held notes rearticulating when stepping, retriggering, or overlapping. A note can be forced to reattack in the event editor.

`Auto-Scroll` follows navigation and playback and highlights notes as they play; the `SNAPSHOTS` palette keeps the current snapshot in view. `Play Repeats` turns repeats on or off.

`Snap Sequence to Current Hexatone Tuning` plays the stored pitches in the current tuning without changing the data; capturing while it is on stores the retuned notes as new snapshots. It needs a loaded scale. While it is on:

- playing notes light the visible hexes at their register; notes outside the layout are not shown
- `Chord Drift` (0–66 ¢, default 33) sets how far a snapshot may shift as a whole; within it, the chord with the lowest radius wins, then the one closest to the original intervals; 0 snaps each note to the nearest scale note
- `Radius` chooses the ranking: `Harmonic Radius` (mean log2 of the chord's partials) or `Prime Radius` (each partial also weighted by its largest prime)
- `Interval Deviation` and `Protect Simple Ratios` work as in [Adaptive Tuning](#manual-adaptive-tuning)
- moving a fader retunes the sounding chord

A manually triggered snapshot keeps sounding across tabs; the palette highlights it and can stop it. Cue and timed playback continue in SOUNDS and MIDI, which have the same transport controls.

`Sequencer Timbre Control` (on by default) lets the timbre controller scale the recorded timbre during playback: 0 to minimum, 64 unchanged, 127 to maximum. Lumatone uses its enabled `Mod Wheel` and `Foot Controller` timbre assignments; other controllers use CC1; the scsynth `Brightness` fader also works. Stored data is not changed.

### Transport

In `PLAY FROM`, choose a starting bar, snapshot, or cue; it is highlighted, and a number in brackets marks the queued position. Press Play, or step with the arrows; Play becomes Pause, keeping the transport cued in place. Snapshot stepping follows `Snapshot Arpeggiation`.

In `TIMED PLAYBACK`, Play follows the clock, tempo changes, and enabled repeats; Pause holds the time. `SPEED` scales tempo (0.5× to 2×), `PITCH` transposes (±1200 ¢).

Stop returns to where you started, or to where you last switched between cue stepping, snapshot stepping, and timed playback:

- Manual to timed: select cue 3, step to cue 5, then start timed playback. Stop returns to cue 5.
- Timed to manual: while timed playback is on cue 5, press Next Cue. Cue 6 plays. Stop returns to cue 5, even after further steps.

### Event Row Editing

The arrows page through `Snap`, `Offset`, `MIDI¢`, `Hz`, `HEJI`, `Bar`, `Beat`, `Num`, `Den`, `on-vel`, `off-vel`, `pressure`, and `timbre`.

- `Snap`: the snapshot the event belongs to
- `Offset`: its position within that snapshot
- `Bar`, `Beat`, `Num`, `Den`: the same position in bars; editing them moves the event
- `HEJI`: type a spelling instead of MIDI¢ or Hz; new notes take their frequency from the Reference and Anchor

### Bar Markers

A bar row shows its position, bar number, and time signature (5/4 is five quarter-note beats). Bars can be moved or inserted at any snapshot boundary; event Bar and Beat values update.

### Tempo Markers

Click the tempo label to cycle through **Immediate → Ramp Start → Ramp Join → Ramp End → Immediate**. Each click changes one connection and updates the neighbouring labels.

- **Immediate** sets the tempo at this position.
- **Ramp Start** begins a gradual change to the next marker.
- **Ramp Join** reaches this tempo and starts another ramp.
- **Ramp End** reaches this tempo and holds it until the next change.

The first marker can only start a ramp and the last can only end one. A lone marker stays Immediate. At a shared position, the last marker controls playback.

### Repeat Markers

A repeat row shows its position, bar fields, a start or end sign, and, for an end, its count (2×, 3× …). Cue playback follows repeats; note-offs due before a jump still happen. `Play Repeats` turns them off.

## SOUNDS and MIDI tabs

SOUNDS holds Built-in & User Sounds and four built-in synths, used alone or layered. MIDI holds MIDI Setup, MIDI Input, and MIDI Output. Playback continues across tabs, and a loaded sequence has the same transport controls here.

### Built-in & User Sounds

The menu's Built-in group holds Off, Built-in Samples, Default, Reed Organ, Hammond, Baroque Organ, Harpsichord, Test Tone, and Soft Sine ISO226; custom sounds appear under User. `Off` turns all four engines off, for MIDI output only; switching one back on sounds at once. `Built-in Samples` plays only that engine, defaulting to Reed (9 Harmonics). A sound stores each engine's switch, instrument, levels, envelopes, and expression.

- `Save` updates a user sound; `Save as copy` makes a new one (built-in sounds only as copies)
- an asterisk marks unsaved edits; ⟳, or choosing the sound again, restores it
- a line below the buttons names a SoundFont the sound uses but isn't playing (FluidSynth off or bank missing)
- `Open File(s)` imports sound JSON; `Export .json` saves the current sound

Sound files name each setting after its engine: `dsf_…`, `samples_…`, `fluidsynth_…`, `sc_…`. Values match the fader readouts. A SoundFont preset is saved by its bank and program, so the sound opens on another device with that bank (see [Sound File Format](#manual-sound-file-format)).

Each engine has a `Timing` fader (−50 to +50 ms) to line up attacks when engines are layered. Positive values delay that engine. Live playing gains latency equal to the spread between the highest and lowest settings. Releases move with their attacks; pitch bend and expression are not shifted. Timing is saved with the sound.

The volume faders share one response: halving a fader lowers the level by 12 dB (0.01 is about 80 dB below full). DSF, Samples, and SuperCollider faders run from 0 to 1, the SoundFont `Volume` from 0 to 127. Levels still depend on the instrument, preset, or layer.

SoundFont files are stored separately; recall uses the browser copy or asks for the bank. Default and Baroque Organ use the full Organ bank on desktop and the smaller Gedackt and Principal banks on phones and tablets, falling back to the other when one is missing. Recalling a sound doesn't change the tuning or MIDI connections.

`Export & Reload Options` (in HEXATONE, SEQUENCER, SOUNDS, MIDI, and BIND) holds `Export Workspace`, `Import Workspace` (see [Libraries and Workspace Files](#manual-libraries-and-workspace-files)), and `Restore on Reload`, which chooses what a reload brings back: `Tunings`, `Sequences`, `Built-in Sounds`, `Keep downloaded SoundFonts`, `MIDI settings`, and `Keybindings` (all on by default). With `MIDI settings` off, a reload resets MIDI routing and all controller preferences (Bypass Bend off); with it on, each controller recalls its own.

#### Sound File Format

Each engine has `…_enabled` and `…_timingOffsetMs`; all settings sit in `settings`, including `samples_volume`, `fluidsynth_volume`, `fluidsynth_reverb`, and the three `fluidsynth_…SmoothingMs` times. `soundfont` names only the bank, its preset, and its fallback. Volumes are fader positions: `dsf_volume`, `samples_volume`, and the SuperCollider layers (`sc_pluckVolume` and so on) from 0 to 1, `fluidsynth_volume` and `fluidsynth_reverb` from 0 to 127. Other values use the slider readouts, including the DSF expression profiles: for example, `dsf_pressureToVolumePeakDb` 0 to 12 dB, `dsf_pressureToVolumeCurveExponent` 1 for Linear, `dsf_pressureToTimbreOffset` −0.5 to +0.5 (0 for Off). Velocity to volume uses the magnitude of the ±dB range, velocity to timbre the offset magnitude, and velocity to attack and release the ×/÷ factor (1 for Off). Timbre tilt frequency is in Hz, phase in degrees, envelope times in ms, and percentages as displayed (volume sustain up to 200%, timbre peak/sustain −100% to 100%).

### Libraries and Workspace Files

Tunings, sequences, sounds, and keybinding sets are kept in four user libraries in this browser.

- **Open File(s)** adds items; conflicting names are numbered and unreadable entries reported. A workspace file opened here imports only that library. User Tunings also accepts Scala `.scl` and `.ascl` files and folders.
- **Export** writes the current item, offering to save changes first; **Export All …** writes the whole library.
- **A–Z** sorts; **Custom** orders with ↑ and ↓. Next/Previous bindings follow the menu order.

**Export Workspace** saves all four libraries and their selections in one JSON file, including unsaved edits when `Automatically save current tabs` is on.

**Import Workspace** shows a preview. Choose `Add`, `Replace` (confirmed), or `Skip` for each library; Add skips identical items. Keybindings follow renamed tunings and sounds. Options: **Use the file's library order**, **Load Tabs** (opens the selected tuning, sequence, and sound), **Load Keybinding**.

MIDI settings, browser preferences, and SoundFonts are not included; load SoundFonts on the new device.

### Built-in DSF Synthesis

`Use Oscillator` turns on an additive synth; the fieldset arrow shows envelope and velocity controls.

`Phase` (0–180°) mixes in a phase-shifted copy of each note's waveform: harmonic n is scaled by |cos(n·phase/2)|. 90° removes the 2nd, 6th, 10th… harmonics; 180° removes the fundamental and odd harmonics, leaving the timbre an octave up. `Phase Random` gives each new note its own phase within that range of the setting. `Pressure → Phase` (±180°) adds pressure × that amount, inactive in Bypass. `Phase Level Compensation` (on by default) restores the loudness lost to cancellation, up to 12 dB.

Below the Timbre ADSR, `Minimum Smoothing` (0–100 ms), `Volume Smoothing`, and `Timbre Smoothing` (0–500 ms, off at 0) smooth continuous changes. Double-click restores defaults. Volume Smoothing covers `Volume` and Pressure → Volume; Timbre Smoothing covers `Timbre`, the tilt faders, Expression Y, and Pressure → Timbre. A full-range move takes the smoothing time, smaller moves less, but never less than the minimum. With both times off, the minimum has no effect. Attacks, ADSRs, note-off, and `Release Amount` accents stay immediate; for pressure, `Timbre Lag` also applies and the longer time wins.

`Expression` sets how a note responds:

- `Bypass`: fixed Volume and Timbre
- `Envelopes`: the Volume and Timbre ADSRs, with velocity
- `Pressure`: no ADSRs. Velocity sets each note's maximum level and brightness; pressure moves the volume from silence to that maximum
- `Handoff`: the envelopes start; pressure takes over volume when it reaches the envelope's level, and the envelope pauses there. `Pressure → Timbre` acts on the Timbre ADSR throughout. Note-off releases from the current level.

Shared controls keep their values across modes; hidden ADSR settings are kept.

- `Volume` (0.5 by default); `ISO-226 compensation` balances loudness across registers
- `Partials`: number of harmonics; `Timbre`: from sine towards brighter
- `Timbre Tilt Frequency` (20 Hz–20 kHz) and `Timbre Tilt Amount` (±0.5): positive darkens notes below the frequency and brightens notes above; negative reverses
- `Volume Envelope` enables the volume ADSR (Sustain to 200%); `Timbre ADSR` offsets brightness from Timbre
- `Velocity → Volume` and `Velocity → Timbre`: dynamics to level and brightness
- `Velocity → Attack` and `Release Velocity → Release` scale ADSR times: at 100%, up to 4× longer or shorter, unchanged at 64
- `Pressure → Volume (Curve)`: from `Favours low` through `Linear` to `Favours high`
- `Pressure → Volume (Peak)`: boost towards deep pressure, up to +12 dB
- `Pressure → Timbre`: left darkens, right brightens, up to ±0.5 at full pressure
- `Expression (Y/Mod/Foot)` changes timbre
- `Release Amount` accents the timbre at note-off

Times are in ms. `Timbre Lag` runs 0–1000 ms (double-click: 500). Hold *Shift* while dragging a time fader for fine control.

### Built-in Samples

Enable `Use Internal Sounds`, choose an `Instrument`, and set `Volume` (0.5 by default). The instruments are simple harmonic timbres and samples for testing and sketching. Changing instrument affects new notes once loaded; held notes keep their sound.

### Built-in SoundFont Player

`Load SoundFonts` manages the bank library. `Current SoundFont` selects the bank to play and `Preset` the instrument; both appear once a bank is available. Both menus show the bank status:

| Menu label | What you can do |
|---|---|
| Bank name | A hosted bank: `Download to Hexatone` adds it to the browser; `Download to Device` saves the file. `Import Local SoundFont(s)`, above the menu, adds local .sf2 or .sf3 files. |
| (available) | The browser has a copy. `Load` prepares it for smooth switching in performance; selecting it in Current SoundFont plays it. |
| (loaded) | The bank is in player memory and is chosen at once, even while another bank waits to load. `Unload` releases it when safe; `Remove` also deletes the browser copy. `Save Current SoundFont` saves the playing bank to your device. |

Before a performance, load banks and check `Memory`. `Unload All` and `Remove All` act on every loaded bank and browser copy. Phones and tablets have a smaller memory budget than desktops; when a new bank needs room, older banks are unloaded once no note sounds.

If a sound needs a SoundFont this browser doesn't have, a notice offers `Load SoundFonts`, `Don't use FluidSynth`, or `Dismiss`. With `Don't use FluidSynth`, sounds load without their SoundFont layer until `Use FluidSynth Sounds` is turned on again.

Selecting a sound chooses its bank. With `Change patches immediately and rearticulate` off (the default), held notes keep their old patch; on, they retrigger once the new sound is ready. If a bank has to load, release the notes, use `Release Sustain`, or `Load Now` (during playback `Stop Playback & Load`, which pauses; `PLAY` continues). If a bank is too large for the device, choose it in `Current SoundFont` to load one preset.

Turning off `Use FluidSynth Sounds` mutes the engine. `Shut Down FluidSynth` frees its memory and hides the player until FluidSynth is on again; expand the section to reach the bank library. On restart, banks reload from browser copies. `Keep downloaded SoundFonts` keeps browser copies across reloads.

`Volume` (CC7, 100 by default) and `Reverb` (CC91) set the mix. Expand the fieldset for `Minimum Smoothing`, `Pressure Smoothing`, and `Expression Y Smoothing`, which work as in [Built-in DSF Synthesis](#manual-built-in-dsf-synthesis). Each SoundFont sets how its instruments respond to expression.

### Built-in scsynth

Enable `Use SuperCollider Sounds` and choose SuperSonic under `scsynth Server` to run the Pluck, Saw, Reed, Buzz, and Formant layers in the browser. Each layer has a level (0.5 by default; Reed starts at 0); 0 turns it off. `Brightness` also follows the assigned wheel or pedal.

The fieldset toggle shows `Release Envelope` and `Release Time`, which shorten or blend the release of Pluck, Reed, Buzz, and Formant; with `Apply release envelope to Rastered Glissando only` on, only rastered glissandi. `Retrigger Buzz + Formant while held` repeats the swells of held notes.

### OSC

For an external SuperCollider, choose `Local via OSC Bridge` under `scsynth Server`. You need a local copy of Hexatone, the SuperCollider patch, and a running bridge:

1. run `yarn osc-bridge` (`yarn build-bridge` builds a standalone bridge app); to run Hexatone locally too, run `yarn start` in another terminal
2. the default `Bridge URL`, `wss://127.0.0.1:8090`, needs a [trusted local certificate](./DEVELOPER_QUICKSTART.md)
3. paste the token the bridge prints into `Bridge pairing token` and leave the field; the token lasts for the tab session

The patch runs one server per layer on ports 57101–57105. Each note sends `freq`, `bend`, `pressure`, `expressionY`, `on_vel`, `off_vel`, `vol`, `gate`, `quick_release`, `quick_release_time`, and `retrigger_mode`. See the [Developer Quickstart](./DEVELOPER_QUICKSTART.md) and [the supplied SynthDefs](./Synths/SuperCollider-OSC/LumatoneSynths.scd).

### Audio Recovery

If audio has not started or has stopped, the banner asks you to tap. Desktop browsers other than Safari restart audio on their own when you return to the page, including a single failed engine; FluidSynth then reloads at the next pause (`FluidSynth waiting for notes to end…`). After a reload, audio starts without a tap where the browser allows. If an engine fails to start, the banner offers `Retry` and `Report` (saves diagnostics); `Dismiss` hides it.

### MIDI Setup

WebMIDI is optional; SysEx is a further option. WebMIDI adds external input, controller detection and geometry, LED colours on supported devices, and MTS and MPE output. Without SysEx, MTS tuning and two-way Lumatone and Exquis communication are off; controller input and MPE still work. Without WebMIDI, Hexatone works as an on-screen instrument and scale workspace.

### MIDI Input

Collapsed, the fieldset still shows `Input Port`, `Controller Geometry`, `Input Mode`, and the relevant anchor controls.

Hexatone takes keyboard input on all channels and MPE per-note expression (pitch bend X, channel pressure Z, CC74 Y). It recognises controllers and their geometries, single- or multichannel; you can choose or override the geometry (sequential or bypass).

`Input Mode`:

- `MIDI to Hex Layout`: position matters; consecutive notes play successive scale degrees
- `MIDI to Nearest Scale Degree`: incoming pitch, with MPE X, plays the nearest scale degree
- `MIDI with Incoming Tuning`: each note plays at the pitch it arrives with, bypassing scale and layout

`MIDI with Incoming Tuning` is for a program or sequence that sends its own tuning. MTS messages (single-note, real-time or not, bulk dumps, scale/octave) set the pitch of each note number and retune sounding notes. With MPE input, a note plays at its 12edo pitch plus its pitch bend, scaled by `MPE Pitch Bend Range`; without MPE, notes with no MTS tuning play in 12edo. The `Incoming Tuning` line shows the source. Octave buttons still transpose. Keys don't light, and incoming notes take no part in MOD. Built-in synths and MIDI Output play the incoming pitches, so an MTS source can drive an MPE synth, or the reverse.

`Snap to Current Hexatone Tuning` plays each incoming note on a key of the current tuning instead, and lights it; still no MOD. Notes are placed as chords (see [Adaptive Tuning](#manual-adaptive-tuning)). An MTS change to a sounding note bends it on its key, by the change; other notes do not move. Switching Snap retunes sounding notes in place, as Sequencer Snap does; `Change patches immediately and rearticulate` does not apply. It can be bound in BIND.

Input Mode is remembered per controller: 2D controllers default to MIDI to Hex Layout, Haken Continuum to MIDI to Nearest Scale Degree. Each controller (and each mode, for LinnStrument 2D and bypass) also keeps its bend, wheel, pressure, and MPE channel settings. An unrecognised keyboard plays as Generic Keyboard; for an unrecognised MPE controller, choose `Generic MPE` under `Controller Geometry`.

Set `MPE Pitch Bend Range` to your controller's range in semitones. For another musical span, enable `Custom Pitch Bending Interval` and enter a ratio or cents; a reciprocal (`27/28`) or negative cents (`-63.0`) reverses the bend. Nearest Scale Degree still uses the hardware range to find the starting note. A range of 0 disables bends. Continuum uses its own glide controls.

### Adaptive Tuning

Experimental, faders and settings are subject to change. With `Snap to Current Hexatone Tuning` on, incoming notes are placed as a chord rather than each on its nearest key.

- `Adaptive Tuning`:
  - `New Notes Adapt`: each new note fits the notes already sounding; nothing else moves. Octaves and fifths come before the other protected ratios.
  - `Auto Adapt` (default): as New Notes Adapt, but when a new note or a release leaves a false octave or fifth (2/1, 3/2, or an octave compound such as 3/1), sounding notes retune by up to a septimal comma (64/63, 27.3¢), as few as possible. Fourths are not corrected. Needs `Protect Simple Ratios`.
  - `All Notes Adapt`: every sounding note is placed again from its played pitch when a note is added or released.
- `Radius`: `Harmonic Radius` (mean log2 of the chord's partials) or `Prime Radius` (default; each partial also weighed by its largest prime).
- `Protect Simple Ratios` (`Off`, `1/4-comma` default, `1/3-comma`): an interval played within that distance of a simple ratio stays within it. Simple ratios have odd parts up to 7, so 9/8 is not protected. The window is full for 2/1, 3/2, and 4/3 and narrows as ratios grow more complex, to about 0.7 ¢ for 8/7.
- `Chord Window` (0–50 ms, default 0): notes played within this time are placed as one chord. It adds that much latency. At 0 each note is placed as it arrives. A note keeps the pitch it arrived with, even if MTS retunes it within the window, and sounds as long as it was held.
- `Chord Drift` (0–66 ¢, default 30): how far the chord may shift on average from what is played. Within it, the chord with the lowest radius wins. At 0 each note takes its nearest key and the other controls are off.
- `Interval Deviation` (0–66 ¢, default 36): how far each interval may differ from the one played, so notes can move by different amounts. At 0 the chord shifts as a whole, then each note takes its nearest key, so intervals can still change slightly. Distinct played pitches stay apart and in order. Where no key within `Chord Drift` keeps both rules, the chord that breaks them least is used.
- `First Note Pull` (0 up to `Chord Drift`, default 6): a note played alone, nothing else sounding, takes the pitch simplest against 1/1 (by the chosen `Radius`, as a pitch class: the factors of 2 left out) within this many cents of it, as if 1/1 sounded with it. It may sound in a frame `Modulation Depth` allows: in The Tree, 12edo F takes 4/3. Repeated single notes get the same pitch. After a chord of the phrase, that chord's frame wins a tie while `Modulation Depth` allows it, so a melody keeps its harmony, even after a note outside the frame. A note within 0.25¢ of a home key keeps it, and the pull never takes a pitch less simple than the nearest home key, if that lies within `Chord Drift`. 10.8–14¢ suits meantone or equal-tempered input. 0 turns it off.
- `Stability` (All Notes Adapt only, 0–100 %): how far a sounding note may move from the pitch it got when played: at most (100 % − `Stability`) of 66¢. This is a hard limit, ahead of `Chord Drift` and `Protect Simple Ratios`: when no chord keeps it, the sounding notes stay and only new notes are placed. 100 % keeps every note there; 0 places every note afresh.

A note played alone takes the nearest key in the home tuning. If that key is more than half a syntonic comma (10.8¢) away and an allowed modulation frame has a key more than 1¢ nearer, Snap tries the last chord’s harmony, then the nearest such key, within Chord Drift. After 300 ms of silence, Snap forgets the last chord, and the next note starts a phrase.

A moved note retunes in place: its light moves, and pressure, timbre, and bend carry over.

The defaults suit 12edo input. Suggested limits for other input, tested with The Tree as the current tuning:

| Input | `Chord Drift` | `Interval Deviation` |
|---|---|---|
| 12edo (default) | 30¢ | 36¢ |
| 31edo | 22¢ | 18¢ |
| 53-Tertial | 8¢ | 14¢ |

At 36¢, 12edo reaches septimal intervals such as 7/4 and 7/6, which are up to 35.1¢ away. Lower limits follow the played pitch more closely, so repeated notes change less often.

### Modulation

Testing. The chord may also be placed in a frame: the scale transposed by the interval between two of its degrees. In a frame, a key sounds that transposition higher, and HEJI labels show the pitch heard. A chord shows in one frame: when a new note moves it to another, held notes move to the keys that sound them there, spelled in that frame, without changing pitch. A frame is used only if its chord stays within `Chord Drift` and `Interval Deviation` of what is played.

- `Frame Ordering` (default Prime Radius): how frames are ranked, simplest first, for `Modulation Depth` and `Modulation Cost`: by the Harmonic or Prime Radius of the transposition, or the same with the factors of 2 left out (`no 2s`: 3/2 and 4/3 rank together). Equal radii go first to a frame that keeps 1/1, then to the simpler numerator, then to the smaller move.
- `Modulation Depth` (0–100, default 100): how many frames are available, simplest first; one more per step up to 24, then larger steps up to all. 0 stays at home. Each chord tries home, the current frame, and at most 48 others, frames holding a sounding tone first, so the simplest result is not guaranteed at high depths.
- `Modulation Steps` (1 or 2, default 2): 2 adds frames two transpositions from home.
- `Modulation Cost` (0–4, default 0.25): how much a frame's distance from home adds to the chord's radius. 0 modulates freely. A release that leaves only notes home has takes the chord home.
- `Pull Home` (`Auto Adapt` only, 0–10¢, default 1¢): away from home, sounding notes may retune in place by up to this when that brings the chord home or into a simpler frame with a lower total, and its notes end up no less simple against 1/1 (as First Note Pull ranks them). Cost sets how strongly it pulls. 3–6¢ keeps the most chords pure in pumping progressions; from 9¢ up, fewer. 0 turns it off; held notes then keep the chord in frames that hold them.
- `Enharmonic Substitution` (0–10¢, at most `Chord Drift`, default 6): a note in a frame whose HEJI spelling needs more than 3 accidentals for primes 7 and up (7² counts as one; 3 and 5 count none), or more than 1 for primes 17 and up, takes the nearest pitch within this many cents spelled within both limits, else within 3 accidentals, and no more complex against 1/1. It comes from home or any frame within `Modulation Depth`. The chord stays in its frame. With no such pitch that near, or if it would take the chord past `Stability`, `Chord Drift`, `Interval Deviation`, or `Protect Simple Ratios`, the note keeps its spelling. In The Tree, 2¢ substitutes nearly every such note. Where a pumping progression held over common tones gets stuck (major, septimal minor, and subharmonic diminished chords, say, or minor triads rising by 6/5) — no placement keeps `Interval Deviation`, or `Chord Drift` allows only a less simple chord than the held notes could make if spelled a little differently — it also pivots: the new notes go to a frame (home first, then the 500 simplest) whose keys lie within this many cents of the held notes, placed against those keys as if the held notes were spelled there. Where the progression was stuck, it pivots only if that keeps `Interval Deviation`. The held notes keep sounding where they are, so for that chord their intervals with the new notes are off by up to the window; what follows is found from the new frame. 8.5¢ covers 225/224 (7.7¢) and the kleisma 15625/15552 (8.1¢), commas 53-Tertial input tempers in such chords. 0 turns it off.
- `Frames` shows how many frames are in use and the current one.

#### Tunings Without Exact Ratios

Radius needs an exact ratio for every note of a chord; it is not computed from an approximation. A chord with a cents-only degree has no radius, so any chord with one wins over it; without exact ratios at all, the chord closest to the intervals played wins. `Protect Simple Ratios` still works, since it compares cents. Modulation needs exact ratios on every degree and a 2/1 equave; otherwise `Frames` says so.

### Controllers

Recognised controllers: AXIS-49, Haken Continuum, Exquis, LinnStrument, Lumatone, Tonal Plexus, and standard keyboards. Each keeps its geometry; MPE polyphony is kept when the output supports it.

With non-MPE input and `Pitch Wheel → Most Recent`, `Pitch Wheel Handoff Portamento` (on, 60 ms; `Portamento Time` 0–500 ms) glides the bend to an older held note when the newest is released. Moving the wheel during a glide changes its target. Other bends stay immediate.

With a Generic MIDI Keyboard, `Channel Pressure → Most Recent Note` (off by default) sends channel pressure only to the newest note, on built-in synths and MIDI outputs (poly pressure for MTS, the note's channel for MPE). Earlier notes keep their pressure, so replaying a note revoices a held chord. Releasing the newest note fades the previous one to the current pressure over `Pressure Fade` (0–1000 ms, default 100). It never applies to MPE input.

`Bypass Bend` tracks incoming bend without applying it; switching glides to or from the bent pitch. It is remembered per controller (off at first use).

New outputs receive the last timbre value from the controller, so you needn't move the wheel or pedal again. Output mappings apply, including `Eagan Brightness / Tilt EQ`.

### Lumatone

Lumatone has two modes. In the default 2D mode, Hexatone uses a layout matching the key numbering of a standard Lumatone .ltn file: notes 0–55 in each of five blocks, each block on its own channel (1–5). Hexatone then knows which key is played, maps it to the canvas, and follows tuning changes and modulation. Key colours follow the chosen `Anchor Note`, so the Lumatone matches the screen.

`Scale Degree Filters` shows the active filter (see [Scale Degree Filters](#manual-scale-degree-filters)), which limits the lit keys; choosing here changes it for all controllers. `All Keys Dark` turns every key off (Lumatone only). `Apply Filter to Lumatone Key Colours` turns the filter on or off for the Lumatone. `Include Degree 0` adds degree 0 to its snapshot filters. `Send with Snapshot` (the same setting as `Select with Snapshot`) sends a snapshot's filter when the snapshot plays.

`Mod Wheel → Timbre` (CC1, on) and `Foot Controller → Timbre` (CC4, off) drive the timbre of the active outputs. With both on, soft pickup prevents jumps. The foot controller is calibrated: 18 and below give 0, 125 and above give 127.

`Automatically Send Layout and Colours` (on by default) sends the layout and colours once Hexatone has found the Lumatone's input and output, and sends later colour changes, including unsaved edits in the scale table. In 2D bypass, sending the layout is manual.

`LED Brightness` and `LED Saturation` (0–200%, original at 100%) adjust the LEDs without changing the screen palette; 0% brightness turns them off, 0% saturation makes them grey.

Bypassing `2D Geometry` gives a traditional multichannel layout, where notes and channels stand for scale degrees and equave transpositions, for use outside Hexatone. Hexatone computes it from the current geometry: choose the central channel (default 4), send it, and edit it further in the Lumatone Editor. In bypass, Hexatone cannot tell which key is pressed, so automatic colours and screen matching are unavailable.

### LinnStrument

With 2D geometry bypassed, `X Spike Reduction` filters isolated pitch jumps, especially at finger lift; higher values catch smaller jumps. It defaults to 0 in bypass; try 25. Each mode keeps its own value.

User Firmware mode adds `Row Glide Shaping`, `X Spike Reduction`, and `X Input Smoothing` to steady pitch under light pressure. With row glide following scale/geometry, each note starts where the finger lands.

In sequential (bypass) mode, `Channel Allocation` sets MPE. The default `Channel Per Note (MPE)` uses a 48-semitone hardware range and a 1600-cent interval; uncheck `Custom Pitch Bending Interval` to follow the hardware range. Single Channel and Channel Per Row turn MPE off. With Channel Per Note, MIDI In accepts every channel by default, so the LinnStrument's own MIDI settings apply; a zone you set yourself is kept.

### Exquis

Exquis needs firmware 3.0.0 or newer for LED colours and MPE in `App Mode`; the browser console reports when an update is needed.

`Hexatone Layout Override` enables separate `Right-Facing Steps` and `Right-Downward Steps` (defaults 5 and 6). While Exquis is selected they replace the tuning's layout, including canvas and colours; edits wait until held keys are released. Turning the override off restores the tuning's Exquis steps, or its ordinary steps.

A tuning can hold `exquis_rsteps`, `exquis_drsteps`, and `exquis_anchor_note`, used when Exquis is selected; the override takes precedence. Saving a tuning with Exquis active stores the visible steps and anchor there; the override switch is not saved. The HEXATONE layout fields edit the active steps; editing Exquis steps leaves the ordinary layout unchanged.

In App Mode:

- the octave buttons shift by one equave; white marks the centre, yellow to red below, green to violet above
- the single-dot button switches `Bypass Bend` (CC32): green bends, red bypasses
- the round-arrows button is momentary sustain (CC33)
- the four-circle button moves the anchor to the last played key; held notes continue

`Enable MPE Input` changes expression without changing `Input Mode`; with MPE off, pitch bend is ignored. The arpeggiator appears only for MPE input in 2D layout mode. Its patterns are `Order` (default), `Up`, `Down`, `Convergent`, `Divergent`, and `Note Repeat`.

### Haken Continuum

`Continuum X Glide` has two modes; a CC pedal (default CC67) switches them momentarily:

- `Rastered Attack + Pitch Bend`, shaped by `X Glide Shaping`
- `Rastered Notes`, with `Pressure → Velocity`, `Minimum Note Duration` (up to 200 ms), `Minimum Retrigger Interval`, and `Raster Stability`

`Raster Attack Suppression` (default 80 ms; 0 is off) holds each new raster attack on its degree before X movement can trigger another. Pressure and timbre stay continuous.

`Continuum Raster Filters` shows the active filter (see [Scale Degree Filters](#manual-scale-degree-filters)); choosing here changes it for all controllers. `Apply Filter to Raster` limits attacks and retriggers in Rastered Notes. `Include Degree 0` adds degree 0 to the Continuum's snapshot filters. `Apply Raster in Pitch Bending Mode` applies the filter to attacks in Rastered Attack + Pitch Bend. `Shape X Glide to Raster` uses the filtered degrees as the stability centres for X Glide Shaping.

`MPE Pitch Bend Range` defaults to 96 semitones for Continuum. Input is expected in MPE+ format, with CC87 adding high-resolution X, Y, and Z. MPE+ pitch-bend output is optional; turn it off for slow MIDI connections.

### MIDI Output

Collapsed, the fieldset shows the four output switches and the main fields of enabled outputs; expand it for the rest. Monophonic and MPE need MIDI enabled; MTS also needs SysEx.

- `Monophonic Single-Channel MIDI` (see below)
- `MTS Real-Time Tuning`: each note gets a slot and is retuned as it plays, for up to 128-note polyphony in scales of any size across the MIDI range. Sent to MTS-ESP Mini Master, it also retunes instruments without SysEx tuning.
- `MTS Bulk Dump Tuning Maps` for older synths (128 notes at a time)
- `MPE`, in two styles:
  - `Ableton compatible`: unique MIDI notes, 48-semitone bend range
  - `MPE standard`: nearest MIDI notes, user-defined bend range

In MPE, CC74 carries timbre and channel pressure carries pressure, per note. `Manager Channel` 1 or 16 carries controllers and Eagan Matrix settings for the zone; `None` sends none. The pitch wheel bends each note on its own channel, so it works with receivers that ignore manager bends. `Send Pitch Bend Range` announces the zone from the manager through the outermost member channel. The output uses the settings shown here, whatever controller is on MIDI In. `MPE+ PB` adds CC87 for finer pitch bend; it needs a fast interface.

Built-in synths and OSC can be layered with any output. `Timing` shifts attacks sent to external MIDI, like the engines’ Timing faders (see [Built-in & User Sounds](#manual-built-in-user-sounds)). It is kept with the MIDI settings.

### Monophonic Single-Channel MIDI

This output sends the most recent held note to its own `Port` and `Channel`; releasing it returns to the previous held note. Other outputs keep their polyphony.

Set `PB Range (semitones)` to match the receiver (default 2). Hexatone sends the bend-range RPN; set instruments that ignore it by hand. Use a different port or channel from other outputs.

With `Portamento` on, overlapping notes keep the sounding carrier note when the next pitch fits its bend range. `Portamento Time` (default 80 ms; 0 is off) times the change of pitch, timbre, and pressure. Non-overlapping attacks retrigger at once.

`Map MPE ExpressionY (CC74) to` chooses the outgoing controller (default 74 — Brightness) for this output. Controllers that would conflict, such as bank select and RPN, are excluded. The receiver must support the chosen controller and channel pressure.

### Eagan Matrix

The Eagan Matrix is the synthesis engine in Osmose and Haken Continuum. The MPE output has controls for it:

- `Auto-Generate MPE YZ` generates per-note timbre (CC74) and pressure envelopes from velocity and polyphonic pressure, for live input and sequences
- `Pedal/Wheel → Brightness + Tilt EQ` maps the timbre controller to `Brightness` and `Tilt EQ` (Lumatone: its wheel and foot-controller options; others: CC1)
- `Brightness` (CC13), Tilt EQ (CC83), `Pre Level` (CC26), and `Post Level` (CC18), 0–127, default 64; turning on Auto-Generate MPE YZ sends them

The pedal/wheel option sets global brightness and tilt; `Sequencer Timbre Control` shapes the saved per-note timbre. Either or both can be on.

## BIND tab

BIND assigns MIDI controls and computer keyboard keys to faders, switches, menus, and performance commands. `Computer Keyboard Plays Canvas`, at the bottom of Built-in & User Keybindings, switches the note keys and built-in key commands on and off (see [Mouse, Touch, Computer Keyboard](#manual-mouse-touch-computer-keyboard)).

### Assign a Control While Playing

1. Right-click or Option-click a fader or checkbox. To bind a specific sound, select it in `Built-in & User Sounds`, right-click or Option-click the menu, and choose `Recall User Sound`.
2. Choose `Listen for keybinding…` (or an action, for a menu), then move the MIDI control or press a key. For MIDI, enable WebMIDI and connect the controller first.
3. Check the captured source. For a fader, choose `Linear`, `Reverse`, or `Toggle endpoints` and set `From` and `To`. `Confirm` activates the assignment; `Cancel` keeps the previous setup.

Listening waits for a new press or movement; releasing a held note or pedal still reaches what it was playing. Assigning a control that a built-in setup already uses for the same destination replaces that assignment. A binding on `Play Current Snapshot` holds the snapshot while held. Disconnecting a device, switching windows, or PANIC releases what its bindings held.

On a touchscreen, hold a fader knob and slide above or below the track for finer adjustment; the multiplier shows the speed.

Click a fader to focus it; the arrows adjust it and *Esc* releases it. A bound fader has a green knob; a bound checkbox a green outline (off) or fill (on). Bindings work with the sidebar closed. For linear and reverse MIDI CC bindings, hold *Ctrl* while moving for fine adjustment; with `Soft pickup`, the controller takes over again when it crosses the value. *Shift* does not affect MIDI controls. On a full range, CC 4 reaches the minimum, 64 the midpoint, and 124 the maximum.

In SOUNDS, bind the User Sounds menu to step through sounds. A knob on the Built-in Samples instrument settles where you stop turning; a knob on FluidSynth programs changes at every step. In HEXATONE, each tuning menu offers next, previous, and recall; stepping wraps. In SEQUENCER, bind `PLAY FROM` navigation, a bar, snapshot, or cue number, the `TIMED PLAYBACK` buttons, and `SPEED` and `PITCH`.

On the Novation Launch Control XL 3, button 14 pauses playback; pressed again while paused, it returns to the Stop position. In DAW mode it is bright red when stopped, dim while playing, and flashing when paused.

### Save, Recall, and Reassign

`Built-in & User Keybindings` selects a setup. `Built-in Commands` holds only the built-in keys; `Engine Switches` puts the DSF, Samples, SoundFont, and SuperCollider switches on F1–F4. Name a setup in `Name and Description`, then `Save` or `Save as copy`. A star marks unsaved edits; ⟳ recalls the saved version. `Export .json` and `Open File(s)…` move setups between browsers.

The `Keybindings` list groups assignments by tab. Click a row to edit it; for a replaced device, choose `Listen again`. `×` or `Delete` clears an assignment.

## CALC tab

CALC starts from the current HEXATONE tuning; edits here don't change it. Opening CALC stops cue and timed playback; live notes continue.

### Reference

Choose a `Reference Frequency` and its ratio or cents from 1/1. For a scale on C with A as reference, enter A as 5/3, 27/16, or any cents value.

### HEJI Anchor

Choose the spelling with 0¢ deviation, as a ratio or cents from 1/1 or from the Reference. For example, with a 10 Hz Reference spelled *fE, 440 Hz is partial 44°, written A. The `Reference`, `1/1`, and `HEJI Spelling` frequencies update together.

### Input

Enter a pitch as a HEJI spelling and octave from the palette, or as an offset and pitch (ratio or cents). In the palette, repeated clicks raise or lower accidentals; octaves follow ISO (C4 = middle C). `Offset (from HEJI Notation Anchor)` defaults to 1/1; `Pitch (from Offset)` is the interval from it. Changing Offset keeps Pitch; choosing a palette spelling updates Pitch and keeps Offset.

### Rationalisation Search

The toggle shows the search space: `symmetric` (each ratio up and down from 1/1), `overtonal` (from the harmonic series), or `custom` (steps in each prime dimension, up to 47). The search is limited by prime limit, odd limit, cents tolerance, and number of results; results sort by ranking, cents deviation, harmonic radius, odd radius, prime limit, or odd limit.

`Nearby Rational Pitches` lists alternatives to `Pitch (from Offset)`, ranked by their interval from the offset: harmonic radius counts powers of 2, odd radius ignores them. With `Normalise`, the search uses the octave-reduced interval. Selecting one puts its ratio into Pitch and keeps Offset.

### Calculated Data

Shows the ratio and cents from 1/1 and from the Reference, the frequency, and the nearest MIDI note. `Deviation` is measured from the tempered grid of the HEJI anchor, so the anchor reads 0¢, independent of A440. MIDI accidentals use the palette's 12edo symbols. `Include tempered accidentals in Deviation` combines pitch class and deviation in one copyable string. `Normalise into one octave above the HEJI Anchor` moves the pitch into that octave. Clicking a nearby rational pitch makes it the target.

## Developer Roadmap

For running Hexatone locally, testing, reporting issues, and contributing, see [DEVELOPER_QUICKSTART.md](./DEVELOPER_QUICKSTART.md).
