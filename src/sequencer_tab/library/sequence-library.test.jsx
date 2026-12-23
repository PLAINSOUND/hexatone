import { BUILTIN_USER_SOUNDS, SOUND_LIBRARY } from "../../shared/persistence/user-sounds.js";
import { encodeSequenceFile } from "./sequence-file.js";
import { render, screen, fireEvent, waitFor } from "@testing-library/preact";
import { useState } from "preact/hooks";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import SequenceLibrary, {
  loadUserSequences,
  normalizeSequenceRecord,
  saveUserSequences,
  USER_SEQUENCES_BACKUP_KEY,
  USER_SEQUENCES_STORAGE_KEY,
} from "./sequence-library.jsx";
import { loadPresetSequenceByName, presetSequenceGroups } from "./preset-sequences/index.js";
import { answerPageDialog, mountPageDialogHost, pageDialogShowing } from "../../shared/test-utils/page-dialog.js";

let fallPresetSequence = null;

function findFallPresetSequence() {
  return fallPresetSequence;
}

function SequenceLibraryHarness({
  hasSoundEdits, pendingEdit,
  initialSnapshots = [],
  captureSequenceSound = () => SOUND_LIBRARY.toFile(BUILTIN_USER_SOUNDS[0]),
  initialBars = [],
  initialRepeats = [],
  initialTempi = [],
  initialSource = "",
  initialBuiltInName = "",
  initialName = "",
  initialSavedName = "",
  initialDescription = "",
  snapshotLabelMode = "labels",
  autoCreateBars = true,
  onLoadSpy = vi.fn(),
  onSaveActionStateChange,
  showActivateAudioContext = false,
  activateAudioContext,
}) {
  const [includeSound, setIncludeSound] = useState(false);
  const [snapshots, setSnapshots] = useState(initialSnapshots);
  const [bars, setBars] = useState(initialBars);
  const [repeats, setRepeats] = useState(initialRepeats);
  const [tempi, setTempi] = useState(initialTempi);
  const [source, setSource] = useState(initialSource);
  const [builtInName, setBuiltInName] = useState(initialBuiltInName);
  const [name, setName] = useState(initialName);
  const [savedName, setSavedName] = useState(initialSavedName);
  const [description, setDescription] = useState(initialDescription);

  return (
    <SequenceLibrary
      hasSoundEdits={hasSoundEdits} pendingEdit={pendingEdit}
      snapshots={snapshots}
      bars={bars}
      repeats={repeats}
      tempi={tempi}
      snapshotLabelMode={snapshotLabelMode}
      autoCreateBars={autoCreateBars}
      activeSequenceSource={source}
      activeSequenceBuiltInName={builtInName}
      activeSequenceName={name}
      activeSequenceSavedName={savedName}
      activeSequenceDescription={description}
      sequenceIncludeSound={includeSound}
      captureSequenceSound={captureSequenceSound}
      onSequenceIncludeSoundChange={setIncludeSound}
      onLoadSequence={(sequence, options = {}) => {
        onLoadSpy(sequence, options);
        setIncludeSound(!!sequence.defaultSound);
        setSnapshots(sequence.snapshots ?? []);
        setBars(sequence.bars ?? []);
        setRepeats(sequence.repeats ?? []);
        setTempi(sequence.tempi ?? []);
        setSource(options?.source ?? "user");
        setBuiltInName(options?.source === "builtin" ? (sequence.name ?? "") : "");
        setName(sequence.name ?? "");
        setSavedName(options?.source === "user" ? (sequence.name ?? "") : "");
        setDescription(sequence.description ?? "");
      }}
      onClearSequence={() => {
        setSnapshots([]);
        setBars([]);
        setRepeats([]);
        setTempi([]);
        setSource("");
        setBuiltInName("");
        setName("");
        setSavedName("");
        setDescription("");
      }}
      onSequenceSaved={(nextName) => {
        const trimmed = String(nextName ?? "").trim();
        setSource("user");
        setBuiltInName("");
        setName(trimmed);
        setSavedName(trimmed);
      }}
      onSaveActionStateChange={onSaveActionStateChange}
      showActivateAudioContext={showActivateAudioContext}
      activateAudioContext={activateAudioContext}
    />
  );
}

describe("SequenceLibrary", () => {
  beforeAll(async () => {
    const descriptor = presetSequenceGroups
      .flatMap((group) => group.sequences)
      .find((sequence) => String(sequence?.name ?? "").startsWith("FALL"));
    fallPresetSequence = await loadPresetSequenceByName(descriptor?.name);
  });

  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    mountPageDialogHost();
  });

  it.each([false, true])("checks actual startup sound edits before opening Harmonic Series (edited=%s)", async edited => {
    sessionStorage.clear();
    const { default: defaults } = await import("../../shared/persistence/session-defaults.js");
    const { soundState } = await import("../../shared/workspace/sound-state.js");
    const settings = edited ? { ...defaults, dsf_volume: 0.37 } : defaults;
    const onLoadSpy = vi.fn();
    render(<SequenceLibraryHarness onLoadSpy={onLoadSpy}
      hasSoundEdits={() => soundState({ sound: { settings } }).isDirty()} />);
    const option = screen.getByRole("option", { name: /^Harmonic Series/ });
    fireEvent.change(screen.getByLabelText("Built-in sequences"), { target: { value: option.value } });
    if (edited) expect(await answerPageDialog("Load included sound"))
      .toBe("Discard current sound edits and load the sequence's included sound?");
    await waitFor(() => expect(onLoadSpy).toHaveBeenCalledOnce());
    expect(pageDialogShowing()).toBe(false);
    expect(onLoadSpy.mock.calls[0][0].defaultSound.name).toBe("Soft Sine ISO226");
  });

  it("offers audio-context activation only while requested", () => {
    const activateAudioContext = vi.fn();
    const { rerender } = render(
      <SequenceLibraryHarness
        showActivateAudioContext
        activateAudioContext={activateAudioContext}
      />,
    );

    const activateButton = screen.getByRole("button", { name: "Activate Audio Context" });
    expect(activateButton.closest("fieldset")?.querySelector("legend")?.textContent).toBe(
      "Built-in Sequences",
    );
    expect(activateButton.parentElement?.classList.contains("settings-form__reload-row")).toBe(
      true,
    );
    fireEvent.click(activateButton);
    expect(activateAudioContext).toHaveBeenCalledTimes(1);

    rerender(
      <SequenceLibraryHarness
        showActivateAudioContext={false}
        activateAudioContext={activateAudioContext}
      />,
    );
    expect(screen.queryByRole("button", { name: "Activate Audio Context" })).toBeNull();
  });

  it("orders numbered user sequence names naturally", () => {
    localStorage.setItem(
      "hexatone_user_sequences",
      JSON.stringify([
        { name: "Study 10", snapshots: [] },
        { name: "Study 2", snapshots: [] },
        { name: "Study 9", snapshots: [] },
      ]),
    );

    render(<SequenceLibraryHarness />);

    const options = [...screen.getByRole("combobox", { name: "User sequences" }).options]
      .slice(1)
      .map((option) => option.textContent);
    expect(options).toEqual(["Study 2", "Study 9", "Study 10"]);
  });

  it("persists tempo changes with canonical immediate and gradual modes", () => {
    const normalized = normalizeSequenceRecord({
      name: "Tempo modes",
      snapshots: [{ id: 1, length: 1, notes: [] }],
      tempi: [
        { id: 1, position: 1, bpm: 60, mode: "immediate" },
        { id: 2, position: 2, bpm: 90, mode: "transition" },
        { id: 3, position: 3, bpm: 72, mode: "immediate" },
      ],
    });

    expect(normalized.tempi.map(({ mode }) => mode)).toEqual(["immediate", "gradual", "immediate"]);
  });

  it("persists and reloads bar time signatures through saved sequences", () => {
    const onLoadSpy = vi.fn();

    render(
      <SequenceLibraryHarness
        initialSnapshots={[{ id: 10, notes: [{ id: "a", midicents: 69, start: 0, end: 1 }] }]}
        initialBars={[
          { id: 1, position: 1, numerator: 3, denominator: 8 },
          { id: 2, position: 2, numerator: 5, denominator: 4 },
        ]}
        initialName="Meter Test"
        onLoadSpy={onLoadSpy}
      />,
    );

    fireEvent.click(screen.getByText("Save"));

    const stored = loadUserSequences();
    expect(stored).toHaveLength(1);
    expect(stored[0].bars).toEqual([
      { id: 1, position: 1, numerator: 3, denominator: 8 },
      { id: 2, position: 2, numerator: 5, denominator: 4 },
    ]);

    fireEvent.click(document.querySelector(".preset-refresh-btn"));
    expect(onLoadSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        bars: [
          { id: 1, position: 1, numerator: 3, denominator: 8 },
          { id: 2, position: 2, numerator: 5, denominator: 4 },
        ],
      }),
      expect.objectContaining({ source: "user" }),
    );
  });

  it("saves the latest edit even with the pinned action from before blur", async () => {
    const publish = vi.fn();
    const props = { initialName: "Pinned", onSaveActionStateChange: publish };
    const { rerender } = render(<SequenceLibraryHarness {...props} snapshotLabelMode="labels" />);
    const save = publish.mock.lastCall[0].action;
    rerender(<SequenceLibraryHarness {...props} snapshotLabelMode="proportion" />);
    save();
    await waitFor(() => expect(loadUserSequences()[0]?.snapshotLabelMode).toBe("proportion"));
  });

  it("captures at Save and Export and refreshes the saved sound only when checked", async () => {
    const patches = BUILTIN_USER_SOUNDS.slice(0, 3).map(sound => SOUND_LIBRARY.toFile(sound));
    let current = patches[0];
    const capture = vi.fn(() => current);
    const load = vi.fn();
    URL.createObjectURL = vi.fn(() => "blob:test");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<SequenceLibraryHarness initialName="Live" captureSequenceSound={capture} onLoadSpy={load} />);
    const toggle = screen.getByLabelText("Include Sound");
    fireEvent.click(toggle);
    expect(screen.queryByText("Use Current Sound")).toBeNull();
    expect(capture).not.toHaveBeenCalled();
    current = patches[1];
    fireEvent.click(screen.getByText("Save"));
    expect(loadUserSequences()[0].defaultSound).toEqual(patches[1]);
    current = patches[2];
    fireEvent.click(screen.getByText("Export .json"));
    const blob = URL.createObjectURL.mock.calls[0][0];
    const text = await new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsText(blob);
    });
    expect(JSON.parse(text).defaultSound).toEqual(patches[2]);
    const refresh = document.querySelector(".preset-refresh-btn");
    fireEvent.click(refresh);
    expect(load.mock.lastCall[0].defaultSound).toEqual(patches[1]);
    fireEvent.click(toggle);
    fireEvent.click(refresh);
    expect(load.mock.lastCall[0].defaultSound).toBeUndefined();
    expect(loadUserSequences()[0].defaultSound).toEqual(patches[1]);
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it("attaches and removes a default sound when saving a sequence", () => {
    render(<SequenceLibraryHarness initialName="With sound" />);
    const toggle = screen.getByLabelText("Include Sound");
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByText("Save"));
    expect(loadUserSequences()[0].defaultSound).toEqual(SOUND_LIBRARY.toFile(BUILTIN_USER_SOUNDS[0]));
    fireEvent.click(toggle);
    fireEvent.click(screen.getByText("Save"));
    expect(loadUserSequences()[0]).not.toHaveProperty("defaultSound");
  });

  it.each(["", "Unsaved", "sound", "draft"])("opens a single sound-bearing import only in a clean workspace (%s)", async initialName => {
    const onLoadSpy = vi.fn();
    render(<SequenceLibraryHarness initialName={initialName === "Unsaved" ? initialName : ""}
      hasSoundEdits={() => initialName === "sound"} pendingEdit={initialName === "draft"} onLoadSpy={onLoadSpy} />);
    const defaultSound = SOUND_LIBRARY.toFile(BUILTIN_USER_SOUNDS[0]);
    const file = new File([JSON.stringify(encodeSequenceFile({
      type: "hexatone-sequence", name: "Imported", snapshots: [], defaultSound,
    }))], "imported.json", { type: "application/json" });
    fireEvent.change(document.querySelector('input[type="file"]'), { target: { files: [file] } });
    await waitFor(() => expect(loadUserSequences()[0]?.name).toBe("Imported"));
    if (initialName) expect(onLoadSpy).not.toHaveBeenCalled();
    else expect(onLoadSpy).toHaveBeenCalledWith(expect.objectContaining({ defaultSound }), { source: "user" });
  });

  it("reports edited and saved states for the sticky save action", async () => {
    const onSaveActionStateChange = vi.fn();

    render(
      <SequenceLibraryHarness
        initialSnapshots={[{ id: 10, notes: [] }]}
        initialName="Save status"
        onSaveActionStateChange={onSaveActionStateChange}
      />,
    );

    await waitFor(() => {
      expect(screen.queryByText("Edited")).toBeNull();
      expect(onSaveActionStateChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "Edited" }),
      );
    });

    fireEvent.click(screen.getByText("Save"));

    await waitFor(() => {
      expect(screen.queryByText("Saved")).toBeNull();
      expect(onSaveActionStateChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "Saved" }),
      );
    });
  });

  it("exports a saved sequence at once and asks Save first? for unsaved work", async () => {
    const downloads = [];
    URL.createObjectURL = vi.fn(() => "blob:test");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click() {
      downloads.push(this.download);
    });
    render(
      <SequenceLibraryHarness initialSnapshots={[{ id: 10, notes: [] }]} initialName="Export gate" />,
    );

    fireEvent.click(screen.getByText("Export .json"));
    expect(screen.getByText("Save first?")).toBeTruthy();
    expect(downloads).toEqual([]);
    fireEvent.click(screen.getByText("Save and export"));
    expect(loadUserSequences().map((sequence) => sequence.name)).toEqual(["Export gate"]);
    await waitFor(() => expect(downloads).toEqual(["export-gate.json"]));

    await waitFor(() => expect(screen.getByText("Save")).toBeTruthy());
    fireEvent.click(screen.getByText("Export .json"));
    expect(screen.queryByText("Save first?")).toBeNull();
    expect(downloads).toEqual(["export-gate.json", "export-gate.json"]);
  });

  it("asks Save first? for an unsaved rename; Cancel keeps the library", () => {
    URL.createObjectURL = vi.fn(() => "blob:test");
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    localStorage.setItem(
      "hexatone_user_sequences",
      JSON.stringify([
        normalizeSequenceRecord({ name: "Alpha", snapshots: [{ id: 1, notes: [] }] }),
      ]),
    );
    render(
      <SequenceLibraryHarness
        initialSource="user"
        initialSnapshots={[{ id: 1, notes: [] }]}
        initialName="Beta"
        initialSavedName="Alpha"
      />,
    );
    fireEvent.click(screen.getByText("Export .json"));
    fireEvent.click(screen.getByText("Cancel"));
    expect(click).not.toHaveBeenCalled();
    expect(loadUserSequences().map((sequence) => sequence.name)).toEqual(["Alpha"]);
  });

  it("reloads the selected built-in sequence from the packaged library", async () => {
    const onLoadSpy = vi.fn();
    const builtIn = findFallPresetSequence();

    render(
      <SequenceLibraryHarness
        initialSource="builtin"
        initialBuiltInName={builtIn?.name ?? ""}
        initialName="FALL"
        initialSnapshots={[{ id: 999, notes: [{ id: "stale", midicents: 69, start: 0, end: 1 }] }]}
        onLoadSpy={onLoadSpy}
      />,
    );

    await waitFor(() => expect(screen.getByLabelText("Sequence name").value).toBe("FALL *"));
    const refreshButtons = document.querySelectorAll(".preset-refresh-btn");
    fireEvent.click(refreshButtons[0]);

    await waitFor(() => {
      expect(onLoadSpy).toHaveBeenCalledWith(
        expect.objectContaining({ name: builtIn?.name }),
        expect.objectContaining({ source: "builtin" }),
      );
    });
  });

  it("shows an unsaved draft in the menu and prompts overwrite on name collision", () => {
    localStorage.setItem(
      "hexatone_user_sequences",
      JSON.stringify([
        normalizeSequenceRecord({
          name: "FALL",
          snapshots: [{ id: 1, notes: [] }],
          bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
        }),
      ]),
    );

    render(
      <SequenceLibraryHarness
        initialSnapshots={[{ id: 99, notes: [{ id: "a", midicents: 69, start: 0, end: 1 }] }]}
        initialBars={[{ id: 1, position: 1, numerator: 3, denominator: 2 }]}
        initialName="FALL"
      />,
    );

    expect(screen.getByRole("combobox", { name: "User sequences" }).value).toBe("__draft__");
    expect(screen.getByRole("option", { name: "Unsaved sequence" })).toBeTruthy();
    expect(screen.getByText("Save and overwrite")).toBeTruthy();
  });

  it("saves a copy under a unique name", () => {
    localStorage.setItem(
      "hexatone_user_sequences",
      JSON.stringify([
        normalizeSequenceRecord({
          name: "FALL",
          snapshots: [{ id: 1, notes: [] }],
          bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
        }),
      ]),
    );

    const onLoadSpy = vi.fn();

    render(
      <SequenceLibraryHarness
        initialSnapshots={[{ id: 99, notes: [{ id: "a", midicents: 69, start: 0, end: 1 }] }]}
        initialBars={[{ id: 1, position: 1, numerator: 3, denominator: 2 }]}
        initialName="FALL"
        onLoadSpy={onLoadSpy}
      />,
    );

    fireEvent.click(screen.getByText("Save as copy"));

    expect(loadUserSequences().map((sequence) => sequence.name)).toEqual(["FALL", "FALL 2"]);
    expect(screen.getByRole("combobox", { name: "User sequences" }).value).toBe("FALL 2");
  });

  it("keeps a name's own number and counts the copy in brackets", () => {
    localStorage.setItem(
      "hexatone_user_sequences",
      JSON.stringify([
        normalizeSequenceRecord({
          name: "FALL 2",
          snapshots: [{ id: 1, notes: [] }],
          bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
        }),
      ]),
    );

    render(
      <SequenceLibraryHarness
        initialSnapshots={[{ id: 99, notes: [{ id: "a", midicents: 69, start: 0, end: 1 }] }]}
        initialBars={[{ id: 1, position: 1, numerator: 3, denominator: 2 }]}
        initialName="FALL 2"
      />,
    );

    fireEvent.click(screen.getByText("Save as copy"));

    expect(loadUserSequences().map((sequence) => sequence.name)).toEqual(["FALL 2", "FALL 2 (2)"]);
    expect(screen.getByRole("combobox", { name: "User sequences" }).value).toBe("FALL 2 (2)");
  });

  it("keeps save attached to the loaded user sequence after renaming", () => {
    localStorage.setItem(
      "hexatone_user_sequences",
      JSON.stringify([
        normalizeSequenceRecord({
          name: "Alpha",
          snapshots: [{ id: 1, notes: [] }],
          bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
        }),
      ]),
    );

    render(
      <SequenceLibraryHarness
        initialSource="user"
        initialSnapshots={[{ id: 1, notes: [] }]}
        initialBars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]}
        initialName="Beta"
        initialSavedName="Alpha"
      />,
    );

    fireEvent.click(screen.getByText("Save"));

    expect(loadUserSequences().map((sequence) => sequence.name)).toEqual(["Beta"]);
    expect(screen.getByRole("combobox", { name: "User sequences" }).value).toBe("Beta");
  });

  it("marks the edited sequence name and keeps the saved menu label", () => {
    localStorage.setItem(
      "hexatone_user_sequences",
      JSON.stringify([
        normalizeSequenceRecord({
          name: "Alpha",
          snapshots: [{ id: 1, notes: [] }],
          bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
        }),
      ]),
    );

    render(
      <SequenceLibraryHarness
        initialSource="user"
        initialSnapshots={[{ id: 1, notes: [] }]}
        initialBars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]}
        initialName="Beta"
        initialSavedName="Alpha"
      />,
    );

    expect(screen.getByRole("option", { name: "Alpha" })).toBeTruthy();
    const input = screen.getByLabelText("Sequence name");
    expect(input.value).toBe("Beta *");
    fireEvent.focus(input);
    expect(input.value).toBe("Beta");
    fireEvent.blur(input);
    expect(input.value).toBe("Beta *");
  });

  it("loads a selected saved sequence immediately when the workspace is empty", () => {
    localStorage.setItem(
      "hexatone_user_sequences",
      JSON.stringify([
        normalizeSequenceRecord({
          name: "Empty Load",
          snapshots: [{ id: 10, notes: [] }],
          bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
        }),
      ]),
    );

    const onLoadSpy = vi.fn();

    render(<SequenceLibraryHarness onLoadSpy={onLoadSpy} />);

    fireEvent.change(screen.getByRole("combobox", { name: "User sequences" }), {
      currentTarget: { value: "Empty Load" },
      target: { value: "Empty Load" },
    });

    expect(onLoadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Empty Load" }),
      expect.objectContaining({ source: "user" }),
    );
    expect(screen.getByRole("combobox", { name: "User sequences" }).value).toBe("Empty Load");
  });

  it("does not show a user draft when only default transport scaffolding is present", () => {
    render(
      <SequenceLibraryHarness
        initialBars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]}
        initialTempi={[
          { id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 },
        ]}
      />,
    );

    expect(screen.getByRole("combobox", { name: "Built-in sequences" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "User sequences" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Unsaved sequence" })).toBeNull();
    expect(screen.queryByText("Save")).toBeNull();
  });

  it("saves a named sequence with metadata and no snapshots", () => {
    render(
      <SequenceLibraryHarness
        initialName="Empty Study"
        initialDescription="A sequence to populate later."
        initialBars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]}
        initialTempi={[
          { id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 },
        ]}
      />,
    );

    expect(screen.getByRole("option", { name: "Unsaved sequence" })).toBeTruthy();
    fireEvent.click(screen.getByText("Save"));

    expect(loadUserSequences()).toEqual([
      expect.objectContaining({
        name: "Empty Study",
        description: "A sequence to populate later.",
        snapshots: [],
      }),
    ]);
    expect(screen.getByRole("combobox", { name: "User sequences" }).value).toBe("Empty Study");
  });

  it("imports a compact sequence file into the library in compact format without opening it", async () => {
    const onLoadSpy = vi.fn();
    render(<SequenceLibraryHarness onLoadSpy={onLoadSpy} />);
    const note = { midicents: 63.123456789, attackVelocity: 88, velocity: 88, ratioText: "7/6", scalaInterval: "7/6" };
    const file = encodeSequenceFile(normalizeSequenceRecord({ name: "Compact", snapshots: [{ id: 1, notes: [note] }] }));
    const files = [new File([JSON.stringify(file)], "compact.json", { type: "application/json" })];
    fireEvent.change(document.querySelector('input[type="file"]'), { target: { files } });
    await waitFor(() => expect(loadUserSequences()).toHaveLength(1));
    expect(onLoadSpy).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem("hexatone_user_sequences"))[0].version).toBe(7);
    expect(loadUserSequences()[0].snapshots[0].notes[0]).toMatchObject(note);
  });

  it("imports duplicate names with a numeric suffix and keeps the current draft open", async () => {
    localStorage.setItem(
      "hexatone_user_sequences",
      JSON.stringify([
        normalizeSequenceRecord({
          name: "FALL",
          snapshots: [{ id: 1, notes: [] }],
          bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
        }),
      ]),
    );

    const onLoadSpy = vi.fn();

    render(
      <SequenceLibraryHarness
        initialSnapshots={[{ id: 99, notes: [{ id: "a", midicents: 69, start: 0, end: 1 }] }]}
        initialBars={[{ id: 1, position: 1, numerator: 3, denominator: 2 }]}
        initialName="Current Working State"
        onLoadSpy={onLoadSpy}
      />,
    );

    const fileInput = document.querySelector('input[type="file"]');
    const file = new File(
      [
        JSON.stringify({
          type: "hexatone-sequence",
          version: 3,
          name: "FALL",
          description: "",
          snapshotLabelMode: "labels",
          autoCreateBars: true,
          transport: { unit: "sequence", anchorSeconds: 0 },
          tempi: [],
          snapshots: [{ id: 10, notes: [] }],
          bars: [{ id: 1, position: 1, numerator: 5, denominator: 4 }],
        }),
      ],
      "fall.json",
      { type: "application/json" },
    );

    fireEvent.change(fileInput, {
      currentTarget: { files: [file] },
      target: { files: [file] },
    });

    await waitFor(() => {
      expect(loadUserSequences().map((sequence) => sequence.name)).toEqual(["FALL", "FALL 2"]);
    });
    expect(onLoadSpy).not.toHaveBeenCalled();
  });

  it("renames a built-in name on import and reports what happened", async () => {
    render(<SequenceLibraryHarness />);
    const builtIn = "Seeds of skies, alibis";
    const files = [
      new File([JSON.stringify({ name: builtIn, snapshots: [] })], "seeds.json", { type: "application/json" }),
      new File(["{"], "broken.json", { type: "application/json" }),
    ];
    fireEvent.change(document.querySelector('input[type="file"]'), { target: { files } });
    const report = await screen.findByText(
      `Imported 1 sequence. Renamed 1: ${builtIn} → ${builtIn} 2. Skipped 1: broken.json: not valid JSON.`,
    );
    expect(report.className).toBe("preset-notice settings-form__feedback");
    expect(loadUserSequences().map((sequence) => sequence.name)).toEqual([`${builtIn} 2`]);
  });

  it("uses a single discard confirmation when loading another saved sequence from a dirty workspace", async () => {
    localStorage.setItem(
      "hexatone_user_sequences",
      JSON.stringify([
        normalizeSequenceRecord({
          name: "Prompt Load",
          snapshots: [{ id: 10, notes: [] }],
          bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
        }),
      ]),
    );

    const onLoadSpy = vi.fn();

    render(
      <SequenceLibraryHarness
        initialSnapshots={[{ id: 99, notes: [{ id: "a", midicents: 69, start: 0, end: 1 }] }]}
        initialName="Current"
        onLoadSpy={onLoadSpy}
      />,
    );

    fireEvent.change(screen.getByRole("combobox", { name: "User sequences" }), {
      currentTarget: { value: "Prompt Load" },
      target: { value: "Prompt Load" },
    });

    expect(await answerPageDialog("Discard")).toBe("Discard current unsaved sequence?");
    expect(pageDialogShowing()).toBe(false);
    await waitFor(() => expect(onLoadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Prompt Load" }),
      expect.objectContaining({ source: "user" }),
    ));
    expect(loadUserSequences().map((sequence) => sequence.name)).toEqual(["Prompt Load"]);
  });

  it("deletes the active saved sequence and clears the workspace", () => {
    localStorage.setItem(
      "hexatone_user_sequences",
      JSON.stringify([
        normalizeSequenceRecord({
          name: "FALL",
          snapshots: [{ id: 1, notes: [] }],
          bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
        }),
      ]),
    );

    render(
      <SequenceLibraryHarness
        initialSnapshots={[{ id: 1, notes: [] }]}
        initialBars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]}
        initialName="FALL"
        initialSavedName="FALL"
      />,
    );

    fireEvent.click(screen.getByText("Delete"));

    expect(loadUserSequences()).toEqual([]);
    expect(screen.getByRole("combobox", { name: "Built-in sequences" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "User sequences" })).toBeNull();
    expect(screen.queryByText("Save")).toBeNull();
    expect(screen.queryByText("Save and overwrite")).toBeNull();
  });

  it("hides Delete when no user sequence is selected", () => {
    render(
      <SequenceLibraryHarness
        initialSource="builtin"
        initialBuiltInName="FALL"
        initialSnapshots={[{ id: 1, notes: [] }]}
        initialName="FALL"
      />,
    );

    expect(screen.queryByText("Delete")).toBeNull();
  });

  it("loads a built-in sequence and keeps the user menu clear", async () => {
    const onLoadSpy = vi.fn();
    const builtIn = findFallPresetSequence();

    render(<SequenceLibraryHarness onLoadSpy={onLoadSpy} />);

    fireEvent.change(screen.getByRole("combobox", { name: "Built-in sequences" }), {
      currentTarget: { value: builtIn?.name ?? "" },
      target: { value: builtIn?.name ?? "" },
    });

    await waitFor(() => {
      expect(onLoadSpy).toHaveBeenCalledWith(
        expect.objectContaining({ name: builtIn?.name }),
        expect.objectContaining({ source: "builtin" }),
      );
    });
    expect(screen.getByRole("combobox", { name: "Built-in sequences" }).value).toBe(
      builtIn?.name ?? "",
    );
    expect(screen.queryByRole("combobox", { name: "User sequences" })).toBeNull();
  });

  it("clears the built-in selection after saving into the user library", () => {
    const builtIn = findFallPresetSequence();

    render(
      <SequenceLibraryHarness
        initialSource="builtin"
        initialBuiltInName={builtIn?.name ?? ""}
        initialSnapshots={[{ id: 1, notes: [] }]}
        initialName={builtIn?.name ?? ""}
      />,
    );

    fireEvent.click(screen.getByText("Save"));

    // The built-in's name is reserved, so the user copy is numbered, as on import.
    expect(screen.getByRole("combobox", { name: "Built-in sequences" }).value).toBe("");
    expect(screen.getByRole("combobox", { name: "User sequences" }).value).toBe(`${builtIn.name} 2`);
    expect(loadUserSequences().map((entry) => entry.name)).toEqual([`${builtIn.name} 2`]);
  });

  it("uses the user-library save label for built-in sequences", () => {
    const builtIn = findFallPresetSequence();
    const onSaveActionStateChange = vi.fn();

    render(
      <SequenceLibraryHarness
        initialSource="builtin"
        initialBuiltInName={builtIn?.name ?? ""}
        initialSnapshots={builtIn?.snapshots ?? []}
        initialBars={builtIn?.bars ?? []}
        initialRepeats={builtIn?.repeats ?? []}
        initialTempi={builtIn?.tempi ?? []}
        initialName={builtIn?.name ?? ""}
        initialDescription={builtIn?.description ?? ""}
        snapshotLabelMode={builtIn?.snapshotLabelMode ?? "labels"}
        autoCreateBars={builtIn?.autoCreateBars ?? true}
        onSaveActionStateChange={onSaveActionStateChange}
      />,
    );

    expect(screen.getByText("Save")).toBeTruthy();
    expect(onSaveActionStateChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        visible: true,
        label: "Save",
        status: "Saved",
      }),
    );
  });

  it("does not show overwrite messaging when a built-in sequence shares a name with a clean saved user sequence", () => {
    const builtIn = findFallPresetSequence();

    localStorage.setItem(
      "hexatone_user_sequences",
      JSON.stringify([
        normalizeSequenceRecord({
          name: builtIn?.name ?? "FALL",
          description: builtIn?.description ?? "",
          snapshotLabelMode: builtIn?.snapshotLabelMode,
          autoCreateBars: builtIn?.autoCreateBars,
          tempi: builtIn?.tempi,
          snapshots: builtIn?.snapshots ?? [],
          bars: builtIn?.bars ?? [],
          repeats: builtIn?.repeats,
        }),
      ]),
    );

    render(
      <SequenceLibraryHarness
        initialSource="builtin"
        initialBuiltInName={builtIn?.name ?? ""}
        initialSnapshots={builtIn?.snapshots ?? []}
        initialBars={builtIn?.bars ?? []}
        initialRepeats={builtIn?.repeats ?? []}
        initialTempi={builtIn?.tempi ?? []}
        initialName={builtIn?.name ?? ""}
        initialDescription={builtIn?.description ?? ""}
        snapshotLabelMode={builtIn?.snapshotLabelMode ?? "labels"}
        autoCreateBars={builtIn?.autoCreateBars ?? true}
      />,
    );

    expect(screen.getByText("Save")).toBeTruthy();
    expect(screen.queryByText("Save and overwrite")).toBeNull();
  });

  it("does not warn when switching from a clean saved user sequence to a built-in sequence with the same name", () => {
    const builtIn = findFallPresetSequence();

    localStorage.setItem(
      "hexatone_user_sequences",
      JSON.stringify([
        normalizeSequenceRecord({
          name: builtIn?.name ?? "FALL",
          description: builtIn?.description ?? "",
          snapshotLabelMode: builtIn?.snapshotLabelMode,
          autoCreateBars: builtIn?.autoCreateBars,
          tempi: builtIn?.tempi,
          snapshots: builtIn?.snapshots ?? [],
          bars: builtIn?.bars ?? [],
          repeats: builtIn?.repeats,
        }),
      ]),
    );

    const onLoadSpy = vi.fn();

    render(
      <SequenceLibraryHarness
        initialSource="user"
        initialSnapshots={builtIn?.snapshots ?? []}
        initialBars={builtIn?.bars ?? []}
        initialRepeats={builtIn?.repeats ?? []}
        initialTempi={builtIn?.tempi ?? []}
        initialName={builtIn?.name ?? ""}
        initialSavedName={builtIn?.name ?? ""}
        initialDescription={builtIn?.description ?? ""}
        snapshotLabelMode={builtIn?.snapshotLabelMode ?? "labels"}
        autoCreateBars={builtIn?.autoCreateBars ?? true}
        onLoadSpy={onLoadSpy}
      />,
    );

    fireEvent.change(screen.getByRole("combobox", { name: "Built-in sequences" }), {
      currentTarget: { value: builtIn?.name ?? "" },
      target: { value: builtIn?.name ?? "" },
    });

    expect(pageDialogShowing()).toBe(false);
    return waitFor(() => {
      expect(onLoadSpy).toHaveBeenCalledWith(
        expect.objectContaining({ name: builtIn?.name }),
        expect.objectContaining({ source: "builtin" }),
      );
    });
  });

  it("does not warn when switching from a clean built-in sequence to a user sequence with the same name but different data", () => {
    const builtIn = findFallPresetSequence();
    localStorage.setItem(
      "hexatone_user_sequences",
      JSON.stringify([
        normalizeSequenceRecord({
          name: builtIn?.name ?? "FALL",
          snapshots: [{ id: 10, notes: [{ id: "u", midicents: 70, start: 0, end: 1 }] }],
          bars: [{ id: 1, position: 1, numerator: 3, denominator: 2 }],
        }),
      ]),
    );

    const onLoadSpy = vi.fn();

    render(
      <SequenceLibraryHarness
        initialSource="builtin"
        initialBuiltInName={builtIn?.name ?? ""}
        initialSnapshots={builtIn?.snapshots ?? []}
        initialBars={builtIn?.bars ?? []}
        initialRepeats={builtIn?.repeats ?? []}
        initialTempi={builtIn?.tempi ?? []}
        initialName={builtIn?.name ?? ""}
        initialDescription={builtIn?.description ?? ""}
        snapshotLabelMode={builtIn?.snapshotLabelMode ?? "labels"}
        autoCreateBars={builtIn?.autoCreateBars ?? true}
        onLoadSpy={onLoadSpy}
      />,
    );

    fireEvent.change(screen.getByRole("combobox", { name: "User sequences" }), {
      currentTarget: { value: builtIn?.name ?? "" },
      target: { value: builtIn?.name ?? "" },
    });

    expect(pageDialogShowing()).toBe(false);
    expect(onLoadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: builtIn?.name }),
      expect.objectContaining({ source: "user" }),
    );
  });
});

describe("upgrading a 3.3.x sequence library", () => {
  const v6Library = JSON.stringify([
    { type: "hexatone-sequence", version: 6, name: "Old", snapshots: [{ id: 1, notes: [] }] },
  ]);
  beforeEach(() => localStorage.clear());

  it("keeps the version 6 library once, before the first version 7 save", () => {
    localStorage.setItem(USER_SEQUENCES_STORAGE_KEY, v6Library);
    const library = loadUserSequences();
    expect(library.map((sequence) => sequence.name)).toEqual(["Old"]);

    saveUserSequences(library);
    expect(localStorage.getItem(USER_SEQUENCES_BACKUP_KEY)).toBe(v6Library);
    expect(JSON.parse(localStorage.getItem(USER_SEQUENCES_STORAGE_KEY))[0].version).toBe(7);
    expect(loadUserSequences().map((sequence) => sequence.name)).toEqual(["Old"]);

    // Later saves leave the backup as it was.
    saveUserSequences([...loadUserSequences(), { ...library[0], name: "New" }]);
    expect(localStorage.getItem(USER_SEQUENCES_BACKUP_KEY)).toBe(v6Library);
  });

  it("keeps an unreadable library rather than replacing it unseen", () => {
    localStorage.setItem(USER_SEQUENCES_STORAGE_KEY, "{not json");
    saveUserSequences([]);
    expect(localStorage.getItem(USER_SEQUENCES_BACKUP_KEY)).toBe("{not json");
  });

  it("makes no backup of an empty or already version 7 library", () => {
    saveUserSequences(loadUserSequences());
    expect(localStorage.getItem(USER_SEQUENCES_BACKUP_KEY)).toBeNull();
    saveUserSequences(loadUserSequences());
    expect(localStorage.getItem(USER_SEQUENCES_BACKUP_KEY)).toBeNull();
  });

  it("does not overwrite the library when the backup cannot be written", () => {
    localStorage.setItem(USER_SEQUENCES_STORAGE_KEY, v6Library);
    const setItem = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (key, value) {
      if (key === USER_SEQUENCES_BACKUP_KEY) throw new Error("QuotaExceededError");
      return setItem.call(this, key, value);
    });
    try {
      expect(() => saveUserSequences(loadUserSequences())).toThrow("QuotaExceededError");
    } finally {
      spy.mockRestore();
    }
    expect(localStorage.getItem(USER_SEQUENCES_STORAGE_KEY)).toBe(v6Library);
  });
});
