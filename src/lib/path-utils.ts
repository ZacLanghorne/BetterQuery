export function normalizeWindowsPath(p: string): string {
  return p.replace(/\//g, "\\").replace(/\\+$/, "");
}

export function pathsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return normalizeWindowsPath(a).toLowerCase() === normalizeWindowsPath(b).toLowerCase();
}

export function isPathInsideDir(filePath: string, dirPath: string): boolean {
  const normFile = normalizeWindowsPath(filePath).toLowerCase();
  const normDir = normalizeWindowsPath(dirPath).toLowerCase();
  if (normFile === normDir) return true;
  return normFile.startsWith(`${normDir}\\`);
}

export function relativePathFrom(filePath: string, rootDir: string | null): string {
  if (!rootDir) return filePath;
  const normFile = normalizeWindowsPath(filePath);
  const normRoot = normalizeWindowsPath(rootDir);
  if (normFile.toLowerCase().startsWith(`${normRoot.toLowerCase()}\\`)) {
    return normFile.slice(normRoot.length + 1);
  }
  return filePath;
}

export function fileBasename(p: string): string {
  const norm = normalizeWindowsPath(p);
  const idx = norm.lastIndexOf("\\");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

export function parentDirPath(p: string): string {
  const norm = normalizeWindowsPath(p);
  const idx = norm.lastIndexOf("\\");
  return idx > 0 ? norm.slice(0, idx) : norm;
}

export function joinWindowsPath(dir: string, name: string): string {
  const norm = normalizeWindowsPath(dir);
  return `${norm}\\${name}`;
}

export function languageIdForFilename(nameOrPath: string | null | undefined): string {
  if (!nameOrPath) return "bigquery-sql";
  const lower = nameOrPath.toLowerCase();
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "yaml";
  return "bigquery-sql";
}
