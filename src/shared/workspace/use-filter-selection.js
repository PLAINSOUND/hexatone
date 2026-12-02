import { useLayoutEffect, useState } from "preact/hooks";
import { observeFilterSelection, rememberFilterSelection } from "../controllers/filter-keybindings.js";

export function useFilterSelection(key, fallback) {
  const [name, setName] = useState(() => localStorage.getItem(key) ?? fallback);
  useLayoutEffect(() => observeFilterSelection(key, () => setName(localStorage.getItem(key) ?? fallback)), [key, fallback]);
  return [name, value => rememberFilterSelection(key, value)];
}
