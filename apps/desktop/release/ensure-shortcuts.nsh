; ensure-shortcuts.nsh — MusePi 桌面快捷方式无条件重建
;
; electron-builder 默认 NSIS 模板的 KeepShortcuts 保留机制在 OTA 更新时
; 假设快捷方式仍存在，只在 oldLink != newLink 时重命名迁移；若快捷方式
; 已被用户/清理工具删除，更新后不会补建（症状：更新后桌面无图标）。
; open-design 的做法是自定义 NSIS 每次安装/更新无条件 CreateShortCut。
;
; 本 include 定义 customInstall 宏——installSection.nsh 在安装文件提取、
; 注册表与快捷方式全部写完后调用它——每次安装（含 silent 更新）都重建桌面
; + 开始菜单快捷方式。
;
; 宿主驱动的安装在这里收尾：先告诉宿主 phase=done，再等宿主关闭完成页。
; 安装器不提前退出，是为了让宿主的"安装完成"有事实依据——它看到的是安装器
; 自己写的标记，而不是"文件看着差不多了"。OTA（`--updated /S`）没有宿主，
; $MuseDriven 为 0，两行都不执行。

!macro customInstall
  ; 预览 harness 用 MUSE_INSTALLER_PREVIEW 关掉真实桌面/开始菜单写入：
  ; 它跑的是同一份 customInstall，不能在开发者机器上留下指向预览目录的图标。
  !ifndef MUSE_INSTALLER_PREVIEW
    ; 重建桌面快捷方式（electron-builder 默认 addDesktopLink 受 keepShortcuts 门控，这里绕过）
    CreateShortCut "$DESKTOP\MusePi.lnk" "$INSTDIR\MusePi.exe" "" "$INSTDIR\MusePi.exe" 0 "" "" "MusePi"
    ; 重建开始菜单快捷方式（放在开始菜单根，与 electron-builder 默认一致）
    CreateShortCut "$SMPROGRAMS\MusePi.lnk" "$INSTDIR\MusePi.exe" "" "$INSTDIR\MusePi.exe" 0 "" "" "MusePi"
    ; customInstall runs after electron-builder's installer.nsh, so re-stamp
    ; AppUserModelID on the recreated shortcuts (matches appId / setAppDetails).
    !ifdef APP_ID
      WinShell::SetLnkAUMI "$DESKTOP\MusePi.lnk" "${APP_ID}"
      WinShell::SetLnkAUMI "$SMPROGRAMS\MusePi.lnk" "${APP_ID}"
    !endif
    ; 通知 shell 快捷方式变更，避免资源管理器缓存旧状态
    System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
  !endif

  ; 安装器此刻已经没有别的事做，留着进程只是为了让宿主能确认"文件确实全部
  ; 写完"。宿主被强杀时靠计数兜底（250ms × 7200 = 30 分钟）。
  ${If} $MuseDriven == "1"
    StrCpy $MusePhase "done"
    Call MusePublishPhase
    StrCpy $R9 0
    ${Do}
      Sleep 250
      IntOp $R9 $R9 + 1
      ${If} $R9 > 7200
        ${ExitDo}
      ${EndIf}
      Call MuseHostAlive
      ${If} $MuseProbeAlive == "0"
        ${ExitDo}
      ${EndIf}
    ${Loop}
  ${EndIf}
!macroend

; customCheckAppRunning — override electron-builder's default running-app
; check. The default (_CHECK_APP_RUNNING) matches the app executable by
; IMAGE NAME (taskkill /IM MusePi.exe, case-insensitive), which also kills
; every same-named process — including the user's terminal TUI sessions and
; CLI daemon at ~/.musepi/bin/musepi.exe (0.4.19 regression: installing
; while a TUI was live killed it). This override only considers processes
; belonging to $INSTDIR\ while explicitly skipping the current installer or
; uninstaller process tree (PID + ancestors) and known setup/uninstall hosts,
; so standalone Uninstall MusePi.exe, Un_*.exe, old-uninstaller.exe, and the
; outer MusePi-*-setup.exe bootstrapper can never kill themselves.
; Paths and PID are passed via environment variables so spaces, quotes, '$',
; or apostrophes in $INSTDIR can never break PowerShell parsing.
!macro customCheckAppRunning
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  StrCpy $1 "$INSTDIR"
  StrCpy $2 $1 1 -1
  ${if} $2 != "\"
    StrCpy $1 "$1\"
  ${endif}
  InitPluginsDir
  System::Call 'kernel32::GetCurrentProcessId() i .r3'
  System::Call 'kernel32::SetEnvironmentVariable(t "MUSEPI_CLEAN_TARGET", t "$1")'
  System::Call 'kernel32::SetEnvironmentVariable(t "MUSEPI_CLEAN_SELF_PID", t "$3")'
  ; Prefer native 64-bit/ARM64-host PowerShell from Sysnative when running under
  ; WOW64 (32-bit NSIS); fall back to $SYSDIR when already native or absent.
  ${if} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $4 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${else}
    StrCpy $4 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  ${endif}

  ; Write the script to $PLUGINSDIR instead of an inline -Command string:
  ; standard Unicode NSIS caps string literals at NSIS_MAX_STRLEN (1024), so a
  ; long one-liner gets silently truncated at runtime.
  Push $5
  FileOpen $5 "$PLUGINSDIR\musepi-stop-procs.ps1" w
  ${if} $5 != ""
    FileWrite $5 "$$p = $$env:MUSEPI_CLEAN_TARGET$\r$\n"
    FileWrite $5 "if ([string]::IsNullOrEmpty($$p)) { exit 0 }$\r$\n"
    FileWrite $5 "$$selfPid = 0$\r$\n"
    FileWrite $5 "[void][int]::TryParse($$env:MUSEPI_CLEAN_SELF_PID, [ref]$$selfPid)$\r$\n"
    FileWrite $5 "try { $$all = @(Get-CimInstance Win32_Process -ErrorAction Stop) } catch { exit 0 }$\r$\n"
    FileWrite $5 "$$skip = New-Object 'System.Collections.Generic.HashSet[int]'$\r$\n"
    FileWrite $5 "[void]$$skip.Add($$PID)$\r$\n"
    FileWrite $5 "if ($$selfPid -gt 0) {$\r$\n"
    FileWrite $5 "  $$cur = $$selfPid$\r$\n"
    FileWrite $5 "  for ($$h = 0; $$h -lt 8 -and $$cur -gt 0; $$h++) {$\r$\n"
    FileWrite $5 "    if (-not $$skip.Add($$cur)) { break }$\r$\n"
    FileWrite $5 "    $$row = $$all | Where-Object { $$_.ProcessId -eq $$cur } | Select-Object -First 1$\r$\n"
    FileWrite $5 "    if ($$null -eq $$row) { break }$\r$\n"
    FileWrite $5 "    $$cur = [int]$$row.ParentProcessId$\r$\n"
    FileWrite $5 "  }$\r$\n"
    FileWrite $5 "}$\r$\n"
    FileWrite $5 "function Test-Owned($$proc) {$\r$\n"
    FileWrite $5 "  $$id = [int]$$proc.ProcessId$\r$\n"
    FileWrite $5 "  if ($$skip.Contains($$id)) { return $$false }$\r$\n"
    FileWrite $5 "  $$n = [string]$$proc.Name$\r$\n"
    FileWrite $5 "  if ($$n -match '^(?i)(powershell\.exe|pwsh\.exe|cmd\.exe|explorer\.exe|MusePiInstallerHost\.exe|MusePiSetup\.exe|old-uninstaller\.exe|Uninstall MusePi\.exe|Un_[A-Za-z0-9]+\.exe|MusePi-.*-setup\.exe)$$') { return $$false }$\r$\n"
    FileWrite $5 "  if ($$proc.ExecutablePath -and $$proc.ExecutablePath.StartsWith($$p, [StringComparison]::OrdinalIgnoreCase)) { return $$true }$\r$\n"
    FileWrite $5 "  if ($$proc.CommandLine -and $$proc.CommandLine.IndexOf($$p, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $$true }$\r$\n"
    FileWrite $5 "  return $$false$\r$\n"
    FileWrite $5 "}$\r$\n"
    FileWrite $5 "$$procs = @($$all | Where-Object { Test-Owned $$_ })$\r$\n"
    FileWrite $5 "if ($$procs.Count -eq 0) { exit 0 }$\r$\n"
    FileWrite $5 "$$procs | ForEach-Object { Stop-Process -Id $$_.ProcessId -ErrorAction SilentlyContinue }$\r$\n"
    FileWrite $5 "Start-Sleep -Milliseconds 700$\r$\n"
    FileWrite $5 "try { $$all2 = @(Get-CimInstance Win32_Process -ErrorAction Stop) } catch { exit 0 }$\r$\n"
    FileWrite $5 "$$left = @($$all2 | Where-Object { Test-Owned $$_ })$\r$\n"
    FileWrite $5 "if ($$left.Count -eq 0) { exit 0 }$\r$\n"
    FileWrite $5 "$$left | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }$\r$\n"
    FileWrite $5 "exit 1$\r$\n"
    FileClose $5
  ${endif}

  ; Stop only processes owned by this install directory — never kill unrelated
  ; ~/.musepi/bin TUI/CLI daemons or our own setup/uninstall ancestor chain.
  ; Retry up to 3 rounds so DLL/asar handles release cleanly.
  StrCpy $2 0
  ${if} ${FileExists} "$PLUGINSDIR\musepi-stop-procs.ps1"
    ${Do}
      nsExec::Exec `"$4" -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\musepi-stop-procs.ps1"`
      Pop $0
      ${if} $0 == 0
        ${ExitDo}
      ${endif}
      IntOp $2 $2 + 1
      ${if} $2 >= 3
        DetailPrint "Some processes under $1 did not exit cleanly (last code=$0)."
        ${ExitDo}
      ${endif}
      Sleep 800
    ${Loop}
    Delete "$PLUGINSDIR\musepi-stop-procs.ps1"
  ${endif}
  Pop $5
  System::Call 'kernel32::SetEnvironmentVariable(t "MUSEPI_CLEAN_TARGET", p 0)'
  System::Call 'kernel32::SetEnvironmentVariable(t "MUSEPI_CLEAN_SELF_PID", p 0)'
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend
