package com.musepi.mobile;

import android.app.Activity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Exposes the real system-bar insets (status bar top, navigation bar bottom,
 * cutout sides, IME bottom) and native shell controls to the web layer.
 * Android WebView does not surface safe-area insets via env(safe-area-inset-*)
 * even in edge-to-edge mode, so {@link MainActivity} forwards every non-null
 * {@link WindowInsetsCompat} update here to avoid cold-start zeros and push
 * changes via the {@code insetsChanged} listener. Values are returned in dp.
 *
 * Types come from WindowInsetsCompat, not WindowInsets.Type: the platform
 * class only exists from API 30 while minSdk is 24, and a missing class is an
 * Error that the bridge's `catch (Exception)` never sees — every call on
 * Android 7–10 would have taken the WebView down. androidx back-fills the same
 * type masks from the system-window insets on those releases.
 */
@CapacitorPlugin(name = "Insets")
public class InsetsPlugin extends Plugin {
	private static final String EVENT_INSETS_CHANGED = "insetsChanged";

	private static final class InsetsPx {
		final int top;
		final int bottom;
		final int left;
		final int right;
		final int ime;

		InsetsPx(int top, int bottom, int left, int right, int ime) {
			this.top = top;
			this.bottom = bottom;
			this.left = left;
			this.right = right;
			this.ime = ime;
		}
	}

	private static final class InsetsDp {
		final int top;
		final int bottom;
		final int left;
		final int right;
		final int ime;

		InsetsDp(int top, int bottom, int left, int right, int ime) {
			this.top = top;
			this.bottom = bottom;
			this.left = left;
			this.right = right;
			this.ime = ime;
		}

		boolean sameAs(InsetsDp other) {
			return other != null
				&& top == other.top
				&& bottom == other.bottom
				&& left == other.left
				&& right == other.right
				&& ime == other.ime;
		}

		JSObject toJSObject() {
			JSObject ret = new JSObject();
			ret.put("top", top);
			ret.put("bottom", bottom);
			ret.put("left", left);
			ret.put("right", right);
			ret.put("ime", ime);
			return ret;
		}
	}

	private static volatile InsetsPx cachedPx;
	private static volatile InsetsPlugin activeInstance;
	private InsetsDp lastEmittedDp;

	@Override
	public void load() {
		super.load();
		activeInstance = this;
		Activity activity = getActivity();
		if (cachedPx == null && activity != null && activity.getWindow() != null) {
			WindowInsetsCompat root = ViewCompat.getRootWindowInsets(activity.getWindow().getDecorView());
			if (root != null) {
				cachedPx = extractPx(root);
			}
		}
	}

	@Override
	protected void handleOnDestroy() {
		if (activeInstance == this) activeInstance = null;
		super.handleOnDestroy();
	}

	/**
	 * Cache the latest non-null window insets dispatched to {@link MainActivity}
	 * and notify JS listeners when the rounded dp values change.
	 */
	static void onWindowInsetsApplied(WindowInsetsCompat insets, float rawDensity) {
		if (insets == null) return;
		InsetsPx next = extractPx(insets);
		cachedPx = next;
		InsetsPlugin instance = activeInstance;
		if (instance != null) {
			instance.emitIfChanged(next, rawDensity);
		}
	}

	private static InsetsPx extractPx(WindowInsetsCompat compat) {
		Insets bars = compat.getInsets(WindowInsetsCompat.Type.systemBars());
		// A punch-hole or display cutout can exceed system bars on any edge
		// (deep portrait notches on top, landscape camera cutouts on the sides).
		Insets cutout = compat.getInsets(WindowInsetsCompat.Type.displayCutout());
		Insets imeInsets = compat.getInsets(WindowInsetsCompat.Type.ime());
		return new InsetsPx(
			Math.max(bars.top, cutout.top),
			Math.max(bars.bottom, cutout.bottom),
			Math.max(bars.left, cutout.left),
			Math.max(bars.right, cutout.right),
			Math.max(0, imeInsets.bottom)
		);
	}

	private static InsetsDp toDp(InsetsPx px, float rawDensity) {
		float density = rawDensity > 0f ? rawDensity : 1f;
		return new InsetsDp(
			Math.round(px.top / density),
			Math.round(px.bottom / density),
			Math.round(px.left / density),
			Math.round(px.right / density),
			Math.round(px.ime / density)
		);
	}

	private synchronized void emitIfChanged(InsetsPx px, float rawDensity) {
		InsetsDp nextDp = toDp(px, rawDensity);
		if (nextDp.sameAs(lastEmittedDp)) return;
		lastEmittedDp = nextDp;
		notifyListeners(EVENT_INSETS_CHANGED, nextDp.toJSObject());
	}

	@PluginMethod
	public void getSystemBars(PluginCall call) {
		try {
			Activity activity = getActivity();
			if (activity != null && activity.getWindow() != null) {
				InsetsPx snapshot = cachedPx;
				if (snapshot == null) {
					WindowInsetsCompat root = ViewCompat.getRootWindowInsets(activity.getWindow().getDecorView());
					if (root != null) {
						snapshot = extractPx(root);
						cachedPx = snapshot;
					}
				}
				float rawDensity = activity.getResources().getDisplayMetrics().density;
				InsetsDp dp = snapshot != null ? toDp(snapshot, rawDensity) : new InsetsDp(0, 0, 0, 0, 0);
				call.resolve(dp.toJSObject());
				return;
			}
		} catch (Exception ignored) {
			// Fall back to zero insets below.
		}
		call.resolve(new InsetsDp(0, 0, 0, 0, 0).toJSObject());
	}

	/** Mirror the web back-layer stack depth into {@link MainActivity} predictive back. */
	@PluginMethod
	public void setBackDepth(PluginCall call) {
		int depth = Math.max(0, call.getInt("depth", 0));
		Activity activity = getActivity();
		if (activity instanceof MainActivity) {
			((MainActivity) activity).setBackDepth(depth);
		}
		call.resolve();
	}

	/** Persist web-selected light/dark system-bar icon polarity across focus changes. */
	@PluginMethod
	public void setSystemBarLight(PluginCall call) {
		Boolean light = call.getBoolean("light");
		if (light == null) {
			call.reject("light_required");
			return;
		}
		Activity activity = getActivity();
		if (activity instanceof MainActivity) {
			((MainActivity) activity).setSystemBarLight(light);
		}
		call.resolve();
	}

	/**
	 * Physical display metrics for text-scale normalisation.
	 *
	 * A CSS px in the WebView is one dp, and one dp is a fixed fraction of an
	 * inch only on the density the design was tuned on. A 460 ppi phone and a
	 * 415 ppi tablet therefore render the same 15px at visibly different
	 * physical sizes. The web layer turns `xdpi / density` into a factor
	 * relative to the reference logical density, clamped, and applies it to
	 * text only — this method is the only place those two numbers exist.
	 */
	@PluginMethod
	public void getDisplayMetrics(PluginCall call) {
		JSObject ret = new JSObject();
		try {
			android.util.DisplayMetrics metrics = getActivity().getResources().getDisplayMetrics();
			ret.put("xdpi", metrics.xdpi);
			ret.put("ydpi", metrics.ydpi);
			ret.put("density", metrics.density);
			ret.put("densityDpi", metrics.densityDpi);
		} catch (Exception e) {
			ret.put("xdpi", 0);
			ret.put("ydpi", 0);
			ret.put("density", 0);
			ret.put("densityDpi", 0);
		}
		call.resolve(ret);
	}
}
