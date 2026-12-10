use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, WebviewWindow};

pub const OS_FILE_DROP_EVENT: &str = "betterquery://os-file-drop";
pub const OS_FILE_DROP_MESSAGE_TYPE: &str = "betterquery:os-file-drop";

#[derive(Debug, Deserialize)]
struct WebFileDropMessage {
    #[serde(rename = "type")]
    msg_type: String,
    #[serde(default)]
    pane: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OsFileDropEventPayload {
    pub paths: Vec<String>,
    pub pane: String,
}

/// Parses a WebView2 string/JSON message sent from the frontend on an OS file drop.
/// Accepts either a raw JSON object string or a JSON-encoded string literal (from `WebMessageAsJson`).
/// Returns `Some("left" | "right")` when the payload matches `OS_FILE_DROP_MESSAGE_TYPE`, else `None`.
pub fn parse_web_file_drop_message(raw: &str) -> Option<String> {
    let parsed = match serde_json::from_str::<WebFileDropMessage>(raw) {
        Ok(msg) => msg,
        Err(_) => {
            let unescaped: String = serde_json::from_str(raw).ok()?;
            serde_json::from_str::<WebFileDropMessage>(&unescaped).ok()?
        }
    };
    if parsed.msg_type != OS_FILE_DROP_MESSAGE_TYPE {
        return None;
    }
    let pane = match parsed.pane.as_deref() {
        Some("right") => "right",
        _ => "left",
    };
    Some(pane.to_string())
}

#[cfg(windows)]
pub fn install_os_file_drop_bridge(window: &WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs,
        ICoreWebView2WebMessageReceivedEventArgs2,
    };
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows_core::{Interface, PWSTR};

    let app_handle = window.app_handle().clone();
    let _ = window.with_webview(move |platform_webview| unsafe {
        let controller = platform_webview.controller();
        let Ok(webview2) = controller.CoreWebView2() else {
            return;
        };

        let handle = app_handle.clone();
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_sender, args| {
            let Some(args): Option<ICoreWebView2WebMessageReceivedEventArgs> = args else {
                return Ok(());
            };

            let message_raw = {
                let mut msg_pwstr = PWSTR::null();
                if args.TryGetWebMessageAsString(&mut msg_pwstr).is_ok() {
                    take_pwstr(msg_pwstr)
                } else {
                    let mut json_pwstr = PWSTR::null();
                    if args.WebMessageAsJson(&mut json_pwstr).is_err() {
                        return Ok(());
                    }
                    take_pwstr(json_pwstr)
                }
            };
            let Some(pane) = parse_web_file_drop_message(&message_raw) else {
                return Ok(());
            };

            let Ok(args2) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>() else {
                let _ = handle.emit(
                    OS_FILE_DROP_EVENT,
                    OsFileDropEventPayload {
                        paths: Vec::new(),
                        pane,
                    },
                );
                return Ok(());
            };

            let mut paths = Vec::new();
            if let Ok(objects) = args2.AdditionalObjects() {
                let mut count = 0_u32;
                if objects.Count(&mut count).is_ok() {
                    for idx in 0..count {
                        if let Ok(item) = objects.GetValueAtIndex(idx) {
                            if let Ok(file_obj) = item.cast::<ICoreWebView2File>() {
                                let mut path_pwstr = PWSTR::null();
                                if file_obj.Path(&mut path_pwstr).is_ok() {
                                    let path_str = take_pwstr(path_pwstr);
                                    let trimmed = path_str.trim();
                                    if !trimmed.is_empty() {
                                        paths.push(trimmed.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }

            let _ = handle.emit(OS_FILE_DROP_EVENT, OsFileDropEventPayload { paths, pane });
            Ok(())
        }));

        let mut token = 0_i64;
        let _ = webview2.add_WebMessageReceived(&handler, &mut token);
    });
}

#[cfg(not(windows))]
pub fn install_os_file_drop_bridge(_window: &WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_left_and_right_drop_messages() {
        assert_eq!(
            parse_web_file_drop_message(
                r#"{"type":"betterquery:os-file-drop","pane":"left"}"#
            ),
            Some("left".to_string())
        );
        assert_eq!(
            parse_web_file_drop_message(
                r#"{"type":"betterquery:os-file-drop","pane":"right"}"#
            ),
            Some("right".to_string())
        );
    }

    #[test]
    fn defaults_missing_or_unrecognized_pane_to_left() {
        assert_eq!(
            parse_web_file_drop_message(r#"{"type":"betterquery:os-file-drop"}"#),
            Some("left".to_string())
        );
        assert_eq!(
            parse_web_file_drop_message(
                r#"{"type":"betterquery:os-file-drop","pane":"center"}"#
            ),
            Some("left".to_string())
        );
    }

    #[test]
    fn parses_json_encoded_string_literal_messages() {
        assert_eq!(
            parse_web_file_drop_message(
                r#""{\"type\":\"betterquery:os-file-drop\",\"pane\":\"right\"}""#
            ),
            Some("right".to_string())
        );
        assert_eq!(
            parse_web_file_drop_message(r#""{\"type\":\"betterquery:os-file-drop\"}""#),
            Some("left".to_string())
        );
    }

    #[test]
    fn rejects_unrelated_or_malformed_web_messages() {
        assert_eq!(parse_web_file_drop_message(r#"{"type":"other"}"#), None);
        assert_eq!(parse_web_file_drop_message(r#""{\"type\":\"other\"}""#), None);
        assert_eq!(parse_web_file_drop_message("not-json"), None);
    }
}
