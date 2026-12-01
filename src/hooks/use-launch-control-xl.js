import { useEffect, useRef, useMemo } from "preact/hooks";
import { openXlDaw, xlPorts } from "../controllers/launch-control-xl.js";

import { masterMute, readMasterOutput, subscribeMasterOutput } from "../audio/master-output.js";

export function useLaunchControlXL(midi, midiTick, manager, running, settings, layers, snap) {
  const light = useRef(null);
  const snapping = useRef(snap);
  snapping.current = snap;
  const playing = useRef(running);
  playing.current = running;
  const engineMask = Number(!!settings.output_dsf) | (Number(!!settings.output_sample) << 1) | (Number(!!settings.output_fluidsynth) << 2);
  const mask = useRef(0);
  useEffect(() => {
    const update = () => {
      mask.current = engineMask | (readMasterOutput(masterMute) << 7);
      for (let i = 0; i < 4; i++) if (layers?.read(i)) mask.current |= 1 << (3 + i);
      light.current?.setSwitchMask(mask.current);
    };
    update();
    const cleanups = [subscribeMasterOutput(update), ...[0, 1, 2, 3].map(i => layers?.subscribe(i, update))];
    return () => cleanups.forEach(cleanup => cleanup?.());
  }, [engineMask, layers]);
  const [inputs, outputs] = useMemo(() => [xlPorts(midi?.inputs), xlPorts(midi?.outputs)],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Web MIDI mutates port maps in place.
    [midi, midiTick]);
  const input = inputs["xl3-daw"], output = outputs["xl3-daw"];
  useEffect(() => manager.setXlPorts(inputs), [inputs, manager]);
  useEffect(() => {
    const stop = () => { light.current?.close(); light.current = null; };
    const sync = () => {
      const wanted = manager.bindings.some(b => b.source.controller === "xl3-daw") ||
        (manager.builtin && manager.selected === "HEXATONE_DAW");
      if (wanted && input && output) light.current ??= openXlDaw(input, output, playing.current, midi.sysexEnabled, mask.current, snapping.current);
      else stop();
    };
    sync();
    manager.changes.addEventListener("change", sync);
    window.addEventListener("pagehide", stop);
    window.addEventListener("pageshow", sync);
    return () => {
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("pageshow", sync);
      manager.changes.removeEventListener("change", sync);
      stop();
    };
  }, [input, output, manager, midi]);
  useEffect(() => light.current?.setSnap(snap), [snap]);
  useEffect(() => light.current?.setPlaying(running), [running]);
}
