/**
 * Tests for src/settings/scale/index.js (the Scale settings panel)
 *
 * The expanded component shows the ScaleTable. When "Edit Scala File"
 * is clicked, ScalaImport is shown alongside (not instead of) the table.
 * The ScalaImport cancel button is labelled "Hide".
 * The ScalaImport confirm button is labelled "Build Layout".
 */

import { render, screen, fireEvent, act } from "@testing-library/preact";
import { useState } from "preact/hooks";
import Scale from "./index.js";
import { bindCanvasFocus } from "../../shared/keyboard/keys-browser-input.js";
import { installPointerEvents } from "../../shared/test-utils/pointer-events.js";

installPointerEvents();

beforeEach(() => sessionStorage.setItem("hexatone_scale_collapsed", "false"));

const minimalSettings = {
  fundamental: 440,
  reference_degree: 0,
  equivSteps: 12,
  scale: [
    "100.",
    "200.",
    "300.",
    "400.",
    "500.",
    "600.",
    "700.",
    "800.",
    "900.",
    "1000.",
    "1100.",
    "1200.",
  ],
  key_labels: "no_labels",
  spectrum_colors: true,
  fundamental_color: "#ffffff",
  note_colors: Array(12).fill("#ffffff"),
  note_names: Array(12).fill(""),
};

describe("Scale panel — default state", () => {
  it("keeps held notes through TuneCell drags and pitch typing", () => {
    const canvas = document.createElement("canvas");
    document.body.append(canvas);
    const keys = { state: { canvas },
      releaseAllKeyboardNotes: vi.fn(), sustainOff: vi.fn(), setTuneDragging: vi.fn(),
      updateScaleDegree: vi.fn(), previewDegree0: vi.fn() };
    const unbind = bindCanvasFocus(keys);
    try {
      const { container } = render(<Scale settings={minimalSettings} onChange={() => {}}
        onImport={() => {}} keysRef={{ current: keys }} />);
      canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      const handle = container.querySelectorAll(".tune-cell .tune-handle")[1];
      const mouse = { pointerId: 1, pointerType: "mouse" };
      fireEvent.pointerDown(handle, { ...mouse, clientX: 100 });
      fireEvent.pointerMove(handle, { ...mouse, clientX: 105 });
      fireEvent.pointerMove(handle, { ...mouse, clientX: 110 });
      fireEvent.pointerUp(handle, { ...mouse, clientX: 110 });
      expect(keys.releaseAllKeyboardNotes).not.toHaveBeenCalled();
      expect(keys.setTuneDragging).toHaveBeenCalledWith(true);
      expect(keys.setTuneDragging).toHaveBeenCalledWith(false);
      expect(keys.updateScaleDegree).toHaveBeenCalled();
      screen.getByLabelText("pitch value 0").focus();
      expect(keys.releaseAllKeyboardNotes).not.toHaveBeenCalled();
      expect(keys.sustainOff).not.toHaveBeenCalled();
    } finally { unbind(); canvas.remove(); }
  });

  describe("TuneCell touch gestures", () => {
    const renderPanel = () => {
      const keys = { setTuneDragging: vi.fn(), updateScaleDegree: vi.fn(), previewDegree0: vi.fn() };
      const view = render(<Scale settings={minimalSettings} onChange={() => {}}
        onImport={() => {}} keysRef={{ current: keys }} />);
      // Degree 1 (100 cents).
      const handle = view.container.querySelectorAll(".tune-cell .tune-handle")[1];
      return { keys, view, handle };
    };
    const touch = (x, y = 0) => ({ pointerId: 1, pointerType: "touch", clientX: x, clientY: y });
    const deltas = (view) => view.container.querySelectorAll(".tune-delta").length;

    it("opens the ratio suggestions on a tap and closes them on the next", () => {
      const { keys, view, handle } = renderPanel();
      fireEvent.pointerDown(handle, touch(100));
      fireEvent.pointerUp(handle, touch(100));
      expect(view.container.querySelector(".rationalise-dropdown")).not.toBeNull();
      expect(keys.updateScaleDegree).not.toHaveBeenCalled();
      fireEvent.pointerDown(handle, touch(100));
      fireEvent.pointerUp(handle, touch(100));
      expect(view.container.querySelector(".rationalise-dropdown")).toBeNull();
    });

    it("retunes on a sideways drag without opening the suggestions", () => {
      const { keys, view, handle } = renderPanel();
      fireEvent.pointerDown(handle, touch(100));
      fireEvent.pointerMove(handle, touch(110));
      fireEvent.pointerMove(handle, touch(120));
      fireEvent.pointerUp(handle, touch(120));
      expect(keys.updateScaleDegree).toHaveBeenCalled();
      expect(view.container.querySelector(".rationalise-dropdown")).toBeNull();
      expect(deltas(view)).toBe(1);
    });

    it("leaves the degree alone when a vertical swipe starts on its handle", () => {
      const { keys, view, handle } = renderPanel();
      fireEvent.pointerDown(handle, touch(100, 100));
      fireEvent.pointerMove(handle, touch(104, 120));
      fireEvent.pointerMove(handle, touch(130, 125));
      fireEvent.pointerUp(handle, touch(130, 125));
      expect(keys.updateScaleDegree).not.toHaveBeenCalled();
      expect(keys.setTuneDragging).not.toHaveBeenCalled();
      expect(view.container.querySelector(".rationalise-dropdown")).toBeNull();
      expect(deltas(view)).toBe(0);
    });

    it("reverts a drag the browser cancels", () => {
      const { keys, view, handle } = renderPanel();
      fireEvent.pointerDown(handle, touch(100));
      fireEvent.pointerMove(handle, touch(110));
      fireEvent.pointerMove(handle, touch(120));
      expect(deltas(view)).toBe(1);
      fireEvent.pointerCancel(handle, touch(120));
      expect(deltas(view)).toBe(0);
      expect(keys.updateScaleDegree).toHaveBeenLastCalledWith(1, 100);
    });
  });

  describe("TuneCell preview lifecycle", () => {
    const touch = (x) => ({ pointerId: 1, pointerType: "touch", clientX: x, clientY: 0 });
    const makeKeys = () => ({ setTuneDragging: vi.fn(), updateScaleDegree: vi.fn(), previewDegree0: vi.fn(),
      cancelDegreePreview: vi.fn(), previewFundamental: vi.fn() });
    const dragDegree1 = (container) => {
      const handle = container.querySelectorAll(".tune-cell .tune-handle")[1];
      fireEvent.pointerDown(handle, touch(100));
      fireEvent.pointerMove(handle, touch(110));
      fireEvent.pointerMove(handle, touch(130));
      fireEvent.pointerUp(handle, touch(130));
    };

    it("cancels an unsaved preview on the keyboard when Scale Settings is collapsed", () => {
      const keys = makeKeys();
      const { container } = render(<Scale settings={minimalSettings} onChange={() => {}}
        onImport={() => {}} keysRef={{ current: keys }} />);
      dragDegree1(container);
      expect(keys.updateScaleDegree).toHaveBeenLastCalledWith(1, expect.any(Number));
      fireEvent.click(screen.getByRole("button", { name: "Hide Scale Settings" }));
      expect(keys.cancelDegreePreview).toHaveBeenCalledWith(1);
      // Reopened, the table shows no preview.
      fireEvent.click(screen.getByRole("button", { name: "Show Scale Settings" }));
      expect(container.querySelectorAll(".tune-delta").length).toBe(0);
    });

    it("hands unsaved previews to a rebuilt keyboard", () => {
      const first = makeKeys();
      const keysRef = { current: first };
      const view = render(<Scale settings={minimalSettings} onChange={() => {}}
        onImport={() => {}} keysRef={keysRef} keysReadyRevision={1} />);
      dragDegree1(view.container);
      const previewed = first.updateScaleDegree.mock.lastCall[1];
      const rebuilt = makeKeys();
      keysRef.current = rebuilt;
      view.rerender(<Scale settings={minimalSettings} onChange={() => {}}
        onImport={() => {}} keysRef={keysRef} keysReadyRevision={2} />);
      expect(rebuilt.updateScaleDegree).toHaveBeenCalledWith(1, previewed);
    });

    it("does not hand previews to the keyboard rebuilt for a tuning load", () => {
      const first = makeKeys();
      const keysRef = { current: first };
      const view = render(<Scale settings={minimalSettings} onChange={() => {}}
        onImport={() => {}} keysRef={keysRef} keysReadyRevision={1} importCount={0} />);
      dragDegree1(view.container);
      const rebuilt = makeKeys();
      keysRef.current = rebuilt;
      view.rerender(<Scale settings={minimalSettings} onChange={() => {}}
        onImport={() => {}} keysRef={keysRef} keysReadyRevision={2} importCount={1} />);
      expect(rebuilt.updateScaleDegree).not.toHaveBeenCalled();
    });

    const StatefulScale = ({ keysRef }) => {
      const [settings, setSettings] = useState(minimalSettings);
      return (
        <Scale settings={settings} onImport={() => {}} keysRef={keysRef}
          onChange={(key, value) => setSettings((s) => ({ ...s, [key]: value }))}
          onAtomicChange={(updates) => setSettings((s) => ({ ...s, ...updates }))} />
      );
    };

    it("a typed frequency replaces the degree's unsaved preview", () => {
      const keys = makeKeys();
      const { container } = render(<StatefulScale keysRef={{ current: keys }} />);
      dragDegree1(container);
      expect(container.querySelectorAll(".tune-delta").length).toBe(1);
      const input = screen.getByLabelText("pitch frequency 1");
      fireEvent.input(input, { target: { value: "470" } });
      fireEvent.blur(input);
      expect(container.querySelectorAll(".tune-delta").length).toBe(0);
      expect(keys.cancelDegreePreview).toHaveBeenCalledWith(1);
    });

    it("sorting degrees drops unsaved previews instead of leaving them on the old index", () => {
      const keys = makeKeys();
      const { container } = render(<StatefulScale keysRef={{ current: keys }} />);
      dragDegree1(container);
      expect(container.querySelectorAll(".tune-delta").length).toBe(1);
      // Make the order unsorted so sorting moves degrees.
      fireEvent.input(screen.getByLabelText("pitch value 0"), { target: { value: "250." } });
      fireEvent.blur(screen.getByLabelText("pitch value 0"));
      dragDegree1(container);
      expect(container.querySelectorAll(".tune-delta").length).toBe(1);
      fireEvent.click(screen.getByRole("button", { name: "Sort Degrees Ascending" }));
      expect(container.querySelectorAll(".tune-delta").length).toBe(0);
      expect(keys.cancelDegreePreview).toHaveBeenCalledWith(1);
    });
  });

  it("lights the degrees the keyboard reports as sounding", () => {
    let report;
    const unsubscribe = vi.fn();
    const keys = { subscribeActiveDegrees: vi.fn((listener) => { report = listener; listener([]); return unsubscribe; }) };
    render(<Scale settings={minimalSettings} onChange={() => {}} onImport={() => {}} keysRef={{ current: keys }} />);
    const gutter = () => screen.getByLabelText("scale degree gutter 4");
    expect(gutter().classList.contains("degree-gutter--active")).toBe(false);
    act(() => report([4]));
    expect(gutter().classList.contains("degree-gutter--active")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Hide Scale Settings" }));
    expect(unsubscribe).toHaveBeenCalled();
  });

  it("drops unsaved colour previews from the keyboard when Scale Settings is collapsed", () => {
    const keys = { cancelColorPreview: vi.fn(), cancelDegreePreview: vi.fn() };
    render(<Scale settings={minimalSettings} onChange={() => {}} onImport={() => {}} keysRef={{ current: keys }} />);
    fireEvent.click(screen.getByRole("button", { name: "Hide Scale Settings" }));
    expect(keys.cancelColorPreview).toHaveBeenCalledWith(0);
    expect(keys.cancelColorPreview).toHaveBeenCalledWith(3);
  });

  describe("several previews at once", () => {
    const touch = (x) => ({ pointerId: 1, pointerType: "touch", clientX: x, clientY: 0 });
    const rowOf = (degree) => screen.getByLabelText(`scale degree gutter ${degree}`).closest("tr");
    const dragDegree = (container, degree, distance = 30) => {
      const handle = rowOf(degree).querySelector(".tune-handle");
      fireEvent.pointerDown(handle, touch(100));
      fireEvent.pointerMove(handle, touch(110));
      fireEvent.pointerMove(handle, touch(100 + distance));
      fireEvent.pointerUp(handle, touch(100 + distance));
    };
    const keysStub = () => ({ setTuneDragging: vi.fn(), updateScaleDegree: vi.fn(),
      previewDegree0: vi.fn(), cancelDegreePreview: vi.fn(), previewFundamental: vi.fn() });

    it("sets Frequency of 1/1 against the committed reference degree, not its preview", () => {
      const onChange = vi.fn();
      const settings = { ...minimalSettings, reference_degree: 2 };
      const { container } = render(<Scale settings={settings} onChange={onChange}
        onImport={() => {}} keysRef={{ current: keysStub() }} />);
      dragDegree(container, 2);
      expect(container.querySelectorAll(".tune-delta").length).toBe(1);
      const input = screen.getByLabelText("degree 0 frequency");
      fireEvent.input(input, { target: { value: "400" } });
      fireEvent.blur(input);
      const [key, fundamental] = onChange.mock.lastCall;
      expect(key).toBe("fundamental");
      expect(fundamental).toBeCloseTo(400 * Math.pow(2, 200 / 1200), 6);
    });

    it("saving a degree-0 drag drops the other degrees' previews", () => {
      const keysRef = { current: keysStub() };
      const StatefulScale = () => {
        const [settings, setSettings] = useState({ ...minimalSettings, reference_degree: 3 });
        return (
          <Scale settings={settings} onImport={() => {}} keysRef={keysRef}
            onChange={(key, value) => setSettings((s) => ({ ...s, [key]: value }))}
            onAtomicChange={(updates) => setSettings((s) => ({ ...s, ...updates }))} />
        );
      };
      const { container } = render(<StatefulScale />);
      dragDegree(container, 5);
      dragDegree(container, 0);
      expect(container.querySelectorAll(".tune-delta").length).toBe(2);
      fireEvent.click(rowOf(0).querySelector('[title="Save tuning"]'));
      expect(container.querySelectorAll(".tune-delta").length).toBe(0);
    });
  });

  it("renders the scale table with a remembered expanded state", () => {
    render(<Scale settings={minimalSettings} onChange={() => {}} onImport={() => {}} />);
    expect(document.querySelector("table")).not.toBeNull();
  });

  it('renders the "Edit Scala File" button', () => {
    render(<Scale settings={minimalSettings} onChange={() => {}} onImport={() => {}} />);
    expect(screen.getByRole("button", { name: /edit scala file/i })).not.toBeNull();
  });

  it("does not show the scala import textarea initially", () => {
    render(<Scale settings={minimalSettings} onChange={() => {}} onImport={() => {}} />);
    expect(document.querySelector("textarea")).toBeNull();
  });
});

describe("Scale panel — clicking import", () => {
  it("shows the import panel (with textarea) when the button is clicked", () => {
    render(<Scale settings={minimalSettings} onChange={() => {}} onImport={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /edit scala file/i }));
    // ScalaImport renders alongside the table, not instead of it
    expect(document.querySelector("textarea")).not.toBeNull();
  });
});

describe("Scale panel — cancelling import", () => {
  it('hides the import panel when "Hide" is clicked', () => {
    render(<Scale settings={minimalSettings} onChange={() => {}} onImport={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /edit scala file/i }));
    fireEvent.click(screen.getByRole("button", { name: /^✕$/ }));
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("does not call onImport when cancelled", () => {
    const onImport = vi.fn();
    render(<Scale settings={minimalSettings} onChange={() => {}} onImport={onImport} />);
    fireEvent.click(screen.getByRole("button", { name: /edit scala file/i }));
    fireEvent.click(screen.getByRole("button", { name: /^✕$/ }));
    expect(onImport).not.toHaveBeenCalled();
  });
});

describe("Scale panel — completing import", () => {
  it("calls onImport and hides the import panel", () => {
    const onImport = vi.fn();
    render(<Scale settings={minimalSettings} onChange={() => {}} onImport={onImport} />);
    fireEvent.click(screen.getByRole("button", { name: /edit scala file/i }));
    fireEvent.click(screen.getByRole("button", { name: /build layout/i }));
    expect(onImport).toHaveBeenCalledTimes(1);
    expect(document.querySelector("textarea")).toBeNull();
  });
});
