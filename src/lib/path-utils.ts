export function normalizeWindowsPath(p: string): string {
  let s = p.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/\//g, "\\");
  if (/^\\\\\?\\UNC\\/i.test(s)) {
    s = "\\\\" + s.slice(8);
  } else if (/^\\\\\?\\[A-Za-z]:/.test(s)) {
    s = s.slice(4);
  }

  const isUnc = s.startsWith("\\\\");
  if (isUnc) {
    const rest = s.slice(2).replace(/\\+/g, "\\").replace(/\\+$/, "");
    return `\\\\${rest}`;
  }

  s = s.replace(/\\+/g, "\\").replace(/\\+$/, "");
  if (/^[A-Za-z]:$/.test(s)) {
    return `${s}\\`;
  }
  return s;
}

export function isWindowsRootPath(p: string): boolean {
  const norm = normalizeWindowsPath(p);
  return /^[A-Za-z]:\\$/.test(norm) || /^\\\\[^\\]+\\[^\\]+$/.test(norm);
}

export function pathsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return normalizeWindowsPath(a).toLowerCase() === normalizeWindowsPath(b).toLowerCase();
}

export function isPathInsideDir(filePath: string, dirPath: string): boolean {
  const normFile = normalizeWindowsPath(filePath).toLowerCase();
  const normDir = normalizeWindowsPath(dirPath).toLowerCase();
  if (normFile === normDir) return true;
  const prefix = normDir.endsWith("\\") ? normDir : `${normDir}\\`;
  return normFile.startsWith(prefix);
}

export function relativePathFrom(filePath: string, rootDir: string | null): string {
  if (!rootDir) return filePath;
  const normFile = normalizeWindowsPath(filePath);
  const normRoot = normalizeWindowsPath(rootDir);
  const prefix = normRoot.endsWith("\\") ? normRoot : `${normRoot}\\`;
  if (normFile.toLowerCase().startsWith(prefix.toLowerCase())) {
    return normFile.slice(prefix.length);
  }
  return filePath;
}

export function fileBasename(p: string): string {
  const norm = normalizeWindowsPath(p);
  if (/^[A-Za-z]:\\$/.test(norm)) {
    return norm;
  }
  if (/^\\\\[^\\]+\\[^\\]+$/.test(norm)) {
    return norm;
  }
  const idx = norm.lastIndexOf("\\");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

export function parentDirPath(p: string): string {
  const norm = normalizeWindowsPath(p);
  if (isWindowsRootPath(norm)) {
    return norm;
  }
  const idx = norm.lastIndexOf("\\");
  if (idx < 0) return norm;
  const parent = norm.slice(0, idx);
  if (/^[A-Za-z]:$/.test(parent)) {
    return `${parent}\\`;
  }
  return parent || norm;
}

export function joinWindowsPath(dir: string, name: string): string {
  const norm = normalizeWindowsPath(dir);
  const cleanName = name.replace(/^\\+/, "");
  return norm.endsWith("\\") ? `${norm}${cleanName}` : `${norm}\\${cleanName}`;
}

export function languageIdForFilename(nameOrPath: string | null | undefined): string {
  if (!nameOrPath) return "bigquery-sql";
  const lower = nameOrPath.toLowerCase();
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "yaml";
  return "bigquery-sql";
}
