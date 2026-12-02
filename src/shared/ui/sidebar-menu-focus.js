// Keep the accessible label association while limiting pointer activation to
// the native select. Other controls sharing the row retain their own clicks.
export function handleSidebarMenuClick(event) {
  const target = event.target;
  if (!(target instanceof Element) ||
      target.closest('select, option, button, input, textarea, a[href], [role="button"], [role="slider"], [contenteditable="true"]')) return;

  const label = target.closest("label");
  if (label?.control instanceof HTMLSelectElement) {
    event.preventDefault();
    document.activeElement?.blur?.();
  } else if (!label && document.activeElement instanceof HTMLSelectElement) {
    document.activeElement.blur();
  }
}
