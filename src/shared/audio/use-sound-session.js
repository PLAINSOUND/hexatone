import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { isMixerParameter } from "./sound-mixer.js";
import { createSoundRecall } from "./sound-recall.js";
import { createSoundSession } from "./sound-session.js";
import { REGISTRY_BY_KEY } from "../persistence/settings-registry.js";

export function useSoundSession(settings, commit, applyDsf, runtime) {
  const bindings = useRef(null);
  bindings.current = {
    ...runtime,
    settings,
    applyDsf,
    commit(updates) {
      try {
        for (const [key, value] of Object.entries(updates)) {
          if (REGISTRY_BY_KEY[key]?.tier !== "session") localStorage.setItem(key, String(value));
        }
      } catch { /* Keep the live edit when browser storage is unavailable. */ }
      const settingsUpdates = Object.fromEntries(Object.entries(updates).filter(([key]) => !isMixerParameter(key)));
      if (Object.keys(settingsUpdates).length) commit(settingsUpdates);
    },
  };
  const [session] = useState(() => createSoundSession(() => bindings.current));

  useEffect(() => { session.acknowledge(settings); }, [session, settings]);
  useEffect(() => {
    const flush = () => session.flush();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      session.discardEdits();
    };
  }, [session]);
  return session;
}

export function useSoundRecall(bindings, outputEnabled) {
  const current = useRef(bindings);
  current.current = bindings;
  const [recall] = useState(() => createSoundRecall(() => current.current));
  useEffect(() => {
    if (!outputEnabled) recall.cancel({ quiet: true });
  }, [recall, outputEnabled]);
  useEffect(() => () => recall.cancel({ quiet: true }), [recall]);
  return recall;
}

const readRecallState = state => state;
export function useSoundRecallState(recall, read = readRecallState) {
  const [value, setValue] = useState(() => read(recall?.state));
  useEffect(() => {
    if (!recall) return;
    const update = () => setValue(read(recall.state));
    recall.changes.addEventListener("change", update);
    update();
    return () => recall.changes.removeEventListener("change", update);
  }, [recall, read]);
  return value;
}

// Only the sound controls and the dirty marker subscribe to live previews.
// A sound edit can arrive for every MIDI CC message; the audio changes at
// once, but the controls that show it redraw at most once per frame.
const nextFrame = globalThis.requestAnimationFrame
  ? callback => globalThis.requestAnimationFrame(callback)
  : callback => setTimeout(callback, 16);
const cancelFrame = globalThis.cancelAnimationFrame
  ? id => globalThis.cancelAnimationFrame(id)
  : id => clearTimeout(id);

export function useFrameRedraw() {
  const [, setRevision] = useState(0);
  const frame = useRef(null);
  useEffect(() => () => {
    if (frame.current !== null) cancelFrame(frame.current);
    frame.current = null;
  }, []);
  return useCallback(() => {
    if (frame.current !== null) return;
    frame.current = nextFrame(() => {
      frame.current = null;
      setRevision(revision => revision + 1);
    });
  }, []);
}

export function useWorkingSoundSettings(session, settings, prefix = "") {
  const redraw = useFrameRedraw();
  useEffect(() => {
    if (!session) return;
    const update = event => {
      if (!event.detail || event.detail.startsWith(prefix)) redraw();
    };
    session.changes.addEventListener("change", update);
    return () => session.changes.removeEventListener("change", update);
  }, [session, prefix, redraw]);
  return session?.settings(settings) ?? settings;
}

export function useSoundParameter(session, key) {
  const redraw = useFrameRedraw();
  useEffect(() => {
    if (!session) return;
    const update = event => {
      if (event.detail === key) redraw();
    };
    session.changes.addEventListener("change", update);
    return () => session.changes.removeEventListener("change", update);
  }, [session, key, redraw]);
  return session?.readParameter(key);
}
