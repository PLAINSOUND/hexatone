import { fireEvent, render, screen } from "@testing-library/preact";
import { beforeEach, expect, it, vi } from "vitest";
import LibraryOrderControls from "./library-order-controls.jsx";
import { loadLibraryOrder } from "../persistence/library-order.js";

beforeEach(() => localStorage.clear());
const records = [{ name: "a" }, { name: "b" }, { name: "c" }];

it("shows the arrows only in Custom with a user item selected, and moves it", () => {
  const onReorder = vi.fn();
  const view = render(<LibraryOrderControls id="sounds" label="User sounds" records={records}
    selectedName="b" onReorder={onReorder} />);
  expect(screen.queryByLabelText("Move b up")).toBeNull();
  fireEvent.change(screen.getByLabelText("User sounds order"), { target: { value: "custom" } });
  expect(loadLibraryOrder("sounds")).toBe("custom");
  fireEvent.click(screen.getByLabelText("Move b up"));
  expect(onReorder).toHaveBeenCalledWith([{ name: "b" }, { name: "a" }, { name: "c" }]);
  view.rerender(<LibraryOrderControls id="sounds" label="User sounds" records={records}
    selectedName="a" onReorder={onReorder} />);
  expect(screen.getByLabelText("Move a up").disabled).toBe(true);
  view.rerender(<LibraryOrderControls id="sounds" label="User sounds" records={records}
    selectedName="" onReorder={onReorder} />);
  expect(screen.queryByLabelText("Move a down")).toBeNull();
});
