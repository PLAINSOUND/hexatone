import { fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import useEditCommitTransportController, {
  useCommittedTransportHandlers,
} from "./edit-commit-transport-controller.js";

// commitOnBlur: "commit" calls notifyEditCommitted on a changed blur; "draft"
// keeps the change as an uncommitted draft (like the event offset field).
function Harness({ onTransport, persistentDraft = false, commitOnBlur = "commit", actions = null }) {
  const { notifyEditCommitted, runTransportAction } = useEditCommitTransportController({
    snapshots: [],
  });
  return (
    <>
      <input
        class={`sequencer-event__input${persistentDraft ? " sequencer-event__input--draft" : ""}`}
        aria-label="sequence pitch"
        defaultValue="A4"
        onFocus={(event) => {
          event.currentTarget.dataset.lastCommittedValue = event.currentTarget.value;
        }}
        onBlur={(event) => {
          if (event.currentTarget.dataset.lastCommittedValue === event.currentTarget.value) return;
          if (commitOnBlur !== "commit") return;
          event.currentTarget.dataset.lastCommittedValue = event.currentTarget.value;
          notifyEditCommitted();
        }}
      />
      <button type="button" onClick={() => runTransportAction(onTransport)}>
        Play cue
      </button>
      {actions && (
        <button
          type="button"
          onClick={() => {
            for (const { action, priority } of actions) {
              runTransportAction(action, priority ? { priority } : undefined);
            }
          }}
        >
          Burst
        </button>
      )}
    </>
  );
}

describe("edit commit transport controller", () => {
  it("runs immediately when Firefox leaves an unchanged sequencer input focused", () => {
    const onTransport = vi.fn();
    render(<Harness onTransport={onTransport} />);
    const input = screen.getByLabelText("sequence pitch");
    input.focus();
    expect(document.activeElement).toBe(input);

    fireEvent.click(screen.getByText("Play cue"));

    expect(onTransport).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(input);
  });

  it("does not mistake a persistently highlighted committed pitch for a pending edit", () => {
    const onTransport = vi.fn();
    render(<Harness onTransport={onTransport} persistentDraft />);
    const input = screen.getByLabelText("sequence pitch");
    input.focus();

    fireEvent.click(screen.getByText("Play cue"));

    expect(onTransport).toHaveBeenCalledTimes(1);
  });

  it("waits for a genuinely changed focused value to commit", async () => {
    const onTransport = vi.fn();
    render(<Harness onTransport={onTransport} persistentDraft />);
    const input = screen.getByLabelText("sequence pitch");
    input.focus();
    fireEvent.input(input, { target: { value: "B4" } });

    fireEvent.click(screen.getByText("Play cue"));

    await waitFor(() => expect(onTransport).toHaveBeenCalledTimes(1));
  });

  it("runs at once when the edit resolves without a commit (draft kept for explicit apply)", () => {
    const onTransport = vi.fn();
    render(<Harness onTransport={onTransport} commitOnBlur="draft" />);
    const input = screen.getByLabelText("sequence pitch");
    input.focus();
    fireEvent.input(input, { target: { value: "0.25" } });

    fireEvent.click(screen.getByText("Play cue"));

    expect(onTransport).toHaveBeenCalledTimes(1);
  });

  it("keeps every step that arrives while a commit is pending, in order", async () => {
    const calls = [];
    const step = (name) => () => calls.push(name);
    render(
      <Harness
        onTransport={vi.fn()}
        actions={[
          { action: step("first") },
          { action: step("second") },
          { action: step("third") },
        ]}
      />,
    );
    const input = screen.getByLabelText("sequence pitch");
    input.focus();
    fireEvent.input(input, { target: { value: "B4" } });

    fireEvent.click(screen.getByText("Burst"));

    await waitFor(() => expect(calls).toEqual(["first", "second", "third"]));
  });

  it("lets STOP replace movement queued behind a pending commit", async () => {
    const calls = [];
    const step = (name) => () => calls.push(name);
    render(
      <Harness
        onTransport={vi.fn()}
        actions={[
          { action: step("step") },
          { action: step("step again") },
          { action: step("stop"), priority: "stop" },
          { action: step("step after stop") },
        ]}
      />,
    );
    const input = screen.getByLabelText("sequence pitch");
    input.focus();
    fireEvent.input(input, { target: { value: "B4" } });

    fireEvent.click(screen.getByText("Burst"));

    await waitFor(() => expect(calls).toEqual(["stop", "step after stop"]));
  });
});

describe("committed transport handlers", () => {
  function Probe({ handlers, onResult }) {
    onResult(useCommittedTransportHandlers(handlers));
    return null;
  }

  it("keeps an absent handler absent until a render supplies it", () => {
    let result = null;
    const onResult = (value) => { result = value; };
    const onPlaySequence = vi.fn();
    const view = render(<Probe handlers={{ onPlaySequence, onPlayCue: undefined }} onResult={onResult} />);
    expect(result.onPlayCue).toBeUndefined();
    const stablePlay = result.onPlaySequence;

    const first = vi.fn();
    view.rerender(<Probe handlers={{ onPlaySequence, onPlayCue: first }} onResult={onResult} />);
    expect(typeof result.onPlayCue).toBe("function");
    expect(result.onPlaySequence).toBe(stablePlay);
    const stableCue = result.onPlayCue;

    const second = vi.fn();
    view.rerender(<Probe handlers={{ onPlaySequence, onPlayCue: second }} onResult={onResult} />);
    expect(result.onPlayCue).toBe(stableCue);
    result.onPlayCue(3);
    expect(second).toHaveBeenCalledWith(3);
    expect(first).not.toHaveBeenCalled();
  });
});
