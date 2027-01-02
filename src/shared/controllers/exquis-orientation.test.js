import { describe, it, expect, vi, afterEach } from "vitest";
import { getControllerById } from "./registry.js";
import { exquisOrientation, exquisLayoutFlags, rotateExquisCoords } from "./exquis-orientation.js";
import { ExquisLEDs } from "./exquis-leds.js";

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe("Exquis orientation", () => {
  it.each([[2, 9, 9, false], [3, 0, 0, true], [3, 1, 2, true]])(
    "reports firmware %s.%s.%s with App Mode availability",
    (major, minor, patch, ok) => {
      vi.useFakeTimers();
      const onReady = vi.fn();
      const driver = new ExquisLEDs({ send: vi.fn() }, null, onReady);
      driver._onMessage({ data: [0xf0, 0, 0x21, 0x7e, 0, major, minor, patch, 0xf7] });
      vi.advanceTimersByTime(200);
      expect(onReady).toHaveBeenLastCalledWith(ok,
        ok ? undefined : `firmware ${major}.${minor}.${patch}`, `${major}.${minor}.${patch}`);
      driver.exit();
    },
  );
  it("explicitly restores App Mode despite recent heartbeats and defers mapping while held", () => {
    vi.useFakeTimers();
    vi.spyOn(performance, "now").mockReturnValue(100);
    const out = { send: vi.fn() };
    const onHeartbeatLost = vi.fn();
    const driver = new ExquisLEDs(out, null, null, 15, 1.3, true, 90, 1, [], { onHeartbeatLost });
    driver._onMessage({ data: [0xf0, 0, 0x21, 0x7e, 0, 3, 0, 0, 0xf7] });
    vi.advanceTimersByTime(200);
    driver.sendColors(Array(61).fill("#ff0000"));
    expect(driver.recoverIfHeartbeatStale()).toBe(false);
    driver._onMessage({ data: [0x91, 19, 90] });
    out.send.mockClear();
    expect(driver.recoverIfHeartbeatStale({ force: true })).toBe(true);
    expect(onHeartbeatLost).not.toHaveBeenCalled();
    expect(out.send.mock.calls.some(([frame]) => frame[4] === 0x07 || frame[4] === 0x15)).toBe(false);
    driver._onMessage({ data: [0x81, 19, 0] });
    vi.advanceTimersByTime(200);
    const frames = out.send.mock.calls.map(([frame]) => [...frame]);
    expect(frames).toContainEqual([0xf0, 0, 0x21, 0x7e, 7, 1, 0xf7]);
    expect(frames.filter(frame => frame[4] === 0x15)).toHaveLength(61);
    expect(frames.some(frame => frame[4] === 0x14 && frame[6] > 0)).toBe(true);
    driver.exit();
  });
  it("sends only changed pads for a live colour edit and restores the edited colours", () => {
    vi.useFakeTimers();
    const out = { send: vi.fn() };
    const driver = new ExquisLEDs(out, null);
    const colors = Array(61).fill("#ff0000");
    out.send.mockClear();
    driver.updateColors(colors);
    expect(out.send).not.toHaveBeenCalled();
    driver._onMessage({ data: [0xf0, 0, 0x21, 0x7e, 0, 3, 0, 0, 0xf7] });
    vi.advanceTimersByTime(200);
    const pads = () => out.send.mock.calls.map(([frame]) => frame).filter((frame) => frame[4] === 0x14);
    out.send.mockClear();
    driver.updateColors(colors);
    expect(pads()).toHaveLength(61);
    out.send.mockClear();
    driver.updateColors(colors.map((color, pad) => (pad === 4 || pad === 9 ? "#0000ff" : color)));
    expect(pads().map((frame) => frame[5])).toEqual([4, 9]);
    // An edited pad goes through the same saturation as a full send; the
    // luminosity is a device setting that an edit must not touch.
    driver.updateColors(colors);
    driver.setSaturation(0.75);
    const edited = colors.map((color, pad) => (pad === 4 ? "#8060ff" : color));
    out.send.mockClear();
    driver.updateColors(edited);
    expect(out.send).toHaveBeenCalledOnce();
    const live = [...pads()[0]];
    out.send.mockClear();
    driver.sendColors(edited);
    expect([...pads()[4]]).toEqual(live);
    expect(live.slice(6, 9)).not.toEqual([0x40, 0x30, 0x7f]);
    driver.updateColors(colors.map((color, pad) => (pad === 4 ? "#0000ff" : color)));
    out.send.mockClear();
    driver.setSaturation(1);
    expect(pads()).toHaveLength(61);
    expect(pads()[4][8]).toBeGreaterThan(pads()[4][6]);
    driver.exit();
  });
  it("waits for pads held before driver construction before writing MPE and mapping", () => {
    vi.useFakeTimers();
    const out = { send: vi.fn() };
    const driver = new ExquisLEDs(out, null, null, 15, 1.3, true, 90, 1, ["0.60"]);
    driver._onMessage({ data: [0xf0, 0, 0x21, 0x7e, 0, 3, 0, 0, 0xf7] });
    vi.advanceTimersByTime(200);
    expect(out.send.mock.calls.some(([frame]) => frame[4] === 0x07 || frame[4] === 0x15)).toBe(false);
    driver._onMessage({ data: [0x80, 60, 0] });
    vi.advanceTimersByTime(200);
    expect(out.send.mock.calls.some(([frame]) => frame[4] === 0x07)).toBe(true);
    expect(out.send.mock.calls.some(([frame]) => frame[4] === 0x15)).toBe(true);
    driver.exit();
  });
  it("restores mode, note map and saved colours even when the returning timer runs first", () => {
    vi.useFakeTimers();
    const now = vi.spyOn(performance, "now").mockReturnValue(100);
    const out = { send: vi.fn() };
    const driver = new ExquisLEDs(out, null);
    driver._onMessage({ data: [0xf0, 0, 0x21, 0x7e, 0, 3, 0, 0, 0xf7] });
    vi.advanceTimersByTime(200);
    driver.sendColors(Array(61).fill("#ff0000"));
    out.send.mockClear();
    now.mockReturnValue(11100);
    driver._sendHeartbeat();
    expect([...out.send.mock.calls[0][0]]).toEqual([0xf0, 0, 0x21, 0x7e, 0xf7]);
    expect(out.send.mock.calls.map(([frame]) => [...frame]))
      .toContainEqual([0xf0, 0, 0x21, 0x7e, 7, 1, 0xf7]);
    expect(driver.recoverIfHeartbeatStale()).toBe(false); // already restoring
    vi.advanceTimersByTime(200);
    const frames = out.send.mock.calls.map(([frame]) => [...frame]);
    expect(frames.filter(frame => frame[4] === 0x15)).toHaveLength(61);
    expect(frames.some(frame => frame[4] === 0x14 && frame[6] > 0)).toBe(true);
    driver.exit();
  });

  it.each(["timer", "focus"])("releases obsolete held pads after heartbeat expiry via %s", path => {
    vi.useFakeTimers();
    const now = vi.spyOn(performance, "now").mockReturnValue(100);
    const out = { send: vi.fn() };
    const onHeartbeatLost = vi.fn();
    const driver = new ExquisLEDs(out, null, null, 15, 1.3, true, 90, 1, [], { onHeartbeatLost });
    driver._onMessage({ data: [0xf0, 0, 0x21, 0x7e, 0, 3, 0, 0, 0xf7] });
    vi.advanceTimersByTime(200);
    driver._onMessage({ data: [0x91, 19, 90] });
    driver._onMessage({ data: [0x91, 19, 100] });
    out.send.mockClear();
    now.mockReturnValue(11100);
    if (path === "timer") driver._sendHeartbeat();
    else driver.recoverIfHeartbeatStale();
    expect(onHeartbeatLost).toHaveBeenCalledExactlyOnceWith(["1.19"]);
    expect(driver._heldPadCount).toBe(0);
    expect(driver.recoverIfHeartbeatStale()).toBe(false);
    vi.advanceTimersByTime(200);
    const frames = out.send.mock.calls.map(([frame]) => [...frame]);
    expect(frames).toContainEqual([0xf0, 0, 0x21, 0x7e, 7, 1, 0xf7]);
    expect(frames.filter(frame => frame[4] === 0x15)).toHaveLength(61);
    driver._onMessage({ data: [0x81, 19, 0] }); // late release is harmless
    expect(onHeartbeatLost).toHaveBeenCalledOnce();
    driver.exit();
    out.send.mockClear();
    vi.advanceTimersByTime(1000);
    expect(out.send).not.toHaveBeenCalled();
  });
  it("uses MPE changes received before the handshake and avoids redundant mode commands", () => {
    vi.useFakeTimers();
    const out = { send: vi.fn() };
    const driver = new ExquisLEDs(out, null);
    driver.setMPEMode(true);
    driver._onMessage({ data: [0xf0, 0, 0x21, 0x7e, 0, 3, 0, 0, 0xf7] });
    expect(out.send.mock.calls.map(([message]) => [...message]))
      .toContainEqual([0xf0, 0, 0x21, 0x7e, 7, 1, 0xf7]);
    vi.advanceTimersByTime(200);
    out.send.mockClear();
    driver.setMPEMode(true);
    expect(out.send).not.toHaveBeenCalled();
    driver.exit();
  });
  it("defaults to the existing 90-degree setup", () => {
    expect(exquisOrientation(undefined)).toBe(90);
    expect(exquisOrientation(42)).toBe(90);
    expect(exquisLayoutFlags()).toEqual([
      [0x53, 1],
      [0x54, 1],
      [0x55, 1],
      [0x56, 0],
      [0x57, 1],
    ]);
    expect(rotateExquisCoords({ x: 3, y: -2 })).toEqual({ x: 3, y: -2 });
  });

  it.each([0, 90, 180, 270])(
    "keeps all pads unique and the anchor fixed at %s degrees",
    (angle) => {
      const controller = getControllerById("exquis");
      const original = controller.buildMap(19);
      const rotated = controller.buildMap(19, 1, 1, 1, angle);
      expect(rotated.size).toBe(61);
      expect(new Set([...rotated.values()].map((p) => `${p.x},${p.y}`)).size).toBe(61);
      expect(rotated.get("1.19")).toEqual({ x: 0, y: 0 });
      for (const [key, p] of rotated) {
        expect(Number.isInteger(p.x) && Number.isInteger(p.y)).toBe(true);
        const q = original.get(key);
        expect(p.x * p.x + p.x * p.y + p.y * p.y).toBe(q.x * q.x + q.x * q.y + q.y * q.y);
        const opposite = controller.buildMap(19, 1, 1, 1, (angle + 180) % 360).get(key);
        expect(opposite).toEqual({ x: -p.x || 0, y: -p.y || 0 });
      }
    },
  );

  it("defers flags and host commit until release and retains orientation on recovery", () => {
    vi.useFakeTimers();
    const out = { send: vi.fn() };
    const driver = new ExquisLEDs(out, null);
    driver._onMessage({ data: [0xf0, 0, 0x21, 0x7e, 0, 3, 0, 0, 0xf7] });
    vi.advanceTimersByTime(200);
    out.send.mockClear();
    driver._onMessage({ data: [0x91, 19, 90] });
    const commit = vi.fn();
    driver.setOrientation(0, commit);
    expect(out.send).not.toHaveBeenCalled();
    driver._onMessage({ data: [0x81, 19, 0] });
    expect(commit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(commit).toHaveBeenCalledWith(0);
    expect(out.send.mock.calls.map(([frame]) => [...frame])).toEqual(
      exquisLayoutFlags(0).map(([cmd, value]) => [0xf0, 0, 0x21, 0x7e, cmd, value, 0xf7]),
    );
    driver._enterAppMode();
    out.send.mockClear();
    vi.advanceTimersByTime(200);
    expect(out.send.mock.calls.slice(0, 5).map(([frame]) => [...frame])).toEqual(
      exquisLayoutFlags(0).map(([cmd, value]) => [0xf0, 0, 0x21, 0x7e, cmd, value, 0xf7]),
    );
    driver.exit();
  });
});
