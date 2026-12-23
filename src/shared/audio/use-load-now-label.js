import { useEffect, useState } from "preact/hooks";
import { loadNowLabel, onLoadNowLabelChange } from "./audio-suspension.js";

// "Stop Playback & Load" while playback runs, otherwise "Load Now".
export function useLoadNowLabel() {
  const [label, setLabel] = useState(loadNowLabel);
  useEffect(() => {
    setLabel(loadNowLabel());
    return onLoadNowLabelChange(() => setLabel(loadNowLabel()));
  }, []);
  return label;
}
