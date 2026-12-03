import { describe, expect, it } from "vitest";
import {
  createInitialSplitState,
  getPaneTabs,
  normalizeSplitState,
  reconcileCloseSplit,
  reconcileFocusPane,
  reconcileNewTab,
  reconcileSelectTab,
  reconcileSplitToPane,
} from "./split-tabs";

describe("split-tabs", () => {
  it("keeps all tabs in left pane when unsplit", () => {
    const initial = createInitialSplitState("t1");
    const tabs = [{ id: "t1" }, { id: "t2" }];
    const normalized = normalizeSplitState(["t1", "t2"], "t2", initial);

    expect(normalized.split.splitEnabled).toBe(false);
    expect(normalized.activeTabId).toBe("t2");
    expect(getPaneTabs(tabs, normalized.split, "left")).toEqual(tabs);
    expect(getPaneTabs(tabs, normalized.split, "right")).toEqual([]);
  });

  it("splits a tab to the right pane and keeps panes disjoint", () => {
    const initial = createInitialSplitState("t1");
    const result = reconcileSplitToPane(["t1", "t2"], "t2", "right", initial);

    expect(result.split.splitEnabled).toBe(true);
    expect(result.split.activePane).toBe("right");
    expect(result.split.leftTabId).toBe("t1");
    expect(result.split.rightTabId).toBe("t2");
    expect(result.activeTabId).toBe("t2");
    expect(result.split.paneByTabId).toEqual({ t1: "left", t2: "right" });
  });

  it("collapses split cleanly when the last tab in a pane is closed or moved", () => {
    const split = reconcileSplitToPane(
      ["t1", "t2", "t3"],
      "t3",
      "right",
      createInitialSplitState("t1"),
    ).split;

    // Close t3 (the only tab on the right)
    const afterClose = normalizeSplitState(["t1", "t2"], "t3", split);
    expect(afterClose.split.splitEnabled).toBe(false);
    expect(afterClose.split.activePane).toBe("left");
    expect(afterClose.split.rightTabId).toBeNull();
    expect(afterClose.activeTabId).toBe("t1");

    // Moving t3 back to left collapses split too
    const afterMoveBack = reconcileSplitToPane(
      ["t1", "t2", "t3"],
      "t3",
      "left",
      split,
    );
    expect(afterMoveBack.split.splitEnabled).toBe(false);
    expect(afterMoveBack.activeTabId).toBe("t3");
  });

  it("focuses panes and updates activeTabId accordingly", () => {
    const split = reconcileSplitToPane(
      ["t1", "t2"],
      "t2",
      "right",
      createInitialSplitState("t1"),
    ).split;

    const focusLeft = reconcileFocusPane(["t1", "t2"], "left", split);
    expect(focusLeft.split.activePane).toBe("left");
    expect(focusLeft.activeTabId).toBe("t1");

    const focusRight = reconcileFocusPane(
      ["t1", "t2"],
      "right",
      focusLeft.split,
    );
    expect(focusRight.split.activePane).toBe("right");
    expect(focusRight.activeTabId).toBe("t2");
  });

  it("opens new tabs inside the targeted or focused pane", () => {
    const split = reconcileSplitToPane(
      ["t1", "t2"],
      "t2",
      "right",
      createInitialSplitState("t1"),
    ).split;

    const inRight = reconcileNewTab(["t1", "t2", "t3"], "t3", split);
    expect(inRight.split.activePane).toBe("right");
    expect(inRight.split.rightTabId).toBe("t3");
    expect(inRight.split.paneByTabId.t3).toBe("right");

    const inLeft = reconcileNewTab(
      ["t1", "t2", "t3", "t4"],
      "t4",
      inRight.split,
      "left",
    );
    expect(inLeft.split.activePane).toBe("left");
    expect(inLeft.split.leftTabId).toBe("t4");
    expect(inLeft.split.rightTabId).toBe("t3");
  });

  it("selects a tab and switches focus to its pane, and closes split cleanly", () => {
    const split = reconcileSplitToPane(
      ["t1", "t2", "t3"],
      "t3",
      "right",
      createInitialSplitState("t1"),
    ).split;

    const selectedLeft = reconcileSelectTab(["t1", "t2", "t3"], "t2", split);
    expect(selectedLeft.split.activePane).toBe("left");
    expect(selectedLeft.split.leftTabId).toBe("t2");
    expect(selectedLeft.activeTabId).toBe("t2");

    const unsplit = reconcileCloseSplit(
      ["t1", "t2", "t3"],
      selectedLeft.split,
      "right",
    );
    expect(unsplit.split.splitEnabled).toBe(false);
    expect(unsplit.activeTabId).toBe("t3");
    expect(unsplit.split.paneByTabId).toEqual({
      t1: "left",
      t2: "left",
      t3: "left",
    });
  });
});
