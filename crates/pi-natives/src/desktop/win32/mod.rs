#[cfg(target_os = "windows")]
mod ax;
#[cfg(target_os = "windows")]
mod capture;
pub mod delivery;
#[cfg(target_os = "windows")]
mod input;
#[cfg(target_os = "windows")]
mod menus;
#[cfg(target_os = "windows")]
mod overlay;

#[cfg(target_os = "windows")]
use enigo::Enigo;
#[cfg(target_os = "windows")]
use image::RgbaImage;

#[cfg(target_os = "windows")]
use self::ax::Win32Ax;
#[cfg(target_os = "windows")]
use super::backend::{AxBackend, Backend, DeliveryMode, InputDirection, MouseButton, PointerEvent};
#[cfg(target_os = "windows")]
use super::error::{CoreResult, DesktopError};
#[cfg(target_os = "windows")]
use super::frame::FrameGeometry;
#[cfg(target_os = "windows")]
use super::keys::KeyName;
#[cfg(target_os = "windows")]
use super::types::{
	CaptureCaps, DesktopCapabilities, DesktopDisplay, DesktopWindow, DisplaySelector, HeldInput,
	Target,
};

#[cfg(target_os = "windows")]
struct HeldRecord {
	input:  HeldInput,
	target: Target,
	key:    Option<KeyName>,
	button: Option<MouseButton>,
	point:  Option<(i32, i32)>,
	mode:   DeliveryMode,
}

#[cfg(target_os = "windows")]
const fn held_mode(target: &Target, mode: DeliveryMode) -> &'static str {
	if matches!(target, Target::Desktop) {
		"desktop"
	} else {
		mode.as_str()
	}
}

#[cfg(target_os = "windows")]
pub(crate) struct Win32Backend {
	display:      DisplaySelector,
	global_input: Enigo,
	ax:           Win32Ax,
	overlay:      Option<overlay::OverlayHandle>,
	held:         Vec<HeldRecord>,
}

#[cfg(target_os = "windows")]
impl Win32Backend {
	pub(crate) fn new(display: DisplaySelector) -> CoreResult<Self> {
		// Initialize DPI awareness before xcap or input observes desktop
		// geometry, keeping both APIs in the same per-monitor physical coordinate
		// regime.
		let global_input = input::create_global_input()?;
		let _ = capture::displays(&display)?;
		// The overlay is best-effort: a session without a window still offers
		// full input, only without the second cursor.
		let overlay = overlay::OverlayHandle::try_create().ok();
		Ok(Self { display, global_input, ax: Win32Ax::new(), overlay, held: Vec::new() })
	}

	/// Release one recorded hold through the route and target saved at down.
	fn release_record(&mut self, record: &HeldRecord) -> CoreResult<()> {
		match (&record.input.kind[..], record.key, record.button) {
			("key", Some(key), _) => {
				input::send_key_event(&mut self.global_input, &record.target, key, false, record.mode)
			},
			("mouse", _, Some(button)) => input::toggle_mouse(
				&mut self.global_input,
				&record.target,
				button,
				false,
				record.mode,
				record.point,
			)
			.map(|_| ()),
			_ => Ok(()),
		}
	}

	fn send_key_event_impl(
		&mut self,
		target: &Target,
		key: KeyName,
		name: &str,
		direction: InputDirection,
		mode: DeliveryMode,
	) -> CoreResult<()> {
		if direction.is_down() {
			if let Some(existing) = self.held.iter().find(|record| record.key == Some(key)) {
				if existing.target == *target && existing.mode == mode {
					return Ok(());
				}
				return Err(DesktopError::input_busy(format!(
					"INPUT_BUSY: key {name} is already held on {}",
					existing.target.key()
				)));
			}
			self.begin_input(target, mode);
			let result = input::send_key_event(&mut self.global_input, target, key, true, mode);
			self.end_input();
			result?;
			self.held.push(HeldRecord {
				input: HeldInput {
					kind:   "key".to_string(),
					key:    Some(name.to_string()),
					button: None,
					target: target.key().to_string(),
					mode:   held_mode(target, mode).to_string(),
				},
				target: target.clone(),
				key: Some(key),
				button: None,
				point: None,
				mode,
			});
			return Ok(());
		}
		let Some(index) = self.held.iter().position(|record| {
			record.key == Some(key) && record.target == *target && record.mode == mode
		}) else {
			return Err(DesktopError::input_failed(format!(
				"INPUT_NOT_HELD: key {name} is not held on {}",
				target.key()
			)));
		};
		let record = self.held.remove(index);
		self.begin_input(&record.target, record.mode);
		let result =
			input::send_key_event(&mut self.global_input, &record.target, key, false, record.mode);
		self.end_input();
		result
	}

	fn toggle_mouse_impl(
		&mut self,
		target: &Target,
		button: MouseButton,
		direction: InputDirection,
		mode: DeliveryMode,
	) -> CoreResult<()> {
		if direction.is_down() {
			if let Some(existing) = self
				.held
				.iter()
				.find(|record| record.button == Some(button) && record.mode == mode)
			{
				if existing.target == *target {
					return Ok(());
				}
				return Err(DesktopError::input_busy(format!(
					"INPUT_BUSY: mouse {} is already held on {}",
					button.as_str(),
					existing.target.key()
				)));
			}
			self.begin_input(target, mode);
			let result = input::toggle_mouse(&mut self.global_input, target, button, true, mode, None);
			self.end_input();
			let point = result?;
			self.held.push(HeldRecord {
				input: HeldInput {
					kind:   "mouse".to_string(),
					key:    None,
					button: Some(button.as_str().to_string()),
					target: target.key().to_string(),
					mode:   held_mode(target, mode).to_string(),
				},
				target: target.clone(),
				key: None,
				button: Some(button),
				point,
				mode,
			});
			return Ok(());
		}
		let Some(index) = self.held.iter().position(|record| {
			record.button == Some(button) && record.target == *target && record.mode == mode
		}) else {
			return Err(DesktopError::input_failed(format!(
				"INPUT_NOT_HELD: mouse {} is not held on {}",
				button.as_str(),
				target.key()
			)));
		};
		let record = self.held.remove(index);
		self.begin_input(&record.target, record.mode);
		let result = input::toggle_mouse(
			&mut self.global_input,
			&record.target,
			button,
			false,
			record.mode,
			record.point,
		);
		self.end_input();
		result.map(|_| ())
	}

	fn release_all_held(&mut self) -> CoreResult<Vec<HeldInput>> {
		let records = std::mem::take(&mut self.held);
		let mut released = Vec::with_capacity(records.len());
		let mut failures = Vec::new();
		for record in records.into_iter().rev() {
			released.push(record.input.clone());
			if let Err(error) = self.release_record(&record) {
				failures.push(error.message);
			}
		}
		if failures.is_empty() {
			Ok(released)
		} else {
			Err(DesktopError::input_failed(format!("INPUT_CLEANUP_FAILED: {}", failures.join("; "))))
		}
	}

	/// Announces a takeover on the overlay. The cross-session real-input lease
	/// is taken by the session worker before this backend runs, so one
	/// operation owns input and focus at a time across processes. Window-message
	/// delivery announces nothing: it moves neither the shared cursor nor the
	/// system input queue.
	fn begin_input(&self, target: &Target, mode: DeliveryMode) {
		if super::control::needs_lease(target, mode)
			&& let Some(overlay) = &self.overlay
		{
			overlay.notice("foreground input is taking over mouse and keyboard");
		}
	}

	fn end_input(&self) {
		if let Some(overlay) = &self.overlay {
			overlay.hide();
		}
	}
}

#[cfg(target_os = "windows")]
impl Backend for Win32Backend {
	fn capabilities(&mut self) -> DesktopCapabilities {
		let display_count = capture::displays(&self.display)
			.map_or(0, |displays| displays.len().min(u32::MAX as usize) as u32);
		DesktopCapabilities {
			backend: "win32".to_string(),
			display_server: Some("win32".to_string()),
			capture: display_count > 0,
			input: true,
			ax: true,
			background_window_input: true,
			overlay: self.overlay.is_some(),
			delivery_modes: vec!["background".to_string(), "foreground".to_string()],
			capture_permission: if display_count > 0 {
				"granted"
			} else {
				"unknown"
			}
			.to_string(),
			input_permission: "granted".to_string(),
			ax_permission: "granted".to_string(),
			display_count,
			// Derived by `DesktopCapabilities::normalize` in the session.
			visual_regions: false,
			escape_stop: String::new(),
		}
	}

	fn displays(&mut self) -> CoreResult<Vec<DesktopDisplay>> {
		capture::displays(&self.display)
	}

	fn windows(&mut self) -> CoreResult<Vec<DesktopWindow>> {
		capture::windows()
	}

	fn menu_items(
		&mut self,
		window: &DesktopWindow,
		path: &[String],
	) -> CoreResult<Vec<super::menus::DesktopMenuItem>> {
		menus::items(window, path)
	}

	fn menu_select(&mut self, window: &DesktopWindow, path: &[String]) -> CoreResult<()> {
		menus::select(window, path)
	}

	fn capture(
		&mut self,
		target: &Target,
		_caps: &CaptureCaps,
	) -> CoreResult<(RgbaImage, FrameGeometry)> {
		capture::capture(&self.display, target)
	}

	fn hold_pointer(
		&mut self,
		target: &Target,
		x: f64,
		y: f64,
		button: MouseButton,
		duration: std::time::Duration,
		mode: DeliveryMode,
	) -> CoreResult<()> {
		self.begin_input(target, mode);
		let result =
			input::hold_pointer(&mut self.global_input, target, x, y, button, duration, mode);
		self.end_input();
		result
	}

	fn hold_keys(
		&mut self,
		target: &Target,
		keys: &[KeyName],
		duration: std::time::Duration,
		mode: DeliveryMode,
	) -> CoreResult<()> {
		self.begin_input(target, mode);
		let result = input::hold_keys(&mut self.global_input, target, keys, duration, mode);
		self.end_input();
		result
	}

	fn pointer(
		&mut self,
		target: &Target,
		event: PointerEvent,
		_frame: &FrameGeometry,
		mode: DeliveryMode,
	) -> CoreResult<()> {
		self.begin_input(target, mode);
		if let Some(overlay) = &self.overlay {
			overlay.show_event(&event);
		}
		let result = input::pointer(&mut self.global_input, target, event, mode);
		self.end_input();
		result
	}

	fn type_text(&mut self, target: &Target, text: &str, mode: DeliveryMode) -> CoreResult<()> {
		self.begin_input(target, mode);
		let result = input::type_text(&mut self.global_input, target, text, mode);
		self.end_input();
		result
	}

	fn key_chord(
		&mut self,
		target: &Target,
		keys: &[KeyName],
		mode: DeliveryMode,
	) -> CoreResult<()> {
		self.begin_input(target, mode);
		let result = input::key_chord(&mut self.global_input, target, keys, mode);
		self.end_input();
		result
	}

	fn send_key_event(
		&mut self,
		target: &Target,
		key: KeyName,
		name: &str,
		direction: InputDirection,
		mode: DeliveryMode,
	) -> CoreResult<()> {
		self.send_key_event_impl(target, key, name, direction, mode)
	}

	fn toggle_mouse(
		&mut self,
		target: &Target,
		button: MouseButton,
		direction: InputDirection,
		mode: DeliveryMode,
	) -> CoreResult<()> {
		self.toggle_mouse_impl(target, button, direction, mode)
	}

	fn held_inputs(&mut self) -> CoreResult<Vec<HeldInput>> {
		Ok(self
			.held
			.iter()
			.map(|record| record.input.clone())
			.collect())
	}

	fn release_held_inputs(&mut self) -> CoreResult<Vec<HeldInput>> {
		self.release_all_held()
	}

	fn raise_window(&mut self, id: &str) -> CoreResult<()> {
		input::raise_window(id)
	}

	fn ax(&mut self) -> Option<&mut dyn AxBackend> {
		Some(&mut self.ax)
	}
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
	use super::super::{control, error::ErrorCode};

	/// Manual end-to-end: the real-input lease is machine-wide, so a second
	/// operation observes the first as busy. Ignored by default because it
	/// takes the real input lease.
	#[test]
	#[ignore = "needs an interactive desktop; acquires the real input lease"]
	fn real_input_lease_blocks_a_second_operation() {
		let source = control::CancellationSource::default();
		let first_token = source.token();
		let first = control::InputLease::acquire(&first_token, false)
			.expect("first operation acquires the lease");
		let second_token = control::CancellationSource::default().token();
		let busy = control::InputLease::acquire(&second_token, false)
			.err()
			.expect("second operation must observe a busy lease");
		assert_eq!(busy.code, ErrorCode::InputBusy);
		drop(first);
		control::InputLease::acquire(&first_token, false).expect("lease releases with the operation");
	}
}
