import { UPPERCASE_KEYWORDS } from "./bq-sql-formatter";

export const AUTO_CAP_TRIGGERS = new Set([" ", "\t", "\n", "\r\n", "(", ",", ";"]);

export interface AutoCapitalizeEdit {
  startOffset: number;
  endOffset: number;
  replacement: string;
}

type LexState =
  | "code"
  | "single_quote"
  | "double_quote"
  | "triple_single"
  | "triple_double"
  | "backtick"
  | "line_comment"
  | "block_comment";

function isEndInPlainSql(text: string): boolean {
  let state: LexState = "code";
  let i = 0;
  const len = text.length;

  while (i < len) {
    const ch = text[i];
    const next = i + 1 < len ? text[i + 1] : "";

    switch (state) {
      case "code":
        if ((ch === "-" && next === "-") || ch === "#") {
          state = "line_comment";
          i += ch === "-" ? 2 : 1;
        } else if (ch === "/" && next === "*") {
          state = "block_comment";
          i += 2;
        } else if (ch === "`") {
          state = "backtick";
          i += 1;
        } else if (
          (ch === "'" || ch === '"') &&
          text[i + 1] === ch &&
          text[i + 2] === ch
        ) {
          state = ch === "'" ? "triple_single" : "triple_double";
          i += 3;
        } else if (ch === "'") {
          state = "single_quote";
          i += 1;
        } else if (ch === '"') {
          state = "double_quote";
          i += 1;
        } else {
          i += 1;
        }
        break;
      case "line_comment":
        if (ch === "\n") state = "code";
        i += 1;
        break;
      case "block_comment":
        if (ch === "*" && next === "/") {
          state = "code";
          i += 2;
        } else {
          i += 1;
        }
        break;
      case "backtick":
        if (ch === "\\") {
          i += 2;
        } else if (ch === "`") {
          state = "code";
          i += 1;
        } else {
          i += 1;
        }
        break;
      case "single_quote":
        if (ch === "\\") {
          i += 2;
        } else if (ch === "'") {
          state = "code";
          i += 1;
        } else {
          i += 1;
        }
        break;
      case "double_quote":
        if (ch === "\\") {
          i += 2;
        } else if (ch === '"') {
          state = "code";
          i += 1;
        } else {
          i += 1;
        }
        break;
      case "triple_single":
        if (ch === "\\") {
          i += 2;
        } else if (ch === "'" && text[i + 1] === "'" && text[i + 2] === "'") {
          state = "code";
          i += 3;
        } else {
          i += 1;
        }
        break;
      case "triple_double":
        if (ch === "\\") {
          i += 2;
        } else if (ch === '"' && text[i + 1] === '"' && text[i + 2] === '"') {
          state = "code";
          i += 3;
        } else {
          i += 1;
        }
        break;
    }
  }

  return state === "code";
}

/**
 * Returns an uppercasing edit for the SQL keyword immediately preceding a newly
 * typed trigger delimiter, or `null` inside strings, comments, backticks, or dotted fields.
 */
export function findAutoCapitalizeEdit(
  textBeforeTrigger: string
): AutoCapitalizeEdit | null {
  if (!textBeforeTrigger || !isEndInPlainSql(textBeforeTrigger)) {
    return null;
  }

  const match = textBeforeTrigger.match(/([A-Za-z_][A-Za-z0-9_]*)$/);
  if (!match) return null;

  const word = match[1];
  const startOffset = textBeforeTrigger.length - word.length;
  if (startOffset > 0 && textBeforeTrigger[startOffset - 1] === ".") {
    return null;
  }

  const upper = word.toUpperCase();
  if (!UPPERCASE_KEYWORDS.has(upper) || word === upper) {
    return null;
  }

  return {
    startOffset,
    endOffset: textBeforeTrigger.length,
    replacement: upper,
  };
}
