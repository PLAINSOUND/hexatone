export const compactWidth = "(max-width: 480px)";
export const shortLandscape = "(max-height: 500px) and (orientation: landscape)";
export const phoneOverlay = `(max-width: 600px) and (orientation: portrait), ${shortLandscape}`;
const editorQuery = `${compactWidth}, ${shortLandscape} and (pointer: coarse)`;
export const phoneEditor = () => window.matchMedia?.(editorQuery)?.matches;

export function browserVisualViewportBounds() {
  const visualViewport = window.visualViewport;
  const top = Number.isFinite(Number(visualViewport?.offsetTop))
    ? Number(visualViewport.offsetTop)
    : 0;
  const fallbackHeight =
    Number(document.documentElement?.clientHeight) || Number(window.innerHeight) || 0;
  const height = Number(visualViewport?.height) || fallbackHeight;
  return {
    top,
    bottom: height > 0 ? top + height : Infinity,
  };
}
