import { useEffect, useState } from "preact/hooks";

export function useBindingChanges(manager) {
  const [, refresh] = useState(0);
  useEffect(() => {
    const update = () => refresh(n => n + 1);
    manager.changes.addEventListener("change", update);
    update();
    return () => manager.changes.removeEventListener("change", update);
  }, [manager]);
}
