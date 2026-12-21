// Master Volume and Mute, floating above the OCT / SUSTAIN / MOD controls so
// they stay in reach on every tab.

import { useLayoutEffect, useState } from "preact/hooks";
import { masterFloor, masterVolume, masterMute, readMasterOutput, setMasterOutput, subscribeMasterOutput } from "../audio/master-output.js";
import { handleFaderClick } from "./canvas-keyboard-focus.js";
import CustomRangeSlider from "./range-slider.jsx";

export default function MasterOutputBar() {
  const [, refresh] = useState(0);
  useLayoutEffect(() => subscribeMasterOutput(() => refresh(n => n + 1)), []);
  const db = readMasterOutput(masterVolume);
  const muted = !!readMasterOutput(masterMute);
  const display = (db === masterFloor ? "−∞" : (db > 0 ? "+" : "") + db.toFixed(1)) + " dB";
  return (
    <div id="master-output-bar" onClick={handleFaderClick} class={muted ? "master-output-bar--muted" : ""}>
      <label class="master-output-bar__mute" title="Mute all output">
        <input type="checkbox" data-binding-target={masterMute} data-binding-label="Master Mute"
          checked={muted} onChange={e => setMasterOutput(masterMute, e.currentTarget.checked)} />
        <b>MUTE</b>
      </label>
      <span class="master-output-bar__fader" title="Master Volume">
        <CustomRangeSlider bindingTarget={masterVolume} ariaLabel="Master Volume" ariaValueText={display} min={masterFloor} max={12}
          step={0.1} coarseStep={1} fineDrag defaultValue={0} value={db} onInputValue={v => setMasterOutput(masterVolume, v)} />
      </span>
      <span class="master-output-bar__value">{display}</span>
    </div>
  );
}
