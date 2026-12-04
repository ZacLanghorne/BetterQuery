use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::{mpsc, oneshot, Mutex};

pub type NotificationHandler = Arc<dyn Fn(String, Value) + Send + Sync>;
pub type ServerRequestHandler = Arc<dyn Fn(String, Value) -> Value + Send + Sync>;
type PendingRequests = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;

pub fn encode_lsp_message(payload: &Value) -> Result<Vec<u8>, String> {
    let body = serde_json::to_vec(payload).map_err(|e| format!("JSON serialize failed: {e}"))?;
    let header = format!("Content-Length: {}\r\n\r\n", body.len());
    let mut out = Vec::with_capacity(header.len() + body.len());
    out.extend_from_slice(header.as_bytes());
    out.extend_from_slice(&body);
    Ok(out)
}

pub async fn read_lsp_message<R: AsyncBufRead + Unpin>(
    reader: &mut R,
) -> Result<Option<Value>, String> {
    let mut content_length: Option<usize> = None;

    loop {
        let mut line = String::new();
        let bytes_read = reader
            .read_line(&mut line)
            .await
            .map_err(|e| format!("Failed reading LSP header: {e}"))?;

        if bytes_read == 0 {
            return Ok(None);
        }

        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }

        if let Some((name, val)) = trimmed.split_once(':') {
            if name.eq_ignore_ascii_case("Content-Length") {
                let parsed = val
                    .trim()
                    .parse::<usize>()
                    .map_err(|e| format!("Invalid Content-Length header '{val}': {e}"))?;
                content_length = Some(parsed);
            }
        }
    }

    let len = content_length.ok_or_else(|| "Missing Content-Length header in LSP frame".to_string())?;
    let mut body = vec![0u8; len];
    reader
        .read_exact(&mut body)
        .await
        .map_err(|e| format!("Failed reading LSP body ({len} bytes): {e}"))?;

    let val: Value = serde_json::from_slice(&body)
        .map_err(|e| format!("Invalid JSON in LSP payload: {e}"))?;
    Ok(Some(val))
}

async fn write_lsp_message<W: AsyncWrite + Unpin>(
    writer: &mut W,
    payload: &Value,
) -> Result<(), String> {
    let frame = encode_lsp_message(payload)?;
    writer
        .write_all(&frame)
        .await
        .map_err(|e| format!("Failed writing LSP stdin: {e}"))?;
    writer
        .flush()
        .await
        .map_err(|e| format!("Failed flushing LSP stdin: {e}"))?;
    Ok(())
}

pub struct LspClient {
    stdin: Arc<Mutex<ChildStdin>>,
    next_id: AtomicU64,
    pending: PendingRequests,
    active_cancellable: Arc<Mutex<HashMap<String, u64>>>,
    _child: Mutex<Child>,
    reader_task: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

impl LspClient {
    pub fn from_child(
        mut child: Child,
        on_notification: NotificationHandler,
        on_server_request: ServerRequestHandler,
        on_exit: Arc<dyn Fn(Option<String>) + Send + Sync>,
    ) -> Result<Self, String> {
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Copilot language server stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Copilot language server stdout unavailable".to_string())?;
        let stderr = child.stderr.take();

        if let Some(stderr_pipe) = stderr {
            tokio::spawn(async move {
                let mut err_reader = BufReader::new(stderr_pipe);
                let mut buf = String::new();
                while let Ok(n) = err_reader.read_line(&mut buf).await {
                    if n == 0 {
                        break;
                    }
                    buf.clear();
                }
            });
        }

        let stdin_arc = Arc::new(Mutex::new(stdin));
        let pending: PendingRequests = Arc::new(Mutex::new(HashMap::new()));
        let active_cancellable: Arc<Mutex<HashMap<String, u64>>> =
            Arc::new(Mutex::new(HashMap::new()));

        let (reply_tx, mut reply_rx) = mpsc::unbounded_channel::<Value>();
        let stdin_writer_clone = Arc::clone(&stdin_arc);
        tokio::spawn(async move {
            while let Some(msg) = reply_rx.recv().await {
                let mut guard = stdin_writer_clone.lock().await;
                if write_lsp_message(&mut *guard, &msg).await.is_err() {
                    break;
                }
            }
        });

        let pending_reader = Arc::clone(&pending);
        let reader_handle = tokio::spawn(async move {
            let mut buf_reader = BufReader::new(stdout);
            let exit_reason: Option<String>;

            loop {
                match read_lsp_message(&mut buf_reader).await {
                    Ok(Some(msg)) => {
                        let has_id = msg.get("id").and_then(|v| v.as_u64());
                        let method = msg.get("method").and_then(|v| v.as_str()).map(str::to_string);

                        match (has_id, method) {
                            // Response to a client request
                            (Some(id), None) => {
                                let tx = {
                                    let mut guard = pending_reader.lock().await;
                                    guard.remove(&id)
                                };
                                if let Some(tx) = tx {
                                    if let Some(err_val) = msg.get("error") {
                                        let err_msg = err_val
                                            .get("message")
                                            .and_then(|m| m.as_str())
                                            .unwrap_or("LSP error")
                                            .to_string();
                                        let code = err_val
                                            .get("code")
                                            .and_then(|c| c.as_i64())
                                            .map(|c| format!(" ({c})"))
                                            .unwrap_or_default();
                                        let _ = tx.send(Err(format!("{err_msg}{code}")));
                                    } else {
                                        let result = msg.get("result").cloned().unwrap_or(Value::Null);
                                        let _ = tx.send(Ok(result));
                                    }
                                }
                            }
                            // Server-to-client request: answer immediately so server never stalls
                            (Some(id), Some(req_method)) => {
                                let params = msg.get("params").cloned().unwrap_or(Value::Null);
                                let reply_result = on_server_request(req_method, params);
                                let _ = reply_tx.send(json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "result": reply_result,
                                }));
                            }
                            // Notification from server
                            (None, Some(notif_method)) => {
                                let params = msg.get("params").cloned().unwrap_or(Value::Null);
                                on_notification(notif_method, params);
                            }
                            (None, None) => {}
                        }
                    }
                    Ok(None) => {
                        exit_reason = Some("Copilot language server exited".to_string());
                        break;
                    }
                    Err(err) => {
                        exit_reason = Some(err);
                        break;
                    }
                }
            }

            let mut guard = pending_reader.lock().await;
            for (_, tx) in guard.drain() {
                let _ = tx.send(Err("Copilot language server connection closed".to_string()));
            }
            on_exit(exit_reason);
        });

        Ok(Self {
            stdin: stdin_arc,
            next_id: AtomicU64::new(1),
            pending,
            active_cancellable,
            _child: Mutex::new(child),
            reader_task: Mutex::new(Some(reader_handle)),
        })
    }

    pub async fn send_notification(&self, method: &str, params: Value) -> Result<(), String> {
        let payload = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });
        let mut guard = self.stdin.lock().await;
        write_lsp_message(&mut *guard, &payload).await
    }

    pub async fn cancel_request(&self, id: u64) {
        let _ = self
            .send_notification("$/cancelRequest", json!({ "id": id }))
            .await;
    }

    /// Cancels an active in-flight request tracked under `cancel_key` and immediately
    /// unblocks its waiting channel so stale inline completions exit without waiting.
    pub async fn cancel_by_key(&self, cancel_key: &str) {
        let id_opt = {
            let mut guard = self.active_cancellable.lock().await;
            guard.remove(cancel_key)
        };
        if let Some(id) = id_opt {
            self.cancel_request(id).await;
            let tx_opt = {
                let mut guard = self.pending.lock().await;
                guard.remove(&id)
            };
            if let Some(tx) = tx_opt {
                let _ = tx.send(Err("Request cancelled (-32800)".to_string()));
            }
        }
    }

    pub async fn send_request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        self.send_request_cancellable(None, method, params, timeout)
            .await
    }

    pub async fn send_request_cancellable(
        &self,
        cancel_key: Option<&str>,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);

        if let Some(key) = cancel_key {
            let prev = {
                let mut guard = self.active_cancellable.lock().await;
                guard.insert(key.to_string(), id)
            };
            if let Some(prev_id) = prev {
                self.cancel_request(prev_id).await;
            }
        }

        let (tx, rx) = oneshot::channel();
        {
            let mut guard = self.pending.lock().await;
            guard.insert(id, tx);
        }

        let payload = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });

        if let Err(err) = {
            let mut guard = self.stdin.lock().await;
            write_lsp_message(&mut *guard, &payload).await
        } {
            let mut guard = self.pending.lock().await;
            guard.remove(&id);
            return Err(err);
        }

        let result = match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("Copilot request channel closed".to_string()),
            Err(_) => {
                {
                    let mut guard = self.pending.lock().await;
                    guard.remove(&id);
                }
                self.cancel_request(id).await;
                Err(format!("Copilot request '{method}' timed out"))
            }
        };

        if let Some(key) = cancel_key {
            let mut guard = self.active_cancellable.lock().await;
            if guard.get(key) == Some(&id) {
                guard.remove(key);
            }
        }

        result
    }

    pub async fn shutdown(&self) {
        let _ = self
            .send_request("shutdown", Value::Null, Duration::from_secs(2))
            .await;
        let _ = self.send_notification("exit", Value::Null).await;
        if let Some(handle) = self.reader_task.lock().await.take() {
            handle.abort();
        }
        let mut child = self._child.lock().await;
        let _ = child.kill().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::BufReader;

    #[test]
    fn encodes_content_length_frame_with_utf8() {
        let payload = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping", "text": "€" });
        let bytes = encode_lsp_message(&payload).unwrap();
        let text = String::from_utf8(bytes.clone()).unwrap();
        let body_bytes = serde_json::to_vec(&payload).unwrap();
        assert!(text.starts_with(&format!("Content-Length: {}\r\n\r\n", body_bytes.len())));
    }

    #[tokio::test]
    async fn parses_back_to_back_lsp_messages() {
        let m1 = encode_lsp_message(&json!({"jsonrpc":"2.0","id":1,"result":{"ok":true}})).unwrap();
        let m2 = encode_lsp_message(&json!({"jsonrpc":"2.0","method":"$/progress","params":{"n":2}})).unwrap();
        let mut combined = Vec::new();
        combined.extend_from_slice(&m1);
        combined.extend_from_slice(&m2);

        let mut reader = BufReader::new(&combined[..]);
        let parsed1 = read_lsp_message(&mut reader).await.unwrap().unwrap();
        let parsed2 = read_lsp_message(&mut reader).await.unwrap().unwrap();
        let eof = read_lsp_message(&mut reader).await.unwrap();

        assert_eq!(parsed1["id"], 1);
        assert_eq!(parsed1["result"]["ok"], true);
        assert_eq!(parsed2["method"], "$/progress");
        assert_eq!(parsed2["params"]["n"], 2);
        assert!(eof.is_none());
    }

    #[tokio::test]
    async fn errors_when_content_length_missing() {
        let raw = b"Content-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n{}";
        let mut reader = BufReader::new(&raw[..]);
        let res = read_lsp_message(&mut reader).await;
        assert!(res.is_err());
    }
}
