import { fireEvent, render, screen } from "@testing-library/preact";
import { beforeEach, describe, expect, it, vi } from "vitest";
import LumatoneSettings from "./lumatone-settings.js";

const twelve = [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100];
const optionLabels = () => [...screen.getByRole("combobox", { name: "Scale Degree Filters" })
  .querySelectorAll("option")].map((option) => option.textContent);

// The panel mirrors the one Scale Degree Filter; changes go to onDegreeFilterChange.
function renderFilterPanel(settings = {}, props = {}) {
  const onDegreeFilterChange = vi.fn();
  const view = render(
    <LumatoneSettings
      settings={{ midi_passthrough: false, lumatone_out_port: null, degree_filter_mode: "all", degree_filter: "", ...settings }}
      rawPorts={{ output: { id: "lumatone", name: "Lumatone MIDI" } }}
      midiOutputs={new Map()}
      keysRef={{ current: null }}
      hasSysexMidi={true}
      onChange={vi.fn()}
      onDegreeFilterChange={onDegreeFilterChange}
      {...props}
    />,
  );
  return { onDegreeFilterChange, ...view };
}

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

  it("chooses the one Scale Degree Filter, without an editor", () => {
    const { onDegreeFilterChange } = renderFilterPanel({ degree_filters: [{ name: "Subset", degrees: [7, 0, 4] }] });
    expect(optionLabels()).toEqual(["All Degrees", "All Keys Dark", "──────── User Filters ────────", "Subset"]);
    expect(screen.queryByText("Filter Name")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save as new" })).toBeNull();
    expect(screen.getByText("Edit Filters in the Hexatone tab Scale Settings.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Scale Degree Filters"), { target: { value: "Subset" } });
    expect(onDegreeFilterChange).toHaveBeenCalledWith({ degree_filter_mode: "filter", degree_filter: "0,4,7" }, undefined);
    expect(onDegreeFilterChange).toHaveBeenCalledTimes(1);
  });

  it("keeps All Keys Dark a Lumatone setting and leaves it when a filter is chosen", () => {
    const { onDegreeFilterChange, unmount } = renderFilterPanel({ degree_filters: [{ name: "Subset", degrees: [0, 4] }] });
    fireEvent.change(screen.getByLabelText("Scale Degree Filters"), { target: { value: "dark" } });
    expect(onDegreeFilterChange).toHaveBeenLastCalledWith({ lumatone_degree_filter_dark: true });
    unmount();
    const dark = renderFilterPanel({ lumatone_degree_filter_dark: true, degree_filters: [{ name: "Subset", degrees: [0, 4] }] });
    const menu = screen.getByLabelText("Scale Degree Filters");
    expect(menu.value).toBe("dark");
    fireEvent.change(menu, { target: { value: "Subset" } });
    expect(dark.onDegreeFilterChange.mock.calls.map(([updates]) => updates)).toEqual([
      { lumatone_degree_filter_dark: false },
      { degree_filter_mode: "filter", degree_filter: "0,4" },
    ]);
  });

  it("switches applying the filter to key colours", () => {
    const { onDegreeFilterChange } = renderFilterPanel();
    const apply = screen.getByLabelText("Apply Filter to Lumatone Key Colours");
    expect(apply.checked).toBe(true);
    fireEvent.click(apply);
    expect(onDegreeFilterChange).toHaveBeenLastCalledWith({ lumatone_apply_degree_filter: false });
  });

  it("mirrors the global Auto-Generate and Send with Snapshot, with its own Include Degree 0", () => {
    const snapshots = [{ id: 1, notes: [{ midicents: 64 }, { midicents: 67 }] }];
    const tuning = { scale: twelve, equivInterval: 1200, reference_degree: 9, fundamental: 440 };
    const off = renderFilterPanel(tuning, { snapshots });
    expect(optionLabels()).toEqual(["All Degrees", "All Keys Dark"]);
    expect(screen.queryByLabelText("Send with Snapshot")).toBeNull();
    expect(screen.queryByLabelText("Include Degree 0")).toBeNull();
    fireEvent.click(screen.getByLabelText("Auto-Generate from Snapshots"));
    expect(off.onDegreeFilterChange).toHaveBeenLastCalledWith({ degree_filter_snapshots: true });
    off.unmount();

    const on = renderFilterPanel({ ...tuning, degree_filter_snapshots: true, lumatone_degree_filter_include_zero: true },
      { snapshots });
    expect(optionLabels()).toEqual(["All Degrees", "All Keys Dark", "──────── Snapshots ────────", "Snapshot 1"]);
    fireEvent.change(screen.getByLabelText("Scale Degree Filters"), { target: { value: "__snapshot__:1" } });
    expect(on.onDegreeFilterChange).toHaveBeenLastCalledWith({ degree_filter_mode: "filter", degree_filter: "0,4,7" }, undefined);
    fireEvent.click(screen.getByLabelText("Include Degree 0"));
    expect(on.onDegreeFilterChange).toHaveBeenLastCalledWith({ lumatone_degree_filter_include_zero: false });
    fireEvent.click(screen.getByLabelText("Send with Snapshot"));
    expect(on.onDegreeFilterChange).toHaveBeenLastCalledWith({ degree_filter_send_with_snapshot: true });
  });

  it("shows generated snapshot filters when snapshots load later", () => {
    const settings = { degree_filter_snapshots: true, scale: twelve, equivInterval: 1200, reference_degree: 9, fundamental: 440 };
    const { rerender } = renderFilterPanel(settings, { snapshots: [] });
    expect(optionLabels()).toEqual(["All Degrees", "All Keys Dark"]);
    rerender(
      <LumatoneSettings
        settings={{ midi_passthrough: false, degree_filter_mode: "all", degree_filter: "", ...settings }}
        snapshots={[{ id: 1, notes: [{ midicents: 69 }, { midicents: 64 }, { midicents: 60 }] }]}
        rawPorts={{ output: { id: "lumatone", name: "Lumatone MIDI" } }}
        midiOutputs={new Map()}
        keysRef={{ current: null }}
        hasSysexMidi={true}
        onChange={vi.fn()}
      />,
    );
    expect(optionLabels()).toEqual(["All Degrees", "All Keys Dark", "──────── Snapshots ────────", "Snapshot 1"]);
  });

  it("builds snapshot filters from restored raw Scala settings when a normalized tuning runtime is available", () => {
    renderFilterPanel({
      degree_filter_snapshots: true,
      scale: ["100.0", "200.0", "300.0", "400.0", "500.0", "600.0", "700.0", "800.0", "900.0", "1000.0", "1100.0", "2/1"],
      equivInterval: 1200, reference_degree: 9, fundamental: 440,
    }, {
      tuningRuntime: { scale: twelve, equivInterval: 1200, referenceDegree: 9, fundamental: 440 },
      snapshots: [{ id: 1, notes: [{ midicents: 69 }, { midicents: 64 }, { midicents: 60 }] }],
    });
    expect(optionLabels()).toEqual(["All Degrees", "All Keys Dark", "──────── Snapshots ────────", "Snapshot 1"]);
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
    expect(screen.queryByText("Scale Degree Filters")).toBeNull();
  });
});
