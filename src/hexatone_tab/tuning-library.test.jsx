import { render, screen, fireEvent } from "@testing-library/preact";
import { useState } from "preact/hooks";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./preset-tunings/index.js", () => ({
  findPresetTuningByName: vi.fn((name) =>
    name === "Built A" || name === "Built B" ? { name, scale: ["100.", "1200."] } : null,
  ),
  isPresetTuningName: vi.fn((name) => name === "Built A" || name === "Built B"),
}));
import TuningLibrary from "./tuning-library.jsx";
import { tuningExportFile } from "./tuning-record.js";
import { loadUserTunings, USER_TUNINGS_STORAGE_KEY } from "./user-tunings.js";
import { withCurrentControllerPresetAnchor } from "../shared/controllers/preset-anchors.js";

const presetGroups = [
  {
    name: "Tests",
    settings: [
      {
        name: "Built A",
        scale: ["100.", "1200."],
      },
      {
        name: "Built B",
        scale: ["200.", "1200."],
      },
    ],
  },
];

function TuningLibraryHarness({
  initialSettings,
  initialSource = "",
  initialPresetName = "",
  initialDirty = false,
  onLoadSpy = vi.fn(),
  onClearSpy = vi.fn(),
}) {
  const [activeSource, setActiveSource] = useState(initialSource);
  const [activePresetName, setActivePresetName] = useState(initialPresetName);

  return (
    <TuningLibrary
      presetGroups={presetGroups}
      settings={initialSettings}
      currentModulationLibrary={[]}
      activeSource={activeSource}
      activePresetName={activePresetName}
      isPresetDirty={initialDirty}
      persistOnReload={false}
      setPersistOnReload={() => {}}
      showActivateAudioContext={false}
      activateAudioContext={null}
      onLoadBuiltinTuning={(record) => {
        onLoadSpy(record, { source: "builtin" });
        setActiveSource("builtin");
        setActivePresetName(record?.name ?? "");
      }}
      onLoadUserTuning={(record) => {
        onLoadSpy(record, { source: "user" });
        setActiveSource("user");
        setActivePresetName(record?.name ?? "");
      }}
      onClearWorkspace={() => {
        onClearSpy();
        setActiveSource("");
        setActivePresetName("");
      }}
      onRevertBuiltin={() => {}}
      onRevertUser={() => {}}
      canCommitModulation={false}
      onCommitCurrentModulation={() => null}
    />
  );
}

describe("TuningLibrary", () => {
  it.each([["exquis", 17, 12], ["lumatone", 41, 2]])(
    "overwrites an existing %s preset anchor on Save without reloading the instrument",
    (id, note, channel) => {
      const old = { name: "Anchored", scale: ["2/1"], [`${id}_anchor_note`]: 19 };
      localStorage.setItem(USER_TUNINGS_STORAGE_KEY, JSON.stringify([old]));
      const onLoad = vi.fn(), onSave = vi.fn();
      const settings = withCurrentControllerPresetAnchor({ ...old,
        midiin_controller_override: "auto", midi_passthrough: false,
        midiin_mpe_input: id === "exquis", midiin_anchor_note: note,
        midiin_anchor_channel: channel, exquis_anchor_channel: 9,
      }, id);
      render(<TuningLibrary settings={settings} presetGroups={presetGroups}
        currentModulationLibrary={[]} activeSource="user" activePresetName="Anchored"
        isPresetDirty persistOnReload={false} setPersistOnReload={vi.fn()}
        onLoadUserTuning={onLoad} onSaveUserTuning={onSave} />);
      fireEvent.click(screen.getByText("Save current settings"));
      expect(onLoad).not.toHaveBeenCalled();
      expect(onSave).toHaveBeenCalledOnce();
      for (const record of [loadUserTunings()[0], onSave.mock.calls[0][0],
        JSON.parse(tuningExportFile(settings).json)]) {
        expect(record[`${id}_anchor_note`]).toBe(note);
        expect(record[`${id}_anchor_channel`]).toBe(id === "exquis" ? undefined : channel);
        expect(record.exquis_anchor_channel).toBeUndefined();
      }
    },
  );
  beforeEach(() => {
    localStorage.removeItem(USER_TUNINGS_STORAGE_KEY);
    vi.restoreAllMocks();
    window.confirm = vi.fn(() => true);
  });

  it("orders numbered user tuning names naturally", () => {
    localStorage.setItem(
      USER_TUNINGS_STORAGE_KEY,
      JSON.stringify([
        { name: "Study 10", scale: ["100.", "1200."] },
        { name: "Study 2", scale: ["100.", "1200."] },
        { name: "Study 9", scale: ["100.", "1200."] },
      ]),
    );

    render(<TuningLibraryHarness initialSettings={{ name: "", scale: null }} />);

    const options = [...screen.getByRole("combobox", { name: "User tunings" }).options]
      .slice(1)
      .map((option) => option.textContent);
    expect(options).toEqual(["Study 2", "Study 9", "Study 10"]);
  });

  it("loads a selected built-in tuning", () => {
    const onLoadSpy = vi.fn();

    render(
      <TuningLibraryHarness initialSettings={{ name: "", scale: null }} onLoadSpy={onLoadSpy} />,
    );

    fireEvent.change(screen.getByRole("combobox", { name: "Built-in tunings" }), {
      currentTarget: { value: "Built B" },
      target: { value: "Built B" },
    });

    expect(onLoadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Built B" }),
      expect.objectContaining({ source: "builtin" }),
    );
  });

  it("does not warn when switching between clean built-in tunings", () => {
    const onLoadSpy = vi.fn();

    render(
      <TuningLibraryHarness
        initialSettings={{
          name: "Built A",
          scale: ["100.", "1200."],
        }}
        initialSource="builtin"
        initialPresetName="Built A"
        onLoadSpy={onLoadSpy}
      />,
    );

    fireEvent.change(screen.getByRole("combobox", { name: "Built-in tunings" }), {
      currentTarget: { value: "Built B" },
      target: { value: "Built B" },
    });

    expect(window.confirm).not.toHaveBeenCalled();
    expect(onLoadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Built B" }),
      expect.objectContaining({ source: "builtin" }),
    );
  });

  it("saves the current workspace as a user tuning and activates it", () => {
    const onLoadSpy = vi.fn();

    render(
      <TuningLibraryHarness
        initialSettings={{
          name: "Workspace",
          description: "desc",
          scale: ["100.", "1200."],
          fundamental: 440,
        }}
        onLoadSpy={onLoadSpy}
      />,
    );

    fireEvent.click(screen.getByText("Save current settings"));

    expect(loadUserTunings()).toEqual([
      expect.objectContaining({
        name: "Workspace",
        description: "desc",
        scale: ["100.", "1200."],
        fundamental: 440,
      }),
    ]);
    expect(onLoadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Workspace" }),
      expect.objectContaining({ source: "user" }),
    );
    expect(screen.getByRole("combobox", { name: "User tunings" }).value).toBe("Workspace");
  });

  it("uses the user-library save label for built-in tunings", () => {
    render(
      <TuningLibraryHarness
        initialSettings={{
          name: "Built A",
          scale: ["100.", "1200."],
        }}
        initialDirty
        initialSource="builtin"
        initialPresetName="Built A"
      />,
    );

    expect(screen.getByLabelText("Tuning name").value).toBe("Built A *");
    expect(screen.getByText("Save current settings in user library")).toBeTruthy();
  });

  it("keeps save attached to the loaded user tuning after renaming", () => {
    localStorage.setItem(
      USER_TUNINGS_STORAGE_KEY,
      JSON.stringify([
        {
          name: "Alpha",
          scale: ["100.", "1200."],
        },
      ]),
    );

    render(
      <TuningLibraryHarness
        initialSettings={{
          name: "Beta",
          scale: ["100.", "1200."],
        }}
        initialSource="user"
        initialPresetName="Alpha"
      />,
    );

    fireEvent.click(screen.getByText("Save current settings"));

    expect(loadUserTunings().map((entry) => entry.name)).toEqual(["Beta"]);
    expect(screen.getByRole("combobox", { name: "User tunings" }).value).toBe("Beta");
  });

  it("marks the edited tuning name and keeps the saved menu label", () => {
    localStorage.setItem(
      USER_TUNINGS_STORAGE_KEY,
      JSON.stringify([
        {
          name: "Alpha",
          scale: ["100.", "1200."],
        },
      ]),
    );

    render(
      <TuningLibraryHarness
        initialSettings={{
          name: "Beta",
          scale: ["100.", "1200."],
        }}
        initialSource="user"
        initialPresetName="Alpha"
      />,
    );

    expect(screen.getByRole("option", { name: "Alpha" })).toBeTruthy();
    const input = screen.getByLabelText("Tuning name");
    expect(input.value).toBe("Beta *");
    fireEvent.focus(input);
    expect(input.value).toBe("Beta");
    fireEvent.blur(input);
    expect(input.value).toBe("Beta *");
  });

  it("saves a copy with a unique numbered name", () => {
    render(
      <TuningLibraryHarness
        initialSettings={{
          name: "Workspace",
          scale: ["100.", "1200."],
        }}
      />,
    );

    fireEvent.click(screen.getByText("Save current settings"));
    fireEvent.click(screen.getByText("Save as copy"));

    expect(loadUserTunings().map((entry) => entry.name)).toEqual(["Workspace", "Workspace 2"]);
  });

  it("deletes the active user tuning and clears the workspace", () => {
    localStorage.setItem(
      USER_TUNINGS_STORAGE_KEY,
      JSON.stringify([
        {
          name: "Alpha",
          scale: ["100.", "1200."],
        },
      ]),
    );
    const onClearSpy = vi.fn();

    render(
      <TuningLibraryHarness
        initialSettings={{
          name: "Alpha",
          scale: ["100.", "1200."],
        }}
        initialSource="user"
        initialPresetName="Alpha"
        onClearSpy={onClearSpy}
      />,
    );

    fireEvent.click(screen.getByText("Delete"));

    expect(loadUserTunings()).toEqual([]);
    expect(onClearSpy).toHaveBeenCalledTimes(1);
  });

  it("hides Delete when no user tuning is selected", () => {
    render(
      <TuningLibraryHarness
        initialSettings={{
          name: "Built A",
          scale: ["100.", "1200."],
        }}
        initialSource="builtin"
        initialPresetName="Built A"
      />,
    );

    expect(screen.queryByText("Delete")).toBeNull();
  });

  it("does not warn when switching away from a clean recalled user tuning", () => {
    localStorage.setItem(
      USER_TUNINGS_STORAGE_KEY,
      JSON.stringify([
        {
          name: "Alpha",
          scale: ["100.", "1200."],
        },
      ]),
    );
    const onLoadSpy = vi.fn();

    render(
      <TuningLibraryHarness
        initialSettings={{
          name: "Alpha",
          scale: ["100.", "1200."],
        }}
        initialSource="user"
        initialPresetName="Alpha"
        onLoadSpy={onLoadSpy}
      />,
    );

    fireEvent.change(screen.getByRole("combobox", { name: "Built-in tunings" }), {
      currentTarget: { value: "Built B" },
      target: { value: "Built B" },
    });

    expect(window.confirm).not.toHaveBeenCalled();
    expect(onLoadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Built B" }),
      expect.objectContaining({ source: "builtin" }),
    );
  });

  it("clears all user tunings after confirmation", () => {
    localStorage.setItem(
      USER_TUNINGS_STORAGE_KEY,
      JSON.stringify([
        { name: "Alpha", scale: ["100.", "1200."] },
        { name: "Beta", scale: ["200.", "1200."] },
      ]),
    );

    render(
      <TuningLibraryHarness
        initialSettings={{
          name: "Alpha",
          scale: ["100.", "1200."],
        }}
      />,
    );

    fireEvent.click(screen.getByText("Clear All"));
    fireEvent.click(screen.getByText("Yes, clear"));

    expect(loadUserTunings()).toEqual([]);
  });

  it("imports tuning json files into the user library and activates the last imported record", async () => {
    const onLoadSpy = vi.fn();

    render(
      <TuningLibraryHarness initialSettings={{ name: "", scale: null }} onLoadSpy={onLoadSpy} />,
    );

    const file = {
      name: "Imported.json",
      text: vi.fn(async () =>
        JSON.stringify({
          name: "Imported",
          scale: ["100.", "1200."],
        }),
      ),
    };

    fireEvent.change(document.querySelector('input[type="file"]'), {
      currentTarget: { files: [file] },
      target: { files: [file] },
    });

    await screen.findByRole("combobox", { name: "User tunings" });
    expect(loadUserTunings()).toEqual([
      expect.objectContaining({
        name: "Imported",
        scale: ["100.", "1200."],
      }),
    ]);
    expect(onLoadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Imported" }),
      expect.objectContaining({ source: "user" }),
    );
  });

  it("imports the good files and names each file it skipped", async () => {
    render(<TuningLibraryHarness initialSettings={{ name: "", scale: null }} onLoadSpy={vi.fn()} />);
    const file = (name, record) => ({ name, text: vi.fn(async () => JSON.stringify(record)) });
    const files = [
      file("Keys.json", { type: "hexatone-bindings", version: 1, name: "Keys", bindings: [] }),
      file("Good.json", { type: "hexatone-tuning", version: 1, name: "Good", scale: ["2/1"] }),
    ];
    fireEvent.change(document.querySelector('input[type="file"]'), {
      currentTarget: { files }, target: { files },
    });
    expect(await screen.findByText("Keys.json: This is a Hexatone keybindings file, not a tuning file."))
      .toBeTruthy();
    expect(loadUserTunings().map(record => record.name)).toEqual(["Good"]);
  });
});
