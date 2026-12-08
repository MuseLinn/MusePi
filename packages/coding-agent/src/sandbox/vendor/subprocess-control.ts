/**
 * The fd and env-var name a confined child uses to reach its control channel.
 *
 * Copied from dsh's subprocess package: they are two literals, and a dependency for two
 * literals is worse than a duplicate with a pointer to its origin.
 */
export const SUBPROCESS_CONTROL_FD = 7;
export const SUBPROCESS_CONTROL_ENV = 'DSH_SUBPROCESS_CONTROL' as const;
