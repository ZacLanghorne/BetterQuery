export interface SqlObjectRefMatch {
  projectId: string;
  datasetId: string;
  resourceName: string;
  /** 1-based inclusive start column on the line */
  startColumn: number;
  /** 1-based exclusive end column on the line */
  endColumn: number;
  rawText: string;
}

const BACKTICK_THREE_PART_RE =
  /`([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_$-]+)\.([a-zA-Z0-9_$-]+)`/g;
const BACKTICK_TWO_PART_RE =
  /`([a-zA-Z0-9_$-]+)\.([a-zA-Z0-9_$-]+)`/g;
const UNQUOTED_THREE_PART_RE =
  /(?<![a-zA-Z0-9_`.-])([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_]+)\.([a-zA-Z0-9_$-]+)(?![a-zA-Z0-9_.-])/g;
const CLAUSE_TWO_PART_RE =
  /\b(?:FROM|JOIN|INTO|UPDATE|TABLE|CLONE|CALL)\s+([a-zA-Z0-9_]+)\.([a-zA-Z0-9_$-]+)(?![a-zA-Z0-9_.-])/gi;

function isInsideCommentOrQuote(lineText: string, targetIndex: number): boolean {
  let inSingle = false;
  let inDouble = false;
  let i = 0;

  while (i < lineText.length && i <= targetIndex) {
    const ch = lineText[i];
    const next = lineText[i + 1];

    if (!inSingle && !inDouble) {
      if ((ch === "-" && next === "-") || ch === "#") {
        return true;
      }
      if (ch === "'") {
        inSingle = true;
        i += 1;
        continue;
      }
      if (ch === '"') {
        inDouble = true;
        i += 1;
        continue;
      }
    } else if (inSingle) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "'") {
        inSingle = false;
      }
    } else if (inDouble) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
      }
    }
    i += 1;
  }

  return inSingle || inDouble;
}

/**
 * Resolves a BigQuery 3-part (or 2-part with default project) table/view/routine
 * reference under a 1-based cursor/mouse column within a single SQL line.
 */
export function findSqlObjectReferenceAtColumn(
  lineText: string,
  column1Based: number,
  defaultProjectId?: string | null
): SqlObjectRefMatch | null {
  if (!lineText || column1Based < 1) return null;
  const zeroIdx = column1Based - 1;
  if (zeroIdx >= lineText.length) return null;

  const checkMatch = (
    matchStart: number,
    matchEndExclusive: number,
    projectId: string,
    datasetId: string,
    resourceName: string
  ): SqlObjectRefMatch | null => {
    if (zeroIdx < matchStart || zeroIdx >= matchEndExclusive) return null;
    if (isInsideCommentOrQuote(lineText, matchStart)) return null;
    return {
      projectId,
      datasetId,
      resourceName,
      startColumn: matchStart + 1,
      endColumn: matchEndExclusive + 1,
      rawText: lineText.slice(matchStart, matchEndExclusive),
    };
  };

  BACKTICK_THREE_PART_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = BACKTICK_THREE_PART_RE.exec(lineText)) !== null) {
    const hit = checkMatch(m.index, m.index + m[0].length, m[1], m[2], m[3]);
    if (hit) return hit;
  }

  UNQUOTED_THREE_PART_RE.lastIndex = 0;
  while ((m = UNQUOTED_THREE_PART_RE.exec(lineText)) !== null) {
    const hit = checkMatch(m.index, m.index + m[0].length, m[1], m[2], m[3]);
    if (hit) return hit;
  }

  const fallbackProj = defaultProjectId?.trim();
  if (!fallbackProj) return null;

  BACKTICK_TWO_PART_RE.lastIndex = 0;
  while ((m = BACKTICK_TWO_PART_RE.exec(lineText)) !== null) {
    const hit = checkMatch(
      m.index,
      m.index + m[0].length,
      fallbackProj,
      m[1],
      m[2]
    );
    if (hit) return hit;
  }

  CLAUSE_TWO_PART_RE.lastIndex = 0;
  while ((m = CLAUSE_TWO_PART_RE.exec(lineText)) !== null) {
    const refText = `${m[1]}.${m[2]}`;
    const refStart = m.index + m[0].lastIndexOf(refText);
    const refEnd = refStart + refText.length;
    const hit = checkMatch(refStart, refEnd, fallbackProj, m[1], m[2]);
    if (hit) return hit;
  }

  return null;
}
