/**
 * The app's current state for Export Workspace. Only the open tab is mounted,
 * so the export reads tuning, sequence, sound and keybinding state from here,
 * where the app registers a getter, rather than from the tabs.
 */
let source = null;

export function registerWorkspaceSource(getter) {
  source = getter;
  return () => {
    if (source === getter) source = null;
  };
}

export function readWorkspaceSource() {
  return source?.() ?? null;
}
