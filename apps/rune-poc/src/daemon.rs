#![forbid(unsafe_code)]

//! Background synchronous WebSocket worker for the MusePi daemon.
//!
//! Uses `tungstenite` directly on one dedicated thread (no `tokio` runtime) so
//! the POC stays minimal and pushes state transitions cleanly via
//! `rune::AppHandle::update`.

use std::collections::HashMap;
use std::io::ErrorKind;
use std::net::TcpStream;
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Error as WsError, Message, WebSocket, connect};

use crate::protocol::{
    ActiveTool, ChatMessage, DaemonEndpoint, IncomingFrame, SessionSummary, make_rpc_request,
    parse_incoming_frame, parse_session_list, parse_subscribe_initial,
};

pub enum DaemonCmd {
    ListSessions,
    Subscribe(String),
    Unsubscribe(String),
    CreateAndSend {
        draft_id: String,
        text: String,
    },
    SendPrompt {
        session_id: String,
        text: String,
    },
    Abort(String),
    Shutdown,
}

#[derive(Clone, Debug)]
pub enum DaemonEvent {
    Connected(String),
    Disconnected(String),
    Sessions(Vec<SessionSummary>),
    Subscribed {
        session_id: String,
        messages: Vec<ChatMessage>,
        active_tools: Vec<ActiveTool>,
        working: bool,
    },
    Promoted {
        draft_id: String,
        session_id: String,
    },
    Entry(ChatMessage),
    StreamAssistant {
        text: String,
        done: bool,
    },
    ToolStart(ActiveTool),
    ToolEnd(String),
    Working(bool),
    Notice(String),
}

enum PendingKind {
    ListSessions,
    Subscribe(String),
    CreateAndSend { draft_id: String, text: String },
    RefreshListAfterSend,
    Ignore,
}

pub struct DaemonClient {
    tx: Sender<DaemonCmd>,
}

impl DaemonClient {
    pub fn spawn(
        endpoint: DaemonEndpoint,
        on_event: impl Fn(DaemonEvent) + Send + Sync + 'static,
    ) -> Self {
        let (tx, rx) = mpsc::channel();
        thread::Builder::new()
            .name("musepi-rune-ws".to_owned())
            .spawn(move || run_worker(endpoint, rx, on_event))
            .expect("spawn daemon ws worker");
        Self { tx }
    }

    pub fn send(&self, cmd: DaemonCmd) {
        let _ = self.tx.send(cmd);
    }
}

impl Drop for DaemonClient {
    fn drop(&mut self) {
        let _ = self.tx.send(DaemonCmd::Shutdown);
    }
}

fn client_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("rune-poc-{}-{nanos:x}", std::process::id())
}

fn send_rpc(
    ws: &mut WebSocket<MaybeTlsStream<TcpStream>>,
    seq: &mut u64,
    pending: &mut HashMap<u64, PendingKind>,
    method: &str,
    params: Value,
    kind: PendingKind,
) -> Result<(), WsError> {
    *seq += 1;
    let id = *seq;
    pending.insert(id, kind);
    ws.send(Message::Text(make_rpc_request(id, method, params).into()))
}

fn set_read_timeout(ws: &mut WebSocket<MaybeTlsStream<TcpStream>>, timeout: Duration) {
    if let MaybeTlsStream::Plain(sock) = ws.get_mut() {
        let _ = sock.set_read_timeout(Some(timeout));
        let _ = sock.set_nodelay(true);
    }
}

fn run_worker(
    endpoint: DaemonEndpoint,
    rx: Receiver<DaemonCmd>,
    on_event: impl Fn(DaemonEvent) + Send + Sync + 'static,
) {
    let url = endpoint.connect_url();
    let (mut ws, _) = match connect(url.as_str()) {
        Ok(pair) => pair,
        Err(err) => {
            on_event(DaemonEvent::Disconnected(format!(
                "连接 {} 失败: {err}",
                endpoint.source
            )));
            return;
        }
    };
    set_read_timeout(&mut ws, Duration::from_millis(25));
    on_event(DaemonEvent::Connected(endpoint.source.clone()));

    let mut seq = 0u64;
    let mut pending: HashMap<u64, PendingKind> = HashMap::new();
    let cid = client_id();
    let mut req_seq = 0u64;

    if let Err(err) = send_rpc(
        &mut ws,
        &mut seq,
        &mut pending,
        "session.list",
        json!({}),
        PendingKind::ListSessions,
    ) {
        on_event(DaemonEvent::Disconnected(format!("发送 session.list 失败: {err}")));
        return;
    }

    loop {
        loop {
            match rx.try_recv() {
                Ok(DaemonCmd::Shutdown) => {
                    let _ = ws.close(None);
                    return;
                }
                Ok(DaemonCmd::ListSessions) => {
                    let _ = send_rpc(
                        &mut ws,
                        &mut seq,
                        &mut pending,
                        "session.list",
                        json!({}),
                        PendingKind::ListSessions,
                    );
                }
                Ok(DaemonCmd::Subscribe(session_id)) => {
                    let _ = send_rpc(
                        &mut ws,
                        &mut seq,
                        &mut pending,
                        "session.subscribe",
                        json!({ "sessionId": session_id }),
                        PendingKind::Subscribe(session_id),
                    );
                }
                Ok(DaemonCmd::Unsubscribe(session_id)) => {
                    let _ = send_rpc(
                        &mut ws,
                        &mut seq,
                        &mut pending,
                        "session.unsubscribe",
                        json!({ "sessionId": session_id }),
                        PendingKind::Ignore,
                    );
                }
                Ok(DaemonCmd::CreateAndSend { draft_id, text }) => {
                    let _ = send_rpc(
                        &mut ws,
                        &mut seq,
                        &mut pending,
                        "session.create",
                        json!({}),
                        PendingKind::CreateAndSend { draft_id, text },
                    );
                }
                Ok(DaemonCmd::SendPrompt { session_id, text }) => {
                    req_seq += 1;
                    let _ = send_rpc(
                        &mut ws,
                        &mut seq,
                        &mut pending,
                        "session.send",
                        json!({
                            "sessionId": session_id,
                            "text": text,
                            "clientId": cid,
                            "clientRequestId": format!("{cid}-{req_seq}"),
                            "deliverAs": "prompt",
                        }),
                        PendingKind::Ignore,
                    );
                }
                Ok(DaemonCmd::Abort(session_id)) => {
                    let _ = send_rpc(
                        &mut ws,
                        &mut seq,
                        &mut pending,
                        "session.abort",
                        json!({ "sessionId": session_id, "clearQueue": true }),
                        PendingKind::Ignore,
                    );
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    let _ = ws.close(None);
                    return;
                }
            }
        }

        match ws.read() {
            Ok(Message::Text(text)) => match parse_incoming_frame(text.as_str()) {
                IncomingFrame::RpcResponse { id, result, error } => {
                    let kind = pending.remove(&id).unwrap_or(PendingKind::Ignore);
                    if let Some(err) = error {
                        on_event(DaemonEvent::Notice(err));
                        continue;
                    }
                    let val = result.unwrap_or(Value::Null);
                    match kind {
                        PendingKind::ListSessions | PendingKind::RefreshListAfterSend => {
                            on_event(DaemonEvent::Sessions(parse_session_list(&val)));
                        }
                        PendingKind::Subscribe(session_id) => {
                            let (messages, active_tools, working) = parse_subscribe_initial(&val);
                            on_event(DaemonEvent::Subscribed {
                                session_id,
                                messages,
                                active_tools,
                                working,
                            });
                        }
                        PendingKind::CreateAndSend { draft_id, text } => {
                            let sid = val
                                .get("sessionId")
                                .or_else(|| val.get("id"))
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned();
                            if sid.is_empty() {
                                on_event(DaemonEvent::Notice(
                                    "session.create 未返回 sessionId".to_owned(),
                                ));
                                continue;
                            }
                            on_event(DaemonEvent::Promoted {
                                draft_id,
                                session_id: sid.clone(),
                            });
                            let _ = send_rpc(
                                &mut ws,
                                &mut seq,
                                &mut pending,
                                "session.subscribe",
                                json!({ "sessionId": sid }),
                                PendingKind::Subscribe(sid.clone()),
                            );
                            req_seq += 1;
                            let _ = send_rpc(
                                &mut ws,
                                &mut seq,
                                &mut pending,
                                "session.send",
                                json!({
                                    "sessionId": sid,
                                    "text": text,
                                    "clientId": cid,
                                    "clientRequestId": format!("{cid}-{req_seq}"),
                                    "deliverAs": "prompt",
                                }),
                                PendingKind::Ignore,
                            );
                            let _ = send_rpc(
                                &mut ws,
                                &mut seq,
                                &mut pending,
                                "session.list",
                                json!({}),
                                PendingKind::RefreshListAfterSend,
                            );
                        }
                        PendingKind::Ignore => {}
                    }
                }
                IncomingFrame::Entry(msg) => on_event(DaemonEvent::Entry(msg)),
                IncomingFrame::StreamAssistant { text, done } => {
                    on_event(DaemonEvent::StreamAssistant { text, done });
                }
                IncomingFrame::ToolStart(tool) => on_event(DaemonEvent::ToolStart(tool)),
                IncomingFrame::ToolEnd { id } => on_event(DaemonEvent::ToolEnd(id)),
                IncomingFrame::AgentStart => on_event(DaemonEvent::Working(true)),
                IncomingFrame::AgentEnd => on_event(DaemonEvent::Working(false)),
                IncomingFrame::StateWorking(w) => on_event(DaemonEvent::Working(w)),
                IncomingFrame::StreamEnd(reason) => on_event(DaemonEvent::Disconnected(reason)),
                IncomingFrame::Notice(msg) => on_event(DaemonEvent::Notice(msg)),
                IncomingFrame::Ignored => {}
            },
            Ok(Message::Ping(p)) => {
                let _ = ws.send(Message::Pong(p));
            }
            Ok(Message::Close(_)) => {
                on_event(DaemonEvent::Disconnected("daemon 关闭了连接".to_owned()));
                return;
            }
            Ok(_) => {}
            Err(WsError::Io(e))
                if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            Err(err) => {
                on_event(DaemonEvent::Disconnected(format!("WS 断开: {err}")));
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    use tungstenite::accept_hdr;
    use tungstenite::handshake::server::{Request, Response};

    use super::*;

    #[test]
    fn loopback_ws_handshake_list_promote_subscribe_and_send() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let port = listener.local_addr().expect("addr").port();
        let captured_query = Arc::new(Mutex::new(String::new()));
        let captured_methods = Arc::new(Mutex::new(Vec::<String>::new()));

        let cq = Arc::clone(&captured_query);
        let cm = Arc::clone(&captured_methods);
        let server = thread::spawn(move || {
            let (tcp, _) = listener.accept().expect("accept");
            let mut ws = accept_hdr(tcp, |req: &Request, res: Response| {
                *cq.lock().expect("lock") = req.uri().query().unwrap_or("").to_owned();
                Ok(res)
            })
            .expect("ws accept");

            for _ in 0..5 {
                let Message::Text(raw) = ws.read().expect("read") else {
                    continue;
                };
                let v: Value = serde_json::from_str(raw.as_str()).expect("json");
                let id = v["id"].as_u64().expect("id");
                let method = v["method"].as_str().expect("method").to_owned();
                cm.lock().expect("lock").push(method.clone());
                let resp = match method.as_str() {
                    "session.list" => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": [{"id": "sess-1", "title": "演示会话", "messageCount": 2, "working": false}]
                    }),
                    "session.create" => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {"sessionId": "sess-new"}
                    }),
                    "session.subscribe" => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {"initial": {"entries": [], "activeTools": [], "state": {"isStreaming": false}}}
                    }),
                    "session.send" => {
                        ws.send(Message::Text(
                            json!({
                                "kind": "entry",
                                "seq": 1,
                                "payload": {
                                    "id": "m1",
                                    "type": "message",
                                    "message": {"role": "assistant", "content": [{"type": "text", "text": "收到！"}]}
                                }
                            })
                            .to_string()
                            .into(),
                        ))
                        .expect("push entry");
                        json!({"jsonrpc": "2.0", "id": id, "result": {"ok": true}})
                    }
                    _ => json!({"jsonrpc": "2.0", "id": id, "result": {}}),
                };
                ws.send(Message::Text(resp.to_string().into())).expect("send");
            }
        });

        let events = Arc::new(Mutex::new(Vec::<DaemonEvent>::new()));
        let ev_tx = Arc::clone(&events);
        let client = DaemonClient::spawn(
            DaemonEndpoint {
                ws_url: format!("ws://127.0.0.1:{port}"),
                token: Some("tok-123".to_owned()),
                source: "loopback-test".to_owned(),
            },
            move |ev| ev_tx.lock().expect("lock").push(ev),
        );

        thread::sleep(Duration::from_millis(80));
        client.send(DaemonCmd::CreateAndSend {
            draft_id: "draft-1".to_owned(),
            text: "测试消息".to_owned(),
        });

        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while std::time::Instant::now() < deadline {
            let guard = events.lock().expect("lock");
            if guard.iter().any(|e| matches!(e, DaemonEvent::Entry(_))) {
                break;
            }
            drop(guard);
            thread::sleep(Duration::from_millis(20));
        }
        client.send(DaemonCmd::Shutdown);
        server.join().expect("server join");

        assert_eq!(*captured_query.lock().expect("lock"), "token=tok-123");
        let methods = captured_methods.lock().expect("lock").clone();
        assert!(methods.contains(&"session.list".to_owned()));
        assert!(methods.contains(&"session.create".to_owned()));
        assert!(methods.contains(&"session.subscribe".to_owned()));
        assert!(methods.contains(&"session.send".to_owned()));
        let got = events.lock().expect("lock");
        assert!(got.iter().any(|e| matches!(
            e,
            DaemonEvent::Promoted { draft_id, session_id }
                if draft_id == "draft-1" && session_id == "sess-new"
        )));
    }
}
