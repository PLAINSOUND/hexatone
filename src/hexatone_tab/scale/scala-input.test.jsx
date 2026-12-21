import { sidebarEntryProps } from "../../shared/ui/text-entry.js";
import { fireEvent, render, screen } from "@testing-library/preact";
import { useState } from "preact/hooks";
import ScalaInput from "./scala-input.js";

describe("ScalaInput", () => {
  it("accepts a decimal comma while retaining text entry for ratios", () => {
    const onChange = vi.fn();
    render(<ScalaInput value="3/2" onChange={onChange} aria-label="Degree" />);
    const field = screen.getByLabelText("Degree");
    fireEvent.input(field, { target: { value: "701,955" } });
    expect(field.value).toBe("701.955");
    fireEvent.blur(field);
    expect(onChange).toHaveBeenCalledWith("701.955");
  });

  it("commits a bare integer interval as an explicit ratio", () => {
    const onChange = vi.fn();
    render(
      <ScalaInput
        value="64/63"
        context="interval"
        onChange={onChange}
        aria-label="Pitch Bending Interval (ratio/cents)"
      />,
    );

    const input = screen.getByLabelText("Pitch Bending Interval (ratio/cents)");
    fireEvent.input(input, { target: { value: "4" } });
    fireEvent.blur(input);

    expect(onChange).toHaveBeenCalledWith("4/1");
    expect(input.value).toBe("4/1");
  });

  it("can show the canonical committed interval after blur", () => {
    const onChange = vi.fn();
    const Harness = () => {
      const [value, setValue] = useState("64/63");
      return (
        <ScalaInput
          value={value}
          context="interval"
          showCanonicalOnCommit
          onChange={(next) => {
            onChange(next);
            setValue(next);
          }}
          aria-label="Equave"
        />
      );
    };

    render(<Harness />);

    const input = screen.getByLabelText("Equave");
    fireEvent.input(input, { target: { value: "2" } });

    expect(onChange).not.toHaveBeenCalled();

    fireEvent.blur(input);

    expect(onChange).toHaveBeenCalledWith("2/1");
    expect(input.value).toBe("2/1");
  });

  it.each(["27/28", "-63.0"])("accepts reverse bend %s", value => {
    const onChange = vi.fn();
    render(<ScalaInput value="28/27" context="bend" onChange={onChange} aria-label="Bend" />);
    const input = screen.getByLabelText("Bend");
    fireEvent.input(input, { target: { value } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith(value);
    expect(input.value).toBe(value);
  });

  it.each(["-28/27", "-1\\12", "28/27x", "28/0"])("reverts invalid bend %s", value => {
    const onChange = vi.fn();
    render(<ScalaInput value="27/28" context="bend" onChange={onChange} aria-label="Bend" />);
    const input = screen.getByLabelText("Bend");
    fireEvent.input(input, { target: { value } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe("27/28");
  });

  it("can commit a negative scale degree while keeping the warning preview", () => {
    const onChange = vi.fn();
    render(
      <ScalaInput
        value="33/32"
        context="degree"
        commitNegative
        onChange={onChange}
        aria-label="Scale Degree"
      />,
    );

    const input = screen.getByLabelText("Scale Degree");
    fireEvent.input(input, { target: { value: "32/33" } });

    expect(input.style.border).toContain("rgb(192, 57, 43)");

    fireEvent.blur(input);

    expect(onChange).toHaveBeenCalledWith("32/33");
    expect(input.value).toBe("32/33");
    expect(screen.getByText("-53¢")).toBeTruthy();
  });

  it("returns to the last committed equal division on Enter after an invalid edit", () => {
    const onChange = vi.fn();
    const Harness = () => {
      const [value, setValue] = useState("3/2");
      return <ScalaInput value={value} aria-label="Degree" onChange={next => {
        setValue(next);
        onChange(next);
      }} />;
    };
    render(<div {...sidebarEntryProps}><Harness /></div>);
    const input = screen.getByLabelText("Degree");
    input.focus();
    fireEvent.input(input, { target: { value: "7\\12" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("700.000000");
    input.focus();
    fireEvent.input(input, { target: { value: "7\\" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("7\\12");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("does not fight deletion while editing before commit", () => {
    const onChange = vi.fn();
    render(
      <ScalaInput value="500." context="degree" onChange={onChange} aria-label="Scale Degree" />,
    );

    const input = screen.getByLabelText("Scale Degree");
    fireEvent.input(input, { target: { value: "50" } });

    expect(input.value).toBe("50");
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.blur(input);

    expect(onChange).toHaveBeenCalledWith("50/1");
  });
});
