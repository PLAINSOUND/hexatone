import { fireEvent, render } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import { installPointerEvents } from "../../shared/test-utils/pointer-events.js";
import { useTuningDrag } from "./use-tuning-drag.js";

installPointerEvents();

function Handle({ keysRef, ...callbacks }) {
  const drag = useTuningDrag({ keysRef, ...callbacks });
  return <span data-testid="handle" {...drag}>⟺</span>;
}

const setup = () => {
  // Shift+Space held: the latch key may just have switched sustain off.
  const keys = { setTuneDragging: vi.fn(), sustainOn: vi.fn(), state: { sustainKeyHeld: true } };
  const keysRef = { current: keys };
  const fns = { onStart: vi.fn(), onMove: vi.fn(), onEnd: vi.fn(), onCancel: vi.fn(), onTap: vi.fn() };
  const view = render(<Handle keysRef={keysRef} {...fns} />);
  return { keys, keysRef, ...fns, view, handle: view.getByTestId("handle") };
};

const touch = (x, y = 0, pointerId = 1) => ({ pointerId, pointerType: "touch", clientX: x, clientY: y });
const mouse = (x, y = 0, pointerId = 1) => ({ pointerId, pointerType: "mouse", button: 0, clientX: x, clientY: y });

describe("useTuningDrag", () => {
  it("does nothing on touch until the press has moved 8px sideways", () => {
    const { keys, onStart, onMove, handle } = setup();
    fireEvent.pointerDown(handle, touch(100));
    fireEvent.pointerMove(handle, touch(107, 3));
    expect(onStart).not.toHaveBeenCalled();
    expect(keys.setTuneDragging).not.toHaveBeenCalled();
    fireEvent.pointerMove(handle, touch(109, 3));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(keys.setTuneDragging).toHaveBeenLastCalledWith(true);
    // The threshold distance is not applied: the drag starts at 109.
    expect(onMove).not.toHaveBeenCalled();
    fireEvent.pointerMove(handle, touch(113, 3));
    expect(onMove).toHaveBeenLastCalledWith(4, expect.anything());
  });

  it("scrolls the container with a mostly vertical touch gesture, and never drags", () => {
    const keysRef = { current: { setTuneDragging: vi.fn() } };
    const fns = { onStart: vi.fn(), onMove: vi.fn(), onEnd: vi.fn(), onTap: vi.fn() };
    const view = render(
      <div data-testid="scroller" style={{ overflowY: "auto" }}>
        <Handle keysRef={keysRef} {...fns} />
      </div>,
    );
    const scroller = view.getByTestId("scroller");
    // jsdom does no layout: give the container something to scroll.
    Object.defineProperty(scroller, "scrollHeight", { value: 1000 });
    Object.defineProperty(scroller, "clientHeight", { value: 300 });
    scroller.scrollTop = 200;
    const handle = view.getByTestId("handle");
    fireEvent.pointerDown(handle, touch(100, 100));
    fireEvent.pointerMove(handle, touch(104, 90));
    expect(scroller.scrollTop).toBe(210);
    // Later sideways movement still scrolls only.
    fireEvent.pointerMove(handle, touch(160, 60));
    expect(scroller.scrollTop).toBe(240);
    fireEvent.pointerUp(handle, touch(160, 60));
    for (const fn of [...Object.values(fns), keysRef.current.setTuneDragging]) expect(fn).not.toHaveBeenCalled();
  });

  it("starts a mouse drag after 3px, in any direction", () => {
    const { onStart, onMove, handle } = setup();
    fireEvent.pointerDown(handle, mouse(100, 100));
    fireEvent.pointerMove(handle, mouse(101, 102));
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.pointerMove(handle, mouse(101, 104));
    expect(onStart).toHaveBeenCalledTimes(1);
    fireEvent.pointerMove(handle, mouse(98, 104));
    expect(onMove).toHaveBeenLastCalledWith(-3, expect.anything());
  });

  it("reports a press lifted before the threshold as a tap, not a drag", () => {
    const { keys, onStart, onTap, onEnd, handle } = setup();
    fireEvent.pointerDown(handle, touch(100));
    fireEvent.pointerMove(handle, touch(104, 2));
    fireEvent.pointerUp(handle, touch(104, 2));
    expect(onTap).toHaveBeenCalledTimes(1);
    expect(onStart).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
    expect(keys.setTuneDragging).not.toHaveBeenCalled();
  });

  for (const [end, cancelled] of [["pointerUp", false], ["lostPointerCapture", false], ["pointerCancel", true]]) {
    it(`ends a drag on ${end}${cancelled ? ", reverting it" : ""}, without touching sustain`, () => {
      const { keys, onMove, onEnd, onCancel, onTap, handle } = setup();
      fireEvent.pointerDown(handle, touch(100));
      fireEvent.pointerMove(handle, touch(110));
      fireEvent.pointerMove(handle, touch(114));
      fireEvent[end](handle, touch(114));
      expect(keys.setTuneDragging).toHaveBeenLastCalledWith(false);
      expect(onEnd).toHaveBeenCalledTimes(1);
      expect(onCancel).toHaveBeenCalledTimes(cancelled ? 1 : 0);
      expect(onTap).not.toHaveBeenCalled();
      expect(keys.sustainOn).not.toHaveBeenCalled();
      // A move after the end is not part of a drag.
      fireEvent.pointerMove(handle, touch(140));
      expect(onMove).toHaveBeenCalledTimes(1);
    });
  }

  it("ignores a second pointer while the first one is pressed", () => {
    const { keys, onMove, onEnd, onTap, handle } = setup();
    fireEvent.pointerDown(handle, touch(100, 0, 1));
    fireEvent.pointerDown(handle, touch(300, 0, 2));
    fireEvent.pointerMove(handle, touch(340, 0, 2));
    fireEvent.pointerUp(handle, touch(340, 0, 2));
    expect(onMove).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
    expect(onTap).not.toHaveBeenCalled();
    expect(keys.setTuneDragging).not.toHaveBeenCalled();
    fireEvent.pointerMove(handle, touch(110, 0, 1));
    fireEvent.pointerMove(handle, touch(108, 0, 1));
    expect(onMove).toHaveBeenLastCalledWith(-2, expect.anything());
  });

  it("does not pass the click after a drag to an enclosing label", () => {
    const keysRef = { current: { setTuneDragging: vi.fn() } };
    const view = render(
      <label>
        <input aria-label="frequency" />
        <Handle keysRef={keysRef} />
      </label>,
    );
    const handle = view.getByTestId("handle");
    fireEvent.pointerDown(handle, mouse(100));
    fireEvent.pointerMove(handle, mouse(110));
    fireEvent.pointerUp(handle, mouse(110));
    expect(fireEvent.click(handle)).toBe(false);
    expect(document.activeElement).not.toBe(view.getByLabelText("frequency"));
  });

  it("resets the drag flag on the keyboard it began with, when unmounted mid-drag", () => {
    const { keys, keysRef, onEnd, onCancel, view, handle } = setup();
    fireEvent.pointerDown(handle, touch(100));
    fireEvent.pointerMove(handle, touch(110));
    const rebuilt = { setTuneDragging: vi.fn() };
    keysRef.current = rebuilt;
    view.unmount();
    expect(keys.setTuneDragging).toHaveBeenLastCalledWith(false);
    expect(rebuilt.setTuneDragging).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });
});
