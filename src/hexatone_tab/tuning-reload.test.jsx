import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { useState } from "preact/hooks";
import { afterEach, expect, it, vi } from "vitest";
import TuningLibrary from "./tuning-library.jsx";
import { peekPresetTuning, presetTuningGroups } from "./preset-tunings/index.js";
import { saveUserTunings } from "./user-tunings.js";
import RestoreOnReload, { resetRestoreOnReloadSession } from "../shared/ui/restore-on-reload.jsx";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  resetRestoreOnReloadSession();
});

it.each(["builtin", "user"])("restores the %s tuning menu and workspace after quitting and restarting Safari", async source => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone Safari");
  const { default: usePresets } = await import("../shared/workspace/use-presets.js");
  const builtin = peekPresetTuning(presetTuningGroups[0].settings[0].name);
  const preset = source === "builtin" ? builtin : { ...builtin, name: "Saved user tuning" };
  if (source === "user") saveUserTunings([preset]);
  const wake = vi.fn();
  function Harness() {
    const [settings, setSettings] = useState({ name: "", scale: [] });
    const selection = usePresets(settings, setSettings, { onUserInteraction: wake,
      synthRef: { current: null }, setPresetModulationLibrary: () => {} });
    return <><output>{settings.name}</output><TuningLibrary settings={settings} presetGroups={presetTuningGroups}
      activeSource={selection.activeSource} activePresetName={selection.activePresetName}
      onLoadBuiltinTuning={selection.onLoadBuiltinPreset} onLoadUserTuning={selection.onLoadCustomPreset}
      currentModulationLibrary={[]} /><RestoreOnReload /></>;
  }
  const first = render(<Harness />);
  const label = source === "builtin" ? "Built-in tunings" : "User tunings";
  // Tunings are restored by default.
  expect(screen.getByLabelText("Tunings").checked).toBe(true);
  fireEvent.change(screen.getByLabelText(label), { target: { value: preset.name } });
  first.unmount();
  sessionStorage.clear(); // A quit and relaunch can create a new browsing session.
  wake.mockClear();
  render(<Harness />);
  await waitFor(() => expect(screen.getByLabelText(source === "builtin" ? "Built-in tunings" : "User tunings").value)
    .toBe(preset.name));
  expect(document.querySelector("output").textContent).toBe(preset.name);
  expect(wake).not.toHaveBeenCalled();

  fireEvent.click(screen.getByLabelText("Tunings"));
  cleanup();
  sessionStorage.clear();
  render(<Harness />);
  expect(screen.getByLabelText(label).value).toBe("");
  expect(document.querySelector("output").textContent).toBe("");
});
