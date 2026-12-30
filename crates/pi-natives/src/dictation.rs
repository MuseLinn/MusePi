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
		#[napi(
			ts_arg_type = "(error: Error | null, event: \"press\" | \"release\" | \"cancel\") => void"
		)]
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
	Cancel,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "Windows VK modifier spec; exercised by tests off-Windows")
)]
pub enum ModifierSide {
	Either,
	Left,
	Right,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "Windows VK modifier spec; exercised by tests off-Windows")
)]
pub enum ModifierKind {
	Control,
	Alt,
	Shift,
	Super,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "Windows VK modifier spec; exercised by tests off-Windows")
)]
pub struct ModifierReq {
	pub kind: ModifierKind,
	pub side: ModifierSide,
}

impl ModifierReq {
	const fn mask(self) -> u8 {
		match (self.kind, self.side) {
			(ModifierKind::Control, ModifierSide::Left) => ModifierBits::LCTRL,
			(ModifierKind::Control, ModifierSide::Right) => ModifierBits::RCTRL,
			(ModifierKind::Control, ModifierSide::Either) => ModifierBits::LCTRL | ModifierBits::RCTRL,
			(ModifierKind::Alt, ModifierSide::Left) => ModifierBits::LALT,
			(ModifierKind::Alt, ModifierSide::Right) => ModifierBits::RALT,
			(ModifierKind::Alt, ModifierSide::Either) => ModifierBits::LALT | ModifierBits::RALT,
			(ModifierKind::Shift, ModifierSide::Left) => ModifierBits::LSHIFT,
			(ModifierKind::Shift, ModifierSide::Right) => ModifierBits::RSHIFT,
			(ModifierKind::Shift, ModifierSide::Either) => ModifierBits::LSHIFT | ModifierBits::RSHIFT,
			(ModifierKind::Super, ModifierSide::Left) => ModifierBits::LWIN,
			(ModifierKind::Super, ModifierSide::Right) => ModifierBits::RWIN,
			(ModifierKind::Super, ModifierSide::Either) => ModifierBits::LWIN | ModifierBits::RWIN,
		}
	}
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "Windows VK modifier bitmask; exercised by tests off-Windows")
)]
pub struct ModifierBits(pub u8);

#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "Windows VK modifier bitmask; exercised by tests off-Windows")
)]
impl ModifierBits {
	pub const LALT: u8 = 1 << 2;
	pub const LCTRL: u8 = 1 << 0;
	pub const LSHIFT: u8 = 1 << 4;
	pub const LWIN: u8 = 1 << 6;
	pub const RALT: u8 = 1 << 3;
	pub const RCTRL: u8 = 1 << 1;
	pub const RSHIFT: u8 = 1 << 5;
	pub const RWIN: u8 = 1 << 7;

	pub const fn from_vk(vk: u32) -> Option<u8> {
		match vk {
			0xa2 => Some(Self::LCTRL),
			0xa3 => Some(Self::RCTRL),
			0x11 => Some(Self::LCTRL | Self::RCTRL),
			0xa4 => Some(Self::LALT),
			0xa5 => Some(Self::RALT),
			0x12 => Some(Self::LALT | Self::RALT),
			0xa0 => Some(Self::LSHIFT),
			0xa1 => Some(Self::RSHIFT),
			0x10 => Some(Self::LSHIFT | Self::RSHIFT),
			0x5b => Some(Self::LWIN),
			0x5c => Some(Self::RWIN),
			_ => None,
		}
	}

	pub const fn set_vk(&mut self, vk: u32, down: bool) {
		if let Some(bit) = Self::from_vk(vk) {
			if down {
				self.0 |= bit;
			} else {
				self.0 &= !bit;
			}
		}
	}

	pub const fn matches_req(self, req: ModifierReq) -> bool {
		(self.0 & req.mask()) != 0
	}

	pub fn has_extra_for(self, reqs: &[ModifierReq]) -> bool {
		let allowed = reqs.iter().fold(0_u8, |acc, req| acc | req.mask());
		(self.0 & !allowed) != 0
	}

	pub fn any_required_down(self, reqs: &[ModifierReq]) -> bool {
		reqs.iter().any(|req| self.matches_req(*req))
	}
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "Windows VK chord; macOS/Linux parse their own")
)]
pub struct HoldChord {
	key:       Option<u32>,
	modifiers: Vec<ModifierReq>,
}

fn parse_modifier_token(token: &str) -> Option<ModifierReq> {
	let (kind, side) = match token.to_ascii_lowercase().as_str() {
		"commandorcontrol" | "command" | "cmd" | "control" | "ctrl" => {
			(ModifierKind::Control, ModifierSide::Either)
		},
		"leftcontrol" | "leftctrl" | "lctrl" => (ModifierKind::Control, ModifierSide::Left),
		"rightcontrol" | "rightctrl" | "rctrl" => (ModifierKind::Control, ModifierSide::Right),
		"alt" | "option" | "opt" => (ModifierKind::Alt, ModifierSide::Either),
		"leftalt" | "leftoption" | "lalt" => (ModifierKind::Alt, ModifierSide::Left),
		"rightalt" | "rightoption" | "ralt" => (ModifierKind::Alt, ModifierSide::Right),
		"shift" => (ModifierKind::Shift, ModifierSide::Either),
		"leftshift" | "lshift" => (ModifierKind::Shift, ModifierSide::Left),
		"rightshift" | "rshift" => (ModifierKind::Shift, ModifierSide::Right),
		"super" | "meta" | "win" => (ModifierKind::Super, ModifierSide::Either),
		"leftsuper" | "leftmeta" | "leftwin" | "lwin" => (ModifierKind::Super, ModifierSide::Left),
		"rightsuper" | "rightmeta" | "rightwin" | "rwin" => {
			(ModifierKind::Super, ModifierSide::Right)
		},
		_ => return None,
	};
	Some(ModifierReq { kind, side })
}

#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "Windows VK chord; exercised by tests off-Windows")
)]
impl HoldChord {
	pub fn parse(accelerator: &str) -> std::result::Result<Self, String> {
		let mut modifiers: Vec<ModifierReq> = Vec::new();
		let mut key = None;
		for token in accelerator
			.split('+')
			.map(str::trim)
			.filter(|token| !token.is_empty())
		{
			if let Some(modifier) = parse_modifier_token(token) {
				if let Some(existing) = modifiers
					.iter_mut()
					.find(|entry| entry.kind == modifier.kind)
				{
					*existing = modifier;
				} else {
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
			if key.is_some_and(|vk| (0x70..=0x87).contains(&vk)) {
				return Ok(Self { key, modifiers });
			}
			return Err("hold chord requires a modifier or function key".into());
		}
		if key.is_none() && modifiers.len() == 1 && modifiers[0].kind == ModifierKind::Shift {
			return Err("shift alone cannot be a dictation shortcut".into());
		}
		Ok(Self { key, modifiers })
	}

	pub const fn key(&self) -> Option<u32> {
		self.key
	}

	pub fn modifiers(&self) -> &[ModifierReq] {
		&self.modifiers
	}

	pub const fn is_modifier_only(&self) -> bool {
		self.key.is_none()
	}

	pub fn masks_windows_menu(&self) -> bool {
		self.is_modifier_only()
			&& self
				.modifiers
				.iter()
				.any(|req| matches!(req.kind, ModifierKind::Alt | ModifierKind::Super))
	}

	pub fn all_modifiers_held(&self, held: ModifierBits) -> bool {
		self.modifiers.iter().all(|req| held.matches_req(*req))
	}

	pub fn matches_modifier_vk(&self, vk: u32) -> bool {
		let Some(bit) = ModifierBits::from_vk(vk) else {
			return false;
		};
		self.modifiers.iter().any(|req| (req.mask() & bit) != 0)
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
	pub held_modifiers: ModifierBits,
}

#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "shared chord reducer exercised by tests off-Windows")
)]
pub struct HoldChordMonitor {
	chord:  HoldChord,
	active: bool,
	dirty:  bool,
}

#[cfg_attr(
	not(windows),
	allow(dead_code, reason = "shared chord reducer exercised by tests off-Windows")
)]
impl HoldChordMonitor {
	pub const fn new(chord: HoldChord) -> Self {
		Self { chord, active: false, dirty: false }
	}

	pub const fn chord(&self) -> &HoldChord {
		&self.chord
	}

	pub fn reduce(&mut self, event: KeyEvent) -> Option<DictationTransition> {
		if event.injected {
			return None;
		}
		let Some(main_key) = self.chord.key else {
			return self.reduce_modifier_only(event);
		};
		match event.kind {
			KeyEventKind::Down => {
				if !self.active
					&& event.key == main_key
					&& self.chord.all_modifiers_held(event.held_modifiers)
				{
					self.active = true;
					return Some(DictationTransition::Press);
				}
			},
			KeyEventKind::Up => {
				if self.active
					&& (event.key == main_key
						|| self.chord.matches_modifier_vk(event.key)
						|| !self.chord.all_modifiers_held(event.held_modifiers))
				{
					self.active = false;
					return Some(DictationTransition::Release);
				}
			},
		}
		None
	}

	fn reduce_modifier_only(&mut self, event: KeyEvent) -> Option<DictationTransition> {
		match event.kind {
			KeyEventKind::Down => {
				if !self.chord.matches_modifier_vk(event.key) {
					self.dirty = true;
					if self.active {
						self.active = false;
						return Some(DictationTransition::Cancel);
					}
					return None;
				}
				if self.active {
					return None;
				}
				if event.held_modifiers.has_extra_for(self.chord.modifiers()) {
					self.dirty = true;
					return None;
				}
				if !self.dirty && self.chord.all_modifiers_held(event.held_modifiers) {
					self.active = true;
					return Some(DictationTransition::Press);
				}
			},
			KeyEventKind::Up => {
				if self.active && !self.chord.all_modifiers_held(event.held_modifiers) {
					self.active = false;
					self.dirty = event
						.held_modifiers
						.any_required_down(self.chord.modifiers());
					return Some(DictationTransition::Release);
				}
				if self.dirty
					&& !event
						.held_modifiers
						.any_required_down(self.chord.modifiers())
				{
					self.dirty = false;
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
			Input::KeyboardAndMouse::{
				GetAsyncKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY,
				KEYEVENTF_KEYUP, SendInput,
			},
			WindowsAndMessaging::{
				CallNextHookEx, GetMessageW, KBDLLHOOKSTRUCT, LLKHF_EXTENDED, LLKHF_INJECTED, MSG,
				PM_NOREMOVE, PeekMessageW, PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx,
				WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_QUIT, WM_SYSKEYDOWN, WM_SYSKEYUP,
			},
		},
	};

	use super::{
		DictationCallback, DictationTransition, HoldChord, HoldChordMonitor, KeyEvent, KeyEventKind,
		ModifierBits, ThreadsafeFunctionCallMode,
	};

	/// Unassigned virtual key injected between an Alt/Win press and release so
	/// Windows keeps the active window's menu bar / Start menu closed.
	const MENU_MASK_VK: u16 = 0xe8;
	const SIDED_MODIFIER_VKS: [u32; 8] = [0xa2, 0xa3, 0xa4, 0xa5, 0xa0, 0xa1, 0x5b, 0x5c];

	struct ActiveMonitor {
		monitor:  HoldChordMonitor,
		callback: DictationCallback,
	}

	thread_local! { static ACTIVE: RefCell<Option<ActiveMonitor>> = const { RefCell::new(None) }; }

	fn read_held_modifiers() -> ModifierBits {
		let mut bits = ModifierBits::default();
		for vk in SIDED_MODIFIER_VKS {
			// SAFETY: reads asynchronous state of a virtual key.
			if (unsafe { GetAsyncKeyState(vk as i32) }) < 0 {
				bits.set_vk(vk, true);
			}
		}
		bits
	}

	fn send_menu_masked_release(vk: u32, scan_code: u32, flags: u32) -> bool {
		let extended = if flags & LLKHF_EXTENDED != 0 {
			KEYEVENTF_EXTENDEDKEY
		} else {
			0
		};
		let input = |w_vk: u16, w_scan: u16, dw_flags: u32| INPUT {
			r#type:    INPUT_KEYBOARD,
			Anonymous: INPUT_0 {
				ki: KEYBDINPUT {
					wVk:         w_vk,
					wScan:       w_scan,
					dwFlags:     dw_flags,
					time:        0,
					dwExtraInfo: 0,
				},
			},
		};
		let inputs = [
			input(MENU_MASK_VK, 0, 0),
			input(MENU_MASK_VK, 0, KEYEVENTF_KEYUP),
			input(vk as u16, scan_code as u16, KEYEVENTF_KEYUP | extended),
		];
		// SAFETY: `inputs` is a valid contiguous slice of INPUT structures.
		let sent =
			unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), size_of::<INPUT>() as i32) };
		sent as usize == inputs.len()
	}

	unsafe extern "system" fn observe(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
		let mut mask_release: Option<(u32, u32, u32)> = None;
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
				let injected = key.flags & LLKHF_INJECTED != 0;
				ACTIVE.with_borrow_mut(|active| {
					if let Some(active) = active {
						let mut held_modifiers = read_held_modifiers();
						// WH_KEYBOARD_LL runs before the OS updates GetAsyncKeyState
						// for the event being delivered, so apply it explicitly.
						held_modifiers.set_vk(key.vkCode, kind == KeyEventKind::Down);
						let transition = active.monitor.reduce(KeyEvent {
							key: key.vkCode,
							kind,
							injected,
							held_modifiers,
						});
						let event = match transition {
							Some(DictationTransition::Press) => Some("press"),
							Some(DictationTransition::Release) => Some("release"),
							Some(DictationTransition::Cancel) => Some("cancel"),
							None => None,
						};
						if !injected
							&& kind == KeyEventKind::Up
							&& transition == Some(DictationTransition::Release)
							&& active.monitor.chord().masks_windows_menu()
							&& matches!(key.vkCode, 0xa4 | 0xa5 | 0x12 | 0x5b | 0x5c)
						{
							mask_release = Some((key.vkCode, key.scanCode, key.flags));
						}
						if let Some(event) = event {
							active
								.callback
								.call(Ok(event.to_string()), ThreadsafeFunctionCallMode::NonBlocking);
						}
					}
				});
			}
		}
		if let Some((vk, scan_code, flags)) = mask_release
			&& send_menu_masked_release(vk, scan_code, flags)
		{
			return 1;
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
		keycode:   Option<u32>,
		modifiers: CGEventFlags,
	}

	struct MacMonitorContext {
		chord:    MacChord,
		callback: DictationCallback,
		pressed:  AtomicBool,
		dirty:    AtomicBool,
		tap_port: Mutex<Option<CFRetained<CFMachPort>>>,
	}

	fn parse_chord(accelerator: &str) -> std::result::Result<MacChord, String> {
		let mut modifiers = CGEventFlags::empty();
		let mut keycode: Option<u32> = None;
		for token in accelerator
			.split('+')
			.map(str::trim)
			.filter(|token| !token.is_empty())
		{
			match token.to_ascii_lowercase().as_str() {
				"commandorcontrol" | "command" | "cmd" | "super" | "meta" | "win" | "leftsuper"
				| "leftmeta" | "leftwin" | "lwin" | "rightsuper" | "rightmeta" | "rightwin"
				| "rwin" => {
					modifiers |= CGEventFlags::MaskCommand;
				},
				"control" | "ctrl" | "leftcontrol" | "leftctrl" | "lctrl" | "rightcontrol"
				| "rightctrl" | "rctrl" => modifiers |= CGEventFlags::MaskControl,
				"alt" | "option" | "opt" | "leftalt" | "leftoption" | "lalt" | "rightalt"
				| "rightoption" | "ralt" => modifiers |= CGEventFlags::MaskAlternate,
				"shift" | "leftshift" | "lshift" | "rightshift" | "rshift" => {
					modifiers |= CGEventFlags::MaskShift;
				},
				_ => {
					if keycode.is_some() {
						return Err(format!("multiple main keys in {accelerator}"));
					}
					keycode = Some(mac_keycode(token)?);
				},
			}
		}
		if modifiers.is_empty() {
			if let Some(code) = keycode
				&& [
					122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79,
					80, 90,
				]
				.contains(&code)
			{
				return Ok(MacChord { keycode: Some(code), modifiers });
			}
			return Err("hold chord requires a modifier or function key".into());
		}
		if keycode.is_none() && modifiers == CGEventFlags::MaskShift {
			return Err("shift alone cannot be a dictation shortcut".into());
		}
		Ok(MacChord { keycode, modifiers })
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
		let flags = CGEvent::flags(Some(reference));
		let relevant_mask = CGEventFlags::MaskCommand
			| CGEventFlags::MaskControl
			| CGEventFlags::MaskAlternate
			| CGEventFlags::MaskShift;
		let relevant_flags = flags & relevant_mask;
		let modifiers_held = relevant_flags.contains(context.chord.modifiers);
		let extra_modifiers = !(relevant_flags & !context.chord.modifiers).is_empty();
		let transition = if let Some(target_keycode) = context.chord.keycode {
			if ty == CGEventType::KeyDown {
				if keycode == target_keycode
					&& modifiers_held
					&& !context.pressed.swap(true, Ordering::SeqCst)
				{
					Some("press")
				} else {
					None
				}
			} else if ty == CGEventType::KeyUp {
				if context.pressed.load(Ordering::SeqCst)
					&& (keycode == target_keycode || !modifiers_held)
					&& context.pressed.swap(false, Ordering::SeqCst)
				{
					Some("release")
				} else {
					None
				}
			} else {
				None
			}
		} else if ty == CGEventType::KeyDown {
			context.dirty.store(true, Ordering::SeqCst);
			if context.pressed.swap(false, Ordering::SeqCst) {
				Some("cancel")
			} else {
				None
			}
		} else if ty == CGEventType::FlagsChanged {
			if context.pressed.load(Ordering::SeqCst) {
				if extra_modifiers {
					context.dirty.store(true, Ordering::SeqCst);
					context.pressed.store(false, Ordering::SeqCst);
					Some("cancel")
				} else if !modifiers_held {
					context.pressed.store(false, Ordering::SeqCst);
					if !(relevant_flags & context.chord.modifiers).is_empty() {
						context.dirty.store(true, Ordering::SeqCst);
					}
					Some("release")
				} else {
					None
				}
			} else if context.dirty.load(Ordering::SeqCst) {
				if (relevant_flags & context.chord.modifiers).is_empty() {
					context.dirty.store(false, Ordering::SeqCst);
				}
				None
			} else if extra_modifiers {
				context.dirty.store(true, Ordering::SeqCst);
				None
			} else if modifiers_held {
				context.pressed.store(true, Ordering::SeqCst);
				Some("press")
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
				dirty: AtomicBool::new(false),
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
					// kCGEventKeyDown (10) | kCGEventKeyUp (11) |
					// kCGEventFlagsChanged (12) mask bits.
					let mask: u64 = (1 << 10) | (1 << 11) | (1 << 12);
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
		main_keycode:    Option<Keycode>,
		modifier_groups: Vec<Vec<Keycode>>,
	}

	fn keysyms_for(token: &str) -> Option<(u8, Vec<Keysym>)> {
		// (group_id, keysyms): group_id deduplicates same modifier kind.
		match token.to_ascii_lowercase().as_str() {
			"commandorcontrol" | "command" | "cmd" | "control" | "ctrl" => {
				Some((0, vec![0xffe3, 0xffe4]))
			},
			"leftcontrol" | "leftctrl" | "lctrl" => Some((0, vec![0xffe3])),
			"rightcontrol" | "rightctrl" | "rctrl" => Some((0, vec![0xffe4])),
			"alt" | "option" | "opt" => Some((1, vec![0xffe9, 0xffea])),
			"leftalt" | "leftoption" | "lalt" => Some((1, vec![0xffe9])),
			"rightalt" | "rightoption" | "ralt" => Some((1, vec![0xffea])),
			"shift" => Some((2, vec![0xffe1, 0xffe2])),
			"leftshift" | "lshift" => Some((2, vec![0xffe1])),
			"rightshift" | "rshift" => Some((2, vec![0xffe2])),
			"super" | "meta" | "win" => Some((3, vec![0xffeb, 0xffec])),
			"leftsuper" | "leftmeta" | "leftwin" | "lwin" => Some((3, vec![0xffeb])),
			"rightsuper" | "rightmeta" | "rightwin" | "rwin" => Some((3, vec![0xffec])),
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

		let mut modifier_entries: Vec<(u8, Vec<Keycode>)> = Vec::new();
		let mut main_key: Option<Keysym> = None;
		for token in accelerator
			.split('+')
			.map(str::trim)
			.filter(|token| !token.is_empty())
		{
			if let Some((group_id, symbols)) = keysyms_for(token) {
				let codes = keycodes_for(&symbols);
				if codes.is_empty() {
					return Err(format!("modifier key not found on this keyboard: {token}"));
				}
				if let Some(existing) = modifier_entries.iter_mut().find(|(id, _)| *id == group_id) {
					existing.1 = codes;
				} else {
					modifier_entries.push((group_id, codes));
				}
			} else {
				if main_key.is_some() {
					return Err(format!("multiple main keys in {accelerator}"));
				}
				main_key = Some(main_keysym(token)?);
			}
		}
		if modifier_entries.is_empty() {
			let Some(key) = main_key.filter(|sym| (0xffbe..=0xffc9).contains(sym)) else {
				return Err("hold chord requires a modifier or function key".into());
			};
			let main_codes = keycodes_for(&[key]);
			let main_keycode = *main_codes
				.first()
				.ok_or_else(|| format!("dictation key not found on this keyboard: {accelerator}"))?;
			return Ok(LinuxChord {
				main_keycode:    Some(main_keycode),
				modifier_groups: Vec::new(),
			});
		}
		if main_key.is_none() && modifier_entries.len() == 1 && modifier_entries[0].0 == 2 {
			return Err("shift alone cannot be a dictation shortcut".into());
		}
		let main_keycode = if let Some(key) = main_key {
			let main_codes = keycodes_for(&[key]);
			Some(
				*main_codes
					.first()
					.ok_or_else(|| format!("dictation key not found on this keyboard: {accelerator}"))?,
			)
		} else {
			None
		};
		let modifier_groups = modifier_entries
			.into_iter()
			.map(|(_, codes)| codes)
			.collect();
		Ok(LinuxChord { main_keycode, modifier_groups })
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
					let mut dirty = false;
					let has_extra_keycode = |keys: &[u8; 32], allowed: &[Keycode]| -> bool {
						for (byte_index, byte) in keys.iter().enumerate() {
							let mut mask = *byte;
							while mask != 0 {
								let bit = mask.trailing_zeros() as usize;
								let keycode = (byte_index * 8 + bit) as Keycode;
								if !allowed.contains(&keycode) {
									return true;
								}
								mask &= mask - 1;
							}
						}
						false
					};
					let allowed_modifier_codes: Vec<Keycode> = chord
						.modifier_groups
						.iter()
						.flat_map(|group| group.iter().copied())
						.collect();
					while !thread_stop.load(Ordering::SeqCst) {
						if let Some(reply) = query_keymap(&conn)
							.ok()
							.and_then(|cookie| cookie.reply().ok())
						{
							let mods_down = chord
								.modifier_groups
								.iter()
								.all(|group| group.iter().any(|keycode| is_down(&reply.keys, *keycode)));
							if let Some(main_keycode) = chord.main_keycode {
								let chord_down = is_down(&reply.keys, main_keycode) && mods_down;
								if chord_down && !pressed {
									pressed = true;
									callback.call(
										Ok("press".to_string()),
										ThreadsafeFunctionCallMode::NonBlocking,
									);
								} else if !chord_down && pressed {
									pressed = false;
									callback.call(
										Ok("release".to_string()),
										ThreadsafeFunctionCallMode::NonBlocking,
									);
								}
							} else {
								let extra_down = has_extra_keycode(&reply.keys, &allowed_modifier_codes);
								let any_req_down = chord
									.modifier_groups
									.iter()
									.any(|group| group.iter().any(|keycode| is_down(&reply.keys, *keycode)));
								if pressed {
									if extra_down {
										pressed = false;
										dirty = true;
										callback.call(
											Ok("cancel".to_string()),
											ThreadsafeFunctionCallMode::NonBlocking,
										);
									} else if !mods_down {
										pressed = false;
										dirty = any_req_down;
										callback.call(
											Ok("release".to_string()),
											ThreadsafeFunctionCallMode::NonBlocking,
										);
									}
								} else if dirty {
									if !any_req_down {
										dirty = false;
									}
								} else if extra_down {
									if any_req_down {
										dirty = true;
									}
								} else if mods_down {
									pressed = true;
									callback.call(
										Ok("press".to_string()),
										ThreadsafeFunctionCallMode::NonBlocking,
									);
								}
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
	use super::{
		DictationTransition, HoldChord, HoldChordMonitor, KeyEvent, KeyEventKind, ModifierBits,
		ModifierKind, ModifierReq, ModifierSide,
	};

	fn event(key: u32, kind: KeyEventKind) -> KeyEvent {
		KeyEvent {
			key,
			kind,
			injected: false,
			held_modifiers: ModifierBits(ModifierBits::LCTRL | ModifierBits::LALT),
		}
	}

	fn mod_event(key: u32, kind: KeyEventKind, held: u8) -> KeyEvent {
		KeyEvent { key, kind, injected: false, held_modifiers: ModifierBits(held) }
	}

	#[test]
	fn parses_supported_accelerators_and_rejects_bare_keys() {
		let chord = HoldChord::parse("CommandOrControl+Alt+Space").unwrap();
		assert_eq!(chord.key(), Some(0x20));
		assert_eq!(chord.modifiers(), &[
			ModifierReq { kind: ModifierKind::Control, side: ModifierSide::Either },
			ModifierReq { kind: ModifierKind::Alt, side: ModifierSide::Either },
		]);
		assert!(HoldChord::parse("Control+Shift+F4").is_ok());
		assert!(HoldChord::parse("F8").is_ok());
		assert!(HoldChord::parse("Alt").is_ok());
		assert!(HoldChord::parse("LeftAlt").is_ok());
		assert!(HoldChord::parse("RightAlt").is_ok());
		assert!(HoldChord::parse("LeftControl").is_ok());
		assert!(HoldChord::parse("RightControl").is_ok());
		assert!(HoldChord::parse("Control+Alt").is_ok());
		assert!(HoldChord::parse("Control+Alt+").is_ok());
		assert!(HoldChord::parse("Space").is_err());
		assert!(HoldChord::parse("A").is_err());
		assert!(HoldChord::parse("Shift").is_err());
		assert!(HoldChord::parse("LeftShift").is_err());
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
		assert_eq!(
			monitor.reduce(mod_event(0x11, KeyEventKind::Up, ModifierBits::LALT)),
			Some(DictationTransition::Release)
		);
		assert_eq!(monitor.reduce(event(0x20, KeyEventKind::Up)), None);
	}

	#[test]
	fn releasing_left_or_right_windows_modifier_vk_emits_release() {
		let chord = HoldChord::parse("Control+Alt+Space").unwrap();
		let mut monitor = HoldChordMonitor::new(chord.clone());
		assert_eq!(monitor.reduce(event(0x20, KeyEventKind::Down)), Some(DictationTransition::Press));
		assert_eq!(
			monitor.reduce(mod_event(0xa2, KeyEventKind::Up, ModifierBits::LALT)),
			Some(DictationTransition::Release)
		);
		assert_eq!(monitor.reduce(event(0x20, KeyEventKind::Up)), None);

		let mut monitor_alt = HoldChordMonitor::new(chord);
		assert_eq!(
			monitor_alt.reduce(event(0x20, KeyEventKind::Down)),
			Some(DictationTransition::Press)
		);
		assert_eq!(
			monitor_alt.reduce(mod_event(0xa4, KeyEventKind::Up, ModifierBits::LCTRL)),
			Some(DictationTransition::Release)
		);
		assert_eq!(monitor_alt.reduce(event(0x20, KeyEventKind::Up)), None);
	}

	#[test]
	fn ignores_injected_events_and_chords_without_modifiers() {
		let chord = HoldChord::parse("Control+Space").unwrap();
		let mut monitor = HoldChordMonitor::new(chord);
		let mut injected = event(0x20, KeyEventKind::Down);
		injected.injected = true;
		assert_eq!(monitor.reduce(injected), None);
		assert_eq!(monitor.reduce(mod_event(0x20, KeyEventKind::Down, 0)), None);
		assert_eq!(monitor.reduce(event(0x20, KeyEventKind::Up)), None);
	}

	#[test]
	fn modifier_only_left_alt_presses_repeats_and_releases_cleanly() {
		let chord = HoldChord::parse("LeftAlt").unwrap();
		assert!(chord.is_modifier_only());
		assert!(chord.masks_windows_menu());
		let mut monitor = HoldChordMonitor::new(chord);
		assert_eq!(
			monitor.reduce(mod_event(0xa4, KeyEventKind::Down, ModifierBits::LALT)),
			Some(DictationTransition::Press)
		);
		assert_eq!(monitor.reduce(mod_event(0xa4, KeyEventKind::Down, ModifierBits::LALT)), None);
		assert_eq!(
			monitor.reduce(mod_event(0xa4, KeyEventKind::Up, 0)),
			Some(DictationTransition::Release)
		);
	}

	#[test]
	fn left_alt_ignores_right_alt_and_cancels_on_alt_tab_or_shift() {
		let chord = HoldChord::parse("LeftAlt").unwrap();
		let mut monitor = HoldChordMonitor::new(chord);

		// Right Alt never triggers LeftAlt binding.
		assert_eq!(monitor.reduce(mod_event(0xa5, KeyEventKind::Down, ModifierBits::RALT)), None);
		assert_eq!(monitor.reduce(mod_event(0xa5, KeyEventKind::Up, 0)), None);

		// Alt+Tab cancels active hold and cleans dirty on release.
		assert_eq!(
			monitor.reduce(mod_event(0xa4, KeyEventKind::Down, ModifierBits::LALT)),
			Some(DictationTransition::Press)
		);
		assert_eq!(
			monitor.reduce(mod_event(0x09, KeyEventKind::Down, ModifierBits::LALT)),
			Some(DictationTransition::Cancel)
		);
		assert_eq!(monitor.reduce(mod_event(0x09, KeyEventKind::Up, ModifierBits::LALT)), None);
		assert_eq!(monitor.reduce(mod_event(0xa4, KeyEventKind::Up, 0)), None);

		// Next clean press/release works again.
		assert_eq!(
			monitor.reduce(mod_event(0xa4, KeyEventKind::Down, ModifierBits::LALT)),
			Some(DictationTransition::Press)
		);
		// LeftShift joining LeftAlt cancels active hold (IME switch).
		assert_eq!(
			monitor.reduce(mod_event(
				0xa0,
				KeyEventKind::Down,
				ModifierBits::LALT | ModifierBits::LSHIFT
			)),
			Some(DictationTransition::Cancel)
		);
		assert_eq!(monitor.reduce(mod_event(0xa0, KeyEventKind::Up, ModifierBits::LALT)), None);
		assert_eq!(monitor.reduce(mod_event(0xa4, KeyEventKind::Up, 0)), None);

		// Clean press/release after Shift cancel.
		assert_eq!(
			monitor.reduce(mod_event(0xa4, KeyEventKind::Down, ModifierBits::LALT)),
			Some(DictationTransition::Press)
		);
		assert_eq!(
			monitor.reduce(mod_event(0xa4, KeyEventKind::Up, 0)),
			Some(DictationTransition::Release)
		);
	}

	#[test]
	fn multi_modifier_only_chord_requires_all_and_sets_dirty_on_partial_release() {
		let chord = HoldChord::parse("Control+Alt").unwrap();
		assert!(chord.is_modifier_only());
		assert!(chord.masks_windows_menu());
		let mut monitor = HoldChordMonitor::new(chord);

		assert_eq!(monitor.reduce(mod_event(0xa2, KeyEventKind::Down, ModifierBits::LCTRL)), None);
		assert_eq!(
			monitor.reduce(mod_event(
				0xa4,
				KeyEventKind::Down,
				ModifierBits::LCTRL | ModifierBits::LALT
			)),
			Some(DictationTransition::Press)
		);
		// Releasing Alt first stops and keeps dirty while Ctrl is still held.
		assert_eq!(
			monitor.reduce(mod_event(0xa4, KeyEventKind::Up, ModifierBits::LCTRL)),
			Some(DictationTransition::Release)
		);
		// Re-pressing Alt without releasing Ctrl stays dirty (no accidental
		// restart).
		assert_eq!(
			monitor.reduce(mod_event(
				0xa4,
				KeyEventKind::Down,
				ModifierBits::LCTRL | ModifierBits::LALT
			)),
			None
		);
		assert_eq!(monitor.reduce(mod_event(0xa4, KeyEventKind::Up, ModifierBits::LCTRL)), None);
		assert_eq!(monitor.reduce(mod_event(0xa2, KeyEventKind::Up, 0)), None);
		// Fresh clean combo triggers again.
		assert_eq!(monitor.reduce(mod_event(0xa2, KeyEventKind::Down, ModifierBits::LCTRL)), None);
		assert_eq!(
			monitor.reduce(mod_event(
				0xa4,
				KeyEventKind::Down,
				ModifierBits::LCTRL | ModifierBits::LALT
			)),
			Some(DictationTransition::Press)
		);
	}
}
