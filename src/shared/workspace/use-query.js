/**
 * src/hooks/use-query.js
 *
 * Small persistence/query bridge used by App settings state.
 *
 * It defines the Extract helpers for serialising values to URLSearchParams and
 * localStorage, and the `useQuery` hook that layers URL values over defaults
 * and writes updates back out.
 */
import { useState, useEffect, useRef } from "preact/hooks";

import { normalizeModulationHistory } from "../tuning/modulation-runtime.js";
import { normalizeTuningFilters } from "../controllers/tuning-filters.js";

export class Extract {
  constructor(from, to) {
    this.to = to;
    this.from = from;
  }

  extract(query, key) {
    if (query.has(key)) {
      return this.from(query.get(key));
    } else {
      return null;
    }
  }

  insert(query, key, value) {
    query.set(key, this.to(value));
  }

  restore(key) {
    return this.from(localStorage.getItem(key));
  }

  store(key, value) {
    localStorage.setItem(key, this.to(value));
  }
}

export const ExtractModulationLibrary = new Extract(
  text => {
    try {
      return normalizeModulationHistory(JSON.parse(text), { zeroCounts: true });
    } catch { return []; }
  },
  history => JSON.stringify(normalizeModulationHistory(history, { zeroCounts: true })),
);

// A tuning's filters as `[["Triad",0,4,7],…]`; left out of the URL when empty.
class ExtractFilterList extends Extract {
  insert(query, key, value) {
    if (normalizeTuningFilters(value).length) query.set(key, this.to(value));
  }

  // What a settings URL without the key means: no filters.
  absent() {
    return [];
  }
}
export const ExtractTuningFilters = new ExtractFilterList(
  (text) => {
    try {
      const list = JSON.parse(text);
      return normalizeTuningFilters(Array.isArray(list)
        ? list.map((entry) => (Array.isArray(entry) ? { name: entry[0], degrees: entry.slice(1) } : entry))
        : []);
    } catch { return []; }
  },
  (filters) => JSON.stringify(normalizeTuningFilters(filters).map(({ name, degrees }) => [name, ...degrees])),
);

export const ExtractString = new Extract(
  (x) => x,
  (x) => x,
);
export const ExtractJoinedString = new Extract(
  (x) => x.split(","),
  (x) => x.join(","),
);
export const ExtractFloat = new Extract(
  (x) => Number.parseFloat(x),
  (x) => x.toString(),
);
export const ExtractInt = new Extract(
  (x) => Number.parseInt(x),
  (x) => x.toString(),
);
export const ExtractBool = new Extract(
  (x) => x === "true",
  (x) => x.toString(),
);

function shouldPersistQueryValue(value) {
  return value !== null && value !== undefined;
}

// `urlExcludedKeys` are kept in localStorage like the others but never read
// from or written to the URL; an old link that still carries one loses it on
// the next settings change.
export function useQuery(spec, defaults, skipKeys = [], localStorageSkipKeys = skipKeys, urlExcludedKeys = []) {
  const inUrl = (key) => !skipKeys.includes(key) && !urlExcludedKeys.includes(key);
  const [values, setValues] = useState(() => {
    localStorageSkipKeys.forEach((key) => localStorage.removeItem(key));
    const initial = { ...defaults };
    const query = new URLSearchParams(document.location.search.substring(1));
    const fromUrl = Object.keys(spec).some(key => inUrl(key) && query.has(key));
    for (const [key, extract] of Object.entries(spec)) {
      if (fromUrl && !urlExcludedKeys.includes(key)) {
        if (!skipKeys.includes(key) && query.has(key)) initial[key] = extract.extract(query, key);
      } else if (!localStorageSkipKeys.includes(key) && localStorage.getItem(key) !== null) {
        initial[key] = extract.restore(key);
      }
    }
    return initial;
  });
  // Keep serialized values, not just object identities: callers may construct
  // equal arrays during a settings update. The first commit still persists defaults.
  const persistedValuesRef = useRef(new Map());
  const valuesRef = useRef(values);
  valuesRef.current = values;

  // Back/Forward applies only the URL values that differ from the current
  // ones. Settings the URL does not mention are kept: a history entry may come
  // from a hash link, and most settings are never in the URL. A key the URL
  // leaves out when empty (filters) is empty in any URL that carries settings.
  function handle(_e) {
    const query = new URLSearchParams(document.location.search.substring(1));
    const current = valuesRef.current;
    const carriesSettings = Object.keys(spec).some(key => inUrl(key) && query.has(key));
    let next = null;
    for (const [key, extract] of Object.entries(spec)) {
      if (!inUrl(key)) continue;
      const omittedEmpty = !query.has(key) && carriesSettings && typeof extract.absent === "function";
      if (!query.has(key) && !omittedEmpty) continue;
      const encoded = shouldPersistQueryValue(current[key]) ? extract.to(current[key]) : null;
      const value = omittedEmpty ? extract.absent() : extract.extract(query, key);
      if (encoded === (omittedEmpty ? extract.to(value) : query.get(key))) continue;
      next ??= { ...current };
      next[key] = value;
      persistedValuesRef.current.delete(key);
    }
    if (!next) return;
    valuesRef.current = next;
    setValues(next);
  }

  function setState(next_f, options = {}) {
    const { updateUrl = true } = options;
    const query = updateUrl ? new URLSearchParams(location.search) : null;
    const next = next_f(valuesRef.current);
    // Update the ref immediately so that multiple synchronous setState calls
    // within the same event handler each compose on top of the previous result,
    // rather than all computing from the same pre-render snapshot.
    valuesRef.current = next;
    for (let [key, extract] of Object.entries(spec)) {
      query?.delete(key);
      if (skipKeys.includes(key)) continue;
      if (key in next && shouldPersistQueryValue(next[key])) {
        if (query && !urlExcludedKeys.includes(key)) extract.insert(query, key, next[key]);
        if (!localStorageSkipKeys.includes(key)) {
          const encoded = extract instanceof Extract ? extract.to(next[key]) : null;
          if (
            !persistedValuesRef.current.has(key) ||
            persistedValuesRef.current.get(key) !== encoded
          ) {
            extract.store(key, next[key]);
            persistedValuesRef.current.set(key, encoded);
          }
        }
      }
    }
    if (updateUrl) {
      const url = new URL(location.toString());
      url.search = query.toString();
      if (url.href !== location.href) history.replaceState({}, "Hexatone WebApp", url);
    }

    setValues(next);
  }

  useEffect(() => {
    window.addEventListener("popstate", handle);
    return () => {
      window.removeEventListener("popstate", handle);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // handle reads from valuesRef to avoid stale closure — intentionally registered once

  return [values, setState];
}

export default useQuery;
