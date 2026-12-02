#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LimitRewriteResult {
    pub sql: String,
    pub applied_limit: Option<i64>,
}

/// Safely injects a top-level `\nLIMIT <N>` clause into single-statement BigQuery
/// query expressions (`SELECT`, `WITH`, `FROM`, or parenthesized set operations) that
/// do not already specify a top-level `LIMIT`. Leaves DDL, DML, scripting blocks,
/// multi-statement scripts, and queries with an existing top-level `LIMIT` untouched.
pub fn apply_default_row_limit(sql: &str, row_limit: Option<i64>) -> LimitRewriteResult {
    let Some(limit) = row_limit.filter(|&n| n > 0) else {
        return LimitRewriteResult {
            sql: sql.to_string(),
            applied_limit: None,
        };
    };

    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut i = 0_usize;
    let mut paren_depth = 0_usize;
    let mut first_token_checked = false;
    let mut is_query_expr = false;
    let mut has_top_level_limit = false;
    let mut trailing_semicolon_pos: Option<usize> = None;

    while i < len {
        let ch = bytes[i];

        if ch.is_ascii_whitespace() {
            i += 1;
            continue;
        }

        // Line comments: -- ... or # ...
        if (ch == b'-' && i + 1 < len && bytes[i + 1] == b'-') || ch == b'#' {
            i += if ch == b'#' { 1 } else { 2 };
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        // Block comments: /* ... */
        if ch == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < len && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(len);
            continue;
        }

        // Any real code token after a top-level semicolon means multi-statement script -> bail
        if trailing_semicolon_pos.is_some() {
            return LimitRewriteResult {
                sql: sql.to_string(),
                applied_limit: None,
            };
        }

        // Backticked identifier `...`
        if ch == b'`' {
            if !first_token_checked {
                return LimitRewriteResult {
                    sql: sql.to_string(),
                    applied_limit: None,
                };
            }
            i += 1;
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                    continue;
                }
                if bytes[i] == b'`' {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }

        // Triple-quoted string '''...''' or """..."""
        if (ch == b'\'' || ch == b'"')
            && i + 2 < len
            && bytes[i + 1] == ch
            && bytes[i + 2] == ch
        {
            if !first_token_checked {
                return LimitRewriteResult {
                    sql: sql.to_string(),
                    applied_limit: None,
                };
            }
            let quote = ch;
            i += 3;
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                    continue;
                }
                if i + 2 < len
                    && bytes[i] == quote
                    && bytes[i + 1] == quote
                    && bytes[i + 2] == quote
                {
                    i += 3;
                    break;
                }
                i += 1;
            }
            continue;
        }

        // Single or double-quoted string
        if ch == b'\'' || ch == b'"' {
            if !first_token_checked {
                return LimitRewriteResult {
                    sql: sql.to_string(),
                    applied_limit: None,
                };
            }
            let quote = ch;
            i += 1;
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                    continue;
                }
                if bytes[i] == quote {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }

        if ch == b'(' {
            if !first_token_checked {
                first_token_checked = true;
                is_query_expr = true;
            }
            paren_depth += 1;
            i += 1;
            continue;
        }

        if ch == b')' {
            paren_depth = paren_depth.saturating_sub(1);
            i += 1;
            continue;
        }

        if ch == b';' && paren_depth == 0 {
            trailing_semicolon_pos = Some(i);
            i += 1;
            continue;
        }

        if is_ident_start(ch) {
            let prev_is_dot = i > 0 && bytes[i - 1] == b'.';
            let start = i;
            while i < len && is_ident_cont(bytes[i]) {
                i += 1;
            }
            let word = &sql[start..i];

            if !first_token_checked {
                first_token_checked = true;
                is_query_expr = word.eq_ignore_ascii_case("SELECT")
                    || word.eq_ignore_ascii_case("WITH")
                    || word.eq_ignore_ascii_case("FROM");
                if !is_query_expr {
                    return LimitRewriteResult {
                        sql: sql.to_string(),
                        applied_limit: None,
                    };
                }
            } else if paren_depth == 0 && !prev_is_dot && word.eq_ignore_ascii_case("LIMIT") {
                has_top_level_limit = true;
            }
            continue;
        }

        if !first_token_checked {
            return LimitRewriteResult {
                sql: sql.to_string(),
                applied_limit: None,
            };
        }

        i += 1;
    }

    if !is_query_expr || has_top_level_limit {
        return LimitRewriteResult {
            sql: sql.to_string(),
            applied_limit: None,
        };
    }

    let rewritten = match trailing_semicolon_pos {
        Some(semi_idx) => {
            let before = sql[..semi_idx].trim_end();
            let after = &sql[semi_idx..];
            format!("{before}\nLIMIT {limit}{after}")
        }
        None => {
            let trimmed = sql.trim_end();
            format!("{trimmed}\nLIMIT {limit}")
        }
    };

    LimitRewriteResult {
        sql: rewritten,
        applied_limit: Some(limit),
    }
}

fn is_ident_start(ch: u8) -> bool {
    ch.is_ascii_alphabetic() || ch == b'_'
}

fn is_ident_cont(ch: u8) -> bool {
    ch.is_ascii_alphanumeric() || ch == b'_'
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appends_limit_before_semicolon_or_at_end() {
        let with_semi = apply_default_row_limit("SELECT * FROM t; -- trailing", Some(200));
        assert_eq!(with_semi.applied_limit, Some(200));
        assert_eq!(with_semi.sql, "SELECT * FROM t\nLIMIT 200; -- trailing");

        let without_semi = apply_default_row_limit("  WITH c AS (SELECT 1) SELECT * FROM c  ", Some(200));
        assert_eq!(without_semi.applied_limit, Some(200));
        assert_eq!(without_semi.sql, "  WITH c AS (SELECT 1) SELECT * FROM c\nLIMIT 200");
    }

    #[test]
    fn preserves_queries_with_existing_top_level_limit() {
        let q = "SELECT * FROM t ORDER BY id DESC limit 50 OFFSET 10;";
        let res = apply_default_row_limit(q, Some(200));
        assert_eq!(res.applied_limit, None);
        assert_eq!(res.sql, q);
    }

    #[test]
    fn ignores_limit_inside_ctes_strings_comments_backticks_and_dot_columns() {
        let q = "\
            -- limit 5 in comment\n\
            WITH top_one AS (SELECT * FROM a LIMIT 5)\n\
            SELECT 'limit 10' AS s, `limit`, t.limit\n\
            FROM top_one AS t;";
        let res = apply_default_row_limit(q, Some(200));
        assert_eq!(res.applied_limit, Some(200));
        assert!(res.sql.ends_with("\nLIMIT 200;"));
    }

    #[test]
    fn skips_ddl_dml_scripting_and_multi_statement_scripts() {
        for stmt in [
            "CREATE TEMP TABLE tmp AS SELECT * FROM t;",
            "INSERT INTO dest SELECT * FROM src;",
            "CALL BQ.ABORT_SESSION();",
            "SELECT 1; SELECT 2;",
            "BEGIN SELECT 1; END;",
        ] {
            let res = apply_default_row_limit(stmt, Some(200));
            assert_eq!(res.applied_limit, None, "should skip: {stmt}");
            assert_eq!(res.sql, stmt);
        }
    }

    #[test]
    fn handles_from_first_pipe_syntax_and_parenthesized_unions() {
        let pipe = "FROM `p.d.tbl` |> SELECT word";
        let res_pipe = apply_default_row_limit(pipe, Some(200));
        assert_eq!(res_pipe.applied_limit, Some(200));
        assert_eq!(res_pipe.sql, "FROM `p.d.tbl` |> SELECT word\nLIMIT 200");

        let union = "(SELECT 1) UNION ALL (SELECT 2);";
        let res_union = apply_default_row_limit(union, Some(200));
        assert_eq!(res_union.applied_limit, Some(200));
        assert_eq!(res_union.sql, "(SELECT 1) UNION ALL (SELECT 2)\nLIMIT 200;");
    }

    #[test]
    fn disables_rewrite_when_none_or_non_positive() {
        assert_eq!(apply_default_row_limit("SELECT 1", None).applied_limit, None);
        assert_eq!(apply_default_row_limit("SELECT 1", Some(0)).applied_limit, None);
        assert_eq!(apply_default_row_limit("SELECT 1", Some(-1)).applied_limit, None);
    }
}
