import { fireEvent, render, screen } from "@testing-library/preact";
import HakenContinuumSettings from "./haken-continuum-settings.js";

const twelve = [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100];
const optionLabels = () => [...screen.getByRole("combobox", { name: "Continuum Raster Filters" })
  .querySelectorAll("option")].map((option) => option.textContent);

// The panel mirrors the one Scale Degree Filter; changes go to onDegreeFilterChange.
function renderFilterPanel(settings = {}, props = {}) {
  const onDegreeFilterChange = vi.fn();
  const saveControllerPref = vi.fn();
  const onChange = vi.fn();
  const view = render(
    <HakenContinuumSettings
      ctrl={{ id: "hakenaudio" }}
      settings={{ degree_filter_mode: "all", degree_filter: "", ...settings }}
      rawPorts={{ output: { id: "umone-out", name: "UM-ONE" } }}
      midiOutputs={new Map()}
      onChange={onChange}
      saveControllerPref={saveControllerPref}
      onDegreeFilterChange={onDegreeFilterChange}
      hakenPedalLearnActive={false}
      {...props}
    />,
  );
  return { onDegreeFilterChange, saveControllerPref, onChange, ...view };
}

describe("HakenContinuumSettings", () => {
  it("places Reverse Y Response before Continuum X Glide and saves the preference", () => {
    const onChange = vi.fn();
    const saveControllerPref = vi.fn();
    render(<HakenContinuumSettings ctrl={{ id: "hakenaudio" }} settings={{}}
      onChange={onChange} saveControllerPref={saveControllerPref} />);

    const reverse = screen.getByRole("checkbox", { name: "Reverse Y Response" });
    const glide = screen.getByRole("combobox", { name: "Continuum X Glide" });
    expect(reverse.closest("label").compareDocumentPosition(glide.closest("label")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(reverse);
    expect(onChange).toHaveBeenCalledWith("hakenaudio_reverse_y", true);
    expect(saveControllerPref).toHaveBeenCalledWith(expect.anything(), "hakenaudio_reverse_y", true,
      expect.anything(), { hakenaudio_reverse_y: true });
  });

  it("shows default attack suppression and off at zero", () => {
    const props = {
      ctrl: { id: "hakenaudio" },
      settings: {},
      onChange: vi.fn(),
      saveControllerPref: vi.fn(),
    };
    const { rerender } = render(<HakenContinuumSettings {...props} />);
    expect(screen.getByText("80 ms")).toBeTruthy();
    rerender(
      <HakenContinuumSettings
        {...props}
        settings={{ hakenaudio_raster_attack_suppression_ms: 0 }}
      />,
    );
    expect(screen.getByText("off")).toBeTruthy();
  });
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("stores the Continuum output port override for the current session only", () => {
    const onChange = vi.fn();
    const saveControllerPref = vi.fn();
    const settings = {
      hakenaudio_out_port: null,
      hakenaudio_x_glide_mode: "pitch_bending",
      hakenaudio_glide_flip_cc: 67,
    };
    const midiOutputs = new Map([
      ["umone-out", { id: "umone-out", name: "UM-ONE" }],
      ["other-out", { id: "other-out", name: "Other Port" }],
    ]);

    render(
      <HakenContinuumSettings
        ctrl={{ id: "hakenaudio" }}
        settings={settings}
        rawPorts={{ output: { id: "umone-out", name: "UM-ONE" } }}
        midiOutputs={midiOutputs}
        onChange={onChange}
        saveControllerPref={saveControllerPref}
        hakenPedalLearnActive={false}
      />,
    );

    fireEvent.click(screen.getByText("Continuum Control Port"));
    fireEvent.change(screen.getByDisplayValue("Auto detect"), {
      target: { value: "other-out" },
    });

    expect(onChange).toHaveBeenCalledWith("hakenaudio_out_port", "other-out");
    expect(saveControllerPref).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("hakenaudio_out_port")).toBe("other-out");
  });

  it("chooses the one Scale Degree Filter, without an editor or All Keys Dark", () => {
    localStorage.clear();
    const { onDegreeFilterChange } = renderFilterPanel({ degree_filters: [{ name: "Triad", degrees: [0, 4, 7] }] });
    expect(optionLabels()).toEqual(["All Degrees", "──────── User Filters ────────", "Triad"]);
    expect(screen.queryByText("Filter Name")).toBeNull();
    expect(screen.queryByText("All Keys Dark")).toBeNull();
    fireEvent.change(screen.getByLabelText("Continuum Raster Filters"), { target: { value: "Triad" } });
    expect(onDegreeFilterChange).toHaveBeenCalledWith({ degree_filter_mode: "filter", degree_filter: "0,4,7" }, undefined);
  });

  it("stores applying the filter to the raster per controller", () => {
    const { saveControllerPref, onChange } = renderFilterPanel();
    const apply = screen.getByLabelText("Apply Filter to Raster");
    expect(apply.checked).toBe(true);
    fireEvent.click(apply);
    expect(onChange).toHaveBeenCalledWith("hakenaudio_apply_raster_filter", false);
    expect(saveControllerPref).toHaveBeenCalledWith(expect.anything(), "hakenaudio_apply_raster_filter", false,
      expect.anything(), { hakenaudio_apply_raster_filter: false });
  });

  it("mirrors the global Auto-Generate, with its own Include Degree 0", () => {
    const snapshots = [{ id: 1, notes: [{ midicents: 64 }, { midicents: 67 }] }];
    const tuning = { scale: twelve, equivInterval: 1200, reference_degree: 9, fundamental: 440 };
    const off = renderFilterPanel(tuning, { snapshots });
    expect(optionLabels()).toEqual(["All Degrees"]);
    fireEvent.click(screen.getByLabelText("Auto-Generate from Snapshots"));
    expect(off.onDegreeFilterChange).toHaveBeenLastCalledWith({ degree_filter_snapshots: true });
    off.unmount();

    const on = renderFilterPanel({ ...tuning, degree_filter_snapshots: true }, { snapshots });
    expect(optionLabels()).toEqual(["All Degrees", "──────── Snapshots ────────", "Snapshot 1"]);
    fireEvent.change(screen.getByLabelText("Continuum Raster Filters"), { target: { value: "__snapshot__:1" } });
    expect(on.onDegreeFilterChange).toHaveBeenLastCalledWith({ degree_filter_mode: "filter", degree_filter: "4,7" }, undefined);
    fireEvent.click(screen.getByLabelText("Include Degree 0"));
    expect(on.saveControllerPref).toHaveBeenCalledWith(expect.anything(), "hakenaudio_raster_filter_include_zero", true,
      expect.anything(), { hakenaudio_raster_filter_include_zero: true });
    expect(screen.getByLabelText("Select with Snapshot")).toBeTruthy();
  });

  it("persists the optional raster filter for pitch-bending attacks", () => {
    const onChange = vi.fn();
    const saveControllerPref = vi.fn();

    render(
      <HakenContinuumSettings
        ctrl={{ id: "hakenaudio" }}
        settings={{
          hakenaudio_out_port: null,
          hakenaudio_x_glide_mode: "pitch_bending",
          degree_filter_mode: "filter",
          degree_filter: "0,4,7",
          hakenaudio_apply_raster_in_pitch_bending: false,
          hakenaudio_shape_x_glide_to_raster: false,
        }}
        rawPorts={{ output: { id: "umone-out", name: "UM-ONE" } }}
        midiOutputs={new Map()}
        onChange={onChange}
        saveControllerPref={saveControllerPref}
        hakenPedalLearnActive={false}
      />,
    );

    const checkbox = screen.getByLabelText("Apply Raster in Pitch Bending Mode");
    const shapeCheckbox = screen.getByLabelText("Shape X Glide to Raster");
    expect(checkbox.checked).toBe(false);
    expect(shapeCheckbox.checked).toBe(false);

    fireEvent.click(shapeCheckbox);

    expect(onChange).toHaveBeenCalledWith("hakenaudio_shape_x_glide_to_raster", true);
    expect(saveControllerPref).toHaveBeenCalledWith(
      { id: "hakenaudio" },
      "hakenaudio_shape_x_glide_to_raster",
      true,
      expect.any(Object),
      { hakenaudio_shape_x_glide_to_raster: true },
    );
    expect(checkbox.checked).toBe(false);

    fireEvent.click(checkbox);

    expect(onChange).toHaveBeenCalledWith("hakenaudio_apply_raster_in_pitch_bending", true);
    expect(saveControllerPref).toHaveBeenCalledWith(
      { id: "hakenaudio" },
      "hakenaudio_apply_raster_in_pitch_bending",
      true,
      expect.any(Object),
      { hakenaudio_apply_raster_in_pitch_bending: true },
    );
  });
});
