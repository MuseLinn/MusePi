#![forbid(unsafe_code)]

//! Single-shell Rune view:
//! - Empty (`Route::Draft`) and active (`Route::Session`) share ONE composer
//!   dock (`key("composer")`), matching OpenCode (Rune)'s architecture.
//! - Long conversations render through `El::virtual_rows` + `GrowthSpec` +
//!   `memo` so offscreen turns allocate zero layout/scene nodes.
//! - Chinese IME status (`is_composing`, `preedit`, UTF-8 byte/char counts) is
//!   shown inline under the composer.

use rune::tok::{self, type_};
use rune::{
    Color, Cx, El, GrowthSpec, ScrollSpec, TextStyle, Tx, col, el, memo, oklcha, row, text,
    text_input,
};

use crate::daemon::DaemonCmd;
use crate::protocol::{ChatMessage, MessageRole};
use crate::state::{ConnStatus, Route, State, backdrop_label};

fn chrome_fill(base: Color, translucent: bool, alpha: f32) -> Color {
    if translucent {
        Color { a: alpha, ..base }
    } else {
        base
    }
}

fn action_pill(key: &'static str, label: String, dark: bool, active: bool) -> El {
    let t = tok::theme(dark);
    let accent = tok::accent(0, dark);
    el().key(key)
        .role("button")
        .label(label.clone())
        .hit()
        .h(28.0)
        .px(10.0)
        .radius(8.0)
        .center()
        .fill(if active { accent.alpha(0.22) } else { t.control_track })
        .border(1.0, if active { accent.alpha(0.55) } else { t.card_border })
        .hover_fill(t.hover)
        .child(
            text(label)
                .font(TextStyle::new(11.5, 500.0))
                .color(if active { t.text } else { t.text_secondary }),
        )
}

fn message_bubble(m: &ChatMessage, dark: bool) -> El {
    let t = tok::theme(dark);
    let (align_end, bg, border, role_label, role_color) = match m.role {
        MessageRole::User => (
            true,
            tok::accent(0, dark).alpha(if dark { 0.24 } else { 0.14 }),
            tok::accent(0, dark).alpha(0.45),
            "你",
            tok::accent(0, dark),
        ),
        MessageRole::Assistant => (
            false,
            t.card,
            t.card_border,
            "MusePi",
            t.text_secondary,
        ),
        MessageRole::Tool => (
            false,
            if dark {
                oklcha(0.26, 0.03, 195.0, 0.72)
            } else {
                oklcha(0.95, 0.02, 195.0, 0.9)
            },
            t.card_border,
            "工具记录",
            tok::accent(4, dark),
        ),
        MessageRole::System => (false, t.control_track, t.card_border, "系统", t.text_secondary),
    };

    let mut card = col()
        .key(format!("card-{}", m.id))
        .max_w(720.0)
        .px(14.0)
        .py(10.0)
        .gap(5.0)
        .radius(12.0)
        .fill(bg)
        .border(1.0, border)
        .child(text(role_label).font(TextStyle::new(11.0, 600.0)).color(role_color))
        .child(text(m.text.clone()).font(type_::BODY).color(t.text).wrap());

    if let Some(flight) = &m.launch_key {
        card = card.matched(flight.clone());
    }

    let mut outer = row().w_full().py(5.0).px(20.0);
    if align_end {
        outer = outer.child(el().grow(1.0)).child(card);
    } else {
        outer = outer.child(card).child(el().grow(1.0));
    }
    outer
}

fn composer_dock(s: &State, dark: bool) -> El {
    let t = tok::theme(dark);
    let composing = s.composer.is_composing();
    let preedit_info = match s.composer.preedit() {
        Some((p, cur)) => format!("IME 组字中: {:?} cursor={cur:?}", p),
        None => "IME 空闲".to_owned(),
    };
    let char_count = s.composer.text.chars().count();
    let byte_count = s.composer.text.len();
    let is_draft = matches!(s.route, Route::Draft(_));

    let flight_source = (!s.composer.text.trim().is_empty()).then(|| {
        el().key(format!("draft-flight-anchor-{}", s.launch_seq + 1))
            .opacity(0.0)
            .size(180.0, 24.0)
            .matched(format!("prompt-flight-{}", s.launch_seq + 1))
    });

    let editor = text_input(&s.composer, type_::BODY)
        .key("composer-input")
        .label("消息输入框")
        .placeholder(
            if is_draft {
                "输入首条消息 — 发送后 Draft 原地晋升为 Session（同组件不卸载）..."
            } else {
                "继续输入消息（支持中文 IME 组字测试）..."
            },
            t.text_secondary,
        )
        .color(t.text)
        .w_full()
        .min_h(if is_draft { 64.0 } else { 44.0 })
        .on_edit(|s: &mut State| &mut s.composer)
        .on_input_change(|s: &mut State, _| {
            s.ime_probe_text = s.composer.text.clone();
        })
        .on_submit(|s: &mut State, tx| s.submit_composer(tx));

    let send_btn = action_pill(
        "send-btn",
        if s.working { "中断".to_owned() } else { "发送".to_owned() },
        dark,
        !s.composer.text.trim().is_empty() || s.working,
    )
    .on_press_tx(|s: &mut State, tx: &mut Tx| {
        if s.working {
            s.abort_active();
        } else {
            s.submit_composer(tx);
        }
    });

    col()
        .key("composer")
        .matched("composer-dock")
        .matched_in_place()
        .w_full()
        .max_w(760.0)
        .px(14.0)
        .py(10.0)
        .gap(8.0)
        .radius(16.0)
        .fill(chrome_fill(t.card, s.backdrop.is_active(), 0.78))
        .border(1.0, if composing { tok::accent(3, dark) } else { t.card_border })
        .shadow(4.0, 16.0, t.shadow_soft)
        .children(flight_source)
        .child(editor)
        .child(
            row()
                .w_full()
                .gap(10.0)
                .center_y()
                .child(
                    text(format!(
                        "{preedit_info} · {char_count} 字 / {byte_count} B · {}",
                        s.last_submit_note
                    ))
                    .font(TextStyle::new(11.0, 500.0))
                    .color(if composing { tok::accent(3, dark) } else { t.text_secondary })
                    .truncate(),
                )
                .child(send_btn),
        )
}

fn sidebar(s: &State, dark: bool) -> El {
    let t = tok::theme(dark);
    let translucent = s.backdrop.is_active();
    let status_text = match &s.conn {
        ConnStatus::Connected(src) => format!("● 已连接: {src}"),
        ConnStatus::Disconnected(msg) => format!("○ {msg}"),
    };

    let mut session_items = col().w_full().gap(4.0);
    if s.sessions.is_empty() {
        session_items = session_items.child(
            text("暂无会话 — 可连接 daemon 或点下方载入 240 轮压测样本")
                .font(TextStyle::new(11.5, 400.0))
                .color(t.text_secondary)
                .wrap()
                .px(8.0)
                .py(6.0),
        );
    } else {
        for sess in &s.sessions {
            let sid = sess.id.clone();
            let active = s.active_session_id() == Some(sess.id.as_str());
            session_items = session_items.child(
                row()
                    .key(format!("sess-{}", sess.id))
                    .role("button")
                    .label(sess.title.clone())
                    .hit()
                    .w_full()
                    .px(10.0)
                    .py(8.0)
                    .radius(8.0)
                    .gap(6.0)
                    .center_y()
                    .fill(if active { tok::accent(0, dark).alpha(0.2) } else { Color::TRANSPARENT })
                    .hover_fill(t.hover)
                    .on_press(move |s: &mut State| s.select_session(sid.clone()))
                    .child(
                        text(sess.title.clone())
                            .font(TextStyle::new(12.5, if active { 600.0 } else { 400.0 }))
                            .color(if active { t.text } else { t.text_secondary })
                            .truncate(),
                    )
                    .child(
                        text(format!("{}", sess.message_count))
                            .font(TextStyle::new(10.5, 500.0))
                            .color(t.text_secondary),
                    ),
            );
        }
    }

    col()
        .key("sidebar")
        .w(248.0)
        .h_full()
        .min_h(0.0)
        .px(12.0)
        .py(12.0)
        .gap(10.0)
        .fill(chrome_fill(t.card, translucent, 0.56))
        .border(1.0, t.separator)
        .child(
            row()
                .w_full()
                .gap(6.0)
                .center_y()
                .child(text("Rune POC").font(type_::TITLE).color(t.text).truncate())
                .child(
                    action_pill("new-draft", "新对话".to_owned(), dark, matches!(s.route, Route::Draft(_)))
                        .on_press(|s: &mut State| s.new_draft()),
                )
                .child(
                    action_pill("refresh-sessions", "刷新".to_owned(), dark, false)
                        .on_press(|s: &mut State| {
                            if let Some(d) = &s.daemon {
                                d.send(DaemonCmd::ListSessions);
                            }
                        }),
                ),
        )
        .child(
            text(status_text)
                .font(TextStyle::new(11.0, 500.0))
                .color(match s.conn {
                    ConnStatus::Connected(_) => tok::accent(4, dark),
                    ConnStatus::Disconnected(_) => t.text_secondary,
                })
                .wrap(),
        )
        .child(
            col()
                .key("sidebar-scroll")
                .w_full()
                .grow(1.0)
                .min_h(0.0)
                .scroll(ScrollSpec { stick_bottom: false })
                .child(session_items),
        )
        .child(
            col()
                .w_full()
                .gap(6.0)
                .pt(8.0)
                .border(1.0, t.separator)
                .child(
                    action_pill("load-fixture", "载入 240 轮压测样本".to_owned(), dark, s.fixture_mode)
                        .w_full()
                        .on_press(|s: &mut State| s.load_fixture_turns(240)),
                )
                .child(
                    row()
                        .w_full()
                        .gap(6.0)
                        .child(
                            action_pill(
                                "cycle-backdrop",
                                format!("材质: {}", backdrop_label(s.backdrop)),
                                dark,
                                s.backdrop.is_active(),
                            )
                            .grow(1.0)
                            .on_press_tx(|s: &mut State, tx| s.cycle_backdrop(tx)),
                        )
                        .child(
                            action_pill(
                                "toggle-theme",
                                if dark { "暗色".to_owned() } else { "亮色".to_owned() },
                                dark,
                                false,
                            )
                            .on_press(|s: &mut State| s.dark = !s.dark),
                        ),
                ),
        )
}

pub fn view(s: &State, cx: &mut Cx<State>) -> El {
    let dark = s.dark;
    let t = tok::theme(dark);
    let backdrop_active = cx.window_backdrop().is_active() || s.backdrop.is_active();
    let root_bg = if backdrop_active {
        Color { a: 0.25, ..t.bg }
    } else {
        t.bg
    };

    let route_badge = match &s.route {
        Route::Draft(id) => format!("空态 Draft({id}) · 共用 composer"),
        Route::Session(id) => format!("会话 Session({id}) · {} 条消息 · 共用 composer", s.messages.len()),
    };
    let backdrop_note = format!(
        "Backdrop={} (DWM active={}, focused={})",
        backdrop_label(cx.window_backdrop()),
        cx.window_backdrop().is_active(),
        s.window_focused
    );

    let header = row()
        .key("header")
        .w_full()
        .h(38.0)
        .px(16.0)
        .gap(12.0)
        .center_y()
        .fill(chrome_fill(t.card, backdrop_active, 0.45))
        .border(1.0, t.separator)
        .child(text(route_badge).font(type_::LABEL).color(t.text).truncate())
        .child(text(backdrop_note).font(TextStyle::new(11.0, 500.0)).color(t.text_secondary));

    let notice_bar = s.notice.as_ref().map(|msg| {
        row()
            .key("notice")
            .w_full()
            .px(16.0)
            .py(6.0)
            .fill(tok::accent(3, dark).alpha(0.16))
            .child(text(msg.clone()).font(TextStyle::new(11.5, 500.0)).color(t.text).wrap())
    });

    let active_tools_bar = (!s.active_tools.is_empty()).then(|| {
        let names = s
            .active_tools
            .iter()
            .map(|t| {
                if t.detail.is_empty() {
                    t.name.clone()
                } else {
                    format!("{} ({})", t.name, t.detail)
                }
            })
            .collect::<Vec<_>>()
            .join(" · ");
        row()
            .key("active-tools")
            .w_full()
            .px(20.0)
            .py(6.0)
            .fill(tok::accent(0, dark).alpha(0.12))
            .child(text(format!("运行中工具: {names}")).font(TextStyle::new(11.5, 500.0)).color(t.text).truncate())
    });

    let is_empty_draft = matches!(s.route, Route::Draft(_)) && s.messages.is_empty();
    let main_body = if is_empty_draft {
        col()
            .key("stage-empty")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .center()
            .px(24.0)
            .gap(16.0)
            .child(
                text("单一共用空态 / 会话态输入框")
                    .font(TextStyle::new(22.0, 650.0))
                    .color(t.text),
            )
            .child(
                text("参考 OpenCode (Rune) `Route::Draft` -> `Route::Session`：发送首条消息时原地切换路由，composer 保持同一组件键与 `.matched()` 飞行动画，不像两套独立组件那样卸载重建。")
                    .font(type_::BODY)
                    .color(t.text_secondary)
                    .max_w(600.0)
                    .wrap(),
            )
            .child(composer_dock(s, dark))
            .child(
                text("边界说明：批注涂鸦可基于 rune::canvas/Shape（见 examples/sketch）；插件宿主侧仍需 JS/TS daemon RPC 或 Psychoscript 沙箱边界。")
                    .font(TextStyle::new(11.0, 400.0))
                    .color(t.text_secondary)
                    .max_w(640.0)
                    .wrap(),
            )
    } else {
        let count = s.messages.len();
        let stream_tail = s.stream_text.as_ref().map(|txt| {
            let preview = ChatMessage {
                id: "__stream__".to_owned(),
                role: MessageRole::Assistant,
                text: txt.clone(),
                rev: 1,
                launch_key: None,
            };
            message_bubble(&preview, dark)
        });
        let rows = col()
            .key("transcript-rows")
            .w_full()
            .growth(GrowthSpec::default())
            .virtual_rows(
                count,
                84.0,
                |s: &State, i| s.messages[i].id.as_str().into(),
                |s: &State, i| {
                    let m = &s.messages[i];
                    let dark = s.dark;
                    memo(&m.id, (m.rev, dark), || message_bubble(m, dark))
                },
            )
            .virtual_rows_version((s.list_version, dark));

        let mut scroll_col = col()
            .key("transcript-scroll")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .py(12.0)
            .scroll(ScrollSpec { stick_bottom: true })
            .child(rows);
        if let Some(tail) = stream_tail {
            scroll_col = scroll_col.child(tail);
        }

        let mut pane = col().key("stage-session").w_full().grow(1.0).min_h(0.0);
        if let Some(bar) = active_tools_bar {
            pane = pane.child(bar);
        }
        pane.child(scroll_col).child(
            row()
                .w_full()
                .px(20.0)
                .pb(16.0)
                .pt(8.0)
                .center()
                .child(composer_dock(s, dark)),
        )
    };

    let mut content = col().w_full().grow(1.0).min_h(0.0).child(header);
    if let Some(bar) = notice_bar {
        content = content.child(bar);
    }
    content = content.child(main_body);

    row()
        .w_full()
        .h_full()
        .fill(root_bg)
        .child(sidebar(s, dark))
        .child(content)
}
