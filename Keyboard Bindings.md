# Keyboard Bindings

## Canvas

Click the canvas or close the sidebar to play from the computer keyboard. The 46 note keys follow physical positions. On a US keyboard the rows are:

```text
1 2 3 4 5 6 7 8 9 0 - =
Q W E R T Y U I O P [ ]
A S D F G H J K L ; ' \
Z X C V B N M , . /
```

**H** plays the center hex. Other keyboard layouts use the same physical positions, even when the printed characters differ.

| Key | Action |
|---|---|
| Note key | Play a note until release. Press an individually latched note again to release it. |
| Shift + note key | Latch or release that note. |
| Hold Space | Sustain while held. Releasing Space also releases Shift-latched notes. |
| Shift + Esc or F8 | Toggle sustain. |
| Shift + Enter | Capture a snapshot of playing or sustained notes, including notes played via MIDI or touch. |
| Shift + Backquote or Shift + IntlBackslash | Arm or disarm modulation. IntlBackslash is the extra key beside left Shift on an ISO keyboard. |
| Shift + Backspace or ⌘ + forward Delete | Panic. |
| Shift + ↑ / ↓ | Shift up / down one octave. |
| Shift + ← / → | Select deferred / immediate octave changes. |

Note keys and momentary Space sustain require an active playing keyboard. The other performance shortcuts can also work with the sidebar open. Text-entry fields take priority. Focused menus and sliders retain their arrow keys. Press **Esc** to release focus from a custom fader.

## HEXATONE

**Enter** finishes editing supported layout, scale, tuning, pitch-label, and colour fields. Non-typing controls in Scale Settings, including TuneCell, can retain an already active playing keyboard.

## SEQUENCER

**Shift + Enter** captures a snapshot. **Enter** commits supported event, bar, tempo, and repeat fields. On a focused snap-locked pitch, **Enter** or **Space** requests disabling Snap for editing. **Alt/Option + drag** duplicates a snapshot or copies an event note to another snapshot.

The following keys apply when the **Playback Speed** or **Playback Pitch** slider has focus.

| Key | Playback Speed | Playback Pitch |
|---|---|---|
| ← / ↓ | Slightly slower | Down 1 cent |
| → / ↑ | Slightly faster | Up 1 cent |
| Home | Original tempo (1×) | Original pitch (0 cents) |
| End | Below 1×, jump to ½×. At or above 1×, jump to 2×. | Below zero, jump to −1200 cents. At or above zero, jump to +1200 cents. |

## SOUNDS

On a focused sound fader, **← / ↓** decrease the value and **→ / ↑** increase it. **Home** selects the minimum and **End** the maximum. **Shift + drag** gives fine adjustment on DSF envelope-time faders.

**Option-click** or **right-click** a bindable control to open its binding menu.

## MIDI

**Enter** commits supported MIDI input, output, and controller configuration fields. MIDI routing and transport have no dedicated tab-wide computer-keyboard shortcut.

## BIND

**Esc** cancels the binding dialog. While **Listen for keybinding…** is active, press a supported physical key to capture it. For linear and reverse MIDI CC bindings, hold **Shift** while moving the controller for one-tenth-speed adjustment. This works across tabs.

**Built-in Commands** uses the on-screen controls, keyboard shortcuts and controller-specific MIDI handling without adding assignments in BIND.

On a fresh load, **Built-in Commands** is selected by default. Connecting a controller does not change the selected preset.

The optional **Engine Switches** preset assigns **F1** to DSF, **F2** to Internal Sounds, **F3** to FluidSynth, and **F4** to SuperCollider. These assignments apply when that binding setup is active. **F8** is the built-in sustain toggle.

## CALC

**Enter** commits the focused calculator text field.

## MANUAL

Links and buttons use standard browser keyboard navigation. The tab has no additional app-specific shortcuts.
