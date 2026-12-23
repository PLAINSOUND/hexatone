import { render, screen, fireEvent } from "@testing-library/preact";
import { useState } from "preact/hooks";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { answerPageDialog, mountPageDialogHost, pageDialogShowing } from "../shared/test-utils/page-dialog.js";
vi.mock("./preset-tunings/index.js", () => ({
  findPresetTuningByName: vi.fn((name) =>
    name === "Built A" || name === "Built B" ? { name, scale: ["100.", "1200."] } : null,
  ),
  isPresetTuningName: vi.fn((name) => name === "Built A" || name === "Built B"),
}));
import TuningLibrary from "./tuning-library.jsx";
import { tuningExportFile } from "./tuning-record.js";
import { loadUserTunings, saveUserTunings, USER_TUNINGS_STORAGE_KEY } from "./user-tunings.js";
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
  it.each([["builtin", false, "Saved"], ["builtin", true, "Edited"],
    ["user", false, "Saved"], ["user", true, "Edited"]])(
    "shows %s tuning status for dirty=%s only in the floating action",
    (source, dirty, status) => {
      const notify = vi.fn();
      const settings = { name: source === "builtin" ? "Built A" : "Mine", scale: ["100.", "1200."] };
      if (source === "user") saveUserTunings([settings]);
      render(<TuningLibrary presetGroups={presetGroups} settings={settings}
        currentModulationLibrary={[]} activeSource={source} activePresetName={settings.name}
        isPresetDirty={dirty} onSaveActionStateChange={notify} />);
      expect(screen.queryByText(status)).toBeNull();
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({ visible: true, status }));
    },
  );

  it("shows a generated user tuning with no saved copy as Edited", () => {
    // Divide names the tuning and selects it as a user tuning before any save.
    const notify = vi.fn();
    const settings = { name: "43ed2", scale: ["100.", "1200."] };
    render(<TuningLibrary presetGroups={presetGroups} settings={settings}
      currentModulationLibrary={[]} activeSource="user" activePresetName="43ed2"
      isPresetDirty={false} onSaveActionStateChange={notify} />);
    expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ visible: true, status: "Edited" }));
  });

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
      fireEvent.click(screen.getByText("Save"));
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
    localStorage.removeItem("hexatone_library_order");
    vi.restoreAllMocks();
    mountPageDialogHost();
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

    expect(pageDialogShowing()).toBe(false);
    expect(onLoadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Built B" }),
      expect.objectContaining({ source: "builtin" }),
    );
  });

  it("asks in the page before loading a user tuning over unsaved changes", async () => {
    saveUserTunings([{ name: "Saved", scale: ["200.", "1200."] }]);
    const onLoadSpy = vi.fn();
    render(
      <TuningLibraryHarness
        initialSettings={{ name: "Built A", scale: ["150.", "1200."] }}
        initialDirty
        initialSource="builtin"
        initialPresetName="Built A"
        onLoadSpy={onLoadSpy}
      />,
    );
    const menu = screen.getByRole("combobox", { name: "User tunings" });
    const before = menu.value;
    const choose = () => fireEvent.change(menu, { currentTarget: { value: "Saved" }, target: { value: "Saved" } });

    // Cancel: nothing loads, and the menu goes back to what is loaded.
    choose();
    expect(await answerPageDialog("Cancel")).toBe("Discard current unsaved tuning?");
    expect(onLoadSpy).not.toHaveBeenCalled();
    expect(menu.value).toBe(before);

    choose();
    await answerPageDialog("Discard");
    expect(onLoadSpy).toHaveBeenCalledWith(expect.objectContaining({ name: "Saved" }),
      expect.objectContaining({ source: "user" }));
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

    fireEvent.click(screen.getByText("Save"));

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

  it("numbers a built-in's name when saving an edited built-in, without asking to overwrite", () => {
    const onLoadSpy = vi.fn();
    render(
      <TuningLibraryHarness
        initialSettings={{ name: "Built A", scale: ["150.", "1200."] }}
        initialDirty
        initialSource="builtin"
        initialPresetName="Built A"
        onLoadSpy={onLoadSpy}
      />,
    );
    fireEvent.click(screen.getByText("Save"));
    expect(pageDialogShowing()).toBe(false);
    expect(loadUserTunings().map((entry) => entry.name)).toEqual(["Built A 2"]);
    expect(onLoadSpy).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Built A 2" }),
      expect.objectContaining({ source: "user" }));
    expect(screen.getByRole("combobox", { name: "User tunings" }).value).toBe("Built A 2");
  });

  it("keeps a user tuning's own name when it is also a built-in's", () => {
    saveUserTunings([{ name: "Built B", scale: ["100.", "1200."] }]);
    render(
      <TuningLibraryHarness
        initialSettings={{ name: "Built B", scale: ["300.", "1200."] }}
        initialSource="user"
        initialPresetName="Built B"
      />,
    );
    fireEvent.click(screen.getByText("Save"));
    expect(loadUserTunings().map((entry) => entry.name)).toEqual(["Built B"]);
    expect(loadUserTunings()[0].scale).toEqual(["300.", "1200."]);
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
    expect(screen.getByText("Save")).toBeTruthy();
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

    fireEvent.click(screen.getByText("Save"));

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

    fireEvent.click(screen.getByText("Save"));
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

  it("shows the placeholder for a generated tuning that is not saved", () => {
    localStorage.setItem(USER_TUNINGS_STORAGE_KEY,
      JSON.stringify([{ name: "Alpha", scale: ["100.", "1200."] }]));
    // After Divide: the user source with the generated name, not yet saved.
    render(<TuningLibraryHarness initialSettings={{ name: "12ed2", scale: ["100.0", "1200.0"] }}
      initialSource="user" initialPresetName="12ed2" />);

    const menu = screen.getByLabelText("User tunings");
    expect(menu.value).toBe("");
    expect(menu.selectedOptions[0].textContent).toBe("Choose a user tuning:");
    expect(screen.queryByText("Delete")).toBeNull();
    expect(screen.queryByText("⟳")).toBeNull();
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

    expect(pageDialogShowing()).toBe(false);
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

  it("imports tuning json files into the user library without opening them", async () => {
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
    expect(onLoadSpy).not.toHaveBeenCalled();
  });

  it("lists user tunings A–Z or in a custom order the arrows change", () => {
    saveUserTunings([
      { name: "Zeta", scale: ["2/1"] }, { name: "Alpha", scale: ["2/1"] }, { name: "Mid", scale: ["2/1"] },
    ]);
    render(<TuningLibraryHarness initialSettings={{ name: "Mid", scale: ["2/1"] }} initialSource="user" initialPresetName="Mid" />);
    const shown = () => [...screen.getByRole("combobox", { name: "User tunings" }).options].slice(1).map((o) => o.textContent);
    expect(shown()).toEqual(["Alpha", "Mid", "Zeta"]);
    fireEvent.change(screen.getByLabelText("User tunings order"), { target: { value: "custom" } });
    expect(shown()).toEqual(["Zeta", "Alpha", "Mid"]);
    fireEvent.click(screen.getByLabelText("Move Mid up"));
    expect(shown()).toEqual(["Zeta", "Mid", "Alpha"]);
    expect(loadUserTunings().map((t) => t.name)).toEqual(["Zeta", "Mid", "Alpha"]);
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
    const report = await screen.findByText(
      "Imported 1 tuning. Skipped 1: Keys.json: This is a Hexatone keybindings file, not a tuning file.",
    );
    expect(report.className).toBe("preset-notice settings-form__feedback");
    expect(loadUserTunings().map(record => record.name)).toEqual(["Good"]);
  });

  it("renames a built-in or existing name, reads Scala files, and reports an error when nothing imports", async () => {
    render(<TuningLibraryHarness initialSettings={{ name: "", scale: null }} onLoadSpy={vi.fn()} />);
    const input = document.querySelector('input[type="file"]');
    const text = (name, value) => ({ name, text: vi.fn(async () => value) });
    const builtIn = "Built A";
    const files = [
      text("a.json", JSON.stringify({ name: builtIn, scale: ["2/1"] })),
      text("Just.scl", "! Just.scl\nJust\n2\n!\n3/2\n2/1\n"),
    ];
    fireEvent.change(input, { currentTarget: { files }, target: { files } });
    await screen.findByText(`Imported 2 tunings. Renamed 1: ${builtIn} → ${builtIn} 2.`);
    expect(loadUserTunings().map(record => record.name)).toEqual([`${builtIn} 2`, "Just"]);

    const broken = [text("broken.json", "{")];
    fireEvent.change(input, { currentTarget: { files: broken }, target: { files: broken } });
    const error = await screen.findByText("No tunings imported. Skipped 1: broken.json: not valid JSON.");
    expect(error.className).toBe("preset-error");
  });
});
