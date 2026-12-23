/**
 * Test-only pointer events for jsdom, which has neither the on* handler
 * properties nor PointerEvent. Without the properties Preact listens for
 * "PointerDown" rather than "pointerdown"; without the class Testing
 * Library's events lose pointerId and clientX. Browsers have both.
 * Call once at the top of a test file.
 */

import { afterAll, beforeAll } from "vitest";

const HANDLERS = ["onpointerdown", "onpointermove", "onpointerup", "onpointercancel", "onlostpointercapture"];

export function installPointerEvents() {
  const view = document.defaultView;
  const original = view.PointerEvent;
  const added = HANDLERS.filter((name) => !(name in view.HTMLElement.prototype));
  beforeAll(() => {
    view.PointerEvent = class TestPointerEvent extends view.MouseEvent {
      constructor(type, init = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
        this.pointerType = init.pointerType ?? "";
      }
    };
    for (const name of added) {
      Object.defineProperty(view.HTMLElement.prototype, name, { value: null, writable: true, configurable: true });
    }
  });
  afterAll(() => {
    view.PointerEvent = original;
    for (const name of added) delete view.HTMLElement.prototype[name];
  });
}
