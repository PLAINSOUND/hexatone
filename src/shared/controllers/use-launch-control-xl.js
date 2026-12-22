import { useEffect, useRef, useMemo } from "preact/hooks";
import { isXlDawSource, openXlDaw, xlLayerOrder, xlPorts } from "./launch-control-xl.js";
import { debugLog } from "../../debug/logging.js";

export function useLaunchControlXL(midi, midiTick, manager, running, settings, layers, snap, octave, stopButtonState) {
  const light = useRef(null);
  const octaveRef = useRef(octave);
  octaveRef.current = octave;
  const snapping = useRef(snap);
  snapping.current = snap;
  const stopStateRef = useRef(stopButtonState);
  stopStateRef.current = stopButtonState;
  const playing = useRef(running);
  playing.current = running;
  const engineMask = Number(!!settings.output_dsf) | (Number(!!settings.output_sample) << 1) | (Number(!!settings.output_fluidsynth) << 2);
  const oscEnabled = !!settings.output_osc;
  const mask = useRef(0);
  useEffect(() => {
    const update = () => {
      mask.current = engineMask;
      // Buttons 4-8 show the SuperCollider layers in the sidebar's order.
      xlLayerOrder.forEach((layer, i) => { if (oscEnabled && layers?.read(layer)) mask.current |= 1 << (3 + i); });
      light.current?.setSwitchMask(mask.current);
    };
    update();
    const cleanups = xlLayerOrder.map(layer => layers?.subscribe(layer, update));
    return () => cleanups.forEach(cleanup => cleanup?.());
  }, [engineMask, oscEnabled, layers]);
  const [inputs, outputs] = useMemo(() => [xlPorts(midi?.inputs), xlPorts(midi?.outputs)],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Web MIDI mutates port maps in place.
    [midi, midiTick]);
  const input = inputs["xl3-daw"], output = outputs["xl3-daw"];
  useEffect(() => manager.setXlPorts(inputs), [inputs, manager]);
  useEffect(() => {
    // Keep the endless encoders at their parameters' values, so a turn
    // continues from the UI value after a preset, a mouse edit or another
    // controller changed it. The timer runs only while a session is open.
    let feedback = null;
    const placeEncoders = () => {
      for (const [source, position] of light.current?.placeEncoders(manager.targetValue,
        (binding, value, current) => manager.knobPosition(binding, current, value)) ?? [])
        manager.syncPosition(source, position);
    };
    const stop = () => {
      clearInterval(feedback);
      feedback = null;
      light.current?.close();
      light.current = null;
    };
    debugLog("xl3", "ports", { input: input?.name ?? null, inputState: input?.state, output: output?.name ?? null, outputState: output?.state });
    const sync = event => {
      const wanted = manager.bindings.some(b => isXlDawSource(b.source, input)) ||
        (manager.builtin && manager.selected === "HEXATONE_DAW");
      if (wanted && input && output) {
        if (light.current && event?.detail === "preset-selected") light.current.activate();
        light.current ??= openXlDaw(input, output, playing.current, midi.sysexEnabled, mask.current, snapping.current, octaveRef.current);
        light.current.setStopState(stopStateRef.current);
        light.current.setBindings(manager.bindings);
        feedback ??= setInterval(placeEncoders, 100);
      } else stop();
    };
    // Like the Exquis App Mode recovery: focus and visibility often arrive
    // together, so one re-entry covers both.
    let recoveredAt = -Infinity;
    const recover = event => {
      if (document.visibilityState && document.visibilityState !== "visible") return;
      const now = performance.now();
      if (now - recoveredAt < 500) return;
      recoveredAt = now;
      if (!light.current) debugLog("xl3", "no DAW session to recover", event.type);
      light.current?.recover(event.type);
    };
    sync();
    manager.changes.addEventListener("change", sync);
    window.addEventListener("pagehide", stop);
    window.addEventListener("pageshow", sync);
    window.addEventListener("focus", recover);
    document.addEventListener("visibilitychange", recover);
    return () => {
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("pageshow", sync);
      window.removeEventListener("focus", recover);
      document.removeEventListener("visibilitychange", recover);
      manager.changes.removeEventListener("change", sync);
      stop();
    };
  }, [input, output, manager, midi]);
  useEffect(() => light.current?.setOctave(octave), [octave]);
  useEffect(() => light.current?.setSnap(snap), [snap]);
  useEffect(() => light.current?.setStopState(stopButtonState), [stopButtonState]);
  useEffect(() => light.current?.setPlaying(running), [running]);
}
