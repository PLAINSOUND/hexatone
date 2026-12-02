import { fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { expect, it } from "vitest";
import ManualSidebar from "../../manual/manual-sidebar.jsx";
import { useDisplayTooltips } from "./display-tooltips.js";

function Harness({ title }) {
  const [enabled, change] = useDisplayTooltips();
  return <><ManualSidebar displayTooltips={enabled} onDisplayTooltipsChange={change} />
    <button title={title}>Transport</button></>;
}

it("persists the manual preference and restores the latest tooltip after a control changes", async () => {
  localStorage.clear();
  const first = render(<Harness title="Play" />);
  const checkbox = screen.getByLabelText("Display Tooltips");
  expect(checkbox.checked).toBe(true);
  fireEvent.click(checkbox);
  expect(screen.getByRole("button", { name: "Transport" }).title).toBe("");
  first.unmount();
  const next = render(<Harness title="Play" />);
  expect(screen.getByLabelText("Display Tooltips").checked).toBe(false);
  next.rerender(<Harness title="Pause" />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Transport" }).title).toBe(""));
  fireEvent.click(screen.getByLabelText("Display Tooltips"));
  expect(screen.getByRole("button", { name: "Transport" }).title).toBe("Pause");
});
