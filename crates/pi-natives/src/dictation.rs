use napi::{
	bindgen_prelude::Result,
	threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode, UnknownReturnValue},
};
use napi_derive::napi;
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
use parking_lot::Mutex;

type DictationCallback = ThreadsafeFunction<String, UnknownReturnValue>;

#[napi]
pub struct DictationKeyMonitor {
	#[cfg(windows)]
	monitor: Mutex<Option<windows_hook::WindowsDictationMonitor>>,
	#[cfg(target_os = "macos")]
	monitor: Mutex<Option<macos_hook::MacDictationMonitor>>,
	#[cfg(target_os = "linux")]
	monitor: Mutex<Option<linux_hook::LinuxDictationMonitor>>,
}

#[napi]
impl DictationKeyMonitor {
	#[napi(constructor)]
	pub fn new(
		accelerator: String,
		#[napi(ts_arg_type = "(error: Error | null, event: \"press\" | \"release\") => void")]
		callback: DictationCallback,
	) -> Result<Self> {
		#[cfg(windows)]
		{
			let chord = HoldChord::parse(&accelerator).map_err(napi::Error::from_reason)?;
			Ok(Self {
				monitor: Mutex::new(Some(windows_hook::WindowsDictationMonitor::start(
					chord, callback,
				)?)),
			})
		}
		#[cfg(target_os = "macos")]
		{
			Ok(Self {
				monitor: Mutex::new(Some(macos_hook::MacDictationMonitor::start(
					&accelerator,
					callback,
				)?)),
			})
		}
		#[cfg(target_os = "linux")]
		{
			Ok(Self {
				monitor: Mutex::new(Some(linux_hook::LinuxDictationMonitor::start(
					&accelerator,
					callback,
				)?)),
			})
		}
		#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
		{
			let _ = (accelerator, callback);
			Err(napi::Error::from_reason(
				"Hold-to-talk keyboard monitoring is only supported on Windows, macOS, and Linux (X11)",
			))
		}
	}

	#[napi]
	#[cfg_attr(
		not(windows),
		allow(
			clippy::missing_const_for_fn,
			reason = "the Windows implementation locks a mutex-backed monitor"
		)
	)]
	pub fn close(&self) {
		#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
		self.monitor.lock().take();
	}
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "shared chord reducer is exercised by tests off-Windows")
)]
pub enum DictationTransition {
	Press,
	Release,
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "Windows VK chord; macOS/Linux parse their own")
)]
pub struct HoldChord {
	key:       u32,
	modifiers: Vec<u32>,
}

#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "Windows VK chord; exercised by tests off-Windows")
)]
impl HoldChord {
	pub fn parse(accelerator: &str) -> std::result::Result<Self, String> {
		let mut modifiers = Vec::new();
		let mut key = None;
		for token in accelerator.split('+').map(str::trim) {
			let modifier = match token.to_ascii_lowercase().as_str() {
				"commandorcontrol" | "command" | "cmd" | "control" | "ctrl" => Some(0x11),
				"alt" | "option" => Some(0x12),
				"shift" => Some(0x10),
				"super" | "meta" | "win" => Some(0x5b),
				_ => None,
			};
			if let Some(modifier) = modifier {
				if !modifiers.contains(&modifier) {
					modifiers.push(modifier);
				}
				continue;
			}
			if key.is_some() {
				return Err(format!("multiple main keys in {accelerator}"));
			}
			key = Some(parse_key(token)?);
		}
		if modifiers.is_empty() {
			return Err("hold chord requires a modifier".into());
		}
		Ok(Self { key: key.ok_or_else(|| "hold chord requires a main key".to_string())?, modifiers })
	}

	pub const fn key(&self) -> u32 {
		self.key
	}

	pub fn modifiers(&self) -> &[u32] {
		&self.modifiers
	}
}

#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "Windows VK table; macOS/Linux parse their own")
)]
fn parse_key(token: &str) -> std::result::Result<u32, String> {
	let named = match token {
		"Space" => 0x20,
		"Enter" => 0x0d,
		"Tab" => 0x09,
		"Backspace" => 0x08,
		"Delete" => 0x2e,
		"Insert" => 0x2d,
		"Home" => 0x24,
		"End" => 0x23,
		"PageUp" => 0x21,
		"PageDown" => 0x22,
		"ArrowUp" => 0x26,
		"ArrowDown" => 0x28,
		"ArrowLeft" => 0x25,
		"ArrowRight" => 0x27,
		_ => {
			if let Some(number) = token
				.strip_prefix('F')
				.and_then(|value| value.parse::<u32>().ok())
				&& (1..=24).contains(&number)
			{
				0x70 + number - 1
			} else if token.len() == 1
				&& token
					.chars()
					.next()
					.is_some_and(|value| value.is_ascii_alphanumeric())
			{
				u32::from(token.as_bytes()[0].to_ascii_uppercase())
			} else {
				return Err(format!("unsupported dictation key {token}"));
			}
		},
	};
	Ok(named)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "shared chord reducer exercised by tests off-Windows")
)]
pub enum KeyEventKind {
	Down,
	Up,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "shared chord reducer exercised by tests off-Windows")
)]
pub struct KeyEvent {
	pub key:            u32,
	pub kind:           KeyEventKind,
	pub injected:       bool,
	pub modifiers_held: bool,
}

#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "shared chord reducer exercised by tests off-Windows")
)]
pub struct HoldChordMonitor {
	chord:  HoldChord,
	active: bool,
}

#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "Windows VK normalization exercised by tests off-Windows")
)]
const fn normalize_modifier_vk(vk: u32) -> u32 {
	match vk {
		0xa0 | 0xa1 => 0x10,
		0xa2 | 0xa3 => 0x11,
		0xa4 | 0xa5 => 0x12,
		0x5b | 0x5c => 0x5b,
		_ => vk,
	}
}

#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "shared chord reducer exercised by tests off-Windows")
)]
impl HoldChordMonitor {
	pub const fn new(chord: HoldChord) -> Self {
		Self { chord, active: false }
	}

	pub const fn chord(&self) -> &HoldChord {
		&self.chord
	}

	pub fn reduce(&mut self, event: KeyEvent) -> Option<DictationTransition> {
		if event.injected {
			return None;
		}
		match event.kind {
			KeyEventKind::Down => {
				if !self.active && event.key == self.chord.key && event.modifiers_held {
					self.active = true;
					return Some(DictationTransition::Press);
				}
			},
			KeyEventKind::Up => {
				let normalized = normalize_modifier_vk(event.key);
				if self.active
					&& (event.key == self.chord.key
						|| self.chord.modifiers.contains(&normalized))
				{
					self.active = false;
					return Some(DictationTransition::Release);
				}
			},
		}
		None
	}
}

#[cfg(windows)]
mod windows_hook {
	use std::{
		cell::RefCell,
		thread::{self, JoinHandle},
	};

	use napi::bindgen_prelude::Result;
	use windows_sys::Win32::{
		Foundation::{LPARAM, LRESULT, WPARAM},
		System::Threading::GetCurrentThreadId,
		UI::{
			Input::KeyboardAndMouse::GetAsyncKeyState,
			WindowsAndMessaging::{
				CallNextHookEx, GetMessageW, KBDLLHOOKSTRUCT, LLKHF_INJECTED, MSG, PM_NOREMOVE,
				PeekMessageW, PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx,
				WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_QUIT, WM_SYSKEYDOWN, WM_SYSKEYUP,
			},
		},
	};

	use super::{
		DictationCallback, DictationTransition, HoldChord, HoldChordMonitor, KeyEvent, KeyEventKind,
		ThreadsafeFunctionCallMode,
	};

	struct ActiveMonitor {
		monitor:  HoldChordMonitor,
		callback: DictationCallback,
	}

	thread_local! { static ACTIVE: RefCell<Option<ActiveMonitor>> = const { RefCell::new(None) }; }

	unsafe extern "system" fn observe(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
		if code >= 0 {
			let kind = match message as u32 {
				WM_KEYDOWN | WM_SYSKEYDOWN => Some(KeyEventKind::Down),
				WM_KEYUP | WM_SYSKEYUP => Some(KeyEventKind::Up),
				_ => None,
			};
			if let Some(kind) = kind {
				// SAFETY: a nonnegative keyboard hook callback provides this
				// structure.
				let key = unsafe { &*(data as *const KBDLLHOOKSTRUCT) };
				ACTIVE.with_borrow_mut(|active| {
					if let Some(active) = active {
						let modifiers_held = active.monitor.chord().modifiers().iter().all(|modifier| {
							// SAFETY: this only reads the asynchronous state of a
							// virtual key.
							(unsafe { GetAsyncKeyState(*modifier as i32) }) < 0
						});
						let transition = active.monitor.reduce(KeyEvent {
							key: key.vkCode,
							kind,
							injected: key.flags & LLKHF_INJECTED != 0,
							modifiers_held,
						});
						let event = match transition {
							Some(DictationTransition::Press) => Some("press"),
							Some(DictationTransition::Release) => Some("release"),
							None => None,
						};
						if let Some(event) = event {
							active
								.callback
								.call(Ok(event.to_string()), ThreadsafeFunctionCallMode::NonBlocking);
						}
					}
				});
			}
		}
		// SAFETY: forward every original event unchanged.
		unsafe { CallNextHookEx(std::ptr::null_mut(), code, message, data) }
	}

	pub(super) struct WindowsDictationMonitor {
		thread: Option<JoinHandle<()>>,
		id:     u32,
	}

	impl WindowsDictationMonitor {
		pub(super) fn start(chord: HoldChord, callback: DictationCallback) -> Result<Self> {
			let (ready, receive) = flume::bounded(1);
			let worker = thread::Builder::new()
				.name("dictation-hotkey".into())
				.spawn(move || {
					ACTIVE.with_borrow_mut(|slot| {
						*slot = Some(ActiveMonitor { monitor: HoldChordMonitor::new(chord), callback });
					});
					// SAFETY: this process-local hook is owned by its dedicated
					// thread.
					let hook = unsafe {
						SetWindowsHookExW(WH_KEYBOARD_LL, Some(observe), std::ptr::null_mut(), 0)
					};
					if hook.is_null() {
						let _ = ready.send(None);
						ACTIVE.with_borrow_mut(|slot| *slot = None);
						return;
					}
					// SAFETY: create this thread's message queue before publishing
					// its id.
					let mut message: MSG = unsafe { std::mem::zeroed() };
					// SAFETY: message is writable storage owned by this thread.
					unsafe { PeekMessageW(&raw mut message, std::ptr::null_mut(), 0, 0, PM_NOREMOVE) };
					// SAFETY: GetCurrentThreadId has no preconditions.
					let _ = ready.send(Some(unsafe { GetCurrentThreadId() }));
					loop {
						// SAFETY: message remains writable until this thread exits
						// its loop.
						let status = unsafe { GetMessageW(&raw mut message, std::ptr::null_mut(), 0, 0) };
						if status <= 0 {
							break;
						}
					}
					// SAFETY: this thread installed and still owns the hook.
					unsafe { UnhookWindowsHookEx(hook) };
					ACTIVE.with_borrow_mut(|slot| *slot = None);
				})
				.map_err(|error| {
					napi::Error::from_reason(format!("cannot start dictation keyboard monitor: {error}"))
				})?;
			let Some(id) = receive.recv().ok().flatten() else {
				let _ = worker.join();
				return Err(napi::Error::from_reason(
					"cannot install the global hold-to-talk keyboard monitor",
				));
			};
			Ok(Self { thread: Some(worker), id })
		}
	}

	impl Drop for WindowsDictationMonitor {
		fn drop(&mut self) {
			// SAFETY: id names the dedicated live monitor thread; teardown does
			// not retain input.
			unsafe { PostThreadMessageW(self.id, WM_QUIT, 0, 0) };
			if let Some(worker) = self.thread.take()
				&& worker.thread().id() != thread::current().id()
			{
				let _ = worker.join();
			}
		}
	}
}

/// macOS listen-only session event tap: physical KeyDown/KeyUp for the
/// chord key with required modifier flags held. Creating the tap needs
/// Input Monitoring permission; without it creation returns null and
/// `start()` fails so the caller can fall back to the toggle shortcut.
#[cfg(target_os = "macos")]
mod macos_hook {
	use std::{
		ffi::c_void,
		ptr::NonNull,
		sync::{
			Arc, Mutex,
			atomic::{AtomicBool, Ordering},
		},
		thread::{self, JoinHandle},
	};

	use napi::bindgen_prelude::Result;
	use objc2_core_foundation::{CFMachPort, CFRetained, CFRunLoop, kCFRunLoopCommonModes};
	use objc2_core_graphics::{
		CGEvent, CGEventField, CGEventFlags, CGEventTapCallBack, CGEventTapLocation,
		CGEventTapOptions, CGEventTapPlacement, CGEventTapProxy, CGEventType,
	};

	use super::{DictationCallback, ThreadsafeFunctionCallMode};

	struct MacChord {
		keycode:   u32,
		modifiers: CGEventFlags,
	}

	struct MacMonitorContext {
		chord:    MacChord,
		callback: DictationCallback,
		pressed:  AtomicBool,
		tap_port: Mutex<Option<CFRetained<CFMachPort>>>,
	}

	fn parse_chord(accelerator: &str) -> std::result::Result<MacChord, String> {
		let mut modifiers = CGEventFlags::empty();
		let mut keycode: Option<u32> = None;
		for token in accelerator.split('+').map(str::trim) {
			match token.to_ascii_lowercase().as_str() {
				"commandorcontrol" | "command" | "cmd" | "super" | "meta" | "win" => {
					modifiers |= CGEventFlags::MaskCommand;
				},
				"control" | "ctrl" => modifiers |= CGEventFlags::MaskControl,
				"alt" | "option" => modifiers |= CGEventFlags::MaskAlternate,
				"shift" => modifiers |= CGEventFlags::MaskShift,
				_ => {
					if keycode.is_some() {
						return Err(format!("multiple main keys in {accelerator}"));
					}
					keycode = Some(mac_keycode(token)?);
				},
			}
		}
		if modifiers.is_empty() {
			return Err("hold chord requires a modifier".into());
		}
		Ok(MacChord {
			keycode: keycode.ok_or_else(|| "hold chord requires a main key".to_string())?,
			modifiers,
		})
	}

	/// ANSI virtual keycodes for the accelerator tokens the capture UI can
	/// produce (letters, digits, F1–F20, and the named keys).
	fn mac_keycode(token: &str) -> std::result::Result<u32, String> {
		let named = match token {
			"Space" => 49,
			"Enter" | "Return" => 36,
			"Tab" => 48,
			"Backspace" | "Delete" => 51,
			"Escape" => 53,
			"ArrowLeft" => 123,
			"ArrowRight" => 124,
			"ArrowDown" => 125,
			"ArrowUp" => 126,
			"Home" => 115,
			"End" => 119,
			"PageUp" => 116,
			"PageDown" => 121,
			_ => {
				if let Some(number) = token
					.strip_prefix('F')
					.and_then(|value| value.parse::<u32>().ok())
					&& (1..=20).contains(&number)
				{
					[
						122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64,
						79, 80, 90,
					][(number - 1) as usize]
				} else if token.len() == 1 {
					let ch = token
						.chars()
						.next()
						.ok_or_else(|| "empty key".to_string())?;
					match ch.to_ascii_lowercase() {
						'a' => 0,
						'b' => 11,
						'c' => 8,
						'd' => 2,
						'e' => 14,
						'f' => 3,
						'g' => 5,
						'h' => 4,
						'i' => 34,
						'j' => 38,
						'k' => 40,
						'l' => 37,
						'm' => 46,
						'n' => 45,
						'o' => 31,
						'p' => 35,
						'q' => 12,
						'r' => 15,
						's' => 1,
						't' => 17,
						'u' => 32,
						'v' => 9,
						'w' => 13,
						'x' => 7,
						'y' => 16,
						'z' => 6,
						'1' => 18,
						'2' => 19,
						'3' => 20,
						'4' => 21,
						'5' => 23,
						'6' => 22,
						'7' => 26,
						'8' => 28,
						'9' => 25,
						'0' => 29,
						_ => return Err(format!("unsupported dictation key {token}")),
					}
				} else {
					return Err(format!("unsupported dictation key {token}"));
				}
			},
		};
		Ok(named)
	}

	unsafe extern "C-unwind" fn observe(
		_proxy: CGEventTapProxy,
		ty: CGEventType,
		event: NonNull<CGEvent>,
		user_info: *mut c_void,
	) -> *mut CGEvent {
		// SAFETY: the context outlives the tap; it is freed only after the
		// monitor thread that owns the run loop has been joined.
		let context = unsafe { &*(user_info as *const MacMonitorContext) };
		if ty == CGEventType::TapDisabledByTimeout || ty == CGEventType::TapDisabledByUserInput {
			if let Ok(port) = context.tap_port.lock()
				&& let Some(port) = port.as_ref()
			{
				CGEvent::tap_enable(port, true);
			}
			return event.as_ptr();
		}
		// SAFETY: the tap callback receives a valid event for the tap's life.
		let reference = unsafe { &*event.as_ptr() };
		let keycode =
			CGEvent::integer_value_field(Some(reference), CGEventField::KeyboardEventKeycode) as u32;
		let modifiers_held = CGEvent::flags(Some(reference)).contains(context.chord.modifiers);
		let transition = if ty == CGEventType::KeyDown {
			if keycode == context.chord.keycode
				&& modifiers_held
				&& !context.pressed.swap(true, Ordering::SeqCst)
			{
				Some("press")
			} else {
				None
			}
		} else if ty == CGEventType::KeyUp {
			if context.pressed.load(Ordering::SeqCst)
				&& (keycode == context.chord.keycode || !modifiers_held)
				&& context.pressed.swap(false, Ordering::SeqCst)
			{
				Some("release")
			} else {
				None
			}
		} else {
			None
		};
		if let Some(name) = transition {
			context
				.callback
				.call(Ok(name.to_string()), ThreadsafeFunctionCallMode::NonBlocking);
		}
		event.as_ptr()
	}

	pub(super) struct MacDictationMonitor {
		thread:  Option<JoinHandle<()>>,
		// The monitor thread's run loop as a raw pointer integer
		// (`CFRunLoopRef as usize`). The type itself is neither Send nor
		// Sync (objc2 models the opaque handle over a raw pointer), and an
		// `unsafe impl` on it would be an orphan rule — so only the integer
		// crosses threads, mirroring `context`. The retained handle stays
		// on the monitor thread; Drop reconstructs a reference to call
		// stop/wake_up (CFRunLoopStop is documented thread-safe), and the
		// thread is joined before the context is freed.
		runloop: Arc<Mutex<Option<usize>>>,
		context: usize,
	}

	impl MacDictationMonitor {
		pub(super) fn start(accelerator: &str, callback: DictationCallback) -> Result<Self> {
			let chord = parse_chord(accelerator).map_err(napi::Error::from_reason)?;
			let context = Box::new(MacMonitorContext {
				chord,
				callback,
				pressed: AtomicBool::new(false),
				tap_port: Mutex::new(None),
			});
			let context_ptr = Box::into_raw(context) as usize;
			let runloop_slot = Arc::new(Mutex::new(None));
			let (ready, receive) = flume::bounded(1);
			let thread_slot = Arc::clone(&runloop_slot);
			let worker = thread::Builder::new()
				.name("dictation-hotkey".into())
				.spawn(move || {
					// SAFETY: context_ptr stays allocated until Drop joins this
					// thread.
					let context_ref = unsafe { &*(context_ptr as *const MacMonitorContext) };
					// kCGEventKeyDown (10) | kCGEventKeyUp (11) mask bits.
					let mask: u64 = (1 << 10) | (1 << 11);
					let callback_fn: CGEventTapCallBack = Some(observe);
					// SAFETY: listen-only session tap; the callback only reads
					// the event and returns it unchanged.
					let tap = unsafe {
						CGEvent::tap_create(
							CGEventTapLocation::SessionEventTap,
							CGEventTapPlacement::HeadInsertEventTap,
							CGEventTapOptions::ListenOnly,
							mask,
							callback_fn,
							context_ptr as *mut c_void,
						)
					};
					let Some(tap) = tap else {
						let _ = ready.send(None);
						return;
					};
					if let Ok(mut slot) = context_ref.tap_port.lock() {
						*slot = Some(tap.clone());
					}
					let Some(source) = CFMachPort::new_run_loop_source(None, Some(&tap), 0) else {
						let _ = ready.send(None);
						return;
					};
					let Some(runloop) = CFRunLoop::current() else {
						let _ = ready.send(None);
						return;
					};
					// SAFETY: `kCFRunLoopCommonModes` is a CoreFoundation
					// constant mode array; reading it only borrows the
					// well-known common-modes set for this registration.
					runloop.add_source(Some(&source), unsafe { kCFRunLoopCommonModes });
					if let Ok(mut slot) = thread_slot.lock() {
						// SAFETY: `runloop` is the current thread's loop (just
						// retained by `CFRunLoop::current()`); its address is
						// stable for the loop's lifetime, and only `stop` /
						// `wake_up` are ever called through it, from Drop.
						*slot = Some((&*runloop as *const CFRunLoop) as usize);
					}
					CGEvent::tap_enable(&tap, true);
					let _ = ready.send(Some(()));
					CFRunLoop::run();
					if let Ok(mut slot) = context_ref.tap_port.lock() {
						*slot = None;
					}
				})
				.map_err(|error| {
					napi::Error::from_reason(format!("cannot start dictation keyboard monitor: {error}"))
				})?;
			let Some(()) = receive.recv().ok().flatten() else {
				let _ = worker.join();
				// SAFETY: the failed thread never ran the callback past creation.
				unsafe { drop(Box::from_raw(context_ptr as *mut MacMonitorContext)) };
				return Err(napi::Error::from_reason(
					"cannot install the macOS dictation event tap (Input Monitoring permission?)",
				));
			};
			Ok(Self { thread: Some(worker), runloop: runloop_slot, context: context_ptr })
		}
	}

	impl Drop for MacDictationMonitor {
		fn drop(&mut self) {
			if let Ok(mut slot) = self.runloop.lock()
				&& let Some(ptr) = slot.take()
			{
				// SAFETY: the slot only ever holds the monitor thread's
				// retained run loop (stored before `CFRunLoop::run()`),
				// and the loop outlives this reference until the thread
				// exits below; stop/wake_up are safe from any thread.
				let runloop = unsafe { &*(ptr as *const CFRunLoop) };
				runloop.stop();
				runloop.wake_up();
			}
			if let Some(worker) = self.thread.take()
				&& worker.thread().id() != thread::current().id()
			{
				let _ = worker.join();
			}
			// SAFETY: the tap's run loop has stopped and its thread joined,
			// so no callback can touch the context anymore.
			unsafe { drop(Box::from_raw(self.context as *mut MacMonitorContext)) };
		}
	}
}

/// Linux X11 polling monitor: samples the X server keymap from a thread
/// (physical state only — synthetic `XSendEvent` does not move the keymap)
/// and emits press/release edges for the chord. Wayland sessions have no
/// global keymap to read (`XWayland` only sees its own clients), so a
/// `WAYLAND_DISPLAY` environment fails startup and the caller falls back
/// to the toggle shortcut.
#[cfg(target_os = "linux")]
mod linux_hook {
	use std::{
		sync::{
			Arc,
			atomic::{AtomicBool, Ordering},
		},
		thread::{self, JoinHandle},
		time::Duration,
	};

	use napi::bindgen_prelude::Result;
	use x11rb::{
		connect,
		connection::Connection,
		protocol::xproto::{Keycode, Keysym, get_keyboard_mapping, query_keymap},
	};

	use super::{DictationCallback, ThreadsafeFunctionCallMode};

	struct LinuxChord {
		main_keycode:      Keycode,
		modifier_keycodes: Vec<Keycode>,
	}

	fn keysyms_for(token: &str) -> Option<Vec<Keysym>> {
		// Modifier tokens expand to left+right keysyms.
		match token.to_ascii_lowercase().as_str() {
			"commandorcontrol" | "control" | "ctrl" => Some(vec![0xffe3, 0xffe4]),
			"alt" | "option" => Some(vec![0xffe9, 0xffea]),
			"shift" => Some(vec![0xffe1, 0xffe2]),
			"super" | "meta" | "win" => Some(vec![0xffeb, 0xffec]),
			_ => None,
		}
	}

	fn main_keysym(token: &str) -> std::result::Result<Keysym, String> {
		let named = match token {
			"Space" => 0x20,
			"Enter" | "Return" => 0xff0d,
			"Tab" => 0xff09,
			"Backspace" => 0xff08,
			"Delete" => 0xffff,
			"Escape" => 0xff1b,
			"Home" => 0xff50,
			"End" => 0xff60,
			"PageUp" => 0xff55,
			"PageDown" => 0xff56,
			"ArrowLeft" => 0xff51,
			"ArrowRight" => 0xff53,
			"ArrowUp" => 0xff52,
			"ArrowDown" => 0xff54,
			_ => {
				if let Some(number) = token
					.strip_prefix('F')
					.and_then(|value| value.parse::<u32>().ok())
					&& (1..=12).contains(&number)
				{
					0xffbe + number - 1
				} else if token.len() == 1 {
					token
						.chars()
						.next()
						.map_or(0, |ch| ch.to_ascii_lowercase() as u32)
				} else {
					return Err(format!("unsupported dictation key {token}"));
				}
			},
		};
		if named == 0 {
			return Err(format!("unsupported dictation key {token}"));
		}
		Ok(named)
	}

	fn parse_chord(
		conn: &impl Connection,
		accelerator: &str,
	) -> std::result::Result<LinuxChord, String> {
		let setup = conn.setup();
		let (min_keycode, max_keycode) = (setup.min_keycode, setup.max_keycode);
		// Keyboard mapping in chunks of at most 255 keycodes.
		let mut level0: Vec<Keysym> = Vec::new();
		// Assigned from every reply before any read (see below); no reader
		// ever sees an uninitialized stride.
		let mut per_keycode: usize;
		let mut first = min_keycode;
		loop {
			let remaining = max_keycode - first + 1;
			let count = remaining.clamp(0, 255);
			let reply = get_keyboard_mapping(conn, first, count)
				.map_err(|err| err.to_string())
				.and_then(|cookie| cookie.reply().map_err(|err| err.to_string()))
				.map_err(|err| format!("cannot read X11 keyboard mapping: {err}"))?;
			per_keycode = reply.keysyms_per_keycode as usize;
			if first == min_keycode {
				level0 = reply
					.keysyms
					.iter()
					.step_by(per_keycode.max(1))
					.copied()
					.collect();
			} else {
				level0.extend(reply.keysyms.iter().step_by(per_keycode.max(1)).copied());
			}
			if remaining <= count {
				break;
			}
			first += count;
		}
		let keycodes_for = |keysyms: &[Keysym]| -> Vec<Keycode> {
			let mut found = Vec::new();
			for (index, keysym) in level0.iter().enumerate() {
				if keysyms.contains(keysym) {
					found.push(min_keycode + index as Keycode);
				}
			}
			found
		};

		let mut modifier_keycodes: Vec<Keycode> = Vec::new();
		let mut main_key: Option<Keysym> = None;
		for token in accelerator.split('+').map(str::trim) {
			if let Some(symbols) = keysyms_for(token) {
				let codes = keycodes_for(&symbols);
				if codes.is_empty() {
					return Err(format!("modifier key not found on this keyboard: {token}"));
				}
				modifier_keycodes.extend(codes);
			} else {
				if main_key.is_some() {
					return Err(format!("multiple main keys in {accelerator}"));
				}
				main_key = Some(main_keysym(token)?);
			}
		}
		if modifier_keycodes.is_empty() {
			return Err("hold chord requires a modifier".into());
		}
		let main_key = main_key.ok_or_else(|| "hold chord requires a main key".to_string())?;
		let main_codes = keycodes_for(&[main_key]);
		let main_keycode = *main_codes
			.first()
			.ok_or_else(|| format!("dictation key not found on this keyboard: {accelerator}"))?;
		Ok(LinuxChord { main_keycode, modifier_keycodes })
	}

	pub(super) struct LinuxDictationMonitor {
		thread: Option<JoinHandle<()>>,
		stop:   Arc<AtomicBool>,
	}

	impl LinuxDictationMonitor {
		pub(super) fn start(accelerator: &str, callback: DictationCallback) -> Result<Self> {
			if std::env::var_os("WAYLAND_DISPLAY").is_some_and(|value| !value.is_empty()) {
				return Err(napi::Error::from_reason(
					"hold-to-talk keyboard monitoring needs an X11 session (Wayland has no global \
					 keymap)",
				));
			}
			let (ready, receive) = flume::bounded(1);
			let stop: Arc<AtomicBool> = Arc::default();
			let thread_stop = Arc::clone(&stop);
			let accelerator = accelerator.to_string();
			let worker = thread::Builder::new()
				.name("dictation-hotkey".into())
				.spawn(move || {
					let Ok((conn, _screen)) = connect(None::<&str>) else {
						let _ = ready.send(None);
						return;
					};
					let Ok(chord) = parse_chord(&conn, &accelerator) else {
						let _ = ready.send(None);
						return;
					};
					let is_down = |keys: &[u8; 32], keycode: Keycode| -> bool {
						let index = keycode as usize;
						keys[index / 8] & (1 << (index % 8)) != 0
					};
					if query_keymap(&conn)
						.ok()
						.and_then(|cookie| cookie.reply().ok())
						.is_none()
					{
						let _ = ready.send(None);
						return;
					}
					let _ = ready.send(Some(()));
					let mut pressed = false;
					while !thread_stop.load(Ordering::SeqCst) {
						if let Some(reply) = query_keymap(&conn)
							.ok()
							.and_then(|cookie| cookie.reply().ok())
						{
							let chord_down = is_down(&reply.keys, chord.main_keycode)
								&& chord
									.modifier_keycodes
									.iter()
									.all(|keycode| is_down(&reply.keys, *keycode));
							if chord_down && !pressed {
								pressed = true;
								callback
									.call(Ok("press".to_string()), ThreadsafeFunctionCallMode::NonBlocking);
							} else if !chord_down && pressed {
								pressed = false;
								callback.call(
									Ok("release".to_string()),
									ThreadsafeFunctionCallMode::NonBlocking,
								);
							}
						}
						thread::sleep(Duration::from_millis(8));
					}
				})
				.map_err(|error| {
					napi::Error::from_reason(format!("cannot start dictation keyboard monitor: {error}"))
				})?;
			let Some(()) = receive.recv().ok().flatten() else {
				let _ = worker.join();
				return Err(napi::Error::from_reason(
					"cannot install the X11 dictation keyboard monitor",
				));
			};
			Ok(Self { thread: Some(worker), stop })
		}
	}

	impl Drop for LinuxDictationMonitor {
		fn drop(&mut self) {
			self.stop.store(true, Ordering::SeqCst);
			if let Some(worker) = self.thread.take()
				&& worker.thread().id() != thread::current().id()
			{
				let _ = worker.join();
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use super::{DictationTransition, HoldChord, HoldChordMonitor, KeyEvent, KeyEventKind};

	fn event(key: u32, kind: KeyEventKind) -> KeyEvent {
		KeyEvent { key, kind, injected: false, modifiers_held: true }
	}

	#[test]
	fn parses_supported_accelerators_and_rejects_bare_keys() {
		let chord = HoldChord::parse("CommandOrControl+Alt+Space").unwrap();
		assert_eq!(chord.key(), 0x20);
		assert_eq!(chord.modifiers(), &[0x11, 0x12]);
		assert!(HoldChord::parse("Control+Shift+F4").is_ok());
		assert!(HoldChord::parse("Space").is_err());
		assert!(HoldChord::parse("Control+NotAKey").is_err());
		assert!(HoldChord::parse("Control+Escape").is_err());
	}

	#[test]
	fn emits_one_press_and_release_across_repeat_and_unrelated_keys() {
		let chord = HoldChord::parse("Control+Alt+Space").unwrap();
		let mut monitor = HoldChordMonitor::new(chord);
		assert_eq!(monitor.reduce(event(0x20, KeyEventKind::Down)), Some(DictationTransition::Press));
		assert_eq!(monitor.reduce(event(0x20, KeyEventKind::Down)), None);
		assert_eq!(monitor.reduce(event(0x41, KeyEventKind::Down)), None);
		assert_eq!(monitor.reduce(event(0x41, KeyEventKind::Up)), None);
		assert_eq!(monitor.reduce(event(0x20, KeyEventKind::Up)), Some(DictationTransition::Release));
		assert_eq!(monitor.reduce(event(0x20, KeyEventKind::Up)), None);
	}

	#[test]
	fn releasing_a_required_modifier_finishes_before_the_main_key() {
		let chord = HoldChord::parse("Control+Alt+Space").unwrap();
		let mut monitor = HoldChordMonitor::new(chord);
		assert_eq!(monitor.reduce(event(0x20, KeyEventKind::Down)), Some(DictationTransition::Press));
		assert_eq!(monitor.reduce(event(0x11, KeyEventKind::Up)), Some(DictationTransition::Release));
		assert_eq!(monitor.reduce(event(0x20, KeyEventKind::Up)), None);
	}

	#[test]
	fn releasing_left_or_right_windows_modifier_vk_emits_release() {
		let chord = HoldChord::parse("Control+Alt+Space").unwrap();
		let mut monitor = HoldChordMonitor::new(chord.clone());
		assert_eq!(monitor.reduce(event(0x20, KeyEventKind::Down)), Some(DictationTransition::Press));
		assert_eq!(monitor.reduce(event(0xa2, KeyEventKind::Up)), Some(DictationTransition::Release));
		assert_eq!(monitor.reduce(event(0x20, KeyEventKind::Up)), None);

		let mut monitor_alt = HoldChordMonitor::new(chord);
		assert_eq!(monitor_alt.reduce(event(0x20, KeyEventKind::Down)), Some(DictationTransition::Press));
		assert_eq!(monitor_alt.reduce(event(0xa4, KeyEventKind::Up)), Some(DictationTransition::Release));
		assert_eq!(monitor_alt.reduce(event(0x20, KeyEventKind::Up)), None);
	}

	#[test]
	fn ignores_injected_events_and_chords_without_modifiers() {
		let chord = HoldChord::parse("Control+Space").unwrap();
		let mut monitor = HoldChordMonitor::new(chord);
		let mut injected = event(0x20, KeyEventKind::Down);
		injected.injected = true;
		assert_eq!(monitor.reduce(injected), None);
		assert_eq!(
			monitor.reduce(KeyEvent { modifiers_held: false, ..event(0x20, KeyEventKind::Down) }),
			None
		);
		assert_eq!(monitor.reduce(event(0x20, KeyEventKind::Up)), None);
	}
}
