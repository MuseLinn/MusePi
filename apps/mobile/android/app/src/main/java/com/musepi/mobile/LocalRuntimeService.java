package com.musepi.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.system.Os;
import android.system.OsConstants;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Foreground service supervising the single built-in PRoot Linux process.
 *
 * Uses Android's legacy-extracted native library directory ({@code libproot.so} +
 * {@code libproot-loader.so}) so execution remains W^X compliant on Android 10–16
 * ({@code targetSdk 36}).
 */
public class LocalRuntimeService extends Service {
	public static final String ACTION_START = "com.musepi.mobile.action.START_LOCAL_RUNTIME";
	public static final String ACTION_STOP = "com.musepi.mobile.action.STOP_LOCAL_RUNTIME";

	public static final String EXTRA_ROOTFS_DIR = "rootfsDir";
	public static final String EXTRA_WORKSPACE_DIR = "workspaceDir";
	public static final String EXTRA_PORT = "port";
	public static final String EXTRA_MIRROR_REGION = "mirrorRegion";

	public static final String CHANNEL_ID = "musepi_local_runtime";
	public static final int NOTIFICATION_ID = 4107;
	public static final int DEFAULT_PORT = 3113;
	public static final int MAX_LOG_LINES = 200;
	private static final long STOP_GRACE_MS = 1500L;

	public interface RuntimeEventListener {
		void onLog(String line, long timestampMs);
		void onStateChanged(boolean running, long pid, int port, String message);
	}

	public static final class ExecResult {
		public final int exitCode;
		public final String stdout;
		public final String stderr;
		public final String output;
		public final boolean timedOut;

		ExecResult(int exitCode, String stdout, String stderr, boolean timedOut) {
			this.exitCode = exitCode;
			this.stdout = stdout;
			this.stderr = stderr;
			this.timedOut = timedOut;
			StringBuilder combined = new StringBuilder();
			if (stdout != null && !stdout.isEmpty()) {
				combined.append(stdout);
			}
			if (stderr != null && !stderr.isEmpty()) {
				if (combined.length() > 0 && combined.charAt(combined.length() - 1) != '\n') {
					combined.append('\n');
				}
				combined.append(stderr);
			}
			this.output = combined.toString();
		}
	}

	private static final Object LOG_LOCK = new Object();
	private static final Deque<String> LOG_RING = new ArrayDeque<>(MAX_LOG_LINES);
	private static final AtomicReference<RuntimeEventListener> LISTENER = new AtomicReference<>(null);
	private static final AtomicReference<LocalRuntimeService> ACTIVE_INSTANCE = new AtomicReference<>(null);
	private static final AtomicBoolean RUNNING = new AtomicBoolean(false);
	private static final AtomicLong ACTIVE_PID = new AtomicLong(-1L);
	private static final AtomicInteger ACTIVE_PORT = new AtomicInteger(0);
	private static final AtomicReference<File> ACTIVE_ROOTFS_DIR = new AtomicReference<>(null);

	private final Object processLock = new Object();
	private Process childProcess;
	private Thread supervisorThread;
	private Thread logReaderThread;
	private PowerManager.WakeLock wakeLock;
	private final AtomicBoolean stopRequested = new AtomicBoolean(false);

	public static void setEventListener(RuntimeEventListener listener) {
		LISTENER.set(listener);
	}

	public static boolean isRunning() {
		return RUNNING.get();
	}

	public static long getActivePid() {
		long pid = ACTIVE_PID.get();
		return pid > 0L ? pid : -1L;
	}

	public static int getActivePort() {
		int port = ACTIVE_PORT.get();
		return port > 0 ? port : 0;
	}

	public static List<String> getLogs(int limit) {
		int effective = Math.max(1, Math.min(MAX_LOG_LINES, limit));
		synchronized (LOG_LOCK) {
			List<String> all = new ArrayList<>(LOG_RING);
			if (all.size() <= effective) {
				return all;
			}
			return new ArrayList<>(all.subList(all.size() - effective, all.size()));
		}
	}

	public static void appendLog(String line) {
		if (line == null) return;
		synchronized (LOG_LOCK) {
			while (LOG_RING.size() >= MAX_LOG_LINES) {
				LOG_RING.removeFirst();
			}
			LOG_RING.addLast(line);
		}
		RuntimeEventListener listener = LISTENER.get();
		if (listener != null) {
			listener.onLog(line, System.currentTimeMillis());
		}
	}

	public static void clearLogs() {
		synchronized (LOG_LOCK) {
			LOG_RING.clear();
		}
	}

	public static void stopActiveInstance(Context context) {
		long trackedPid = getActivePid();
		File trackedRootfs = ACTIVE_ROOTFS_DIR.get();
		LocalRuntimeService active = ACTIVE_INSTANCE.get();
		Log.i("MusePiLocalRuntime", "stopActiveInstance: active=" + (active != null) + " trackedPid=" + trackedPid);
		if (active != null) {
			active.stopRuntime();
		} else {
			RUNNING.set(false);
			ACTIVE_PID.set(-1L);
			ACTIVE_PORT.set(0);
			ACTIVE_ROOTFS_DIR.set(null);
			killGuestPidFile(trackedRootfs, false);
			if (context != null) {
				context.stopService(new Intent(context, LocalRuntimeService.class));
			}
		}
		// Guarantee the tracked PRoot PID and its guest node child are gone even if the
		// service reference was detached across an activity/WebView lifecycle event.
		long guestPid = readGuestPidFile(trackedRootfs);
		if (guestPid > 0L && isPidAlive(guestPid)) {
			signalPidAndWait(guestPid, OsConstants.SIGTERM, 800L);
			if (isPidAlive(guestPid)) {
				signalPidAndWait(guestPid, OsConstants.SIGKILL, 500L);
			}
		}
		if (trackedPid > 0L && trackedPid <= Integer.MAX_VALUE && isPidAlive(trackedPid)) {
			Log.i("MusePiLocalRuntime", "stopActiveInstance: fallback signaling pid=" + trackedPid);
			signalPidAndWait(trackedPid, OsConstants.SIGQUIT, STOP_GRACE_MS);
			if (isPidAlive(trackedPid)) {
				signalPidAndWait(trackedPid, OsConstants.SIGKILL, 500L);
			}
		}
		deleteGuestPidFile(trackedRootfs);
	}

	private static long readGuestPidFile(File rootfsDir) {
		if (rootfsDir == null) return -1L;
		File pidFile = new File(rootfsDir, "tmp/musepi-local-runtime.pid");
		if (!pidFile.isFile()) return -1L;
		try (BufferedReader reader = new BufferedReader(new InputStreamReader(new java.io.FileInputStream(pidFile), StandardCharsets.UTF_8))) {
			String line = reader.readLine();
			if (line == null) return -1L;
			long parsed = Long.parseLong(line.trim());
			return parsed > 0L && parsed <= Integer.MAX_VALUE ? parsed : -1L;
		} catch (Exception ignored) {
			return -1L;
		}
	}

	private static void deleteGuestPidFile(File rootfsDir) {
		if (rootfsDir == null) return;
		File pidFile = new File(rootfsDir, "tmp/musepi-local-runtime.pid");
		if (pidFile.exists()) {
			//noinspection ResultOfMethodCallIgnored
			pidFile.delete();
		}
	}

	private static void killGuestPidFile(File rootfsDir, boolean forceOnly) {
		long guestPid = readGuestPidFile(rootfsDir);
		if (guestPid > 0L && isPidAlive(guestPid)) {
			Log.i("MusePiLocalRuntime", "killGuestPidFile: signaling guest pid=" + guestPid + " forceOnly=" + forceOnly);
			if (!forceOnly) {
				signalPidAndWait(guestPid, OsConstants.SIGTERM, 900L);
			}
			if (isPidAlive(guestPid)) {
				signalPidAndWait(guestPid, OsConstants.SIGKILL, 500L);
			}
		}
		deleteGuestPidFile(rootfsDir);
	}

	private static boolean isPidAlive(long pid) {
		if (pid <= 0L) return false;
		return new File("/proc/" + pid).exists();
	}

	private static void signalPidAndWait(long pid, int signal, long waitMs) {
		try {
			Os.kill((int) pid, signal);
		} catch (Exception e) {
			Log.w("MusePiLocalRuntime", "Os.kill(" + pid + ", " + signal + ") failed: " + e.getMessage());
			return;
		}
		long deadline = System.currentTimeMillis() + waitMs;
		while (System.currentTimeMillis() < deadline) {
			if (!isPidAlive(pid)) return;
			try {
				Thread.sleep(50L);
			} catch (InterruptedException ignored) {
				Thread.currentThread().interrupt();
				return;
			}
		}
	}

	public static boolean areProotBinariesPresent(Context context) {
		if (context == null) return false;
		String nativeLibDir = context.getApplicationInfo().nativeLibraryDir;
		if (nativeLibDir == null || nativeLibDir.isEmpty()) return false;
		File proot = new File(nativeLibDir, "libproot.so");
		File loader = new File(nativeLibDir, "libproot-loader.so");
		return proot.isFile() && loader.isFile();
	}

	/**
	 * Execute a short bounded command inside the PRoot Linux rootfs.
	 */
	public static ExecResult execCommand(
		Context context,
		File rootfsDir,
		File workspaceDir,
		String command,
		long timeoutMs
	) {
		if (!areProotBinariesPresent(context)) {
			return new ExecResult(-1, "", "PRoot binaries not bundled in nativeLibraryDir", false);
		}
		File canonicalRootfs = canonicalizeFile(rootfsDir);
		if (canonicalRootfs == null || !hasShellBinary(canonicalRootfs)) {
			return new ExecResult(-1, "", "Linux rootfs is not extracted", false);
		}
		File canonicalWorkspace = canonicalizeFile(workspaceDir);
		if (canonicalWorkspace != null && !canonicalWorkspace.exists()) {
			//noinspection ResultOfMethodCallIgnored
			canonicalWorkspace.mkdirs();
		}
		ensureL2sDir(canonicalRootfs);
		File prootTmpDir = canonicalizeFile(new File(context.getCacheDir(), "proot-tmp"));
		if (!prootTmpDir.exists()) {
			//noinspection ResultOfMethodCallIgnored
			prootTmpDir.mkdirs();
		}

		long effectiveTimeout = Math.max(500L, Math.min(120_000L, timeoutMs));
		String nativeLibDir = context.getApplicationInfo().nativeLibraryDir;
		File prootBin = new File(nativeLibDir, "libproot.so");
		File loaderBin = new File(nativeLibDir, "libproot-loader.so");

		List<String> args = buildProotArgs(
			prootBin,
			canonicalRootfs,
			canonicalWorkspace,
			Arrays.asList("/bin/sh", "-c", command)
		);
		ProcessBuilder pb = new ProcessBuilder(args);
		configureProotEnv(pb.environment(), loaderBin, prootTmpDir, canonicalRootfs);

		Process process = null;
		ExecutorService ioPool = Executors.newFixedThreadPool(3);
		try {
			process = pb.start();
			final Process proc = process;
			Future<String> stdoutFuture = ioPool.submit(new StreamReaderTask(proc.getInputStream()));
			Future<String> stderrFuture = ioPool.submit(new StreamReaderTask(proc.getErrorStream()));
			Future<Integer> exitFuture = ioPool.submit(new Callable<Integer>() {
				@Override
				public Integer call() throws Exception {
					return proc.waitFor();
				}
			});

			boolean timedOut = false;
			int exitCode;
			try {
				exitCode = exitFuture.get(effectiveTimeout, TimeUnit.MILLISECONDS);
			} catch (TimeoutException e) {
				timedOut = true;
				destroyProcessCleanly(proc);
				exitCode = -1;
			}

			String stdout = getFutureQuietly(stdoutFuture, 1500L);
			String stderr = getFutureQuietly(stderrFuture, 1500L);
			return new ExecResult(exitCode, stdout, stderr, timedOut);
		} catch (Exception e) {
			if (process != null) {
				destroyProcessCleanly(process);
			}
			String msg = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
			return new ExecResult(-1, "", msg, false);
		} finally {
			ioPool.shutdownNow();
		}
	}

	private static final class StreamReaderTask implements Callable<String> {
		private final InputStream stream;

		StreamReaderTask(InputStream stream) {
			this.stream = stream;
		}

		@Override
		public String call() {
			StringBuilder sb = new StringBuilder();
			try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
				String line;
				while ((line = reader.readLine()) != null) {
					if (sb.length() < 64 * 1024) {
						if (sb.length() > 0) sb.append('\n');
						sb.append(line);
					}
				}
			} catch (Exception ignored) {
			}
			return sb.toString();
		}
	}

	private static String getFutureQuietly(Future<String> future, long timeoutMs) {
		try {
			return future.get(timeoutMs, TimeUnit.MILLISECONDS);
		} catch (Exception ignored) {
			return "";
		}
	}

	@Override
	public void onCreate() {
		super.onCreate();
		ACTIVE_INSTANCE.set(this);
		ensureNotificationChannel();
	}

	@Override
	public int onStartCommand(Intent intent, int flags, int startId) {
		if (intent == null) {
			stopSelf();
			return START_NOT_STICKY;
		}
		String action = intent.getAction();
		if (ACTION_STOP.equals(action)) {
			stopRuntime();
			return START_NOT_STICKY;
		}

		String rootfsPath = intent.getStringExtra(EXTRA_ROOTFS_DIR);
		String workspacePath = intent.getStringExtra(EXTRA_WORKSPACE_DIR);
		int port = intent.getIntExtra(EXTRA_PORT, DEFAULT_PORT);
		String mirrorRegion = intent.getStringExtra(EXTRA_MIRROR_REGION);
		if (mirrorRegion == null) mirrorRegion = "";

		Notification notification = buildNotification(port);
		startForegroundCompat(notification);

		if (rootfsPath == null || rootfsPath.isEmpty()) {
			appendLog("[error] Missing rootfsDir parameter");
			notifyState(false, -1L, 0, "missing_rootfs");
			stopRuntime();
			return START_NOT_STICKY;
		}

		startProotProcess(
			new File(rootfsPath),
			workspacePath != null && !workspacePath.isEmpty() ? new File(workspacePath) : new File(getFilesDir(), "linux-runtime/workspace"),
			port,
			mirrorRegion
		);
		return START_NOT_STICKY;
	}

	private void startForegroundCompat(Notification notification) {
		try {
			if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
				startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
			} else {
				startForeground(NOTIFICATION_ID, notification);
			}
		} catch (Exception e) {
			appendLog("[warn] startForeground failed: " + e.getMessage());
		}
	}

	private void startProotProcess(final File rootfsDir, final File workspaceDir, final int port, final String mirrorRegion) {
		synchronized (processLock) {
			if (childProcess != null && isProcessAlive(childProcess)) {
				appendLog("[info] PRoot runtime already running on port " + ACTIVE_PORT.get());
				notifyState(true, getActivePid(), ACTIVE_PORT.get(), "already_running");
				return;
			}
			stopRequested.set(false);
		}

		if (!areProotBinariesPresent(this)) {
			appendLog("[error] PRoot binaries missing from nativeLibraryDir");
			notifyState(false, -1L, 0, "proot_not_bundled");
			stopRuntime();
			return;
		}

		final File canonicalRootfs = canonicalizeFile(rootfsDir);
		final File canonicalWorkspace = canonicalizeFile(workspaceDir);
		if (!canonicalWorkspace.exists()) {
			//noinspection ResultOfMethodCallIgnored
			canonicalWorkspace.mkdirs();
		}
		ensureL2sDir(canonicalRootfs);
		final File prootTmpDir = canonicalizeFile(new File(getCacheDir(), "proot-tmp"));
		if (!prootTmpDir.exists()) {
			//noinspection ResultOfMethodCallIgnored
			prootTmpDir.mkdirs();
		}

		String nativeLibDir = getApplicationInfo().nativeLibraryDir;
		File prootBin = new File(nativeLibDir, "libproot.so");
		File loaderBin = new File(nativeLibDir, "libproot-loader.so");

		List<String> args = buildProotArgs(
			prootBin,
			canonicalRootfs,
			canonicalWorkspace,
			Arrays.asList("/bin/sh", "/usr/local/bin/musepi-local-start.sh", String.valueOf(port), mirrorRegion)
		);
		ProcessBuilder pb = new ProcessBuilder(args);
		pb.redirectErrorStream(true);
		configureProotEnv(pb.environment(), loaderBin, prootTmpDir, canonicalRootfs);

		try {
			acquireWakeLock();
			appendLog("[runtime] Starting PRoot Linux container on 127.0.0.1:" + port);
			final Process proc = pb.start();
			final long pid = extractProcessPid(proc);

			synchronized (processLock) {
				childProcess = proc;
			}
			RUNNING.set(true);
			ACTIVE_PID.set(pid);
			ACTIVE_PORT.set(port);
			ACTIVE_ROOTFS_DIR.set(canonicalRootfs);
			notifyState(true, pid, port, "started");

			logReaderThread = new Thread(new Runnable() {
				@Override
				public void run() {
					try (BufferedReader reader = new BufferedReader(new InputStreamReader(proc.getInputStream(), StandardCharsets.UTF_8))) {
						String line;
						while ((line = reader.readLine()) != null) {
							appendLog(line);
						}
					} catch (Exception ignored) {
					}
				}
			}, "musepi-proot-log-reader");
			logReaderThread.setDaemon(true);
			logReaderThread.start();

			supervisorThread = new Thread(new Runnable() {
				@Override
				public void run() {
					int exitCode = -1;
					try {
						exitCode = proc.waitFor();
					} catch (InterruptedException ignored) {
						Thread.currentThread().interrupt();
					} finally {
						synchronized (processLock) {
							if (childProcess == proc) {
								childProcess = null;
							}
						}
						RUNNING.set(false);
						ACTIVE_PID.set(-1L);
						ACTIVE_PORT.set(0);
						releaseWakeLock();
						String reason = stopRequested.get() ? "stopped" : ("exited:" + exitCode);
						appendLog("[runtime] PRoot exited (code=" + exitCode + ")");
						notifyState(false, -1L, 0, reason);
						if (!stopRequested.get()) {
							removeForegroundAndStopSelf();
						}
					}
				}
			}, "musepi-proot-supervisor");
			supervisorThread.setDaemon(true);
			supervisorThread.start();
		} catch (Exception e) {
			releaseWakeLock();
			RUNNING.set(false);
			ACTIVE_PID.set(-1L);
			ACTIVE_PORT.set(0);
			String msg = e.getMessage() != null ? e.getMessage() : "spawn_failed";
			appendLog("[error] Failed to start PRoot: " + msg);
			notifyState(false, -1L, 0, msg);
			stopRuntime();
		}
	}

	public void stopRuntime() {
		stopRequested.set(true);
		Process proc;
		synchronized (processLock) {
			proc = childProcess;
			childProcess = null;
		}
		if (proc != null) {
			appendLog("[runtime] Stopping PRoot container...");
			destroyProcessCleanly(proc, ACTIVE_ROOTFS_DIR.get());
		} else {
			Log.w("MusePiLocalRuntime", "stopRuntime: childProcess already null");
			killGuestPidFile(ACTIVE_ROOTFS_DIR.get(), false);
		}
		RUNNING.set(false);
		ACTIVE_PID.set(-1L);
		ACTIVE_PORT.set(0);
		ACTIVE_ROOTFS_DIR.set(null);
		releaseWakeLock();
		notifyState(false, -1L, 0, "stopped");
		removeForegroundAndStopSelf();
	}

	private void removeForegroundAndStopSelf() {
		try {
			if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
				stopForeground(STOP_FOREGROUND_REMOVE);
			} else {
				stopForeground(true);
			}
		} catch (Exception ignored) {
		}
		stopSelf();
	}

	private static File canonicalizeFile(File file) {
		if (file == null) return null;
		try {
			return file.getCanonicalFile();
		} catch (Exception ignored) {
			return file.getAbsoluteFile();
		}
	}

	private static boolean hasShellBinary(File rootfsDir) {
		if (rootfsDir == null || !rootfsDir.isDirectory()) return false;
		File binSh = new File(rootfsDir, "bin/sh");
		if (binSh.exists() || TarGzExtractor.isSymlink(binSh)) return true;
		File usrBinSh = new File(rootfsDir, "usr/bin/sh");
		return usrBinSh.exists() || TarGzExtractor.isSymlink(usrBinSh);
	}

	private static void ensureL2sDir(File rootfsDir) {
		if (rootfsDir == null) return;
		File l2sDir = new File(rootfsDir, "root/.l2s");
		if (!l2sDir.exists()) {
			//noinspection ResultOfMethodCallIgnored
			l2sDir.mkdirs();
		}
	}

	private static List<String> buildProotArgs(
		File prootBin,
		File rootfsDir,
		File workspaceDir,
		List<String> guestCommand
	) {
		List<String> cmd = new ArrayList<>();
		cmd.add(prootBin.getAbsolutePath());
		cmd.add("--kill-on-exit");
		cmd.add("--link2symlink");
		cmd.add("--sysvipc");
		cmd.add("-L");
		cmd.add("-0");
		cmd.add("--rootfs=" + rootfsDir.getAbsolutePath());
		cmd.add("--cwd=/root");
		cmd.add("-b");
		cmd.add("/dev");
		cmd.add("-b");
		cmd.add("/dev/urandom:/dev/random");
		cmd.add("-b");
		cmd.add("/proc");
		cmd.add("-b");
		cmd.add("/proc/self/fd:/dev/fd");
		cmd.add("-b");
		cmd.add("/proc/self/fd/0:/dev/stdin");
		cmd.add("-b");
		cmd.add("/proc/self/fd/1:/dev/stdout");
		cmd.add("-b");
		cmd.add("/proc/self/fd/2:/dev/stderr");
		cmd.add("-b");
		cmd.add("/sys");
		cmd.add("-b");
		cmd.add("/system");
		cmd.add("-b");
		cmd.add("/apex");
		if (workspaceDir != null) {
			cmd.add("-b");
			cmd.add(workspaceDir.getAbsolutePath() + ":/workspace");
		}
		cmd.addAll(guestCommand);
		return cmd;
	}

	private static void configureProotEnv(
		Map<String, String> env,
		File loaderBin,
		File prootTmpDir,
		File rootfsDir
	) {
		env.clear();
		env.put("PROOT_LOADER", loaderBin.getAbsolutePath());
		env.put("PROOT_TMP_DIR", prootTmpDir.getAbsolutePath());
		env.put("PROOT_L2S_DIR", new File(rootfsDir, "root/.l2s").getAbsolutePath());
		env.put("UV_USE_IO_URING", "0");
		env.put("NODE_OPTIONS", "--dns-result-order=ipv4first");
		env.put("HOME", "/root");
		env.put("USER", "root");
		env.put("LOGNAME", "root");
		env.put("TMPDIR", "/tmp");
		env.put("DEBIAN_FRONTEND", "noninteractive");
		env.put("PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin");
		env.put("TERM", "xterm-256color");
		env.put("LANG", "C.UTF-8");
	}

	private static void destroyProcessCleanly(Process proc) {
		destroyProcessCleanly(proc, ACTIVE_ROOTFS_DIR.get());
	}

	private static void destroyProcessCleanly(Process proc, File rootfsDir) {
		if (proc == null) return;
		// First ask the guest supervisor (recorded before `exec node`) to exit
		// gracefully via SIGTERM so PRoot exits cleanly with code=0 and no orphans.
		killGuestPidFile(rootfsDir, false);
		long pid = extractProcessPid(proc);
		Log.i("MusePiLocalRuntime", "destroyProcessCleanly: pid=" + pid);
		if (pid > 0L && pid <= Integer.MAX_VALUE && (isProcessAlive(proc) || isPidAlive(pid))) {
			signalPidAndWait(pid, OsConstants.SIGQUIT, STOP_GRACE_MS);
			if (!isProcessAlive(proc) && !isPidAlive(pid)) {
				return;
			}
			Log.w("MusePiLocalRuntime", "destroyProcessCleanly: escalating to SIGKILL pid=" + pid);
			signalPidAndWait(pid, OsConstants.SIGKILL, 500L);
		}
		if (isProcessAlive(proc)) {
			try {
				proc.destroyForcibly();
			} catch (Exception ignored) {
			}
		}
	}

	private static boolean isProcessAlive(Process proc) {
		try {
			proc.exitValue();
			return false;
		} catch (IllegalThreadStateException running) {
			return true;
		}
	}

	private static long extractProcessPid(Process proc) {
		if (proc == null) return -1L;
		try {
			Method pidMethod = Process.class.getMethod("pid");
			Object result = pidMethod.invoke(proc);
			if (result instanceof Number) {
				return ((Number) result).longValue();
			}
		} catch (Exception ignored) {
		}
		try {
			Field pidField = proc.getClass().getDeclaredField("pid");
			pidField.setAccessible(true);
			Object result = pidField.get(proc);
			if (result instanceof Number) {
				return ((Number) result).longValue();
			}
		} catch (Exception ignored) {
		}
		return -1L;
	}

	private void ensureNotificationChannel() {
		if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
		NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
		if (nm == null) return;
		NotificationChannel channel = new NotificationChannel(
			CHANNEL_ID,
			getString(R.string.notification_channel_runtime_name),
			NotificationManager.IMPORTANCE_LOW
		);
		channel.setDescription(getString(R.string.notification_channel_runtime_description));
		channel.setSound(null, null);
		channel.enableVibration(false);
		channel.setShowBadge(false);
		nm.createNotificationChannel(channel);
	}

	private Notification buildNotification(int port) {
		Intent launchIntent = new Intent(this, MainActivity.class);
		launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
		int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
			pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
		}
		PendingIntent contentIntent = PendingIntent.getActivity(this, 0, launchIntent, pendingFlags);

		return new NotificationCompat.Builder(this, CHANNEL_ID)
			.setContentTitle(getString(R.string.notification_runtime_title))
			.setContentText(getString(R.string.notification_runtime_text, port))
			.setSmallIcon(android.R.drawable.stat_notify_sync_noanim)
			.setOngoing(true)
			.setSilent(true)
			.setPriority(NotificationCompat.PRIORITY_LOW)
			.setCategory(NotificationCompat.CATEGORY_SERVICE)
			.setContentIntent(contentIntent)
			.build();
	}

	private void acquireWakeLock() {
		try {
			if (wakeLock != null && wakeLock.isHeld()) return;
			PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
			if (pm == null) return;
			wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "musepi:local-runtime");
			wakeLock.setReferenceCounted(false);
			wakeLock.acquire(60 * 60 * 1000L);
		} catch (Exception ignored) {
		}
	}

	private void releaseWakeLock() {
		try {
			if (wakeLock != null && wakeLock.isHeld()) {
				wakeLock.release();
			}
		} catch (Exception ignored) {
		}
	}

	private static void notifyState(boolean running, long pid, int port, String message) {
		RuntimeEventListener listener = LISTENER.get();
		if (listener != null) {
			listener.onStateChanged(running, pid, port, message);
		}
	}

	@Override
	public void onDestroy() {
		ACTIVE_INSTANCE.compareAndSet(this, null);
		if (RUNNING.get()) {
			stopRequested.set(true);
			Process proc;
			synchronized (processLock) {
				proc = childProcess;
				childProcess = null;
			}
			destroyProcessCleanly(proc);
			RUNNING.set(false);
			ACTIVE_PID.set(-1L);
			ACTIVE_PORT.set(0);
			notifyState(false, -1L, 0, "destroyed");
		}
		releaseWakeLock();
		super.onDestroy();
	}

	@Override
	public IBinder onBind(Intent intent) {
		return null;
	}
}
