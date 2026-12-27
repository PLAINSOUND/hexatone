import { describe, expect, it } from "vitest";
import { createScaleWorkspace } from "./workspace.js";
import { degreeMoves, refitRoute, remapRoutes, routeFit, unfitRoutes } from "./route-fit.js";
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

  it("a layout whose key step no longer reaches the target breaks the route; the repair reaches it", () => {
    const workspace = createScaleWorkspace(tree);
    const route = tree.modulation_library[0];
    expect(routeFit(route, workspace, tree)).toEqual({ fits: true });
    // Right steps 9 → 10: the fifth's key step lands on degree 41, and only
    // multiples of 5 steps are keys, so −38 (43 − 81) has none.
    expect(routeFit(route, workspace, { rSteps: 10, drSteps: 5 }))
      .toMatchObject({ fits: false, reason: "geometry_changed", repair: null });
    // Right steps 11: it has one.
    const layout = { rSteps: 11, drSteps: 5 };
    const fit = routeFit(route, workspace, layout);
    expect(fit).toMatchObject({ fits: false, reason: "geometry_changed" });
    expect(fit.repair.transpositionDeltaCents).toBeCloseTo(route.transpositionDeltaCents, 9);
    expect(fit.repair.deltaRSteps * 11 + fit.repair.deltaDrSteps * 5).toBe(43 - 81);
    expect(routeFit(fit.repair, workspace, layout)).toEqual({ fits: true });
    for (const item of unfitRoutes(tree.modulation_library, workspace, layout)) {
      expect(routeFit(item.repair, workspace, layout)).toEqual({ fits: true });
    }
  });

  it("a layout with no key step to the target leaves nothing to repair with", () => {
    const route = { ...fifthUp, deltaRSteps: 0, deltaDrSteps: -1 };
    // Even steps only: no key is one step away.
    const fit = routeFit(route, workspaceOf(["9/8", "3/2", "2/1"]), { rSteps: 2, drSteps: 4 });
    expect(fit).toMatchObject({ reason: "geometry_changed", repair: null });
    expect(refitRoute(route, 2, workspaceOf(["9/8", "3/2", "2/1"]), { rSteps: 2, drSteps: 4 })).toBeNull();
  });

  it("degreeMoves follows each pitch to its new degree", () => {
    const before = workspaceOf(["9/8", "5/4", "3/2", "2/1"]);
    // 5/4 removed.
    expect(degreeMoves(before, workspaceOf(["9/8", "3/2", "2/1"])))
      .toEqual({ moved: new Map([[0, 0], [1, 1], [3, 2]]), lost: new Set([2]) });
    // 7/6 added below 5/4.
    expect(degreeMoves(before, workspaceOf(["9/8", "7/6", "5/4", "3/2", "2/1"])).moved)
      .toEqual(new Map([[0, 0], [1, 1], [2, 3], [3, 4]]));
    // 5/4 retuned to 6/5: changed, not lost.
    expect(degreeMoves(before, workspaceOf(["9/8", "6/5", "3/2", "2/1"])))
      .toEqual({ moved: new Map([[0, 0], [1, 1], [3, 3]]), lost: new Set() });
  });

  it("remapRoutes moves routes whose pitches are still there, and reports those that lost one", () => {
    const before = workspaceOf(["9/8", "5/4", "3/2", "2/1"]);
    const fifth = { sourceDegree: 0, targetDegree: 3, count: 2, transpositionDeltaCents: 1200 - 701.955000865 };
    const third = { sourceDegree: 0, targetDegree: 2, count: 0, transpositionDeltaCents: -386.313713864 };
    const second = { sourceDegree: 0, targetDegree: 1, count: 0, transpositionDeltaCents: -203.910001731 };
    const library = [fifth, third, second];
    // Added: the fifth and the third follow, their counts kept; the second stays.
    const added = workspaceOf(["9/8", "7/6", "5/4", "3/2", "2/1"]);
    expect(remapRoutes(library, before, added)).toEqual({ replacements: [
      { index: 0, entry: { ...fifth, targetDegree: 4 } },
      { index: 1, entry: { ...third, targetDegree: 3 } },
    ], missing: [] });
    // Removed 5/4: the fifth follows; the third waits.
    expect(remapRoutes(library, before, workspaceOf(["9/8", "3/2", "2/1"]))).toEqual({
      replacements: [{ index: 0, entry: { ...fifth, targetDegree: 2 } }],
      missing: [{ index: 1, entry: third }],
    });
    // Retuned 5/4: nothing moves; the third's interval has changed.
    const retuned = workspaceOf(["9/8", "6/5", "3/2", "2/1"]);
    expect(remapRoutes(library, before, retuned)).toEqual({ replacements: [], missing: [] });
    expect(routeFit(third, retuned).reason).toBe("interval_changed");
    // Sorted: the third, on degree 3 before, follows its pitch to degree 2.
    const shuffled = workspaceOf(["3/2", "9/8", "5/4", "2/1"]);
    expect(remapRoutes([{ ...third, targetDegree: 3 }], shuffled, before).replacements).toEqual([
      { index: 0, entry: { ...third, targetDegree: 2 } },
    ]);
    // In Fixed Do the key step follows too.
    const layout = { rSteps: 1, drSteps: 2 };
    const [{ entry }] = remapRoutes([{ ...fifth, deltaRSteps: -1, deltaDrSteps: 0 }], before,
      workspaceOf(["9/8", "3/2", "2/1"]), layout).replacements;
    expect(entry).toMatchObject({ targetDegree: 2, count: 2 });
    expect(entry.deltaRSteps + 2 * entry.deltaDrSteps).toBe(2 - 3);
  });

  it("a route that lost a degree finds a new one with the same relationship", () => {
    const third = { sourceDegree: 0, targetDegree: 2, count: 0, transpositionDeltaCents: -386.313713864 };
    // 5/4 back, as degree 1 now.
    expect(routeFit(third, workspaceOf(["5/4", "3/2", "2/1"]))).toMatchObject({ fits: false, targets: [1] });
  });
});
