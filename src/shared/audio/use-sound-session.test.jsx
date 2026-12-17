import { act, render } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSoundParameter, useWorkingSoundSettings } from "./use-sound-session.js";

function fakeSession() {
  const values = { fluidsynth_volume: 0 };
  const changes = new EventTarget();
  return {
    changes,
    readParameter: key => values[key],
    settings: settings => ({ ...settings, ...values }),
    setParameter(key, value) {
      values[key] = value;
      changes.dispatchEvent(new CustomEvent("change", { detail: key }));
    },
  };
}

describe("sound control redraws", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("redraws a parameter control once per frame for a burst of edits", () => {
    const session = fakeSession();
    const seen = [];
    function Probe() {
      seen.push(useSoundParameter(session, "fluidsynth_volume"));
      return null;
    }
    render(<Probe />);
    // Ten CC messages, each its own event, 1 ms apart.
    for (let value = 1; value <= 10; value++) {
      act(() => session.setParameter("fluidsynth_volume", value / 10));
      act(() => vi.advanceTimersByTime(1));
    }
    act(() => vi.advanceTimersByTime(20));
    expect(seen).toEqual([0, 1]);
  });

  it("redraws a working settings panel once per frame", () => {
    const session = fakeSession();
    let renders = 0;
    function Probe() {
      renders++;
      useWorkingSoundSettings(session, {}, "fluidsynth_");
      return null;
    }
    render(<Probe />);
    for (let value = 1; value <= 10; value++) {
      act(() => session.setParameter("fluidsynth_volume", value / 10));
      act(() => vi.advanceTimersByTime(1));
    }
    act(() => vi.advanceTimersByTime(20));
    expect(renders).toBe(2);
  });

  it("drops a pending redraw on unmount", () => {
    const session = fakeSession();
    function Probe() {
      useSoundParameter(session, "fluidsynth_volume");
      return null;
    }
    const view = render(<Probe />);
    session.setParameter("fluidsynth_volume", 0.5);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
