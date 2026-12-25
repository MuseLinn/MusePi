package com.musepi.mobile;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayDeque;
import java.util.Deque;

/**
 * Buffers general ACTION_SEND payloads (text, URLs, logs, subjects, and
 * base64-encoded image streams read while the temporary URI grant is valid)
 * so cold starts drain them once via {@link #consumePendingShare(PluginCall)}
 * and warm starts receive an immediate push event.
 */
@CapacitorPlugin(name = "ShareTarget")
public class ShareTargetPlugin extends Plugin {
	public static final int MAX_IMAGE_BYTES = 10 * 1024 * 1024;
	private static final int MAX_PENDING_ITEMS = 16;

	private static final Object LOCK = new Object();
	private static final Deque<JSObject> PENDING = new ArrayDeque<>();
	private static volatile ShareTargetPlugin activeInstance;

	@Override
	public void load() {
		super.load();
		activeInstance = this;
	}

	@Override
	protected void handleOnDestroy() {
		if (activeInstance == this) activeInstance = null;
		super.handleOnDestroy();
	}

	/** Queue one normalized share payload and wake any attached WebView listener. */
	public static void enqueue(JSObject payload) {
		if (payload == null) return;
		synchronized (LOCK) {
			while (PENDING.size() >= MAX_PENDING_ITEMS) {
				PENDING.removeFirst();
			}
			PENDING.addLast(payload);
		}
		ShareTargetPlugin instance = activeInstance;
		if (instance != null) {
			instance.notifyShareAvailable(payload);
		}
	}

	private void notifyShareAvailable(JSObject payload) {
		try {
			notifyListeners("shareReceived", payload, true);
		} catch (Exception ignored) {
			// Listener notification is best-effort; the queue retains the payload.
		}
		try {
			if (getBridge() != null) {
				getBridge().triggerWindowJSEvent("musepi:share-available");
			}
		} catch (Exception ignored) {
			// WebView will drain pending items once mounted.
		}
	}

	/** Drain and return every queued share payload (returns each item at most once). */
	@PluginMethod
	public void consumePendingShare(PluginCall call) {
		JSArray items = new JSArray();
		synchronized (LOCK) {
			while (!PENDING.isEmpty()) {
				items.put(PENDING.removeFirst());
			}
		}
		JSObject result = new JSObject();
		result.put("items", items);
		call.resolve(result);
	}
}
