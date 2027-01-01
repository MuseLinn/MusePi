package com.musepi.mobile;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.res.Configuration;
import android.database.Cursor;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.webkit.WebView;
import androidx.activity.BackEventCompat;
import androidx.activity.OnBackPressedCallback;
import androidx.core.content.ContextCompat;
import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.WebViewListener;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

public class MainActivity extends BridgeActivity {
	/**
	 * Id of the branded notification channel. The web layer has to pass this as
	 * `channelId` when it schedules a notification — see ensureSessionChannel().
	 */
	private static final String SESSION_CHANNEL_ID = "musepi-session";

	/** Deep link prefix the web layer understands (see lib/capacitor.ts). */
	private static final String CONNECT_URI = "musepi://connect?link=";

	/**
	 * Upper bound on the launch screen. The document load is the intended exit
	 * signal, but a failed load must not pin the splash over the app's own
	 * error/connect screen.
	 */
	private static final long SPLASH_TIMEOUT_MS = 4000;

	/**
	 * Set once the WebView reports the document finished loading. Not
	 * `onPageCommitVisible`: keeping the splash up cancels the content view's
	 * pre-draw, and a WebView only commits a visible frame while it is being
	 * drawn — the condition would then never clear and every cold start would
	 * sit on the splash until the timeout.
	 */
	private volatile boolean pageLoaded;
	private boolean predictiveBackRegistered;
	private int backDepth;
	private Boolean syncedSystemBarLight;
	private String lastBackEdge = "left";

	private final OnBackPressedCallback predictiveBackCallback = new OnBackPressedCallback(false) {
		@Override
		public void handleOnBackStarted(BackEventCompat backEvent) {
			lastBackEdge = backEvent.getSwipeEdge() == BackEventCompat.EDGE_LEFT ? "left" : "right";
			sendBackProgress("start", backEvent.getProgress(), lastBackEdge);
		}

		@Override
		public void handleOnBackProgressed(BackEventCompat backEvent) {
			lastBackEdge = backEvent.getSwipeEdge() == BackEventCompat.EDGE_LEFT ? "left" : "right";
			sendBackProgress("progress", backEvent.getProgress(), lastBackEdge);
		}

		@Override
		public void handleOnBackCancelled() {
			sendBackProgress("cancel", 0f, lastBackEdge);
		}

		@Override
		public void handleOnBackPressed() {
			// JS listens for `commit` to clear the predictive-back preview
			// transform. Without this phase the sheet stays scaled/translated
			// after a completed gesture.
			sendBackProgress("commit", 1f, lastBackEdge);
			setEnabled(false);
			try {
				getOnBackPressedDispatcher().onBackPressed();
			} finally {
				setEnabled(backDepth > 0);
			}
		}
	};

	/** Enable in-app predictive back only while a sheet, panel, or drawer is open. */
	public void setBackDepth(int depth) {
		int normalized = Math.max(0, depth);
		runOnUiThread(() -> {
			backDepth = normalized;
			predictiveBackCallback.setEnabled(normalized > 0);
		});
	}

	/** Persist web-synced system-bar icon polarity across focus and config changes. */
	public void setSystemBarLight(boolean light) {
		runOnUiThread(() -> {
			syncedSystemBarLight = light;
			applySystemBarAppearance(light);
		});
	}

	private void sendBackProgress(String phase, float progress, String edge) {
		if (bridge == null) return;
		WebView webView = bridge.getWebView();
		if (webView == null) return;
		String js = String.format(
			Locale.ROOT,
			"window.__musepiBackProgress&&window.__musepiBackProgress('%s',%.4f,'%s')",
			phase,
			progress,
			edge);
		runOnUiThread(() -> webView.evaluateJavascript(js, null));
	}

	@Override
	public void onStart() {
		super.onStart();
		if (!predictiveBackRegistered) {
			// Register in onStart so this sits above Capacitor's App plugin callback
			// (registered during bridge creation in onCreate) and receives progress.
			getOnBackPressedDispatcher().addCallback(this, predictiveBackCallback);
			predictiveBackRegistered = true;
		}
	}

	@Override
	public void onCreate(Bundle savedInstanceState) {
		long splashDeadline = SystemClock.uptimeMillis() + SPLASH_TIMEOUT_MS;
		SplashScreen.installSplashScreen(this).setKeepOnScreenCondition(
			() -> !pageLoaded && SystemClock.uptimeMillis() < splashDeadline);
		bridgeBuilder.addWebViewListener(new WebViewListener() {
			@Override
			public void onPageLoaded(WebView webView) {
				pageLoaded = true;
			}
		});
		registerPlugin(BiometricAuthPlugin.class);
		registerPlugin(HapticsPlugin.class);
		registerPlugin(InsetsPlugin.class);
		registerPlugin(LanDiscoveryPlugin.class);
		registerPlugin(LiveActivityPlugin.class);
		registerPlugin(LocalRuntimePlugin.class);
		registerPlugin(NativeSpeechPlugin.class);
		registerPlugin(ShareTargetPlugin.class);
		// A share-sheet handoff carrying only a connect/pair link becomes an
		// ACTION_VIEW intent before the bridge reads launch data. Every other
		// ACTION_SEND payload (text, logs, URLs, subjects, images) is read
		// immediately while FLAG_GRANT_READ_URI_PERMISSION is valid and queued
		// in ShareTargetPlugin.
		Intent incoming = getIntent();
		Intent delivered = handleIncomingShare(incoming);
		if (delivered != null) setIntent(delivered);
		super.onCreate(savedInstanceState);
		ensureSessionChannel();
		registerDynamicShortcuts();
		applyEdgeToEdgeWindow();
		applySystemBarAppearance(resolveInitialLightBars());
		attachEdgeToEdgeInsets();
	}

	/**
	 * Register launcher long-press shortcuts dynamically so intents always target
	 * {@code getPackageName()} (works for both release and `.debug` builds).
	 */
	private void registerDynamicShortcuts() {
		try {
			List<ShortcutInfoCompat> shortcuts = new ArrayList<>(2);
			shortcuts.add(new ShortcutInfoCompat.Builder(this, "new_session")
				.setShortLabel(getString(R.string.shortcut_new_session_short))
				.setLongLabel(getString(R.string.shortcut_new_session_long))
				.setDisabledMessage(getString(R.string.shortcut_disabled_message))
				.setIcon(IconCompat.createWithResource(this, R.drawable.ic_shortcut_new_session))
				.setIntent(new Intent(Intent.ACTION_VIEW, Uri.parse("musepi://shortcut?action=new-session"), this, MainActivity.class))
				.build());
			shortcuts.add(new ShortcutInfoCompat.Builder(this, "scan_connect")
				.setShortLabel(getString(R.string.shortcut_scan_short))
				.setLongLabel(getString(R.string.shortcut_scan_long))
				.setDisabledMessage(getString(R.string.shortcut_disabled_message))
				.setIcon(IconCompat.createWithResource(this, R.drawable.ic_shortcut_scan))
				.setIntent(new Intent(Intent.ACTION_VIEW, Uri.parse("musepi://shortcut?action=scan-connect"), this, MainActivity.class))
				.build());
			ShortcutManagerCompat.setDynamicShortcuts(this, shortcuts);
		} catch (Exception ignored) {
			// Best-effort registration; launchers may restrict shortcut updates.
		}
	}

	/**
	 * Keep the WebView edge-to-edge without consuming window insets at the
	 * DecorView: returning CONSUMED on the DecorView blocks system-bar, cutout,
	 * and IME insets from reaching Capacitor's Keyboard plugin and WebView on
	 * Android 11-16. Zeroing padding on android.R.id.content and returning the
	 * insets intact prevents framework auto-padding while keeping IME & cutout
	 * dispatch alive.
	 */
	private void attachEdgeToEdgeInsets() {
		View decor = getWindow() != null ? getWindow().getDecorView() : null;
		if (decor != null) decor.setPadding(0, 0, 0, 0);
		View content = findViewById(android.R.id.content);
		if (content == null) return;
		ViewCompat.setOnApplyWindowInsetsListener(content, (v, insets) -> {
			v.setPadding(0, 0, 0, 0);
			float density = v.getResources().getDisplayMetrics().density;
			InsetsPlugin.onWindowInsetsApplied(insets, density);
			return insets;
		});
		ViewCompat.requestApplyInsets(content);
	}

	private void applyEdgeToEdgeWindow() {
		Window window = getWindow();
		if (window == null) return;
		WindowCompat.setDecorFitsSystemWindows(window, false);
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
			// Prevent Android 10+ from painting a translucent contrast scrim
			// over the transparent gesture/navigation bar in dark or light mode.
			window.setStatusBarContrastEnforced(false);
			window.setNavigationBarContrastEnforced(false);
		}
	}

	private boolean resolveInitialLightBars() {
		if (syncedSystemBarLight != null) return syncedSystemBarLight;
		boolean isNight = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
			== Configuration.UI_MODE_NIGHT_YES;
		return !isNight;
	}

	private void applySystemBarAppearance(boolean lightBars) {
		Window window = getWindow();
		if (window == null) return;
		WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
		if (controller == null) return;
		controller.setAppearanceLightStatusBars(lightBars);
		controller.setAppearanceLightNavigationBars(lightBars);
	}

	@Override
	public void onConfigurationChanged(Configuration newConfig) {
		super.onConfigurationChanged(newConfig);
		registerDynamicShortcuts();
		applyEdgeToEdgeWindow();
		if (syncedSystemBarLight != null) {
			applySystemBarAppearance(syncedSystemBarLight);
		} else {
			boolean isNight = (newConfig.uiMode & Configuration.UI_MODE_NIGHT_MASK)
				== Configuration.UI_MODE_NIGHT_YES;
			applySystemBarAppearance(!isNight);
		}
	}

	@Override
	public void onNewIntent(Intent intent) {
		Intent rewritten = handleIncomingShare(intent);
		Intent delivered = rewritten != null ? rewritten : intent;
		setIntent(delivered);
		super.onNewIntent(delivered);
	}

	/**
	 * Returns an ACTION_VIEW intent when an ACTION_SEND carries strictly a
	 * single collab `/r/` link or `musepi://connect`/`pair` link (with no
	 * image stream), or null after queueing general share payloads in
	 * {@link ShareTargetPlugin}.
	 */
	private Intent handleIncomingShare(Intent intent) {
		if (!isShareSend(intent)) return null;
		Intent deepLink = soleQuickConnectIntent(intent);
		if (deepLink != null) return deepLink;
		JSObject payload = buildSharePayload(intent);
		if (payload != null) {
			ShareTargetPlugin.enqueue(payload);
		}
		return null;
	}

	private static boolean isShareSend(Intent intent) {
		if (intent == null) return false;
		String action = intent.getAction();
		return Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
	}

	private boolean hasSharedStream(Intent intent) {
		List<Uri> uris = new ArrayList<>();
		collectStreamUris(intent, uris);
		return !uris.isEmpty();
	}

	@SuppressWarnings("deprecation")
	private static Uri extractStreamUri(Intent intent) {
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
			return intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
		}
		return intent.getParcelableExtra(Intent.EXTRA_STREAM);
	}

	private Intent soleQuickConnectIntent(Intent intent) {
		if (hasSharedStream(intent)) return null;
		CharSequence extra = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
		if (extra == null) return null;
		String trimmed = extra.toString().trim();
		if (trimmed.isEmpty()) return null;
		String[] tokens = trimmed.split("\\s+");
		if (tokens.length != 1) return null;
		String token = stripTrailingPunctuation(tokens[0]);
		Uri uri = Uri.parse(token);
		String scheme = uri.getScheme();
		if (scheme == null) return null;
		if ("musepi".equalsIgnoreCase(scheme)) {
			String host = uri.getHost();
			if ("connect".equalsIgnoreCase(host) || "pair".equalsIgnoreCase(host)) {
				return new Intent(Intent.ACTION_VIEW, uri);
			}
			return null;
		}
		if ("musepi-host".equalsIgnoreCase(scheme)) {
			if (uri.isHierarchical() && nonEmpty(uri.getHost())) {
				return new Intent(Intent.ACTION_VIEW, Uri.parse(CONNECT_URI + Uri.encode(token)));
			}
			return null;
		}
		if (isTransportScheme(scheme)) {
			String path = uri.getPath();
			if (path != null && path.contains("/r/")) {
				return new Intent(Intent.ACTION_VIEW, Uri.parse(CONNECT_URI + Uri.encode(token)));
			}
			if (isDirectDaemonUri(uri, scheme)) {
				return new Intent(Intent.ACTION_VIEW, Uri.parse(CONNECT_URI + Uri.encode(token)));
			}
		}
		return null;
	}

	private static boolean isDirectDaemonUri(Uri uri, String scheme) {
		if (!uri.isHierarchical()) return false;
		if (!"ws".equalsIgnoreCase(scheme) && !"wss".equalsIgnoreCase(scheme)) return false;
		if (!nonEmpty(uri.getHost())) return false;
		return nonEmpty(uri.getQueryParameter("token"));
	}

	private static boolean nonEmpty(String value) {
		return value != null && !value.trim().isEmpty();
	}

	private JSObject buildSharePayload(Intent intent) {
		String subject = readTextExtra(intent, Intent.EXTRA_SUBJECT);
		String text = readTextExtra(intent, Intent.EXTRA_TEXT);
		JSArray images = readSharedImages(intent);

		boolean hasSubject = subject != null && !subject.isEmpty();
		boolean hasText = text != null && !text.isEmpty();
		boolean hasImages = images.length() > 0;
		if (!hasSubject && !hasText && !hasImages) return null;

		JSObject payload = new JSObject();
		if (hasSubject) payload.put("subject", subject);
		if (hasText) payload.put("text", text);
		if (hasImages) payload.put("images", images);
		return payload;
	}

	private static String readTextExtra(Intent intent, String key) {
		CharSequence value = intent.getCharSequenceExtra(key);
		if (value == null) return null;
		String trimmed = value.toString().trim();
		return trimmed.isEmpty() ? null : trimmed;
	}

	@SuppressWarnings("deprecation")
	private static void collectStreamUris(Intent intent, List<Uri> uris) {
		if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
			ArrayList<Uri> extra;
			if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
				extra = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class);
			} else {
				extra = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
			}
			if (extra != null) {
				for (Uri uri : extra) {
					if (uri != null && !uris.contains(uri)) uris.add(uri);
				}
			}
		} else {
			Uri stream = extractStreamUri(intent);
			if (stream != null && !uris.contains(stream)) uris.add(stream);
		}
		ClipData clip = intent.getClipData();
		if (clip != null) {
			for (int i = 0; i < clip.getItemCount(); i++) {
				Uri itemUri = clip.getItemAt(i).getUri();
				if (itemUri != null && !uris.contains(itemUri)) {
					uris.add(itemUri);
				}
			}
		}
	}

	private JSArray readSharedImages(Intent intent) {
		JSArray out = new JSArray();
		List<Uri> uris = new ArrayList<>();
		collectStreamUris(intent, uris);
		if (uris.isEmpty()) return out;
		ContentResolver resolver = getContentResolver();
		String intentMime = intent.getType();
		for (Uri uri : uris) {
			String mime = resolver.getType(uri);
			if (mime == null || mime.isEmpty()) mime = intentMime;
			if (mime == null || !mime.startsWith("image/")) continue;
			byte[] bytes = readUriBytesBounded(resolver, uri, ShareTargetPlugin.MAX_IMAGE_BYTES);
			if (bytes == null || bytes.length == 0) continue;
			JSObject image = new JSObject();
			image.put("name", resolveDisplayName(resolver, uri, mime));
			image.put("mimeType", mime);
			image.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
			out.put(image);
		}
		return out;
	}

	private static byte[] readUriBytesBounded(ContentResolver resolver, Uri uri, int maxBytes) {
		try (InputStream input = resolver.openInputStream(uri)) {
			if (input == null) return null;
			ByteArrayOutputStream buffer = new ByteArrayOutputStream();
			byte[] chunk = new byte[16 * 1024];
			int total = 0;
			int read;
			while ((read = input.read(chunk)) != -1) {
				total += read;
				if (total > maxBytes) return null;
				buffer.write(chunk, 0, read);
			}
			return buffer.toByteArray();
		} catch (Exception ignored) {
			return null;
		}
	}

	private static String resolveDisplayName(ContentResolver resolver, Uri uri, String mimeType) {
		try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
			if (cursor != null && cursor.moveToFirst()) {
				int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
				if (idx >= 0) {
					String name = cursor.getString(idx);
					if (name != null && !name.trim().isEmpty()) return name.trim();
				}
			}
		} catch (Exception ignored) {
			// Fall back to MIME-derived filename below.
		}
		int slash = mimeType.indexOf('/');
		String ext = slash >= 0 ? mimeType.substring(slash + 1).replaceAll("[^a-zA-Z0-9]", "") : "img";
		if (ext.isEmpty()) ext = "img";
		return "shared-image." + ext;
	}

	private static boolean isTransportScheme(String scheme) {
		return "ws".equalsIgnoreCase(scheme)
			|| "wss".equalsIgnoreCase(scheme)
			|| "http".equalsIgnoreCase(scheme)
			|| "https".equalsIgnoreCase(scheme);
	}

	/** Drop `).,;:!?` quotes and CJK brackets a sentence puts after a link. */
	private static String stripTrailingPunctuation(String token) {
		int end = token.length();
		while (end > 0) {
			char last = token.charAt(end - 1);
			if (last == '.' || last == ',' || last == ';' || last == ':' || last == '!' || last == '?'
				|| last == ')' || last == ']' || last == '}' || last == '"' || last == '\''
				|| last == '\u3002' || last == '\uFF0C' || last == '\uFF09' || last == '\u300D'
				|| last == '\u300F' || last == '\u300B' || last == '\uFF1F' || last == '\uFF01') {
				end--;
				continue;
			}
			break;
		}
		return token.substring(0, end);
	}

	private void ensureSessionChannel() {
		if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
		NotificationManager manager = getSystemService(NotificationManager.class);
		if (manager == null) return;
		NotificationChannel channel = new NotificationChannel(
			SESSION_CHANNEL_ID,
			getString(R.string.notification_channel_session_name),
			NotificationManager.IMPORTANCE_HIGH);
		channel.setDescription(getString(R.string.notification_channel_session_description));
		channel.enableVibration(true);
		channel.enableLights(true);
		channel.setLightColor(ContextCompat.getColor(this, R.color.colorPrimary));
		channel.setSound(Settings.System.DEFAULT_NOTIFICATION_URI, new AudioAttributes.Builder()
			.setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
			.setUsage(AudioAttributes.USAGE_NOTIFICATION)
			.build());
		manager.createNotificationChannel(channel);
	}

	@Override
	public void onWindowFocusChanged(boolean hasFocus) {
		super.onWindowFocusChanged(hasFocus);
		if (hasFocus) {
			applyEdgeToEdgeWindow();
			if (syncedSystemBarLight != null) {
				applySystemBarAppearance(syncedSystemBarLight);
			} else {
				Window window = getWindow();
				if (window != null) {
					WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
					if (controller != null) {
						controller.setAppearanceLightNavigationBars(controller.isAppearanceLightStatusBars());
					}
				}
			}
		}
	}
}
