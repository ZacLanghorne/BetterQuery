import { useExplorerStore } from "../store/useExplorerStore";
import { makeResourceKey } from "./explorer-column-tree";
import { tauriApi } from "./tauri-api";
import { createTableSchemaPrefetcher } from "./table-schema-prefetch-core";

export {
  createTableSchemaPrefetcher,
  type EnsureTableSchemaOptions,
  type TableSchemaPrefetchDeps,
  type TableSchemaPrefetcher,
} from "./table-schema-prefetch-core";

const defaultPrefetcher = createTableSchemaPrefetcher({
  getColumnsBatch: (tables) => tauriApi.explorerGetColumnsBatch(tables),
  fetchResourceSchema: (input) => tauriApi.explorerGetResourceSchema(input),
  onSchemaLoaded: (target, detail) => {
    const resKey = makeResourceKey(
      target.projectId,
      target.datasetId,
      target.tableName
    );
    useExplorerStore.setState((prev) => ({
      schemasByResource: {
        ...prev.schemasByResource,
        [resKey]: {
          detail,
          loading: false,
          error: null,
        },
      },
    }));
  },
});

export const ensureTableSchemaCached =
  defaultPrefetcher.ensureTableSchemaCached;
export const prefetchSchemasForSql = defaultPrefetcher.prefetchSchemasForSql;
export const invalidatePrefetchedTable = defaultPrefetcher.invalidateTable;
