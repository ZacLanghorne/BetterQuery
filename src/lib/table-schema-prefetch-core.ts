import type { CachedColumnInfo, ResourceSchemaDetail } from "../types/ipc";
import { extractPrefetchableTables, type TableTuple } from "./bq-sql-context";

export interface TableSchemaPrefetchDeps {
  getColumnsBatch: (
    tables: Array<[string, string, string]>
  ) => Promise<Record<string, CachedColumnInfo[]>>;
  fetchResourceSchema: (input: {
    projectId: string;
    datasetId: string;
    resourceName: string;
    forceRefresh?: boolean;
  }) => Promise<ResourceSchemaDetail>;
  onSchemaLoaded?: (target: TableTuple, detail: ResourceSchemaDetail) => void;
  now?: () => number;
  failureCooldownMs?: number;
  maxConcurrency?: number;
}

export interface EnsureTableSchemaOptions {
  /** Skip checking confirmedCached/getColumnsBatch when caller already found SQLite empty. */
  skipCacheCheck?: boolean;
}

export interface TableSchemaPrefetcher {
  ensureTableSchemaCached: (
    projectId: string,
    datasetId: string,
    tableName: string,
    options?: EnsureTableSchemaOptions
  ) => Promise<boolean>;
  prefetchSchemasForSql: (
    sql: string,
    defaultProjectId?: string | null
  ) => Promise<void>;
  invalidateTable: (
    projectId: string,
    datasetId: string,
    tableName: string
  ) => void;
}

function tableKey(projectId: string, datasetId: string, tableName: string): string {
  return `${projectId}.${datasetId}.${tableName}`;
}

export function createTableSchemaPrefetcher(
  deps: TableSchemaPrefetchDeps
): TableSchemaPrefetcher {
  const inFlight = new Map<string, Promise<boolean>>();
  const failedUntil = new Map<string, number>();
  const confirmedCached = new Set<string>();
  const now = deps.now ?? Date.now;
  const cooldownMs = deps.failureCooldownMs ?? 120_000;
  const maxConcurrency = Math.max(1, deps.maxConcurrency ?? 3);

  const isCoolDownActive = (key: string): boolean => {
    const until = failedUntil.get(key);
    if (until === undefined) return false;
    if (now() < until) return true;
    failedUntil.delete(key);
    return false;
  };

  const fetchAndCache = (target: TableTuple): Promise<boolean> => {
    const key = tableKey(target.projectId, target.datasetId, target.tableName);
    const existing = inFlight.get(key);
    if (existing) return existing;

    const promise = (async () => {
      try {
        const detail = await deps.fetchResourceSchema({
          projectId: target.projectId,
          datasetId: target.datasetId,
          resourceName: target.tableName,
          forceRefresh: false,
        });
        confirmedCached.add(key);
        failedUntil.delete(key);
        deps.onSchemaLoaded?.(target, detail);
        return true;
      } catch {
        failedUntil.set(key, now() + cooldownMs);
        return false;
      } finally {
        inFlight.delete(key);
      }
    })();

    inFlight.set(key, promise);
    return promise;
  };

  const ensureTableSchemaCached = async (
    projectId: string,
    datasetId: string,
    tableName: string,
    options?: EnsureTableSchemaOptions
  ): Promise<boolean> => {
    const p = projectId.trim();
    const d = datasetId.trim();
    const t = tableName.trim();
    if (!p || !d || !t || t.includes("*")) {
      return false;
    }

    const key = tableKey(p, d, t);
    const existing = inFlight.get(key);
    if (existing) return existing;

    if (options?.skipCacheCheck) {
      confirmedCached.delete(key);
    } else if (confirmedCached.has(key)) {
      return true;
    }

    if (isCoolDownActive(key)) {
      return false;
    }

    if (!options?.skipCacheCheck) {
      try {
        const batch = await deps.getColumnsBatch([[p, d, t]]);
        if ((batch[key]?.length ?? 0) > 0) {
          confirmedCached.add(key);
          failedUntil.delete(key);
          return true;
        }
      } catch {
        // Ignore transient SQLite read error and fall through
      }
    }

    return fetchAndCache({ projectId: p, datasetId: d, tableName: t });
  };

  const prefetchSchemasForSql = async (
    sql: string,
    defaultProjectId?: string | null
  ): Promise<void> => {
    if (!sql.trim()) return;
    const candidates = extractPrefetchableTables(sql, defaultProjectId);
    if (candidates.length === 0) return;

    const toCheck: TableTuple[] = [];
    for (const target of candidates) {
      const key = tableKey(target.projectId, target.datasetId, target.tableName);
      if (confirmedCached.has(key) || inFlight.has(key) || isCoolDownActive(key)) {
        continue;
      }
      toCheck.push(target);
    }
    if (toCheck.length === 0) return;

    let colMap: Record<string, CachedColumnInfo[]> = {};
    try {
      colMap = await deps.getColumnsBatch(
        toCheck.map((t) => [t.projectId, t.datasetId, t.tableName])
      );
    } catch {
      return;
    }

    const missing: TableTuple[] = [];
    for (const target of toCheck) {
      const key = tableKey(target.projectId, target.datasetId, target.tableName);
      if ((colMap[key]?.length ?? 0) > 0) {
        confirmedCached.add(key);
        failedUntil.delete(key);
      } else if (!inFlight.has(key) && !isCoolDownActive(key)) {
        missing.push(target);
      }
    }
    if (missing.length === 0) return;

    let cursor = 0;
    const workerCount = Math.min(maxConcurrency, missing.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < missing.length) {
        const idx = cursor;
        cursor += 1;
        await fetchAndCache(missing[idx]);
      }
    });
    await Promise.all(workers);
  };

  const invalidateTable = (
    projectId: string,
    datasetId: string,
    tableName: string
  ) => {
    const key = tableKey(projectId, datasetId, tableName);
    confirmedCached.delete(key);
    failedUntil.delete(key);
  };

  return {
    ensureTableSchemaCached,
    prefetchSchemasForSql,
    invalidateTable,
  };
}
