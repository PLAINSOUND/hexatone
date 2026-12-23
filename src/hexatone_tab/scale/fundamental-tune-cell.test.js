import { fireEvent, render } from "@testing-library/preact";
import { installPointerEvents } from "../../shared/test-utils/pointer-events.js";
import { createTuningPreviewState, setFundamentalPreview } from "../../shared/tuning/tuning-preview-runtime.js";
import FundamentalTuneCell from "./fundamental-tune-cell.js";

installPointerEvents();

describe("FundamentalTuneCell reset behavior", () => {
  it("clears the live preview on unmount", () => {
    const previewFundamental = vi.fn();
    const keysRef = {
      current: {
        previewFundamental,
        setTuneDragging: vi.fn(),
      },
    };

    const { unmount } = render(
      <FundamentalTuneCell
        fundamental={440}
        keysRef={keysRef}
        onChange={() => {}}
        resetToken={0}
      />,
    );

    unmount();

    expect(previewFundamental).toHaveBeenCalledWith(0, true);
  });
});

describe("FundamentalTuneCell drag", () => {
  it("continues a new drag from the unsaved delta", () => {
    const previewFundamental = vi.fn();
    const onPreviewChange = vi.fn();
    const keysRef = { current: { previewFundamental, setTuneDragging: vi.fn() } };
    const { container } = render(
      <FundamentalTuneCell
        fundamental={440}
        previewState={setFundamentalPreview(createTuningPreviewState(), 20)}
        keysRef={keysRef}
        onChange={() => {}}
        onPreviewChange={onPreviewChange}
      />,
    );
    const handle = container.querySelector(".tune-handle");
    const mouse = { pointerId: 1, pointerType: "mouse" };
    fireEvent.pointerDown(handle, { ...mouse, clientX: 100 });
    fireEvent.pointerMove(handle, { ...mouse, clientX: 105 });
    fireEvent.pointerMove(handle, { ...mouse, clientX: 106 });
    // One pixel adds 0.05 cents to the 20 already previewed, not to 0.
    expect(onPreviewChange).toHaveBeenLastCalledWith(20.05, false);
    expect(previewFundamental).toHaveBeenLastCalledWith(20.05);
  });
});

describe("FundamentalTuneCell cancelled drag", () => {
  it("goes back to the delta the drag started from", () => {
    const previewFundamental = vi.fn();
    const onPreviewChange = vi.fn();
    const keysRef = { current: { previewFundamental, setTuneDragging: vi.fn() } };
    const { container } = render(
      <FundamentalTuneCell
        fundamental={440}
        previewState={setFundamentalPreview(createTuningPreviewState(), 20)}
        keysRef={keysRef}
        onChange={() => {}}
        onPreviewChange={onPreviewChange}
      />,
    );
    const handle = container.querySelector(".tune-handle");
    const touch = (x) => ({ pointerId: 1, pointerType: "touch", clientX: x, clientY: 0 });
    fireEvent.pointerDown(handle, touch(100));
    fireEvent.pointerMove(handle, touch(110));
    fireEvent.pointerMove(handle, touch(130));
    expect(previewFundamental).not.toHaveBeenLastCalledWith(20);
    fireEvent.pointerCancel(handle, touch(130));
    expect(onPreviewChange).toHaveBeenLastCalledWith(20, false);
    expect(previewFundamental).toHaveBeenLastCalledWith(20);
  });

  it("clears the preview when the drag started without one", () => {
    const previewFundamental = vi.fn();
    const onPreviewChange = vi.fn();
    const keysRef = { current: { previewFundamental, setTuneDragging: vi.fn() } };
    const { container } = render(
      <FundamentalTuneCell
        fundamental={440}
        previewState={createTuningPreviewState()}
        keysRef={keysRef}
        onChange={() => {}}
        onPreviewChange={onPreviewChange}
      />,
    );
    const handle = container.querySelector(".tune-handle");
    const touch = (x) => ({ pointerId: 1, pointerType: "touch", clientX: x, clientY: 0 });
    fireEvent.pointerDown(handle, touch(100));
    fireEvent.pointerMove(handle, touch(110));
    fireEvent.pointerMove(handle, touch(130));
    fireEvent.pointerCancel(handle, touch(130));
    expect(onPreviewChange).toHaveBeenLastCalledWith(null, false);
    expect(previewFundamental).toHaveBeenLastCalledWith(0, true);
  });
});
