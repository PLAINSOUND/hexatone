import { fireEvent, render, screen } from "@testing-library/preact";
import { useState } from "preact/hooks";
import { beforeEach, describe, expect, it, vi } from "vitest";
import LumatoneSettings from "./lumatone-settings.js";

// Filters belong to the tuning: keep its list in state as the app does.
function WithTuningFilters({ initial = [], onSave, settings, ...props }) {
  const [filters, setFilters] = useState(initial);
  const save = (next) => { onSave?.(next); setFilters(next); };
  return <LumatoneSettings {...props} settings={{ ...settings, degree_filters: filters }} onSaveTuningFilters={save} />;
}
import {
  LUMATONE_COLOR_FILTER_LIBRARY_KEY,
  LUMATONE_COLOR_FILTER_SELECTED_KEY,
} from "../../shared/controllers/lumatone-color-filters.js";

describe("LumatoneSettings", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("offers centred output colour faders with persistent live settings", () => {
    const onChange = vi.fn();
    render(<LumatoneSettings
      settings={{ midi_passthrough: true }}
      rawPorts={{ output: { id: "lumatone", name: "Lumatone" } }}
      midiOutputs={new Map()}
      keysRef={{ current: {} }}
      hasSysexMidi={true}
      onChange={onChange}
    />);
    const brightness = screen.getByRole("slider", { name: "LED Brightness" });
    const saturation = screen.getByRole("slider", { name: "LED Saturation" });
    for (const slider of [brightness, saturation]) {
      expect(slider.getAttribute("aria-valuenow")).toBe("100");
      expect(slider.getAttribute("aria-valuemin")).toBe("0");
      expect(slider.getAttribute("aria-valuemax")).toBe("200");
    }
    fireEvent.keyDown(brightness, { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledWith("lumatone_led_brightness", 1.01);
    expect(localStorage.getItem("lumatone_led_brightness")).toBe("1.01");
    fireEvent.keyDown(saturation, { key: "Home" });
    expect(onChange).toHaveBeenCalledWith("lumatone_led_saturation", 0);
  });

  it("probes through the app-owned driver without depending on the Keys attachment", async () => {
    const onProbeLumatoneConnection = vi.fn().mockResolvedValue({
      ok: true,
      elapsedMs: 4,
      bytes: [0xf0, 0x00, 0x21, 0x50, 0, 0x31, 1, 1, 3, 0, 0xf7],
    });

    render(
      <LumatoneSettings
        settings={{ midi_passthrough: false, lumatone_led_sync: false }}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone" } }}
        midiOutputs={new Map()}
        keysRef={{ current: { lumatoneLEDs: null } }}
        hasSysexMidi={true}
        driverReady={true}
        onProbeLumatoneConnection={onProbeLumatoneConnection}
        onChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Test Lumatone SysEx connection" }));

    expect(onProbeLumatoneConnection).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Reply in 4 ms/)).toBeTruthy();
    const response = screen.getByRole("status");
    const button = screen.getByRole("button", { name: "Test Lumatone SysEx connection" });
    expect(response.parentElement).toBe(button.parentElement);
    expect(response.nextElementSibling).toBe(button);
    expect(response.classList.contains("settings-form__feedback")).toBe(true);
  });

  it("keeps the connection test disabled until the lazy driver is ready", () => {
    render(
      <LumatoneSettings
        settings={{ midi_passthrough: false, lumatone_led_sync: false }}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone" } }}
        midiOutputs={new Map()}
        keysRef={{ current: {} }}
        hasSysexMidi={true}
        driverReady={false}
        onProbeLumatoneConnection={vi.fn()}
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Test Lumatone SysEx connection" }).disabled).toBe(
      true,
    );
  });

  it("recovers the connection-test UI when the transport throws", async () => {
    render(
      <LumatoneSettings
        settings={{ midi_passthrough: false, lumatone_led_sync: false }}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone" } }}
        midiOutputs={new Map()}
        keysRef={{ current: {} }}
        hasSysexMidi={true}
        driverReady={true}
        onProbeLumatoneConnection={vi.fn().mockRejectedValue(new Error("send failed"))}
        onChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Test Lumatone SysEx connection" }));

    expect(await screen.findByText("Lumatone SysEx test failed: send failed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Test Lumatone SysEx connection" }).disabled).toBe(
      false,
    );
  });

  it("keeps Send Layout and Colours disabled until its driver is ready", () => {
    render(
      <LumatoneSettings
        settings={{ midi_passthrough: false, lumatone_led_sync: true }}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone" } }}
        midiOutputs={new Map()}
        keysRef={{ current: {} }}
        hasSysexMidi={true}
        driverReady={false}
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Send Layout and Colours" }).disabled).toBe(true);
  });

  it("sends the current 2D layout and colours from the manual button", () => {
    const sendLumatoneLayoutAndColours = vi.fn();
    render(
      <LumatoneSettings
        settings={{ midi_passthrough: false, lumatone_led_sync: true }}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone" }}}
        midiOutputs={new Map()}
        keysRef={{ current: { sendLumatoneLayoutAndColours } }}
        hasSysexMidi={true}
        driverReady={true}
        onChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Send Layout and Colours" }));
    expect(sendLumatoneLayoutAndColours).toHaveBeenCalledOnce();
  });

  it("applies a saved colour filter from the selector", () => {

    const onChange = vi.fn();
    const saveControllerPref = vi.fn();
    const keysRef = {
      current: {
        settings: { lumatone_led_sync: true },
        syncLumatoneLEDs: vi.fn(),
      },
    };

    render(
      <LumatoneSettings
        settings={{
          midi_passthrough: false,
          lumatone_out_port: null,
          lumatone_led_sync: true,
          lumatone_degree_filter_mode: "all",
          lumatone_degree_filter: "",
          degree_filters: [{ name: "Subset", degrees: [7, 0, 4] }],
        }}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone MIDI" } }}
        midiOutputs={new Map()}
        keysRef={keysRef}
        hasSysexMidi={true}
        onChange={onChange}
        saveControllerPref={saveControllerPref}
      />,
    );

    fireEvent.change(screen.getByLabelText("Lumatone Colour Filters"), {
      target: { value: "Subset" },
    });

    expect(onChange).toHaveBeenCalledWith("lumatone_degree_filter_mode", "filter");
    expect(onChange).toHaveBeenCalledWith("lumatone_degree_filter", "0,4,7");
    expect(saveControllerPref).toHaveBeenCalledWith(null, "lumatone_degree_filter_mode", "filter");
    expect(saveControllerPref).toHaveBeenCalledWith(null, "lumatone_degree_filter", "0,4,7");
    expect(keysRef.current.syncLumatoneLEDs).toHaveBeenCalledTimes(1);
  });

  describe("filter editor", () => {
    // Settings and the tuning's filters live in state, as in the app.
    const renderEditor = ({ filters = [{ name: "Subset", degrees: [0, 4] }], mode = "all", filter = "", scale } = {}) => {
      const onSave = vi.fn();
      function Live() {
        const [settings, setSettings] = useState({ midi_passthrough: false, lumatone_out_port: null,
          lumatone_led_sync: true, lumatone_degree_filter_mode: mode, lumatone_degree_filter: filter, scale });
        const [list, setList] = useState(filters);
        return <LumatoneSettings settings={{ ...settings, degree_filters: list }}
          onSaveTuningFilters={(next) => { onSave(next); setList(next); }}
          onChange={(key, value) => setSettings((current) => ({ ...current, [key]: value }))}
          rawPorts={{ output: { id: "lumatone", name: "Lumatone MIDI" } }} midiOutputs={new Map()}
          keysRef={{ current: null }} hasSysexMidi={true} saveControllerPref={vi.fn()} />;
      }
      render(<Live />);
      return onSave;
    };
    const menu = () => screen.getByRole("combobox", { name: "Lumatone Colour Filters" });
    const nameField = () => screen.getByLabelText("Lumatone filter name");
    const degreesField = () => screen.getByLabelText("Lumatone filter scale degrees");
    const button = (name) => screen.getByRole("button", { name });
    const optionLabels = () => [...menu().querySelectorAll("option")].map((option) => option.textContent);

    it("shows name and degree fields with Save and Save as new, without Open or Write", () => {
      renderEditor();
      expect(screen.getByText("Lumatone Colour Filters")).toBeTruthy();
      expect(screen.getByText("Filter Name")).toBeTruthy();
      expect(screen.getByText("Filtered Scale Degrees")).toBeTruthy();
      expect(button("Save as new")).toBeTruthy();
      expect(button("Save").disabled).toBe(true);
      expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Write" })).toBeNull();
    });

    it("saves as new under the next free User Filter number and selects it", () => {
      const onSave = renderEditor({ filters: [{ name: "User Filter 1", degrees: [0] }, { name: "User Filter 3", degrees: [4] }] });
      expect(nameField().placeholder).toBe("User Filter 2");
      fireEvent.input(degreesField(), { target: { value: "0, 7" } });
      fireEvent.click(button("Save as new"));
      expect(onSave.mock.lastCall[0].map((entry) => entry.name)).toEqual(["User Filter 1", "User Filter 3", "User Filter 2"]);
      expect(menu().value).toBe("User Filter 2");
      expect(nameField().value).toBe("User Filter 2");
      expect(button("Delete")).toBeTruthy();
    });

    it("saves edits and a rename into the selected filter", () => {
      const onSave = renderEditor();
      fireEvent.change(menu(), { target: { value: "Subset" } });
      expect(nameField().value).toBe("Subset");
      expect(button("Save").disabled).toBe(true);
      fireEvent.input(degreesField(), { target: { value: "0, 7" } });
      fireEvent.keyDown(degreesField(), { key: "Enter" });
      // The edited filter stays selected until it is saved or reverted.
      expect(menu().value).toBe("Subset");
      fireEvent.input(nameField(), { target: { value: "Fifth" } });
      fireEvent.click(button("Save"));
      expect(onSave.mock.lastCall[0]).toEqual([{ name: "Fifth", degrees: [0, 7] }]);
      expect(menu().value).toBe("Fifth");
      expect(button("Save").disabled).toBe(true);
    });

    it("saves a copy of the selected filter when its name is unchanged", () => {
      const onSave = renderEditor();
      fireEvent.change(menu(), { target: { value: "Subset" } });
      fireEvent.click(button("Save as new"));
      expect(onSave.mock.lastCall[0]).toEqual([
        { name: "Subset", degrees: [0, 4] }, { name: "User Filter 1", degrees: [0, 4] },
      ]);
      expect(menu().value).toBe("User Filter 1");
    });

    it("refuses a name another filter uses", () => {
      const onSave = renderEditor({ filters: [{ name: "Subset", degrees: [0, 4] }, { name: "Other", degrees: [2] }] });
      fireEvent.change(menu(), { target: { value: "Subset" } });
      fireEvent.input(nameField(), { target: { value: "Other" } });
      expect(screen.getByText("Name already used")).toBeTruthy();
      expect(button("Save").disabled).toBe(true);
      expect(button("Save as new").disabled).toBe(true);
      expect(onSave).not.toHaveBeenCalled();
    });

    it("selects the newly saved filter even when another has the same degrees", () => {
      renderEditor();
      fireEvent.input(nameField(), { target: { value: "Same degrees" } });
      fireEvent.input(degreesField(), { target: { value: "0, 4" } });
      fireEvent.click(button("Save as new"));
      expect(menu().value).toBe("Same degrees");
    });

    it("asks inline before Clear All, in place of the save buttons", () => {
      const onSave = renderEditor();
      fireEvent.click(button("Clear All"));
      expect(screen.getByText("Clear all user filters?")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Save as new" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      fireEvent.click(button("Cancel"));
      expect(onSave).not.toHaveBeenCalled();
      expect(button("Save as new")).toBeTruthy();
      fireEvent.click(button("Clear All"));
      fireEvent.click(button("Yes, clear"));
      expect(onSave).toHaveBeenLastCalledWith([]);
      expect(screen.queryByRole("button", { name: "Clear All" })).toBeNull();
      expect(button("Save as new")).toBeTruthy();
    });

    it("offers to trim filters after the scale shrinks, deleting any left empty", () => {
      const twelve = Array.from({ length: 12 }, (_, i) => `${(i + 1) * 100}.`);
      const onSave = renderEditor({ scale: twelve, filters: [
        { name: "Keep", degrees: [0, 4] }, { name: "Mixed", degrees: [0, 13] }, { name: "Gone", degrees: [14] },
      ] });
      expect(screen.getByText("2 filters use degrees above 11")).toBeTruthy();
      fireEvent.click(button("Trim"));
      fireEvent.click(button("Cancel"));
      expect(onSave).not.toHaveBeenCalled();
      fireEvent.click(button("Trim"));
      fireEvent.click(button("Yes, trim"));
      expect(onSave).toHaveBeenLastCalledWith([{ name: "Keep", degrees: [0, 4] }, { name: "Mixed", degrees: [0] }]);
      expect(screen.queryByText(/degrees above/)).toBeNull();
    });

    it("lists the tuning's filters, then older global filters, and moves one into the tuning", () => {
      localStorage.setItem(LUMATONE_COLOR_FILTER_LIBRARY_KEY, JSON.stringify([{ name: "Old", degrees: [2] }]));
      const onSave = renderEditor();
      expect(optionLabels()).toEqual([
        "All Degrees", "All Keys Dark", "──────── User Filters ────────", "Subset",
        "──── Older filters (all tunings) ────", "Old",
      ]);
      fireEvent.change(menu(), { target: { value: "legacy:Old" } });
      expect(nameField().value).toBe("Old");
      fireEvent.click(button("Save as new"));
      expect(onSave.mock.lastCall[0]).toEqual([{ name: "Subset", degrees: [0, 4] }, { name: "Old", degrees: [2] }]);
      expect(JSON.parse(localStorage.getItem(LUMATONE_COLOR_FILTER_LIBRARY_KEY))).toEqual([]);
    });
  });

  it("applies the All Keys Dark built-in option", () => {
    const onChange = vi.fn();
    const saveControllerPref = vi.fn();
    const keysRef = {
      current: {
        settings: { lumatone_led_sync: true },
        syncLumatoneLEDs: vi.fn(),
      },
    };

    render(
      <LumatoneSettings
        settings={{
          midi_passthrough: false,
          lumatone_out_port: null,
          lumatone_led_sync: true,
          lumatone_degree_filter_mode: "all",
          lumatone_degree_filter: "",
        }}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone MIDI" } }}
        midiOutputs={new Map()}
        keysRef={keysRef}
        hasSysexMidi={true}
        onChange={onChange}
        saveControllerPref={saveControllerPref}
      />,
    );

    fireEvent.change(screen.getByLabelText("Lumatone Colour Filters"), {
      target: { value: "dark" },
    });

    expect(onChange).toHaveBeenCalledWith("lumatone_degree_filter_mode", "dark");
    expect(onChange).toHaveBeenCalledWith("lumatone_degree_filter", "");
    expect(saveControllerPref).toHaveBeenCalledWith(null, "lumatone_degree_filter_mode", "dark");
    expect(saveControllerPref).toHaveBeenCalledWith(null, "lumatone_degree_filter", "");
    expect(keysRef.current.syncLumatoneLEDs).toHaveBeenCalledTimes(1);
  });

  it("offers live snapshot-derived filter entries only when auto-generation is enabled", () => {
    const onChange = vi.fn();
    const saveControllerPref = vi.fn();
    const keysRef = {
      current: {
        settings: { lumatone_led_sync: true },
        syncLumatoneLEDs: vi.fn(),
      },
    };

    render(
      <LumatoneSettings
        settings={{
          midi_passthrough: false,
          lumatone_out_port: null,
          lumatone_led_sync: true,
          lumatone_degree_filter_mode: "all",
          lumatone_degree_filter: "",
          lumatone_degree_filter_snapshots: false,
          scale: [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100],
          equivInterval: 1200,
          reference_degree: 9,
          fundamental: 440,
        }}
        snapshots={[
          {
            id: 1,
            notes: [{ midicents: 69 }, { midicents: 64 }, { midicents: 60 }],
          },
        ]}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone MIDI" } }}
        midiOutputs={new Map()}
        keysRef={keysRef}
        hasSysexMidi={true}
        onChange={onChange}
        saveControllerPref={saveControllerPref}
      />,
    );

    const select = screen.getByRole("combobox", { name: "Lumatone Colour Filters" });
    expect([...select.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "All Degrees",
      "All Keys Dark",
    ]);

    expect(screen.queryByLabelText("Send with Snapshot")).toBeNull();

    fireEvent.click(screen.getByLabelText("Auto-Generate from Snapshots"));

    expect(onChange).toHaveBeenCalledWith("lumatone_degree_filter_snapshots", true);
    expect(saveControllerPref).toHaveBeenCalledWith(null, "lumatone_degree_filter_snapshots", true);
  });

  it("shows Send with Snapshot under Auto-Generate from Snapshots and saves it", () => {
    const onChange = vi.fn();
    const saveControllerPref = vi.fn();
    render(
      <LumatoneSettings
        settings={{
          midi_passthrough: false,
          lumatone_out_port: null,
          lumatone_degree_filter_mode: "all",
          lumatone_degree_filter: "",
          lumatone_degree_filter_snapshots: true,
          lumatone_degree_filter_send_with_snapshot: false,
          scale: [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100],
          equivInterval: 1200,
          reference_degree: 9,
          fundamental: 440,
        }}
        snapshots={[]}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone MIDI" } }}
        midiOutputs={new Map()}
        keysRef={{ current: null }}
        hasSysexMidi={true}
        onChange={onChange}
        saveControllerPref={saveControllerPref}
      />,
    );

    const checkbox = screen.getByLabelText("Send with Snapshot");
    expect(checkbox.checked).toBe(false);
    fireEvent.click(checkbox);
    expect(onChange).toHaveBeenCalledWith("lumatone_degree_filter_send_with_snapshot", true);
    expect(saveControllerPref).toHaveBeenCalledWith(
      null,
      "lumatone_degree_filter_send_with_snapshot",
      true,
    );
  });

  it("shows Include Degree 0 under Auto-Generate from Snapshots and saves it", () => {
    const onChange = vi.fn();
    const saveControllerPref = vi.fn();
    render(
      <LumatoneSettings
        settings={{
          lumatone_degree_filter_mode: "all",
          lumatone_degree_filter: "",
          lumatone_degree_filter_snapshots: true,
          scale: [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100],
          equivInterval: 1200,
          reference_degree: 9,
          fundamental: 440,
        }}
        snapshots={[{ id: 1, notes: [{ midicents: 64 }, { midicents: 67 }] }]}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone MIDI" } }}
        midiOutputs={new Map()}
        keysRef={{ current: null }}
        hasSysexMidi={true}
        onChange={onChange}
        saveControllerPref={saveControllerPref}
      />,
    );
    const checkbox = screen.getByLabelText("Include Degree 0");
    expect(checkbox.checked).toBe(false);
    fireEvent.click(checkbox);
    expect(onChange).toHaveBeenCalledWith("lumatone_degree_filter_include_zero", true);
    expect(saveControllerPref).toHaveBeenCalledWith(null, "lumatone_degree_filter_include_zero", true);
  });

  it("applies an enabled snapshot-derived filter against the current tuning", () => {
    const onChange = vi.fn();
    const keysRef = {
      current: {
        settings: { lumatone_led_sync: true },
        syncLumatoneLEDs: vi.fn(),
      },
    };

    render(
      <LumatoneSettings
        settings={{
          midi_passthrough: false,
          lumatone_out_port: null,
          lumatone_led_sync: true,
          lumatone_degree_filter_mode: "all",
          lumatone_degree_filter: "",
          lumatone_degree_filter_snapshots: true,
          scale: [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100],
          equivInterval: 1200,
          reference_degree: 9,
          fundamental: 440,
        }}
        snapshots={[
          {
            id: 1,
            notes: [{ midicents: 69 }, { midicents: 64 }, { midicents: 60 }],
          },
        ]}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone MIDI" } }}
        midiOutputs={new Map()}
        keysRef={keysRef}
        hasSysexMidi={true}
        onChange={onChange}
      />,
    );

    const select = screen.getByRole("combobox", { name: "Lumatone Colour Filters" });
    expect([...select.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "All Degrees",
      "All Keys Dark",
      "──────── Snapshots ────────",
      "Snapshot 1",
    ]);

    fireEvent.change(select, { target: { value: "__snapshot__:1" } });

    expect(onChange).toHaveBeenCalledWith("lumatone_degree_filter_mode", "filter");
    expect(onChange).toHaveBeenCalledWith("lumatone_degree_filter", "0,4,9");
    expect(keysRef.current.syncLumatoneLEDs).toHaveBeenCalledTimes(1);
  });

  it("shows generated snapshot filters when the setting is already enabled and snapshots load later", () => {
    const onChange = vi.fn();
    const keysRef = {
      current: {
        settings: { lumatone_led_sync: true },
        syncLumatoneLEDs: vi.fn(),
      },
    };

    const props = {
      settings: {
        midi_passthrough: false,
        lumatone_out_port: null,
        lumatone_led_sync: true,
        lumatone_degree_filter_mode: "all",
        lumatone_degree_filter: "",
        lumatone_degree_filter_snapshots: true,
        scale: [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100],
        equivInterval: 1200,
        reference_degree: 9,
        fundamental: 440,
      },
      rawPorts: { output: { id: "lumatone", name: "Lumatone MIDI" } },
      midiOutputs: new Map(),
      keysRef,
      hasSysexMidi: true,
      onChange,
    };

    const { rerender } = render(<LumatoneSettings {...props} snapshots={[]} />);

    let select = screen.getByRole("combobox", { name: "Lumatone Colour Filters" });
    expect([...select.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "All Degrees",
      "All Keys Dark",
    ]);

    rerender(
      <LumatoneSettings
        {...props}
        snapshots={[
          {
            id: 1,
            notes: [{ midicents: 69 }, { midicents: 64 }, { midicents: 60 }],
          },
        ]}
      />,
    );

    select = screen.getByRole("combobox", { name: "Lumatone Colour Filters" });
    expect([...select.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "All Degrees",
      "All Keys Dark",
      "──────── Snapshots ────────",
      "Snapshot 1",
    ]);
  });

  it("builds generated snapshot filters from restored raw Scala settings when a normalized tuning runtime is available", () => {
    const onChange = vi.fn();
    const keysRef = {
      current: {
        settings: { lumatone_led_sync: true },
        syncLumatoneLEDs: vi.fn(),
      },
    };

    render(
      <LumatoneSettings
        settings={{
          midi_passthrough: false,
          lumatone_out_port: null,
          lumatone_led_sync: true,
          lumatone_degree_filter_mode: "all",
          lumatone_degree_filter: "",
          lumatone_degree_filter_snapshots: true,
          scale: [
            "100.0",
            "200.0",
            "300.0",
            "400.0",
            "500.0",
            "600.0",
            "700.0",
            "800.0",
            "900.0",
            "1000.0",
            "1100.0",
            "2/1",
          ],
          equivInterval: 1200,
          reference_degree: 9,
          fundamental: 440,
        }}
        tuningRuntime={{
          scale: [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100],
          equivInterval: 1200,
          referenceDegree: 9,
          fundamental: 440,
        }}
        snapshots={[
          {
            id: 1,
            notes: [{ midicents: 69 }, { midicents: 64 }, { midicents: 60 }],
          },
        ]}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone MIDI" } }}
        midiOutputs={new Map()}
        keysRef={keysRef}
        hasSysexMidi={true}
        onChange={onChange}
      />,
    );

    const select = screen.getByRole("combobox", { name: "Lumatone Colour Filters" });
    expect([...select.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "All Degrees",
      "All Keys Dark",
      "──────── Snapshots ────────",
      "Snapshot 1",
    ]);
  });

  it("lets the user reorder saved filters in the menu", () => {
    localStorage.setItem(LUMATONE_COLOR_FILTER_SELECTED_KEY, "Second");

    render(
      <WithTuningFilters
        initial={[{ name: "First", degrees: [0] }, { name: "Second", degrees: [7] }]}
        settings={{
          midi_passthrough: false,
          lumatone_out_port: null,
          lumatone_led_sync: true,
          lumatone_degree_filter_mode: "filter",
          lumatone_degree_filter: "7",
        }}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone MIDI" } }}
        midiOutputs={new Map()}
        keysRef={{
          current: {
            settings: { lumatone_led_sync: true },
            syncLumatoneLEDs: vi.fn(),
          },
        }}
        hasSysexMidi={true}
        onChange={vi.fn()}
      />,
    );

    const select = screen.getByRole("combobox", { name: "Lumatone Colour Filters" });
    expect([...select.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "All Degrees",
      "All Keys Dark",
      "──────── User Filters ────────",
      "First",
      "Second",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Move filter up" }));

    expect([...select.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "All Degrees",
      "All Keys Dark",
      "──────── User Filters ────────",
      "Second",
      "First",
    ]);
  });

  it("sends a generated 2D bypass layout without a blocking alert", () => {
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
    const sendLumatoneBypassLayout = vi.fn(() => ({
      exactCount: 270,
      disabledCount: 10,
      totalCount: 280,
    }));

    render(
      <LumatoneSettings
        settings={{
          midi_passthrough: true,
          lumatone_out_port: null,
          lumatone_led_sync: true,
          lumatone_degree_filter_mode: "all",
          lumatone_degree_filter: "",
        }}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone MIDI" } }}
        midiOutputs={new Map()}
        keysRef={{
          current: {
            settings: { lumatone_led_sync: true },
            sendLumatoneBypassLayout,
          },
        }}
        hasSysexMidi={true}
        onChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByText("Send Layout and Colours").closest("button"));

    expect(sendLumatoneBypassLayout).toHaveBeenCalledTimes(1);
    expect(alertSpy).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  it("enables auto-send without triggering an immediate duplicate colour sync from the checkbox handler", () => {
    const onChange = vi.fn();
    const onEnableLumatoneAutoSync = vi.fn();
    const keysRef = {
      current: {
        settings: { lumatone_led_sync: false },
      },
    };

    render(
      <LumatoneSettings
        settings={{
          midi_passthrough: false,
          lumatone_out_port: null,
          lumatone_led_sync: false,
          lumatone_degree_filter_mode: "all",
          lumatone_degree_filter: "",
        }}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone MIDI" } }}
        midiOutputs={new Map()}
        keysRef={keysRef}
        hasSysexMidi={true}
        onChange={onChange}
        onEnableLumatoneAutoSync={onEnableLumatoneAutoSync}
      />,
    );

    fireEvent.click(screen.getByRole("checkbox", { name: /Automatically Send Layout and Colours/i }));

    expect(onChange).toHaveBeenCalledWith("lumatone_led_sync", true);
    expect(keysRef.current.settings.lumatone_led_sync).toBe(true);
    expect(onEnableLumatoneAutoSync).toHaveBeenCalledTimes(1);
  });

  it("keeps LED Output and the bypass layout sender visible in bypass mode only", () => {
    render(
      <LumatoneSettings
        settings={{
          midi_passthrough: true,
          lumatone_out_port: null,
          lumatone_led_sync: true,
          lumatone_degree_filter_mode: "all",
          lumatone_degree_filter: "",
        }}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone MIDI" } }}
        midiOutputs={new Map()}
        keysRef={{ current: { settings: {} } }}
        hasSysexMidi={true}
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByText("LED Output (SysEx)")).toBeTruthy();
    expect(screen.getByText("2D Bypass Key Layout")).toBeTruthy();
    expect(screen.getByText("Send Layout and Colours")).toBeTruthy();
    expect(screen.queryByText("Send Blank Layout")).toBeNull();
    expect(screen.queryByText("Automatically Send Layout and Colours")).toBeNull();
    expect(screen.queryByText("Lumatone Colour Filters")).toBeNull();
  });
});
