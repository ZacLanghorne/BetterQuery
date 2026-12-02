import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker.js?worker";

let initialized = false;

export const BIGQUERY_LANGUAGE_ID = "bigquery-sql";
export const BETTERQUERY_DARK_THEME = "betterquery-dark";
export const BETTERQUERY_LIGHT_THEME = "betterquery-light";

export function ensureMonacoBigQuerySetup(): void {
  if (initialized) return;
  initialized = true;

  self.MonacoEnvironment = {
    getWorker() {
      return new editorWorker();
    },
  };

  monaco.languages.register({ id: BIGQUERY_LANGUAGE_ID });

  monaco.languages.setLanguageConfiguration(BIGQUERY_LANGUAGE_ID, {
    comments: {
      lineComment: "--",
      blockComment: ["/*", "*/"],
    },
    brackets: [
      ["(", ")"],
      ["[", "]"],
      ["{", "}"],
    ],
    autoClosingPairs: [
      { open: "(", close: ")" },
      { open: "[", close: "]" },
      { open: "{", close: "}" },
      { open: "'", close: "'" },
      { open: '"', close: '"' },
      { open: "`", close: "`" },
    ],
    surroundingPairs: [
      { open: "(", close: ")" },
      { open: "[", close: "]" },
      { open: "`", close: "`" },
      { open: "'", close: "'" },
      { open: '"', close: '"' },
    ],
  });

  monaco.languages.setMonarchTokensProvider(BIGQUERY_LANGUAGE_ID, {
    ignoreCase: true,
    keywords: [
      "SELECT", "FROM", "WHERE", "GROUP", "BY", "HAVING", "ORDER", "ASC", "DESC",
      "LIMIT", "OFFSET", "QUALIFY", "WINDOW", "OVER", "PARTITION", "ROWS", "RANGE",
      "UNBOUNDED", "PRECEDING", "FOLLOWING", "CURRENT", "ROW", "AS", "WITH", "RECURSIVE",
      "UNION", "ALL", "INTERSECT", "EXCEPT", "DISTINCT", "JOIN", "INNER", "LEFT",
      "RIGHT", "FULL", "CROSS", "OUTER", "ON", "USING", "UNNEST", "PIVOT", "UNPIVOT",
      "CASE", "WHEN", "THEN", "ELSE", "END", "AND", "OR", "NOT", "IN", "EXISTS",
      "BETWEEN", "LIKE", "IS", "NULL", "TRUE", "FALSE", "CAST", "SAFE_CAST",
      "CREATE", "OR", "REPLACE", "TEMP", "TEMPORARY", "TABLE", "VIEW", "MATERIALIZED",
      "EXTERNAL", "FUNCTION", "PROCEDURE", "IF", "DROP", "ALTER", "INSERT", "INTO",
      "VALUES", "UPDATE", "SET", "DELETE", "MERGE", "MATCHED", "DECLARE", "DEFAULT",
      "BEGIN", "EXCEPTION", "CALL", "RETURN", "STRUCT", "ARRAY", "OPTIONS",
      "CLUSTER", "EXPORT", "DATA", "ASSERT", "FOR", "SYSTEM_TIME", "OF",
    ],
    typeKeywords: [
      "INT64", "FLOAT64", "NUMERIC", "BIGNUMERIC", "BOOL", "STRING", "BYTES",
      "DATE", "DATETIME", "TIME", "TIMESTAMP", "INTERVAL", "GEOGRAPHY", "JSON", "ANY",
    ],
    builtinFunctions: [
      "COUNT", "SUM", "AVG", "MIN", "MAX", "ANY_VALUE", "ARRAY_AGG", "STRING_AGG",
      "COUNTIF", "APPROX_COUNT_DISTINCT", "ROW_NUMBER", "RANK", "DENSE_RANK",
      "LAG", "LEAD", "FIRST_VALUE", "LAST_VALUE", "COALESCE", "IFNULL", "NULLIF",
      "SAFE_DIVIDE", "SAFE_MULTIPLY", "CONCAT", "FORMAT", "SUBSTR", "SPLIT", "TRIM",
      "LOWER", "UPPER", "REGEXP_CONTAINS", "REGEXP_EXTRACT", "REGEXP_REPLACE",
      "JSON_VALUE", "JSON_QUERY", "TO_JSON_STRING", "PARSE_JSON",
      "CURRENT_DATE", "CURRENT_TIMESTAMP", "DATE_TRUNC", "TIMESTAMP_TRUNC",
      "DATE_SUB", "DATE_ADD", "DATE_DIFF", "PARSE_DATE", "FORMAT_DATE",
      "GENERATE_ARRAY", "GENERATE_DATE_ARRAY", "ARRAY_LENGTH", "OFFSET", "ORDINAL",
      "FARM_FINGERPRINT", "SHA256", "GENERATE_UUID", "ERROR",
    ],
    tokenizer: {
      root: [
        [/--.*$/, "comment"],
        [/#.*$/, "comment"],
        [/\/\*/, "comment", "@comment"],
        [/`[^`]*`/, "identifier.quote"],
        [/'''[\s\S]*?'''/, "string"],
        [/"""[\s\S]*?"""/, "string"],
        [/'([^'\\]|\\.)*'/, "string"],
        [/"([^"\\]|\\.)*"/, "string"],
        [/@[a-zA-Z_][\w]*/, "variable"],
        [/\b\d+(\.\d+)?([eE][+-]?\d+)?\b/, "number"],
        [
          /[a-zA-Z_][\w$]*/,
          {
            cases: {
              "@keywords": "keyword",
              "@typeKeywords": "type",
              "@builtinFunctions": "predefined",
              "@default": "identifier",
            },
          },
        ],
        [/[;,.()[\]{}]/, "delimiter"],
        [/[<>=!+\-*/%&|^~]+/, "operator"],
      ],
      comment: [
        [/[^/*]+/, "comment"],
        [/\*\//, "comment", "@pop"],
        [/[/*]/, "comment"],
      ],
    },
  });

  monaco.editor.defineTheme(BETTERQUERY_DARK_THEME, {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "keyword", foreground: "7DD3FC", fontStyle: "bold" },
      { token: "type", foreground: "34D399" },
      { token: "predefined", foreground: "FBBF24" },
      { token: "identifier.quote", foreground: "C4B5FD" },
      { token: "string", foreground: "86EFAC" },
      { token: "number", foreground: "F472B6" },
      { token: "comment", foreground: "71717A", fontStyle: "italic" },
      { token: "variable", foreground: "FB923C" },
    ],
    colors: {
      "editor.background": "#09090b",
      "editor.foreground": "#e4e4e7",
      "editorLineNumber.foreground": "#52525b",
      "editorLineNumber.activeForeground": "#a1a1aa",
      "editor.lineHighlightBackground": "#18181b",
      "editor.selectionBackground": "#0284c740",
      "editorCursor.foreground": "#38bdf8",
    },
  });

  monaco.editor.defineTheme(BETTERQUERY_LIGHT_THEME, {
    base: "vs",
    inherit: true,
    rules: [
      { token: "keyword", foreground: "0369A1", fontStyle: "bold" },
      { token: "type", foreground: "047857" },
      { token: "predefined", foreground: "B45309" },
      { token: "identifier.quote", foreground: "6D28D9" },
      { token: "string", foreground: "15803D" },
      { token: "number", foreground: "BE185D" },
      { token: "comment", foreground: "71717A", fontStyle: "italic" },
      { token: "variable", foreground: "C2410C" },
    ],
    colors: {
      "editor.background": "#ffffff",
      "editor.foreground": "#09090b",
      "editorLineNumber.foreground": "#a1a1aa",
      "editorLineNumber.activeForeground": "#3f3f46",
      "editor.lineHighlightBackground": "#f4f4f5",
      "editor.selectionBackground": "#0284c728",
      "editorCursor.foreground": "#0284c7",
    },
  });
}
