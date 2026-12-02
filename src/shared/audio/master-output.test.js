import { expect, it, vi } from "vitest";
import { acquireMasterOutput, releaseMasterOutput, masterVolume, masterMute, masterFloor, readMasterOutput, setMasterOutput } from "./master-output.js";

it("shares gain per context and preserves fader level across mute and engine restarts", () => {
  const context = () => ({ destination: {}, currentTime: 3, createGain: () =>
    ({ gain: { value: 1, setTargetAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() }) });
  const a = context(), b = context();
  const first = acquireMasterOutput(a);
  expect(acquireMasterOutput(a)).toBe(first);
  const second = acquireMasterOutput(b);
  setMasterOutput(masterVolume, 12);
  for (const node of [first, second])
    expect(node.gain.setTargetAtTime.mock.lastCall[0]).toBeCloseTo(3.98107);
  setMasterOutput(masterMute, true);
  expect(first.gain.setTargetAtTime.mock.lastCall[0]).toBe(0);
  expect(readMasterOutput(masterVolume)).toBe(12);
  releaseMasterOutput(b);
  const restarted = acquireMasterOutput(b);
  expect(restarted.gain.value).toBe(0);
  setMasterOutput(masterVolume, -47.9);
  setMasterOutput(masterMute, false);
  expect(restarted.gain.setTargetAtTime.mock.lastCall[0]).toBeCloseTo(10 ** (-47.9 / 20), 8);
  setMasterOutput(masterVolume, masterFloor);
  expect(first.gain.setTargetAtTime.mock.lastCall[0]).toBe(0);
  setMasterOutput(masterVolume, 0);
  releaseMasterOutput(a);
  expect(first.disconnect).not.toHaveBeenCalled();
  releaseMasterOutput(a);
  releaseMasterOutput(b);
});
