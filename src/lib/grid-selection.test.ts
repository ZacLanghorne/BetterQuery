import { describe, expect, it } from "vitest";
import {
  applyGridNavigationKey,
  computeSelectionBounds,
  type GridSelectionState,
  selectAllCells,
  selectRowRange,
} from "./grid-selection";

describe("grid-selection", () => {
  it("moves single cell with arrow keys and initializes at (0,0) when empty", () => {
    const start = applyGridNavigationKey(
      { anchor: null, focus: null },
      { key: "ArrowDown", shiftKey: false, ctrlOrMeta: false },
      10,
      4
    );
    expect(start.handled).toBe(true);
    expect(start.next).toEqual({
      anchor: { row: 0, col: 0 },
      focus: { row: 0, col: 0 },
    });

    const stepRight = applyGridNavigationKey(
      start.next,
      { key: "ArrowRight", shiftKey: false, ctrlOrMeta: false },
      10,
      4
    );
    expect(stepRight.next).toEqual({
      anchor: { row: 0, col: 1 },
      focus: { row: 0, col: 1 },
    });

    // Clamps at bounds
    const clampUp = applyGridNavigationKey(
      stepRight.next,
      { key: "ArrowUp", shiftKey: false, ctrlOrMeta: false },
      10,
      4
    );
    expect(clampUp.next.focus).toEqual({ row: 0, col: 1 });
  });

  it("extends range while keeping anchor fixed on Shift+Arrow in all directions", () => {
    let state: GridSelectionState = {
      anchor: { row: 2, col: 1 },
      focus: { row: 2, col: 1 },
    };

    state = applyGridNavigationKey(
      state,
      { key: "ArrowDown", shiftKey: true, ctrlOrMeta: false },
      10,
      5
    ).next;
    expect(state).toEqual({
      anchor: { row: 2, col: 1 },
      focus: { row: 3, col: 1 },
    });

    state = applyGridNavigationKey(
      state,
      { key: "ArrowRight", shiftKey: true, ctrlOrMeta: false },
      10,
      5
    ).next;
    expect(state).toEqual({
      anchor: { row: 2, col: 1 },
      focus: { row: 3, col: 2 },
    });

    // Reverse past anchor still preserves anchor
    state = applyGridNavigationKey(
      state,
      { key: "ArrowLeft", shiftKey: true, ctrlOrMeta: false },
      10,
      5
    ).next;
    state = applyGridNavigationKey(
      state,
      { key: "ArrowLeft", shiftKey: true, ctrlOrMeta: false },
      10,
      5
    ).next;
    state = applyGridNavigationKey(
      state,
      { key: "ArrowUp", shiftKey: true, ctrlOrMeta: false },
      10,
      5
    ).next;
    state = applyGridNavigationKey(
      state,
      { key: "ArrowUp", shiftKey: true, ctrlOrMeta: false },
      10,
      5
    ).next;
    expect(computeSelectionBounds(state.anchor, state.focus)).toEqual({
      minRow: 1,
      maxRow: 2,
      minCol: 0,
      maxCol: 1,
    });
  });

  it("jumps to row/column ends with Ctrl+Arrow and extends to end with Ctrl+Shift+Arrow", () => {
    const start = { anchor: { row: 3, col: 2 }, focus: { row: 3, col: 2 } };

    // Ctrl+Arrow moves both anchor and focus to edge
    const jumped = applyGridNavigationKey(
      start,
      { key: "ArrowRight", shiftKey: false, ctrlOrMeta: true },
      100,
      6
    );
    expect(jumped.next).toEqual({
      anchor: { row: 3, col: 5 },
      focus: { row: 3, col: 5 },
    });

    // Ctrl+Shift+ArrowRight selects to end of row
    const shiftEndRow = applyGridNavigationKey(
      start,
      { key: "ArrowRight", shiftKey: true, ctrlOrMeta: true },
      100,
      6
    );
    expect(shiftEndRow.next).toEqual({
      anchor: { row: 3, col: 2 },
      focus: { row: 3, col: 5 },
    });

    // Chain Ctrl+Shift+ArrowDown to select block down to bottom-right
    const shiftEndCol = applyGridNavigationKey(
      shiftEndRow.next,
      { key: "ArrowDown", shiftKey: true, ctrlOrMeta: true },
      100,
      6
    );
    expect(computeSelectionBounds(shiftEndCol.next.anchor, shiftEndCol.next.focus)).toEqual({
      minRow: 3,
      maxRow: 99,
      minCol: 2,
      maxCol: 5,
    });
  });

  it("selects entire result set on Ctrl+A and clears on Escape", () => {
    const all = applyGridNavigationKey(
      { anchor: null, focus: null },
      { key: "a", shiftKey: false, ctrlOrMeta: true },
      250,
      8
    );
    expect(all.handled).toBe(true);
    expect(all.scrollToCell).toBeNull();
    expect(all.next).toEqual({
      anchor: { row: 0, col: 0 },
      focus: { row: 249, col: 7 },
    });

    const cleared = applyGridNavigationKey(
      all.next,
      { key: "Escape", shiftKey: false, ctrlOrMeta: false },
      250,
      8
    );
    expect(cleared.handled).toBe(true);
    expect(cleared.next).toEqual({ anchor: null, focus: null });

    expect(selectAllCells(0, 4)).toEqual({ anchor: null, focus: null });
  });

  it("supports Home, End, Ctrl+Home, Ctrl+End, PageUp, PageDown, ignores Tab, and supports row selection", () => {
    const mid = { anchor: { row: 5, col: 2 }, focus: { row: 5, col: 2 } };

    expect(
      applyGridNavigationKey(
        mid,
        { key: "Home", shiftKey: true, ctrlOrMeta: false },
        50,
        4
      ).next
    ).toEqual({
      anchor: { row: 5, col: 2 },
      focus: { row: 5, col: 0 },
    });

    expect(
      applyGridNavigationKey(
        mid,
        { key: "End", shiftKey: true, ctrlOrMeta: true },
        50,
        4
      ).next
    ).toEqual({
      anchor: { row: 5, col: 2 },
      focus: { row: 49, col: 3 },
    });

    expect(
      applyGridNavigationKey(
        mid,
        { key: "PageDown", shiftKey: true, ctrlOrMeta: false },
        50,
        4,
        15
      ).next
    ).toEqual({
      anchor: { row: 5, col: 2 },
      focus: { row: 20, col: 2 },
    });

    expect(
      applyGridNavigationKey(
        mid,
        { key: "PageUp", shiftKey: false, ctrlOrMeta: false },
        50,
        4,
        15
      ).next
    ).toEqual({
      anchor: { row: 0, col: 2 },
      focus: { row: 0, col: 2 },
    });

    const endOfRow = { anchor: { row: 0, col: 3 }, focus: { row: 0, col: 3 } };
    expect(
      applyGridNavigationKey(
        endOfRow,
        { key: "Tab", shiftKey: false, ctrlOrMeta: false },
        50,
        4
      ).handled
    ).toBe(false);

    const singleRow = selectRowRange(2, 4, false, null);
    expect(singleRow).toEqual({
      anchor: { row: 2, col: 0 },
      focus: { row: 2, col: 3 },
    });
    const multiRow = selectRowRange(5, 4, true, singleRow.anchor);
    expect(multiRow).toEqual({
      anchor: { row: 2, col: 0 },
      focus: { row: 5, col: 3 },
    });
  });
});
