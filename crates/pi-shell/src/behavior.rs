//! The shell's behavior extension: host policy for how external commands
//! launch.
//!
//! brush decides *what* a command is; this decides *how* it starts. The one job
//! today is the process boundary: when the host hands us a confinement runner
//! (`bwrap`, `sandbox-exec`, the Windows ACL launcher), every external command
//! is rewritten to run under it.
//!
//! **The runner is resolved PER COMMAND, not fixed at construction.** A
//! permission level can change mid-session — in a long-lived bot conversation
//! that is the normal case, not the exception — and all three reference hosts
//! settle it the same way: the policy is read when the command runs, not when
//! the shell was built.
//!
//!   - dsh: `setSandboxMode(session, mode)` writes session state, and
//!     `resolve()` reads `ctx.sandboxPolicy` on every execution.
//!   - ds-bot: its preset writer calls `setSandboxMode` + `setApprovalPolicy`
//!     directly on the live session.
//!   - `OpenMausBot`: `session/setApprovalMode` over the host RPC.
//!
//! None of them restarts or rebuilds the shell. Fixing the runner at
//! construction would make a level change either silently ineffective or
//! destructive to `cwd`, variables and background jobs — both worse than the
//! alternative.
//!
//! So this holds a *source* of the current prefix and asks it on every spawn.

use std::sync::Arc;

use brush_core::extensions::{ErrorFormatter, LaunchOverride};

/// Supplies the confinement prefix for the level in force right now.
///
/// Returning an empty vector means "no confinement": the command runs as the
/// shell resolved it. Implementations are cheap — the caller already knows its
/// own current level.
pub type LaunchPrefixSource = Arc<dyn Fn() -> Vec<String> + Send + Sync>;

/// Launches external commands through whatever runner the host currently wants.
#[derive(Clone)]
pub struct ShellBehavior {
	prefix: LaunchPrefixSource,
}

impl Default for ShellBehavior {
	fn default() -> Self {
		Self { prefix: Arc::new(Vec::new) }
	}
}

impl std::fmt::Debug for ShellBehavior {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		f.debug_struct("ShellBehavior").finish_non_exhaustive()
	}
}

impl ShellBehavior {
	/// A behavior that asks `source` for the runner on every spawn.
	pub fn from_source(source: LaunchPrefixSource) -> Self {
		Self { prefix: source }
	}

	/// Whether a runner is in force right now. Advisory only — the level can
	/// change between this call and the next spawn, which is exactly why the
	/// spawn re-reads it.
	pub fn is_confined(&self) -> bool {
		!(self.prefix)().is_empty()
	}
}

impl ErrorFormatter for ShellBehavior {
	fn launch_override(&self, _program: &str, _args: &[String]) -> LaunchOverride {
		// Read on every spawn: a level change takes effect on the very next
		// command without touching the shell's state.
		let current = (self.prefix)();
		let mut parts = current.into_iter();
		let Some(program) = parts.next() else {
			return LaunchOverride::default();
		};
		LaunchOverride { program: Some(program), prefix_args: parts.collect() }
	}
}
