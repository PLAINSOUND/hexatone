import { act, render, screen } from "@testing-library/preact";
import { fireEvent } from "../../shared/test-utils/dom-events.js";
import { expect, it, vi } from "vitest";
import { PlaybackModifiersRow } from "../editor/sequence-controls.jsx";
it("resets just the double-clicked transport fader", () => {
  const pitch = vi.fn(), speed = vi.fn();
  render(<PlaybackModifiersRow sequencePlaybackSpeed={1.5} sequencePlaybackPitchOffset={300}
    onSequencePlaybackSpeedChange={speed} onSequencePlaybackPitchOffsetChange={pitch} />);
  fireEvent.dblClick(screen.getByLabelText("sequence playback speed slider"));
  expect(speed).toHaveBeenLastCalledWith(1);
  expect(pitch).not.toHaveBeenCalled();
  fireEvent.dblClick(screen.getByLabelText("sequence playback pitch slider"));
  expect(pitch).toHaveBeenLastCalledWith(0);
});
it("commits text once on Enter then blur, but accepts a subsequent edit", () => {
  const pitch = vi.fn();
  const speed = vi.fn();
  render(
    <PlaybackModifiersRow
      sequencePlaybackSpeed={1}
      sequencePlaybackPitchOffset={0}
      onSequencePlaybackSpeedChange={speed}
      onSequencePlaybackPitchOffsetChange={pitch}
    />,
  );
  for (const [label, value, handler] of [
    ["sequence playback pitch", "100.", pitch],
    ["sequence playback speed", "1.5", speed],
  ]) {
    const input = screen.getByLabelText(label);
    fireEvent.input(input, { target: { value } });
    fireEvent.keyDown(input, { key: "Enter" });
    // preact/compat maps onBlur to the bubbling focusout event.
    fireEvent.blur(input);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(Number(value));
    fireEvent.input(input, { target: { value: label.endsWith("pitch") ? "2." : "2" } });
    fireEvent.blur(input);
    expect(handler).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenLastCalledWith(2);
  }
});
it("coalesces pointer previews and display updates, then commits the final pitch synchronously", () => {
  // jsdom does not expose the native pointer handler properties Preact detects.
  const pointerProperties = ["onpointerdown", "onpointermove", "onpointerup"];
  const descriptors = pointerProperties.map((key) =>
    Object.getOwnPropertyDescriptor(HTMLElement.prototype, key),
  );
  pointerProperties.forEach((key) =>
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, value: null }),
  );
  const frames = new Map();
  let id = 0;
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.set(++id, callback);
    return id;
  });
  const cancel = vi
    .spyOn(window, "cancelAnimationFrame")
    .mockImplementation((key) => frames.delete(key));
  const preview = vi.fn();
  const commit = vi.fn();
  const view = render(
    <PlaybackModifiersRow
      sequencePlaybackSpeed={1}
      sequencePlaybackPitchOffset={0}
      onSequencePlaybackPitchOffsetPreview={preview}
      onSequencePlaybackPitchOffsetChange={commit}
    />,
  );
  try {
    const slider = screen.getByRole("slider", { name: "sequence playback pitch slider" });
    slider.getBoundingClientRect = () => ({ left: 0, width: 100 });
    const input = screen.getByLabelText("sequence playback pitch");
    const originalText = input.value;
    const pointer = (type, clientX) =>
      fireEvent(slider, new MouseEvent(type, { clientX, bubbles: true }));
    pointer("pointerdown", 75);
    pointer("pointermove", 80);
    pointer("pointermove", 90);
    expect(preview).not.toHaveBeenCalled();
    expect(input.value).toBe(originalText);
    expect(frames.size).toBe(1);
    act(() => {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach((callback) => callback());
    });
    expect(preview).toHaveBeenCalledTimes(1);
    expect(Number.parseFloat(input.value)).toBe(preview.mock.calls[0][0]);
    pointer("pointerup", 95);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.calls[0][0]).toBeGreaterThan(preview.mock.calls[0][0]);
    expect(Number.parseFloat(input.value)).toBe(commit.mock.calls[0][0]);
    expect(frames.size).toBe(0);
  } finally {
    view.unmount();
    raf.mockRestore();
    cancel.mockRestore();
    pointerProperties.forEach((key, index) => {
      if (descriptors[index]) Object.defineProperty(HTMLElement.prototype, key, descriptors[index]);
      else delete HTMLElement.prototype[key];
    });
  }
});

it("uses fine touch movement on the bipolar pitch slider and preserves the last preview on lift", () => {
  const pitch = vi.fn();
  render(<PlaybackModifiersRow sequencePlaybackSpeed={1} sequencePlaybackPitchOffset={0}
    onSequencePlaybackPitchOffsetChange={pitch} />);
  const slider = screen.getByLabelText("sequence playback pitch slider");
  slider.getBoundingClientRect = () => ({ left: 0, width: 240 });
  const touch = (type, clientX, clientY) => {
    const event = new MouseEvent(type, { bubbles: true, clientX, clientY });
    Object.defineProperty(event, "pointerType", { value: "touch" });
    fireEvent(slider, event);
  };
  touch("PointerDown", 120, 200);
  touch("PointerMove", 125, 80);
  expect(slider.dataset.precision).toBe("×0.1");
  touch("PointerUp", 240, 200);
  expect(pitch).toHaveBeenLastCalledWith(5);
});
