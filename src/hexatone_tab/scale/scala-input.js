import { normalizeIntervalInput } from "../../shared/ui/text-entry.js";
/**
 * Reusable Scala interval text editor for scale and related settings.
 * Keeps an editable draft and normalises committed ratios/cents/equal divisions
 * through parse-scale.js; consumers decide how the parsed interval affects tuning.
 */

import { useState, useEffect, useRef } from "preact/hooks";
import { normaliseDegree, parseScalaInterval } from "../../shared/tuning/parse-scale.js";

/**
 * ScalaInput — controlled text input for Scala-style interval strings.
 *
 * Behaviour:
 *  - Displays a cents preview to the right while typing.
 *  - Revert invalid drafts on blur. Negative degrees can be explicitly
 *    permitted with a warning, and signed bend intervals without one.
 *    Still calls `onAnyChange(newStr)` on every keystroke (for live settings sync).
 *
 * Props:
 *  value         {string}             Current canonical value (controlled).
 *  onChange      {(str) => void}      Called with valid string on blur.
 *  onAnyChange   {(str) => void}      Called on every keystroke (optional).
 *  context       {'degree'|'interval'|'bend'} Default 'degree'.
 *  style         {object}             Extra style for the <input>.
 *  inputClass    {string}             CSS class for the <input>.
 *  wrapperStyle  {object}             Extra style for the outer <span> wrapper.
 *  wrapperClass  {string}             CSS class for the outer <span> wrapper.
 *  showCents     {boolean}            Show ¢ preview. Default true.
 *  showCanonicalOnCommit {boolean}    Replace typed display with committed canonical value.
 *  commitNegative {boolean}           Commit negative values while keeping warning styling.
 *  ...rest       Passed to <input> (name, aria-label, disabled, etc.).
 */
const ScalaInput = ({
  value,
  onChange,
  onAnyChange,
  context = "degree",
  inputMode,
  style,
  inputClass,
  wrapperStyle,
  wrapperClass,
  showCents = true,
  showCanonicalOnCommit = false,
  commitNegative = false,
  ...rest
}) => {
  // Local draft while the user is typing.
  const [draft, setDraft] = useState(value ?? "");
  const lastCommittedRef = useRef({ canonical: null, display: null });

  // Sync draft when the controlled value changes from outside (e.g. preset load).
  useEffect(() => {
    const nextValue = value ?? "";
    if (
      lastCommittedRef.current.canonical != null &&
      nextValue === lastCommittedRef.current.canonical
    ) {
      setDraft(lastCommittedRef.current.display ?? nextValue);
      return;
    }
    setDraft(nextValue);
  }, [value]);

  const parsedDraft = parseScalaInterval(draft, context);
  const { cents, valid, error } = parsedDraft;

  const inputStyle = {
    ...style,
    border: valid || draft === "" ? (style?.border ?? "1px solid #c8b8b8") : "1.5px solid #c0392b",
  };
  const resolvedInputMode = inputMode ?? "text";
  const shouldShowCents = showCents || !String(draft).includes(".") || !valid;

  const handleChange = (e) => {
    const s = e.target.value;
    setDraft(s);
    if (onAnyChange) onAnyChange(s);
  };

  const handleBlur = () => {
    if (!valid && !(commitNegative && error === "negative")) {
      const last = lastCommittedRef.current;
      setDraft(last.canonical != null && last.canonical === value ? last.display : (value ?? ""));
      return;
    }
    let displayStr = draft.trim();
    if (displayStr.endsWith(".")) displayStr = `${displayStr}0`;
    const typedBareInteger = displayStr !== "" && !/[/.\\]/.test(displayStr);

    // Coerce bare zero entries to canonical "0." in degree context, but preserve
    // explicit Scala forms such as 1/1 or 0\12 in the display layer.
    let finalStr = displayStr;
    if (context === "degree") {
      if (cents === 0 && /^0(?:\.0+)?$/.test(displayStr)) {
        finalStr = "0.";
        displayStr = "0.0";
      } else if (displayStr !== "") {
        finalStr = normaliseDegree(displayStr);
      }
    } else if (displayStr !== "" && !/[/.\\]/.test(displayStr)) {
      // In interval context, bare integers should still commit back as ratios.
      finalStr = normaliseDegree(displayStr);
    }

    const committedDisplay = showCanonicalOnCommit || typedBareInteger ? finalStr : displayStr;
    setDraft(committedDisplay);
    lastCommittedRef.current = { canonical: finalStr, display: committedDisplay };
    onChange(finalStr);
  };

  return (
    <ScalaField wrapperClass={wrapperClass} wrapperStyle={wrapperStyle}
      cents={cents} valid={valid} error={error} showCents={shouldShowCents}>
      <input
        type="text"
        class={inputClass}
        inputMode={resolvedInputMode}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        value={draft}
        onInputCapture={normalizeIntervalInput}
        onInput={handleChange}
        onBlur={handleBlur}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.target.blur();
        }}
        style={inputStyle}
        {...rest}
      />
    </ScalaField>
  );
};

export function ScalaField({ wrapperClass, wrapperStyle, cents, valid, error, showCents = true, children }) {
  const resolvedWrapperClass = ["scala-input__wrapper", wrapperClass].filter(Boolean).join(" ");
  const previewText = Number.isFinite(cents) ? `${Math.round(cents)}¢` : (error ?? "");
  return (
    <span class={resolvedWrapperClass} style={wrapperStyle}>
      {children}
      {showCents && (
        <span class={`scala-input__cents${valid ? "" : " scala-input__cents--error"}`}>
          {previewText}
        </span>
      )}
    </span>
  );
};

export default ScalaInput;
