#![forbid(unsafe_code)]

//! Application state for the thin MusePi Rune POC.
//!
//! Mirrors OpenCode (Rune)'s unified `Route::Draft` -> `Route::Session`
//! architecture: both empty state and active session share one `composer`
//! state and element key so the first prompt flies into the transcript without
//! unmounting or remounting the editor.

use rune::{TextEdit, Tx, WindowBackdrop};

use crate::daemon::{DaemonClient, DaemonCmd, DaemonEvent};
use crate::protocol::{ActiveTool, ChatMessage, MessageRole, SessionSummary};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Route {
    Draft(String),
    Session(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ConnStatus {
    Disconnected(String),
    Connected(String),
}

pub struct State {
    pub route: Route,
    pub conn: ConnStatus,
    pub daemon: Option<DaemonClient>,
    pub sessions: Vec<SessionSummary>,
    pub messages: Vec<ChatMessage>,
    pub stream_text: Option<String>,
    pub active_tools: Vec<ActiveTool>,
    pub working: bool,
    pub fixture_mode: bool,
    pub dark: bool,
    pub window_focused: bool,
    pub backdrop: WindowBackdrop,
    pub composer: TextEdit,
    pub next_local_seq: u64,
    pub notice: Option<String>,
    pub list_version: u64,
    pub last_submit_note: String,
    pub launch_token: Option<String>,
    pub launch_seq: u64,
    pub ime_probe_text: String,
}

impl State {
    pub fn new() -> Self {
        Self {
            route: Route::Draft("draft-1".to_owned()),
            conn: ConnStatus::Disconnected(
                "未连接 daemon（传 --daemon-dir / --ws-url / MUSEPI_DAEMON_DIR 接入，或加载压测样本）"
                    .to_owned(),
            ),
            daemon: None,
            sessions: Vec::new(),
            messages: Vec::new(),
            stream_text: None,
            active_tools: Vec::new(),
            working: false,
            fixture_mode: false,
            dark: true,
            window_focused: true,
            backdrop: WindowBackdrop::None,
            composer: TextEdit::new(""),
            next_local_seq: 1,
            notice: None,
            list_version: 1,
            last_submit_note: "就绪 — Enter 发送（IME 组字期间不会误发送），Shift+Enter 换行".to_owned(),
            launch_token: None,
            launch_seq: 0,
            ime_probe_text: String::new(),
        }
    }

    pub fn active_session_id(&self) -> Option<&str> {
        match &self.route {
            Route::Session(id) => Some(id.as_str()),
            Route::Draft(_) => None,
        }
    }

    pub fn active_launch_key(&self) -> Option<String> {
        self.launch_token.clone()
    }

    pub fn bump_list(&mut self) {
        self.list_version = self.list_version.wrapping_add(1);
    }

    pub fn new_draft(&mut self) {
        if let (Some(daemon), Some(old_id)) = (&self.daemon, self.active_session_id()) {
            daemon.send(DaemonCmd::Unsubscribe(old_id.to_owned()));
        }
        self.next_local_seq += 1;
        self.route = Route::Draft(format!("draft-{}", self.next_local_seq));
        self.messages.clear();
        self.stream_text = None;
        self.active_tools.clear();
        self.working = false;
        self.fixture_mode = false;
        self.launch_token = None;
        self.notice = None;
        self.bump_list();
    }

    pub fn select_session(&mut self, id: String) {
        if self.active_session_id() == Some(id.as_str()) {
            return;
        }
        if let (Some(daemon), Some(old_id)) = (&self.daemon, self.active_session_id()) {
            daemon.send(DaemonCmd::Unsubscribe(old_id.to_owned()));
        }
        self.route = Route::Session(id.clone());
        self.messages.clear();
        self.stream_text = None;
        self.active_tools.clear();
        self.working = false;
        self.fixture_mode = false;
        self.launch_token = None;
        self.bump_list();
        if let Some(daemon) = &self.daemon {
            daemon.send(DaemonCmd::Subscribe(id));
        } else if id.starts_with("fixture-") {
            self.load_fixture_turns(240);
        }
    }

    /// Submit from the single shared composer.
    /// When currently in `Route::Draft`, promotes in place to `Route::Session`
    /// while tagging the newly appended user message with the composer's
    /// `.matched(...)` token so Rune flies it directly into the transcript.
    pub fn submit_composer(&mut self, tx: &mut Tx) {
        let text = self.composer.text.trim().to_owned();
        if text.is_empty() {
            return;
        }
        self.launch_seq += 1;
        let flight_key = format!("prompt-flight-{}", self.launch_seq);
        self.launch_token = Some(flight_key.clone());
        self.composer.clear();
        self.ime_probe_text.clear();
        self.last_submit_note = format!("已发送 {} 字（matched={flight_key}）", text.chars().count());

        let local_id = format!("local-u-{}", self.launch_seq);
        self.messages.push(ChatMessage {
            id: local_id,
            role: MessageRole::User,
            text: text.clone(),
            rev: 1,
            launch_key: Some(flight_key),
        });
        self.bump_list();
        tx.scroll_to("transcript-scroll", 0.0, 1_000_000.0);

        match (&self.route, &self.daemon) {
            (Route::Draft(draft_id), Some(daemon)) => {
                let draft_id = draft_id.clone();
                daemon.send(DaemonCmd::CreateAndSend { draft_id, text });
            }
            (Route::Session(session_id), Some(daemon)) if !self.fixture_mode => {
                daemon.send(DaemonCmd::SendPrompt {
                    session_id: session_id.clone(),
                    text,
                });
            }
            (Route::Draft(_), None) => {
                let promoted = format!("fixture-promoted-{}", self.launch_seq);
                self.route = Route::Session(promoted.clone());
                self.fixture_mode = true;
                self.sessions.insert(
                    0,
                    SessionSummary {
                        id: promoted,
                        title: text.chars().take(24).collect(),
                        cwd: Some("fixture://local-poc".to_owned()),
                        message_count: self.messages.len(),
                        working: false,
                    },
                );
                self.messages.push(ChatMessage {
                    id: format!("local-a-{}", self.launch_seq),
                    role: MessageRole::Assistant,
                    text: format!(
                        "[本地回显 · 未连接 daemon] 收到：{text}\n\n空态 Draft 已原地晋升为 Session，输入框 `.key(\"composer\")` 未卸载重建。"
                    ),
                    rev: 1,
                    launch_key: None,
                });
                self.bump_list();
            }
            (Route::Session(_), _) => {
                self.messages.push(ChatMessage {
                    id: format!("local-a-{}", self.launch_seq),
                    role: MessageRole::Assistant,
                    text: format!(
                        "[压测样本本地回显] 收到：{text}\n当前共 {} 条消息（由 `El::virtual_rows` + `memo` 按可视窗口挂载）。",
                        self.messages.len() + 1
                    ),
                    rev: 1,
                    launch_key: None,
                });
                self.bump_list();
            }
        }
    }

    pub fn load_fixture_turns(&mut self, turns: usize) {
        let sid = "fixture-long-240".to_owned();
        if !self.sessions.iter().any(|s| s.id == sid) {
            self.sessions.insert(
                0,
                SessionSummary {
                    id: sid.clone(),
                    title: format!("压测样本 · {turns} 轮长会话"),
                    cwd: Some("fixture://local-poc".to_owned()),
                    message_count: turns * 2,
                    working: false,
                },
            );
        }
        self.route = Route::Session(sid);
        self.fixture_mode = true;
        self.active_tools.clear();
        self.stream_text = None;
        self.working = false;
        self.messages.clear();
        self.messages.reserve(turns * 2);
        for i in 1..=turns {
            self.messages.push(ChatMessage {
                id: format!("fx-u-{i}"),
                role: MessageRole::User,
                text: format!(
                    "第 {i}/{turns} 轮：检查 virtual_rows 滚动帧率与中文排版换行表现，对比 Electron DOM 重排开销。"
                ),
                rev: 1,
                launch_key: None,
            });
            let body = if i % 4 == 0 {
                format!(
                    "第 {i} 轮回复 [压测样本]：当前挂载窗口仅实例化可见行 + overscan。已验证：1) `memo` 跳过未变更消息树；2) `GrowthSpec` 使用解析弹簧推进高度；3) 中文输入法组字 (`is_composing`) 期间拦截 Enter 误发送。"
                )
            } else {
                format!(
                    "第 {i} 轮回复 [压测样本]：模拟工具调用 `read` / `rg` 完成，输出 128B 实例化 uber-quad 管线渲染统计。"
                )
            };
            self.messages.push(ChatMessage {
                id: format!("fx-a-{i}"),
                role: if i % 5 == 0 {
                    MessageRole::Tool
                } else {
                    MessageRole::Assistant
                },
                text: body,
                rev: 1,
                launch_key: None,
            });
        }
        self.notice = Some(format!(
            "已载入明确标记的本地压测样本（{} 条消息，非真实 daemon 数据）",
            self.messages.len()
        ));
        self.bump_list();
    }

    pub fn cycle_backdrop(&mut self, tx: &mut Tx) {
        self.backdrop = match self.backdrop {
            WindowBackdrop::None => WindowBackdrop::Mica,
            WindowBackdrop::Mica => WindowBackdrop::MicaAlt,
            WindowBackdrop::MicaAlt => WindowBackdrop::Acrylic,
            WindowBackdrop::Acrylic => WindowBackdrop::None,
            _ => WindowBackdrop::None,
        };
        tx.set_window_backdrop(self.backdrop);
    }

    pub fn abort_active(&mut self) {
        if let (Some(daemon), Some(id)) = (&self.daemon, self.active_session_id()) {
            daemon.send(DaemonCmd::Abort(id.to_owned()));
        }
    }

    pub fn apply_daemon_event(&mut self, ev: DaemonEvent, tx: &mut Tx) {
        match ev {
            DaemonEvent::Connected(src) => {
                self.conn = ConnStatus::Connected(src);
                self.notice = None;
            }
            DaemonEvent::Disconnected(reason) => {
                self.conn = ConnStatus::Disconnected(reason);
                self.working = false;
                self.active_tools.clear();
            }
            DaemonEvent::Sessions(rows) => {
                self.sessions = rows;
            }
            DaemonEvent::Promoted {
                draft_id,
                session_id,
            } => {
                if matches!(&self.route, Route::Draft(cur) if cur == &draft_id) {
                    self.route = Route::Session(session_id);
                }
            }
            DaemonEvent::Subscribed {
                session_id,
                messages,
                active_tools,
                working,
            } => {
                if self.active_session_id() == Some(session_id.as_str()) {
                    self.messages = messages;
                    self.active_tools = active_tools;
                    self.working = working;
                    self.stream_text = None;
                    self.bump_list();
                    tx.scroll_to("transcript-scroll", 0.0, 1_000_000.0);
                }
            }
            DaemonEvent::Entry(msg) => {
                if msg.role == MessageRole::Assistant {
                    self.stream_text = None;
                }
                if !self.messages.iter().any(|m| m.id == msg.id) {
                    self.messages.push(msg);
                    self.bump_list();
                }
            }
            DaemonEvent::StreamAssistant { text, done } => {
                self.stream_text = if text.is_empty() && done {
                    None
                } else {
                    Some(text)
                };
            }
            DaemonEvent::ToolStart(tool) => {
                if let Some(existing) = self.active_tools.iter_mut().find(|t| t.id == tool.id) {
                    *existing = tool;
                } else {
                    self.active_tools.push(tool);
                }
            }
            DaemonEvent::ToolEnd(id) => {
                self.active_tools.retain(|t| t.id != id);
            }
            DaemonEvent::Working(w) => {
                self.working = w;
            }
            DaemonEvent::Notice(msg) => {
                self.notice = Some(msg);
            }
        }
    }
}

pub fn backdrop_label(b: WindowBackdrop) -> &'static str {
    match b {
        WindowBackdrop::None => "None",
        WindowBackdrop::Mica => "Mica",
        WindowBackdrop::MicaAlt => "MicaAlt",
        WindowBackdrop::Acrylic => "Acrylic",
        WindowBackdrop::Blur => "Blur",
        _ => "Unknown",
    }
}
