package com.musepi.mobile;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Native Android biometric and device screen-lock authentication bridge.
 *
 * Uses Android Framework APIs ({@link BiometricPrompt}, {@link BiometricManager},
 * and {@link KeyguardManager}) directly so the app builds 100% offline with zero
 * external Maven/AndroidX Biometric dependency fetches.
 */
@CapacitorPlugin(name = "MuseBiometricAuth")
public class BiometricAuthPlugin extends Plugin {
	private static final String DEFAULT_TITLE = "Verify identity";
	private static final String DEFAULT_CANCEL = "Cancel";

	@PluginMethod
	public void isAvailable(PluginCall call) {
		Context context = getContext();
		JSObject result = new JSObject();
		if (context == null) {
			result.put("available", false);
			result.put("biometric", false);
			result.put("deviceCredential", false);
			call.resolve(result);
			return;
		}

		boolean deviceCredential = isDeviceSecure(context);
		boolean biometric = isBiometricAvailable(context);
		boolean available = computeAvailability(context, biometric, deviceCredential);

		result.put("available", available);
		result.put("biometric", biometric);
		result.put("deviceCredential", deviceCredential);
		call.resolve(result);
	}

	@PluginMethod
	public void authenticate(PluginCall call) {
		// Keep the Capacitor call alive across the system prompt so a
		// configuration change cannot drop the JS promise.
		call.setKeepAlive(true);
		Activity activity = getActivity();
		if (activity == null) {
			resolveAuth(call, false, "Activity unavailable");
			return;
		}
		if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
			resolveAuth(call, false, "System biometric prompt requires Android 9 (API 28) or higher");
			return;
		}

		String rawTitle = call.getString("title");
		final String title = rawTitle != null && !rawTitle.trim().isEmpty() ? rawTitle.trim() : DEFAULT_TITLE;
		String rawSubtitle = call.getString("subtitle");
		final String subtitle = rawSubtitle != null && !rawSubtitle.trim().isEmpty() ? rawSubtitle.trim() : null;

		activity.runOnUiThread(() -> startPrompt(activity, call, title, subtitle));
	}

	private void startPrompt(Activity activity, PluginCall call, String title, String subtitle) {
		if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
			resolveAuth(call, false, "System biometric prompt requires Android 9 (API 28) or higher");
			return;
		}

		final AtomicBoolean settled = new AtomicBoolean(false);
		try {
			Executor executor = ContextCompat.getMainExecutor(activity);
			BiometricPrompt.Builder builder = new BiometricPrompt.Builder(activity).setTitle(title);
			if (subtitle != null) {
				builder.setSubtitle(subtitle);
			}

			if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
				builder.setAllowedAuthenticators(
					BiometricManager.Authenticators.BIOMETRIC_STRONG
						| BiometricManager.Authenticators.BIOMETRIC_WEAK
						| BiometricManager.Authenticators.DEVICE_CREDENTIAL);
			} else if (Build.VERSION.SDK_INT == Build.VERSION_CODES.Q) {
				configureApi29DeviceCredential(builder);
			} else {
				// API 28 does not support device credential fallback on BiometricPrompt;
				// a negative button is mandatory on API 28.
				builder.setNegativeButton(DEFAULT_CANCEL, executor, (dialog, which) -> {
					if (settled.compareAndSet(false, true)) {
						resolveAuth(call, false, "cancelled");
					}
				});
			}

			BiometricPrompt prompt = builder.build();
			CancellationSignal signal = new CancellationSignal();
			prompt.authenticate(signal, executor, new BiometricPrompt.AuthenticationCallback() {
				@Override
				public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
					if (settled.compareAndSet(false, true)) {
						resolveAuth(call, true, null);
					}
				}

				@Override
				public void onAuthenticationError(int errorCode, CharSequence errString) {
					if (settled.compareAndSet(false, true)) {
						String message = errString != null && errString.length() > 0
							? errString.toString()
							: ("error_" + errorCode);
						resolveAuth(call, false, message);
					}
				}

				@Override
				public void onAuthenticationFailed() {
					// Keep the system dialog open so the user can retry biometric or PIN.
				}
			});
		} catch (Exception err) {
			if (settled.compareAndSet(false, true)) {
				String message = err.getMessage();
				resolveAuth(call, false, message != null && !message.isEmpty() ? message : err.getClass().getSimpleName());
			}
		}
	}

	@SuppressWarnings("deprecation")
	private static void configureApi29DeviceCredential(BiometricPrompt.Builder builder) {
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
			builder.setDeviceCredentialAllowed(true);
		}
	}

	private static boolean isDeviceSecure(Context context) {
		KeyguardManager km = (KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE);
		return km != null && km.isDeviceSecure();
	}

	@SuppressWarnings("deprecation")
	private static boolean isBiometricAvailable(Context context) {
		try {
			if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
				BiometricManager bm = context.getSystemService(BiometricManager.class);
				if (bm == null) return false;
				int status = bm.canAuthenticate(
					BiometricManager.Authenticators.BIOMETRIC_STRONG | BiometricManager.Authenticators.BIOMETRIC_WEAK);
				return status == BiometricManager.BIOMETRIC_SUCCESS;
			}
			if (Build.VERSION.SDK_INT == Build.VERSION_CODES.Q) {
				BiometricManager bm = context.getSystemService(BiometricManager.class);
				return bm != null && bm.canAuthenticate() == BiometricManager.BIOMETRIC_SUCCESS;
			}
			if (Build.VERSION.SDK_INT == Build.VERSION_CODES.P) {
				PackageManager pm = context.getPackageManager();
				return pm != null && pm.hasSystemFeature(PackageManager.FEATURE_FINGERPRINT);
			}
		} catch (SecurityException ignored) {
			return false;
		}
		return false;
	}

	private static boolean computeAvailability(Context context, boolean biometric, boolean deviceCredential) {
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
			try {
				BiometricManager bm = context.getSystemService(BiometricManager.class);
				if (bm != null) {
					int status = bm.canAuthenticate(
						BiometricManager.Authenticators.BIOMETRIC_STRONG
							| BiometricManager.Authenticators.BIOMETRIC_WEAK
							| BiometricManager.Authenticators.DEVICE_CREDENTIAL);
					if (status == BiometricManager.BIOMETRIC_SUCCESS) {
						return true;
					}
				}
			} catch (SecurityException ignored) {
				// Fall back to KeyguardManager device-credential check below.
			}
			return biometric || deviceCredential;
		}
		if (Build.VERSION.SDK_INT == Build.VERSION_CODES.Q) {
			return biometric || deviceCredential;
		}
		if (Build.VERSION.SDK_INT == Build.VERSION_CODES.P) {
			return biometric;
		}
		return false;
	}

	private static void resolveAuth(PluginCall call, boolean authenticated, String error) {
		JSObject result = new JSObject();
		result.put("authenticated", authenticated);
		if (!authenticated && error != null && !error.isEmpty()) {
			result.put("error", error);
		}
		call.setKeepAlive(false);
		call.resolve(result);
	}
}
