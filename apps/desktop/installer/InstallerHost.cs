// MusePi Windows installer host — WebView2 shell for the installer UI.
//
// Why this exists: NSIS's own widgets cannot express the client's liquid-glass
// language (rounded cards, blur, spring motion). The client already has that
// language as CSS tokens, so the installer hosts the same HTML/CSS and NSIS
// only owns file placement, registry and shortcuts.
//
// LANGUAGE LEVEL: this file MUST compile with the .NET Framework 4.8 in-box
// compiler (C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe), which
// supports C# 5 only (verified: "/langversion:?" reports "up to C# 5"). That is
// the price of keeping MSVC / Visual Studio out of the Windows release job, so
// this file avoids: ?., $"" interpolation, tuples, nameof, out var,
// expression-bodied members, async Task Main, and nullable reference types.
//
// Protocol (page <-> host)
//   page -> host : drag | minimize | close | finish | launch | cancel
//                  pick-directory | ui-ready | install:<json>
//   host -> page : JSON { type: ready|progress|installed|cancelled|failed|error
//                         |directory-picked }
//
// The host owns progress. A silent NSIS install cannot report a percentage, so
// the host reports the phase the installer marked (install-status.ini) and the
// bytes actually written under the target; the page never invents a number.
//
// Liveness and cancellation
//   The installer holds "Local\MusePi.Installer.Setup" for its lifetime and this
//   host holds "Local\MusePi.Installer.Host". Existence checks use OpenMutex
//   rather than image-name matching, so a same-named process elsewhere cannot
//   pass for the installer. Cancelling terminates the installer with exit code
//   2 (TerminateProcess), then removes a fresh install's files, shortcuts and
//   registry entries; an upgrade cannot be rolled back and says so.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MusePiInstallerHost
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            AttachConsoleForDiagnostics();
            TryEnablePerMonitorDpi();

            HostOptions options = HostOptions.Parse(args);
            if (options.ShowHelp)
            {
                Console.WriteLine(HostOptions.Usage);
                return 0;
            }
            if (options.SelfTest) return InstallerWindow.SelfTest();
            if (options.CheckRunning) return InstallerWindow.IsClientRunning() ? 10 : 0;
            if (options.SmokeTest) return SmokeTest.Run(options);
            if (options.AutoInstall) return RunAutoInstall(options);

            if (!File.Exists(options.UiIndex))
            {
                ShowFailure("Installer UI not found:\n" + options.UiIndex);
                return 2;
            }

            // The installer's wait loop watches this mutex to learn when the
            // finished page was closed. Held for the life of the process; a
            // failure to create it only costs one fallback (the installer times
            // out after 30 minutes), never the wizard itself.
            Mutex hostMutex = null;
            try { hostMutex = new Mutex(false, InstallerWindow.HostMutexName); }
            catch (Exception) { }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            try
            {
                Application.Run(new InstallerWindow(options));
            }
            finally
            {
                if (hostMutex != null) hostMutex.Dispose();
            }
            return Environment.ExitCode;
        }

        private static void TryEnablePerMonitorDpi()
        {
            try
            {
                SetProcessDpiAwarenessContext(new IntPtr(-4));
            }
            catch (Exception)
            {
                // Older Windows: the manifest declaration still applies.
            }
        }

        /// <summary>
        /// The host is a GUI-subsystem executable so NSIS's visible `Exec` cannot
        /// put a console window beside the wizard (closing that window would kill
        /// the wizard). Diagnostic modes (--self-test, --smoke-test,
        /// --auto-install) are run from a terminal, so attach to that terminal
        /// when one exists; NSIS launches us with no parent console and this is
        /// then a no-op.
        /// </summary>
        private static void AttachConsoleForDiagnostics()
        {
            try { AttachConsole(ATTACH_PARENT_PROCESS); }
            catch (Exception) { }
            try { Console.OutputEncoding = Encoding.UTF8; }
            catch (Exception) { }
        }

        private const uint ATTACH_PARENT_PROCESS = 0xFFFFFFFF;

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AttachConsole(uint processId);

        private static int RunAutoInstall(HostOptions options)
        {
            try
            {
                string target = InstallerWindow.ResolveDefaultPath(options);
                Directory.CreateDirectory(target);
                InstallerWindow.WriteAnswers(options.AnswersPath, target, "zh-CN", "1", "1");
                Console.WriteLine("[auto-install] answers written for " + target);
                return 0;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[auto-install] " + ex.GetType().Name + ": " + ex.Message);
                return 1;
            }
        }

        internal static void ShowFailure(string message)
        {
            MessageBox.Show(message, "MusePi Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    }

    internal sealed class HostOptions
    {
        public string UiIndex;
        public string InstallRoot;
        public string PluginsDir;
        public long ExpectedBytes;
        public string AnswersPath;
        public string StatusFile;
        public string HostStatusFile;
        public string ShortcutName;
        public string AppExe;
        public int InstallerPid;
        public bool SmokeTest;
        public bool ShowHelp;
        public bool AutoInstall;
        public bool SelfTest;
        public bool CheckRunning;
        public bool UiFlow;
        public bool UiFlowCancel;

        /// <summary>
        /// Directory of the installer channel files. The NSIS script passes every
        /// path explicitly; these defaults only serve --auto-install and a manual
        /// launch, and match what the script falls back to.
        /// </summary>
        internal static string DefaultStateDirectory()
        {
            string overrideDirectory = Environment.GetEnvironmentVariable("MUSEPI_ANSWERS_DIR");
            if (!string.IsNullOrEmpty(overrideDirectory)) return overrideDirectory;
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "MusePi",
                "Installer");
        }

        public const string Usage =
            "MusePiInstallerHost.exe --ui <index.html> [options]\n" +
            "  --ui              path to installer/ui/index.html\n" +
            "  --install-root    default target directory shown on the location page\n" +
            "  --plugins-dir     NSIS $PLUGINSDIR, used to track archive extraction progress\n" +
            "  --expected-kb     optional expected unpacked size in KB for real progress ratio\n" +
            "  --answers         answers.ini path written on install (default: state dir)\n" +
            "  --status          install-status.ini the installer writes phases into\n" +
            "  --host-status     host-status.ini this host writes its exit code into\n" +
            "  --installer-pid   process id of the installer, for liveness and cancel\n" +
            "  --shortcut-name   shortcut base name used by a rollback\n" +
            "  --app-exe         application executable name used by a rollback\n" +
            "  --smoke-test      verify the real WebView2 layout and exit\n" +
            "  --auto-install    write answers and exit (NSIS integration test only)\n" +
            "  --check-running   exit 10 when MusePi is running, otherwise 0\n" +
            "  --self-test       verify the exit/status contracts\n" +
            "  --ui-flow         click through the wizard automatically (capture only)";

        public static HostOptions Parse(string[] args)
        {
            HostOptions options = new HostOptions();
            string stateDirectory = DefaultStateDirectory();
            options.UiIndex = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "ui", "index.html");
            options.AnswersPath = Path.Combine(stateDirectory, "answers.ini");
            options.StatusFile = Path.Combine(stateDirectory, "install-status.ini");
            options.HostStatusFile = Path.Combine(stateDirectory, "host-status.ini");
            options.ShortcutName = "MusePi";
            options.AppExe = "MusePi.exe";
            // The NSIS script's command line is fixed, so the capture harness
            // hands this flag to the child process through the environment.
            string uiFlow = Environment.GetEnvironmentVariable("MUSEPI_INSTALLER_UI_FLOW");
            options.UiFlow = !string.IsNullOrEmpty(uiFlow) && uiFlow != "0";
            options.UiFlowCancel = uiFlow == "cancel";
            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i];
                if (arg == "--ui" && i + 1 < args.Length)
                {
                    options.UiIndex = Path.GetFullPath(args[++i]);
                }
                else if (arg == "--install-root" && i + 1 < args.Length)
                {
                    options.InstallRoot = Path.GetFullPath(args[++i]);
                }
                else if (arg == "--plugins-dir" && i + 1 < args.Length)
                {
                    options.PluginsDir = Path.GetFullPath(args[++i]);
                }
                else if (arg == "--expected-kb" && i + 1 < args.Length)
                {
                    long expectedKb;
                    if (long.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out expectedKb)
                        && expectedKb > 0)
                    {
                        options.ExpectedBytes = expectedKb * 1024L;
                    }
                }
                else if (arg == "--answers" && i + 1 < args.Length)
                {
                    options.AnswersPath = Path.GetFullPath(args[++i]);
                }
                else if (arg == "--status" && i + 1 < args.Length)
                {
                    options.StatusFile = Path.GetFullPath(args[++i]);
                }
                else if (arg == "--host-status" && i + 1 < args.Length)
                {
                    options.HostStatusFile = Path.GetFullPath(args[++i]);
                }
                else if (arg == "--installer-pid" && i + 1 < args.Length)
                {
                    int pid;
                    if (int.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out pid)) options.InstallerPid = pid;
                }
                else if (arg == "--shortcut-name" && i + 1 < args.Length)
                {
                    options.ShortcutName = args[++i];
                }
                else if (arg == "--app-exe" && i + 1 < args.Length)
                {
                    options.AppExe = args[++i];
                }
                else if (arg == "--smoke-test") options.SmokeTest = true;
                else if (arg == "--auto-install") options.AutoInstall = true;
                else if (arg == "--check-running") options.CheckRunning = true;
                else if (arg == "--self-test") options.SelfTest = true;
                else if (arg == "--ui-flow") options.UiFlow = true;
                else if (arg == "--help" || arg == "-h") options.ShowHelp = true;
            }
            return options;
        }
    }

    internal sealed class InstallerWindow : Form
    {
        /// <summary>CSS viewport the UI is authored against.</summary>
        private const int ViewWidth = 760;
        private const int ViewHeight = 560;

        /// <summary>Object name shared with installer-branding.nsh (MUSE_HOST_MUTEX).</summary>
        internal const string HostMutexName = "Local\\MusePi.Installer.Host";

        /// <summary>Object name shared with installer-branding.nsh (MUSE_SETUP_MUTEX).</summary>
        internal const string SetupMutexName = "Local\\MusePi.Installer.Setup";

        internal const int ExitSuccess = 0;
        internal const int ExitCancelled = 2;
        internal const int ExitFailed = 3;

        private readonly HostOptions _options;
        private readonly WebView2 _view;
        private volatile bool _installing;
        private volatile bool _cancelRequested;
        private volatile bool _installSucceeded;
        private string _language;
        private string _target;
        private bool _targetHadFiles;
        private DateTime _installStartedUtc;
        private int _exitCode = ExitCancelled;

        /// <summary>
        /// Where an upgrade keeps the copy it can put back when the new one fails.
        ///
        /// Outside `$INSTDIR` on purpose: the failing installer may have removed
        /// or half-written the target, and a backup inside it would go with it.
        /// Under `LOCALAPPDATA` beside the app's own state, and one per target
        /// path so installing to two folders cannot cross-contaminate.
        /// </summary>
        private string _upgradeBackupDir;
        /// <summary>True once a backup exists and has not been discarded.</summary>
        private bool _upgradeBackupReady;
        private Icon _bigIcon;
        private Icon _smallIcon;
        private string _tempWebViewFolder;
        private readonly TaskbarProgress _taskbarProgress = new TaskbarProgress();

        /// <summary>
        /// Convert CSS pixels to physical pixels for the current display.
        ///
        /// Uses the SYSTEM DPI rather than a per-window DPI so this can run in the
        /// constructor (before the window handle exists). The installer is a
        /// single small dialog that opens centred on the primary display; a
        /// system-DPI guess is correct there and avoids a second resize pass.
        /// </summary>
        private static Size ScaleToDevicePixels(int cssWidth, int cssHeight)
        {
            double scale = 1.0;
            try
            {
                uint dpi = GetDpiForSystem();
                if (dpi >= 96) scale = dpi / 96.0;
            }
            catch (Exception)
            {
                // Pre-Win10 1607 without GetDpiForSystem: use the DC-based metric,
                // which is virtualised for DPI-unaware processes but this process
                // is aware, so it reports the true value.
                try
                {
                    IntPtr dc = GetDC(IntPtr.Zero);
                    if (dc != IntPtr.Zero)
                    {
                        int logPixels = GetDeviceCaps(dc, LOGPIXELSX);
                        ReleaseDC(IntPtr.Zero, dc);
                        if (logPixels >= 96) scale = logPixels / 96.0;
                    }
                }
                catch (Exception)
                {
                    // Fall through at 1.0: a slightly small window beats no window.
                }
            }

             return new Size(
                (int)Math.Round(cssWidth * scale),
                (int)Math.Round(cssHeight * scale));
        }

        /// <summary>Public seam so the smoke test measures the same viewport users get.</summary>
        internal static Size ScaleToDevicePixelsPublic(int cssWidth, int cssHeight)
        {
            return ScaleToDevicePixels(cssWidth, cssHeight);
        }

        /// <summary>
        /// Resize the mapped window to the DPI-scaled design size via Win32.
        ///
        /// WinForms' own sizing path fights the DPI scaling on this configuration
        /// (a 175% display yields a 760x560 physical window despite ClientSize
        /// being set to 1330x980). SetWindowPos on the real HWND bypasses that and
        /// is the only approach observed to stick.
        /// </summary>
        private void ForceDeviceSize()
        {
            try
            {
                Size target = ScaleToDevicePixels(ViewWidth, ViewHeight);
                // SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE, then centre.
                SetWindowPos(Handle, IntPtr.Zero, 0, 0, target.Width, target.Height,
                    SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
                CenterToScreen();
            }
            catch (Exception)
            {
                // Cosmetic only — never fail the installer over window geometry.
            }
        }

        private const uint SWP_NOMOVE = 0x0002;
        private const uint SWP_NOZORDER = 0x0004;
        private const uint SWP_NOACTIVATE = 0x0010;

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetWindowPos(
            IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint flags);

        [DllImport("user32.dll")]
        private static extern uint GetDpiForSystem();

        [DllImport("user32.dll")]
        private static extern IntPtr GetDC(IntPtr hwnd);

        [DllImport("user32.dll")]
        private static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);

        [DllImport("gdi32.dll")]
        private static extern int GetDeviceCaps(IntPtr dc, int index);

        private const int LOGPIXELSX = 88;

        public InstallerWindow(HostOptions options)
        {
            _options = options;
            _language = DefaultLanguage();

            // Frameless: the page draws the titlebar. DWM still rounds the
            // corners on Win11; on Win10 the CSS radius inside the page is what
            // the user perceives.
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;

            // AutoScaleMode.None is REQUIRED, not cosmetic. With the inherited
            // (Font) mode, WinForms rescales ClientSize using DeviceDpi, which
            // .NET Framework 4.8 reports as 96 even inside a per-monitor-aware
            // process — so an explicitly DPI-scaled size gets divided back down
            // and the window ends up 760x560 on a 175% display. Verified: with
            // AutoScaleMode.None the same assignment sticks.
            //
            // Everything inside the window is HTML laid out by WebView2 at the CSS
            // viewport size, so WinForms' own scaling has nothing to contribute —
            // the only thing it can do here is fight us.
            AutoScaleMode = AutoScaleMode.None;

            // DESIGN SIZE vs DEVICE PIXELS.
            //
            // The UI is authored against a 760x560 CSS viewport. The process is
            // per-monitor DPI aware (InstallerHost.manifest), so a raw 760x560
            // window on a 175% display yields a CSS viewport of only
            // 760 / 1.75 ≈ 434px: the description wraps onto four lines, the option
            // rows overflow and a horizontal scrollbar appears.
            //
            // Applied BOTH here and in OnShown: WinForms re-applies AutoScaleMode
            // when the handle is created, and .NET Framework 4.8 reports DeviceDpi
            // as 96 even inside a per-monitor-aware process — a constructor-only
            // assignment gets scaled back before the window is visible. Re-applying
            // after Show wins.
            ClientSize = ScaleToDevicePixels(ViewWidth, ViewHeight);
            BackColor = Color.FromArgb(21, 20, 23);
            Text = "MusePi 安装程序";
            ApplyWindowIcon();
            DoubleBuffered = true;
            KeyPreview = true;

            _view = new WebView2();
            _view.Dock = DockStyle.Fill;
            Controls.Add(_view);

            // Rounded corners have to be requested from DWM; a borderless
            // WinForms window is square by default and no amount of CSS inside
            // the page can round the actual window edge.
            ApplyDwmWindowChrome();

            StartInstallerMonitor();
            StartStaleCleanup();

            Shown += async delegate
            {
                // Force the DPI-scaled geometry through Win32.
                //
                // Setting Form.ClientSize alone is not enough here: on this
                // 175% display the window comes up at 760x560 physical even though
                // ScaleToDevicePixels() returns 1330x980 (verified at runtime), and
                // neither the constructor assignment nor a BeginInvoke re-set
                // takes effect. SetWindowPos on the mapped HWND does.
                ForceDeviceSize();
                await InitialiseAsync();
            };

            KeyDown += delegate(object sender, KeyEventArgs e)
            {
                if (e.KeyCode == Keys.Escape) Close();
            };

            FormClosing += delegate(object sender, FormClosingEventArgs e)
            {
                // Closing during the install means "cancel it": the install runs in
                // a silent installer that cannot be paused, so the only truthful
                // option is to stop it, undo what this run wrote, and show the
                // result. The window stays open for that result page.
                if (_installing && e.CloseReason == CloseReason.UserClosing)
                {
                    e.Cancel = true;
                    CancelRequested();
                }
            };
            FormClosed += delegate
            {
                ClearShutdownBlock();
                _taskbarProgress.Clear(Handle);
                if (_bigIcon != null) { _bigIcon.Dispose(); _bigIcon = null; }
                if (_smallIcon != null) { _smallIcon.Dispose(); _smallIcon = null; }
                Environment.ExitCode = _exitCode;
                WriteHostStatus(_exitCode);
                CleanupTempWebViewFolder();
            };
        }

        /// <summary>
        /// Load the embedded MusePi icon (same master as build/icon.ico and the
        /// titlebar mark) and apply DPI-matched big/small frames for the taskbar,
        /// Alt+Tab, and window chrome.
        /// </summary>
        private void ApplyWindowIcon()
        {
            try
            {
                int bigSize = GetSystemMetrics(SM_CXICON);
                int smallSize = GetSystemMetrics(SM_CXSMICON);
                if (bigSize <= 0) bigSize = 32;
                if (smallSize <= 0) smallSize = 16;

                using (Stream iconStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("AppIcon"))
                {
                    if (iconStream != null)
                    {
                        using (Icon multi = new Icon(iconStream))
                        {
                            _bigIcon = new Icon(multi, new Size(bigSize, bigSize));
                            _smallIcon = new Icon(multi, new Size(smallSize, smallSize));
                        }
                    }
                }

                if (_bigIcon == null)
                {
                    Icon fallback = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                    if (fallback != null) _bigIcon = fallback;
                }

                if (_bigIcon != null) Icon = _bigIcon;
                HandleCreated += delegate { SendWindowIcons(); };
                if (IsHandleCreated) SendWindowIcons();
            }
            catch (Exception)
            {
                // Icon loading is visual polish; never fail the installer over it.
            }
        }

        private void SendWindowIcons()
        {
            try
            {
                if (_bigIcon != null) SendMessage(Handle, WM_SETICON, (IntPtr)ICON_BIG, _bigIcon.Handle);
                if (_smallIcon != null) SendMessage(Handle, WM_SETICON, (IntPtr)ICON_SMALL, _smallIcon.Handle);
            }
            catch (Exception) { }
        }

        private const int WM_SETICON = 0x0080;
        private const int ICON_SMALL = 0;
        private const int ICON_BIG = 1;
        private const int SM_CXICON = 11;
        private const int SM_CXSMICON = 49;

        [DllImport("user32.dll")]
        private static extern int GetSystemMetrics(int index);

        /// <summary>
        /// Ask DWM to round the window corners and keep the shadow.
        ///
        /// A FormBorderStyle.None window is a plain square rectangle. Windows 11
        /// only rounds windows whose frame it still manages, so we:
        ///   1. re-enable non-client rendering (DWMWA_NCRENDERING_POLICY),
        ///   2. ask for the rounded corner preference (DWMWA_WINDOW_CORNER_PREFERENCE
        ///      = 33, DWMWCP_ROUND = 2),
        ///   3. extend the frame by one pixel so the shadow is drawn.
        /// On Windows 10 step 2 is ignored (no rounded corners there) but steps 1
        /// and 3 still give a clean shadowed edge.
        /// </summary>
        private void ApplyDwmWindowChrome()
        {
            try
            {
                // DWMWA_NCRENDERING_POLICY = 2, DWMNCRP_ENABLED = 2
                int enabled = 2;
                DwmSetWindowAttribute(Handle, 2, ref enabled, sizeof(int));

                // DWMWA_WINDOW_CORNER_PREFERENCE = 33, DWMWCP_ROUND = 2
                int round = 2;
                DwmSetWindowAttribute(Handle, 33, ref round, sizeof(int));

                // Extend the frame so DWM paints the outer shadow.
                MARGINS margins = new MARGINS();
                margins.cxLeftWidth = 1;
                margins.cxRightWidth = 1;
                margins.cyTopHeight = 1;
                margins.cyBottomHeight = 1;
                DwmExtendFrameIntoClientArea(Handle, ref margins);
            }
            catch (Exception)
            {
                // Styling is cosmetic: never fail the installer over it.
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MARGINS
        {
            public int cxLeftWidth;
            public int cxRightWidth;
            public int cyTopHeight;
            public int cyBottomHeight;
        }

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

        [DllImport("dwmapi.dll")]
        private static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref MARGINS margins);

        private async Task InitialiseAsync()
        {
            try
            {
                await EnsureWebViewReadyAsync();

                CoreWebView2 core = _view.CoreWebView2;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsZoomControlEnabled = false;
                core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsPasswordAutosaveEnabled = false;
                core.Settings.IsGeneralAutofillEnabled = false;

                core.WebMessageReceived += OnWebMessage;

                string uiDirectory = Path.GetDirectoryName(_options.UiIndex);
                core.SetVirtualHostNameToFolderMapping(
                    "musepi.installer",
                    uiDirectory,
                    CoreWebView2HostResourceAccessKind.Allow);

                core.Navigate("https://musepi.installer/" + Path.GetFileName(_options.UiIndex));
            }
            catch (Exception ex)
            {
                // A host that cannot open its WebView2 is a failed install, not a
                // cancel: the receipt must say 3 so the launcher does not report
                // "user cancelled" for a broken runtime.
                _exitCode = ExitFailed;
                WriteHostStatus(ExitFailed);
                Program.ShowFailure("无法初始化安装界面。\n\n" + ex.GetType().Name + ": " + ex.Message);
                Close();
            }
        }

        /// <summary>
        /// Initialize WebView2 using the shared per-user folder first. If that
        /// folder is locked by a lingering msedgewebview2.exe child (0x800700AA
        /// ERROR_BUSY) or cannot be created, retry once with a private per-run
        /// folder that is cleaned up when this window closes.
        /// </summary>
        private async Task EnsureWebViewReadyAsync()
        {
            string sharedFolder = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "MusePi",
                "Installer",
                "WebView2");

            Exception firstFailure = null;
            try
            {
                Directory.CreateDirectory(sharedFolder);
                CoreWebView2Environment sharedEnv =
                    await CoreWebView2Environment.CreateAsync(null, sharedFolder, null);
                await _view.EnsureCoreWebView2Async(sharedEnv);
                return;
            }
            catch (Exception ex)
            {
                firstFailure = ex;
            }

            Console.Error.WriteLine(
                "[host] shared WebView2 profile unavailable ("
                + (firstFailure == null ? "unknown" : firstFailure.GetType().Name)
                + ": " + (firstFailure == null ? "" : firstFailure.Message)
                + "), retrying with a private per-run profile");

            string privateFolder = Path.Combine(
                Path.GetTempPath(),
                "MusePi-Installer-WebView2-" + Guid.NewGuid().ToString("N"));
            _tempWebViewFolder = privateFolder;
            Directory.CreateDirectory(privateFolder);
            CoreWebView2Environment privateEnv =
                await CoreWebView2Environment.CreateAsync(null, privateFolder, null);
            await _view.EnsureCoreWebView2Async(privateEnv);
        }

        private void CleanupTempWebViewFolder()
        {
            if (string.IsNullOrEmpty(_tempWebViewFolder)) return;
            try { _view.Dispose(); }
            catch (Exception) { }
            try { Directory.Delete(_tempWebViewFolder, true); }
            catch (Exception) { }
        }

        private void OnWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string message;
            try { message = e.TryGetWebMessageAsString(); }
            catch { return; }

            if (message.StartsWith("install:", StringComparison.Ordinal))
            {
                RunInstall(message.Substring("install:".Length));
                return;
            }
            if (message.StartsWith("language:", StringComparison.Ordinal))
            {
                SetLanguage(message.Substring("language:".Length));
                return;
            }
            if (message.StartsWith("probe-path:", StringComparison.Ordinal))
            {
                string probeTarget = message.Substring("probe-path:".Length).Trim();
                PostInstallInfo(probeTarget);
                return;
            }
            if (message == "ui-ready")
            {
                string defaultPath = DefaultInstallPath();
                string installedVersion = DetectInstalledVersion(defaultPath);
                bool broken = IsBrokenInstallDirectory(defaultPath);
                string appVersion = AppVersion();
                string relation = CompareVersions(installedVersion, appVersion);
                Post("{\"type\":\"ready\",\"appVersion\":\"" + Escape(appVersion)
                     + "\",\"defaultPath\":\"" + Escape(defaultPath)
                     + "\",\"installedVersion\":\"" + Escape(installedVersion)
                     + "\",\"installRelation\":\"" + Escape(relation)
                     + "\",\"broken\":" + (broken ? "true" : "false")
                     + ",\"language\":\"" + Escape(_language) + "\"}");
                if (_options.UiFlow) StartHarnessFlow();
                return;
            }

            switch (message)
            {
                case "drag":
                    ReleaseCapture();
                    SendMessage(Handle, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero);
                    break;
                case "minimize":
                    WindowState = FormWindowState.Minimized;
                    break;
                case "close":
                case "finish":
                    Close();
                    break;
                case "launch":
                    LaunchInstalled();
                    Close();
                    break;
                case "cancel":
                    CancelRequested();
                    break;
                case "pick-directory":
                    PickDirectory();
                    break;
            }
        }

        /// <summary>Minimal JSON string escaping — these payloads are paths and status text.</summary>
        private static string Escape(string value)
        {
            if (value == null) return "";
            return value
                .Replace("\\", "\\\\")
                .Replace("\"", "\\\"")
                .Replace("\r", "\\r")
                .Replace("\n", "\\n")
                .Replace("\t", "\\t");
        }

        private string AppVersion()
        {
            FileVersionInfo version = FileVersionInfo.GetVersionInfo(Application.ExecutablePath);
            if (string.IsNullOrEmpty(version.ProductVersion)) return "0.0.0";
            return version.ProductVersion;
        }

        internal static string ResolveDefaultPath(HostOptions options)
        {
            if (!string.IsNullOrEmpty(options.InstallRoot)) return options.InstallRoot;
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs",
                "MusePi");
        }

        private string DefaultInstallPath()
        {
            if (!string.IsNullOrEmpty(_options.InstallRoot)) return _options.InstallRoot;
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs",
                "MusePi");
        }

        private static string DefaultLanguage()
        {
            string name = CultureInfo.CurrentUICulture.Name;
            if (name.StartsWith("zh-TW", StringComparison.OrdinalIgnoreCase)
                || name.StartsWith("zh-HK", StringComparison.OrdinalIgnoreCase)
                || name.StartsWith("zh-Hant", StringComparison.OrdinalIgnoreCase)) return "zh-TW";
            if (name.StartsWith("zh", StringComparison.OrdinalIgnoreCase)) return "zh-CN";
            return "en-US";
        }

        private static string NormaliseLanguage(string language)
        {
            if (language == "zh-CN" || language == "zh-TW") return language;
            return "en-US";
        }

        private void SetLanguage(string language)
        {
            _language = NormaliseLanguage(language);
            Text = Localized("windowTitle");
        }

        /// <summary>
        /// Native-only strings. Everything the page renders is localized in
        /// installer-locales.js, so the two catalogs never drift.
        /// </summary>
        private string Localized(string key)
        {
            if (_language == "zh-TW")
            {
                if (key == "pickDirectory") return "選擇 MusePi 的安裝位置";
                if (key == "shutdownBlock") return "MusePi 正在安裝中，立即重新啟動可能會導致程式損毀。";
                return "MusePi 安裝程式";
            }
            if (_language == "zh-CN")
            {
                if (key == "pickDirectory") return "选择 MusePi 的安装位置";
                if (key == "shutdownBlock") return "MusePi 正在安装中，立即重启可能会导致程序损坏。";
                return "MusePi 安装程序";
            }
            if (key == "pickDirectory") return "Choose the MusePi install location";
            if (key == "shutdownBlock") return "MusePi is installing. Restarting now may leave the app incomplete.";
            return "MusePi Setup";
        }

        private void PostInstallInfo(string target)
        {
            string installedVersion = DetectInstalledVersion(target);
            bool broken = IsBrokenInstallDirectory(target);
            string appVersion = AppVersion();
            string relation = CompareVersions(installedVersion, appVersion);
            Post("{\"type\":\"install-info\",\"path\":\"" + Escape(target)
                 + "\",\"installedVersion\":\"" + Escape(installedVersion)
                 + "\",\"installRelation\":\"" + Escape(relation)
                 + "\",\"broken\":" + (broken ? "true" : "false") + "}");
        }

        internal static bool IsBrokenInstallDirectory(string target)
        {
            if (string.IsNullOrEmpty(target) || !Directory.Exists(target)) return false;
            bool hasExe = File.Exists(Path.Combine(target, "MusePi.exe"));
            bool hasAsar = File.Exists(Path.Combine(target, "resources", "app.asar"));
            if (hasExe && hasAsar) return false;
            if (hasExe || hasAsar) return true;
            if (File.Exists(Path.Combine(target, "Uninstall MusePi.exe"))) return true;
            if (File.Exists(Path.Combine(target, "chrome_100_percent.pak"))
                && Directory.Exists(Path.Combine(target, "resources"))) return true;
            return false;
        }

        internal static string DetectInstalledVersion(string target)
        {
            if (!string.IsNullOrEmpty(target))
            {
                try
                {
                    string exePath = Path.Combine(target, "MusePi.exe");
                    if (File.Exists(exePath))
                    {
                        FileVersionInfo info = FileVersionInfo.GetVersionInfo(exePath);
                        if (!string.IsNullOrEmpty(info.ProductVersion)) return info.ProductVersion.Trim();
                    }
                }
                catch (Exception) { }
            }
            string version = DetectInstalledVersionInHive(Registry.CurrentUser, target);
            if (!string.IsNullOrEmpty(version)) return version;
            return DetectInstalledVersionInHive(Registry.LocalMachine, target);
        }

        private static string DetectInstalledVersionInHive(RegistryKey hive, string target)
        {
            const string uninstallRoot = @"Software\Microsoft\Windows\CurrentVersion\Uninstall";
            try
            {
                using (RegistryKey root = hive.OpenSubKey(uninstallRoot))
                {
                    if (root == null) return "";
                    foreach (string name in root.GetSubKeyNames())
                    {
                        using (RegistryKey key = hive.OpenSubKey(uninstallRoot + "\\" + name))
                        {
                            if (key == null) continue;
                            string uninstallString = key.GetValue("UninstallString") as string;
                            if (!string.IsNullOrEmpty(target) && UninstallPointsInto(uninstallString, target))
                            {
                                string v = key.GetValue("DisplayVersion") as string;
                                if (!string.IsNullOrEmpty(v)) return v.Trim();
                            }
                        }
                    }
                }
            }
            catch (Exception) { }
            return "";
        }

        /// <summary>
        /// Semver-aware comparison returning "fresh", "upgrade", "repair", or "downgrade".
        /// Handles prerelease suffixes like "0.8.5-beta.2" vs "0.8.4".
        /// </summary>
        internal static string CompareVersions(string installed, string incoming)
        {
            if (string.IsNullOrEmpty(installed)) return "fresh";
            int[] instCore;
            string instPre;
            int[] nextCore;
            string nextPre;
            if (!TryParseSemver(installed, out instCore, out instPre)
                || !TryParseSemver(incoming, out nextCore, out nextPre))
            {
                return string.Equals(installed.Trim(), (incoming ?? "").Trim(), StringComparison.OrdinalIgnoreCase)
                    ? "repair"
                    : "upgrade";
            }
            for (int i = 0; i < 3; i++)
            {
                if (nextCore[i] > instCore[i]) return "upgrade";
                if (nextCore[i] < instCore[i]) return "downgrade";
            }
            bool instStable = string.IsNullOrEmpty(instPre);
            bool nextStable = string.IsNullOrEmpty(nextPre);
            if (instStable && nextStable) return "repair";
            if (!instStable && nextStable) return "upgrade";
            if (instStable && !nextStable) return "downgrade";
            int cmp = ComparePrerelease(instPre, nextPre);
            if (cmp < 0) return "upgrade";
            if (cmp > 0) return "downgrade";
            return "repair";
        }

        private static bool TryParseSemver(string raw, out int[] core, out string pre)
        {
            core = new int[] { 0, 0, 0 };
            pre = "";
            if (string.IsNullOrEmpty(raw)) return false;
            string cleaned = raw.Trim();
            if (cleaned.StartsWith("v", StringComparison.OrdinalIgnoreCase)) cleaned = cleaned.Substring(1);
            int plus = cleaned.IndexOf('+');
            if (plus >= 0) cleaned = cleaned.Substring(0, plus);
            int dash = cleaned.IndexOf('-');
            if (dash >= 0)
            {
                pre = cleaned.Substring(dash + 1);
                cleaned = cleaned.Substring(0, dash);
            }
            string[] parts = cleaned.Split('.');
            if (parts.Length < 2) return false;
            for (int i = 0; i < 3 && i < parts.Length; i++)
            {
                int val;
                if (!int.TryParse(parts[i], NumberStyles.Integer, CultureInfo.InvariantCulture, out val) || val < 0)
                    return false;
                core[i] = val;
            }
            return true;
        }

        private static int ComparePrerelease(string a, string b)
        {
            string[] ap = a.Split('.');
            string[] bp = b.Split('.');
            int max = Math.Max(ap.Length, bp.Length);
            for (int i = 0; i < max; i++)
            {
                if (i >= ap.Length) return -1;
                if (i >= bp.Length) return 1;
                int ai;
                int bi;
                bool aNum = int.TryParse(ap[i], NumberStyles.Integer, CultureInfo.InvariantCulture, out ai);
                bool bNum = int.TryParse(bp[i], NumberStyles.Integer, CultureInfo.InvariantCulture, out bi);
                if (aNum && bNum)
                {
                    if (ai != bi) return ai < bi ? -1 : 1;
                }
                else if (aNum != bNum)
                {
                    return aNum ? -1 : 1;
                }
                else
                {
                    int s = string.Compare(ap[i], bp[i], StringComparison.OrdinalIgnoreCase);
                    if (s != 0) return s < 0 ? -1 : 1;
                }
            }
            return 0;
        }

        private void PickDirectory()
        {
            using (FolderBrowserDialog dialog = new FolderBrowserDialog())
            {
                dialog.Description = Localized("pickDirectory");
                dialog.SelectedPath = DefaultInstallPath();
                if (dialog.ShowDialog(this) == DialogResult.OK)
                {
                    string picked = Path.Combine(dialog.SelectedPath, "MusePi");
                    Post("{\"type\":\"directory-picked\",\"path\":\"" + Escape(picked) + "\"}");
                    PostInstallInfo(picked);
                }
            }
        }

        private void RunInstall(string json)
        {
            string target = DefaultInstallPath();
            string desktopShortcut = "1";
            string startMenu = "1";
            string cleanInstall = "0";
            try
            {
                JavaScriptSerializer serializer = new JavaScriptSerializer();
                Dictionary<string, object> payload =
                    serializer.Deserialize<Dictionary<string, object>>(json);
                if (payload != null)
                {
                    string value = GetString(payload, "path");
                    if (!string.IsNullOrEmpty(value)) target = value;
                    value = GetString(payload, "language");
                    if (!string.IsNullOrEmpty(value)) SetLanguage(value);
                    desktopShortcut = GetBoolFlag(payload, "desktopShortcut");
                    startMenu = GetBoolFlag(payload, "startMenu");
                    cleanInstall = GetBoolFlagDefault(payload, "cleanInstall", false);
                }
            }
            catch (Exception)
            {
                // Keep the current language and defaults for a malformed payload.
            }

            if (_installing) return;
            _installing = true;
            _cancelRequested = false;
            _installSucceeded = false;
            _exitCode = ExitCancelled;
            _installStartedUtc = DateTime.UtcNow;
            SetTaskbarIndeterminate();
            Post("{\"type\":\"progress\",\"phase\":\"preparing\"}");

            Thread worker = new Thread(delegate() { PrepareAndInstall(target, desktopShortcut, startMenu, cleanInstall); });
            worker.IsBackground = true;
            worker.Start();
        }

        /// <summary>
        /// Validate, hand the answers to the installer, then follow the silent
        /// install until the installer marks it done. Runs off the UI thread.
        /// </summary>
        private void PrepareAndInstall(string target, string desktopShortcut, string startMenu, string cleanInstall)
        {
            try
            {
                if (IsClientRunningUnder(target) && !RequestClientQuit(target))
                {
                    throw new SetupBlockedException(
                        "clientRunning",
                        "MusePi is running from the install folder. Close it, then retry.");
                }

                _target = target;
                _targetHadFiles = DirectoryHasFiles(target);
                ValidateDirectory(target);
                // Clean install explicitly replaces the app directory instead of
                // duplicating 1.2 GB into a rollback backup (user data in ~/.musepi
                // is never touched).
                bool isClean = cleanInstall == "1";
                bool willBackup = _targetHadFiles && !isClean;
                EnsureSufficientDiskSpace(target, willBackup ? MeasureBytes(target) : 0L, willBackup);
                SetShutdownBlock();
                if (willBackup)
                {
                    Post("{\"type\":\"progress\",\"phase\":\"backingUp\"}");
                    PrepareUpgradeBackup(target);
                }
                else
                {
                    _upgradeBackupReady = false;
                }
                WriteAnswers(_options.AnswersPath, target, _language, desktopShortcut, startMenu, cleanInstall);
                Post("{\"type\":\"progress\",\"phase\":\"awaiting\",\"upgrade\":"
                     + (_targetHadFiles ? "true" : "false") + "}");
                WatchInstall();
            }
            catch (SetupBlockedException blocked)
            {
                _installing = false;
                ClearShutdownBlock();
                Post("{\"type\":\"error\",\"reason\":\"" + Escape(blocked.Reason)
                     + "\",\"message\":\"" + Escape(blocked.Message) + "\"}");
                CapturePageAfter("9-error", 400);
            }
            catch (Exception error)
            {
                _installing = false;
                ClearShutdownBlock();
                Post("{\"type\":\"error\",\"reason\":\"directory\",\"message\":\""
                     + Escape(error.Message) + "\"}");
                Console.Error.WriteLine("[install] " + error.GetType().Name + ": " + error.Message);
                CapturePageAfter("9-error", 400);
            }
        }

        /// <summary>
        /// Follow the silent NSIS install by observing real filesystem work:
        ///   1. unpacking: app-*.7z written into $PLUGINSDIR
        ///   2. extracting: Nsis7z::Extract unpacking into $PLUGINSDIR\7z-out
        ///   3. installing: CopyFiles writing into $INSTDIR (delta vs baseline)
        /// When electron-builder publishes expectedKB (from APP_*_UNPACKED_SIZE),
        /// the host computes a real, monotonic progress ratio across stages.
        /// When unknown (e.g. preview harness), no ratio is sent and the UI stays
        /// indeterminate with real byte count, speed, and elapsed time.
        /// </summary>
        private void WatchInstall()
        {
            string lastPhase = "";
            long lastBytes = -1;
            long lastTotal = -1;
            int lastPercentInt = -1;
            long baselineBytes = InstallerStatus.ReadBaseline(_options.StatusFile);
            long expectedBytes = _options.ExpectedBytes > 0
                ? _options.ExpectedBytes
                : InstallerStatus.ReadExpectedBytes(_options.StatusFile);
            long reportedExtractBytes = 0;
            long reportedInstallBytes = 0;
            long reportedArchiveBytes = 0;
            double maxRatio = 0.0;
            bool sawExtracting = false;
            bool sawInstalling = false;
            string extractDir = string.IsNullOrEmpty(_options.PluginsDir)
                ? ""
                : Path.Combine(_options.PluginsDir, "7z-out");
            DateTime lastMeasure = DateTime.MinValue;
            DateTime started = DateTime.UtcNow;

            while (true)
            {
                string phase = InstallerStatus.ReadPhase(_options.StatusFile);
                if (phase == "done")
                {
                    Succeed();
                    return;
                }

                if (_cancelRequested)
                {
                    CancelInstall();
                    return;
                }

                if (!InstallerAlive())
                {
                    Thread.Sleep(400);
                    if (InstallerStatus.ReadPhase(_options.StatusFile) == "done")
                    {
                        Succeed();
                        return;
                    }
                    FailInstall("installerExited");
                    return;
                }

                if (expectedBytes <= 0)
                {
                    long parsedExpected = InstallerStatus.ReadExpectedBytes(_options.StatusFile);
                    if (parsedExpected > 0) expectedBytes = parsedExpected;
                }
                if (baselineBytes < 0)
                {
                    long parsedBaseline = InstallerStatus.ReadBaseline(_options.StatusFile);
                    if (parsedBaseline >= 0) baselineBytes = parsedBaseline;
                }

                if (phase == "installing" && lastPhase == "")
                {
                    lastPhase = "awaiting";
                    Post("{\"type\":\"progress\",\"phase\":\"awaiting\",\"upgrade\":"
                         + (_targetHadFiles ? "true" : "false")
                         + (expectedBytes > 0 ? ",\"totalBytes\":" + expectedBytes : "")
                         + "}");
                    CapturePageAfter("3-progress", 900);
                }

                if (phase == "" && (DateTime.UtcNow - started).TotalSeconds > 180)
                {
                    FailInstall("installerSilent");
                    return;
                }

                if (phase == "installing"
                    && (DateTime.UtcNow - lastMeasure).TotalMilliseconds >= 550)
                {
                    lastMeasure = DateTime.UtcNow;
                    long targetMeasured = MeasureBytes(_target);
                    if (baselineBytes < 0) baselineBytes = targetMeasured;
                    long targetWritten = targetMeasured - baselineBytes;
                    if (targetWritten < 0) targetWritten = 0;

                    string activeStage = "";
                    long stageBytes = 0;
                    long stageTotal = expectedBytes > 0 ? expectedBytes : 0;

                    if (targetWritten > 0 || sawInstalling)
                    {
                        sawInstalling = true;
                        activeStage = "installing";
                        if (targetWritten > reportedInstallBytes) reportedInstallBytes = targetWritten;
                        stageBytes = reportedInstallBytes;
                    }
                    else if (!string.IsNullOrEmpty(extractDir) && Directory.Exists(extractDir))
                    {
                        long extracted = MeasureBytes(extractDir);
                        if (extracted > 0 || sawExtracting)
                        {
                            sawExtracting = true;
                            activeStage = "extracting";
                            if (extracted > reportedExtractBytes) reportedExtractBytes = extracted;
                            stageBytes = reportedExtractBytes;
                        }
                    }

                    if (activeStage == "" && !string.IsNullOrEmpty(_options.PluginsDir))
                    {
                        long archiveBytes = MeasurePackageArchiveBytes(_options.PluginsDir);
                        if (archiveBytes > 0)
                        {
                            activeStage = "unpacking";
                            if (archiveBytes > reportedArchiveBytes) reportedArchiveBytes = archiveBytes;
                            stageBytes = reportedArchiveBytes;
                            stageTotal = 0;
                        }
                    }

                    if (activeStage == "")
                    {
                        activeStage = "installing";
                        stageBytes = reportedInstallBytes;
                    }

                    double ratio = ComputeInstallRatio(activeStage, stageBytes, expectedBytes, sawExtracting);
                    if (ratio >= 0.0 && ratio > maxRatio) maxRatio = ratio;

                    int percentInt = expectedBytes > 0 ? (int)Math.Round(maxRatio * 100.0) : -1;
                    if (activeStage != lastPhase
                        || stageBytes != lastBytes
                        || stageTotal != lastTotal
                        || percentInt != lastPercentInt)
                    {
                        lastPhase = activeStage;
                        lastBytes = stageBytes;
                        lastTotal = stageTotal;
                        lastPercentInt = percentInt;

                        StringBuilder payload = new StringBuilder();
                        payload.Append("{\"type\":\"progress\",\"phase\":\"").Append(activeStage).Append("\"");
                        payload.Append(",\"upgrade\":").Append(_targetHadFiles ? "true" : "false");
                        payload.Append(",\"bytes\":").Append(stageBytes);
                        if (stageTotal > 0)
                        {
                            payload.Append(",\"totalBytes\":").Append(stageTotal);
                        }
                        if (expectedBytes > 0 && activeStage != "unpacking")
                        {
                            payload.Append(",\"ratio\":").Append(maxRatio.ToString("0.000", CultureInfo.InvariantCulture));
                            SetTaskbarProgress(maxRatio);
                        }
                        else
                        {
                            SetTaskbarIndeterminate();
                        }
                        payload.Append("}");
                        Post(payload.ToString());
                    }
                }

                Thread.Sleep(180);
            }
        }

        /// <summary>
        /// Map real measured bytes onto a monotonic [0, 0.98] range when
        /// expectedBytes is known. Returns -1 when no real denominator exists.
        /// </summary>
        internal static double ComputeInstallRatio(
            string stage, long stageBytes, long expectedBytes, bool sawExtracting)
        {
            if (expectedBytes <= 0 || stageBytes < 0) return -1.0;
            double fraction = (double)stageBytes / (double)expectedBytes;
            if (fraction < 0.0) fraction = 0.0;
            if (fraction > 1.0) fraction = 1.0;

            if (stage == "extracting")
            {
                return fraction * 0.72;
            }
            if (stage == "installing")
            {
                if (sawExtracting) return 0.72 + fraction * 0.26;
                return fraction * 0.98;
            }
            return -1.0;
        }

        private static long MeasurePackageArchiveBytes(string pluginsDir)
        {
            long total = 0;
            try
            {
                string[] candidates = new string[]
                {
                    "app-64.7z", "app-arm64.7z", "app-32.7z",
                    "app-64.zip", "app-arm64.zip", "app-32.zip",
                };
                foreach (string name in candidates)
                {
                    string file = Path.Combine(pluginsDir, name);
                    if (!File.Exists(file)) continue;
                    FileInfo info = new FileInfo(file);
                    if (info.Length > total) total = info.Length;
                }
            }
            catch (Exception) { }
            return total;
        }

        private void SetTaskbarIndeterminate()
        {
            PostTaskbarAction(delegate { _taskbarProgress.SetIndeterminate(Handle); });
        }

        private void SetTaskbarProgress(double ratio)
        {
            ulong current = (ulong)Math.Max(0, Math.Min(1000, (int)Math.Round(ratio * 1000.0)));
            PostTaskbarAction(delegate { _taskbarProgress.SetValue(Handle, current, 1000); });
        }

        private void SetTaskbarError()
        {
            PostTaskbarAction(delegate { _taskbarProgress.SetError(Handle); });
        }

        private void ClearTaskbarProgress()
        {
            PostTaskbarAction(delegate { _taskbarProgress.Clear(Handle); });
        }

        private void PostTaskbarAction(Action action)
        {
            if (IsDisposed) return;
            if (InvokeRequired)
            {
                try { BeginInvoke(action); }
                catch (Exception) { }
            }
            else
            {
                action();
            }
        }
        private void Succeed()
        {
            _installSucceeded = true;
            _installing = false;
            _exitCode = ExitSuccess;
            ClearShutdownBlock();
            // The new version is in place and verified by its own installer, so
            // the previous copy has done its job.
            DiscardUpgradeBackup();
            // The launcher reads this receipt after the installer exits; write it
            // when the outcome is known, not when the window finally closes.
            WriteHostStatus(ExitSuccess);
            ClearTaskbarProgress();
            Post("{\"type\":\"installed\",\"path\":\"" + Escape(_target) + "\"}");
            if (_options.UiFlow)
            {
                CapturePageAfter("4-finish", 500);
                CloseAfterDelay(3000);
            }
        }

        private void FailInstall(string reason)
        {
            bool upgrade = _targetHadFiles;
            // For an upgrade this now restores the previous files; the flag says
            // whether that actually happened, because "we tried" and "your app
            // still runs" are different things to tell someone.
            bool restored = upgrade && _upgradeBackupReady;
            Rollback(_target, !upgrade);
            restored = restored && !_upgradeBackupReady;
            string uninstallFallback = InstallerStatus.ReadUninstallFallback(_options.StatusFile);
            _installing = false;
            _exitCode = ExitFailed;
            ClearShutdownBlock();
            WriteHostStatus(ExitFailed);
            SetTaskbarError();
            Post("{\"type\":\"failed\",\"reason\":\"" + Escape(reason)
                 + "\",\"upgrade\":" + (upgrade ? "true" : "false")
                 + (restored ? ",\"restored\":true" : "")
                 + (!string.IsNullOrEmpty(uninstallFallback)
                     ? ",\"uninstallFallback\":\"" + Escape(uninstallFallback) + "\""
                     : "")
                 + "}");
            if (_options.UiFlow)
            {
                CapturePageAfter("6-failed", 400);
                CloseAfterDelay(3000);
            }
        }

        private void CancelRequested()
        {
            if (!_installing || _cancelRequested) return;
            _cancelRequested = true;
            Post("{\"type\":\"progress\",\"phase\":\"cancelling\"}");
        }

        private void CancelInstall()
        {
            // TerminateProcess with our documented cancel code: the installer has
            // no interrupt point inside its File section, so a signal-based cancel
            // would lie about stopping it.
            TerminateInstaller(ExitCancelled);
            bool upgrade = _targetHadFiles;
            bool restored = upgrade && _upgradeBackupReady;
            Rollback(_target, !upgrade);
            restored = restored && !_upgradeBackupReady;
            _installing = false;
            _exitCode = ExitCancelled;
            ClearShutdownBlock();
            WriteHostStatus(ExitCancelled);
            ClearTaskbarProgress();
            Post("{\"type\":\"cancelled\",\"upgrade\":" + (upgrade ? "true" : "false")
                 + (restored ? ",\"restored\":true" : "") + "}");
            if (_options.UiFlow)
            {
                CapturePageAfter("5-cancelled", 400);
                CloseAfterDelay(3000);
            }
        }

        private void CloseAfterDelay(int milliseconds)
        {
            try
            {
                Thread closeThread = new Thread(delegate()
                {
                    Thread.Sleep(milliseconds);
                    try { BeginInvoke(new Action(delegate { Close(); })); }
                    catch (Exception) { }
                });
                closeThread.IsBackground = true;
                closeThread.Start();
            }
            catch (Exception) { }
        }

        private void LaunchInstalled()
        {
            if (!_installSucceeded || string.IsNullOrEmpty(_target)) return;
            try
            {
                string executable = Path.Combine(_target, _options.AppExe);
                if (!File.Exists(executable)) return;
                ProcessStartInfo start = new ProcessStartInfo();
                start.FileName = executable;
                start.WorkingDirectory = _target;
                start.UseShellExecute = true;
                Process.Start(start);
            }
            catch (Exception)
            {
                // A launch failure must not turn a completed install into an error.
            }
        }

        /// <summary>
        /// Undo what this run created. A fresh install is removed completely; an
        /// upgrade keeps the (partially replaced) directory because deleting it
        /// would also delete the working version the user had before, and there is
        /// no staging copy to restore. The UI says exactly which case happened.
        /// </summary>
        private void Rollback(string target, bool removeFiles)
        {
            if (string.IsNullOrEmpty(target)) return;

            // An upgrade keeps its directory, shortcuts and registration: they
            // belong to the previous install, and "run setup again to repair" only
            // reaches the same folder while that registration still names it. Only
            // a fresh install has anything of its own to remove.
            //
            // A FAILED upgrade still has work to do here — the folder is
            // half-written and "leave it alone" is not the same as "put it back".
            // The restore touches only the target's own files: no shortcuts, no
            // registry, which is what this guard has always protected.
            if (!removeFiles)
            {
                RestoreUpgradeBackup();
                return;
            }

            try
            {
                if (Directory.Exists(target)) Directory.Delete(target, true);
            }
            catch (Exception) { }

            RemoveShortcuts(target);
            RemoveRegistryInstallInfo(target);
        }

        /// <summary>
        /// Copy the installed app aside before an upgrade overwrites it.
        ///
        /// Size is the reason this copies rather than renames: a rename would be
        /// atomic and cheap, but the installer needs the originals in place to
        /// replace them. The copy is the only way to keep a runnable previous
        /// version, and an upgrade that fails halfway is otherwise unrecoverable —
        /// the uninstall entry still points at a folder that no longer works.
        ///
        /// Best-effort by design: a full disk or a locked file leaves no backup,
        /// and the upgrade proceeds. Refusing to install because a backup could
        /// not be made would be worse than installing without one.
        /// </summary>
        private void PrepareUpgradeBackup(string target)
        {
            _upgradeBackupReady = false;
            if (string.IsNullOrEmpty(target) || !Directory.Exists(target)) return;
            try
            {
                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                if (string.IsNullOrEmpty(localAppData)) return;
                // One backup per target path: a hash keeps concurrent installs to
                // different folders from overwriting each other's copy.
                string key = StablePathKey(target);
                _upgradeBackupDir = Path.Combine(localAppData, "MusePi", "installer-rollback", key);

                // Never overwrite a valid pre-upgrade backup with a torn install left
                // behind by an earlier crash or reboot.
                if (IsBrokenInstallDirectory(target))
                {
                    if (VerifyBackupIntegrity(_upgradeBackupDir, "", _options.AppExe))
                    {
                        _upgradeBackupReady = true;
                    }
                    return;
                }
                if (!File.Exists(Path.Combine(target, _options.AppExe))) return;

                if (Directory.Exists(_upgradeBackupDir))
                {
                    try { Directory.Delete(_upgradeBackupDir, true); }
                    catch (Exception) { return; }
                }
                long backupTotal = MeasureBytes(target);
                long copied = 0;
                DateTime lastReport = DateTime.MinValue;
                int failedFiles = CopyDirectoryWithProgress(target, _upgradeBackupDir, delegate(long delta)
                {
                    copied += delta;
                    if ((DateTime.UtcNow - lastReport).TotalMilliseconds < 180) return;
                    lastReport = DateTime.UtcNow;
                    if (backupTotal > 0)
                    {
                        double ratio = Math.Min(1.0, (double)copied / (double)backupTotal);
                        SetTaskbarProgress(ratio);
                        Post("{\"type\":\"progress\",\"phase\":\"backingUp\",\"bytes\":" + copied
                             + ",\"totalBytes\":" + backupTotal
                             + ",\"ratio\":" + ratio.ToString("0.000", CultureInfo.InvariantCulture) + "}");
                    }
                    else
                    {
                        Post("{\"type\":\"progress\",\"phase\":\"backingUp\",\"bytes\":" + copied + "}");
                    }
                });
                bool verified = failedFiles == 0 && VerifyBackupIntegrity(_upgradeBackupDir, target, _options.AppExe);
                if (!verified)
                {
                    Console.Error.WriteLine("[install] upgrade backup incomplete (failedFiles=" + failedFiles + "); disabling restore");
                    DiscardUpgradeBackup();
                    return;
                }
                _upgradeBackupReady = true;
                try
                {
                    File.WriteAllText(
                        Path.Combine(_upgradeBackupDir, "pending.ini"),
                        "target=" + target + "\r\n",
                        new UTF8Encoding(false));
                }
                catch (Exception) { }
            }
            catch (Exception error)
            {
                Console.Error.WriteLine("[install] upgrade backup skipped: "
                    + error.GetType().Name + ": " + error.Message);
                _upgradeBackupReady = false;
            }
        }

        /// <summary>
        /// Ensure a rollback backup holds a runnable executable and, when the
        /// source has resources\app.asar, an exact-size copy of it.
        /// </summary>
        internal static bool VerifyBackupIntegrity(string backupDir, string sourceDir, string appExe)
        {
            try
            {
                if (string.IsNullOrEmpty(backupDir) || !Directory.Exists(backupDir)) return false;
                string backupExe = Path.Combine(backupDir, appExe);
                if (!File.Exists(backupExe)) return false;
                string backupAsar = Path.Combine(backupDir, "resources", "app.asar");
                if (!string.IsNullOrEmpty(sourceDir))
                {
                    string sourceAsar = Path.Combine(sourceDir, "resources", "app.asar");
                    if (File.Exists(sourceAsar))
                    {
                        if (!File.Exists(backupAsar)) return false;
                        return new FileInfo(sourceAsar).Length == new FileInfo(backupAsar).Length;
                    }
                }
                return File.Exists(backupAsar);
            }
            catch (Exception)
            {
                return false;
            }
        }

        /// <summary>
        /// Put the pre-upgrade files back after a failed or cancelled upgrade.
        ///
        /// Only the files the backup holds are written; whatever the failed
        /// installer added stays (it is inert once the old executable is back, and
        /// deleting unknown paths is a worse risk than leaving them).
        /// </summary>
        private void RestoreUpgradeBackup()
        {
            if (!_upgradeBackupReady || string.IsNullOrEmpty(_upgradeBackupDir)) return;
            if (string.IsNullOrEmpty(_target)) return;
            try
            {
                if (!Directory.Exists(_upgradeBackupDir)) return;
                int failedFiles = CopyDirectory(_upgradeBackupDir, _target);
                if (failedFiles > 0)
                {
                    Console.Error.WriteLine("[install] upgrade restore had " + failedFiles + " failed files");
                    return;
                }
                try
                {
                    string pendingMarker = Path.Combine(_upgradeBackupDir, "pending.ini");
                    if (File.Exists(pendingMarker)) File.Delete(pendingMarker);
                }
                catch (Exception) { }
                _upgradeBackupReady = false;
            }
            catch (Exception error)
            {
                Console.Error.WriteLine("[install] upgrade restore failed: "
                    + error.GetType().Name + ": " + error.Message);
            }
        }

        /// <summary>Drop the backup once the new version is in place.</summary>
        private void DiscardUpgradeBackup()
        {
            _upgradeBackupReady = false;
            if (string.IsNullOrEmpty(_upgradeBackupDir)) return;
            try
            {
                if (Directory.Exists(_upgradeBackupDir)) Directory.Delete(_upgradeBackupDir, true);
            }
            catch (Exception) { }
        }

        /// <summary>Recursive copy that creates directories and reports how many entries failed.</summary>
        private static int CopyDirectory(string from, string to)
        {
            return CopyDirectoryWithProgress(from, to, null);
        }

        private static int CopyDirectoryWithProgress(string from, string to, Action<long> onFileCopied)
        {
            int failed = 0;
            Directory.CreateDirectory(to);
            foreach (string file in Directory.GetFiles(from))
            {
                string name = Path.GetFileName(file);
                if (string.Equals(name, "pending.ini", StringComparison.OrdinalIgnoreCase)) continue;
                try
                {
                    long length = 0;
                    if (onFileCopied != null)
                    {
                        try { length = new FileInfo(file).Length; }
                        catch (Exception) { }
                    }
                    File.Copy(file, Path.Combine(to, name), true);
                    if (onFileCopied != null && length > 0) onFileCopied(length);
                }
                catch (Exception)
                {
                    failed++;
                }
            }
            foreach (string directory in Directory.GetDirectories(from))
            {
                try
                {
                    failed += CopyDirectoryWithProgress(
                        directory, Path.Combine(to, Path.GetFileName(directory)), onFileCopied);
                }
                catch (Exception)
                {
                    failed++;
                }
            }
            return failed;
        }

        /// <summary>
        /// A stable, filesystem-safe key for one install path.
        ///
        /// Not `GetHashCode()`: that is randomised per process, so the backup
        /// written by one run would never be found by the next.
        /// </summary>
        private static string StablePathKey(string target)
        {
            string normalized = target.TrimEnd('\\', '/').ToLowerInvariant();
            byte[] bytes = System.Text.Encoding.UTF8.GetBytes(normalized);
            using (System.Security.Cryptography.SHA256 sha = System.Security.Cryptography.SHA256.Create())
            {
                byte[] digest = sha.ComputeHash(bytes);
                StringBuilder text = new StringBuilder(16);
                for (int index = 0; index < 8; index++)
                {
                    text.Append(digest[index].ToString("x2", CultureInfo.InvariantCulture));
                }
                return text.ToString();
            }
        }

        private void RemoveShortcuts(string target)
        {
            bool executableExists = true;
            try { executableExists = File.Exists(Path.Combine(target, _options.AppExe)); }
            catch (Exception) { }

            string[] links = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                    _options.ShortcutName + ".lnk"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),
                    _options.ShortcutName + ".lnk"),
            };
            foreach (string link in links)
            {
                try
                {
                    if (!File.Exists(link)) continue;
                    if (!ShouldRemoveShortcut(
                            executableExists, File.GetLastWriteTimeUtc(link), _installStartedUtc)) continue;
                    File.Delete(link);
                }
                catch (Exception) { }
            }
        }

        /// <summary>
        /// A shortcut belongs to this run only when the installed executable is
        /// gone (a usable install keeps its icons) and the link itself was written
        /// while this run was running (an older install elsewhere keeps its own).
        /// </summary>
        internal static bool ShouldRemoveShortcut(
            bool executableExists, DateTime linkWrittenUtc, DateTime installStartedUtc)
        {
            return !executableExists && linkWrittenUtc >= installStartedUtc;
        }

        private static void RemoveRegistryInstallInfo(string target)
        {
            RemoveUninstallEntries(target);
            try
            {
                using (RegistryKey software = Registry.CurrentUser.OpenSubKey("Software"))
                {
                    if (software == null) return;
                    foreach (string name in software.GetSubKeyNames())
                    {
                        RemoveMatchingInstallLocation("Software\\" + name, target);
                    }
                }
            }
            catch (Exception) { }
        }

        /// <summary>
        /// Delete Add/Remove Programs entries that launch something inside the target.
        ///
        /// electron-builder writes no InstallLocation here: only the install-state
        /// key (HKCU\Software\{APP_GUID}) carries it, while the Uninstall key holds
        /// DisplayName / UninstallString / QuietUninstallString. Matching
        /// InstallLocation therefore never reaches this entry; the uninstall
        /// command's path is what identifies it.
        /// </summary>
        private static void RemoveUninstallEntries(string target)
        {
            const string uninstallRoot = @"Software\Microsoft\Windows\CurrentVersion\Uninstall";
            try
            {
                using (RegistryKey root = Registry.CurrentUser.OpenSubKey(uninstallRoot))
                {
                    if (root == null) return;
                    foreach (string name in root.GetSubKeyNames())
                    {
                        string path = uninstallRoot + "\\" + name;
                        bool matches;
                        using (RegistryKey key = Registry.CurrentUser.OpenSubKey(path))
                        {
                            if (key == null) continue;
                            matches = UninstallPointsInto(
                                          key.GetValue("UninstallString") as string, target)
                                      || UninstallPointsInto(
                                          key.GetValue("QuietUninstallString") as string, target);
                        }
                        if (!matches) continue;
                        try { Registry.CurrentUser.DeleteSubKeyTree(path, false); }
                        catch (Exception) { }
                    }
                }
            }
            catch (Exception) { }
        }

        /// <summary>
        /// True when an UninstallString launches something inside the target.
        /// electron-builder writes '"$INSTDIR\Uninstall MusePi.exe" --currentuser'
        /// (and the /S variant), so the path prefix identifies the entry; a bare
        /// unquoted path is accepted too. The trailing separator keeps "MusePi2"
        /// from matching "MusePi".
        /// </summary>
        internal static bool UninstallPointsInto(string uninstallString, string target)
        {
            if (string.IsNullOrEmpty(uninstallString) || string.IsNullOrEmpty(target)) return false;
            string value = uninstallString.Trim();
            string root = target.Trim().TrimEnd('\\');
            if (root.Length == 0) return false;
            return value.StartsWith("\"" + root + "\\", StringComparison.OrdinalIgnoreCase)
                   || value.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase);
        }

        private static void RemoveMatchingInstallLocation(string path, string target)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(path))
                {
                    if (key == null) return;
                    string location = key.GetValue("InstallLocation") as string;
                    if (location == null) return;
                    if (!string.Equals(location.Trim().TrimEnd('\\'), target.Trim().TrimEnd('\\'),
                            StringComparison.OrdinalIgnoreCase)) return;
                }
                Registry.CurrentUser.DeleteSubKeyTree(path, false);
            }
            catch (Exception) { }
        }

        private void TerminateInstaller(int exitCode)
        {
            if (_options.InstallerPid <= 0) return;
            IntPtr handle = OpenProcess(PROCESS_TERMINATE, false, _options.InstallerPid);
            if (handle != IntPtr.Zero)
            {
                TerminateProcess(handle, (uint)exitCode);
                CloseHandle(handle);
            }
            DateTime deadline = DateTime.UtcNow.AddSeconds(5);
            while (DateTime.UtcNow < deadline && InstallerAlive())
            {
                Thread.Sleep(100);
            }
        }

        /// <summary>
        /// The installer creates "Local\MusePi.Installer.Setup" in customInit and
        /// keeps the handle for its lifetime. A missing object is the only truthful
        /// "it is gone": PIDs are reused, and an image-name scan matches processes
        /// from a different install directory.
        /// </summary>
        private static bool InstallerAlive()
        {
            IntPtr handle = OpenMutex(SYNCHRONIZE, false, SetupMutexName);
            if (handle == IntPtr.Zero) return false;
            CloseHandle(handle);
            return true;
        }

        private static bool DirectoryHasFiles(string path)
        {
            try
            {
                if (!Directory.Exists(path)) return false;
                using (IEnumerator<string> entries = Directory.EnumerateFileSystemEntries(path).GetEnumerator())
                {
                    return entries.MoveNext();
                }
            }
            catch (Exception)
            {
                return false;
            }
        }

        private static long MeasureBytes(string path)
        {
            if (string.IsNullOrEmpty(path)) return 0;
            long total = 0;
            try
            {
                DirectoryInfo root = new DirectoryInfo(path);
                if (!root.Exists) return 0;
                foreach (FileInfo file in root.EnumerateFiles("*", SearchOption.AllDirectories))
                {
                    try { total += file.Length; }
                    catch (Exception) { }
                }
            }
            catch (Exception) { }
            return total;
        }

        private void WriteHostStatus(int exitCode)
        {
            if (string.IsNullOrEmpty(_options.HostStatusFile)) return;
            try
            {
                string directory = Path.GetDirectoryName(_options.HostStatusFile);
                if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
                File.WriteAllText(
                    _options.HostStatusFile,
                    "exit=" + exitCode.ToString(CultureInfo.InvariantCulture) + "\r\n",
                    new UTF8Encoding(false));
            }
            catch (Exception) { }
        }

        /// <summary>
        /// Write the wizard's answers where NSIS can read them.
        ///
        /// Format is line-oriented "key=value" (answers.ini) rather than JSON:
        /// NSIS has no JSON parser, and hand-rolling one in NSIS script is where
        /// installers get subtle bugs. Only the FIRST '=' splits a line, so
        /// Windows paths containing '=' survive.
        ///
        /// The installer passes the exact path, so both sides always agree; the
        /// write goes through a temp file and a rename because NSIS polls for the
        /// file's existence and must never read a half-written line.
        /// </summary>
        internal static void WriteAnswers(
            string answersFile, string path, string language, string desktopShortcut, string startMenu)
        {
            WriteAnswers(answersFile, path, language, desktopShortcut, startMenu, "0");
        }

        internal static void WriteAnswers(
            string answersFile, string path, string language, string desktopShortcut, string startMenu, string cleanInstall)
        {
            if (string.IsNullOrEmpty(answersFile))
            {
                answersFile = Path.Combine(HostOptions.DefaultStateDirectory(), "answers.ini");
            }
            string directory = Path.GetDirectoryName(answersFile);
            if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);

            StringBuilder builder = new StringBuilder();
            builder.AppendLine("path=" + path);
            builder.AppendLine("language=" + language);
            builder.AppendLine("desktopShortcut=" + desktopShortcut);
            builder.AppendLine("startMenu=" + startMenu);
            builder.AppendLine("cleanInstall=" + (cleanInstall == "1" ? "1" : "0"));

            string staging = answersFile + ".tmp";
            File.WriteAllText(staging, builder.ToString(), new UTF8Encoding(false));
            if (File.Exists(answersFile)) File.Delete(answersFile);
            File.Move(staging, answersFile);
        }

        private static string GetBoolFlagDefault(Dictionary<string, object> payload, string key, bool fallback)
        {
            object value;
            if (!payload.TryGetValue(key, out value) || value == null) return fallback ? "1" : "0";
            if (value is bool) return ((bool)value) ? "1" : "0";
            return fallback ? "1" : "0";
        }

        private static string GetString(Dictionary<string, object> payload, string key)
        {
            object value;
            if (!payload.TryGetValue(key, out value) || value == null) return null;
            return value as string;
        }

        /// <summary>Normalize a JSON boolean to the "1"/"0" NSIS compares against.</summary>
        private static string GetBoolFlag(Dictionary<string, object> payload, string key)
        {
            object value;
            if (!payload.TryGetValue(key, out value) || value == null) return "1";
            if (value is bool) return ((bool)value) ? "1" : "0";
            return "1";
        }

        /// <summary>
        /// Prove the chosen folder can be installed into before the copy starts.
        ///
        /// Three rights, in the order an install needs them: create a file,
        /// overwrite it (an upgrade replaces `app.asar` and the executable in
        /// place), then delete it. A folder whose ACLs allow adding but not
        /// modifying passes a create-only probe and then fails halfway through an
        /// update.
        ///
        /// All three run on ONE probe file, never on a file that was already
        /// there. An earlier version of this opened the installed executable to
        /// test replacement, which made the pre-check itself able to damage an
        /// install — a check must never be able to do the harm it exists to
        /// prevent. Overwriting the probe file exercises the same write right
        /// without touching the payload.
        /// </summary>
        private static void ValidateDirectory(string target)
        {
            Directory.CreateDirectory(target);
            string probe = Path.Combine(target, ".musepi-install-probe");
            string stamp = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture);
            File.WriteAllText(probe, stamp);
            try
            {
                // Overwrite: the upgrade case, which adds no new file and only
                // rewrites existing ones. A create-only probe never exercises it.
                File.WriteAllText(probe, stamp + "-replace");
            }
            finally
            {
                File.Delete(probe);
            }
        }

        /// <summary>
        /// Ask the client running from the install folder to quit, then wait for
        /// it to exit. The request rides the application's own --quit-request
        /// second-instance path, so the app runs its normal shutdown (active
        /// sessions, owned daemon teardown) and nothing is force-killed.
        ///
        /// Returns true once no client runs under the target. A build that does
        /// not understand the request is left untouched: the wait times out and
        /// the caller shows the manual "close it, then retry" instruction.
        /// </summary>
        private bool RequestClientQuit(string target)
        {
            Post("{\"type\":\"progress\",\"phase\":\"closing\"}");
            try
            {
                ProcessStartInfo start = new ProcessStartInfo();
                start.FileName = Path.Combine(target, _options.AppExe);
                start.Arguments = "--quit-request";
                start.UseShellExecute = false;
                start.CreateNoWindow = true;
                using (Process process = Process.Start(start))
                {
                    // The second instance forwards the request through the
                    // single-instance lock and exits; the primary stays alive
                    // until its daemon teardown finishes, which the probe below
                    // waits out.
                }
            }
            catch (Exception error)
            {
                Console.Error.WriteLine("[install] quit request failed: "
                    + error.GetType().Name + ": " + error.Message);
            }
            return WaitForClientExit(delegate { return IsClientRunningUnder(target); }, 20000, 250);
        }

        /// <summary>
        /// Poll a client probe until it reports that no client is left, or the
        /// deadline passes. The probe and the clock are inputs so the self-test
        /// can exercise both the exit and the timeout path without a running
        /// application.
        /// </summary>
        internal static bool WaitForClientExit(Func<bool> probe, int timeoutMs, int pollMs)
        {
            DateTime deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
            while (true)
            {
                if (!probe()) return true;
                if (DateTime.UtcNow >= deadline) return false;
                Thread.Sleep(pollMs > 0 ? pollMs : 1);
            }
        }

        internal static bool IsClientRunning()
        {
            Process[] processes = Process.GetProcessesByName("MusePi");
            try { return processes.Length > 0; }
            finally
            {
                foreach (Process process in processes) process.Dispose();
            }
        }

        /// <summary>
        /// Only a client running FROM the target directory locks the files this
        /// install replaces. Refusing because MusePi runs anywhere would block a
        /// side-by-side install (and the preview harness, which installs into a
        /// scratch directory while the developer has the app open). This matches
        /// ensure-shortcuts.nsh's customCheckAppRunning, which also filters by
        /// executable path instead of image name.
        /// </summary>
        internal static long ComputeRequiredFreeBytes(long expectedBytes, long backupBytes, bool withBackup)
        {
            if (expectedBytes <= 0) return 0L;
            long stagingBytes = expectedBytes;
            long headroom = 256L * 1024L * 1024L;
            return expectedBytes + stagingBytes + (withBackup ? Math.Max(0L, backupBytes) : 0L) + headroom;
        }

        private void EnsureSufficientDiskSpace(string target, long backupBytes, bool withBackup)
        {
            long expected = _options.ExpectedBytes > 0
                ? _options.ExpectedBytes
                : InstallerStatus.ReadExpectedBytes(_options.StatusFile);
            long required = ComputeRequiredFreeBytes(expected, backupBytes, withBackup);
            if (required <= 0) return;
            try
            {
                string root = Path.GetPathRoot(Path.GetFullPath(target));
                if (string.IsNullOrEmpty(root)) return;
                DriveInfo drive = new DriveInfo(root);
                if (!drive.IsReady) return;
                if (drive.AvailableFreeSpace < required)
                {
                    long needMb = (long)Math.Ceiling(required / (1024.0 * 1024.0));
                    long availMb = Math.Max(0L, (long)Math.Floor(drive.AvailableFreeSpace / (1024.0 * 1024.0)));
                    throw new SetupBlockedException(
                        "diskSpace",
                        root + " (need ~" + needMb + " MB, available " + availMb + " MB)");
                }
            }
            catch (SetupBlockedException)
            {
                throw;
            }
            catch (Exception)
            {
                // Virtual or restricted filesystem where DriveInfo cannot inspect space.
            }
        }

        private void SetShutdownBlock()
        {
            string reason = Localized("shutdownBlock");
            PostTaskbarAction(delegate
            {
                try { ShutdownBlockReasonCreate(Handle, reason); }
                catch (Exception) { }
            });
        }

        private void ClearShutdownBlock()
        {
            PostTaskbarAction(delegate
            {
                try { ShutdownBlockReasonDestroy(Handle); }
                catch (Exception) { }
            });
        }

        private void StartStaleCleanup()
        {
            string activeAnswers = _options.AnswersPath;
            Thread thread = new Thread(delegate()
            {
                try
                {
                    string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                    if (string.IsNullOrEmpty(localAppData)) return;
                    string root = Path.Combine(localAppData, "MusePi", "Installer");
                    string activeDir = string.IsNullOrEmpty(activeAnswers)
                        ? ""
                        : Path.GetDirectoryName(Path.GetDirectoryName(activeAnswers));
                    CleanupStaleStateDirectories(root, activeDir, TimeSpan.FromHours(2));
                }
                catch (Exception) { }
            });
            thread.IsBackground = true;
            thread.Start();
        }

        internal static int CleanupStaleStateDirectories(string installerRoot, string activeRunDir, TimeSpan maxAge)
        {
            int removed = 0;
            if (string.IsNullOrEmpty(installerRoot) || !Directory.Exists(installerRoot)) return 0;
            string normalizedActive = string.IsNullOrEmpty(activeRunDir)
                ? ""
                : Path.GetFullPath(activeRunDir).TrimEnd('\\');
            DateTime cutoff = DateTime.UtcNow - maxAge;
            foreach (string dir in Directory.GetDirectories(installerRoot))
            {
                try
                {
                    string name = Path.GetFileName(dir);
                    if (!IsHexGuidName(name)) continue;
                    string normalized = Path.GetFullPath(dir).TrimEnd('\\');
                    if (normalizedActive.Length > 0
                        && string.Equals(normalized, normalizedActive, StringComparison.OrdinalIgnoreCase)) continue;
                    if (Directory.GetLastWriteTimeUtc(dir) > cutoff) continue;
                    if (IsProcessRunningUnderName("MusePiInstallerHost", dir)
                        || IsProcessRunningUnderName("MusePiSetup", dir)) continue;
                    Directory.Delete(dir, true);
                    removed++;
                }
                catch (Exception) { }
            }
            return removed;
        }

        private static bool IsHexGuidName(string name)
        {
            if (string.IsNullOrEmpty(name) || name.Length != 32) return false;
            for (int i = 0; i < name.Length; i++)
            {
                char c = name[i];
                bool hex = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
                if (!hex) return false;
            }
            return true;
        }

        private static bool IsProcessRunningUnderName(string processName, string directory)
        {
            string prefix = directory.TrimEnd('\\') + "\\";
            Process[] processes = Process.GetProcessesByName(processName);
            try
            {
                foreach (Process process in processes)
                {
                    string path = TryGetProcessImagePath(process.Id);
                    if (path != null && path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return true;
                }
                return false;
            }
            finally
            {
                foreach (Process process in processes) process.Dispose();
            }
        }

        private static string TryGetProcessImagePath(int processId)
        {
            IntPtr handle = IntPtr.Zero;
            try
            {
                handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
                if (handle == IntPtr.Zero) return null;
                StringBuilder buffer = new StringBuilder(1024);
                int size = buffer.Capacity;
                if (QueryFullProcessImageName(handle, 0, buffer, ref size) && size > 0)
                {
                    return buffer.ToString(0, size);
                }
            }
            catch (Exception) { }
            finally
            {
                if (handle != IntPtr.Zero) CloseHandle(handle);
            }
            return null;
        }

        internal static bool IsClientRunningUnder(string target)
        {
            if (string.IsNullOrEmpty(target)) return IsClientRunning();
            string prefix = target.TrimEnd('\\') + "\\";
            Process[] processes = Process.GetProcessesByName("MusePi");
            try
            {
                foreach (Process process in processes)
                {
                    string path = TryGetProcessImagePath(process.Id);
                    if (path != null && path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return true;
                }
                return false;
            }
            finally
            {
                foreach (Process process in processes) process.Dispose();
            }
        }

        internal static void EnsureClientNotRunning(Func<bool> probe, string message, string reason)
        {
            if (probe()) throw new SetupBlockedException(reason, message);
        }

        internal static int SelfTest()
        {
            EnsureClientNotRunning(delegate { return false; }, "not running", "clientRunning");
            bool blocked = false;
            try { EnsureClientNotRunning(delegate { return true; }, "running", "clientRunning"); }
            catch (InvalidOperationException ex) { blocked = ex.Message == "running"; }
            if (!blocked) throw new InvalidOperationException("running client was not blocked");

            int attempts = 0;
            Func<bool> retryProbe = delegate { attempts++; return attempts == 1; };
            try { EnsureClientNotRunning(retryProbe, "close before retry", "clientRunning"); }
            catch (InvalidOperationException) { }
            EnsureClientNotRunning(retryProbe, "close before retry", "clientRunning");
            if (attempts != 2) throw new InvalidOperationException("retry probe did not run twice");

            int samples = 0;
            if (!WaitForClientExit(delegate { samples++; return samples < 3; }, 2000, 10))
                throw new InvalidOperationException("a client that exits inside the window was reported still running");
            if (samples != 3) throw new InvalidOperationException("the exit probe stopped early");

            int timedSamples = 0;
            if (WaitForClientExit(delegate { timedSamples++; return true; }, 50, 10))
                throw new InvalidOperationException("a client that never exits passed the wait");
            if (timedSamples == 0) throw new InvalidOperationException("the timeout probe never ran");

            if (ExitSuccess != 0 || ExitCancelled != 2 || ExitFailed != 3)
                throw new InvalidOperationException("exit-code contract changed");

            string statusFile = Path.Combine(
                Path.GetTempPath(), "musepi-host-self-test-" + Guid.NewGuid().ToString("N") + ".ini");
            try
            {
                File.WriteAllText(statusFile, "phase=installing\r\n", new UTF8Encoding(false));
                if (InstallerStatus.ReadPhase(statusFile) != "installing")
                    throw new InvalidOperationException("status phase was not read back");
                File.WriteAllText(statusFile, "phase=do", new UTF8Encoding(false));
                if (InstallerStatus.ReadPhase(statusFile) != "do")
                    throw new InvalidOperationException("partial phase was not tolerated");
                File.WriteAllText(statusFile, "phase=installing\r\nbaseline=4096\r\nexpectedKB=2048\r\nuninstallFallback=2\r\n", new UTF8Encoding(false));
                Require(InstallerStatus.ReadBaseline(statusFile) == 4096L, "baseline bytes were read back");
                Require(InstallerStatus.ReadExpectedBytes(statusFile) == 2048L * 1024L, "expectedKB converted to bytes");
                Require(InstallerStatus.ReadUninstallFallback(statusFile) == "2", "uninstallFallback read back");
                File.WriteAllText(statusFile, "phase=installing\r\nbaselineKB=3145728\r\n", new UTF8Encoding(false));
                Require(InstallerStatus.ReadBaseline(statusFile) == 3145728L * 1024L, "baselineKB avoids 32-bit overflow past 2 GB");
                Require(ComputeRequiredFreeBytes(1000L, 500L, true) == 2500L + 256L * 1024L * 1024L, "required free space includes backup");
                Require(ComputeRequiredFreeBytes(1000L, 500L, false) == 2000L + 256L * 1024L * 1024L, "required free space skips backup on clean install");
            }
            finally
            {
                try { File.Delete(statusFile); }
                catch (Exception) { }
            }

            Require(ComputeInstallRatio("extracting", 500, 1000, true) > 0.35
                    && ComputeInstallRatio("extracting", 500, 1000, true) < 0.37,
                    "extracting maps linearly onto 0..72%");
            Require(ComputeInstallRatio("installing", 500, 1000, true) > 0.84
                    && ComputeInstallRatio("installing", 500, 1000, true) < 0.86,
                    "installing after extract maps linearly onto 72..98%");
            Require(ComputeInstallRatio("installing", 500, 1000, false) > 0.48
                    && ComputeInstallRatio("installing", 500, 1000, false) < 0.50,
                    "direct installing maps linearly onto 0..98%");
            Require(ComputeInstallRatio("installing", 500, 0, false) < 0.0,
                    "unknown total yields indeterminate ratio");

            // Rollback predicates. These are the claims the mission and the docs
            // make about a cancelled fresh install, so they are gated here.
            Require(UninstallPointsInto(
                        "\"C:\\Programs\\MusePi\\Uninstall MusePi.exe\" --currentuser",
                        "C:\\Programs\\MusePi"),
                    "quoted uninstall string matches its own folder");
            Require(UninstallPointsInto(
                        "C:\\Programs\\MusePi\\Uninstall MusePi.exe /S",
                        "C:\\programs\\musepi\\"),
                    "bare uninstall string matches case-insensitively");
            Require(!UninstallPointsInto(
                        "\"C:\\Programs\\MusePi2\\Uninstall MusePi.exe\" --currentuser",
                        "C:\\Programs\\MusePi"),
                    "a sibling folder is not our uninstall entry");
            Require(!UninstallPointsInto("", "C:\\Programs\\MusePi"), "an empty uninstall string matches nothing");
            Require(!UninstallPointsInto("\"C:\\Programs\\MusePi\\Uninstall MusePi.exe\"", ""),
                    "an empty target matches nothing");

            Require(CompareVersions("", "0.8.4") == "fresh", "empty installed version is fresh");
            Require(CompareVersions("0.8.2", "0.8.4") == "upgrade", "0.8.2 -> 0.8.4 is upgrade");
            Require(CompareVersions("0.8.4", "0.8.4") == "repair", "0.8.4 -> 0.8.4 is repair");
            Require(CompareVersions("0.8.5-beta.2", "0.8.4") == "downgrade", "0.8.5-beta.2 -> 0.8.4 is downgrade");
            Require(CompareVersions("0.8.4-beta.1", "0.8.4") == "upgrade", "prerelease -> stable is upgrade");
            Require(CompareVersions("0.8.4-beta.1", "0.8.4-beta.2") == "upgrade", "beta.1 -> beta.2 is upgrade");

            DateTime started = new DateTime(2026, 11, 21, 10, 0, 0, DateTimeKind.Utc);
            Require(ShouldRemoveShortcut(false, started.AddSeconds(5), started),
                    "a shortcut written by this run is removed");
            Require(!ShouldRemoveShortcut(false, started.AddSeconds(-5), started),
                    "an older shortcut is kept");
            Require(!ShouldRemoveShortcut(true, started.AddSeconds(5), started),
                    "a usable install keeps its shortcut");

            // Upgrade backup: an install folder is copied aside and put back
            // byte-for-byte. This is the whole point of the upgrade safeguard, so
            // it is proven on a real directory rather than only compiled.
            string backupRoot = Path.Combine(
                Path.GetTempPath(), "musepi-backup-self-test-" + Guid.NewGuid().ToString("N"));
            try
            {
                string source = Path.Combine(backupRoot, "installed");
                string backup = Path.Combine(backupRoot, "backup");
                Directory.CreateDirectory(Path.Combine(source, "resources"));
                File.WriteAllText(Path.Combine(source, "MusePi.exe"), "old-exe");
                File.WriteAllText(Path.Combine(source, "resources", "app.asar"), "old-asar");

                int copiedFailures = CopyDirectory(source, backup);
                Require(copiedFailures == 0, "backup copy reported zero failed files");
                Require(File.Exists(Path.Combine(backup, "MusePi.exe")), "the executable was copied aside");
                Require(File.Exists(Path.Combine(backup, "resources", "app.asar")), "nested files were copied");
                Require(VerifyBackupIntegrity(backup, source, "MusePi.exe"), "complete backup passes integrity check");
                Require(!IsBrokenInstallDirectory(source), "complete install is not marked broken");
                Require(!VerifyBackupIntegrity(Path.Combine(backupRoot, "missing"), source, "MusePi.exe"), "missing backup fails integrity check");

                // Simulate a truncated backup missing resources\app.asar.
                string partialBackup = Path.Combine(backupRoot, "partial-backup");
                Directory.CreateDirectory(partialBackup);
                File.WriteAllText(Path.Combine(partialBackup, "MusePi.exe"), "old-exe");
                Require(!VerifyBackupIntegrity(partialBackup, source, "MusePi.exe"), "backup missing app.asar fails integrity check");

                // Simulate a torn install missing MusePi.exe but keeping resources\app.asar.
                string tornDir = Path.Combine(backupRoot, "torn");
                Directory.CreateDirectory(Path.Combine(tornDir, "resources"));
                File.WriteAllText(Path.Combine(tornDir, "resources", "app.asar"), "partial");
                Require(IsBrokenInstallDirectory(tornDir), "torn install missing exe is detected as broken");

                // Simulate a failed upgrade: the folder is left half-written.
                File.WriteAllText(Path.Combine(source, "MusePi.exe"), "half-written");
                File.WriteAllText(Path.Combine(source, "resources", "app.asar"), "half-written");

                int restoreFailures = CopyDirectory(backup, source);
                Require(restoreFailures == 0, "restore copy reported zero failed files");
                Require(File.ReadAllText(Path.Combine(source, "MusePi.exe")) == "old-exe",
                        "the restore put the previous executable back");
                Require(File.ReadAllText(Path.Combine(source, "resources", "app.asar")) == "old-asar",
                        "the restore put nested files back");

                // Stale run directory cleanup removes expired GUID folders while keeping recent/active ones.
                string stateRoot = Path.Combine(backupRoot, "state-root");
                string staleDir = Path.Combine(stateRoot, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
                string activeDir = Path.Combine(stateRoot, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
                string freshDir = Path.Combine(stateRoot, "cccccccccccccccccccccccccccccccc");
                Directory.CreateDirectory(staleDir);
                Directory.CreateDirectory(activeDir);
                Directory.CreateDirectory(freshDir);
                Directory.SetLastWriteTimeUtc(staleDir, DateTime.UtcNow.AddHours(-5));
                Directory.SetLastWriteTimeUtc(activeDir, DateTime.UtcNow.AddHours(-5));
                int removed = CleanupStaleStateDirectories(stateRoot, activeDir, TimeSpan.FromHours(2));
                Require(removed == 1 && !Directory.Exists(staleDir), "stale guid dir removed");
                Require(Directory.Exists(activeDir) && Directory.Exists(freshDir), "active and fresh dirs kept");

                // One backup per target path, and it must survive a second process:
                // a randomised hash would make the next run's restore find nothing.
                string firstKey = StablePathKey("C:\\Programs\\MusePi");
                string sameKey = StablePathKey("C:\\Programs\\Musepi\\");
                string differentKey = StablePathKey("C:\\Programs\\Other");
                Require(firstKey == sameKey, "the same folder yields the same backup key");
                Require(firstKey != differentKey, "different folders yield different backup keys");
                Require(firstKey.Length == 16, "the backup key is a stable 16-character digest");
            }
            finally
            {
                try { Directory.Delete(backupRoot, true); }
                catch (Exception) { }
            }

            // End-to-end: a disposable Add/Remove Programs entry that points into
            // a temp folder must disappear; entries for other folders must not.
            string tempRoot = Path.Combine(
                Path.GetTempPath(), "musepi-rollback-self-test-" + Guid.NewGuid().ToString("N"));
            const string uninstallRoot = @"Software\Microsoft\Windows\CurrentVersion\Uninstall";
            string ownKey = uninstallRoot + "\\MusePiRollbackSelfTest-" + Guid.NewGuid().ToString("N");
            string otherKey = uninstallRoot + "\\MusePiRollbackSelfTestOther-" + Guid.NewGuid().ToString("N");
            Directory.CreateDirectory(tempRoot);
            try
            {
                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(ownKey))
                {
                    key.SetValue("UninstallString", "\"" + tempRoot + "\\Uninstall MusePi.exe\" --currentuser");
                }
                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(otherKey))
                {
                    key.SetValue("UninstallString", "\"C:\\Programs\\OtherApp\\uninstall.exe\"");
                }

                RemoveUninstallEntries(tempRoot);

                if (Registry.CurrentUser.OpenSubKey(ownKey) != null)
                    throw new InvalidOperationException("the target's uninstall entry was not removed");
                if (Registry.CurrentUser.OpenSubKey(otherKey) == null)
                    throw new InvalidOperationException("an unrelated uninstall entry was removed");
            }
            finally
            {
                try { Registry.CurrentUser.DeleteSubKeyTree(ownKey, false); }
                catch (Exception) { }
                try { Registry.CurrentUser.DeleteSubKeyTree(otherKey, false); }
                catch (Exception) { }
                try { Directory.Delete(tempRoot, true); }
                catch (Exception) { }
            }

            Console.WriteLine("installer host self-test: PASS");
            return 0;
        }

        private static void Require(bool condition, string name)
        {
            if (!condition) throw new InvalidOperationException("self-test failed: " + name);
        }

        private const int PROCESS_TERMINATE = 0x0001;
        private const int PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        private const int SYNCHRONIZE = 0x00100000;

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr OpenMutex(uint access, bool inheritHandle, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(int access, bool inheritHandle, int processId);

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder exeName, ref int size);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool TerminateProcess(IntPtr process, uint exitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr handle);

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool ShutdownBlockReasonCreate(IntPtr hwnd, string reason);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool ShutdownBlockReasonDestroy(IntPtr hwnd);

        /// <summary>
        /// While the wizard is still asking questions, a vanished installer means
        /// it gave up (bad payload, WebView2 missing, another instance) and quit.
        /// This host must not survive that: it holds the host mutex, and an orphan
        /// would make the next installer believe its own host is still running.
        /// Once the install starts, WatchInstall owns liveness instead.
        /// </summary>
        private void StartInstallerMonitor()
        {
            if (_options.InstallerPid <= 0) return;
            Thread thread = new Thread(delegate()
            {
                while (!_installing)
                {
                    Thread.Sleep(700);
                    if (_installing) return;
                    if (InstallerAlive()) continue;
                    _exitCode = ExitFailed;
                    try { BeginInvoke(new Action(delegate { Close(); })); }
                    catch (Exception) { }
                    return;
                }
            });
            thread.IsBackground = true;
            thread.Start();
        }

        /// <summary>
        /// Capture harness only (--ui-flow): clicks Continue and Install on the
        /// real page so the capture script can screenshot each stage without
        /// driving WebView2 from outside. Never enabled by the installer.
        /// </summary>
        private void StartHarnessFlow()
        {
            bool cancel = _options.UiFlowCancel;
            Thread thread = new Thread(delegate()
            {
                Thread.Sleep(700);
                CapturePage("1-language");
                Thread.Sleep(700);
                ExecuteScript("document.querySelector('[data-next=\"location\"]').click()");
                Thread.Sleep(1200);
                CapturePage("2-location");
                Thread.Sleep(400);
                ExecuteScript("var b = document.getElementById('btn-install'); if (b) b.click()");
                if (!cancel) return;
                // Cancel run: wait until the installer has accepted the answers
                // (the button unlocks on awaiting/installing), confirm, and let
                // the terminal state close the window by itself.
                Thread.Sleep(2500);
                ExecuteScript("var c = document.getElementById('btn-cancel'); if (c && !c.disabled) c.click()");
                Thread.Sleep(500);
                ExecuteScript("var k = document.getElementById('btn-cancel-confirm');"
                             + " if (k && !document.getElementById('cancel-confirm').hidden) k.click()");
            });
            thread.IsBackground = true;
            thread.Start();
        }

        /// <summary>
        /// Capture the real WebView2 surface to PNG when the capture harness sets
        /// MUSEPI_INSTALLER_CAPTURE_DIR. Screen capture from another process is not
        /// reliable for a GPU-composited WebView2 (it can come back black), and the
        /// page pixels are the evidence that matters here.
        /// </summary>
        private void CapturePage(string name)
        {
            string directory = Environment.GetEnvironmentVariable("MUSEPI_INSTALLER_CAPTURE_DIR");
            if (string.IsNullOrEmpty(directory)) return;
            if (InvokeRequired)
            {
                try { BeginInvoke(new Action(delegate { CapturePage(name); })); }
                catch (Exception) { }
                return;
            }
            try
            {
                CoreWebView2 core = _view.CoreWebView2;
                if (core == null) return;
                Directory.CreateDirectory(directory);
                FileStream stream = File.Create(Path.Combine(directory, name + ".png"));
                Task capture = core.CapturePreviewAsync(
                    CoreWebView2CapturePreviewImageFormat.Png, stream);
                capture.ContinueWith(delegate(Task finished)
                {
                    try { stream.Dispose(); }
                    catch (Exception) { }
                    if (finished.IsFaulted && finished.Exception != null)
                    {
                        Console.Error.WriteLine("[capture] " + name + " failed: "
                            + finished.Exception.GetBaseException().Message);
                    }
                });
            }
            catch (Exception error)
            {
                Console.Error.WriteLine("[capture] " + name + ": " + error.Message);
            }
        }

        private void CapturePageAfter(string name, int milliseconds)
        {
            Thread thread = new Thread(delegate()
            {
                Thread.Sleep(milliseconds);
                CapturePage(name);
            });
            thread.IsBackground = true;
            thread.Start();
        }

        private void ExecuteScript(string script)
        {
            if (InvokeRequired)
            {
                try { BeginInvoke(new Action(delegate { ExecuteScript(script); })); }
                catch (Exception) { }
                return;
            }
            try
            {
                if (_view.CoreWebView2 != null) _view.CoreWebView2.ExecuteScriptAsync(script);
            }
            catch (Exception) { }
        }

        private void Post(string json)
        {
            if (InvokeRequired)
            {
                try { BeginInvoke(new Action(delegate { PostOnUiThread(json); })); }
                catch (Exception) { }
            }
            else
            {
                PostOnUiThread(json);
            }
        }

        private void PostOnUiThread(string json)
        {
            if (_view.CoreWebView2 != null)
            {
                _view.CoreWebView2.PostWebMessageAsJson(json);
            }
        }

        private const int WM_NCLBUTTONDOWN = 0xA1;
        private const int HTCAPTION = 0x2;

        [DllImport("user32.dll")]
        private static extern bool ReleaseCapture();

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
    }

    /// <summary>
    /// A pre-install check refused to start. The page maps the reason to its own
    /// localized copy; the message stays for logs.
    /// </summary>
    internal sealed class SetupBlockedException : InvalidOperationException
    {
        public readonly string Reason;

        public SetupBlockedException(string reason, string message) : base(message)
        {
            Reason = reason;
        }
    }

    /// <summary>
    /// The installer's phase file (install-status.ini). It is written by NSIS with
    /// FileOpen/FileWrite, so a read can land on a partial line: only an exact
    /// "phase=..." line counts, and a half-written value reads as no phase.
    /// </summary>
    internal static class InstallerStatus
    {
        public static string ReadPhase(string path)
        {
            if (string.IsNullOrEmpty(path)) return "";
            string text = ReadTextShared(path);
            if (text == null) return "";
            foreach (string raw in text.Split('\n'))
            {
                string line = raw.Trim();
                if (line.StartsWith("phase=", StringComparison.Ordinal))
                {
                    return line.Substring("phase=".Length).Trim();
                }
            }
            return "";
        }

        /// <summary>
        /// The target directory's size before this install began, as the
        /// installer itself measured it, or -1 when it did not say.
        ///
        /// Preferred over the host's own first reading: the installer takes it
        /// after it knows the final `$INSTDIR` and before the first file lands,
        /// while the host can only sample and may catch the copy already running.
        /// A directory that already held files (a program-files tree, a previous
        /// copy) makes the difference large — reading the total instead is what
        /// reported 1723 MB for a 1241 MB product in 0.8.0.
        /// </summary>
        public static long ReadBaseline(string path)
        {
            if (string.IsNullOrEmpty(path)) return -1;
            string text = ReadTextShared(path);
            if (text == null) return -1;
            long legacyBytes = -1;
            foreach (string raw in text.Split('\n'))
            {
                string line = raw.Trim();
                if (line.StartsWith("baselineKB=", StringComparison.Ordinal))
                {
                    long parsedKb;
                    if (long.TryParse(
                            line.Substring("baselineKB=".Length).Trim(),
                            NumberStyles.Integer,
                            CultureInfo.InvariantCulture,
                            out parsedKb)
                        && parsedKb >= 0)
                    {
                        return parsedKb * 1024L;
                    }
                }
                else if (line.StartsWith("baseline=", StringComparison.Ordinal))
                {
                    long parsed;
                    if (long.TryParse(
                            line.Substring("baseline=".Length).Trim(),
                            NumberStyles.Integer,
                            CultureInfo.InvariantCulture,
                            out parsed)
                        && parsed >= 0)
                    {
                        legacyBytes = parsed;
                    }
                }
            }
            return legacyBytes;
        }

        public static string ReadUninstallFallback(string path)
        {
            if (string.IsNullOrEmpty(path)) return "";
            string text = ReadTextShared(path);
            if (text == null) return "";
            foreach (string raw in text.Split('\n'))
            {
                string line = raw.Trim();
                if (line.StartsWith("uninstallFallback=", StringComparison.Ordinal))
                {
                    return line.Substring("uninstallFallback=".Length).Trim();
                }
            }
            return "";
        }

        /// <summary>
        /// Expected unpacked payload size in bytes, read from expectedKB=&lt;n&gt;
        /// (written by electron-builder's APP_*_UNPACKED_SIZE define), or -1
        /// when not published.
        /// </summary>
        public static long ReadExpectedBytes(string path)
        {
            if (string.IsNullOrEmpty(path)) return -1;
            string text = ReadTextShared(path);
            if (text == null) return -1;
            foreach (string raw in text.Split('\n'))
            {
                string line = raw.Trim();
                if (!line.StartsWith("expectedKB=", StringComparison.Ordinal)) continue;
                long parsedKb;
                if (long.TryParse(
                        line.Substring("expectedKB=".Length).Trim(),
                        NumberStyles.Integer,
                        CultureInfo.InvariantCulture,
                        out parsedKb)
                    && parsedKb > 0)
                {
                    return parsedKb * 1024L;
                }
            }
            return -1;
        }

        private static string ReadTextShared(string path)
        {
            try
            {
                using (FileStream stream = new FileStream(
                    path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
                {
                    return reader.ReadToEnd();
                }
            }
            catch (Exception)
            {
                return null;
            }
        }
    }

    /// <summary>
    /// Headless verification used by the build gate and CI: proves WebView2 binds,
    /// the UI loads, and backdrop-filter is actually active in the embedded
    /// compositor (the whole reason for choosing this stack).
    /// </summary>
    internal static class SmokeTest
    {
        /// <summary>
        /// True when the CSS viewport stayed near the 760x560 the UI is authored
        /// against. A 175% display previously collapsed it to ~434 after DPI
        /// awareness was enabled but before the window was scaled.
        /// </summary>
        private static bool ViewportIsUsable(string raw)
        {
            int marker = raw.IndexOf("viewport", StringComparison.Ordinal);
            if (marker < 0) return false;

            // Scan the payload after "viewport" for the "<width>x<height>" pair.
            // ExecuteScriptAsync JSON-encodes its result, so the shape on the wire
            // is: \"viewport\":\"761x560\"
            int width = 0;
            int height = 0;
            bool sawSeparator = false;
            bool inWidth = false;

            for (int i = marker + "viewport".Length; i < raw.Length; i++)
            {
                char c = raw[i];
                if (char.IsDigit(c))
                {
                    if (!sawSeparator)
                    {
                        inWidth = true;
                        width = width * 10 + (c - '0');
                    }
                    else
                    {
                        height = height * 10 + (c - '0');
                    }
                }
                else if (c == 'x' && inWidth && !sawSeparator)
                {
                    sawSeparator = true;
                }
                else if (sawSeparator && height > 0)
                {
                    break;
                }
            }

            // 700..820 / 500..620: comfortably above the collapsed ~434 and below
            // an absurd span, tolerant of DPI rounding.
            return sawSeparator
                   && width >= 700 && width <= 820
                   && height >= 500 && height <= 620;
        }

        public static int Run(HostOptions options)
        {
            int exitCode = 1;
            try
            {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                Form form = new Form();
                // Match the production host before assigning the scaled size;
                // WinForms font auto-scaling otherwise changes the CSS viewport.
                form.AutoScaleMode = AutoScaleMode.None;
                form.ClientSize = InstallerWindow.ScaleToDevicePixelsPublic(760, 560);
                form.StartPosition = FormStartPosition.CenterScreen;
                form.ShowInTaskbar = false;

                WebView2 view = new WebView2();
                view.Dock = DockStyle.Fill;
                form.Controls.Add(view);

                // Hard timeout. On a CI runner a stalled WebView2 (missing
                // runtime, blocked cache directory, no desktop session) would
                // otherwise hang the packaging job until the workflow timeout.
                // Exiting with a clear message turns that into a fast failure.
                System.Windows.Forms.Timer guard = new System.Windows.Forms.Timer();
                guard.Interval = 45000;
                guard.Tick += delegate
                {
                    guard.Stop();
                    Console.Error.WriteLine("[smoke] TIMEOUT after 45s — WebView2 did not finish initialising");
                    try { form.Close(); } catch (Exception) { }
                };
                guard.Start();

                form.Shown += async delegate
                {
                    try
                    {
                        CoreWebView2Environment environment =
                            await CoreWebView2Environment.CreateAsync(null, null, null);
                        await view.EnsureCoreWebView2Async(environment);
                        CoreWebView2 core = view.CoreWebView2;

                        string uiDirectory = Path.GetDirectoryName(options.UiIndex);
                        core.SetVirtualHostNameToFolderMapping(
                            "musepi.installer", uiDirectory, CoreWebView2HostResourceAccessKind.Allow);

                        TaskCompletionSource<bool> navigated = new TaskCompletionSource<bool>();
                        core.NavigationCompleted += delegate(object s, CoreWebView2NavigationCompletedEventArgs ne)
                        {
                            navigated.TrySetResult(ne.IsSuccess);
                        };
                        core.Navigate("https://musepi.installer/" + Path.GetFileName(options.UiIndex));

                        if (!await navigated.Task)
                        {
                            Console.Error.WriteLine("[smoke] navigation failed");
                            exitCode = 1;
                            return;
                        }

                        await Task.Delay(900);

                        // Assert the LAYOUT CONTRACT, not just that a window opened.
                        // The CSS viewport must stay at the designed 760x560 on every
                        // display: without DPI scaling a 175% monitor reported
                        // innerWidth ≈ 434, which wrapped the description onto four
                        // lines and pushed the option rows out of view.
                        //
                        // The glass contract: ONE shared layer (.shell) carries
                        // the blur; the sidebar is transparent over it, and the
                        // content card is a tinted solid float over that layer
                        // with no backdrop-filter of its own — a second filter
                        // would only re-sample the shell's already-blurred
                        // output (installer.css: .content is the window's only
                        // solid face; the Dec 2026 polish removed its blur and
                        // raised the tint opacity to compensate).
                        string script =
                            "document.querySelector('[data-lang=\"zh-TW\"]').click();" +
                            "JSON.stringify({" +
                            "viewport: innerWidth + 'x' + innerHeight," +
                            "traditionalTitle: document.getElementById('h-language').textContent," +
                            "shellGlass: getComputedStyle(document.querySelector('.shell')).backdropFilter," +
                            "cardGlass: getComputedStyle(document.querySelector('.content')).backdropFilter," +
                            "sidebarTransparent: getComputedStyle(document.querySelector('.brandpane')).backgroundColor," +
                            "checkedOptions: document.querySelectorAll('.langs [aria-checked=\"true\"]').length," +
                            "pageCount: document.querySelectorAll('.page').length," +
                            "barBusy: document.getElementById('bar').getAttribute('aria-busy')," +
                            "percentGone: !document.getElementById('progress-percent')," +
                            "noHScroll: document.documentElement.scrollWidth <= innerWidth," +
                            "title: document.title})";
                        string raw = await core.ExecuteScriptAsync(script);
                        Console.WriteLine("[smoke] " + raw);

                        // ExecuteScriptAsync wraps the result in a JSON string
                        // literal, so quotes inside arrive backslash-escaped.
                        //
                        // Viewport is asserted as a RANGE around 760, not an exact
                        // match: DPI scaling rounds to whole device pixels, so a
                        // 175% display legitimately yields 761. What matters is that
                        // the CSS viewport stayed near the authored size instead of
                        // collapsing to ~434 (the pre-fix value on that display).
                        bool ok = ViewportIsUsable(raw)
                                  && raw.Contains("shellGlass\\\":\\\"blur(")
                                  && raw.Contains("cardGlass\\\":\\\"none")
                                  && raw.Contains("checkedOptions\\\":1")
                                  && raw.Contains("traditionalTitle\\\":\\\"選擇語言")
                                  && raw.Contains("pageCount\\\":5")
                                  && raw.Contains("barBusy\\\":\\\"true")
                                  && raw.Contains("percentGone\\\":true")
                                  && raw.Contains("noHScroll\\\":true");
                        Console.WriteLine(ok ? "[smoke] PASS" : "[smoke] FAIL");
                        exitCode = ok ? 0 : 1;
                    }
                    catch (Exception ex)
                    {
                        Console.Error.WriteLine("[smoke] " + ex.GetType().Name + ": " + ex.Message);
                        exitCode = 1;
                    }
                    finally
                    {
                        form.Close();
                    }
                };

                Application.Run(form);
                return exitCode;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[smoke] fatal: " + ex);
                return 1;
            }
        }
    }

    /// <summary>
    /// Thin Windows taskbar progress wrapper (ITaskbarList3) so the user can
    /// read install status directly from the taskbar button. Strictly best-effort:
    /// headless or older environments simply ignore calls.
    /// </summary>
    internal sealed class TaskbarProgress
    {
        private const int TBPF_NOPROGRESS = 0x0;
        private const int TBPF_INDETERMINATE = 0x1;
        private const int TBPF_NORMAL = 0x2;
        private const int TBPF_ERROR = 0x4;

        private ITaskbarList3 _taskbar;
        private bool _initAttempted;

        private ITaskbarList3 Ensure()
        {
            if (_initAttempted) return _taskbar;
            _initAttempted = true;
            try
            {
                ITaskbarList3 instance = (ITaskbarList3)new TaskbarList();
                instance.HrInit();
                _taskbar = instance;
            }
            catch (Exception)
            {
                _taskbar = null;
            }
            return _taskbar;
        }

        public void SetIndeterminate(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return;
            ITaskbarList3 taskbar = Ensure();
            if (taskbar == null) return;
            try { taskbar.SetProgressState(hwnd, TBPF_INDETERMINATE); }
            catch (Exception) { }
        }

        public void SetValue(IntPtr hwnd, ulong current, ulong total)
        {
            if (hwnd == IntPtr.Zero || total == 0) return;
            ITaskbarList3 taskbar = Ensure();
            if (taskbar == null) return;
            try
            {
                taskbar.SetProgressState(hwnd, TBPF_NORMAL);
                taskbar.SetProgressValue(hwnd, current, total);
            }
            catch (Exception) { }
        }

        public void SetError(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return;
            ITaskbarList3 taskbar = Ensure();
            if (taskbar == null) return;
            try { taskbar.SetProgressState(hwnd, TBPF_ERROR); }
            catch (Exception) { }
        }

        public void Clear(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return;
            ITaskbarList3 taskbar = Ensure();
            if (taskbar == null) return;
            try { taskbar.SetProgressState(hwnd, TBPF_NOPROGRESS); }
            catch (Exception) { }
        }

        [ComImport]
        [Guid("EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface ITaskbarList3
        {
            [PreserveSig] int HrInit();
            [PreserveSig] int AddTab(IntPtr hwnd);
            [PreserveSig] int DeleteTab(IntPtr hwnd);
            [PreserveSig] int ActivateTab(IntPtr hwnd);
            [PreserveSig] int SetActiveAlt(IntPtr hwnd);
            [PreserveSig] int MarkFullscreenWindow(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool fullscreen);
            [PreserveSig] int SetProgressValue(IntPtr hwnd, ulong completed, ulong total);
            [PreserveSig] int SetProgressState(IntPtr hwnd, int state);
        }

        [ComImport]
        [Guid("56FDF344-FD6D-11D0-958A-006097C9A090")]
        [ClassInterface(ClassInterfaceType.None)]
        private class TaskbarList
        {
        }
    }
}
