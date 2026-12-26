package com.musepi.mobile;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;

/**
 * Android native speech recognition and text-to-speech bridge.
 *
 * Uses Android Framework APIs ({@link SpeechRecognizer} and {@link TextToSpeech})
 * exclusively so the app compiles 100% offline with zero external Maven dependencies.
 */
@CapacitorPlugin(
	name = "MuseNativeSpeech",
	permissions = {
		@Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
	}
)
public class NativeSpeechPlugin extends Plugin {
	private static final String MICROPHONE_ALIAS = "microphone";
	private static final float RATE_MIN = 0.5f;
	private static final float RATE_MAX = 2.0f;
	private static final float PITCH_MIN = 0.5f;
	private static final float PITCH_MAX = 2.0f;
	private static final int MAX_REPORTED_VOICES = 48;
	private static final long TTS_INIT_TIMEOUT_MS = 2000L;

	private final Handler mainHandler = new Handler(Looper.getMainLooper());
	private final List<Runnable> pendingTtsActions = new ArrayList<>();

	private SpeechRecognizer speechRecognizer;
	private boolean listening;
	private String activeDictationLocale;

	private TextToSpeech tts;
	private boolean ttsInitializing;
	private boolean ttsReady;
	private boolean ttsFailed;
	private String activeUtteranceId;

	@PluginMethod
	public void getCapabilities(PluginCall call) {
		Context context = getContext();
		if (context == null) {
			JSObject empty = new JSObject();
			empty.put("recognitionAvailable", false);
			empty.put("synthesisAvailable", false);
			empty.put("ttsStatus", "unavailable");
			empty.put("microphonePermission", "denied");
			empty.put("voices", new JSArray());
			empty.put("locales", new JSArray());
			call.resolve(empty);
			return;
		}

		mainHandler.post(() -> {
			if (ttsReady || ttsFailed) {
				call.resolve(buildCapabilitiesPayload(context));
				return;
			}
			final boolean[] settled = { false };
			Runnable resolveNow = () -> {
				if (settled[0]) return;
				settled[0] = true;
				call.resolve(buildCapabilitiesPayload(context));
			};
			mainHandler.postDelayed(resolveNow, TTS_INIT_TIMEOUT_MS);
			ensureTtsInitialized(context, resolveNow);
		});
	}

	@PluginMethod
	public void startDictation(PluginCall call) {
		Context context = getContext();
		if (context == null) {
			call.reject("Context unavailable");
			return;
		}
		if (!SpeechRecognizer.isRecognitionAvailable(context)) {
			call.reject("Speech recognition is not available on this device");
			return;
		}
		if (!hasMicrophonePermission(context)) {
			requestPermissionForAlias(MICROPHONE_ALIAS, call, "handleMicrophonePermission");
			return;
		}
		beginDictationOnMainThread(call);
	}

	@PermissionCallback
	private void handleMicrophonePermission(PluginCall call) {
		Context context = getContext();
		if (context == null) {
			call.reject("Context unavailable");
			return;
		}
		if (getPermissionState(MICROPHONE_ALIAS) == PermissionState.GRANTED || hasMicrophonePermission(context)) {
			beginDictationOnMainThread(call);
			return;
		}
		call.reject("Microphone permission denied");
	}

	@PluginMethod
	public void stopDictation(PluginCall call) {
		final boolean abort = Boolean.TRUE.equals(call.getBoolean("abort", false));
		mainHandler.post(() -> {
			stopRecognizerInternal(abort);
			JSObject result = new JSObject();
			result.put("stopped", true);
			call.resolve(result);
		});
	}

	@PluginMethod
	public void speak(PluginCall call) {
		Context context = getContext();
		if (context == null) {
			call.reject("Context unavailable");
			return;
		}
		String rawText = call.getString("text");
		final String text = rawText != null ? rawText.trim() : "";
		if (text.isEmpty()) {
			call.reject("Speech text must not be empty");
			return;
		}
		final String localeTag = normalizeLocaleTag(call.getString("locale"));
		final float rate = clampFloat(call.getFloat("rate", 1.0f), RATE_MIN, RATE_MAX);
		final float pitch = clampFloat(call.getFloat("pitch", 1.0f), PITCH_MIN, PITCH_MAX);
		final String voiceId = call.getString("voiceId");

		mainHandler.post(() -> ensureTtsInitialized(context, () -> {
			if (!ttsReady || tts == null) {
				call.reject("TextToSpeech is unavailable on this device");
				return;
			}
			try {
				applyTtsVoice(tts, localeTag, voiceId);
				tts.setSpeechRate(rate);
				tts.setPitch(pitch);

				String utteranceId = "musepi-" + UUID.randomUUID();
				activeUtteranceId = utteranceId;
				Bundle params = new Bundle();
				params.putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, utteranceId);

				int status = tts.speak(text, TextToSpeech.QUEUE_FLUSH, params, utteranceId);
				if (status != TextToSpeech.SUCCESS) {
					activeUtteranceId = null;
					call.reject("TextToSpeech failed to enqueue utterance");
					return;
				}
				JSObject result = new JSObject();
				result.put("started", true);
				result.put("utteranceId", utteranceId);
				call.resolve(result);
			} catch (Exception err) {
				String msg = err.getMessage();
				call.reject(msg != null && !msg.isEmpty() ? msg : err.getClass().getSimpleName());
			}
		}));
	}

	@PluginMethod
	public void stopSpeaking(PluginCall call) {
		mainHandler.post(() -> {
			if (tts != null) {
				try {
					tts.stop();
				} catch (Exception ignored) {
					// Ignore shutdown races when cancelling speech.
				}
			}
			activeUtteranceId = null;
			emitTtsState("idle", null, null);
			JSObject result = new JSObject();
			result.put("stopped", true);
			call.resolve(result);
		});
	}

	private void beginDictationOnMainThread(PluginCall call) {
		final String localeTag = resolveLocaleTag(call.getString("locale"));
		mainHandler.post(() -> {
			Context context = getContext();
			if (context == null) {
				call.reject("Context unavailable");
				return;
			}
			if (!SpeechRecognizer.isRecognitionAvailable(context)) {
				call.reject("Speech recognition is not available on this device");
				return;
			}
			try {
				destroyRecognizerInternal();
				SpeechRecognizer recognizer = SpeechRecognizer.createSpeechRecognizer(context);
				if (recognizer == null) {
					call.reject("Failed to create SpeechRecognizer");
					return;
				}
				speechRecognizer = recognizer;
				activeDictationLocale = localeTag;
				recognizer.setRecognitionListener(createRecognitionListener(localeTag));

				Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
				intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
				intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, localeTag);
				intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, localeTag);
				intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
				intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
				intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.getPackageName());

				listening = true;
				recognizer.startListening(intent);
				emitDictationState("listening", localeTag);

				JSObject result = new JSObject();
				result.put("started", true);
				result.put("locale", localeTag);
				call.resolve(result);
			} catch (Exception err) {
				listening = false;
				destroyRecognizerInternal();
				String msg = err.getMessage();
				call.reject(msg != null && !msg.isEmpty() ? msg : err.getClass().getSimpleName());
			}
		});
	}

	private RecognitionListener createRecognitionListener(final String localeTag) {
		return new RecognitionListener() {
			@Override
			public void onReadyForSpeech(Bundle params) {
				emitDictationState("listening", localeTag);
			}

			@Override
			public void onBeginningOfSpeech() {
				// No-op: state is already listening.
			}

			@Override
			public void onRmsChanged(float rmsdB) {
				// Intentionally omitted to avoid flooding the WebView bridge per audio frame.
			}

			@Override
			public void onBufferReceived(byte[] buffer) {
				// No-op.
			}

			@Override
			public void onEndOfSpeech() {
				if (listening) {
					emitDictationState("processing", localeTag);
				}
			}

			@Override
			public void onError(int error) {
				listening = false;
				JSObject payload = new JSObject();
				payload.put("code", mapRecognizerErrorCode(error));
				payload.put("message", mapRecognizerErrorMessage(error));
				payload.put("errorCode", error);
				payload.put("locale", localeTag);
				notifyListeners("speechError", payload);
				emitDictationState("idle", localeTag);
			}

			@Override
			public void onResults(Bundle results) {
				listening = false;
				String text = extractBestTranscript(results);
				JSObject payload = new JSObject();
				payload.put("text", text);
				payload.put("locale", localeTag);
				payload.put("isFinal", true);
				notifyListeners("speechFinal", payload);
				emitDictationState("idle", localeTag);
			}

			@Override
			public void onPartialResults(Bundle partialResults) {
				String text = extractBestTranscript(partialResults);
				if (text.isEmpty()) return;
				JSObject payload = new JSObject();
				payload.put("text", text);
				payload.put("locale", localeTag);
				payload.put("isFinal", false);
				notifyListeners("speechPartial", payload);
			}

			@Override
			public void onEvent(int eventType, Bundle params) {
				// No-op.
			}
		};
	}

	private void ensureTtsInitialized(Context context, Runnable onSettled) {
		if (ttsReady || ttsFailed) {
			if (onSettled != null) onSettled.run();
			return;
		}
		if (onSettled != null) {
			pendingTtsActions.add(onSettled);
		}
		if (ttsInitializing) {
			return;
		}
		ttsInitializing = true;
		try {
			tts = new TextToSpeech(context.getApplicationContext(), status -> mainHandler.post(() -> {
				ttsInitializing = false;
				ttsReady = status == TextToSpeech.SUCCESS;
				ttsFailed = !ttsReady;
				if (ttsReady && tts != null) {
					tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
						@Override
						public void onStart(String utteranceId) {
							mainHandler.post(() -> emitTtsState("speaking", utteranceId, null));
						}

						@Override
						public void onDone(String utteranceId) {
							mainHandler.post(() -> {
								if (utteranceId != null && utteranceId.equals(activeUtteranceId)) {
									activeUtteranceId = null;
								}
								emitTtsState("done", utteranceId, null);
							});
						}

						@Override
						@Deprecated
						public void onError(String utteranceId) {
							mainHandler.post(() -> {
								if (utteranceId != null && utteranceId.equals(activeUtteranceId)) {
									activeUtteranceId = null;
								}
								emitTtsState("error", utteranceId, "speech synthesis failed");
							});
						}

						@Override
						public void onError(String utteranceId, int errorCode) {
							mainHandler.post(() -> {
								if (utteranceId != null && utteranceId.equals(activeUtteranceId)) {
									activeUtteranceId = null;
								}
								emitTtsState("error", utteranceId, "tts_error_" + errorCode);
							});
						}
					});
				}
				flushPendingTtsActions();
			}));
		} catch (Exception ignored) {
			ttsInitializing = false;
			ttsReady = false;
			ttsFailed = true;
			flushPendingTtsActions();
		}
	}

	private void flushPendingTtsActions() {
		if (pendingTtsActions.isEmpty()) return;
		List<Runnable> callbacks = new ArrayList<>(pendingTtsActions);
		pendingTtsActions.clear();
		for (Runnable callback : callbacks) {
			callback.run();
		}
	}

	private JSObject buildCapabilitiesPayload(Context context) {
		JSObject result = new JSObject();
		boolean recognitionAvailable = SpeechRecognizer.isRecognitionAvailable(context);
		result.put("recognitionAvailable", recognitionAvailable);
		result.put("synthesisAvailable", ttsReady);
		result.put("ttsStatus", ttsReady ? "ready" : (ttsInitializing ? "initializing" : "unavailable"));
		result.put("microphonePermission", hasMicrophonePermission(context) ? "granted" : "prompt");

		JSArray voicesArray = new JSArray();
		JSArray localesArray = new JSArray();
		Set<String> seenLocales = new LinkedHashSet<>();

		if (ttsReady && tts != null) {
			try {
				Set<Voice> rawVoices = tts.getVoices();
				if (rawVoices != null && !rawVoices.isEmpty()) {
					List<Voice> sorted = new ArrayList<>(rawVoices);
					Collections.sort(sorted, Comparator.comparing(v -> {
						Locale loc = v.getLocale();
						String tag = loc != null ? loc.toLanguageTag() : "";
						return tag + "|" + v.getName();
					}));
					int count = 0;
					for (Voice voice : sorted) {
						Locale loc = voice.getLocale();
						String tag = loc != null ? loc.toLanguageTag() : "";
						if (!tag.isEmpty()) {
							seenLocales.add(tag);
						}
						if (count >= MAX_REPORTED_VOICES) continue;
						JSObject item = new JSObject();
						item.put("id", voice.getName());
						item.put("name", formatVoiceLabel(voice, tag));
						item.put("locale", tag);
						item.put("networkRequired", voice.isNetworkConnectionRequired());
						voicesArray.put(item);
						count++;
					}
				}
			} catch (Exception ignored) {
				// Fall back to default locale metadata below.
			}
		}

		if (seenLocales.isEmpty()) {
			seenLocales.add(Locale.getDefault().toLanguageTag());
		}
		for (String tag : seenLocales) {
			localesArray.put(tag);
		}

		result.put("voices", voicesArray);
		result.put("locales", localesArray);
		return result;
	}

	private static String formatVoiceLabel(Voice voice, String localeTag) {
		Locale loc = voice.getLocale();
		String display = loc != null ? loc.getDisplayName() : localeTag;
		if (display != null && !display.isEmpty()) {
			return display + " (" + voice.getName() + ")";
		}
		return voice.getName();
	}

	private static void applyTtsVoice(TextToSpeech engine, String localeTag, String voiceId) {
		if (voiceId != null && !voiceId.trim().isEmpty()) {
			try {
				Set<Voice> voices = engine.getVoices();
				if (voices != null) {
					for (Voice voice : voices) {
						if (voiceId.equals(voice.getName())) {
							engine.setVoice(voice);
							return;
						}
					}
				}
			} catch (Exception ignored) {
				// Fall back to locale matching below.
			}
		}
		if (localeTag != null && !localeTag.isEmpty()) {
			Locale locale = Locale.forLanguageTag(localeTag);
			int res = engine.setLanguage(locale);
			if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
				engine.setLanguage(Locale.getDefault());
			}
		}
	}

	private void stopRecognizerInternal(boolean abort) {
		listening = false;
		if (speechRecognizer != null) {
			try {
				if (abort) {
					speechRecognizer.cancel();
				} else {
					speechRecognizer.stopListening();
				}
			} catch (Exception ignored) {
				// Recognizer may already be idle.
			}
		}
		emitDictationState("idle", activeDictationLocale);
	}

	private void destroyRecognizerInternal() {
		listening = false;
		if (speechRecognizer != null) {
			try {
				speechRecognizer.cancel();
				speechRecognizer.destroy();
			} catch (Exception ignored) {
				// Ignore teardown races.
			}
			speechRecognizer = null;
		}
	}

	private void emitDictationState(String state, String localeTag) {
		JSObject payload = new JSObject();
		payload.put("state", state);
		if (localeTag != null && !localeTag.isEmpty()) {
			payload.put("locale", localeTag);
		}
		notifyListeners("speechState", payload);
	}

	private void emitTtsState(String state, String utteranceId, String error) {
		JSObject payload = new JSObject();
		payload.put("state", state);
		if (utteranceId != null && !utteranceId.isEmpty()) {
			payload.put("utteranceId", utteranceId);
		}
		if (error != null && !error.isEmpty()) {
			payload.put("error", error);
		}
		notifyListeners("speechTtsState", payload);
	}

	private static boolean hasMicrophonePermission(Context context) {
		return ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO)
			== PackageManager.PERMISSION_GRANTED;
	}

	private static String normalizeLocaleTag(String raw) {
		if (raw == null) return null;
		String trimmed = raw.trim();
		return trimmed.isEmpty() ? null : trimmed;
	}

	private static String resolveLocaleTag(String raw) {
		String normalized = normalizeLocaleTag(raw);
		if (normalized != null) return normalized;
		return Locale.getDefault().toLanguageTag();
	}

	private static float clampFloat(Float value, float min, float max) {
		if (value == null || Float.isNaN(value) || Float.isInfinite(value)) return 1.0f;
		return Math.max(min, Math.min(max, value));
	}

	private static String extractBestTranscript(Bundle bundle) {
		if (bundle == null) return "";
		ArrayList<String> matches = bundle.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
		if (matches == null || matches.isEmpty()) return "";
		String best = matches.get(0);
		return best != null ? best.trim() : "";
	}

	private static String mapRecognizerErrorCode(int error) {
		switch (error) {
			case SpeechRecognizer.ERROR_AUDIO:
				return "audio";
			case SpeechRecognizer.ERROR_CLIENT:
				return "client";
			case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
				return "insufficient-permissions";
			case SpeechRecognizer.ERROR_NETWORK:
				return "network";
			case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
				return "network-timeout";
			case SpeechRecognizer.ERROR_NO_MATCH:
				return "no-speech";
			case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
				return "busy";
			case SpeechRecognizer.ERROR_SERVER:
				return "server";
			case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
				return "speech-timeout";
			default:
				return "unknown";
		}
	}

	private static String mapRecognizerErrorMessage(int error) {
		switch (error) {
			case SpeechRecognizer.ERROR_AUDIO:
				return "Microphone audio recording error";
			case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
				return "Microphone permission denied";
			case SpeechRecognizer.ERROR_NETWORK:
			case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
				return "Speech recognition network error";
			case SpeechRecognizer.ERROR_NO_MATCH:
			case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
				return "No speech detected";
			case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
				return "Speech recognizer is busy";
			default:
				return "Speech recognition error (" + error + ")";
		}
	}

	@Override
	protected void handleOnDestroy() {
		mainHandler.post(() -> {
			destroyRecognizerInternal();
			if (tts != null) {
				try {
					tts.stop();
					tts.shutdown();
				} catch (Exception ignored) {
					// Ignore shutdown races.
				}
				tts = null;
			}
			ttsReady = false;
			ttsInitializing = false;
			pendingTtsActions.clear();
		});
		super.handleOnDestroy();
	}
}
