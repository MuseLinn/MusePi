/** Shared low-level Win32 process, stdio, and Job Object primitives. */

export { ERROR_INSUFFICIENT_BUFFER } from "./abi.ts";
export * from "./errors.ts";
export type {
	CurrentTokenProcessBindings,
	NativePtr,
	Win32ProcessBindings,
} from "./ffi.ts";
export {
	allocPtrSlot,
	allocUint32,
	decodePtr,
	decodeUint32,
	extendWin32ProcessBindings,
	isNullPtr,
	loadWin32ProcessBindings,
	throwLastError,
	throwWin32,
} from "./ffi.ts";
export type {
	CurrentTokenProcessSpawnOptions,
	CurrentTokenStdioFileDescriptors,
	SpawnedJobProcess,
	SpawnedPipedProcess,
} from "./process.ts";
export {
	closeHandleChecked,
	drainPipe,
	isJobEmpty,
	pollProcessExit,
	probeCurrentTokenJobSupport,
	spawnCurrentTokenJobProcess,
	spawnInheritedJobProcess,
	spawnPipedProcess,
	terminateJob,
	waitForProcessExit,
} from "./process.ts";
