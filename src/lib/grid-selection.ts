export interface CellCoord {
  row: number;
  col: number;
}

export interface GridSelectionState {
  anchor: CellCoord | null;
  focus: CellCoord | null;
}

export interface SelectionBounds {
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
}

export interface GridKeyInput {
  key: string;
  shiftKey: boolean;
  ctrlOrMeta: boolean;
}

export interface GridKeyOutcome {
  handled: boolean;
  next: GridSelectionState;
  scrollToCell: CellCoord | null;
}

function clampCoord(
  coord: CellCoord,
  rowCount: number,
  colCount: number
): CellCoord {
  return {
    row: Math.max(0, Math.min(rowCount - 1, coord.row)),
    col: Math.max(0, Math.min(colCount - 1, coord.col)),
  };
}

export function computeSelectionBounds(
  anchor: CellCoord | null,
  focus: CellCoord | null
): SelectionBounds | null {
  if (!anchor || !focus) return null;
  return {
    minRow: Math.min(anchor.row, focus.row),
    maxRow: Math.max(anchor.row, focus.row),
    minCol: Math.min(anchor.col, focus.col),
    maxCol: Math.max(anchor.col, focus.col),
  };
}

export function selectAllCells(
  rowCount: number,
  colCount: number
): GridSelectionState {
  if (rowCount <= 0 || colCount <= 0) {
    return { anchor: null, focus: null };
  }
  return {
    anchor: { row: 0, col: 0 },
    focus: { row: rowCount - 1, col: colCount - 1 },
  };
}

export function selectRowRange(
  rowIndex: number,
  colCount: number,
  shiftKey: boolean,
  currentAnchor: CellCoord | null
): GridSelectionState {
  if (colCount <= 0 || rowIndex < 0) {
    return { anchor: null, focus: null };
  }
  if (shiftKey && currentAnchor) {
    return {
      anchor: { row: currentAnchor.row, col: 0 },
      focus: { row: rowIndex, col: colCount - 1 },
    };
  }
  return {
    anchor: { row: rowIndex, col: 0 },
    focus: { row: rowIndex, col: colCount - 1 },
  };
}

/**
 * Pure state transition for spreadsheet-style keyboard navigation and selection
 * (`Shift+Arrow`, `Ctrl+Shift+Arrow`, `Ctrl+A`, `Home`/`End`, `PageUp`/`PageDown`, `Escape`).
 * Note: `Tab` is reserved by VirtualDataGrid to toggle Record View.
 */
export function applyGridNavigationKey(
  state: GridSelectionState,
  input: GridKeyInput,
  rowCount: number,
  colCount: number,
  pageSize = 20
): GridKeyOutcome {
  if (rowCount <= 0 || colCount <= 0) {
    return { handled: false, next: state, scrollToCell: null };
  }

  const lower = input.key.toLowerCase();

  if (input.ctrlOrMeta && lower === "a") {
    return {
      handled: true,
      next: selectAllCells(rowCount, colCount),
      scrollToCell: null,
    };
  }

  if (input.key === "Escape") {
    if (state.anchor || state.focus) {
      return {
        handled: true,
        next: { anchor: null, focus: null },
        scrollToCell: null,
      };
    }
    return { handled: false, next: state, scrollToCell: null };
  }

  const maxRow = rowCount - 1;
  const maxCol = colCount - 1;
  const baseFocus = state.focus
    ? clampCoord(state.focus, rowCount, colCount)
    : null;
  const baseAnchor = state.anchor
    ? clampCoord(state.anchor, rowCount, colCount)
    : null;

  const moveWithOptionalShift = (
    nextFocus: CellCoord
  ): GridKeyOutcome => {
    const clampedFocus = clampCoord(nextFocus, rowCount, colCount);
    const nextAnchor = input.shiftKey
      ? (baseAnchor ?? baseFocus ?? clampedFocus)
      : clampedFocus;
    return {
      handled: true,
      next: { anchor: nextAnchor, focus: clampedFocus },
      scrollToCell: clampedFocus,
    };
  };

  if (
    input.key === "ArrowUp" ||
    input.key === "ArrowDown" ||
    input.key === "ArrowLeft" ||
    input.key === "ArrowRight"
  ) {
    if (!baseFocus) {
      const origin = { row: 0, col: 0 };
      return {
        handled: true,
        next: { anchor: origin, focus: origin },
        scrollToCell: origin,
      };
    }

    let nextFocus: CellCoord;
    if (input.key === "ArrowUp") {
      nextFocus = {
        row: input.ctrlOrMeta ? 0 : baseFocus.row - 1,
        col: baseFocus.col,
      };
    } else if (input.key === "ArrowDown") {
      nextFocus = {
        row: input.ctrlOrMeta ? maxRow : baseFocus.row + 1,
        col: baseFocus.col,
      };
    } else if (input.key === "ArrowLeft") {
      nextFocus = {
        row: baseFocus.row,
        col: input.ctrlOrMeta ? 0 : baseFocus.col - 1,
      };
    } else {
      nextFocus = {
        row: baseFocus.row,
        col: input.ctrlOrMeta ? maxCol : baseFocus.col + 1,
      };
    }

    return moveWithOptionalShift(nextFocus);
  }

  if (input.key === "Home" || input.key === "End") {
    const cur = baseFocus ?? { row: 0, col: 0 };
    const nextFocus: CellCoord =
      input.key === "Home"
        ? { row: input.ctrlOrMeta ? 0 : cur.row, col: 0 }
        : { row: input.ctrlOrMeta ? maxRow : cur.row, col: maxCol };
    return moveWithOptionalShift(nextFocus);
  }

  if (input.key === "PageUp" || input.key === "PageDown") {
    const cur = baseFocus ?? { row: 0, col: 0 };
    const delta = input.key === "PageUp" ? -pageSize : pageSize;
    return moveWithOptionalShift({ row: cur.row + delta, col: cur.col });
  }

  return { handled: false, next: state, scrollToCell: null };
}
