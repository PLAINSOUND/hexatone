import { describe, expect, it } from "vitest";
import { createScaleWorkspace } from "./workspace.js";
import { refitRoute, routeFit, unfitRoutes } from "./route-fit.js";
import tree from "../../hexatone_tab/preset-tunings/marc-sabat-nyky-ensemble/sabat-the-tree-modulations.json";

const fifthUp = { sourceDegree: 0, targetDegree: 2, count: 0, transpositionDeltaCents: 1200 - 701.955000865 };
const workspaceOf = scale => createScaleWorkspace({ scale });

describe("routeFit", () => {
  it("every route of The Tree fits its scale", () => {
    expect(unfitRoutes(tree.modulation_library, createScaleWorkspace(tree))).toEqual([]);
  });

  it("a route fits while its degrees keep their interval, up to whole equaves", () => {
    expect(routeFit(fifthUp, workspaceOf(["9/8", "3/2", "2/1"]))).toEqual({ fits: true });
    expect(routeFit({ ...fifthUp, transpositionDeltaCents: -701.955000865 }, workspaceOf(["9/8", "3/2", "2/1"])))
      .toEqual({ fits: true });
    // The same pitch in cents still counts as the same interval.
    expect(routeFit(fifthUp, workspaceOf(["9/8", "701.955", "2/1"])).fits).toBe(true);
    // With only a ratio stored, the ratio identifies the interval.
    const byRatio = { sourceDegree: 0, targetDegree: 2, count: 0, transpositionRatioText: "4/3" };
    expect(routeFit(byRatio, workspaceOf(["9/8", "3/2", "2/1"])).fits).toBe(true);
  });

  it("a retuned target degree breaks the route; another degree may still have its interval", () => {
    const fit = routeFit(fifthUp, workspaceOf(["9/8", "40/27", "3/2", "2/1"]));
    expect(fit).toMatchObject({ fits: false, reason: "interval_changed", targets: [3] });
    expect(fit.currentCents).toBeCloseTo(-1200 * Math.log2(40 / 27), 6);
  });

  it("an inserted degree moves the interval to the next degree number", () => {
    expect(routeFit(fifthUp, workspaceOf(["9/8", "5/4", "3/2", "2/1"])))
      .toMatchObject({ fits: false, reason: "interval_changed", targets: [3] });
  });

  it("a degree past the end of the scale is missing", () => {
    expect(routeFit({ ...fifthUp, targetDegree: 999 }, workspaceOf(["9/8", "3/2", "2/1"])))
      .toMatchObject({ fits: false, reason: "missing_degree", currentCents: null, targets: [2] });
    expect(unfitRoutes([fifthUp, { ...fifthUp, sourceDegree: 7 }], workspaceOf(["9/8", "3/2", "2/1"])))
      .toMatchObject([{ index: 1, reason: "missing_degree", targets: [] }]);
  });

  it("refitRoute points a route at the degree with its interval, or keeps its degrees", () => {
    const layout = { rSteps: 2, drSteps: 1 };
    // A fourth down to the fifth: one key step down (0·2 − 1·1 = 2 − 3).
    const route = { ...fifthUp, deltaRSteps: 0, deltaDrSteps: -1, transpositionRatioText: "4/3" };
    // A degree inserted below 3/2: the fifth is now degree 3.
    const inserted = workspaceOf(["9/8", "5/4", "3/2", "2/1"]);
    const moved = refitRoute(route, 3, inserted, layout);
    expect(moved).toMatchObject({ sourceDegree: 0, targetDegree: 3, count: 0, transpositionRatioText: "4/3" });
    expect(moved.transpositionDeltaCents).toBeCloseTo(route.transpositionDeltaCents, 9);
    expect(moved.deltaRSteps * 2 + moved.deltaDrSteps).toBe(3 - 4);
    expect(routeFit(moved, inserted).fits).toBe(true);
    // 3/2 retuned to 40/27: keeping the degrees takes the new interval, and the ratio goes.
    const retuned = workspaceOf(["9/8", "40/27", "2/1"]);
    const kept = refitRoute(route, 2, retuned, layout);
    expect(kept.transpositionDeltaCents).toBeCloseTo(1200 - 1200 * Math.log2(40 / 27), 9);
    expect(kept.transpositionRatioText).toBeUndefined();
    expect(kept).toMatchObject({ deltaRSteps: 0, deltaDrSteps: -1 });
    expect(routeFit(kept, retuned).fits).toBe(true);
    expect(refitRoute(route, 9, retuned, layout)).toBeNull();
  });

  it("refitting The Tree's routes to their own degrees changes nothing", () => {
    const workspace = createScaleWorkspace(tree);
    for (const route of tree.modulation_library) {
      const next = refitRoute(route, route.targetDegree, workspace, tree);
      expect(next.transpositionDeltaCents).toBeCloseTo(route.transpositionDeltaCents, 9);
      expect([next.deltaRSteps, next.deltaDrSteps]).toEqual([route.deltaRSteps, route.deltaDrSteps]);
    }
  });
});
