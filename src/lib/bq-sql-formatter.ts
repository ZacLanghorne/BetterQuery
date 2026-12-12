import {
  format as formatWithSqlFormatter,
  supportedDialects,
  type DataTypeCase,
  type FormatOptionsWithLanguage,
  type FunctionCase,
  type IdentifierCase,
  type IndentStyle,
  type KeywordCase,
  type LogicalOperatorNewline,
  type ParamTypes,
  type SqlLanguage,
} from "sql-formatter";
import type { FormatterCommaStyle, SqlCaseStyle } from "../types/ipc";
import { findSqlMarkdownBlocks } from "./sql-markdown-blocks";

export const UPPERCASE_KEYWORDS = new Set([
  "SELECT", "FROM", "WHERE", "GROUP", "BY", "HAVING", "ORDER", "ASC", "DESC",
  "LIMIT", "OFFSET", "QUALIFY", "WINDOW", "OVER", "PARTITION", "ROWS", "RANGE",
  "UNBOUNDED", "PRECEDING", "FOLLOWING", "CURRENT", "ROW", "AS", "WITH",
  "RECURSIVE", "UNION", "ALL", "INTERSECT", "EXCEPT", "DISTINCT", "JOIN",
  "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "OUTER", "ON", "USING", "UNNEST",
  "CASE", "WHEN", "THEN", "ELSE", "END", "AND", "OR", "NOT", "IN", "EXISTS",
  "BETWEEN", "LIKE", "IS", "NULL", "TRUE", "FALSE", "CAST", "SAFE_CAST",
  "CREATE", "REPLACE", "TEMP", "TEMPORARY", "TABLE", "VIEW", "MATERIALIZED",
  "IF", "DROP", "ALTER", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE",
  "MERGE", "MATCHED", "DECLARE", "DEFAULT", "BEGIN", "CALL", "STRUCT", "ARRAY",
]);

export interface SqlFormatterOptions {
  keywordCase?: SqlCaseStyle;
  functionCase?: SqlCaseStyle;
  indentSize?: number;
  commaStyle?: FormatterCommaStyle;
  breakLogicalOperators?: boolean;
  customConfigJson?: string | null;
}

export type CustomFormatterConfig = FormatOptionsWithLanguage & {
  commaStyle?: FormatterCommaStyle;
};

export interface CustomConfigParseResult {
  config: CustomFormatterConfig;
  error: string | null;
  warnings: string[];
}

export interface FormatSqlDetailedResult {
  formatted: string;
  configError: string | null;
  formatError: string | null;
}

const VALID_CASE_STYLES = new Set<KeywordCase>(["upper", "lower", "preserve"]);
const VALID_INDENT_STYLES = new Set<IndentStyle>([
  "standard",
  "tabularLeft",
  "tabularRight",
]);
const VALID_LOGICAL_NEWLINES = new Set<LogicalOperatorNewline>([
  "before",
  "after",
]);
const VALID_COMMA_STYLES = new Set<FormatterCommaStyle>(["trailing", "leading"]);
const VALID_DIALECTS = new Set<string>(supportedDialects);

export const KNOWN_CUSTOM_FORMATTER_KEYS = [
  "language",
  "tabWidth",
  "useTabs",
  "keywordCase",
  "dataTypeCase",
  "functionCase",
  "identifierCase",
  "indentStyle",
  "logicalOperatorNewline",
  "expressionWidth",
  "linesBetweenQueries",
  "denseOperators",
  "newlineBeforeSemicolon",
  "commaStyle",
  "paramTypes",
] as const;

const KNOWN_KEY_SET = new Set<string>(KNOWN_CUSTOM_FORMATTER_KEYS);

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

/**
 * Parses and validates user-supplied `sql-formatter` JSON configuration.
 */
export function parseCustomFormatterConfig(
  rawJson: string | null | undefined
): CustomConfigParseResult {
  const trimmed = rawJson?.trim() ?? "";
  if (!trimmed) {
    return { config: {}, error: null, warnings: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { config: {}, error: `Invalid JSON: ${msg}`, warnings: [] };
  }

  if (!isPlainObject(parsed)) {
    return {
      config: {},
      error: "Custom config must be a JSON object (e.g. {\"indentStyle\": \"tabularLeft\"}).",
      warnings: [],
    };
  }

  const config: CustomFormatterConfig = {};
  const warnings: string[] = [];

  for (const key of Object.keys(parsed)) {
    if (!KNOWN_KEY_SET.has(key)) {
      warnings.push(`Unknown option "${key}" ignored.`);
    }
  }

  if ("language" in parsed && parsed.language !== undefined) {
    if (
      typeof parsed.language !== "string" ||
      !VALID_DIALECTS.has(parsed.language)
    ) {
      return {
        config: {},
        error: `"language" must be a supported sql-formatter dialect (e.g. "bigquery").`,
        warnings,
      };
    }
    config.language = parsed.language as SqlLanguage;
  }

  if ("tabWidth" in parsed && parsed.tabWidth !== undefined) {
    if (
      typeof parsed.tabWidth !== "number" ||
      !Number.isInteger(parsed.tabWidth) ||
      parsed.tabWidth < 1 ||
      parsed.tabWidth > 16
    ) {
      return {
        config: {},
        error: `"tabWidth" must be an integer between 1 and 16.`,
        warnings,
      };
    }
    config.tabWidth = parsed.tabWidth;
  }

  if ("useTabs" in parsed && parsed.useTabs !== undefined) {
    if (typeof parsed.useTabs !== "boolean") {
      return {
        config: {},
        error: `"useTabs" must be a boolean (true or false).`,
        warnings,
      };
    }
    config.useTabs = parsed.useTabs;
  }

  const parseCaseField = (
    field: "keywordCase" | "dataTypeCase" | "functionCase" | "identifierCase"
  ): KeywordCase | undefined | "INVALID" => {
    if (!(field in parsed) || parsed[field] === undefined) return undefined;
    const v = parsed[field];
    if (typeof v !== "string" || !VALID_CASE_STYLES.has(v as KeywordCase)) {
      return "INVALID";
    }
    return v as KeywordCase;
  };

  for (const field of [
    "keywordCase",
    "dataTypeCase",
    "functionCase",
    "identifierCase",
  ] as const) {
    const res = parseCaseField(field);
    if (res === "INVALID") {
      return {
        config: {},
        error: `"${field}" must be "upper", "lower", or "preserve".`,
        warnings,
      };
    }
    if (res !== undefined) {
      if (field === "keywordCase") config.keywordCase = res;
      if (field === "dataTypeCase") config.dataTypeCase = res as DataTypeCase;
      if (field === "functionCase") config.functionCase = res as FunctionCase;
      if (field === "identifierCase") {
        config.identifierCase = res as IdentifierCase;
      }
    }
  }

  if ("indentStyle" in parsed && parsed.indentStyle !== undefined) {
    const v = parsed.indentStyle;
    if (typeof v !== "string" || !VALID_INDENT_STYLES.has(v as IndentStyle)) {
      return {
        config: {},
        error: `"indentStyle" must be "standard", "tabularLeft", or "tabularRight".`,
        warnings,
      };
    }
    config.indentStyle = v as IndentStyle;
  }

  if (
    "logicalOperatorNewline" in parsed &&
    parsed.logicalOperatorNewline !== undefined
  ) {
    const v = parsed.logicalOperatorNewline;
    if (
      typeof v !== "string" ||
      !VALID_LOGICAL_NEWLINES.has(v as LogicalOperatorNewline)
    ) {
      return {
        config: {},
        error: `"logicalOperatorNewline" must be "before" or "after".`,
        warnings,
      };
    }
    config.logicalOperatorNewline = v as LogicalOperatorNewline;
  }

  if ("expressionWidth" in parsed && parsed.expressionWidth !== undefined) {
    const v = parsed.expressionWidth;
    if (
      typeof v !== "number" ||
      !Number.isInteger(v) ||
      v < 1 ||
      v > 500
    ) {
      return {
        config: {},
        error: `"expressionWidth" must be an integer between 1 and 500.`,
        warnings,
      };
    }
    config.expressionWidth = v;
  }

  if (
    "linesBetweenQueries" in parsed &&
    parsed.linesBetweenQueries !== undefined
  ) {
    const v = parsed.linesBetweenQueries;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 10) {
      return {
        config: {},
        error: `"linesBetweenQueries" must be an integer between 0 and 10.`,
        warnings,
      };
    }
    config.linesBetweenQueries = v;
  }

  if ("denseOperators" in parsed && parsed.denseOperators !== undefined) {
    if (typeof parsed.denseOperators !== "boolean") {
      return {
        config: {},
        error: `"denseOperators" must be a boolean (true or false).`,
        warnings,
      };
    }
    config.denseOperators = parsed.denseOperators;
  }

  if (
    "newlineBeforeSemicolon" in parsed &&
    parsed.newlineBeforeSemicolon !== undefined
  ) {
    if (typeof parsed.newlineBeforeSemicolon !== "boolean") {
      return {
        config: {},
        error: `"newlineBeforeSemicolon" must be a boolean (true or false).`,
        warnings,
      };
    }
    config.newlineBeforeSemicolon = parsed.newlineBeforeSemicolon;
  }

  if ("commaStyle" in parsed && parsed.commaStyle !== undefined) {
    const v = parsed.commaStyle;
    if (
      typeof v !== "string" ||
      !VALID_COMMA_STYLES.has(v as FormatterCommaStyle)
    ) {
      return {
        config: {},
        error: `"commaStyle" must be "trailing" or "leading".`,
        warnings,
      };
    }
    config.commaStyle = v as FormatterCommaStyle;
  }

  if ("paramTypes" in parsed && parsed.paramTypes !== undefined) {
    if (!isPlainObject(parsed.paramTypes)) {
      return {
        config: {},
        error: `"paramTypes" must be an object (e.g. {"named": ["@"]}).`,
        warnings,
      };
    }
    config.paramTypes = parsed.paramTypes as ParamTypes;
  }

  return { config, error: null, warnings };
}

export function resolveEffectiveFormatterConfig(options?: SqlFormatterOptions): {
  sqlFormatterOptions: FormatOptionsWithLanguage;
  commaStyle: FormatterCommaStyle;
  configError: string | null;
} {
  const keywordCase = options?.keywordCase ?? "upper";
  const functionCase = options?.functionCase ?? "upper";
  const tabWidth = Math.max(1, Math.min(16, options?.indentSize ?? 2));
  const baseCommaStyle = options?.commaStyle ?? "trailing";

  const parsedCustom = parseCustomFormatterConfig(options?.customConfigJson);
  const { commaStyle: customCommaStyle, ...customSqlOpts } = parsedCustom.config;

  const sqlFormatterOptions: FormatOptionsWithLanguage = {
    language: "bigquery",
    tabWidth,
    useTabs: false,
    keywordCase,
    dataTypeCase: keywordCase,
    functionCase,
    identifierCase: "preserve",
    indentStyle: "standard",
    logicalOperatorNewline: "before",
    expressionWidth: 50,
    linesBetweenQueries: 1,
    denseOperators: false,
    newlineBeforeSemicolon: false,
    ...customSqlOpts,
  };

  return {
    sqlFormatterOptions,
    commaStyle: customCommaStyle ?? baseCommaStyle,
    configError: parsedCustom.error,
  };
}

/**
 * Generates a formatted JSON config snapshot containing every supported option
 * so users can inspect or customize all `sql-formatter` settings directly.
 */
export function buildFullFormatterConfigTemplate(
  options?: SqlFormatterOptions
): string {
  const resolved = resolveEffectiveFormatterConfig(options);
  const template = {
    language: resolved.sqlFormatterOptions.language ?? "bigquery",
    tabWidth: resolved.sqlFormatterOptions.tabWidth ?? 2,
    useTabs: resolved.sqlFormatterOptions.useTabs ?? false,
    keywordCase: resolved.sqlFormatterOptions.keywordCase ?? "upper",
    dataTypeCase: resolved.sqlFormatterOptions.dataTypeCase ?? "upper",
    functionCase: resolved.sqlFormatterOptions.functionCase ?? "upper",
    identifierCase: resolved.sqlFormatterOptions.identifierCase ?? "preserve",
    indentStyle: resolved.sqlFormatterOptions.indentStyle ?? "standard",
    logicalOperatorNewline:
      resolved.sqlFormatterOptions.logicalOperatorNewline ?? "before",
    expressionWidth: resolved.sqlFormatterOptions.expressionWidth ?? 50,
    linesBetweenQueries:
      resolved.sqlFormatterOptions.linesBetweenQueries ?? 1,
    denseOperators: resolved.sqlFormatterOptions.denseOperators ?? false,
    newlineBeforeSemicolon:
      resolved.sqlFormatterOptions.newlineBeforeSemicolon ?? false,
    commaStyle: resolved.commaStyle,
    ...(resolved.sqlFormatterOptions.paramTypes
      ? { paramTypes: resolved.sqlFormatterOptions.paramTypes }
      : {}),
  };
  return JSON.stringify(template, null, 2);
}

/**
 * Converts code-level trailing commas at line endings into leading commas on
 * the subsequent line while skipping strings, backticks, and comments.
 */
export function applyLeadingCommas(formattedSql: string): string {
  if (!formattedSql.includes(",")) return formattedSql;

  const lines = formattedSql.split("\n");
  // Track trailing code-level comma offset (column index within each line)
  const trailingCommaCol: (number | null)[] = new Array(lines.length).fill(null);

  type LexState =
    | "code"
    | "single"
    | "double"
    | "triple_single"
    | "triple_double"
    | "backtick"
    | "block_comment";

  let state: LexState = "code";
  let lineIdx = 0;
  let colIdx = 0;
  let candidateCommaCol: number | null = null;
  let commentStartedOnLine = false;

  for (let i = 0; i < formattedSql.length; i++) {
    const ch = formattedSql[i];
    const next = i + 1 < formattedSql.length ? formattedSql[i + 1] : "";

    if (ch === "\n") {
      trailingCommaCol[lineIdx] = candidateCommaCol;
      lineIdx += 1;
      colIdx = 0;
      candidateCommaCol = null;
      commentStartedOnLine = false;
      continue;
    }

    if (state === "block_comment") {
      if (ch === "*" && next === "/") {
        state = "code";
        i += 1;
        colIdx += 2;
        continue;
      }
      colIdx += 1;
      continue;
    }

    if (state === "triple_single") {
      if (ch === "\\" && next) {
        i += 1;
        colIdx += 2;
        continue;
      }
      if (ch === "'" && next === "'" && formattedSql[i + 2] === "'") {
        state = "code";
        i += 2;
        colIdx += 3;
        continue;
      }
      colIdx += 1;
      continue;
    }

    if (state === "triple_double") {
      if (ch === "\\" && next) {
        i += 1;
        colIdx += 2;
        continue;
      }
      if (ch === '"' && next === '"' && formattedSql[i + 2] === '"') {
        state = "code";
        i += 2;
        colIdx += 3;
        continue;
      }
      colIdx += 1;
      continue;
    }

    if (state === "single") {
      if (ch === "\\" && next) {
        i += 1;
        colIdx += 2;
        continue;
      }
      if (ch === "'") state = "code";
      colIdx += 1;
      continue;
    }

    if (state === "double") {
      if (ch === "\\" && next) {
        i += 1;
        colIdx += 2;
        continue;
      }
      if (ch === '"') state = "code";
      colIdx += 1;
      continue;
    }

    if (state === "backtick") {
      if (ch === "\\" && next) {
        i += 1;
        colIdx += 2;
        continue;
      }
      if (ch === "`") state = "code";
      colIdx += 1;
      continue;
    }

    // state === "code"
    if (commentStartedOnLine) {
      colIdx += 1;
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\r") {
      colIdx += 1;
      continue;
    }

    if ((ch === "-" && next === "-") || ch === "#") {
      commentStartedOnLine = true;
      colIdx += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      state = "block_comment";
      candidateCommaCol = null;
      i += 1;
      colIdx += 2;
      continue;
    }

    if (ch === "'") {
      state =
        next === "'" && formattedSql[i + 2] === "'" ? "triple_single" : "single";
      candidateCommaCol = null;
      colIdx += 1;
      continue;
    }

    if (ch === '"') {
      state =
        next === '"' && formattedSql[i + 2] === '"' ? "triple_double" : "double";
      candidateCommaCol = null;
      colIdx += 1;
      continue;
    }

    if (ch === "`") {
      state = "backtick";
      candidateCommaCol = null;
      colIdx += 1;
      continue;
    }

    if (ch === ",") {
      candidateCommaCol = colIdx;
    } else {
      candidateCommaCol = null;
    }
    colIdx += 1;
  }
  trailingCommaCol[lineIdx] = candidateCommaCol;

  for (let i = lines.length - 2; i >= 0; i--) {
    const commaCol = trailingCommaCol[i];
    if (commaCol === null) continue;
    const nextLine = lines[i + 1];
    const nextTrimmed = nextLine.trimStart();
    if (!nextTrimmed || nextTrimmed.startsWith(")")) continue;

    const line = lines[i];
    const before = line.slice(0, commaCol).replace(/[ \t]+$/, "");
    const after = line.slice(commaCol + 1);
    lines[i] = after.trim().length > 0 ? `${before}${after}` : before;

    const indentMatch = /^([ \t]*)(.*)$/.exec(nextLine);
    const indent = indentMatch?.[1] ?? "";
    const rest = indentMatch?.[2] ?? nextLine;
    lines[i + 1] = `${indent}, ${rest}`;
  }

  return lines.join("\n");
}

interface ProtectedMarkdownBlocks {
  maskedSql: string;
  restore: (formattedSql: string) => string;
}

function protectSqlMarkdownBlocks(sql: string): ProtectedMarkdownBlocks {
  const blocks = findSqlMarkdownBlocks(sql);
  if (blocks.length === 0) {
    return {
      maskedSql: sql,
      restore: (formattedSql) => formattedSql,
    };
  }

  let nonce = "__BQ_MD_BLOCK_";
  while (sql.includes(nonce)) {
    nonce += "_";
  }

  const tokens: string[] = [];
  let masked = "";
  let cursor = 0;

  blocks.forEach((block, idx) => {
    const token = `/*${nonce}${idx}__*/`;
    tokens.push(token);
    masked += sql.slice(cursor, block.startOffset);
    masked += token;
    cursor = block.endOffset;
  });
  masked += sql.slice(cursor);

  return {
    maskedSql: masked,
    restore: (formattedSql) => {
      let out = formattedSql;
      for (let i = 0; i < blocks.length; i++) {
        out = out.replace(tokens[i], () => blocks[i].rawBlock);
      }
      return out;
    },
  };
}

/**
 * Formats BigQuery Standard SQL using `sql-formatter` (`language: "bigquery"`)
 * merged with optional JSON overrides, returning detailed parse/format status.
 */
export function formatBigQuerySqlDetailed(
  sql: string,
  options?: SqlFormatterOptions
): FormatSqlDetailedResult {
  if (!sql.trim()) {
    return { formatted: "", configError: null, formatError: null };
  }

  const resolved = resolveEffectiveFormatterConfig(options);
  const protectedBlocks = protectSqlMarkdownBlocks(sql);

  try {
    let formatted = formatWithSqlFormatter(
      protectedBlocks.maskedSql,
      resolved.sqlFormatterOptions
    );
    if (resolved.commaStyle === "leading") {
      formatted = applyLeadingCommas(formatted);
    }
    formatted = protectedBlocks.restore(formatted);
    return {
      formatted: formatted.trim(),
      configError: resolved.configError,
      formatError: null,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      formatted: sql.trim(),
      configError: resolved.configError,
      formatError: msg,
    };
  }
}

/**
 * Formats BigQuery Standard SQL using `sql-formatter` with configurable options
 * and optional advanced JSON overrides.
 */
export function formatBigQuerySql(
  sql: string,
  options?: SqlFormatterOptions
): string {
  return formatBigQuerySqlDetailed(sql, options).formatted;
}
