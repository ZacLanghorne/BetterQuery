import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { create } from "zustand";
import {
  buildBigQueryChatPrompt,
  buildChatModelPickerState,
  type CopilotEditTarget,
  type CopilotSqlProposal,
  extractSqlProposals,
} from "../lib/copilot-chat-parser";
import { extractPrefetchableTables } from "../lib/bq-sql-context";
import {
  getStatementAtOffset,
  splitBigQueryStatements,
} from "../lib/bq-statement-splitter";
import { normalizeIpcError, tauriApi } from "../lib/tauri-api";
import type {
  CopilotInstallStatusEvent,
  CopilotModelInfo,
  CopilotProgressEvent,
  CopilotQuotaPayload,
  CopilotServerStatusEvent,
  CopilotSignInInitiateResult,
  CopilotStatusPayload,
  DryRunResponse,
} from "../types/ipc";
import { useAuthStore } from "./useAuthStore";
import { useSettingsStore } from "./useSettingsStore";
import { useWorkspaceStore } from "./useWorkspaceStore";

const CHAT_WIDTH_KEY = "betterquery:copilot-chat-width";

function readInitialChatWidth(): number {
  if (typeof window === "undefined") return 380;
  const raw = window.localStorage.getItem(CHAT_WIDTH_KEY);
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(parsed) ? Math.max(300, Math.min(560, parsed)) : 380;
}

export interface CopilotTableRef {
  projectId: string;
  datasetId: string;
  resourceName: string;
  resourceType?: string;
}

export interface CopilotProposalDryRun {
  status: "idle" | "running" | "done" | "error";
  result: DryRunResponse | null;
  error: string | null;
}

export interface CopilotChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  streaming?: boolean;
  contextBadges?: string[];
  modelName?: string | null;
  creditsUsed?: number | null;
  billingMultiplier?: number | null;
  proposals: CopilotSqlProposal[];
  dryRunByProposalId: Record<string, CopilotProposalDryRun>;
}

export interface CopilotChatThread {
  conversationId: string | null;
  messages: CopilotChatMessage[];
  pinnedTables: CopilotTableRef[];
  excludedAutoTables: string[];
  includeScript: boolean;
  includeError: boolean;
  sending: boolean;
  error: string | null;
  activeAssistantMessageId: string | null;
}

export interface CopilotPendingDiff {
  tabId: string;
  messageId: string;
  proposalId: string;
  originalSql: string;
  proposedSql: string;
  target: CopilotEditTarget;
  targetLineRange?: [number, number] | null;
  destructiveWarning?: string | null;
  addedLines: number;
  removedLines: number;
  dryRun: CopilotProposalDryRun;
}

function emptyThread(): CopilotChatThread {
  return {
    conversationId: null,
    messages: [],
    pinnedTables: [],
    excludedAutoTables: [],
    includeScript: true,
    includeError: true,
    sending: false,
    error: null,
    activeAssistantMessageId: null,
  };
}

function tableKey(t: CopilotTableRef): string {
  return `${t.projectId}.${t.datasetId}.${t.resourceName}`;
}

export interface SendChatOptions {
  overridePrompt?: string;
  displayText?: string;
  overrideError?: string | null;
  selectionOnly?: boolean;
  forceIncludeError?: boolean;
}

interface CopilotStoreState {
  status: CopilotStatusPayload | null;
  statusLoading: boolean;
  installing: boolean;
  installMessage: string | null;
  pendingDeviceAuth: CopilotSignInInitiateResult | null;
  initiatingSignIn: boolean;
  confirmingSignIn: boolean;
  signingOut: boolean;
  authError: string | null;
  models: CopilotModelInfo[];
  modelsLoading: boolean;
  quota: CopilotQuotaPayload | null;
  quotaLoading: boolean;

  chatOpen: boolean;
  chatWidth: number;
  inlinePaused: boolean;
  inlineStatusMessage: string | null;
  threadsByTabId: Record<string, CopilotChatThread>;
  pendingDiff: CopilotPendingDiff | null;

  initCopilotListeners: () => Promise<() => void>;
  refreshStatus: () => Promise<CopilotStatusPayload | null>;
  installEngine: () => Promise<boolean>;
  initiateSignIn: () => Promise<CopilotSignInInitiateResult | null>;
  confirmSignIn: () => Promise<boolean>;
  signOut: () => Promise<void>;
  loadModels: () => Promise<CopilotModelInfo[]>;
  loadQuota: () => Promise<CopilotQuotaPayload | null>;
  stopEngine: () => Promise<void>;

  toggleChat: (force?: boolean) => void;
  setChatWidth: (width: number) => void;
  toggleInlinePaused: () => void;
  setInlineStatusMessage: (message: string | null) => void;

  setThreadIncludeScript: (tabId: string, include: boolean) => void;
  setThreadIncludeError: (tabId: string, include: boolean) => void;
  toggleAutoTableExcluded: (tabId: string, fqn: string) => void;
  pinTableToThread: (tabId: string, table: CopilotTableRef) => void;
  unpinTableFromThread: (tabId: string, fqn: string) => void;

  sendChatMessage: (
    tabId: string,
    prompt: string,
    options?: SendChatOptions
  ) => Promise<void>;
  askCopilotPreset: (
    tabId: string,
    prompt: string,
    options?: SendChatOptions
  ) => Promise<void>;
  cancelChat: (tabId: string) => Promise<void>;
  resetChat: (tabId: string) => Promise<void>;

  openDiffPreview: (
    tabId: string,
    messageId: string,
    proposal: CopilotSqlProposal,
    dryRun?: CopilotProposalDryRun
  ) => void;
  closeDiffPreview: () => void;
  acceptProposal: (tabId: string, messageId: string, proposalId: string) => void;
  declineProposal: (tabId: string, messageId: string, proposalId: string) => void;
  dryRunProposal: (
    tabId: string,
    messageId: string,
    proposalId: string
  ) => Promise<void>;
}

function makeMsgId(): string {
  return `cp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export const useCopilotStore = create<CopilotStoreState>((set, get) => ({
  status: null,
  statusLoading: false,
  installing: false,
  installMessage: null,
  pendingDeviceAuth: null,
  initiatingSignIn: false,
  confirmingSignIn: false,
  signingOut: false,
  authError: null,
  models: [],
  modelsLoading: false,
  quota: null,
  quotaLoading: false,

  chatOpen: false,
  chatWidth: readInitialChatWidth(),
  inlinePaused: false,
  inlineStatusMessage: null,
  threadsByTabId: {},
  pendingDiff: null,

  initCopilotListeners: async () => {
    const unlisteners: UnlistenFn[] = [];

    unlisteners.push(
      await listen<CopilotInstallStatusEvent>("copilot://install-status", (e) => {
        set({
          installing: e.payload.phase === "installing",
          installMessage: e.payload.message,
        });
      })
    );

    unlisteners.push(
      await listen<CopilotServerStatusEvent>("copilot://status", (e) => {
        const lower = e.payload.status.toLowerCase();
        const msg = e.payload.message?.trim() || null;
        if (lower === "stopped") {
          set((prev) => ({
            status: prev.status
              ? {
                  ...prev.status,
                  running: false,
                  error: msg ?? prev.status.error,
                }
              : prev.status,
          }));
        } else if (lower === "inactive" || lower === "warning" || lower === "error") {
          if (msg) {
            set({ inlineStatusMessage: msg });
          }
        } else if (lower === "normal") {
          set({ inlineStatusMessage: null });
        }
      })
    );

    unlisteners.push(
      await listen<CopilotProgressEvent>("copilot://chat-progress", (e) => {
        const { conversationId, fullText, kind, error } = e.payload;
        set((prev) => {
          const nextThreads = { ...prev.threadsByTabId };
          for (const [tabId, thread] of Object.entries(nextThreads)) {
            if (!thread.sending || !thread.activeAssistantMessageId) continue;
            if (
              thread.conversationId &&
              conversationId &&
              !conversationId.startsWith("pending-") &&
              thread.conversationId !== conversationId
            ) {
              continue;
            }
            const nextMsgs = thread.messages.map((m) =>
              m.id === thread.activeAssistantMessageId
                ? {
                    ...m,
                    content: fullText || m.content,
                    streaming: kind !== "end",
                  }
                : m
            );
            nextThreads[tabId] = {
              ...thread,
              conversationId:
                conversationId && !conversationId.startsWith("pending-")
                  ? conversationId
                  : thread.conversationId,
              messages: nextMsgs,
              error: error ?? thread.error,
            };
            break;
          }
          return { threadsByTabId: nextThreads };
        });
      })
    );

    unlisteners.push(
      await listen<CopilotQuotaPayload>("copilot://quota", (e) => {
        set({ quota: e.payload, quotaLoading: false });
      })
    );

    void get().refreshStatus();

    return () => {
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  },

  refreshStatus: async () => {
    set({ statusLoading: true });
    try {
      const status = await tauriApi.copilotStatus();
      set({ status, statusLoading: false });
      if (status.authStatus === "OK" && !get().quota) {
        void get().loadQuota();
      }
      return status;
    } catch {
      set({ statusLoading: false });
      return null;
    }
  },

  installEngine: async () => {
    set({ installing: true, installMessage: "Starting installation...", authError: null });
    try {
      const status = await tauriApi.copilotInstallEngine();
      set({
        status,
        installing: false,
        installMessage: "Copilot language server installed.",
      });
      return true;
    } catch (err) {
      const msg = normalizeIpcError(err).message;
      set({
        installing: false,
        installMessage: msg,
        authError: msg,
      });
      return false;
    }
  },

  initiateSignIn: async () => {
    if (get().initiatingSignIn) return null;
    set({ initiatingSignIn: true, authError: null });
    try {
      const res = await tauriApi.copilotSignInInitiate();
      if (res.status === "AlreadySignedIn" || res.status === "OK") {
        set({ pendingDeviceAuth: null, initiatingSignIn: false });
        await get().refreshStatus();
        void get().loadModels();
        void get().loadQuota();
      } else {
        set({ pendingDeviceAuth: res, initiatingSignIn: false });
      }
      return res;
    } catch (err) {
      const msg = normalizeIpcError(err).message;
      set({ initiatingSignIn: false, authError: msg });
      return null;
    }
  },

  confirmSignIn: async () => {
    const code = get().pendingDeviceAuth?.userCode;
    if (!code) return false;
    set({ confirmingSignIn: true, authError: null });
    try {
      const status = await tauriApi.copilotSignInConfirm(code);
      const ok = status.authStatus === "OK";
      set({
        status,
        confirmingSignIn: false,
        pendingDeviceAuth: ok ? null : get().pendingDeviceAuth,
        authError: ok
          ? null
          : "Authorization not yet confirmed. Complete authorization in GitHub, then click Confirm again.",
      });
      if (ok) {
        void get().loadModels();
        void get().loadQuota();
      }
      return ok;
    } catch (err) {
      set({
        confirmingSignIn: false,
        authError: normalizeIpcError(err).message,
      });
      return false;
    }
  },

  signOut: async () => {
    if (get().signingOut) return;
    set({ signingOut: true, authError: null });
    try {
      const status = await tauriApi.copilotSignOut();
      set({
        status,
        pendingDeviceAuth: null,
        models: [],
        quota: null,
        signingOut: false,
      });
    } catch (err) {
      set({
        signingOut: false,
        authError: normalizeIpcError(err).message,
      });
    }
  },

  loadModels: async () => {
    set({ modelsLoading: true });
    try {
      const models = await tauriApi.copilotListModels();
      set({ models, modelsLoading: false });
      return models;
    } catch {
      set({ modelsLoading: false });
      return [];
    }
  },

  loadQuota: async () => {
    set({ quotaLoading: true });
    try {
      const quota = await tauriApi.copilotQuota();
      set({ quota, quotaLoading: false });
      return quota;
    } catch {
      set({ quotaLoading: false });
      return null;
    }
  },

  stopEngine: async () => {
    await tauriApi.copilotStop().catch(() => {});
    await get().refreshStatus();
  },

  toggleChat: (force) => {
    set((prev) => {
      const nextOpen = typeof force === "boolean" ? force : !prev.chatOpen;
      return { chatOpen: nextOpen };
    });
  },

  setChatWidth: (width) => {
    const clamped = Math.max(300, Math.min(560, Math.round(width)));
    if (typeof window !== "undefined") {
      window.localStorage.setItem(CHAT_WIDTH_KEY, String(clamped));
    }
    set({ chatWidth: clamped });
  },

  toggleInlinePaused: () => {
    set((prev) => ({ inlinePaused: !prev.inlinePaused }));
  },

  setInlineStatusMessage: (message) => {
    set({ inlineStatusMessage: message });
  },

  setThreadIncludeScript: (tabId, include) => {
    set((prev) => {
      const cur = prev.threadsByTabId[tabId] ?? emptyThread();
      return {
        threadsByTabId: {
          ...prev.threadsByTabId,
          [tabId]: { ...cur, includeScript: include },
        },
      };
    });
  },

  setThreadIncludeError: (tabId, include) => {
    set((prev) => {
      const cur = prev.threadsByTabId[tabId] ?? emptyThread();
      return {
        threadsByTabId: {
          ...prev.threadsByTabId,
          [tabId]: { ...cur, includeError: include },
        },
      };
    });
  },

  toggleAutoTableExcluded: (tabId, fqn) => {
    set((prev) => {
      const cur = prev.threadsByTabId[tabId] ?? emptyThread();
      const exists = cur.excludedAutoTables.includes(fqn);
      return {
        threadsByTabId: {
          ...prev.threadsByTabId,
          [tabId]: {
            ...cur,
            excludedAutoTables: exists
              ? cur.excludedAutoTables.filter((x) => x !== fqn)
              : [...cur.excludedAutoTables, fqn],
          },
        },
      };
    });
  },

  pinTableToThread: (tabId, table) => {
    const fqn = tableKey(table);
    set((prev) => {
      const cur = prev.threadsByTabId[tabId] ?? emptyThread();
      const already = cur.pinnedTables.some((t) => tableKey(t) === fqn);
      return {
        threadsByTabId: {
          ...prev.threadsByTabId,
          [tabId]: {
            ...cur,
            excludedAutoTables: cur.excludedAutoTables.filter((x) => x !== fqn),
            pinnedTables: already
              ? cur.pinnedTables
              : [...cur.pinnedTables, table],
          },
        },
      };
    });
  },

  unpinTableFromThread: (tabId, fqn) => {
    set((prev) => {
      const cur = prev.threadsByTabId[tabId] ?? emptyThread();
      return {
        threadsByTabId: {
          ...prev.threadsByTabId,
          [tabId]: {
            ...cur,
            pinnedTables: cur.pinnedTables.filter((t) => tableKey(t) !== fqn),
          },
        },
      };
    });
  },

  sendChatMessage: async (tabId, promptText, options) => {
    const cleanPrompt = promptText.trim();
    if (!cleanPrompt) return;

    const workspace = useWorkspaceStore.getState();
    const settings = useSettingsStore.getState().settings;
    const defaultProj = useAuthStore.getState().profile?.billingProjectId;
    const tab = workspace.tabs.find((t) => t.id === tabId);
    if (!tab) return;

    const existing = get().threadsByTabId[tabId] ?? emptyThread();
    if (existing.sending) return;

    const effectiveSelection = options?.selectionOnly
      ? tab.selectionSql
      : tab.selectionSql.trim()
        ? tab.selectionSql
        : null;

    const activeError =
      options?.overrideError !== undefined
        ? options.overrideError
        : tab.runError ??
          tab.dryRunError ??
          (tab.dryRun && !tab.dryRun.valid
            ? tab.dryRun.diagnostics.map((d) => d.message).join("\n")
            : null);

    const includeError =
      options?.forceIncludeError || (existing.includeError && Boolean(activeError));

    // Resolve metadata-only schema context for auto-detected + pinned tables
    let schemaDdl = "";
    const contextBadges: string[] = [];
    if (existing.includeScript && tab.sql.trim()) {
      contextBadges.push(tab.title);
    }
    if (effectiveSelection?.trim()) {
      contextBadges.push("Selection");
    }
    if (includeError && activeError?.trim()) {
      contextBadges.push("Error");
    }

    if (settings.copilotShareSchemaContext) {
      const autoTables = extractPrefetchableTables(tab.sql, defaultProj).filter(
        (t) => !existing.excludedAutoTables.includes(`${t.projectId}.${t.datasetId}.${t.tableName}`)
      );
      const tupleMap = new Map<string, [string, string, string]>();
      for (const t of autoTables) {
        const k = `${t.projectId}.${t.datasetId}.${t.tableName}`;
        tupleMap.set(k, [t.projectId, t.datasetId, t.tableName]);
      }
      for (const t of existing.pinnedTables) {
        const k = tableKey(t);
        tupleMap.set(k, [t.projectId, t.datasetId, t.resourceName]);
      }
      const tuples = Array.from(tupleMap.values());
      if (tuples.length > 0) {
        contextBadges.push(`${tuples.length} schema${tuples.length === 1 ? "" : "s"}`);
        schemaDdl = await tauriApi
          .copilotBuildSchemaContext({
            tables: tuples,
            includeViewDefinitions: settings.copilotIncludeViewDefinitions,
          })
          .catch(() => "");
      }
    }

    const tabStatements = splitBigQueryStatements(tab.sql);
    const activeStatement = getStatementAtOffset(tab.sql, tab.cursorOffset);

    const fullPrompt = buildBigQueryChatPrompt({
      userPrompt: options?.overridePrompt ?? cleanPrompt,
      tabTitle: tab.title,
      sql: tab.sql,
      includeScript: existing.includeScript,
      selection: effectiveSelection,
      activeStatement,
      statementCount: tabStatements.length,
      activeError,
      includeError,
      schemaContextDdl: schemaDdl,
    });

    const userMsgId = makeMsgId();
    const assistantMsgId = makeMsgId();

    const userMessage: CopilotChatMessage = {
      id: userMsgId,
      role: "user",
      content: options?.displayText ?? cleanPrompt,
      createdAt: Date.now(),
      contextBadges,
      proposals: [],
      dryRunByProposalId: {},
    };

    const assistantPlaceholder: CopilotChatMessage = {
      id: assistantMsgId,
      role: "assistant",
      content: "",
      createdAt: Date.now(),
      streaming: true,
      proposals: [],
      dryRunByProposalId: {},
    };

    const baselineScript = tab.sql;
    const baselineSelection = effectiveSelection;
    const baselineActiveStatement = activeStatement;

    set((prev) => {
      const latest = prev.threadsByTabId[tabId] ?? emptyThread();
      return {
        threadsByTabId: {
          ...prev.threadsByTabId,
          [tabId]: {
            ...latest,
            sending: true,
            error: null,
            activeAssistantMessageId: assistantMsgId,
            messages: [...latest.messages, userMessage, assistantPlaceholder],
          },
        },
      };
    });

    try {
      const pickerState = buildChatModelPickerState(get().models);
      const explicitPref =
        settings.copilotChatModel?.trim() &&
        settings.copilotChatModel.trim().toLowerCase() !== "auto"
          ? settings.copilotChatModel.trim()
          : null;
      const resolvedModelId = explicitPref ?? pickerState.defaultModelId;

      const res = await tauriApi.copilotChatSend({
        tabId,
        conversationId: existing.conversationId,
        prompt: fullPrompt,
        modelId: resolvedModelId,
      });

      const usedModel = resolvedModelId
        ? get().models.find((m) => m.id === resolvedModelId)
        : undefined;
      const modelName = res.modelName ?? usedModel?.name ?? resolvedModelId ?? null;
      const billingMultiplier =
        res.billingMultiplier ?? usedModel?.billingMultiplier ?? null;
      const creditsUsed = res.creditsUsed ?? null;

      const finalText =
        res.reply.trim() ||
        get()
          .threadsByTabId[tabId]?.messages.find((m) => m.id === assistantMsgId)
          ?.content ||
        "(No response returned from Copilot.)";

      const proposals = extractSqlProposals(
        finalText,
        baselineScript,
        baselineSelection,
        assistantMsgId,
        baselineActiveStatement
      );

      set((prev) => {
        const cur = prev.threadsByTabId[tabId] ?? emptyThread();
        return {
          threadsByTabId: {
            ...prev.threadsByTabId,
            [tabId]: {
              ...cur,
              conversationId: res.conversationId || cur.conversationId,
              sending: false,
              activeAssistantMessageId: null,
              messages: cur.messages.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      content: finalText,
                      streaming: false,
                      modelName,
                      creditsUsed,
                      billingMultiplier,
                      proposals,
                    }
                  : m
              ),
            },
          },
        };
      });
    } catch (err) {
      const msg = normalizeIpcError(err).message;
      set((prev) => {
        const cur = prev.threadsByTabId[tabId] ?? emptyThread();
        return {
          threadsByTabId: {
            ...prev.threadsByTabId,
            [tabId]: {
              ...cur,
              sending: false,
              activeAssistantMessageId: null,
              error: msg,
              messages: cur.messages.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      content: m.content || `Error: ${msg}`,
                      streaming: false,
                    }
                  : m
              ),
            },
          },
        };
      });
    }
  },

  askCopilotPreset: async (tabId, prompt, options) => {
    set({ chatOpen: true });
    await get().sendChatMessage(tabId, prompt, options);
  },

  cancelChat: async (tabId) => {
    await tauriApi.copilotChatCancel(tabId).catch(() => {});
    set((prev) => {
      const cur = prev.threadsByTabId[tabId];
      if (!cur) return prev;
      return {
        threadsByTabId: {
          ...prev.threadsByTabId,
          [tabId]: {
            ...cur,
            sending: false,
            activeAssistantMessageId: null,
            messages: cur.messages.map((m) =>
              m.streaming ? { ...m, streaming: false } : m
            ),
          },
        },
      };
    });
  },

  resetChat: async (tabId) => {
    const cur = get().threadsByTabId[tabId];
    if (cur?.conversationId) {
      void tauriApi.copilotChatDestroy(cur.conversationId).catch(() => {});
    }
    set((prev) => ({
      pendingDiff:
        prev.pendingDiff?.tabId === tabId ? null : prev.pendingDiff,
      threadsByTabId: {
        ...prev.threadsByTabId,
        [tabId]: emptyThread(),
      },
    }));
  },

  openDiffPreview: (tabId, messageId, proposal, dryRun) => {
    set({
      pendingDiff: {
        tabId,
        messageId,
        proposalId: proposal.id,
        originalSql: proposal.originalSql,
        proposedSql: proposal.applySql,
        target: proposal.target,
        targetLineRange: proposal.targetLineRange ?? null,
        destructiveWarning: proposal.destructiveWarning ?? null,
        addedLines: proposal.diff.addedLines,
        removedLines: proposal.diff.removedLines,
        dryRun: dryRun ?? { status: "idle", result: null, error: null },
      },
    });
  },

  closeDiffPreview: () => set({ pendingDiff: null }),

  acceptProposal: (tabId, messageId, proposalId) => {
    const thread = get().threadsByTabId[tabId];
    const msg = thread?.messages.find((m) => m.id === messageId);
    const prop = msg?.proposals.find((p) => p.id === proposalId);
    if (!prop) return;

    window.dispatchEvent(
      new CustomEvent("betterquery:apply-sql-edit", {
        detail: {
          tabId,
          sql: prop.applySql,
          target: prop.target,
          replaceSpan: prop.replaceSpan ?? null,
          statementSql: prop.sql,
        },
      })
    );

    set((prev) => {
      const cur = prev.threadsByTabId[tabId];
      if (!cur) return prev;
      return {
        pendingDiff:
          prev.pendingDiff?.proposalId === proposalId ? null : prev.pendingDiff,
        threadsByTabId: {
          ...prev.threadsByTabId,
          [tabId]: {
            ...cur,
            messages: cur.messages.map((m) =>
              m.id === messageId
                ? {
                    ...m,
                    proposals: m.proposals.map((p) =>
                      p.id === proposalId ? { ...p, status: "accepted" } : p
                    ),
                  }
                : m
            ),
          },
        },
      };
    });
  },

  declineProposal: (tabId, messageId, proposalId) => {
    set((prev) => {
      const cur = prev.threadsByTabId[tabId];
      if (!cur) return prev;
      return {
        pendingDiff:
          prev.pendingDiff?.proposalId === proposalId ? null : prev.pendingDiff,
        threadsByTabId: {
          ...prev.threadsByTabId,
          [tabId]: {
            ...cur,
            messages: cur.messages.map((m) =>
              m.id === messageId
                ? {
                    ...m,
                    proposals: m.proposals.map((p) =>
                      p.id === proposalId ? { ...p, status: "declined" } : p
                    ),
                  }
                : m
            ),
          },
        },
      };
    });
  },

  dryRunProposal: async (tabId, messageId, proposalId) => {
    const thread = get().threadsByTabId[tabId];
    const msg = thread?.messages.find((m) => m.id === messageId);
    const prop = msg?.proposals.find((p) => p.id === proposalId);
    const tab = useWorkspaceStore.getState().tabs.find((t) => t.id === tabId);
    if (!prop || !tab) return;

    const setDryRunState = (dr: CopilotProposalDryRun) => {
      set((prev) => {
        const cur = prev.threadsByTabId[tabId];
        if (!cur) return prev;
        return {
          pendingDiff:
            prev.pendingDiff?.proposalId === proposalId
              ? { ...prev.pendingDiff, dryRun: dr }
              : prev.pendingDiff,
          threadsByTabId: {
            ...prev.threadsByTabId,
            [tabId]: {
              ...cur,
              messages: cur.messages.map((m) =>
                m.id === messageId
                  ? {
                      ...m,
                      dryRunByProposalId: {
                        ...m.dryRunByProposalId,
                        [proposalId]: dr,
                      },
                    }
                  : m
              ),
            },
          },
        };
      });
    };

    setDryRunState({ status: "running", result: null, error: null });

    try {
      const res = await tauriApi.dryRunQuery({
        sql: prop.sql,
        location: tab.location,
        sessionId: tab.sessionId,
      });
      setDryRunState({
        status: res.valid ? "done" : "error",
        result: res,
        error: res.valid
          ? null
          : res.diagnostics.map((d) => d.message).join("\n") ||
            "Dry run validation failed",
      });
    } catch (err) {
      setDryRunState({
        status: "error",
        result: null,
        error: normalizeIpcError(err).message,
      });
    }
  },
}));
