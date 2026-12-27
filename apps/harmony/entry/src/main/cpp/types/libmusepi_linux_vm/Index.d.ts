export interface VmEngineInfo {
  available: boolean;
  engine: string;
  arch: string;
  abi: string;
  running: boolean;
  booted: boolean;
  forwardPort: number;
  logCount: number;
  cpuCount: number;
  memoryMb: number;
  error: string;
}

export interface VmPrepareDiskResult {
  ok: boolean;
  diskPath: string;
  error: string;
}

export interface VmStartConfig {
  diskPath: string;
  cacheDir: string;
  managementDir: string;
  memoryMb?: number;
  cpuCount?: number;
  forwardPort?: number;
  init?: string;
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
export function prepareDisk(seedPath: string, diskDir: string, diskName: string, diskBytes?: number): Promise<VmPrepareDiskResult>;
export function startVm(config: VmStartConfig): VmStartResult;
export function stopVm(): Promise<VmStopResult>;
export function writeConsole(text: string): boolean;
export function readLogs(limit?: number): string[];
export function execCommand(command: string, timeoutMs?: number): Promise<VmExecResult>;
