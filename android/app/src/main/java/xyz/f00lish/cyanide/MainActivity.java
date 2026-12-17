package xyz.f00lish.cyanide;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.util.Log;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import java.lang.ref.WeakReference;

/**
 * Main Capacitor Activity for Cyanide.
 *
 * Background playback architecture:
 * - @capgo/capacitor-media-session runs the single foreground MediaSessionService
 *   (foregroundServiceType="mediaPlayback") with lock-screen & notification controls.
 * - MainActivity holds a PARTIAL_WAKE_LOCK while playing, pauses cleanly on
 *   ACTION_AUDIO_BECOMING_NOISY (headphone/Bluetooth unplug), keeps WebView timers
 *   and visibility active across onPause/onStop while playing, and requests
 *   POST_NOTIFICATIONS on Android 13+ so the media notification is visible.
 * - AudioFocus is intentionally left to Chromium's WebView media renderer so nothing
 *   steals focus away from active playback.
 */
public class MainActivity extends BridgeActivity {

    private static final String TAG = "CyanideAudio";
    private static final int REQ_POST_NOTIFICATIONS = 4202;
    private static WeakReference<MainActivity> activeInstance = new WeakReference<>(null);

    private static volatile boolean audioPlaying = false;
    private PowerManager.WakeLock wakeLock;
    private boolean noisyReceiverRegistered = false;

    public static boolean isAudioPlayingNow() {
        return audioPlaying;
    }

    private final BroadcastReceiver noisyReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                Log.d(TAG, "Audio becoming noisy (headphones/Bluetooth disconnected) -> pausing");
                dispatchAudioCommand("pause");
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        activeInstance = new WeakReference<>(this);

        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Cyanide::PlaybackWakeLock");
            wakeLock.setReferenceCounted(false);
        }

        requestNotificationPermissionIfNeeded();

        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            WebSettings settings = webView.getSettings();
            settings.setMediaPlaybackRequiresUserGesture(false);
            webView.addJavascriptInterface(new CyanideAndroidBridge(), "CyanideAndroid");
        }
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                    this,
                    new String[] { Manifest.permission.POST_NOTIFICATIONS },
                    REQ_POST_NOTIFICATIONS
                );
            }
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        keepWebViewAliveIfPlaying();
    }

    @Override
    public void onStop() {
        super.onStop();
        keepWebViewAliveIfPlaying();
    }

    @Override
    public void onDestroy() {
        audioPlaying = false;
        releasePlaybackResources();
        super.onDestroy();
    }

    private void keepWebViewAliveIfPlaying() {
        if (!audioPlaying) return;
        Log.d(TAG, "Activity backgrounded while playing -> keeping WebView timers & visibility active");
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.onResume();
            webView.resumeTimers();
            webView.dispatchWindowVisibilityChanged(View.VISIBLE);
        }
    }

    private void acquirePlaybackResources() {
        if (wakeLock != null && !wakeLock.isHeld()) {
            try {
                wakeLock.acquire(4 * 60 * 60 * 1000L);
            } catch (Exception ignored) {
            }
        }
        if (!noisyReceiverRegistered) {
            IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(noisyReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(noisyReceiver, filter);
            }
            noisyReceiverRegistered = true;
        }
    }

    private void releasePlaybackResources() {
        if (wakeLock != null && wakeLock.isHeld()) {
            try {
                wakeLock.release();
            } catch (Exception ignored) {
            }
        }
        if (noisyReceiverRegistered) {
            try {
                unregisterReceiver(noisyReceiver);
            } catch (Exception ignored) {
            }
            noisyReceiverRegistered = false;
        }
    }

    public static void dispatchAudioCommand(String command) {
        MainActivity activity = activeInstance.get();
        if (activity == null || activity.isFinishing()) return;
        activity.runOnUiThread(() -> {
            WebView webView = activity.getBridge() != null ? activity.getBridge().getWebView() : null;
            if (webView != null) {
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('cyanide:native-audio', { detail: '" + command + "' }));",
                    null
                );
            }
        });
    }

    public static void dispatchNativeAudioEvent(String type, double positionSec, double durationSec, boolean playing) {
        MainActivity activity = activeInstance.get();
        if (activity == null || activity.isFinishing()) return;
        activity.runOnUiThread(() -> {
            WebView webView = activity.getBridge() != null ? activity.getBridge().getWebView() : null;
            if (webView != null) {
                String detail = "{\"type\":\"" + type + "\",\"positionSec\":" + positionSec + ",\"durationSec\":" + durationSec + ",\"playing\":" + playing + "}";
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('cyanide:native-player', { detail: " + detail + " }));",
                    null
                );
            }
        });
    }

    private void sendToNativeAudio(Intent intent) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && NativeAudioService.ACTION_PLAY_URL.equals(intent.getAction())) {
                startForegroundService(intent);
            } else {
                startService(intent);
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to command NativeAudioService", e);
        }
    }

    private class CyanideAndroidBridge {
        @JavascriptInterface
        public void setPlaybackState(boolean playing, String title, String artist) {
            Log.d(TAG, "setPlaybackState playing=" + playing + " title=" + title);
            audioPlaying = playing;
            runOnUiThread(() -> {
                if (playing) {
                    acquirePlaybackResources();
                } else {
                    releasePlaybackResources();
                }
            });
        }

        @JavascriptInterface
        public void playNativeAudio(String url, String title, String artist, String album, String artworkUrl, double durationSec) {
            Log.d(TAG, "playNativeAudio title=" + title);
            audioPlaying = true;
            runOnUiThread(() -> {
                Intent i = new Intent(MainActivity.this, NativeAudioService.class);
                i.setAction(NativeAudioService.ACTION_PLAY_URL);
                i.putExtra("url", url);
                i.putExtra("title", title);
                i.putExtra("artist", artist);
                i.putExtra("album", album);
                i.putExtra("artworkUrl", artworkUrl);
                i.putExtra("durationSec", durationSec);
                sendToNativeAudio(i);
            });
        }

        @JavascriptInterface
        public void pauseNativeAudio() {
            audioPlaying = false;
            runOnUiThread(() -> {
                Intent i = new Intent(MainActivity.this, NativeAudioService.class);
                i.setAction(NativeAudioService.ACTION_PAUSE);
                sendToNativeAudio(i);
            });
        }

        @JavascriptInterface
        public void resumeNativeAudio() {
            audioPlaying = true;
            runOnUiThread(() -> {
                Intent i = new Intent(MainActivity.this, NativeAudioService.class);
                i.setAction(NativeAudioService.ACTION_RESUME);
                sendToNativeAudio(i);
            });
        }

        @JavascriptInterface
        public void seekNativeAudio(double positionSec) {
            runOnUiThread(() -> {
                Intent i = new Intent(MainActivity.this, NativeAudioService.class);
                i.setAction(NativeAudioService.ACTION_SEEK);
                i.putExtra("positionSec", positionSec);
                sendToNativeAudio(i);
            });
        }

        @JavascriptInterface
        public void setNativeAudioVolume(double volume) {
            runOnUiThread(() -> {
                Intent i = new Intent(MainActivity.this, NativeAudioService.class);
                i.setAction(NativeAudioService.ACTION_SET_VOLUME);
                i.putExtra("volume", (float) volume);
                sendToNativeAudio(i);
            });
        }

        @JavascriptInterface
        public void stopNativeAudio() {
            audioPlaying = false;
            runOnUiThread(() -> {
                Intent i = new Intent(MainActivity.this, NativeAudioService.class);
                i.setAction(NativeAudioService.ACTION_STOP);
                sendToNativeAudio(i);
            });
        }
    }
}
