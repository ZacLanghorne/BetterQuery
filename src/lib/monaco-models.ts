import * as monaco from "monaco-editor";

const tabModels = new Map<string, monaco.editor.ITextModel>();
const tabViewStates = new Map<
  string,
  monaco.editor.ICodeEditorViewState | null
>();

export function getOrCreateTabModel(
  tabId: string,
  initialSql: string,
  languageId: string,
): monaco.editor.ITextModel {
  const existing = tabModels.get(tabId);
  if (existing && !existing.isDisposed()) {
    if (existing.getValue() !== initialSql) {
      existing.setValue(initialSql);
    }
    if (existing.getLanguageId() !== languageId) {
      monaco.editor.setModelLanguage(existing, languageId);
    }
    return existing;
  }

  const uri = monaco.Uri.parse(`inmemory://betterquery/${tabId}.sql`);
  const byUri = monaco.editor.getModel(uri);
  if (byUri && !byUri.isDisposed()) {
    if (byUri.getValue() !== initialSql) {
      byUri.setValue(initialSql);
    }
    if (byUri.getLanguageId() !== languageId) {
      monaco.editor.setModelLanguage(byUri, languageId);
    }
    tabModels.set(tabId, byUri);
    return byUri;
  }

  const created = monaco.editor.createModel(initialSql, languageId, uri);
  tabModels.set(tabId, created);
  return created;
}

export function getExistingTabModel(
  tabId: string,
): monaco.editor.ITextModel | null {
  const model = tabModels.get(tabId);
  if (!model || model.isDisposed()) {
    return null;
  }
  return model;
}

export function saveTabViewState(
  tabId: string,
  viewState: monaco.editor.ICodeEditorViewState | null,
): void {
  if (!tabId) return;
  tabViewStates.set(tabId, viewState);
}

export function getTabViewState(
  tabId: string,
): monaco.editor.ICodeEditorViewState | null {
  return tabViewStates.get(tabId) ?? null;
}

export function disposeClosedTabModels(openTabIds: ReadonlySet<string>): void {
  for (const [tabId, model] of tabModels.entries()) {
    if (!openTabIds.has(tabId)) {
      if (!model.isDisposed()) {
        model.dispose();
      }
      tabModels.delete(tabId);
      tabViewStates.delete(tabId);
    }
  }
}
