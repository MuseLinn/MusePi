//! Definition of shell behavior traits and defaults.

use crate::{Shell, error, extensions};

/// How one external command should be launched.
///
/// The shell decides *what* to run; the host that owns a process boundary decides *how* it is
/// launched. Keeping the two apart is what lets a sandbox wrap every command without the shell
/// knowing what a sandbox is.
#[derive(Debug, Clone, Default)]
pub struct LaunchOverride {
	/// Program to run instead of the one the shell resolved. `None` keeps the shell's choice.
	pub program: Option<String>,
	/// Arguments inserted BEFORE the resolved program and its arguments.
	pub prefix_args: Vec<String>,
}

impl LaunchOverride {
	/// Whether this override changes anything.
	pub fn is_identity(&self) -> bool {
		self.program.is_none() && self.prefix_args.is_empty()
	}
}

/// Trait for static shell extensions. Collects all associated types needed to
/// instantiate a shell into a single containing struct.
pub trait ShellExtensions: Clone + Default + Send + Sync + 'static {
	/// Type of the error behavior implementation.
	type ErrorFormatter: ErrorFormatter;
}

/// Shell extensions implementation constructed from component types.
#[derive(Clone, Default)]
pub struct ShellExtensionsImpl<EF: ErrorFormatter = DefaultErrorFormatter> {
	_marker: std::marker::PhantomData<EF>,
}

impl<EF: ErrorFormatter> ShellExtensions for ShellExtensionsImpl<EF> {
	type ErrorFormatter = EF;
}

/// Default shell extensions implementation.
/// This is a type alias for the most common shell configuration.
pub type DefaultShellExtensions = ShellExtensionsImpl<DefaultErrorFormatter>;

/// Trait for defining shell error behaviors.
pub trait ErrorFormatter: Clone + Default + Send + Sync + 'static {
	/// Format the given error for display within the context of the provided
	/// shell.
	///
	/// # Arguments
	///
	/// * `error` - The error to format
	/// * `shell` - The shell context in which the error occurred.
	fn format_error(
		&self,
		error: &error::Error,
		shell: &Shell<impl extensions::ShellExtensions>,
	) -> String {
		let _ = shell;
		std::format!("error: {error:#}\n")
	}

	/// Rewrite how one external command is launched.
	///
	/// This lives on the formatter because it is the one piece of `SE` the shell keeps — the
	/// host configures it when it builds the shell and brushes it through every spawn. Called
	/// immediately before the process is composed; the default is the identity.
	///
	/// A sandbox returns a `program` naming its runner and passes the original command through
	/// `prefix_args`, so every external command runs inside the boundary without the shell
	/// knowing what a boundary is.
	fn launch_override(&self, program: &str, args: &[String]) -> LaunchOverride {
		let _ = (program, args);
		LaunchOverride::default()
	}
}

/// Default shell error behavior implementation.
#[derive(Clone, Default)]
pub struct DefaultErrorFormatter;

impl ErrorFormatter for DefaultErrorFormatter {}

/// Trait for placeholder behavior (stub for future extension).
pub trait PlaceholderBehavior: Clone + Default + Send + Sync + 'static {}

/// Default placeholder implementation.
#[derive(Clone, Default)]
pub struct DefaultPlaceholder;

impl PlaceholderBehavior for DefaultPlaceholder {}
