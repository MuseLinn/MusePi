export interface VmEngineInfo {
  available: boolean;
  engine: string;
  arch: string;
  abi: string;
  running: boolean;
  booted: boolean;
  forwardPort: number;
  logCount: number;
}

export interface VmExtractResult {
  ok: boolean;
  biosPath: string;
  kernelPath: string;
  rootfsPath: string;
  error: string;
}

export interface VmStartConfig {
  biosPath: string;
  kernelPath: string;
  rootfsPath: string;
  memoryMb?: number;
  forwardPort?: number;
}

export interface VmStartResult {
  ok: boolean;
  running: boolean;
  forwardPort: number;
  error: string;
}

export interface VmStopResult {
  ok: boolean;
  stopped: boolean;
}

export interface VmExecResult {
  ok: boolean;
  output: string;
  timedOut: boolean;
  error: string;
}

export function isAvailable(): boolean;
export function getEngineInfo(): VmEngineInfo;
export function extractDiskImage(archivePath: string, targetDir: string): Promise<VmExtractResult>;
export function startVm(config: VmStartConfig): VmStartResult;
export function stopVm(): Promise<VmStopResult>;
export function writeConsole(text: string): boolean;
export function readLogs(limit?: number): string[];
export function execCommand(command: string, timeoutMs?: number): Promise<VmExecResult>;
