use crate::bigquery::types::{BqErrorProto, BqRestErrorEnvelope, SqlDiagnostic};
use regex::Regex;
use std::collections::HashSet;
use std::sync::LazyLock;

static LINE_COL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"at \[(\d+):(\d+)\]").expect("valid line:col regex"));

pub fn extract_line_col(message: &str) -> (Option<u32>, Option<u32>) {
    if let Some(caps) = LINE_COL_RE.captures(message) {
        let line = caps.get(1).and_then(|m| m.as_str().parse::<u32>().ok());
        let col = caps.get(2).and_then(|m| m.as_str().parse::<u32>().ok());
        return (line, col);
    }
    (None, None)
}

pub fn parse_rest_error_diagnostics(body: &str) -> (String, Vec<SqlDiagnostic>) {
    if let Ok(envelope) = serde_json::from_str::<BqRestErrorEnvelope>(body) {
        if let Some(err) = envelope.error {
            let top_message = err
                .message
                .clone()
                .unwrap_or_else(|| "BigQuery API request failed".to_string());
            let mut diags = Vec::new();
            let mut seen = HashSet::new();

            for item in &err.errors {
                if let Some(ref msg) = item.message {
                    let (line, column) = extract_line_col(msg);
                    let key = (line, column, msg.clone());
                    if seen.insert(key) {
                        diags.push(SqlDiagnostic {
                            line,
                            column,
                            message: msg.clone(),
                            reason: item.reason.clone(),
                        });
                    }
                }
            }

            if diags.is_empty() {
                let (line, column) = extract_line_col(&top_message);
                diags.push(SqlDiagnostic {
                    line,
                    column,
                    message: top_message.clone(),
                    reason: None,
                });
            }

            return (top_message, diags);
        }
    }

    let fallback = if body.trim().is_empty() {
        "BigQuery API request failed".to_string()
    } else {
        body.trim().to_string()
    };
    let (line, column) = extract_line_col(&fallback);
    (
        fallback.clone(),
        vec![SqlDiagnostic {
            line,
            column,
            message: fallback,
            reason: None,
        }],
    )
}

pub fn diagnostics_from_job_errors(
    error_result: Option<&BqErrorProto>,
    errors: &[BqErrorProto],
) -> Vec<SqlDiagnostic> {
    let mut diags = Vec::new();
    let mut seen = HashSet::new();

    for proto in error_result.into_iter().chain(errors.iter()) {
        if let Some(ref msg) = proto.message {
            let (line, column) = extract_line_col(msg);
            let key = (line, column, msg.clone());
            if seen.insert(key) {
                diags.push(SqlDiagnostic {
                    line,
                    column,
                    message: msg.clone(),
                    reason: proto.reason.clone(),
                });
            }
        }
    }

    diags
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_syntax_error_line_and_column() {
        let raw = r#"{
            "error": {
                "code": 400,
                "message": "Syntax error: Expected end of input but got keyword SELECT at [4:1]",
                "errors": [
                    {
                        "message": "Syntax error: Expected end of input but got keyword SELECT at [4:1]",
                        "domain": "global",
                        "reason": "invalidQuery"
                    }
                ]
            }
        }"#;
        let (msg, diags) = parse_rest_error_diagnostics(raw);
        assert!(msg.contains("at [4:1]"));
        assert_eq!(diags.len(), 1);
        assert_eq!(diags[0].line, Some(4));
        assert_eq!(diags[0].column, Some(1));
        assert_eq!(diags[0].reason.as_deref(), Some("invalidQuery"));
    }

    #[test]
    fn parses_non_positional_error_cleanly() {
        let raw = r#"{
            "error": {
                "code": 404,
                "message": "Not found: Table myproj:ds.missing",
                "errors": [
                    {
                        "message": "Not found: Table myproj:ds.missing",
                        "reason": "notFound"
                    }
                ]
            }
        }"#;
        let (_, diags) = parse_rest_error_diagnostics(raw);
        assert_eq!(diags.len(), 1);
        assert_eq!(diags[0].line, None);
        assert_eq!(diags[0].column, None);
        assert_eq!(diags[0].reason.as_deref(), Some("notFound"));
    }
}
