# User Manual

Updated: 2026-12-25

## About

Plainsound Hexatone is an open-source microtonal keyboard and sequencer. Play and retune sounds with touch, computer keys, or MIDI. Use built-in synths or route tuning to external programs. The HEXATONE tab is a microtonal workspace based on a two-dimensional hexagonal pitch layout invented by Erv Wilson. SEQUENCER edits and plays chord progressions captured in HEXATONE. SOUNDS and MIDI hold settings for built-in sounds and connect MIDI input and output devices. BIND stores keyboard and MIDI controller assignments. CALC makes JI calculations: HEJI spelling, frequency, cents deviation, and rationalisation.

## Features

- customisable keyboard layouts and tunings
- play with touch, mouse, computer keyboard, and MIDI
- built-in sounds: DSF synthesis, samples, a SoundFont player, and five SuperCollider/SuperSonic layers
- a scale table for editing tunings: use any degree as reference note, tune any pitch to any frequency, use scales of any size across the full frequency range
- JI tools: rationalisation of cents-based intervals, modulation to any scale degree, automatic HEJI notation, and key colours derived from each ratio’s prime exponents
- MIDI input from standard keyboards, MPE devices, and multichannel controllers such as Haken Continuum, Exquis, LinnStrument, and Lumatone; known controller geometries are matched to the on-screen layout and get specialised controls
- tuning of external synths and DAWs:
  - Monophonic Single-Channel MIDI
  - MIDI Tuning: MTS Real-Time or Tuning Map
  - MPE
  - OSC output to a local SuperCollider through a WebSocket + OSC bridge, with the arguments:
    - `freq`, `bend`, `pressure`, `expressionY`, `on_vel`, `off_vel`, `vol`, `gate`
    - `quick_release`, `quick_release_time`, `retrigger_mode`
- step sequencer and calculator

## Quick Start

To explore scales, compare tunings, and build and recall chords:

- open Hexatone in the browser, choose a tuning, and close the sidebar
- if your device needs a user interaction before audio can start, an alert appears
- play with touch, mouse, or computer keyboard
  - Windows touchscreen users: turn off the two-finger press-and-hold gesture and the three- and four-finger touch gestures in *Settings → Bluetooth & devices → Touch*.
- try the on-screen `OCT` and `SUSTAIN` controls, then reopen the sidebar
- in HEXATONE, open the toggle beside `Scale Settings` to show the scale table
  - drag to retune individual scale degrees while sustaining
  - click the arrow for suggested rational pitches
- capture sounding notes as a snapshot with the on-screen button or *Enter*
- in SEQUENCER, choose a built-in sequence and scroll down to `Edit & Play`
- use `PLAY FROM` to step through it, or `TIMED PLAYBACK` to play it automatically
- in SOUNDS, try different sound combinations while the sequencer plays:
  - `Built-in DSF Synthesis`: adjust the volume and timbre envelopes
  - `Built-in Samples`: change `Instrument`
  - `Built-in SoundFont Player`: add a bank with `Load SoundFonts`, then choose a sound preset or select the bank in `Current SoundFont`
  - `Built-in scsynth`: mix the layers and adjust `Brightness`
- open MANUAL for the full documentation, or use *… more* for contextual help

## Sequencing

- Capture sounding or sustained notes with *Enter*. A collapsible palette appears: click a snapshot to play it, drag to reorder, x to delete; `Snap to current tuning` compares the chord in different tunings.
- In SEQUENCER, edit the pitch, note positions, and expression of each snapshot. A step sequence of cues is generated from the positions automatically.
- A sequence is an ordered, numbered collection of snapshots, together with the positions of individual events (cues), bars with time signatures, tempo markers, and repeat markers. Sequences are kept in browser storage, where they can be reloaded from the menu to switch between sections or pieces, and can be saved and loaded as .json files.
- A snapshot is a captured chord or note collection with its momentary expression data. It can be replayed as a whole sonority or arpeggiated automatically. Snapshots are renumbered when reordered. For example, step through the arpeggiated snapshots of the built-in sequence “Seeds of Skies, Alibis”.
- Cues are created when you move the start or end of individual notes away from their snapshot’s position. Event positions are global, counted relative to the snapshot an event belongs to, and stepping by cues follows that global order, so one cue can combine events from several snapshots. Compare two built-in sequences:
  - “FALL”: each snapshot is a chord, and cues unfold it into a contrapuntal phrase, using changing time signatures and tuplets in timed playback
  - “Fleeting flight sleeping woke”: most snapshots are single notes, cues come from overlapping sustained snapshots, and tempo changes create sudden and gradual transitions
- A bar has a time signature expressed as a fraction of a whole note: the denominator sets the beat (that fraction of a whole note), and the numerator the number of beats.
  - example: 6/7 is six beats, each one septuplet (1/7) of a whole note
  - bars express event positions in rational time units: beats and fractions of beats
  - barlines fall only between snapshots, never inside one
  - bars can be generated automatically at snapshot boundaries; delete any you don’t need
- A tempo marker can sit anywhere and gives a beat fraction and a tempo, for example 1/4 = 60 bpm. Click its label to change how it connects to neighbouring tempi. See [Tempo Markers](#manual-tempo-markers).
- Repeat-start and repeat-end markers can sit anywhere. The start marks the return point; the end carries the repeat count (default 2x).
- Events at the same position follow this order: note-offs of earlier notes → repeat end → repeat start → tempo → bar → new note-ons → new note-offs. Notes are ordered by pitch, highest first, as in staff notation.
- All positions live in one global space numbered by the snapshots. Bars, tempo markers, and repeats organise navigation and timed playback; they don’t contain note events. Moving a snapshot keeps the proportions between its events, but their speed in timed playback depends on how many snapshots fill a bar and on its time signature.

## Components

### Keyboard Canvas

The canvas draws the current scale in a hexagonal 2D layout, defined by:

- central scale degree
- hex size
- scale steps for one hex to the right
- scale steps for one hex down and to the right
- rotation in degrees clockwise

For key labels and colours, see [Key Labels](#manual-key-labels) and [Key Colours](#manual-key-colours).

### Sidebar Settings

- HEXATONE
  - Built-in Tunings
  - User Tunings
  - Name and Description
  - Scale Settings / Scale Table
  - Hexatone Layout
- SEQUENCER
  - Built-in Sequences
  - User Sequences
  - Name and Description
  - Snapshots
  - Copy & Insert
  - Edit & Play / Sequence Event List
- SOUNDS
  - Built-in & User Sounds
  - Built-in DSF Synthesis
  - Built-in Samples
  - Built-in SoundFont Player (based on FluidSynth)
  - Built-in scsynth (SuperSonic, or OSC to an external SuperCollider)
- MIDI
  - MIDI Setup
  - MIDI Input
  - MIDI Output (Monophonic Single-Channel / MTS / MPE)
- BIND
  - Built-in & User Keybindings
  - Name and Description
  - Keybindings, grouped by destination tab
- CALC
  - Reference
  - HEJI Spelling
  - Palette Input
  - Ratio/Cents Input
  - Calculated Data
  - Rationalisation Search
  - Nearby Rational Pitches
- MANUAL
  - User guide and table of contents

### Performance Controls

Buttons along the bottom of the app, also mapped to key commands (see [Mouse, Touch, Computer Keyboard](#manual-mouse-touch-computer-keyboard)):

- `SNAPSHOT` (*Enter*) captures the notes being played or sustained
  - the `SNAPSHOTS` palette lists them with controls to play or stop each; drag to reorder, x to delete
  - `Snap to current tuning` fits the chord to the nearest notes of the current scale, taking the whole chord into account
  - edit snapshots into a score for timed playback in SEQUENCER
- `OCT` changes the octave
  - use the on-screen arrows or assign octave controls in BIND
  - click OCT to switch between retuning the next played note and retuning all sounds immediately (darker colour)
- `SUSTAIN` (*Shift+Space*) toggles hands-free sustain; playing a sustained note again turns it off rather than adding another voice
  - hold *Space* for momentary pedal sustain, even with the sidebar open. Playing a note again adds a voice while earlier voices keep sounding, layering the same pitch. Releasing *Space* clears the SUSTAIN latch and Shift-latched notes. Physically held notes and notes held by a MIDI pedal continue until released.
  - *Shift+note key* sustains one note on its own; play it again or click its hex to release it
  - a MIDI sustain pedal (down from value 64), *Space* and the SUSTAIN latch combine, in any order: sustained notes are released only when none of them still holds. SUSTAIN lights only while latched. A binding on SUSTAIN toggles the latch. Binding a sustain pedal to it (CC64, or the Exquis sustain button) replaces the pedal's normal sustain with the latch, so each press toggles; BIND asks you to confirm. PANIC clears all three
- `MOD` (*Backquote*, or *°* on some keyboards) switches modulation mode on and off; see [Modulation](#manual-modulation)
- `PANIC` (*Backspace*, *Delete* or *Shift+Backspace*) stops all sounding notes as gently as possible
- the bar above these controls sets Master Volume for all output (double-click the fader for 0 dB); `MUTE` silences all output until clicked again. Right-click either to map it to a controller.

## HEXATONE tab

Hexatone supports various controllers and uses a 2D hexagonal layout to represent tunings. It also acts as a bridge for devices connected in MIDI, sending coordinated tuning and expression data from multichannel and MPE devices to several instruments and programs.

`Keep screen awake while playing`, also in Built-in Sequences, Built-in & User Sounds and MIDI Setup, prevents automatic screen locking during playback or held notes, where the browser permits. It is saved separately from tuning restoration. Locking the screen manually or system power saving can still interrupt audio.

### Mouse, Touch, Computer Keyboard

Click or tap the hexes to play. The computer keyboard plays the canvas as a simple isomorphic controller, even with the sidebar open; *H* plays the central degree. *Shift* plus a note key alternately latches and releases that note, for note-by-note sustain.

`Computer Keyboard Plays Canvas`, at the bottom of Built-in & User Keybindings in BIND, switches this on and off; *F8* toggles it at any time. When a keyboard is attached, a keyboard icon above the snapshot button ◉ in the left margin shows the state (struck through when off); click it to toggle, or right-click it to bind the switch. The setting is saved with each keybinding setup.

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

When the switch is off, the keyboard is free for your own bindings and plays nothing. These stay active in both states: *F8* (the switch), *Shift+Space* (sustain latch), and *Delete* or *Shift+Backspace* (PANIC). Binding a built-in key in BIND shows a warning; your binding overrides it. On a Mac, function keys may need *Fn* unless they are set as standard function keys in System Settings.

Typing in a text or number field, or in an open dialog, never plays notes. A key pressed in a field stays with the field until it is released. Menus, checkboxes and buttons clicked with the mouse or touched leave the keyboard playing; reached with *Tab*, they keep *Space*, *Enter* and the arrows for themselves. A focused fader keeps the arrows, *Home* and *End*. On the workspace tabs, use *Left* and *Right* to move focus and *Enter* or *Space* to open the tab. *Esc* cancels a field edit or releases control focus before it can rewind playback.

Pressing on a menu, or switching to another window, releases notes held on the computer keyboard. Shift-latched notes, the SUSTAIN latch, and MIDI, mouse and touch notes keep sounding.

### Presets

Hexatone includes built-in tunings and supports user presets. Import a Scala file, a saved Hexatone tuning (.json), or a whole folder of scales and presets.

- create a scale in Scala or Scale Workshop and import it
- edit `Name and Description`, save as a user tuning, and try changing `Hexatone Layout`
- play, and experiment with `SUSTAIN`, `OCT`, and `MOD`
- tune scale degrees against drones, held chords, or other instruments
- try different `Rationalisation Settings` and compare how the scale changes
- take snapshots, and keep useful scale variations as presets
- export a .json file to share or reimport settings and metadata

### Scale Settings / Hexatone Layout

`Scale Settings` reveals the `HEJI Spelling` controls, the scale table, and related features. `Hexatone Layout` reveals the mapping from scale to canvas, the rotation, `Central Scale Degree`, and `Hex Size`. The minimum size is 12. Phones automatically reduce larger hexes on the canvas. The layout field and exported tuning keep the original size.

- assign a reference frequency (Hz) to any scale degree, to 1/1 (degree 0), or to the `HEJI Anchor (Spelling with 0¢ Deviation)`; the three update each other
- change the scale size
- set the equave, the interval at which the scale pattern repeats, in the last row of the scale table
- generate an equal division of any interval with the chosen number of steps
- set `Modulation Style` (see [Modulation](#manual-modulation); the `MOD` button is under [Performance Controls](#manual-performance-controls))
- edit key colours manually or derive them from a palette (see [Key Colours](#manual-key-colours))
- edit key labels manually or derive HEJI notation from the `HEJI Anchor`, and show or hide equave numbers (see [Key Labels](#manual-key-labels))

### Modulation

`MOD` (*Backquote*, or *°* on some keyboards) starts a modulation:

- a single played or already sounding note becomes the source
- a second, overlapping note selects the target; it does not sound
- the target degree takes the source’s frequency, and the whole scale is transposed accordingly
- `Modulation Style` sets how the layout responds:
  - `Moveable Do / Fixed Layout` shifts the scale’s frequency while keeping the layout and its appearance
  - `Fixed Do / Moveable Layout` keeps the source note in place but gives it the target’s scale degree, re-anchoring the layout
- the `MODULATION HISTORY` palette shows `1/1 Shift`, the total transposition in cents, and lists each modulation: source → target, cents deviation, the number of steps taken, and arrows to take further steps by the same interval in either direction
- once a modulation path returns to zero, delete it with x or keep it for further use
- modulation updates both the sounding relationships and the notation
- the history is a live record of changing reference frames during performance or analysis
- it can be reset globally, returning to the saved tuning

### Key Colours

`Key Colours` sets how note colours appear on the keyboard and in the scale table:

- `Manual` uses stored colours; edit, compare, and commit individual keys in the scale table
- `Auto` suggests colours for JI pitches from their primes, their interval structure, and the Bosanquet layout of diatonic and chromatic notes; you can save custom palettes alongside the defaults
- `Spectrum` spreads a continuous spectrum around a chosen central hue across the scale
- colours from either automatic mode can be committed and then edited manually

### JI Palette by Primes

Key colours identify the prime factors of rational (JI) pitches:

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

Combinations of primes blend and saturate these colours. Automatic JI colours can use your own palettes.

### Key Labels

`Key Labels` chooses what the keys show: `Blank Keys`, `Scale Degrees`, `Scala Data`, `Scale Cents`, `Names`, or `HEJI`. `Equave Numbers` can be toggled for each style.

HEJI labels follow the spelling settings below, with either JI accidentals or tempered accidentals plus cents. Primes above 47 and irrational pitches get tempered notation with cents. Labels follow the current rational reading of the scale and update after tuning edits or modulation; editing a generated HEJI label retunes the scale. HEJI names for non-octave equaves are not yet implemented.

### HEJI Spelling

The `HEJI Anchor (Spelling with 0¢ Deviation)` fields appear in Scale Settings while `Key Labels` are set to `HEJI`.

Set a spelling reference with 0¢ deviation. It need not belong to the scale, but it is defined relative to scale degree 0 (1/1). If that relationship is not a ratio, notation uses tempered accidentals with cents. If it is a ratio, rational scale degrees get HEJI accidentals unless `Tempered Accidentals Only` is selected.

Four linked fields define the reference; editing one updates the others where possible:

- `Notation (Spelling)`: the note name and accidental used as the 0¢ reference
- `Ratio/Cents from 1/1`: the interval from scale degree 0 to the reference
- `Spelling Frequency`: the frequency of the spelled reference
- `Frequency of 1/1`: the frequency of scale degree 0

Changing `Ratio/Cents from 1/1` recalculates the reference spelling but keeps the original spelling of 1/1, even when switching to cents and back to a ratio. Editing Notation (Spelling) sets a new spelling reference.

### HEJI Palette

The `HEJI Notation Palette` builds accidental strings to paste into the scale table. The `12edo` row gives tempered accidentals with manual cents entry. The other rows give exact HEJI accidentals up to the 47-limit, whose cents are calculated from the accidentals and the spelling reference.

`Decimal Places` sets the precision of the cents value, `Copy` copies the notation plus cents, and `Clear` resets the output.

### Scale Degree Filters

`Scale Degree Filters`, above the scale table, holds the tuning's named filters: sets of scale degrees, counted within one equave (the equave is degree 0, and a degree typed above it is folded down). Filters are saved with the tuning, in tuning files and in links. The menu chooses the one active filter for all controllers; each controller applies it in its own way (Lumatone key colours, Continuum raster). `Filter Name` and `Filtered Scale Degrees` edit the selected filter: `Save` rewrites it, `Save as new` adds one, and the arrows reorder the menu. After the scale shrinks, `Trim` removes degrees the scale no longer has. Older filters from before filters belonged to tunings are listed below the tuning's own until saved into a tuning or deleted.

`Auto-Generate from Snapshots` adds a filter for each captured snapshot. With it on, `Select with Snapshot` chooses a snapshot's filter whenever that snapshot plays: from the palette, in manual playback, or in timed playback. Snapshots without notes leave the current filter in place. Both options are global and also appear in the controller panels.

### The Scale Table

The scale table accepts:

- exact ratios such as 5/4
- cents values such as 386.3
- edo steps such as `7\12`
- frequencies in Hz
- HEJI notation when `Key Labels` is set to `HEJI`

It also offers rationalisation suggestions (see [Rationalisation](#manual-rationalisation)), per-degree retuning (see [TuneCell](#manual-tunecell)), and manual key colours.

You can:

- `Sort Degrees Ascending`, keeping degree 0 and the equave in place
- drag a degree number to reorder degrees
- delete a selected degree
- `Add Scale Degree`, which adds copies of the equave as editable placeholders; to shrink the scale, lower `Scale Size` at the top of `Scale Settings`, which extends or truncates the scale

### Rationalisation

Hexatone is built for exploring intonation with rational intervals. Rationalisation suggests rational readings of scale degrees within the current search settings: which simple ratio is closest to a tuned pitch, and how the scale can be read as a JI structure.

There are two modes:

- `Keep existing ratios` rationalises around ratios you have already committed
- `Find new ratios` searches afresh

`Rationalisation Settings` cover symmetric, overtonal, or custom search (an exponent range above and below each prime), the prime and odd limits, and the tolerance in cents.

### TuneCell

The small retuning control beside scale entries and the reference frequency lets you:

- drag sideways for smooth retuning while notes sustain, and hear the change as you go
- tap it to show rationalisation suggestions for that degree; tap again to close them
- compare the change with the original value (⟳)
- keep it (✓), or while comparing, revert to the original (x)

On a phone, swiping up or down over the control scrolls the table instead of retuning.

An unsaved change is dropped, on the keyboard as well, when you type a new value for that degree, collapse `Scale Settings`, sort, move or delete degrees, change the reference frequency, or load another tuning. Unsaved key colours in the scale table are dropped when you collapse `Scale Settings`, rearrange degrees or load another tuning.

## SEQUENCER tab

The sequencer offers three connected ways to play: snapshots play captured note collections, cues trigger events grouped by position, and timed playback follows the full timeline of notes, bars, tempi, and repeats. The concepts are explained under [Sequencing](#manual-sequencing).

- load a built-in sequence such as “FALL”, scroll down to `Edit & Play`
- the sequence starts at position 1.000000 with several events:
  - repeat start (removable)
  - tempo 1/4 = 58 bpm
  - bar with time signature 1/1
  - `Reference` marker: A4 = 441 Hz = 27/16 = HEJI A natural (0¢)
  - snapshot 1: click to select, drag to move, *Option*-drag to duplicate; the selection also appears in `Copy & Insert`, which works on ranges of snapshots
- bars sit between snapshots; other events can go anywhere
- in a selected snapshot:
  - edit note timing, pitch, and expression; the left and right arrows show more fields
  - move a note before or after the snapshot’s position to create cues; a note-on always stays before its note-off, and pitch and expression edits apply to both rows
  - change `Snap` to move a note to another snapshot; *Option*-drag duplicates a note
  - rename the snapshot; the reset button restores the style chosen under `Snapshot Labels`
  - play or stop it, or try arpeggiation
- add bars, repeats, and tempo changes; click a tempo marker’s label to start, join or end a ramp
- in `PLAY FROM`, choose a start with the `BAR`, `SNAPSHOT`, or `CUE` menus and step with their arrows (see [Transport](#manual-transport))
- `TIMED PLAYBACK` plays the sequence automatically; `SPEED` and `PITCH` adjust it
- `Snap Sequence to Current Hexatone Tuning` plays the stored snapshots on the nearest notes of the current tuning; recapture them to compare versions

### User Sequences

The `User Sequences` menu saves sequences to a user library, loads them from disk, saves copies, and exports them. Give each a `Name and Description`. A saved sequence holds its snapshots, note-event edits, bars, tempo and repeat markers, snapshot label mode, name, description, the auto-create-bars preference, and the arpeggiation and legato settings. Tuning snap belongs to the session, not the sequence.

With `Include Sound` checked, `Save`, `Save as copy` and `Export .json` include the sound currently in use. Refresh (⟳) reloads the sequence and its saved sound. The sound stores both DSF ADSR switches independently of the envelope values, so you can leave either envelope off and enable it later.

With `Include Sound` unchecked, **Save removes any embedded sound from the saved sequence**. The current sound and the User Sounds library stay unchanged. Refresh reloads the sequence alone. `Save as copy` and `Export .json` omit the sound from the new copy and leave the original intact.

Hexatone recalls a matching built-in by ID and keeps a full backup in the sequence. If the preset changes or is missing, Hexatone uses the backup without overwriting local sounds. SoundFont files are separate.

Importing one sequence with a default sound opens it when the current sequence has no unsaved changes. Otherwise select it from the menu to recall its sound.

The menu shows three states:

- empty workspace: `Choose a user sequence`
- unsaved draft: the working sequence, marked as unsaved
- saved sequence: a stored sequence, marked when it has unsaved changes

Choosing another saved sequence while the workspace has unsaved changes asks once whether to discard them.

Sequences are saved in format version 7, which needs Hexatone 3.4.0 or later; earlier sequence files still open. The first save of the library in 3.4.0 keeps a copy of the earlier library in this browser.

### Snapshots

- `Capture`, `Append Empty Snapshot(s)` (enter the number of rests beside the button), and `Clear All`
- an empty snapshot serves as a bar rest, a structural position, or a timed sustain
- each snapshot in the event list has a `chord`/`arp` box that sets where arpeggiation applies when `Snapshot Arpeggiation` (in Edit & Play) is set to `Per Snapshot`

### Copy & Insert

- select a range with `Start` and `End`; both are included, and an endpoint beyond the sequence means its last snapshot
- use `Reverse Range` to reverse the passage while keeping the endpoints in ascending order. Entering a descending range automatically checks it when you leave the range fields. For example, 5 to 2 gives 5, 4, 3, 2. Note offsets within each snapshot stay unchanged
- pending choices survive range edits and copying. An incomplete range disables the controls. A single snapshot disables reversal. Applying, moving, inserting, deleting or loading a sequence clears the transformations and keeps the Include choices
- reverse copies mirror included bars, complete repeat sections with their counts, and tempo changes. An accelerando becomes a ritardando
- The Bars, Repeats and Tempi checkboxes below the range choose which markers to include. Each is disabled when the sequence contains no markers of that type. Your choices return when the markers do. Without bars, the range stays exact and `Add Bars Before Snapshots` remains available
- optionally include bars, repeats, and tempo markers; with Bars included, deleting removes the bars inside the range but doesn’t extend to whole bars
- choose transformations before copying, moving or applying. `Reset Note Offsets` sets starts to 0 and ends to 1. `Snap to Current Tuning` writes the snapped pitches and tuning reference into the copy or edited range before transposition. These pitches remain when playback Snap is off. `Arpeggiation` can set all selected snapshots to chord or arp
- `Delete Bars/Repeats/Tempi` removes the checked marker types, and is available only once one of them is checked. `Add Bars Before Snapshots` then fills missing bars using the meter shown beside it. To replace existing meters, select both options and include Bars
- `Transposition` accepts Scala intervals such as `3/2`, `27/28` or `-50.0` cents. Leave it blank for no change. Each reference in the passage moves by the same interval. Ratios preserve exact reference and HEJI anchor relationships where possible. Cents shift the reference frequency. Following snapshots keep their original references
- `Apply Changes in Place` edits the selection. `Undo` and `Redo` cover the last range application, insertion, move or deletion. A new edit to snapshots, markers or arpeggiation mode clears that history
- `Copy` stores the transformed selection and checked markers. Changing the selection or options leaves this copy intact until you copy again
- choose `Insert at` by snapshot position or bar. `Move Selection` moves the current selection directly. Choosing its start applies changes in place. `Insert Copy` inserts the stored copy and keeps it available for reuse. Ranges with bars require a bar boundary
- `Delete All Selected Events in Range` asks first, then removes the exact snapshot range and checked marker types in either direction. A closing repeat or gradual tempo target belongs to the preceding snapshot. Repeats crossing a boundary are preserved

Only complete repeat pairs travel with the selection. Hexatone lists skipped signs and trims crossing tempo ramps to the selected boundaries. The destination tempo resumes after an inserted tempo passage.

#### Create Events

Expand `Copy & Insert` to create individual markers or pairs. Tempo and repeat positions can be fractional.

- **Tempo** — `Add Tempo` sets an immediate value. `Initiate Tempo Change` ends a gradual change from the previous tempo. To set both endpoints, check `Gradual Transition to`. The end position follows the start until edited. At equal positions, `Add Tempo` sets one immediate marker using the end row’s beat and bpm. Enter a later position to enable `Add Ramp`. Positions can be fractional, for example 2.5. Existing endpoint values are updated.
- **Bars** — `Add Bar` uses the entered snapshot position and meter. The automatic bar checkbox in `Snapshots` applies only to newly captured or appended snapshots. Include `Bars` to copy a passage’s meter and spacing.
- **Repeats** — Set the opening position with `Start Marker`. The second position follows the first until edited and cannot precede it. Choose the number of plays (default 2x) and click `End Marker`. To create both markers at once, enter a later end position and click `Add Repeat`. A single end marker can supply an implicit start at the beginning or the previous repeat end.

### Edit & Play

`Names` can be `Note Names`, `Frequencies (Hz)`, `MIDIcents`, `Chord Intervals from Lowest Note (¢)`, `Chord Proportions`, or `Odd Partial Proportions`. Each snapshot’s label can be customised; the reset button restores the generated label.

`Snapshot Arpeggiation` applies only to manual stepping by snapshot. It spreads note-ons and note-offs over the `Initial Spread` time, shaped by `Spread Variation` and `Timing Variation`; timing variation sets how strongly the notes’ positions from timed playback shape the arpeggio. Notes at the same position are arpeggiated upward, although the event list shows the highest note first, as in staff notation. `Decay` is immediate, timed up to 10 s, or sustained; it begins when a new snapshot is triggered and can vary with `Decay Variation`, so the arpeggios of successive snapshots may overlap.

`Legato` stops held notes from rearticulating when stepping or retriggering, and when arpeggiated notes overlap. It can be `Off`, `Per Note`, or `All Common Tones`. Individual continuations can be forced to reattack in the event editor.

`Auto-Scroll` follows manual navigation and timed playback to the bar, snapshot, or cue queued next, and highlights notes as they play. The `SNAPSHOTS` palette also keeps the current snapshot in view when navigating by snapshot or cue, including in timed playback.

`Play Repeats` turns repeat markers on or off.

`Snap Sequence to Current Hexatone Tuning` plays the stored pitches through the current tuning, so a sequence can be heard in another scale without changing its data. Capturing while it is on stores the retuned notes as new snapshots. With no scale loaded, it has no effect. While it is on:

- playing notes highlight the matching visible hexes at their sounding register; the shaded edges follow attacks and releases, including legato and overlapping notes. Stopping or turning snap off clears them. Notes outside the visible layout are not shown. Snapped note names keep their octave numbers.
- `Chord Drift` favours the snapshot’s original interval pattern. It sets the maximum shift up or down, from 0 to 66 cents (default 33); 0 snaps each note to the nearest scale note. The whole snapshot is considered, so later or replacement notes can affect where the opening chord lands. The SNAPSHOTS palette and SEQUENCER share the snap and drift controls.
- chord choices are prepared in the background, upcoming snapshots first. If a choice isn’t ready, or a chord exceeds the search limits, ordinary nearest-note snap keeps playback on time. A late result never changes an arpeggio midway; it is used at the next trigger. Moving a fader retunes the sounding chord live, within the search limits.

A manually triggered snapshot keeps sounding across tab changes; the SNAPSHOTS palette highlights it and can stop it. Cue and timed playback continue in SOUNDS and MIDI, which have the same transport controls as SEQUENCER.

`Sequencer Timbre Control` (on by default) lets the selected timbre controller shape the recorded timbre during playback; the scsynth `Brightness` fader can do so too. For Lumatone it follows the enabled `Mod Wheel` and `Foot Controller` timbre assignments, with soft pickup when both are on; other controllers use CC1. The control scales the saved values rather than replacing them: 0 moves timbre to its minimum, 64 leaves it unchanged, and 127 moves it to its maximum. It affects playback only, never the stored data. Turn it off to keep the recorded timbre.

### Transport

In `PLAY FROM`, choose a starting bar, snapshot, or cue. Choosing a bar or cue prepares and highlights a cue; choosing a snapshot prepares and highlights that snapshot. A number in brackets marks the queued position. Press Play, or step with the snapshot or cue arrows; Play then becomes Pause. Stepping onto an empty cue or snapshot (a rest) keeps the transport active: Play/Pause is greyed out for the rest, and Stop stays available. Pause silences the current item and keeps it selected; Play plays it again. Manual snapshot playback follows `Snapshot Arpeggiation`.

In `TIMED PLAYBACK`, Play follows the sequence clock, tempo changes, and enabled repeats. Pause holds the elapsed time, and Play resumes from it. The clock and bar/beat readouts show the position. `SPEED` scales the tempo from 0.5× to 2×, and `PITCH` transposes by up to ±1200 cents. From (end), Play starts at the beginning.

Both Stop buttons return to the same position and leave playback stopped: at first, the start you selected. Play and Pause share the current position. Switching between cue stepping, snapshot stepping, and timed playback moves the Stop position to where you switched; it stays there until the next switch.

- Manual to timed: select cue 3, step to cue 5, then start timed playback. Stop returns to cue 5.
- Timed to manual: while timed playback is on cue 5, press Next Cue. Cue 6 plays. Stop returns to cue 5, even after further steps.

### Event Row Editing

The left and right arrows page through the event fields: `Snap`, `Offset`, `MIDI¢`, `Hz`, `HEJI`, `Bar`, `Beat`, `Num`, `Den`, `on-vel`, `off-vel`, `pressure`, and `timbre`.

- `Snap`: the snapshot the event belongs to
- `Offset`: the event’s position within that snapshot
- `Bar`, Beat, Num, Den: the same position relative to bars; editing them recalculates the global position
- `HEJI`: a HEJI spelling you can type instead of MIDI¢ or Hz; new notes take their frequency from the Reference and Anchor

### Bar Markers

A bar row shows its global position, bar number, and time signature as beats over beat unit (5/4 is five beats of a quarter note). A bar can be moved or inserted at any snapshot boundary (integer position); event Bar and Beat values update automatically.

### Tempo Markers

Click the tempo label to cycle through **Immediate → Ramp Start → Ramp Join → Ramp End → Immediate**. Each click changes one connection and updates the neighbouring labels.

- **Immediate** sets the tempo at this position.
- **Ramp Start** begins a gradual change to the next marker.
- **Ramp Join** reaches this tempo and starts another ramp.
- **Ramp End** reaches this tempo and holds it until the next change.

The first marker can only start a ramp and the last can only end one. A lone marker stays Immediate. At a shared position, the last marker controls playback.

### Repeat Markers

A repeat row shows its global position, the bar-relative fields, a start or end sign, and, for an end, its repeat count (2x, 3x, …).

Cue playback follows repeats: crossing an end repeat jumps back to its start as many times as the count requires, and note-offs due before the jump still happen. `Play Repeats` bypasses them.

## SOUNDS and MIDI tabs

SOUNDS holds the Built-in & User Sounds fieldset and four built-in engines, which can be used alone or layered. MIDI holds MIDI Setup, MIDI Input, and MIDI Output. Live and sequenced playback continue when switching tabs, and a loaded sequence has the same transport controls here as in SEQUENCER. The computer keyboard keeps playing while you use faders and menus (see [Mouse, Touch, Computer Keyboard](#manual-mouse-touch-computer-keyboard)).

### Built-in & User Sounds

Choose Off, Built-in Samples, Default, Reed Organ, Hammond, Baroque Organ, Harpsichord, Test Tone, or Soft Sine ISO226 from the menu’s Built-in group; your saved and imported sounds appear under User. `Off` turns all four built-in engines off, for playing only through MIDI output; the engines stay ready, so switching one back on sounds at once. `Built-in Samples` plays only the Built-in Samples engine, with the Reed (9 Harmonics) instrument. A sound stores each engine’s enabled state, instrument, levels, envelopes, and expression settings. Turning an engine off and on keeps its working settings.

- `Save` updates the selected user sound; `Save as copy` creates a new one. Built-in sounds can only be saved as copies.
- An asterisk after the name marks unsaved edits, also in the menu; ⟳, or choosing the same sound again, restores the saved settings.
- When a sound uses a SoundFont it is not playing, a line below the buttons names it: FluidSynth is off, or the bank is not in this browser.
- `Open File(s)` imports sound JSON; `Export .json` saves the current named sound.

Sound JSON version 4 names every setting after its engine: `dsf_…`, `samples_…` (Built-in Samples), `fluidsynth_…` and `sc_…` (SuperCollider). Each engine has `…_enabled` and `…_timingOffsetMs`, and all of its settings sit in `settings`, including `samples_volume`, `fluidsynth_volume`, `fluidsynth_reverb` and the three `fluidsynth_…SmoothingMs` times; `soundfont` names only the bank, its preset and its fallback. Values use the slider readouts for every engine and for the DSF expression profiles. Volumes are fader positions as the sidebar shows them: `dsf_volume`, `samples_volume` and the SuperCollider layers (`sc_pluckVolume` and so on) from 0 to 1, `fluidsynth_volume` and `fluidsynth_reverb` from 0 to 127. For example, `dsf_pressureToVolumePeakDb` accepts 0 to 12 dB, `dsf_pressureToVolumeCurveExponent` uses 1 for Linear, and `dsf_pressureToTimbreOffset` accepts −0.5 to +0.5 with 0 for Off. Velocity to volume uses the positive magnitude of the ±dB range, velocity to timbre uses the offset magnitude, and velocity to attack and release use the ×/÷ factor (1 for Off). Timbre tilt frequency is in Hz, phase in degrees, and envelope times in ms. Percentage fields use displayed percentages, including volume sustain up to 200% and timbre peak/sustain offsets from −100% to 100%. Nested mode profiles use the same names without the `dsf_` prefix. Shared controls follow the active expression mode on import. Versions 1 to 3 still import; in versions 2 and 3, `dsf_volume` holds the output level (0.35 at the top of the fader). An extracted SoundFont preset is saved by its original bank and program so the sound can be opened on another device with that bank.

Each enabled engine has a `Timing` fader below its switch (in the SoundFont Player, below `Preset`; in SuperCollider, below `Server` and above `Pluck`; −50 to +50 ms, in 0.1 ms steps; it reads Off while all four engines are at 0) for lining up attacks when engines are layered, for example a sharp sample attack against a SuperCollider pluck. Positive values make that engine sound later, negative values earlier. The engine with the lowest setting sounds at once and the others wait for the difference, so live playing gains latency equal to the spread between the highest and lowest settings. Releases move with their attacks, so note lengths are unchanged; pitch bend, pressure and timbre are not shifted. With a single engine, Timing has no effect. Timing is saved with the sound (`…_timingOffsetMs` in sound JSON).

The engines' volume faders share one response: halving a fader lowers the level by 12 dB, so the low end of its travel stays fine-grained (0.01 is about 80 dB below full). The DSF, Built-in Samples and SuperCollider faders run from 0 to 1, and the SoundFont Player's `Volume` from 0 to 127. At the same position, the DSF and the SuperCollider Saw layer play at about the same level. How loud an engine plays at a given position still depends on the instrument, preset or layer.

SoundFont files are stored separately: recall uses a browser copy if there is one, or asks you for the bank. Default and Baroque Organ use the full Organ bank on desktop, for its larger set of presets, and the smaller Gedackt and Principal banks on phones and tablets; each uses the other bank when its preferred one is not in the browser. Recalling a sound doesn’t change the tuning or MIDI connections.

`Export & Reload Options`, at the top of the HEXATONE, SEQUENCER, SOUNDS, MIDI and BIND tabs, holds `Export Workspace` and `Import Workspace` (see [Libraries and Workspace Files](#manual-libraries-and-workspace-files)) and, below a divider, `Restore on Reload`. It chooses what a reload brings back: `Tunings`, `Sequences`, `Built-in Sounds`, `Keep downloaded SoundFonts`, `MIDI settings` and `Keybindings`. All are on by default, and each tab shows the same choices. `Select All` and `Select None` change them together. Reloading with `MIDI settings` unchecked resets MIDI routing and controller preferences for all controllers, including disconnected devices. Bypass Bend starts off, so pitch bend is active. With MIDI restoration enabled, each controller recalls its saved preference.

### Libraries and Workspace Files

Tunings, sequences, sounds and keybinding sets are stored in four user libraries in this browser.

- **Open File(s)** adds items to a library. Hexatone numbers conflicting names and reports unreadable entries. Opening a workspace file here imports only the corresponding library. User Tunings also accepts Scala `.scl` and `.ascl` files and folders.
- **Export** writes the current item to a file, offering to save changes first.
- **Export All Tunings**, **Export All Sequences**, **Export All Sounds** and **Export All Keybindings** each write only the named user library to one file.
- **A–Z** sorts items alphabetically. **Custom** lets you arrange them using ↑ and ↓. Next/Previous keybindings follow the menu order.

**Export Workspace** saves all four user libraries and their current selections in a single JSON file. With `Automatically save current tabs` enabled, Hexatone saves edits to the libraries first. Otherwise, the file includes only previously saved versions.

**Import Workspace** previews the file before making changes. Choose `Add`, `Replace` or `Skip` for each library. Replace requires confirmation. Add recognises identical items already in the library. Imported keybindings follow renamed tunings and sounds.

- **Use the file's library order** restores the exported ordering.
- **Load Tabs** opens the selected tuning, sequence and sound.
- **Load Keybinding** activates the selected keybinding set.

MIDI configuration, browser preferences and SoundFont files are stored separately. Load any required SoundFonts on the destination device.

### Built-in DSF Synthesis

Enable `Use Oscillator` for a polyphonic additive sound. The fieldset arrow shows the envelope and velocity controls.

`Phase` (0–180°, below Timing) mixes a second copy of each note's waveform, shifted by that phase, into the first. Harmonic n is scaled by |cos(n·phase/2)|: small settings thin the sound gently, 90° removes the 2nd, 6th, 10th… harmonics, and 180° removes the fundamental and every odd harmonic, leaving the timbre an octave up. At Off the sound is unchanged. `Phase Random` gives each new note its own phase, up to that far either side of the Phase setting; each note keeps its share, so moving either fader moves every sounding note. Changes glide smoothly on sounding notes. `Pressure → Phase` (with the other pressure routes, ±180°, Off at the centre) adds pressure × that amount to each note's phase, using the same pressure as Pressure → Timbre; it is inactive in Bypass and kept per Expression mode. `Phase Level Compensation` (on by default) restores the loudness lost to cancellation, by up to 12 dB. Phase is saved with the sound (`dsf_phaseDegrees`, `dsf_phaseRandomDegrees`, `dsf_phaseLevelCompensation`, `dsf_pressureToPhaseDegrees` in sound JSON).

Below the Timbre ADSR, between two dividers, the three smoothing faders `Minimum Smoothing` (0–100 ms), `Volume Smoothing` and `Timbre Smoothing` (0–500 ms, off at 0) smooth continuous changes, as for FluidSynth. Every built-in sound, and any sound file without these settings, uses Minimum 20 ms, Volume 80 ms and Timbre 80 ms; double-clicking a fader returns it to that value. Volume Smoothing covers the `Volume` fader and Pressure → Volume; Timbre Smoothing covers `Timbre`, `Timbre Tilt Frequency`, `Timbre Tilt Amount`, Expression Y and Pressure → Timbre. A full-range move takes the smoothing time and smaller moves proportionally less, but never less than `Minimum Smoothing`. An enabled time cannot be set below the minimum, and raising the minimum raises it; a time at 0 stays off. With both times off, `Minimum Smoothing` is greyed out and has no effect. Each new value glides from the sound at that moment. Attacks, the ADSRs, generated Y/Z, note-off and `Release Amount` accents stay immediate, and `Timbre Lag` still applies on top for pressure: the longer time wins. The settings are saved with the sound (`dsf_volumeSmoothingMs`, `dsf_timbreSmoothingMs`, `dsf_minimumSmoothingMs`).

`Expression` sets how a note responds:

- `Bypass`: fixed Volume and Timbre
- `Envelopes`: the Volume and Timbre ADSRs, with their velocity routes
- `Pressure`: both ADSRs are bypassed. `Velocity → Volume` and `Velocity → Timbre` set each note’s maximum level and brightness, and pressure moves the volume from silence up to that maximum. `Velocity → Attack` and `Release Velocity → Release` are inactive.
- `Handoff`: the envelopes start in control, and `Pressure → Timbre` acts on top of the Timbre ADSR throughout. Only volume hands off: pressure takes over when its response reaches the live Volume envelope level (Sustain above 100% included), and the envelope pauses there. The pressure curve is anchored to that level and spans to its configured peak over the pressure range. Note-off starts the Volume release from the current pressure-controlled level; the Timbre ADSR releases normally. Velocity → Attack and Release Velocity → Release stay active for their stages.

Controls shared by several modes keep their values when you switch, for example `Pressure → Volume (Peak)` and Velocity → Volume. ADSR settings are kept while Pressure mode hides them.

- `Volume` sets the level (0.5 by default, at the level of the Saw layer at 0.5); `ISO-226 compensation` balances loudness across registers (0% is off).
- `Partials` sets the number of harmonics; `Timbre` moves from a sine wave towards a brighter spectrum.
- `Timbre Tilt Frequency` (20 Hz to 20 kHz) is the neutral point of a smooth, logarithmic timbre curve, and `Timbre Tilt Amount` sets its maximum change, up to ±0.5 Timbre units. Positive amounts darken notes below the frequency and brighten notes above it; negative amounts reverse this; the centre is neutral. Both stay visible when the section is collapsed.
- `Volume Envelope` enables the volume ADSR; Sustain can reach 200%. Turning it off keeps its settings.
- `Timbre ADSR` shapes brightness separately. Its peak and sustain offsets are relative to Timbre: negative values darken, positive values brighten.
- `Velocity → Volume` and Velocity → Timbre set how playing dynamics affect level and brightness.
- `Velocity → Attack` scales both ADSR attack times, and Release Velocity → Release both release times. At 100%, the lowest velocity makes them four times longer and the highest four times shorter, with no change at 64; at 50% the factor is 2. The response is gentle around 64 and steeper towards either end.
- `Pressure → Volume (Curve)` shapes the pressure-to-volume sweep. The centre reads `Linear`; the left end, `Favours low`, gives lower output; the right end, `Favours high`, gives more volume at intermediate pressure. Positions in between show the curve exponent.
- `Pressure → Volume (Peak)` adds a boost along a cubic curve towards deeper pressure: +6 dB at the fader’s midpoint, +12 dB at maximum, as shown on the fader. In Envelopes mode it multiplies the envelope-shaped level, or the base level when the ADSR is off.
- `Pressure → Timbre` is bipolar: the centre is neutral, left makes pressure darken the sound, right makes it brighten. At either end, full pressure (127) shifts Timbre by −0.5 or +0.5; zero pressure has no effect. A smoothstep curve gives half the offset at 50% pressure, rising towards deeper pressure.
- `Expression (Y/Mod/Foot)` changes timbre.
- On note-off, an enabled Volume ADSR releases from the current sounding level, using its Release time and release velocity; `Release Amount` can still accent the timbre.

Times are in milliseconds. `Timbre Lag` is linear from 0 to 1000 ms; its midpoint and double-click reset are 500 ms. Hold *Shift* while dragging an envelope-time fader for fine adjustment.

### Built-in Samples

Enable the sample engine, choose an `Instrument`, and set its `Volume` (0.5 by default, 12 dB below full). The library includes simple harmonic timbres and sampled instruments for testing and sketching. When you change instruments, held notes keep their sound and new attacks use the new instrument once it has loaded.

### Built-in SoundFont Player

`Load SoundFonts` manages the bank library. `Current SoundFont` selects the bank to play, and `Preset` the instrument within it. Current SoundFont lists only banks that are loaded or available here; until there is one, it and the controls below it are hidden. Both menus show the same bank status:

| Menu label | What you can do |
|---|---|
| Bank name | A hosted bank: `Download to Hexatone` adds it to the browser; `Download to Device` saves the file. `Import Local SoundFont(s)`, above the menu, adds local .sf2 or .sf3 files. |
| (available) | The browser has a copy. `Load` prepares it for smooth switching in performance; selecting it in Current SoundFont plays it. |
| (loaded) | The bank is in player memory and is chosen at once, even while another bank waits to load. `Unload` releases it when safe; `Remove` also deletes the browser copy. `Save Current SoundFont` saves the playing bank to your device. |

Before a performance, load your banks and check `Memory` (used of the budget). `Unload All` and `Remove All` beside it act on every loaded bank and every browser copy; each appears only when there is something to act on. The estimated bank budget is 3 GiB on desktop and 1 GiB on iPhone and iPad. Android uses 512 MiB below 4 GB of reported memory, 1 GiB from 4 GB, and 2 GiB from 8 GB. When Android does not report memory, the budget is 1 GiB. A loaded bank counts about its file size; while it loads it needs twice that. When a new bank needs more space, the player can unload older eligible banks, but only once no note sounds.

If a sound needs a SoundFont that this browser doesn't have, a notice offers `Load SoundFonts`, `Don't use FluidSynth`, or `Dismiss`. After `Don't use FluidSynth`, sounds still load with their other layers, and `Built-in & User Sounds` names the SoundFont each would use. Turning `Use FluidSynth Sounds` on again ends this.

Selecting a sound chooses its bank automatically when available. With `Change patches immediately and rearticulate` off (the default), new notes use the new patch and held notes finish with their old timbre. Turn it on to retrigger held notes once the new sound is ready. If a bank still has to load, release the notes or use `Release Sustain` in the alert, or use `Load Now`: it releases every note and loads the bank. While a sequence plays the button reads `Stop Playback & Load`; it also pauses playback where it is, and `PLAY` continues from there. If the alert says a bank is too large for the device, choose it in `Current SoundFont` to load one preset.

Turning off `Use FluidSynth Sounds` mutes the engine; `Shut Down FluidSynth`, left of the checkbox, frees its memory and hides the rest of the player until FluidSynth is turned on again. While FluidSynth is off and its section is collapsed, the bank library is hidden too; expand the section to reach it. On restart, the player reloads the previously resident banks from browser copies. Enable `Keep downloaded SoundFonts` to retain browser copies across reloads. When it is off, keep a file on your device if you need it later.

`Volume` (MIDI CC7, 0–127, 100 by default) and `Reverb` set the mix. Expand the fieldset for `Minimum Smoothing` (0–100 ms), `Pressure Smoothing` and `Expression Y Smoothing` (0–500 ms, off at 0). As for DSF, an enabled time is never below the minimum, and the minimum is greyed out while both times are off. Each SoundFont determines how its instruments respond to expression.

### Built-in scsynth

Enable `Use SuperCollider Sounds` and select SuperSonic 0.106 under `scsynth Server` to run the Pluck, Saw, Reed, Buzz, and Formant layers in the browser, with the DFM1 filter. Each layer has its own level (0.5 by default, 12 dB below full); 0 turns it off. Reed starts at 0. `Brightness` also responds to the assigned wheel or pedal.

The fieldset toggle reveals `Release Envelope`, `Release Time`, and `Apply release envelope to Rastered Glissando only`, which shorten or blend the release of Pluck, Reed, Buzz, and Formant. Turn off the raster-only option to apply them to ordinarily played notes. `Retrigger Buzz + Formant while held` repeats the swells of held notes.

### OSC

For an external SuperCollider server, select `Local via OSC Bridge` under `scsynth Server`. This needs a local copy of Hexatone, the matching SuperCollider patch, and a running bridge:

```sh
yarn osc-bridge
```

The default `Bridge URL` is `wss://127.0.0.1:8090` and needs a [trusted local certificate](./DEVELOPER_QUICKSTART.md). Paste the token printed by the bridge into `Bridge pairing token`, then leave the field to connect. The token lasts for the tab session; restarting the bridge creates a new one. To run Hexatone locally as well, use `yarn start` in another terminal; `yarn build-bridge` builds a standalone bridge app. The SuperCollider patch runs one server per layer on ports 57101–57105; a bridge built before Reed was added must be rebuilt, and a running patch restarted, for Reed to sound.

See the [Developer Quickstart](./DEVELOPER_QUICKSTART.md) for local setup, and [the supplied SynthDefs](./Synths/SuperCollider-OSC/LumatoneSynths.scd) for the SuperCollider controls.

### Audio Recovery

If audio has not started or has stopped, for example after the device sleeps, the audio banner asks you to tap anywhere; the next tap or key press starts it. In a desktop browser other than Safari, audio that stops after you have used the page restarts on its own when you return to it, and the banner appears only if that fails. If a single engine fails there while the others keep playing, only that engine restarts and the others play on; FluidSynth reloads its SoundFont at the next pause in playing, and until then the banner says `FluidSynth waiting for notes to end…`. Elsewhere the banner asks for a tap, which restarts every engine. After a reload, audio and the remembered SoundFont start without a tap when the browser allows the site to play sound; otherwise the banner asks for one. If an engine fails to start, the banner offers `Retry` and `Report`, which saves diagnostics. `Dismiss` hides the banner.

### MIDI Setup

WebMIDI is optional, and SysEx access is a further option. WebMIDI adds:

- external MIDI input
- controller auto-detection and geometry support, with manual override
- LED colours on supported devices
- MTS and MPE output

Without SysEx, MTS tuning and two-way communication with Lumatone and Exquis are disabled, but controller input and MPE still work. Without WebMIDI, Hexatone still works as an on-screen instrument and scale workspace.

### MIDI Input

The fieldset starts collapsed, still showing `Input Port`, `Controller Geometry` with its information, `Input Mode`, and the relevant anchor and sequential-mode controls.

Hexatone:

- responds to standard keyboard input on all channels
- handles MPE per-note expression: pitch bend (X), channel pressure (Z), and CC74 timbre (Y)
- knows isomorphic and 2D controller geometries, with single- or multichannel layouts
- recognises controllers automatically, and allows manual geometry selection and override (sequential or bypass)

Input Mode has three settings:

- `MIDI to Hex Layout` treats the controller as a surface where position matters: consecutive MIDI notes play successive scale degrees
- `MIDI to Nearest Scale Degree` treats incoming pitch, with MPE X, as material to map onto the scale, always taking the nearest degree however far it is
- `MIDI with Incoming Tuning` plays each note at the pitch it arrives with, bypassing the scale and the layout, as the SEQUENCER plays a sequence

`MIDI with Incoming Tuning` is for another program or a sequence that sends its own tuning. MIDI Tuning Standard messages (single-note tuning, real-time or not, bulk dumps and scale/octave tuning) set the pitch of each note number, and retune notes already sounding. With MPE input, each note plays at its note number in 12-EDO plus its own pitch bend, scaled by `MPE Pitch Bend Range`. Without MPE, notes that have no MTS tuning play in 12-EDO. The `Incoming Tuning` line below the selector shows which source is in use. The octave buttons still transpose. No key lights up on the canvas, because the pitches need not belong to the scale, and incoming notes neither start nor take part in a MOD; MOD still works from the canvas, the computer keyboard and touch. The built-in sounds and MIDI Output play the incoming pitches, so an MTS source can, for example, drive an MPE synth, or the reverse. `Snap to Current Hexatone Tuning`, below the selector, plays each incoming note on the nearest key of the current tuning instead, and lights it, as in MIDI to Nearest Scale Degree; incoming notes still take no part in MOD. Switching it while notes are held restarts them in the new mode when `Change patches immediately and rearticulate` is on; otherwise held notes keep sounding as they are and new notes follow. It can be bound in BIND.

Input Mode is remembered per controller. 2D controllers default to MIDI to Hex Layout; Haken Continuum (1D pitch glissando) defaults to MIDI to Nearest Scale Degree. Each controller also keeps its own pitch bend and wheel settings: Pitch Bending Interval, MPE Pitch Bend Range, Bypass Bend, the MPE member channels and manager channel, Channel Pressure → Most Recent Note and its Pressure Fade, Pitch Wheel → Most Recent Note, the handoff portamento and its time, and the Pitch Wheel Range. On controllers with separate modes, such as LinnStrument 2D and bypass, each mode keeps its own values. A keyboard Hexatone does not recognise plays as Generic Keyboard, without MPE input; for an MPE controller it does not recognise, choose `Generic MPE` under `Controller Geometry`.

Set `MPE Pitch Bend Range` to match your controller in semitones. At 48, a quarter of the positive bend range raises the pitch by 12 semitones. For a different musical span, enable `Custom Pitch Bending Interval` and enter a ratio or cents value. Reverse a bend with a reciprocal ratio such as `27/28` or negative cents such as `-63.0`. Scala fields accept a decimal comma and display a period. A controller that already had its own interval saved starts with this option on. Nearest Scale Degree still uses the hardware range to identify the starting note. A range of 0 disables both ordinary and custom bends. Continuum uses its own glide controls.

### Controllers

Recognised controllers include:

- AXIS-49
- Haken Continuum
- Exquis
- LinnStrument
- Lumatone
- Tonal Plexus
- standard keyboards

Support varies by controller; each device’s geometry is preserved where it helps in playing microtonal scales. MPE polyphony is kept when the chosen output supports it.

With non-MPE input and `Pitch Wheel → Most Recent`, `Pitch Wheel Handoff Portamento` glides the bend back to an older held note when the newest is released. It is on by default at 60 ms; `Portamento Time` ranges from 0 to 500 ms. The glide starts slowly and accelerates. Moving the wheel during a glide updates its destination without restarting it or extending its time. New attacks and wheel movements outside a handoff stay immediate. MPE per-note expression is unaffected.

With a Generic MIDI Keyboard, `Channel Pressure → Most Recent Note` (above the Pitch Wheel option, off by default) sends channel pressure only to the most recently played note: as its Pressure on the built-in sounds, and as that note's own pressure on MIDI outputs (poly pressure for MTS, channel pressure on its channel for MPE). A new note starts at the pressure you are holding; earlier notes keep the pressure they had, so replaying a note lets you revoice a held chord. Releasing the newest note hands the pressure to the one before it: that note fades from its own pressure to the pressure you are holding over `Pressure Fade` (shown when the option is on; 0–1000 ms, default 100 ms, 0 jumps at once). Pressure changes during the fade move its end point without lengthening it. Off, every note follows channel pressure, and MIDI outputs receive it as is. The option never applies to MPE input, where pressure is already per note.

`Bypass Bend`, where pitch bend is available, keeps tracking the incoming bend without applying it. Turning it on glides back to the unbent pitch; turning it off glides to the current bend. It is remembered for each controller and set to that controller's value when you select it (off for a controller used for the first time).

Newly activated outputs receive the last timbre value received from the selected controller before held notes join them, so you don’t need to move the wheel or pedal again. Output-specific mappings apply, including the optional `Eagan Brightness / Tilt EQ`. Hexatone cannot know a controller position the device hasn’t sent yet.

### Lumatone

Lumatone has two modes. The default is 2D-geometry-aware: it uses a custom layout matching the key numbering of a standard Lumatone .ltn file. Notes 0–55 run left to right and top to bottom in each of five blocks, each on its own MIDI channel (1–5). From this, Hexatone knows exactly which physical key is played, maps it to the canvas, and follows changes of tuning and modulation. Key colours are sent according to the chosen `Anchor Note`, so Lumatone always matches the screen.

In the Lumatone panel, `Scale Degree Filters` shows the active filter (see the HEXATONE tab), which limits the keys that are lit; choosing from this menu changes the filter for all controllers. `All Keys Dark` turns every key off and is a Lumatone setting only. `Apply Filter to Lumatone Key Colours` turns the filter on or off for the Lumatone. `Include Degree 0` adds degree 0 as a reference to the Lumatone's snapshot filters. With `Send with Snapshot` (the same setting as `Select with Snapshot`) a snapshot's filter is also sent to the Lumatone when that snapshot plays.

`Mod Wheel → Timbre` (CC1, on by default) and `Foot Controller → Timbre` (CC4, off by default) drive the timbre mapping of the active outputs. With both on, soft pickup prevents jumps: the inactive control takes over when it reaches or crosses the current value. Foot-controller values are calibrated first: 18 and below become 0, 125 and above become 127, scaled linearly in between. An unassigned foot controller still forwards CC4 with this calibration. Turning off Mod Wheel → Timbre removes the wheel’s CC1 timbre route.

`Automatically Send Layout and Colours` is on by default; it works once Hexatone has found both the Lumatone's input and output. Turning on automatic sending in 2D mode sends the layout and colours together. This also happens when a saved automatic-send setting meets a newly selected or detected Lumatone, and when leaving 2D bypass. Later colour changes are sent automatically. In 2D bypass, sending the layout is manual.

`LED Brightness` and `LED Saturation` adjust the colours from 0 to 200%, with the original colours at 100%. Brightness 0% turns the LEDs off; saturation 0% makes them grey. The settings are saved, apply after colour matching, and don’t change the screen palette. Moving either fader updates the last layout Hexatone sent, including a manually sent bypass layout. Firmware 1.5.0 or newer updates colours in bulk; older firmware updates keys one by one.

Alternatively, bypassing `2D Geometry` makes a traditional multichannel layout available, in which MIDI notes and channels represent scale degrees and equave transpositions, for use outside Hexatone. Hexatone computes it from the current 2D geometry: choose the central channel for untransposed playback (default 4), send it to Lumatone, and edit it further in the Lumatone Editor. In 2D bypass, Hexatone works with traditional single- or multichannel layouts but cannot tell which physical key is pressed, so automatic colours and screen correlation are unavailable.

### LinnStrument

With LinnStrument 2D geometry bypassed, `X Spike Reduction` filters isolated pitch-wheel jumps, especially at finger lift. Higher values catch smaller jumps. A large movement needs a second bend message to confirm it. Bypass defaults to 0 for raw input. Try 25 to reduce lift spikes. The setting is remembered separately for each mode.

LinnStrument User Firmware mode adds `Row Glide Shaping`, `X Spike Reduction`, and `X Input Smoothing` to steady expressive pitch input under light pressure. Spike reduction preserves full 14-bit X resolution at every setting. With row glide following scale/geometry, each note starts at the pitch where the finger lands: Hexatone waits for the pad's first finger position, which the LinnStrument sends about 4 ms after the note, and starts the note at the pad centre if none arrives within 15 ms.

In sequential (bypass) mode, `Channel Allocation` controls MPE automatically. The default `Channel Per Note (MPE)` uses a 48-semitone hardware range and a custom 1600-cent interval. Uncheck `Custom Pitch Bending Interval` to follow the hardware range directly. Single Channel and Channel Per Row turn MPE off.

With Channel Per Note selected, MIDI In accepts notes on every channel by default (`Manager Channel` Off, members 1–16), so the LinnStrument plays whatever its own MIDI settings are. A zone you set yourself is kept. MIDI In’s `Manager Channel` is separate from the MPE output’s.

### Exquis

Exquis needs firmware 3.0.0 or newer, so that Hexatone can send LED colours and set up MPE for landscape playing with `App Mode`. If Exquis doesn’t behave as expected, check the browser console, which reports when a firmware update is needed.

`Hexatone Layout Override` in the Exquis input settings enables separate `Right-Facing Steps` and `Right-Downward Steps` (defaults 5 and 6). While Exquis is the selected geometry, they override the tuning’s layout, including the canvas and key colours; edits wait until held Exquis keys are released. Turning the override off restores the tuning’s Exquis steps, or its ordinary steps if it has none; the override values are kept for reuse.

A tuning can specify `exquis_rsteps`, `exquis_drsteps`, and `exquis_anchor_note`. They apply when the tuning is loaded with Exquis selected, or when Exquis is selected later; other controllers use the ordinary layout. The override takes precedence over both. Saving a user tuning while Exquis is active stores the visible steps and anchor in these fields, including steps set with the override; the override switch and its preferences are not saved with the tuning. The HEXATONE layout fields show and edit the active steps, matching the canvas; editing an Exquis-specific layout leaves the ordinary layout unchanged.

In Exquis App Mode:

- the octave buttons shift by one equave; white marks the centre, yellow-to-red shades lie below and green-to-violet above, with a brighter flash on press
- the toggle button with a single dot controls `Bypass Bend` (CC32): green means bend on, red means bypassed
- the button with round arrows is a momentary sustain (CC33 by default)
- the four-circle button moves the anchor to the last played key; held sounds continue without rearticulation

Button assignments and lighting are restored when App Mode resumes after the browser loses focus.

`Enable MPE Input` changes expression processing without changing `Input Mode`. With MPE off, Exquis pitch bend is ignored and its pitch-bend controls are hidden. The arpeggiator appears only for MPE input in 2D layout mode, not in nearest-scale-degree or sequential bypass modes. Its patterns are `Order` (default), `Up`, `Down`, `Convergent`, `Divergent`, and `Note Repeat`.

### Haken Continuum

`Continuum X Glide` has two modes, which a CC pedal (default CC67) can switch momentarily:

- `Rastered Attack + Pitch Bend`, shaped by `X Glide Shaping`
- `Rastered Notes`, with `Pressure → Velocity`, `Minimum Note Duration` (up to 200 ms, for more overlap with slow sounds), `Minimum Retrigger Interval`, and `Raster Stability`

`Raster Attack Suppression` holds each new Rastered Notes attack on its tuned degree before X movement can trigger another raster note (default 80 ms; 0 ms turns it off). Pressure and timbre stay continuous, and generated raster notes don’t restart the interval. When the pedal switches an already bent note into raster mode, the note keeps its bend until it reaches a raster point.

`Continuum Raster Filters` shows the active Scale Degree Filter (see the HEXATONE tab); choosing from this menu changes the filter for all controllers. With `Apply Filter to Raster` on, the filter constrains attacks and retriggers in Rastered Notes. `Include Degree 0` adds degree 0 to the Continuum's snapshot filters. `Apply Raster in Pitch Bending Mode` also applies the filter to attacks in Rastered Attack + Pitch Bend. Separately, `Shape X Glide to Raster` uses the filtered degrees, rather than every degree, as the stability centres for X Glide Shaping.

The MIDI Input `MPE Pitch Bend Range` sets the incoming scaling; for Continuum it defaults to 96 semitones and keeps explicit edits. On any MPE controller, 0 means no incoming bend. Input is expected in MPE+ format: normally a bend range of 96, with CC87 giving a one-shot high-resolution LSB for pitch bend, CC74, and channel pressure (X, Y, Z). Optional MPE+ pitch-bend output adds high-resolution CC87 data; turn it off if an older MIDI connection can’t handle the extra messages.

### MIDI Output

Collapsed, the fieldset shows the four output switches and the main fields of enabled outputs; expand it for descriptions and the MPE+ and pitch-bend settings. Enabling an output expands the fieldset; disabling one leaves it as it is. Monophonic and MPE need MIDI enabled; MTS also needs SysEx access.

- `Monophonic Single-Channel MIDI` (see below)
- `MTS Real-Time Tuning` (MIDI Tuning Standard): instead of a fixed tuning map, each note gets a slot and is retuned on the fly, allowing up to 128-note polyphony in scales of any size across the whole MIDI range. Sent to MTS-ESP Mini Master, it also retunes instruments that don’t support SysEx tuning.
- `MTS Bulk Dump Tuning Maps` for legacy synths (128 notes at a time)
- `MPE` (MIDI Polyphonic Expression), in two styles:
  - `Ableton compatible`: unique MIDI notes, with a 48-semitone pitch-bend range
  - `MPE standard`: nearest MIDI notes, with a user-defined pitch-bend range

In MPE, CC74 carries per-note timbre and channel pressure per-note pressure. `Manager Channel` 1 or 16 carries controllers and Eagan Matrix settings for the whole zone; with `None` they are not sent, since member channels carry per-note expression. The pitch wheel bends each note on its own member channel, at the Pitch Wheel Range (or interval), so it also works with receivers that ignore a manager-channel bend. `Send Pitch Bend Range` announces a zone from the manager through the outermost member channel (for example 2–8 for members 5–8), as MPE zones must be contiguous; Hexatone plays only the member channels shown. The MPE output always uses the Message Style and ranges shown here, whatever controller is connected to MIDI In. `MPE+ PB` adds CC87 low-bit messages for higher-resolution pitch bend on compatible instruments; it produces a dense MIDI stream and suits only fast interfaces.

Built-in sounds and OSC can be layered with any of these outputs. With an output enabled, `Timing` shifts the attacks sent to external MIDI, for lining up an external synth or DAW with the built-in sounds; it works like the engines’ Timing faders (see [Built-in & User Sounds](#manual-built-in-user-sounds)) and is kept with the MIDI settings.

### Monophonic Single-Channel MIDI

This output sends the most recent held note to its own `Port` and `Channel`; releasing it returns to the most recent earlier held note. Other outputs keep their polyphony.

Set `PB Range (semitones)` to match the receiving instrument (default 2). Hexatone sends the pitch-bend-range RPN, but instruments that ignore it must be set manually. Use a different port or channel from other outputs to avoid conflicting bends and notes.

With `Portamento` on, overlapping notes keep the sounding carrier note whenever the next pitch fits its bend range. `Portamento Time` (default 80 ms; 0 is off) sets the transition time for pitch, timbre (CC74), and channel pressure, including returns to earlier held notes. Non-overlapping attacks retrigger immediately. When a new carrier is needed, Hexatone picks one that covers as many held pitches as possible, favouring recent notes.

`Map MPE ExpressionY (CC74) to` chooses the outgoing controller by number and name (default 74 — Brightness), also during portamento, for this output only. Bank select, RPN/NRPN, data entry, portamento note selection, velocity prefix, and channel-mode messages are excluded; saved choices among them fall back to CC74. Undefined and LSB controllers remain available for instrument-specific mappings. The receiving instrument must support the chosen controller and channel pressure.

Transitions are timed independently of the screen, so they continue when the canvas isn’t animating; browser suspension can still interrupt them.

### Eagan Matrix

The Eagan Matrix is a programmable synthesis engine designed for XYZ control from instruments such as Osmose and Haken Continuum. The MPE output settings include controls for it:

- `Auto-Generate MPE YZ` generates per-voice timbre (Y, CC74) and pressure (Z, channel pressure) envelopes from attack velocity and later polyphonic pressure, including release shaping from note-off velocity. It applies to live input and stored sequences.
- `Pedal/Wheel → Brightness + Tilt EQ` maps the selected timbre controller to `Brightness` and `Tilt EQ` and moves their faders. For Lumatone it follows the enabled wheel and foot-controller timbre options, including their calibration and soft pickup; other controllers use CC1.
- `Brightness` sends CC13, Tilt EQ CC83, `Pre Level` CC26, and `Post Level` CC18. These four faders range from 0 to 127 (default 64). Turning on Auto-Generate MPE YZ also sends their values, so the Eagan Matrix starts from the displayed state.

The pedal/wheel option is independent of `Sequencer Timbre Control`: it sets the Eagan Matrix’s global brightness and tilt, whereas the sequencer option shapes the saved per-note timbre. Either or both can be on.

## BIND tab

BIND assigns MIDI controls and computer keys to faders, switches, menus and performance commands. `Computer Keyboard Plays Canvas`, at the bottom of Built-in & User Keybindings, switches the note keys and built-in key commands on and off; *F8* and the keyboard icon beside the canvas do the same (see [Mouse, Touch, Computer Keyboard](#manual-mouse-touch-computer-keyboard)). *F8*, *Shift+Space* (sustain latch), and *Delete* or *Shift+Backspace* (PANIC) work at all times. A binding on a built-in key overrides it, with a warning when you assign it; *F8* and *Shift+Backspace* cannot be overridden. With the switch off, the keyboard is free for your own bindings.

### Assign a Control While Playing

1. Right-click or Option-click a fader or checkbox. To bind a specific sound, select it in `Built-in & User Sounds`, right-click or Option-click the menu itself, and choose `Recall User Sound`.
2. Choose `Listen for keybinding…`, or choose an action when binding a menu. Then move the MIDI control or press a computer key. For MIDI, enable WebMIDI and connect the controller first.
3. Check the captured source. For a fader, choose `Linear`, `Reverse`, or `Toggle endpoints` and set `From` and `To`. `Confirm` activates the assignment; `Cancel` keeps the previous setup.

Listening takes a new press or movement, never the end of one already held: a note-off, key release or sustain-pedal release still reaches what it was playing. Assigning a control that a built-in setup already uses for the same destination replaces that assignment, so one press runs the command once. A binding on `Play Current Snapshot` holds the snapshot for as long as the key, MIDI note or button is held. Disconnecting a device, switching to another window, or PANIC ends what its bindings were holding.

On a touchscreen, hold the fader knob and slide your finger above or below the track. The farther away you move, the finer the horizontal adjustment. The multiplier shows the current speed. Move back towards the track to speed up, or lift to keep the value.

Click a fader to focus it; use the arrow keys to adjust it and *Esc* to release it. A bound fader has a green knob; a bound checkbox has a green outline when off and a green fill when on. Bindings work with the sidebar closed. For linear and reverse MIDI CC bindings, hold *Ctrl* (*Control* on a Mac) while moving for fine adjustment; with `Soft pickup` on, the controller takes over again when it crosses the adjusted value after you release *Ctrl*. *Shift* does not affect MIDI controls, so latching notes never changes a controller’s response; it still gives fine steps when dragging a fader with the mouse. On a full 0–1 or 0–100 range, CC 4 reaches the minimum, CC 64 the midpoint, and CC 124 the maximum.

In SOUNDS, bind the User Sounds menu to step forward or backward through the sounds in menu order. A knob bound to the Internal Samples instrument changes at its first step, then settles on where you stop turning; a knob bound to FluidSynth programs changes the program at every step and saves it once the knob rests. In HEXATONE, each tuning menu offers next, previous, and recall of its selected tuning; stepping wraps within that library. *Esc* closes an open TuneCell candidate list. In SEQUENCER, you can bind `PLAY FROM` navigation, a chosen bar, snapshot, or cue number, the `TIMED PLAYBACK` buttons, and the `SPEED` and `PITCH` faders.

In both Novation Launch Control XL 3 setups, button 14 is bound to `Pause playback / Return to start or handoff`. While a cue, snapshot, or timed sequence plays, press once to pause; press again while paused to return to the same position as the on-screen Stop buttons. In DAW mode the button is bright red when stopped, dim red while playing, and flashing red while paused; holding it gives immediate full red. The Standalone setup uses its preset LED colours.

### Save, Recall, and Reassign

`Built-in & User Keybindings` selects a setup. `Built-in Commands` holds only the built-in keys. `Engine Switches` assigns F1–F4 to the DSF, sample, SoundFont, and SuperCollider engines, in that order. Name your setup in `Name and Description`, then choose `Save` or `Save as copy`; use Save as copy to keep a variation of a built-in setup. A star marks unsaved edits, and ⟳ recalls the saved version. The working setup persists on reload. `Export .json` and `Open File(s)…` move setups between browsers.

The `Keybindings` list groups assignments by destination tab, in fieldset order. Each row shows the destination, source, and range or action; click a row to edit it. If a MIDI device is disconnected or replaced, click its row, choose `Listen again`, move the replacement control, and confirm. `×` at the end of a row, or `Delete` in the binding editor, clears an assignment.

## CALC tab

CALC takes its initial values from the current HEXATONE tuning. You can then edit them without affecting the active tuning.

Opening CALC stops cue and timed playback; notes played live from the keyboard or an external controller continue.

### Reference

Choose a `Reference Frequency` and its ratio or cents value from 1/1. For example, if a scale is based on C but you want A as the reference, define A as a ratio (such as 5/3 or 27/16) or as any value in cents.

### HEJI Spelling

Choose the spelling that gets 0 cents deviation, and express it as a ratio or cents value from 1/1 or from the Reference. For example, with a `Reference Frequency` of 10 Hz, you could spell the reference as *fE, with 0 cents deviation; 440 Hz would then be partial 44°, written as A. The three frequencies (`Reference`, `1/1`, and `HEJI Spelling`) are linked and update together.

### Input

Enter a pitch in one of two ways: a HEJI spelling and octave from the palette, or an offset and pitch as a ratio or cents value. In the palette, repeated clicks raise or lower prime-based accidentals, and the octave follows the ISO standard (C4 = middle C). In `Ratio/Cents` input, `Offset (from HEJI Notation Anchor)` defaults to 1/1, the chosen 0-cents note, and `Pitch (from Offset)` is the interval from that offset. Changing `Offset` keeps Pitch (from Offset) and updates the calculated pitch; choosing a spelling in the palette updates Pitch (from Offset) and keeps Offset.

### Rationalisation

Open the toggle for the harmonic-space parameters: `symmetric`, `overtonal`, or `custom`. JI pitch sets have traditionally been built symmetrically (each ratio taken both up and down from 1/1) or overtonally (from the harmonic series); custom sets the number of steps in each prime dimension, up to 47. The search is limited by prime limit, odd limit, cents tolerance, and a maximum number of results, and results are sorted by search ranking, cents deviation, harmonic radius, odd radius, prime limit, or odd limit.

`Nearby Rational Pitches` searches for alternatives to `Pitch (from Offset)`. `Harmonic radius from Offset` and `Odd radius from Offset` rank each candidate’s interval from the offset, not from the tuning’s 1/1; harmonic radius counts powers of 2, odd radius ignores them. With `Normalise` on, the search uses the octave-normalised interval. Selecting a candidate puts its ratio into Pitch (from Offset) and keeps `Offset`.

### Data

Calculated values include the ratio and cents from 1/1 and from the Reference, the frequency, and the nearest MIDI note. `Deviation` is measured in the tempered lattice defined by the HEJI notation anchor, so the anchor spelling always has zero deviation; this gives a tuning-meter reading independent of the absolute A440 offset. MIDI accidentals use the same Plainsound Sans tempered symbols as the palette’s 12edo row. `Include tempered accidentals in Deviation` combines the nearest pitch class and its deviation into one copyable string, repeating the deviation for both enharmonic spellings where applicable. `Normalise into one octave above the HEJI Anchor` places the pitch in the octave above the anchor; the frequency, MIDI note, ratios and spelling all follow that pitch. Clicking a nearby rational pitch makes it the new target and updates the data.

## Developer Roadmap

Hexatone is working towards integrating custom control surfaces and context-aware live retuning. For cloning and running Hexatone locally, testing, reporting issues, and contributing code, see [DEVELOPER_QUICKSTART.md](./DEVELOPER_QUICKSTART.md).

The main commands are:

- `yarn install`
- `yarn start`
- `yarn test`
- `yarn build`
- `yarn osc-bridge`
- `yarn build-bridge`
