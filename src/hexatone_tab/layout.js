import { MAX_HEX_SIZE, MIN_HEX_SIZE } from "../shared/keyboard/hex-size.js";
/**
 * Hexatone lattice/layout editor: size, directions, rotation and related settings.
 * Emits settings changes to the parent; Keys and its geometry/renderer modules
 * apply them to the canvas rather than this UI calculating controller layouts.
 */

import { useState } from "preact/hooks";
import PropTypes from "prop-types";
import { effectiveExquisLayout, exquisLayoutEditKeys, EXQUIS_LAYOUT_FIELDS } from "../shared/controllers/exquis-layout.js";
import { buildAutoSelectInputProps } from "../shared/ui/input-selection.js";

const Layout = (props) => {
  const [collapsed, setCollapsed] = useState(
    () => sessionStorage.getItem("hexatone_layout_collapsed") !== "false",
  );
  const activeSteps = effectiveExquisLayout(props.settings, props.controllerId);
  const editKeys = exquisLayoutEditKeys(props.settings, props.controllerId);
  const saveStep = (axis, value) => {
    const key = editKeys[axis];
    props.onChange(key, value);
    if (EXQUIS_LAYOUT_FIELDS.includes(key)) localStorage.setItem(key, String(value));
  };
  const maxDegree = (props.settings.equivSteps || 1) - 1;
  const hasMusicalSurface = props.hasMusicalSurface ?? true;

  const handleToggle = (c) => {
    sessionStorage.setItem("hexatone_layout_collapsed", c);
    setCollapsed(c);
  };

  return (
    <fieldset class={hasMusicalSurface ? undefined : "settings-fieldset--blank-surface"}>
      <legend>
        <b>Hexatone Layout</b>
        <button
          type="button"
          class="section-collapse-toggle"
          aria-label={collapsed ? "Show Hexatone Layout settings" : "Hide Hexatone Layout settings"}
          aria-expanded={!collapsed}
          title={collapsed ? "Toggle to show Hexatone Layout settings" : "Toggle to hide Hexatone Layout settings"}
          onClick={() => handleToggle(!collapsed)}
        >
          <span
            class={`disclosure-toggle-glyph disclosure-toggle-glyph--${collapsed ? "collapsed" : "expanded"}`}
            aria-hidden="true"
          />
        </button>
      </legend>
      <label
        class={`center-degree-row center-degree-label${
          hasMusicalSurface ? "" : " settings-form__inactive-until-surface"
        }`}
      >
        Central Scale Degree
        <input
          name="center_degree"
          type="text"
          inputMode="numeric"
          class="sidebar-input"
          key={`${props.settings.center_degree}-${maxDegree}`}
          defaultValue={props.settings.center_degree || 0}
          step="1"
          min="0"
          max={maxDegree}
          disabled={!hasMusicalSurface}
          {...buildAutoSelectInputProps()}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.target.blur();
          }}
          onBlur={(e) => {
            const val = parseInt(e.target.value);
            if (!isNaN(val) && val >= 0 && val <= maxDegree) {
              props.onChange("center_degree", val);
            } else {
              e.target.value = props.settings.center_degree || 0;
            }
          }}
        />
      </label>
      <label class={hasMusicalSurface ? undefined : "settings-form__inactive-until-surface"}>
        Hex Size
        <input
          name="hexSize"
          type="text"
          inputMode="numeric"
          class="sidebar-input"
          key={props.settings.hexSize}
          defaultValue={props.settings.hexSize}
          min={MIN_HEX_SIZE}
          max={MAX_HEX_SIZE}
          disabled={!hasMusicalSurface}
          {...buildAutoSelectInputProps()}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.target.blur();
          }}
          onBlur={(e) => {
            const val = parseInt(e.target.value);
            if (!isNaN(val) && val >= MIN_HEX_SIZE && val <= MAX_HEX_SIZE) {
              props.onChange("hexSize", val);
            } else {
              e.target.value = props.settings.hexSize;
            }
          }}
        />
      </label>
      {collapsed ? null : (
        <>
          <label class={hasMusicalSurface ? undefined : "settings-form__inactive-until-surface"}>
            Right-Facing Steps
            <input
              name="rSteps"
              type="text"
              inputMode="numeric"
              class="sidebar-input"
              key={`${editKeys.rSteps}:${activeSteps.rSteps}`}
              defaultValue={activeSteps.rSteps}
              min="-1220"
              max="1220"
              disabled={!hasMusicalSurface}
              {...buildAutoSelectInputProps()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.target.blur();
              }}
              onBlur={(e) => {
                const val = parseInt(e.target.value);
                if (!isNaN(val) && val >= -1220 && val <= 1220) {
                  saveStep("rSteps", val);
                } else {
                  e.target.value = activeSteps.rSteps;
                }
              }}
            />
          </label>
          <label class={hasMusicalSurface ? undefined : "settings-form__inactive-until-surface"}>
            Right-Downward Steps
            <input
              name="drSteps"
              type="text"
              inputMode="numeric"
              class="sidebar-input"
              key={`${editKeys.drSteps}:${activeSteps.drSteps}`}
              defaultValue={activeSteps.drSteps}
              min="-1220"
              max="1220"
              disabled={!hasMusicalSurface}
              {...buildAutoSelectInputProps()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.target.blur();
              }}
              onBlur={(e) => {
                const val = parseInt(e.target.value);
                if (!isNaN(val) && val >= -1220 && val <= 1220) {
                  saveStep("drSteps", val);
                } else {
                  e.target.value = activeSteps.drSteps;
                }
              }}
            />
          </label>
          <label class={hasMusicalSurface ? undefined : "settings-form__inactive-until-surface"}>
            Rotation Clockwise
            <input
              name="rotation"
              type="text"
              inputMode="decimal"
              class="sidebar-input"
              key={props.settings.rotation}
              defaultValue={props.settings.rotation}
              min="-360"
              max="360"
              disabled={!hasMusicalSurface}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.target.blur();
              }}
              onBlur={(e) => {
                const val = parseFloat(e.target.value);
                if (!isNaN(val) && val >= -360 && val <= 360) {
                  props.onChange("rotation", val);
                } else {
                  e.target.value = props.settings.rotation;
                }
              }}
            />
          </label>
        </>
      )}
    </fieldset>
  );
};

Layout.propTypes = {
  onChange: PropTypes.func.isRequired,
  settings: PropTypes.shape({
    rotation: PropTypes.number,
    hexSize: PropTypes.number,
    drSteps: PropTypes.number,
    rSteps: PropTypes.number,
    center_degree: PropTypes.number,
    equivSteps: PropTypes.number,
  }),
  hasMusicalSurface: PropTypes.bool,
  controllerId: PropTypes.string,
};

export default Layout;
