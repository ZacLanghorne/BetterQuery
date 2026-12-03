export type EditorPane = "left" | "right";

export interface SplitTabState {
  splitEnabled: boolean;
  activePane: EditorPane;
  leftTabId: string;
  rightTabId: string | null;
  paneByTabId: Record<string, EditorPane>;
}

export interface ReconciledSplitResult {
  activeTabId: string;
  split: SplitTabState;
}

export function createInitialSplitState(activeTabId = ""): SplitTabState {
  return {
    splitEnabled: false,
    activePane: "left",
    leftTabId: activeTabId,
    rightTabId: null,
    paneByTabId: activeTabId ? { [activeTabId]: "left" } : {},
  };
}

export function getTabPane(
  split: Pick<SplitTabState, "splitEnabled" | "paneByTabId">,
  tabId: string,
): EditorPane {
  if (!split.splitEnabled) return "left";
  return split.paneByTabId[tabId] === "right" ? "right" : "left";
}

export function getPaneTabs<T extends { id: string }>(
  tabs: readonly T[],
  split: Pick<SplitTabState, "splitEnabled" | "paneByTabId">,
  pane: EditorPane,
): T[] {
  if (!split.splitEnabled) {
    return pane === "left" ? [...tabs] : [];
  }
  return tabs.filter((tab) => getTabPane(split, tab.id) === pane);
}

export function getActiveTabIdForSplit(split: SplitTabState): string {
  if (split.splitEnabled && split.activePane === "right" && split.rightTabId) {
    return split.rightTabId;
  }
  return split.leftTabId;
}

export function normalizeSplitState(
  tabIds: readonly string[],
  activeTabId: string,
  split: SplitTabState,
): ReconciledSplitResult {
  if (tabIds.length === 0) {
    return {
      activeTabId: "",
      split: {
        splitEnabled: false,
        activePane: "left",
        leftTabId: "",
        rightTabId: null,
        paneByTabId: {},
      },
    };
  }

  const validSet = new Set(tabIds);

  if (!split.splitEnabled) {
    const resolvedActive = validSet.has(activeTabId) ? activeTabId : tabIds[0];
    const paneByTabId: Record<string, EditorPane> = {};
    for (const id of tabIds) {
      paneByTabId[id] = "left";
    }
    return {
      activeTabId: resolvedActive,
      split: {
        splitEnabled: false,
        activePane: "left",
        leftTabId: resolvedActive,
        rightTabId: null,
        paneByTabId,
      },
    };
  }

  const leftIds: string[] = [];
  const rightIds: string[] = [];
  const nextPaneByTabId: Record<string, EditorPane> = {};

  for (const id of tabIds) {
    const pane: EditorPane = split.paneByTabId[id] === "right" ? "right" : "left";
    nextPaneByTabId[id] = pane;
    if (pane === "right") {
      rightIds.push(id);
    } else {
      leftIds.push(id);
    }
  }

  if (leftIds.length === 0 || rightIds.length === 0) {
    const preferred =
      (split.activePane === "right" ? split.rightTabId : split.leftTabId) ??
      activeTabId;
    const resolvedActive = validSet.has(preferred)
      ? preferred
      : validSet.has(activeTabId)
        ? activeTabId
        : tabIds[0];
    const collapsedMap: Record<string, EditorPane> = {};
    for (const id of tabIds) {
      collapsedMap[id] = "left";
    }
    return {
      activeTabId: resolvedActive,
      split: {
        splitEnabled: false,
        activePane: "left",
        leftTabId: resolvedActive,
        rightTabId: null,
        paneByTabId: collapsedMap,
      },
    };
  }

  const leftSet = new Set(leftIds);
  const rightSet = new Set(rightIds);

  const leftTabId = leftSet.has(split.leftTabId)
    ? split.leftTabId
    : leftSet.has(activeTabId)
      ? activeTabId
      : leftIds[0];
  const rightTabId =
    split.rightTabId && rightSet.has(split.rightTabId)
      ? split.rightTabId
      : rightSet.has(activeTabId)
        ? activeTabId
        : rightIds[0];

  const activePane: EditorPane =
    split.activePane === "right" ? "right" : "left";
  const resolvedActive = activePane === "right" ? rightTabId : leftTabId;

  return {
    activeTabId: resolvedActive,
    split: {
      splitEnabled: true,
      activePane,
      leftTabId,
      rightTabId,
      paneByTabId: nextPaneByTabId,
    },
  };
}

export function reconcileNewTab(
  tabIds: readonly string[],
  newTabId: string,
  split: SplitTabState,
  targetPane?: EditorPane,
): ReconciledSplitResult {
  const pane: EditorPane = split.splitEnabled
    ? (targetPane ?? split.activePane)
    : (targetPane ?? "left");

  return normalizeSplitState(tabIds, newTabId, {
    ...split,
    splitEnabled: split.splitEnabled || pane === "right",
    activePane: pane,
    leftTabId: pane === "left" ? newTabId : split.leftTabId,
    rightTabId: pane === "right" ? newTabId : split.rightTabId,
    paneByTabId: {
      ...split.paneByTabId,
      [newTabId]: pane,
    },
  });
}

export function reconcileSelectTab(
  tabIds: readonly string[],
  tabId: string,
  split: SplitTabState,
): ReconciledSplitResult {
  const pane = getTabPane(split, tabId);
  return normalizeSplitState(tabIds, tabId, {
    ...split,
    activePane: pane,
    leftTabId: pane === "left" ? tabId : split.leftTabId,
    rightTabId: pane === "right" ? tabId : split.rightTabId,
  });
}

export function reconcileFocusPane(
  tabIds: readonly string[],
  pane: EditorPane,
  split: SplitTabState,
): ReconciledSplitResult {
  if (!split.splitEnabled) {
    return normalizeSplitState(tabIds, split.leftTabId, split);
  }
  const activeTabId =
    pane === "right" && split.rightTabId ? split.rightTabId : split.leftTabId;
  return normalizeSplitState(tabIds, activeTabId, {
    ...split,
    activePane: pane,
  });
}

export function reconcileSplitToPane(
  tabIds: readonly string[],
  tabId: string,
  targetPane: EditorPane,
  split: SplitTabState,
): ReconciledSplitResult {
  if (!tabIds.includes(tabId)) {
    return normalizeSplitState(tabIds, getActiveTabIdForSplit(split), split);
  }

  const nextPaneByTabId: Record<string, EditorPane> = { ...split.paneByTabId };
  for (const id of tabIds) {
    if (!nextPaneByTabId[id]) {
      nextPaneByTabId[id] = "left";
    }
  }
  nextPaneByTabId[tabId] = targetPane;

  return normalizeSplitState(tabIds, tabId, {
    splitEnabled: true,
    activePane: targetPane,
    leftTabId: targetPane === "left" ? tabId : split.leftTabId,
    rightTabId: targetPane === "right" ? tabId : split.rightTabId,
    paneByTabId: nextPaneByTabId,
  });
}

export function reconcileCloseSplit(
  tabIds: readonly string[],
  split: SplitTabState,
  keepPane?: EditorPane,
): ReconciledSplitResult {
  const preferredPane = keepPane ?? split.activePane;
  const preferredTabId =
    preferredPane === "right" && split.rightTabId
      ? split.rightTabId
      : split.leftTabId;

  const paneByTabId: Record<string, EditorPane> = {};
  for (const id of tabIds) {
    paneByTabId[id] = "left";
  }

  return normalizeSplitState(tabIds, preferredTabId, {
    splitEnabled: false,
    activePane: "left",
    leftTabId: preferredTabId,
    rightTabId: null,
    paneByTabId,
  });
}
