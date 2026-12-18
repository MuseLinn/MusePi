use std::{thread, time::Duration};

use enigo::{Axis, Button, Coordinate, Direction, Enigo, Keyboard, Mouse, Settings};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE};

use super::{
	super::{
		backend::{DeliveryMode, InputTiming, Modifiers, MouseButton, PointerEvent},
		control,
		error::{CoreResult, DesktopError},
		keys::KeyName,
		types::Target,
	},
	capture,
};

/// Sleep for a pacing interval; zero skips the wait.
fn settle(ms: u16) {
	if ms > 0 {
		thread::sleep(Duration::from_millis(u64::from(ms)));
	}
}

/// Reports whether physical Escape is currently held, letting a paced
/// gesture abort between steps without installing a keyboard hook.
fn escape_pressed() -> bool {
	// SAFETY: GetAsyncKeyState performs a stateless key-state query; a
	// negative result reports the key as currently down.
	let state = unsafe { GetAsyncKeyState(i32::from(VK_ESCAPE)) };
	state < 0
}

/// Saves the system cursor position on creation and restores it on drop, so
/// incidental cursor travel during click/drag/scroll does not strand the
/// user's pointer. Best-effort: capture or restore failure is ignored.
struct CursorGuard {
	previous: Option<(i32, i32)>,
}

impl CursorGuard {
	fn capture() -> Self {
		let mut point = windows_sys::Win32::Foundation::POINT { x: 0, y: 0 };
		// SAFETY: GetCursorPos writes exactly one POINT when it reports success.
		let previous =
			if unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut point) } != 0 {
				Some((point.x, point.y))
			} else {
				None
			};
		Self { previous }
	}
}

impl Drop for CursorGuard {
	fn drop(&mut self) {
		if let Some((x, y)) = self.previous {
			// SAFETY: restoring plain screen coordinates retains no borrowed
			// memory.
			unsafe { windows_sys::Win32::UI::WindowsAndMessaging::SetCursorPos(x, y) };
		}
	}
}

pub(super) fn create_global_input() -> CoreResult<Enigo> {
	let _ = enigo::set_dpi_awareness();
	Enigo::new(&Settings { open_prompt_to_get_permissions: false, ..Settings::default() }).map_err(
		|error| DesktopError::input_failed(format!("Win32 input initialization failed: {error}")),
	)
}

fn enigo_error(error: impl std::fmt::Display) -> DesktopError {
	DesktopError::input_failed(format!("Win32 global input failed: {error}"))
}

const fn button_to_enigo(button: MouseButton) -> Button {
	match button {
		MouseButton::Left => Button::Left,
		MouseButton::Right => Button::Right,
		MouseButton::Middle => Button::Middle,
	}
}

fn modifier_keys(modifiers: Modifiers) -> impl Iterator<Item = KeyName> {
	[
		modifiers.ctrl.then_some(KeyName::Ctrl),
		modifiers.alt.then_some(KeyName::Alt),
		modifiers.shift.then_some(KeyName::Shift),
		modifiers.meta.then_some(KeyName::Meta),
	]
	.into_iter()
	.flatten()
}

fn with_global_modifiers(
	input: &mut Enigo,
	modifiers: Modifiers,
	operation: impl FnOnce(&mut Enigo) -> CoreResult<()>,
) -> CoreResult<()> {
	let keys = modifier_keys(modifiers).collect::<Vec<_>>();
	let mut held: Vec<KeyName> = Vec::with_capacity(keys.len());
	for key in keys {
		if let Err(error) = input.key(key.to_enigo(), Direction::Press) {
			for held_key in held.into_iter().rev() {
				let _ = input.key(held_key.to_enigo(), Direction::Release);
			}
			return Err(enigo_error(error));
		}
		held.push(key);
	}
	let operation_result = operation(input);
	let mut release_result = Ok(());
	for key in held.into_iter().rev() {
		if let Err(error) = input.key(key.to_enigo(), Direction::Release)
			&& release_result.is_ok()
		{
			release_result = Err(enigo_error(error));
		}
	}
	operation_result.and(release_result)
}

fn scroll_steps(delta: f64) -> i32 {
	if delta.abs() < f64::EPSILON {
		0
	} else {
		let magnitude = ((delta.abs() + 50.0) / 100.0).floor().max(1.0);
		delta.signum() as i32 * magnitude.min(f64::from(i32::MAX)) as i32
	}
}

fn global_pointer(input: &mut Enigo, event: PointerEvent) -> CoreResult<()> {
	match event {
		PointerEvent::Click { x, y, button, count, modifiers } => {
			let _cursor = CursorGuard::capture();
			with_global_modifiers(input, modifiers, |input| {
				input
					.move_mouse(x.round() as i32, y.round() as i32, Coordinate::Abs)
					.map_err(enigo_error)?;
				settle(InputTiming::CLICK.move_settle_ms);
				for _ in 0..count {
					if escape_pressed() {
						return Err(DesktopError::cancelled("pointer input aborted by physical Escape"));
					}
					control::check()?;
					input
						.button(button_to_enigo(button), Direction::Click)
						.map_err(enigo_error)?;
					settle(InputTiming::CLICK.press_ms);
				}
				settle(InputTiming::CLICK.after_ms);
				Ok(())
			})
		},
		PointerEvent::Move { x, y } => input
			.move_mouse(x.round() as i32, y.round() as i32, Coordinate::Abs)
			.map_err(enigo_error),
		PointerEvent::Drag { path, button, modifiers } => {
			let Some(&(start_x, start_y)) = path.first() else {
				return Err(DesktopError::input_failed("drag path is empty"));
			};
			let _cursor = CursorGuard::capture();
			with_global_modifiers(input, modifiers, |input| {
				input
					.move_mouse(start_x.round() as i32, start_y.round() as i32, Coordinate::Abs)
					.map_err(enigo_error)?;
				input
					.button(button_to_enigo(button), Direction::Press)
					.map_err(enigo_error)?;
				settle(InputTiming::DRAG.press_ms);
				let movement = path.iter().skip(1).try_for_each(|&(x, y)| {
					if escape_pressed() {
						return Err(DesktopError::cancelled("pointer input aborted by physical Escape"));
					}
					control::check()?;
					input
						.move_mouse(x.round() as i32, y.round() as i32, Coordinate::Abs)
						.map_err(enigo_error)?;
					settle(InputTiming::DRAG.step_ms);
					Ok(())
				});
				let release = input
					.button(button_to_enigo(button), Direction::Release)
					.map_err(enigo_error);
				settle(InputTiming::DRAG.after_ms);
				movement.and(release)
			})
		},
		PointerEvent::Scroll { x, y, dx, dy } => {
			let _cursor = CursorGuard::capture();
			input
				.move_mouse(x.round() as i32, y.round() as i32, Coordinate::Abs)
				.map_err(enigo_error)?;
			let horizontal = scroll_steps(dx);
			let vertical = scroll_steps(dy);
			if horizontal != 0 {
				input
					.scroll(horizontal, Axis::Horizontal)
					.map_err(enigo_error)?;
			}
			if vertical != 0 {
				input
					.scroll(vertical, Axis::Vertical)
					.map_err(enigo_error)?;
			}
			Ok(())
		},
	}
}

fn global_key_chord(input: &mut Enigo, keys: &[KeyName]) -> CoreResult<()> {
	if keys.len() == 1 {
		return input
			.key(keys[0].to_enigo(), Direction::Click)
			.map_err(enigo_error);
	}
	let mut held: Vec<KeyName> = Vec::with_capacity(keys.len());
	for &key in keys {
		if let Err(error) = input.key(key.to_enigo(), Direction::Press) {
			for held_key in held.into_iter().rev() {
				let _ = input.key(held_key.to_enigo(), Direction::Release);
			}
			return Err(enigo_error(error));
		}
		held.push(key);
	}
	let mut result = Ok(());
	for key in held.into_iter().rev() {
		if let Err(error) = input.key(key.to_enigo(), Direction::Release)
			&& result.is_ok()
		{
			result = Err(enigo_error(error));
		}
	}
	result
}

mod background {
	use std::ffi::c_void;

	use windows_sys::Win32::{
		Foundation::{GetLastError, HWND, LPARAM, POINT, WPARAM},
		Graphics::Gdi::ScreenToClient,
		UI::{
			Input::KeyboardAndMouse::{
				MAPVK_VK_TO_VSC, MapVirtualKeyW, VK_BACK, VK_CAPITAL, VK_CONTROL, VK_DELETE, VK_DOWN,
				VK_END, VK_ESCAPE, VK_F1, VK_F2, VK_F3, VK_F4, VK_F5, VK_F6, VK_F7, VK_F8, VK_F9,
				VK_F10, VK_F11, VK_F12, VK_F13, VK_F14, VK_F15, VK_F16, VK_F17, VK_F18, VK_F19, VK_F20,
				VK_F21, VK_F22, VK_F23, VK_F24, VK_HOME, VK_INSERT, VK_LEFT, VK_LWIN, VK_MENU, VK_NEXT,
				VK_NUMLOCK, VK_PRIOR, VK_RETURN, VK_RIGHT, VK_SHIFT, VK_SNAPSHOT, VK_SPACE, VK_TAB,
				VK_UP, VkKeyScanW,
			},
			WindowsAndMessaging::{
				GetClassNameW, GetCursorPos, IsWindow, PostMessageW, WM_CHAR, WM_KEYDOWN, WM_KEYUP,
				WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDBLCLK, WM_MBUTTONDOWN,
				WM_MBUTTONUP, WM_MOUSEHWHEEL, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_RBUTTONDBLCLK,
				WM_RBUTTONDOWN, WM_RBUTTONUP, WM_SYSKEYDOWN, WM_SYSKEYUP,
			},
		},
	};

	use super::{CoreResult, DesktopError, KeyName, Modifiers, MouseButton, PointerEvent, control};
	use crate::desktop::win32::{
		capture,
		delivery::{EventKind, would_be_silently_dropped},
	};

	const MK_LBUTTON: usize = 0x0001;
	const MK_RBUTTON: usize = 0x0002;
	const MK_SHIFT: usize = 0x0004;
	const MK_CONTROL: usize = 0x0008;
	const MK_MBUTTON: usize = 0x0010;
	const WHEEL_DELTA: i32 = 120;

	pub(super) fn hwnd(id: &str) -> CoreResult<HWND> {
		let address = id
			.parse::<usize>()
			.map_err(|_| DesktopError::invalid_target(format!("invalid Win32 window id '{id}'")))?;
		let hwnd = std::ptr::with_exposed_provenance_mut::<c_void>(address);
		// SAFETY: IsWindow validates the opaque value before it is used.
		if unsafe { IsWindow(hwnd) } == 0 {
			return Err(DesktopError::window_not_found(format!(
				"target window '{id}' is no longer present"
			)));
		}
		Ok(hwnd)
	}

	fn class_name(hwnd: HWND) -> String {
		let mut buffer = [0u16; 256];
		// SAFETY: hwnd was validated and buffer is writable for this call.
		let length = unsafe { GetClassNameW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32) };
		if length <= 0 {
			"<unknown>".to_string()
		} else {
			String::from_utf16_lossy(&buffer[..length as usize])
		}
	}

	fn ensure_delivery(id: &str, hwnd: HWND, kind: EventKind) -> CoreResult<()> {
		let class = class_name(hwnd);
		if let Some(reason) = would_be_silently_dropped(&class, kind) {
			return Err(DesktopError::background_unavailable(format!(
				"window {id} ({class}) drops background {} events: {reason}; retry with \
				 delivery:\"foreground\" or use ax actions",
				kind.name()
			)));
		}
		Ok(())
	}

	fn post(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> CoreResult<()> {
		// SAFETY: Win32 copies these scalar message parameters into the validated
		// target's queue and retains no borrowed memory.
		if unsafe { PostMessageW(hwnd, message, wparam, lparam) } != 0 {
			Ok(())
		} else {
			// SAFETY: GetLastError has no preconditions and is read immediately.
			let error = unsafe { GetLastError() };
			Err(DesktopError::input_failed(format!("PostMessageW failed with Win32 error {error}")))
		}
	}

	fn packed_point(x: i32, y: i32) -> CoreResult<LPARAM> {
		let x = i16::try_from(x)
			.map_err(|_| DesktopError::input_failed(format!("window x coordinate {x} exceeds i16")))?;
		let y = i16::try_from(y)
			.map_err(|_| DesktopError::input_failed(format!("window y coordinate {y} exceeds i16")))?;
		let bits = u32::from(u16::from_ne_bytes(x.to_ne_bytes()))
			| (u32::from(u16::from_ne_bytes(y.to_ne_bytes())) << 16);
		Ok(i32::from_ne_bytes(bits.to_ne_bytes()) as isize)
	}

	fn client_point(hwnd: HWND, x: f64, y: f64) -> CoreResult<LPARAM> {
		let (physical_x, physical_y) = capture::logical_to_physical(x, y)?;
		let mut point = POINT { x: physical_x, y: physical_y };
		// SAFETY: hwnd was validated and point is writable for the call.
		if unsafe { ScreenToClient(hwnd, &mut point) } == 0 {
			return Err(DesktopError::input_failed("ScreenToClient failed for target window"));
		}
		packed_point(point.x, point.y)
	}

	const fn mouse_flags(modifiers: Modifiers) -> usize {
		(if modifiers.ctrl { MK_CONTROL } else { 0 }) | (if modifiers.shift { MK_SHIFT } else { 0 })
	}

	const fn mouse_messages(button: MouseButton) -> (u32, u32, u32, usize) {
		match button {
			MouseButton::Left => (WM_LBUTTONDOWN, WM_LBUTTONUP, WM_LBUTTONDBLCLK, MK_LBUTTON),
			MouseButton::Right => (WM_RBUTTONDOWN, WM_RBUTTONUP, WM_RBUTTONDBLCLK, MK_RBUTTON),
			MouseButton::Middle => (WM_MBUTTONDOWN, WM_MBUTTONUP, WM_MBUTTONDBLCLK, MK_MBUTTON),
		}
	}

	fn wheel_wparam(delta: i32) -> CoreResult<WPARAM> {
		let delta = i16::try_from(delta).map_err(|_| {
			DesktopError::input_failed(format!("scroll delta {delta} exceeds Win32 range"))
		})?;
		Ok(usize::from(u16::from_ne_bytes(delta.to_ne_bytes())) << 16)
	}

	pub(super) fn pointer(id: &str, event: PointerEvent) -> CoreResult<()> {
		let hwnd = hwnd(id)?;
		let kind = match event {
			PointerEvent::Click { .. } => EventKind::MouseClick,
			PointerEvent::Move { .. } | PointerEvent::Drag { .. } => EventKind::MouseMove,
			PointerEvent::Scroll { .. } => EventKind::MouseScroll,
		};
		ensure_delivery(id, hwnd, kind)?;
		match event {
			PointerEvent::Click { x, y, button, count, modifiers } => {
				let point = client_point(hwnd, x, y)?;
				with_modifiers(hwnd, modifiers, || {
					let (down, up, double, button_flag) = mouse_messages(button);
					let flags = mouse_flags(modifiers);
					for index in 0..count {
						post(hwnd, if index == 1 { double } else { down }, flags | button_flag, point)?;
						post(hwnd, up, flags, point)?;
					}
					Ok(())
				})
			},
			PointerEvent::Move { x, y } => post(hwnd, WM_MOUSEMOVE, 0, client_point(hwnd, x, y)?),
			PointerEvent::Drag { path, button, modifiers } => {
				let Some(&(x, y)) = path.first() else {
					return Err(DesktopError::input_failed("drag path is empty"));
				};
				with_modifiers(hwnd, modifiers, || {
					let (down, up, _, button_flag) = mouse_messages(button);
					let flags = mouse_flags(modifiers);
					post(hwnd, WM_MOUSEMOVE, flags, client_point(hwnd, x, y)?)?;
					post(hwnd, down, flags | button_flag, client_point(hwnd, x, y)?)?;
					for &(x, y) in path.iter().skip(1) {
						post(hwnd, WM_MOUSEMOVE, flags | button_flag, client_point(hwnd, x, y)?)?;
					}
					let &(x, y) = path
						.last()
						.ok_or_else(|| DesktopError::input_failed("drag path is empty"))?;
					post(hwnd, up, flags, client_point(hwnd, x, y)?)
				})
			},
			PointerEvent::Scroll { x, y, dx, dy } => {
				let (physical_x, physical_y) = capture::logical_to_physical(x, y)?;
				let location = packed_point(physical_x, physical_y)?;
				let horizontal = super::scroll_steps(dx).saturating_mul(WHEEL_DELTA);
				let vertical = super::scroll_steps(dy).saturating_mul(-WHEEL_DELTA);
				if horizontal != 0 {
					post(hwnd, WM_MOUSEHWHEEL, wheel_wparam(horizontal)?, location)?;
				}
				if vertical != 0 {
					post(hwnd, WM_MOUSEWHEEL, wheel_wparam(vertical)?, location)?;
				}
				Ok(())
			},
		}
	}

	pub(super) fn hold_pointer(
		id: &str,
		x: f64,
		y: f64,
		button: MouseButton,
		duration: std::time::Duration,
	) -> CoreResult<()> {
		let hwnd = hwnd(id)?;
		ensure_delivery(id, hwnd, EventKind::MouseClick)?;
		let point = client_point(hwnd, x, y)?;
		let (down, up, _, button_flag) = mouse_messages(button);
		post(hwnd, WM_MOUSEMOVE, 0, point)?;
		post(hwnd, down, button_flag, point)?;
		let cancelled = control::wait(duration).err();
		let released = control::cleanup(|| post(hwnd, up, 0, point));
		cancelled.map_or(released, Err)
	}

	pub(super) fn virtual_key(key: KeyName) -> CoreResult<(u16, u8)> {
		let value = match key {
			KeyName::Ctrl => (VK_CONTROL, 0),
			KeyName::Alt => (VK_MENU, 0),
			KeyName::Shift => (VK_SHIFT, 0),
			KeyName::Meta => (VK_LWIN, 0),
			KeyName::Enter => (VK_RETURN, 0),
			KeyName::Escape => (VK_ESCAPE, 0),
			KeyName::Tab => (VK_TAB, 0),
			KeyName::Space => (VK_SPACE, 0),
			KeyName::Backspace => (VK_BACK, 0),
			KeyName::Delete => (VK_DELETE, 0),
			KeyName::Insert => (VK_INSERT, 0),
			KeyName::Home => (VK_HOME, 0),
			KeyName::End => (VK_END, 0),
			KeyName::PageUp => (VK_PRIOR, 0),
			KeyName::PageDown => (VK_NEXT, 0),
			KeyName::Up => (VK_UP, 0),
			KeyName::Down => (VK_DOWN, 0),
			KeyName::Left => (VK_LEFT, 0),
			KeyName::Right => (VK_RIGHT, 0),
			KeyName::CapsLock => (VK_CAPITAL, 0),
			KeyName::NumLock => (VK_NUMLOCK, 0),
			KeyName::PrintScreen => (VK_SNAPSHOT, 0),
			KeyName::F1 => (VK_F1, 0),
			KeyName::F2 => (VK_F2, 0),
			KeyName::F3 => (VK_F3, 0),
			KeyName::F4 => (VK_F4, 0),
			KeyName::F5 => (VK_F5, 0),
			KeyName::F6 => (VK_F6, 0),
			KeyName::F7 => (VK_F7, 0),
			KeyName::F8 => (VK_F8, 0),
			KeyName::F9 => (VK_F9, 0),
			KeyName::F10 => (VK_F10, 0),
			KeyName::F11 => (VK_F11, 0),
			KeyName::F12 => (VK_F12, 0),
			KeyName::F13 => (VK_F13, 0),
			KeyName::F14 => (VK_F14, 0),
			KeyName::F15 => (VK_F15, 0),
			KeyName::F16 => (VK_F16, 0),
			KeyName::F17 => (VK_F17, 0),
			KeyName::F18 => (VK_F18, 0),
			KeyName::F19 => (VK_F19, 0),
			KeyName::F20 => (VK_F20, 0),
			KeyName::F21 => (VK_F21, 0),
			KeyName::F22 => (VK_F22, 0),
			KeyName::F23 => (VK_F23, 0),
			KeyName::F24 => (VK_F24, 0),
			KeyName::Char(character) => {
				let mut units = [0; 2];
				let encoded = character.encode_utf16(&mut units);
				if encoded.len() != 1 {
					return Err(DesktopError::input_failed(format!(
						"{character:?} has no Win32 virtual key"
					)));
				}
				// SAFETY: VkKeyScanW performs a scalar lookup in the active layout.
				let mapped = unsafe { VkKeyScanW(units[0]) };
				if mapped == -1 {
					return Err(DesktopError::input_failed(format!(
						"{character:?} is absent from the active keyboard layout"
					)));
				}
				let bytes = mapped.to_ne_bytes();
				(u16::from(bytes[0]), bytes[1])
			},
		};
		Ok(value)
	}

	const fn is_extended(vk: u16) -> bool {
		matches!(
			vk,
			VK_INSERT
				| VK_DELETE
				| VK_HOME
				| VK_END
				| VK_PRIOR
				| VK_NEXT
				| VK_LEFT
				| VK_RIGHT
				| VK_UP
				| VK_DOWN
		)
	}

	struct KeyEmitter {
		hwnd:      HWND,
		alt_depth: u8,
	}
	impl KeyEmitter {
		fn transition(&mut self, vk: u16, down: bool) -> CoreResult<()> {
			// SAFETY: MapVirtualKeyW is a pure scalar lookup.
			let scan = unsafe { MapVirtualKeyW(u32::from(vk), MAPVK_VK_TO_VSC) } & 0xff;
			let mut bits = 1u32 | (scan << 16);
			if is_extended(vk) {
				bits |= 1 << 24;
			}
			if self.alt_depth > 0 || vk == VK_MENU {
				bits |= 1 << 29;
			}
			if !down {
				bits |= (1 << 30) | (1 << 31);
			}
			let system = self.alt_depth > 0 || vk == VK_MENU;
			post(
				self.hwnd,
				if down {
					if system { WM_SYSKEYDOWN } else { WM_KEYDOWN }
				} else if system {
					WM_SYSKEYUP
				} else {
					WM_KEYUP
				},
				usize::from(vk),
				i32::from_ne_bytes(bits.to_ne_bytes()) as isize,
			)?;
			if vk == VK_MENU {
				self.alt_depth = if down {
					self.alt_depth.saturating_add(1)
				} else {
					self.alt_depth.saturating_sub(1)
				};
			}
			Ok(())
		}

		fn key(&mut self, key: KeyName, down: bool) -> CoreResult<()> {
			let (vk, implicit) = virtual_key(key)?;
			let modifiers = [
				(implicit & 1 != 0).then_some(VK_SHIFT),
				(implicit & 2 != 0).then_some(VK_CONTROL),
				(implicit & 4 != 0).then_some(VK_MENU),
			];
			if down {
				for modifier in modifiers.into_iter().flatten() {
					self.transition(modifier, true)?;
				}
			}
			self.transition(vk, down)?;
			if !down {
				for modifier in modifiers.into_iter().flatten().rev() {
					self.transition(modifier, false)?;
				}
			}
			Ok(())
		}
	}

	fn with_modifiers(
		hwnd: HWND,
		modifiers: Modifiers,
		operation: impl FnOnce() -> CoreResult<()>,
	) -> CoreResult<()> {
		let mut emitter = KeyEmitter { hwnd, alt_depth: 0 };
		let mut held = Vec::with_capacity(4);
		for key in super::modifier_keys(modifiers) {
			if let Err(error) = emitter.key(key, true) {
				for held_key in held.into_iter().rev() {
					let _ = emitter.key(held_key, false);
				}
				return Err(error);
			}
			held.push(key);
		}
		let operation_result = operation();
		let mut release_result = Ok(());
		for key in held.into_iter().rev() {
			if let Err(error) = emitter.key(key, false)
				&& release_result.is_ok()
			{
				release_result = Err(error);
			}
		}
		operation_result.and(release_result)
	}

	pub(super) fn key_chord(id: &str, keys: &[KeyName]) -> CoreResult<()> {
		let hwnd = hwnd(id)?;
		let kind = if keys.len() > 1 || keys.iter().any(|key| key.is_modifier()) {
			EventKind::KeyCombo
		} else {
			EventKind::Keystroke
		};
		ensure_delivery(id, hwnd, kind)?;
		let mut emitter = KeyEmitter { hwnd, alt_depth: 0 };
		let mut held = Vec::with_capacity(keys.len());
		for &key in keys {
			if let Err(error) = emitter.key(key, true) {
				for held_key in held.into_iter().rev() {
					let _ = emitter.key(held_key, false);
				}
				return Err(error);
			}
			held.push(key);
		}
		let mut result = Ok(());
		for key in held.into_iter().rev() {
			if let Err(error) = emitter.key(key, false)
				&& result.is_ok()
			{
				result = Err(error);
			}
		}
		result
	}

	pub(super) fn key_event(id: &str, key: KeyName, down: bool) -> CoreResult<()> {
		let hwnd = hwnd(id)?;
		if down {
			let kind = if key.is_modifier() {
				EventKind::KeyCombo
			} else {
				EventKind::Keystroke
			};
			ensure_delivery(id, hwnd, kind)?;
		}
		let mut emitter = KeyEmitter { hwnd, alt_depth: 0 };
		emitter.key(key, down)
	}

	pub(super) fn toggle_mouse(
		id: &str,
		button: MouseButton,
		down: bool,
		saved_point: Option<(i32, i32)>,
	) -> CoreResult<Option<(i32, i32)>> {
		let hwnd = hwnd(id)?;
		if down {
			ensure_delivery(id, hwnd, EventKind::MouseClick)?;
		}
		let raw_point = match saved_point {
			Some((x, y)) => (x, y),
			None => {
				let mut cursor = POINT { x: 0, y: 0 };
				// SAFETY: cursor is writable; GetCursorPos only reads global state.
				if unsafe { GetCursorPos(&mut cursor) } == 0 {
					return Err(DesktopError::input_failed("GetCursorPos failed for pointer hold"));
				}
				// SAFETY: hwnd was validated and cursor is writable.
				if unsafe { ScreenToClient(hwnd, &mut cursor) } == 0 {
					return Err(DesktopError::input_failed("ScreenToClient failed for pointer hold"));
				}
				(cursor.x, cursor.y)
			},
		};
		let point = packed_point(raw_point.0, raw_point.1)?;
		let (down_msg, up_msg, _, button_flag) = mouse_messages(button);
		if down {
			post(hwnd, WM_MOUSEMOVE, 0, point)?;
			post(hwnd, down_msg, button_flag, point)?;
		} else {
			post(hwnd, up_msg, 0, point)?;
		}
		Ok(down.then_some(raw_point))
	}

	pub(super) fn hold_keys(
		id: &str,
		keys: &[KeyName],
		duration: std::time::Duration,
	) -> CoreResult<()> {
		let hwnd = hwnd(id)?;
		let kind = if keys.len() > 1 || keys.iter().any(|key| key.is_modifier()) {
			EventKind::KeyCombo
		} else {
			EventKind::Keystroke
		};
		ensure_delivery(id, hwnd, kind)?;
		let mut emitter = KeyEmitter { hwnd, alt_depth: 0 };
		let mut held = Vec::with_capacity(keys.len());
		for &key in keys {
			if let Err(error) = emitter.key(key, true) {
				for held_key in held.into_iter().rev() {
					let _ = emitter.key(held_key, false);
				}
				return Err(error);
			}
			held.push(key);
		}
		let cancelled = control::wait(duration).err();
		let mut result = Ok(());
		for key in held.into_iter().rev() {
			if let Err(error) = control::cleanup(|| emitter.key(key, false))
				&& result.is_ok()
			{
				result = Err(error);
			}
		}
		cancelled.map_or(result, Err)
	}

	pub(super) fn type_text(id: &str, text: &str) -> CoreResult<()> {
		let hwnd = hwnd(id)?;
		ensure_delivery(id, hwnd, EventKind::TextInput)?;
		for character in text.chars() {
			let character = if character == '\n' { '\r' } else { character };
			let mut units = [0; 2];
			for &unit in character.encode_utf16(&mut units).iter() {
				post(hwnd, WM_CHAR, usize::from(unit), 1)?;
			}
		}
		Ok(())
	}
}

mod foreground {
	use std::{mem::size_of, thread, time::Duration};

	use windows_sys::Win32::UI::{
		Input::KeyboardAndMouse::{
			INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_KEYUP,
			KEYEVENTF_UNICODE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN,
			MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE,
			MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL,
			MOUSEINPUT, SendInput,
		},
		WindowsAndMessaging::{
			GetForegroundWindow, GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
			SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SetForegroundWindow,
		},
	};

	use super::{
		CoreResult, CursorGuard, DesktopError, InputTiming, KeyName, Modifiers, MouseButton,
		PointerEvent, background, capture, control, escape_pressed, settle,
	};

	struct ForegroundGuard {
		previous: windows_sys::Win32::Foundation::HWND,
		target:   windows_sys::Win32::Foundation::HWND,
	}
	impl ForegroundGuard {
		fn activate(id: &str) -> CoreResult<Self> {
			let target = background::hwnd(id)?;
			// SAFETY: both calls access process-global foreground state; target
			// was validated.
			let previous = unsafe { GetForegroundWindow() };
			// SAFETY: target is a verified HWND; SetForegroundWindow is a plain
			// Win32 call.
			if previous != target && unsafe { SetForegroundWindow(target) } == 0 {
				return Err(DesktopError::input_failed(format!(
					"SetForegroundWindow failed for window {id}"
				)));
			}
			thread::sleep(Duration::from_millis(20));
			Ok(Self { previous, target })
		}
	}
	impl Drop for ForegroundGuard {
		fn drop(&mut self) {
			if !self.previous.is_null() && self.previous != self.target {
				// SAFETY: restoring the previously observed HWND is best-effort;
				// Win32 validates it.
				unsafe { SetForegroundWindow(self.previous) };
			}
		}
	}

	fn send(event: INPUT) -> CoreResult<()> {
		// SAFETY: event points to one fully initialized INPUT copied
		// synchronously by Win32.
		let sent = unsafe { SendInput(1, &event, size_of::<INPUT>() as i32) };
		if sent == 1 {
			Ok(())
		} else {
			Err(DesktopError::input_failed("Win32 SendInput failed"))
		}
	}

	const fn mouse_event(flags: u32, data: u32) -> INPUT {
		INPUT {
			r#type:    INPUT_MOUSE,
			Anonymous: INPUT_0 {
				mi: MOUSEINPUT {
					dx:          0,
					dy:          0,
					mouseData:   data,
					dwFlags:     flags,
					time:        0,
					dwExtraInfo: 0,
				},
			},
		}
	}

	fn move_to(x: f64, y: f64) -> CoreResult<()> {
		let (x, y) = capture::logical_to_physical(x, y)?;
		// SAFETY: GetSystemMetrics has no preconditions.
		let origin_x = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
		// SAFETY: GetSystemMetrics(SM_YVIRTUALSCREEN) is a plain Win32 query with
		// no preconditions.
		let origin_y = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
		// SAFETY: GetSystemMetrics(SM_CXVIRTUALSCREEN) is a plain Win32 query
		// with no preconditions.
		let width = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) };
		// SAFETY: GetSystemMetrics(SM_CYVIRTUALSCREEN) is a plain Win32 query
		// with no preconditions.
		let height = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) };
		if width <= 1 || height <= 1 {
			return Err(DesktopError::input_failed("Win32 virtual desktop geometry is unavailable"));
		}
		let nx = ((i64::from(x - origin_x) * 65_535) / i64::from(width - 1)).clamp(0, 65_535) as i32;
		let ny = ((i64::from(y - origin_y) * 65_535) / i64::from(height - 1)).clamp(0, 65_535) as i32;
		let mut event =
			mouse_event(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, 0);
		event.Anonymous.mi.dx = nx;
		event.Anonymous.mi.dy = ny;
		send(event)
	}

	const fn button_flags(button: MouseButton) -> (u32, u32) {
		match button {
			MouseButton::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
			MouseButton::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
			MouseButton::Middle => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
		}
	}

	pub(super) fn hold_pointer(
		id: &str,
		x: f64,
		y: f64,
		button: MouseButton,
		duration: std::time::Duration,
	) -> CoreResult<()> {
		control::check()?;
		let _guard = ForegroundGuard::activate(id)?;
		let _cursor = CursorGuard::capture();
		move_to(x, y)?;
		settle(InputTiming::CLICK.move_settle_ms);
		let (down, up) = button_flags(button);
		send(mouse_event(down, 0))?;
		// A hold is bounded by the caller; a physical Escape or a host cancel is
		// the only early exit, and the button is released either way.
		let aborted = escape_pressed();
		let cancelled = if aborted {
			None
		} else {
			control::wait(duration).err()
		};
		let released = control::cleanup(|| send(mouse_event(up, 0)));
		settle(InputTiming::CLICK.after_ms);
		if aborted {
			return Err(DesktopError::cancelled("pointer hold aborted by physical Escape"));
		}
		cancelled.map_or(released, Err)
	}

	pub(super) fn pointer(id: &str, event: PointerEvent) -> CoreResult<()> {
		let _guard = ForegroundGuard::activate(id)?;
		let _cursor = CursorGuard::capture();
		match event {
			PointerEvent::Click { x, y, button, count, modifiers } => {
				move_to(x, y)?;
				settle(InputTiming::CLICK.move_settle_ms);
				with_modifiers(modifiers, || {
					let (down, up) = button_flags(button);
					for _ in 0..count {
						if escape_pressed() {
							return Err(DesktopError::cancelled(
								"pointer input aborted by physical Escape",
							));
						}
						send(mouse_event(down, 0))?;
						settle(InputTiming::CLICK.press_ms);
						send(mouse_event(up, 0))?;
					}
					settle(InputTiming::CLICK.after_ms);
					Ok(())
				})
			},
			PointerEvent::Move { x, y } => move_to(x, y),
			PointerEvent::Drag { path, button, modifiers } => {
				let Some(&(x, y)) = path.first() else {
					return Err(DesktopError::input_failed("drag path is empty"));
				};
				move_to(x, y)?;
				with_modifiers(modifiers, || {
					let (down, up) = button_flags(button);
					send(mouse_event(down, 0))?;
					settle(InputTiming::DRAG.press_ms);
					let movement = path.iter().skip(1).try_for_each(|&(x, y)| {
						if escape_pressed() {
							return Err(DesktopError::cancelled(
								"pointer input aborted by physical Escape",
							));
						}
						move_to(x, y)?;
						settle(InputTiming::DRAG.step_ms);
						Ok(())
					});
					let release = send(mouse_event(up, 0));
					settle(InputTiming::DRAG.after_ms);
					movement.and(release)
				})
			},
			PointerEvent::Scroll { x, y, dx, dy } => {
				move_to(x, y)?;
				let horizontal = super::scroll_steps(dx).saturating_mul(120);
				let vertical = super::scroll_steps(dy).saturating_mul(-120);
				if horizontal != 0 {
					send(mouse_event(MOUSEEVENTF_HWHEEL, horizontal as u32))?;
				}
				if vertical != 0 {
					send(mouse_event(MOUSEEVENTF_WHEEL, vertical as u32))?;
				}
				Ok(())
			},
		}
	}

	const fn key_event(vk: u16, scan: u16, flags: u32) -> INPUT {
		INPUT {
			r#type:    INPUT_KEYBOARD,
			Anonymous: INPUT_0 {
				ki: KEYBDINPUT {
					wVk:         vk,
					wScan:       scan,
					dwFlags:     flags,
					time:        0,
					dwExtraInfo: 0,
				},
			},
		}
	}

	fn with_modifiers(
		modifiers: Modifiers,
		operation: impl FnOnce() -> CoreResult<()>,
	) -> CoreResult<()> {
		let mut held = Vec::with_capacity(4);
		for key in super::modifier_keys(modifiers) {
			let vk = background::virtual_key(key)?.0;
			if let Err(error) = send(key_event(vk, 0, 0)) {
				for held_vk in held.into_iter().rev() {
					let _ = send(key_event(held_vk, 0, KEYEVENTF_KEYUP));
				}
				return Err(error);
			}
			held.push(vk);
		}
		let operation_result = operation();
		let mut release_result = Ok(());
		for vk in held.into_iter().rev() {
			if let Err(error) = send(key_event(vk, 0, KEYEVENTF_KEYUP))
				&& release_result.is_ok()
			{
				release_result = Err(error);
			}
		}
		operation_result.and(release_result)
	}

	pub(super) fn key_chord(id: &str, keys: &[KeyName]) -> CoreResult<()> {
		let _guard = ForegroundGuard::activate(id)?;
		let mut virtual_keys = Vec::with_capacity(keys.len().saturating_mul(2));
		for &key in keys {
			let (vk, implicit) = background::virtual_key(key)?;
			if implicit & 1 != 0 {
				virtual_keys.push(background::virtual_key(KeyName::Shift)?.0);
			}
			if implicit & 2 != 0 {
				virtual_keys.push(background::virtual_key(KeyName::Ctrl)?.0);
			}
			if implicit & 4 != 0 {
				virtual_keys.push(background::virtual_key(KeyName::Alt)?.0);
			}
			virtual_keys.push(vk);
		}
		let mut held = Vec::with_capacity(virtual_keys.len());
		for vk in virtual_keys {
			if let Err(error) = send(key_event(vk, 0, 0)) {
				for held_vk in held.into_iter().rev() {
					let _ = send(key_event(held_vk, 0, KEYEVENTF_KEYUP));
				}
				return Err(error);
			}
			held.push(vk);
		}
		let mut result = Ok(());
		for vk in held.into_iter().rev() {
			if let Err(error) = send(key_event(vk, 0, KEYEVENTF_KEYUP))
				&& result.is_ok()
			{
				result = Err(error);
			}
		}
		result
	}

	pub(super) fn hold_keys(
		id: &str,
		keys: &[KeyName],
		duration: std::time::Duration,
	) -> CoreResult<()> {
		let _guard = ForegroundGuard::activate(id)?;
		let mut virtual_keys = Vec::with_capacity(keys.len().saturating_mul(2));
		for &key in keys {
			let (vk, implicit) = background::virtual_key(key)?;
			if implicit & 1 != 0 {
				virtual_keys.push(background::virtual_key(KeyName::Shift)?.0);
			}
			if implicit & 2 != 0 {
				virtual_keys.push(background::virtual_key(KeyName::Ctrl)?.0);
			}
			if implicit & 4 != 0 {
				virtual_keys.push(background::virtual_key(KeyName::Alt)?.0);
			}
			virtual_keys.push(vk);
		}
		let mut held = Vec::with_capacity(virtual_keys.len());
		for vk in virtual_keys {
			if let Err(error) = send(key_event(vk, 0, 0)) {
				for held_vk in held.into_iter().rev() {
					let _ = send(key_event(held_vk, 0, KEYEVENTF_KEYUP));
				}
				return Err(error);
			}
			held.push(vk);
		}
		let cancelled = control::wait(duration).err();
		let mut result = Ok(());
		for vk in held.into_iter().rev() {
			if let Err(error) = control::cleanup(|| send(key_event(vk, 0, KEYEVENTF_KEYUP)))
				&& result.is_ok()
			{
				result = Err(error);
			}
		}
		cancelled.map_or(result, Err)
	}

	pub(super) fn send_key_event(id: &str, key: KeyName, down: bool) -> CoreResult<()> {
		if down {
			let _guard = ForegroundGuard::activate(id)?;
		}
		let (vk, implicit) = background::virtual_key(key)?;
		let mut modifiers = Vec::with_capacity(3);
		if implicit & 1 != 0 {
			modifiers.push(background::virtual_key(KeyName::Shift)?.0);
		}
		if implicit & 2 != 0 {
			modifiers.push(background::virtual_key(KeyName::Ctrl)?.0);
		}
		if implicit & 4 != 0 {
			modifiers.push(background::virtual_key(KeyName::Alt)?.0);
		}
		if down {
			for modifier in modifiers.iter().copied() {
				send(key_event(modifier, 0, 0))?;
			}
			send(key_event(vk, 0, 0))
		} else {
			let mut result = send(key_event(vk, 0, KEYEVENTF_KEYUP));
			for modifier in modifiers.iter().rev().copied() {
				if let Err(error) = send(key_event(modifier, 0, KEYEVENTF_KEYUP))
					&& result.is_ok()
				{
					result = Err(error);
				}
			}
			result
		}
	}

	pub(super) fn toggle_mouse(id: &str, button: MouseButton, down: bool) -> CoreResult<()> {
		if down {
			let _guard = ForegroundGuard::activate(id)?;
		}
		let (down_flag, up_flag) = button_flags(button);
		send(mouse_event(if down { down_flag } else { up_flag }, 0))
	}

	pub(super) fn type_text(id: &str, text: &str) -> CoreResult<()> {
		let _guard = ForegroundGuard::activate(id)?;
		for character in text.chars() {
			let character = if character == '\n' { '\r' } else { character };
			let mut units = [0; 2];
			for &unit in character.encode_utf16(&mut units).iter() {
				send(key_event(0, unit, KEYEVENTF_UNICODE))?;
				send(key_event(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP))?;
			}
		}
		Ok(())
	}
}

fn global_hold_keys(
	input: &mut Enigo,
	keys: &[KeyName],
	duration: std::time::Duration,
) -> CoreResult<()> {
	let mut held: Vec<KeyName> = Vec::with_capacity(keys.len());
	for &key in keys {
		if let Err(error) = input.key(key.to_enigo(), Direction::Press) {
			for held_key in held.into_iter().rev() {
				let _ = input.key(held_key.to_enigo(), Direction::Release);
			}
			return Err(enigo_error(error));
		}
		held.push(key);
	}
	let cancelled = control::wait(duration).err();
	let mut result = Ok(());
	for key in held.into_iter().rev() {
		if let Err(error) = control::cleanup(|| {
			input
				.key(key.to_enigo(), Direction::Release)
				.map_err(enigo_error)
		}) && result.is_ok()
		{
			result = Err(error);
		}
	}
	cancelled.map_or(result, Err)
}

pub(super) fn send_key_event(
	global: &mut Enigo,
	target: &Target,
	key: KeyName,
	down: bool,
	mode: DeliveryMode,
) -> CoreResult<()> {
	match target {
		Target::Desktop => global
			.key(
				key.to_enigo(),
				if down {
					Direction::Press
				} else {
					Direction::Release
				},
			)
			.map_err(enigo_error),
		Target::Window(id) if mode == DeliveryMode::Background => {
			background::key_event(id, key, down)
		},
		Target::Window(id) => foreground::send_key_event(id, key, down),
	}
}

pub(super) fn toggle_mouse(
	global: &mut Enigo,
	target: &Target,
	button: MouseButton,
	down: bool,
	mode: DeliveryMode,
	saved_point: Option<(i32, i32)>,
) -> CoreResult<Option<(i32, i32)>> {
	match target {
		Target::Desktop => {
			global
				.button(
					button_to_enigo(button),
					if down {
						Direction::Press
					} else {
						Direction::Release
					},
				)
				.map_err(enigo_error)?;
			Ok(None)
		},
		Target::Window(id) if mode == DeliveryMode::Background => {
			background::toggle_mouse(id, button, down, saved_point)
		},
		Target::Window(id) => {
			foreground::toggle_mouse(id, button, down)?;
			Ok(None)
		},
	}
}

pub(super) fn pointer(
	global: &mut Enigo,
	target: &Target,
	event: PointerEvent,
	mode: DeliveryMode,
) -> CoreResult<()> {
	match target {
		Target::Desktop => global_pointer(global, event),
		Target::Window(id) if mode == DeliveryMode::Background => background::pointer(id, event),
		Target::Window(id) => foreground::pointer(id, event),
	}
}

pub(super) fn type_text(
	global: &mut Enigo,
	target: &Target,
	text: &str,
	mode: DeliveryMode,
) -> CoreResult<()> {
	match target {
		Target::Desktop => global.text(text).map_err(enigo_error),
		Target::Window(id) if mode == DeliveryMode::Background => background::type_text(id, text),
		Target::Window(id) => foreground::type_text(id, text),
	}
}

pub(super) fn key_chord(
	global: &mut Enigo,
	target: &Target,
	keys: &[KeyName],
	mode: DeliveryMode,
) -> CoreResult<()> {
	if keys.is_empty() {
		return Err(DesktopError::input_failed("key chord is empty"));
	}
	match target {
		Target::Desktop => global_key_chord(global, keys),
		Target::Window(id) if mode == DeliveryMode::Background => background::key_chord(id, keys),
		Target::Window(id) => foreground::key_chord(id, keys),
	}
}

fn global_hold_pointer(
	input: &mut Enigo,
	x: f64,
	y: f64,
	button: MouseButton,
	duration: std::time::Duration,
) -> CoreResult<()> {
	input
		.move_mouse(x as i32, y as i32, Coordinate::Abs)
		.map_err(enigo_error)?;
	input
		.button(button_to_enigo(button), Direction::Press)
		.map_err(enigo_error)?;
	let cancelled = control::wait(duration).err();
	let released = control::cleanup(|| {
		input
			.button(button_to_enigo(button), Direction::Release)
			.map_err(enigo_error)
	});
	cancelled.map_or(released, Err)
}

pub(super) fn hold_pointer(
	global: &mut Enigo,
	target: &Target,
	x: f64,
	y: f64,
	button: MouseButton,
	duration: std::time::Duration,
	mode: DeliveryMode,
) -> CoreResult<()> {
	match target {
		Target::Desktop => global_hold_pointer(global, x, y, button, duration),
		Target::Window(id) if mode == DeliveryMode::Background => {
			background::hold_pointer(id, x, y, button, duration)
		},
		Target::Window(id) => foreground::hold_pointer(id, x, y, button, duration),
	}
}

pub(super) fn hold_keys(
	global: &mut Enigo,
	target: &Target,
	keys: &[KeyName],
	duration: std::time::Duration,
	mode: DeliveryMode,
) -> CoreResult<()> {
	if keys.is_empty() {
		return Err(DesktopError::input_failed("key chord is empty"));
	}
	match target {
		Target::Desktop => global_hold_keys(global, keys, duration),
		Target::Window(id) if mode == DeliveryMode::Background => {
			background::hold_keys(id, keys, duration)
		},
		Target::Window(id) => foreground::hold_keys(id, keys, duration),
	}
}

pub(super) fn raise_window(id: &str) -> CoreResult<()> {
	use windows_sys::Win32::UI::WindowsAndMessaging::{
		IsIconic, SW_RESTORE, SetForegroundWindow, ShowWindow,
	};
	let hwnd = background::hwnd(id)?;
	// SAFETY: hwnd was validated; these functions do not retain borrowed state.
	unsafe {
		if IsIconic(hwnd) != 0 {
			ShowWindow(hwnd, SW_RESTORE);
		}
		if SetForegroundWindow(hwnd) == 0 {
			return Err(DesktopError::input_failed(format!("failed to raise Win32 window {id}")));
		}
	}
	Ok(())
}
