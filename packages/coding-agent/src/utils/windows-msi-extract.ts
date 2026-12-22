/**
 * Read-only Windows MSI/CAB extractor for pinned cpolar official setup ZIPs.
 *
 * cpolar's official Windows release ZIP bundles an `.msi` installer with an
 * embedded CAB rather than a bare `cpolar.exe`. Reading the MSI database
 * read-only (`MsiOpenDatabaseW`) and iterating only the selected CAB member
 * (`SetupIterateCabinetW`) extracts `cpolar.exe` without running `msiexec`,
 * triggering UAC, or registering Windows services / PATH entries.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";

const MAX_ARCHIVE_BYTES = 33_554_432;
const TOOL_TIMEOUT_MS = 120_000;

const READ_MSI_ZIP = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::OpenRead($env:MUSEPI_MSI_ZIP)
  try {
    if ($zip.Entries.Count -lt 1 -or $zip.Entries.Count -gt 128) { throw 'ZIP_ENTRIES_LIMIT' }
    $selected = $null
    [long]$total = 0
    foreach ($entry in $zip.Entries) {
      $name = $entry.FullName.Replace('\', '/')
      $segments = $name.TrimEnd('/').Split('/')
      if ($name.StartsWith('/') -or $name.Contains(':') -or $segments -contains '..' -or $segments -contains '.' -or $segments -contains '') { throw 'ZIP_PATH_INVALID' }
      if (($entry.ExternalAttributes -band 0x400) -ne 0 -or (($entry.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000) { throw 'ZIP_LINK_INVALID' }
      if ($entry.Length -lt 0 -or $entry.Length -gt (33554432 - $total)) { throw 'ZIP_SIZE_LIMIT' }
      $total += $entry.Length
      if (-not $name.EndsWith('/') -and $name.EndsWith('.msi', [System.StringComparison]::OrdinalIgnoreCase)) {
        if ($null -ne $selected -or $entry.Length -lt 1) { throw 'ZIP_MSI_INVALID' }
        $selected = $entry
      }
    }
    if ($null -eq $selected) { throw 'ZIP_MSI_MISSING' }
    if (([System.IO.File]::GetAttributes([System.IO.Path]::GetDirectoryName($env:MUSEPI_MSI_OUTPUT)) -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'ZIP_PARENT_INVALID' }
    $zipEntryStream = $selected.Open()
    try {
      $zipMsiOutput = [System.IO.File]::Open($env:MUSEPI_MSI_OUTPUT, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
      try {
        $buffer = New-Object byte[] 65536
        [long]$written = 0
        while (($count = $zipEntryStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
          $written += $count
          if ($written -gt $selected.Length -or $written -gt 33554432) { throw 'ZIP_STREAM_OVERFLOW' }
          $zipMsiOutput.Write($buffer, 0, $count)
        }
        if ($written -ne $selected.Length) { throw 'ZIP_STREAM_TRUNCATED' }
      } finally { $zipMsiOutput.Dispose() }
    } finally { $zipEntryStream.Dispose() }
  } finally { $zip.Dispose() }
  [Console]::WriteLine('MUSEPI_MSI_ZIP_READY')
} catch {
  [Console]::Error.WriteLine('MUSEPI_MSI_ZIP_FAILED')
  exit 1
}
`;

const READ_MSI_CABINET = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]

public sealed class MusePiMsiEntry {
  public string Member;
  public int Bytes;
  public long CabinetBytes;
}
public static class MusePiReadOnlyMsi {
  [DllImport("msi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
  private static extern uint MsiOpenDatabaseW(string path, IntPtr mode, out uint database);
  [DllImport("msi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
  private static extern uint MsiDatabaseOpenViewW(uint database, string query, out uint view);
  [DllImport("msi.dll", ExactSpelling = true)]
  private static extern uint MsiViewExecute(uint view, uint parameters);
  [DllImport("msi.dll", ExactSpelling = true)]
  private static extern uint MsiViewFetch(uint view, out uint record);
  [DllImport("msi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
  private static extern uint MsiRecordGetStringW(uint record, uint field, StringBuilder value, ref uint size);
  [DllImport("msi.dll", ExactSpelling = true)]
  private static extern int MsiRecordGetInteger(uint record, uint field);
  [DllImport("msi.dll", ExactSpelling = true)]
  private static extern uint MsiRecordReadStream(uint record, uint field, byte[] buffer, ref uint size);
  [DllImport("msi.dll", ExactSpelling = true)]
  private static extern uint MsiRecordDataSize(uint record, uint field);
  [DllImport("msi.dll", ExactSpelling = true)]
  private static extern uint MsiCreateRecord(uint fields);
  [DllImport("msi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
  private static extern uint MsiRecordSetStringW(uint record, uint field, string value);
  [DllImport("msi.dll", ExactSpelling = true)]
  private static extern uint MsiCloseHandle(uint handle);

  private static void Check(uint result) {
    if (result != 0) throw new InvalidOperationException("MSI_" + result);
  }
  private static string Text(uint record, uint field) {
    uint count = 512;
    var buffer = new StringBuilder((int)count + 1);
    Check(MsiRecordGetStringW(record, field, buffer, ref count));
    return buffer.ToString();
  }
  private static uint Query(uint database, string sql, uint parameters) {
    uint view = 0;
    Check(MsiDatabaseOpenViewW(database, sql, out view));
    try { Check(MsiViewExecute(view, parameters)); return view; }
    catch { MsiCloseHandle(view); throw; }
  }
  private static bool Next(uint view, out uint record) {
    uint result = MsiViewFetch(view, out record);
    if (result == 259) return false;
    Check(result);
    return record != 0;
  }
  public static MusePiMsiEntry Read(string msi, string output, string wanted, int expectedBytes) {
    uint database = 0;
    Check(MsiOpenDatabaseW(msi, IntPtr.Zero, out database));
    try {
      string member = null;
      int sequence = 0;
      uint view = Query(database, "SELECT File, FileName, FileSize, Sequence FROM File", 0);
      try {
        int rows = 0;
        uint record;
        while (Next(view, out record)) {
          try {
            if (++rows > 4096) throw new InvalidDataException("FILE_ROWS_LIMIT");
            string filename = Text(record, 2);
            string[] names = filename.Split('|');
            if (!String.Equals(names[names.Length - 1], wanted, StringComparison.OrdinalIgnoreCase)) continue;
            if (member != null) throw new InvalidDataException("FILE_AMBIGUOUS");
            member = Text(record, 1);
            sequence = MsiRecordGetInteger(record, 4);
            if (!Regex.IsMatch(member, @"\A[A-Za-z_][A-Za-z0-9_.]{0,71}\z") || member.Contains("..")
              || sequence < 1 || MsiRecordGetInteger(record, 3) != expectedBytes) {
              throw new InvalidDataException("FILE_METADATA_INVALID");
            }
          } finally { MsiCloseHandle(record); }
        }
      } finally { MsiCloseHandle(view); }
      if (member == null) throw new InvalidDataException("FILE_MISSING");
      string cabinet = null;
      int lowerSequence = 0;
      view = Query(database, "SELECT LastSequence, Cabinet FROM Media ORDER BY DiskId", 0);
      try {
        int rows = 0;
        uint record;
        while (Next(view, out record)) {
          try {
            if (++rows > 128) throw new InvalidDataException("MEDIA_ROWS_LIMIT");
            int upperSequence = MsiRecordGetInteger(record, 1);
            if (upperSequence < lowerSequence) throw new InvalidDataException("MEDIA_SEQUENCE_INVALID");
            if (sequence > lowerSequence && sequence <= upperSequence) cabinet = Text(record, 2);
            lowerSequence = upperSequence;
          } finally { MsiCloseHandle(record); }
        }
      } finally { MsiCloseHandle(view); }
      if (cabinet == null || !Regex.IsMatch(cabinet, @"\A#[A-Za-z_][A-Za-z0-9_.-]{0,61}\z")) {
        throw new InvalidDataException("EMBEDDED_CABINET_MISSING");
      }
      uint parameter = MsiCreateRecord(1);
      if (parameter == 0) throw new InvalidOperationException("RECORD_CREATE_FAILED");
      try {
        Check(MsiRecordSetStringW(parameter, 1, cabinet.Substring(1)));
        view = Query(database, "SELECT Data FROM _Streams WHERE Name = ?", parameter);
        try {
          uint record;
          if (!Next(view, out record)) throw new InvalidDataException("CABINET_STREAM_MISSING");
          try {
            uint bytes = MsiRecordDataSize(record, 1);
            if (bytes < 36 || bytes > new FileInfo(msi).Length || bytes > 33554432) {
              throw new InvalidDataException("CABINET_SIZE_INVALID");
            }
            using (var stream = new FileStream(output, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
              byte[] buffer = new byte[65536];
              long total = 0;
              while (true) {
                uint count = (uint)buffer.Length;
                Check(MsiRecordReadStream(record, 1, buffer, ref count));
                if (count == 0) break;
                total += count;
                if (count > buffer.Length || total > bytes) throw new InvalidDataException("CABINET_STREAM_OVERFLOW");
                stream.Write(buffer, 0, (int)count);
              }
              if (total != bytes) throw new InvalidDataException("CABINET_STREAM_TRUNCATED");
            }
            return new MusePiMsiEntry { Member = member, Bytes = expectedBytes, CabinetBytes = bytes };
          } finally { MsiCloseHandle(record); }
        } finally { MsiCloseHandle(view); }
      } finally { MsiCloseHandle(parameter); }
    } finally { MsiCloseHandle(database); }
  }
}
'@
  $result = [MusePiReadOnlyMsi]::Read($env:MUSEPI_MSI_SOURCE, $env:MUSEPI_MSI_CABINET, $env:MUSEPI_MSI_BINARY, [int]$env:MUSEPI_MSI_BYTES)
  $result | ConvertTo-Json -Compress
} catch {
  [Console]::Error.WriteLine('MUSEPI_MSI_READ_FAILED')
  exit 1
}
`;

const READ_MSI_CABINET_FILE = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]

public static class MusePiReadOnlyCabinet {
  private const uint CabinetInfo = 0x10;
  private const uint FileInCabinet = 0x11;
  private const uint NeedNewCabinet = 0x12;
  private const uint FileExtracted = 0x13;
  private const uint FileopAbort = 0;
  private const uint FileopDoit = 1;
  private const uint FileopSkip = 2;
  private const uint InvalidData = 13;
  private const int MaxPath = 260;

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct FileInCabinetInfo {
    public IntPtr NameInCabinet;
    public uint FileSize;
    public uint Win32Error;
    public ushort DosDate;
    public ushort DosTime;
    public ushort DosAttribs;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = MaxPath)]
    public string FullTargetName;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct FilePaths {
    public IntPtr Target;
    public IntPtr Source;
    public uint Win32Error;
    public uint Flags;
  }
  [UnmanagedFunctionPointer(CallingConvention.Winapi)]
  private delegate uint CabinetCallback(IntPtr context, uint notification, IntPtr param1, IntPtr param2);
  [DllImport("setupapi.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool SetupIterateCabinetW(string cabinet, uint reserved, CabinetCallback callback, IntPtr context);

  public static void Extract(string cabinet, string directory, string wanted, int expectedBytes) {
    if (!Regex.IsMatch(wanted, @"\A[A-Za-z_][A-Za-z0-9_.]{0,71}\z") || wanted.Contains("..")
      || expectedBytes < 1 || !Path.IsPathRooted(cabinet) || !Path.IsPathRooted(directory)) {
      throw new InvalidDataException("CABINET_INPUT_INVALID");
    }
    if (!Directory.Exists(directory) || (File.GetAttributes(directory) & FileAttributes.ReparsePoint) != 0
      || Directory.GetFileSystemEntries(directory).Length != 0) {
      throw new InvalidDataException("CABINET_DESTINATION_INVALID");
    }
    string target = Path.GetFullPath(Path.Combine(directory, wanted));
    string source = Path.GetFullPath(cabinet);
    if (target.Length >= MaxPath || (File.GetAttributes(source) & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0) {
      throw new InvalidDataException("CABINET_PATH_INVALID");
    }
    int targetOffset = Marshal.OffsetOf(typeof(FileInCabinetInfo), "FullTargetName").ToInt32();
    if (targetOffset != IntPtr.Size + 14) throw new InvalidDataException("CABINET_ABI_INVALID");
    int matched = 0;
    int entries = 0;
    int cabinets = 0;
    bool completed = false;
    bool callbackFailed = false;
    CabinetCallback callback = delegate(IntPtr context, uint notification, IntPtr param1, IntPtr param2) {
      try {
        if (notification == CabinetInfo) {
          if (++cabinets > 1) throw new InvalidDataException("CABINET_CONTINUATION_INVALID");
          return 0;
        }
        if (notification == NeedNewCabinet) throw new InvalidDataException("CABINET_CONTINUATION_INVALID");
        if (notification == FileInCabinet) {
          if (++entries > 4096 || param1 == IntPtr.Zero) throw new InvalidDataException("CABINET_ENTRIES_INVALID");
          var entry = (FileInCabinetInfo)Marshal.PtrToStructure(param1, typeof(FileInCabinetInfo));
          string name = Marshal.PtrToStringUni(entry.NameInCabinet);
          if (!String.Equals(name, wanted, StringComparison.Ordinal)) return FileopSkip;
          if (++matched != 1 || entry.FileSize != (uint)expectedBytes || entry.Win32Error != 0
            || (entry.DosAttribs & 0x410) != 0 || File.Exists(target) || Directory.Exists(target)
            || (File.GetAttributes(directory) & FileAttributes.ReparsePoint) != 0) {
            throw new InvalidDataException("CABINET_MEMBER_INVALID");
          }
          char[] path = new char[MaxPath];
          target.CopyTo(0, path, 0, target.Length);
          Marshal.Copy(path, 0, IntPtr.Add(param1, targetOffset), MaxPath);
          return FileopDoit;
        }
        if (notification == FileExtracted) {
          if (param1 == IntPtr.Zero) throw new InvalidDataException("CABINET_RESULT_INVALID");
          var result = (FilePaths)Marshal.PtrToStructure(param1, typeof(FilePaths));
          if (completed || matched != 1 || result.Win32Error != 0
            || !String.Equals(Marshal.PtrToStringUni(result.Target), target, StringComparison.OrdinalIgnoreCase)
            || !String.Equals(Marshal.PtrToStringUni(result.Source), source, StringComparison.OrdinalIgnoreCase)) {
            throw new InvalidDataException("CABINET_RESULT_INVALID");
          }
          completed = true;
          return 0;
        }
        throw new InvalidDataException("CABINET_NOTIFICATION_INVALID");
      } catch (Exception) {
        callbackFailed = true;
        return notification == FileInCabinet ? FileopAbort : InvalidData;
      }
    };
    bool success = SetupIterateCabinetW(source, 0, callback, IntPtr.Zero);
    int error = success ? 0 : Marshal.GetLastWin32Error();
    GC.KeepAlive(callback);
    if (callbackFailed || !success || matched != 1 || !completed) {
      throw new InvalidDataException("CABINET_EXTRACTION_FAILED_" + error);
    }
    if (!File.Exists(target) || (File.GetAttributes(target) & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0
      || new FileInfo(target).Length != expectedBytes || Directory.GetFileSystemEntries(directory).Length != 1) {
      throw new InvalidDataException("CABINET_OUTPUT_INVALID");
    }
  }
}
'@
  [MusePiReadOnlyCabinet]::Extract($env:MUSEPI_CAB_SOURCE, $env:MUSEPI_CAB_DESTINATION, $env:MUSEPI_CAB_MEMBER, [int]$env:MUSEPI_CAB_BYTES)
  [Console]::WriteLine('MUSEPI_MSI_CABINET_READY')
} catch {
  [Console]::Error.WriteLine('MUSEPI_MSI_CABINET_FAILED')
  exit 1
}
`;

function resolveSystemPowerShell(): string {
	const root = process.env.SystemRoot ?? process.env.WINDIR;
	if (!root || !path.win32.isAbsolute(root) || root.startsWith("\\\\")) {
		throw new Error("Windows SystemRoot is unavailable for MSI extraction");
	}
	return path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function runPowerShell(script: string, env: NodeJS.ProcessEnv): Promise<string> {
	return new Promise((resolve, reject) => {
		const encoded = Buffer.from(script, "utf16le").toString("base64");
		execFile(
			resolveSystemPowerShell(),
			["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
			{ env, windowsHide: true, timeout: TOOL_TIMEOUT_MS, maxBuffer: 16_384 },
			(error, stdout, stderr) => {
				if (error) {
					const detail = stderr.trim() || error.message;
					reject(new Error(`Windows MSI extraction failed: ${detail}`));
					return;
				}
				resolve(stdout.trim());
			},
		);
	});
}

/**
 * Extract a single executable from a pinned Windows ZIP that wraps an `.msi`
 * installer with an embedded CAB (used by cpolar's official Windows release).
 */
export async function extractWindowsMsiZipBinary(
	archivePath: string,
	stagingDir: string,
	executableName: string,
	expectedBytes: number,
): Promise<string> {
	if (process.platform !== "win32") {
		throw new Error("Windows MSI extraction is only supported on win32");
	}
	if (!path.isAbsolute(archivePath) || !path.isAbsolute(stagingDir)) {
		throw new Error("MSI extraction paths must be absolute");
	}
	if (!/^[A-Za-z0-9_-]+\.exe$/u.test(executableName) || !Number.isSafeInteger(expectedBytes) || expectedBytes < 1) {
		throw new Error(`Invalid MSI target binary specification: ${executableName}`);
	}

	const msiPath = path.join(stagingDir, "installer.msi");
	const zipOut = await runPowerShell(READ_MSI_ZIP, {
		...process.env,
		MUSEPI_MSI_ZIP: archivePath,
		MUSEPI_MSI_OUTPUT: msiPath,
	});
	if (zipOut !== "MUSEPI_MSI_ZIP_READY") {
		throw new Error("Failed to extract installer.msi from cpolar archive");
	}
	const msiStat = await fs.lstat(msiPath);
	if (!msiStat.isFile() || msiStat.isSymbolicLink() || msiStat.size < 1 || msiStat.size > MAX_ARCHIVE_BYTES) {
		throw new Error("Extracted MSI installer failed size or type validation");
	}

	const cabinetPath = path.join(stagingDir, "component.cab");
	const rawMeta = await runPowerShell(READ_MSI_CABINET, {
		...process.env,
		MUSEPI_MSI_SOURCE: msiPath,
		MUSEPI_MSI_CABINET: cabinetPath,
		MUSEPI_MSI_BINARY: executableName,
		MUSEPI_MSI_BYTES: String(expectedBytes),
	});
	const meta = JSON.parse(rawMeta) as { Member?: unknown; Bytes?: unknown; CabinetBytes?: unknown };
	if (
		typeof meta.Member !== "string" ||
		!/^[A-Za-z_][A-Za-z0-9_.]{0,71}$/u.test(meta.Member) ||
		meta.Member.includes("..") ||
		meta.Bytes !== expectedBytes ||
		typeof meta.CabinetBytes !== "number" ||
		!Number.isSafeInteger(meta.CabinetBytes) ||
		meta.CabinetBytes < 36 ||
		meta.CabinetBytes > MAX_ARCHIVE_BYTES
	) {
		throw new Error("MSI cabinet metadata validation failed");
	}

	const cabinetDir = path.join(stagingDir, "cabinet");
	await fs.mkdir(cabinetDir, { mode: 0o700 });
	const cabOut = await runPowerShell(READ_MSI_CABINET_FILE, {
		...process.env,
		MUSEPI_CAB_SOURCE: cabinetPath,
		MUSEPI_CAB_DESTINATION: cabinetDir,
		MUSEPI_CAB_MEMBER: meta.Member,
		MUSEPI_CAB_BYTES: String(expectedBytes),
	});
	if (cabOut !== "MUSEPI_MSI_CABINET_READY") {
		throw new Error("Failed to extract executable from MSI cabinet");
	}

	const entries = await fs.readdir(cabinetDir);
	if (entries.length !== 1 || entries[0] !== meta.Member) {
		throw new Error("Unexpected entries extracted from MSI cabinet");
	}
	const extractedMember = path.join(cabinetDir, meta.Member);
	const memberStat = await fs.lstat(extractedMember);
	if (!memberStat.isFile() || memberStat.isSymbolicLink() || memberStat.size !== expectedBytes) {
		throw new Error("Extracted binary failed size validation");
	}

	const outputPath = path.join(stagingDir, executableName);
	await fs.copyFile(extractedMember, outputPath);
	return outputPath;
}
