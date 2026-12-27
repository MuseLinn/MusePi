#![forbid(unsafe_code)]

//! Thin standalone Rune POC for MusePi.
//!
//! Connects to an explicit MusePi daemon (`--daemon-dir`, `--ws-url`, or
//! `MUSEPI_DAEMON_DIR`) over JSON-RPC/WebSocket, or runs with explicit
//! `--fixture` (240 synthetic turns) for headless / interactive benchmarking.
//!
//! Headless examples (debug build):
//!   cargo run --offline -- --snap target/draft.png --scene draft --size 1160x760
//!   cargo run --offline -- --snap target/fixture.png --scene fixture --size 1160x760

mod daemon;
mod protocol;
mod state;
mod view;

use daemon::DaemonClient;
use protocol::resolve_endpoint;
use rune::{App, AppSpec, WindowBackdrop};
use state::State;

fn main() {
    let args = rune::tooling::extra_args();
    let start_fixture = args.iter().any(|a| a == "--fixture");
    let endpoint = resolve_endpoint(args);

    let spec = AppSpec::<State> {
        scenes: &[
            ("draft", |_s| {}),
            ("fixture", |s| s.load_fixture_turns(240)),
            ("backdrop-mica", |s| {
                s.backdrop = WindowBackdrop::Mica;
                s.load_fixture_turns(240);
            }),
        ],
        ..AppSpec::new("MusePi Rune POC", (1160.0, 760.0), State::new, view::view)
    };

    let app = App::new(spec);
    let handle = app.handle();

    app.init(move || {
        let mut s = State::new();
        if start_fixture {
            s.load_fixture_turns(240);
        }
        match endpoint {
            Ok(Some(ep)) => {
                let h = handle.clone();
                s.daemon = Some(DaemonClient::spawn(ep, move |ev| {
                    h.update(move |state, tx| state.apply_daemon_event(ev, tx));
                }));
            }
            Ok(None) => {}
            Err(err) => {
                s.notice = Some(err);
            }
        }
        s
    })
    .on_focus(|s, focused, _| s.window_focused = focused)
    .run();
}

#[cfg(test)]
mod tests {
    use rune::{Env, Runtime};

    use super::*;
    use crate::state::Route;

    #[test]
    fn draft_promotes_to_session_keeping_single_composer_key_and_virtual_rows_mount() {
        let env = Env {
            system_dark: true,
            scale: 1.0,
        };
        let mut rt = Runtime::new(State::new(), view::view, (1160.0, 760.0), env);
        rt.frame(0.0);
        assert!(matches!(rt.state.route, Route::Draft(_)));
        assert!(rt.find("composer").is_some());
        assert!(rt.find("composer-input").is_some());

        rt.update(|s, _| {
            s.composer = rune::TextEdit::new("你好，测试中文 IME 与一镜到底发送");
        });
        rt.frame(1.0 / 60.0);
        let composer_y_draft = rt.presented("composer").expect("composer draft").0[1];

        rt.update(|s, tx| {
            s.submit_composer(tx);
        });
        rt.frame(1.0 / 60.0);
        assert!(matches!(rt.state.route, Route::Session(_)));
        assert!(rt.find("composer").is_some());
        assert!(rt.find("composer-input").is_some());
        assert_eq!(rt.state.messages.len(), 2);
        let msg_y_mid = rt.presented("card-local-u-1").map(|p| p.0[1]);
        let composer_y_mid = rt.presented("composer").expect("composer mid").0[1];
        for _ in 0..45 {
            rt.frame(1.0 / 60.0);
        }
        let msg_y_end = rt.presented("card-local-u-1").map(|p| p.0[1]);
        let composer_y_end = rt.presented("composer").expect("composer end").0[1];
        assert!(
            composer_y_end > composer_y_draft + 50.0,
            "composer docks downward: draft={composer_y_draft} mid={composer_y_mid} end={composer_y_end}"
        );
        assert!(
            composer_y_mid < composer_y_end - 1.0,
            "composer flies rather than snapping: draft={composer_y_draft} mid={composer_y_mid} end={composer_y_end}"
        );
        assert!(
            msg_y_mid.is_some() && msg_y_end.is_some(),
            "card-local-u-1 presented during and after flight"
        );
        let (mid, end) = (msg_y_mid.unwrap(), msg_y_end.unwrap());
        assert!(
            mid > end + 1.0,
            "message bubble flies upward from composer: mid={mid} end={end}"
        );

        rt.update(|s, _| s.load_fixture_turns(240));
        for _ in 0..4 {
            rt.frame(1.0 / 60.0);
        }
        assert_eq!(rt.state.messages.len(), 480);
        assert!(rt.find("composer").is_some());
    }
}
