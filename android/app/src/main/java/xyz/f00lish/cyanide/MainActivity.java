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
 * Background playback & vault architecture:
 * - NativeAudioService is the single authoritative mediaPlayback Foreground Service &
 *   MediaSessionCompat (lock-screen, notification shade, and Bluetooth controls).
 * - SecureAuthVault encrypts Discord session credentials in SharedPreferences using
 *   AndroidKeyStore AES-256-GCM.
 * - Direct audio streams run inside NativeAudioService via MediaPlayer; when falling
 *   back to WebView playback, NativeAudioService mirrors MediaSession state without
 *   competing for AudioFocus.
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

    private static void wakeWebViewForBackgroundDispatch(WebView webView) {
        if (webView == null) return;
        try {
            webView.onResume();
            webView.resumeTimers();
        } catch (Exception ignored) {
        }
    }

    public static void dispatchAudioCommand(String command) {
        MainActivity activity = activeInstance.get();
        if (activity == null || activity.isFinishing()) return;
        activity.runOnUiThread(() -> {
            WebView webView = activity.getBridge() != null ? activity.getBridge().getWebView() : null;
            if (webView != null) {
                if ("next".equals(command) || "prev".equals(command) || "resume".equals(command)
                    || "toggleLike".equals(command) || "cycleRepeat".equals(command)) {
                    wakeWebViewForBackgroundDispatch(webView);
                }
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('cyanide:native-audio', { detail: '" + command + "' }));",
                    null
                );
            }
        });
    }

    public static void dispatchNativeAudioEvent(String type, double positionSec, double durationSec, boolean playing) {
        dispatchNativeAudioEvent(type, positionSec, durationSec, playing, 0);
    }

    public static void dispatchNativeAudioEvent(String type, double positionSec, double durationSec, boolean playing, int playSeq) {
        MainActivity activity = activeInstance.get();
        if (activity == null || activity.isFinishing()) return;
        activity.runOnUiThread(() -> {
            WebView webView = activity.getBridge() != null ? activity.getBridge().getWebView() : null;
            if (webView != null) {
                if ("ended".equals(type) || "error".equals(type)) {
                    wakeWebViewForBackgroundDispatch(webView);
                }
                String detail = "{\"type\":\"" + type + "\",\"positionSec\":" + positionSec + ",\"durationSec\":" + durationSec + ",\"playing\":" + playing + ",\"playSeq\":" + playSeq + "}";
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('cyanide:native-player', { detail: " + detail + " }));",
                    null
                );
            }
        });
    }

    public static void dispatchNativeSeek(double positionSec) {
        MainActivity activity = activeInstance.get();
        if (activity == null || activity.isFinishing()) return;
        activity.runOnUiThread(() -> {
            WebView webView = activity.getBridge() != null ? activity.getBridge().getWebView() : null;
            if (webView != null) {
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('cyanide:native-audio-seek', { detail: " + positionSec + " }));",
                    null
                );
            }
        });
    }

    private void sendToNativeAudio(Intent intent) {
        try {
            String action = intent.getAction();
            boolean needsForeground = NativeAudioService.ACTION_PLAY_URL.equals(action)
                || (NativeAudioService.ACTION_SYNC_EXTERNAL.equals(action) && intent.getBooleanExtra("playing", false));
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && needsForeground) {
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
            playNativeAudioWithSeq(url, title, artist, album, artworkUrl, durationSec, 0);
        }

        @JavascriptInterface
        public void playNativeAudioWithSeq(String url, String title, String artist, String album, String artworkUrl, double durationSec, int playSeq) {
            Log.d(TAG, "playNativeAudioWithSeq seq=" + playSeq + " title=" + title);
            audioPlaying = true;
            runOnUiThread(() -> {
                acquirePlaybackResources();
                Intent i = new Intent(MainActivity.this, NativeAudioService.class);
                i.setAction(NativeAudioService.ACTION_PLAY_URL);
                i.putExtra("url", url);
                i.putExtra("title", title);
                i.putExtra("artist", artist);
                i.putExtra("album", album);
                i.putExtra("artworkUrl", artworkUrl);
                i.putExtra("durationSec", durationSec);
                i.putExtra("playSeq", playSeq);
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
            seekNativeAudioWithAutoPlay(positionSec, false);
        }

        @JavascriptInterface
        public void seekNativeAudioWithAutoPlay(double positionSec, boolean autoPlay) {
            runOnUiThread(() -> {
                Intent i = new Intent(MainActivity.this, NativeAudioService.class);
                i.setAction(NativeAudioService.ACTION_SEEK);
                i.putExtra("positionSec", positionSec);
                i.putExtra("autoPlay", autoPlay);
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

        @JavascriptInterface
        public void syncExternalMediaSession(
            boolean playing,
            String title,
            String artist,
            String album,
            String artworkUrl,
            double positionSec,
            double durationSec,
            boolean liked,
            String repeatMode
        ) {
            audioPlaying = playing;
            runOnUiThread(() -> {
                if (playing) {
                    acquirePlaybackResources();
                } else {
                    releasePlaybackResources();
                }
                Intent i = new Intent(MainActivity.this, NativeAudioService.class);
                i.setAction(NativeAudioService.ACTION_SYNC_EXTERNAL);
                i.putExtra("playing", playing);
                i.putExtra("title", title);
                i.putExtra("artist", artist);
                i.putExtra("album", album);
                i.putExtra("artworkUrl", artworkUrl);
                i.putExtra("positionSec", positionSec);
                i.putExtra("durationSec", durationSec);
                i.putExtra("liked", liked);
                i.putExtra("repeatMode", repeatMode);
                sendToNativeAudio(i);
            });
        }

        @JavascriptInterface
        public void updateNativeMetadata(boolean liked, String repeatMode, String title, String artist, String album) {
            runOnUiThread(() -> {
                Intent i = new Intent(MainActivity.this, NativeAudioService.class);
                i.setAction(NativeAudioService.ACTION_UPDATE_META);
                i.putExtra("liked", liked);
                i.putExtra("repeatMode", repeatMode);
                if (title != null) i.putExtra("title", title);
                if (artist != null) i.putExtra("artist", artist);
                if (album != null) i.putExtra("album", album);
                sendToNativeAudio(i);
            });
        }

        @JavascriptInterface
        public boolean setSecureAuth(String json) {
            return SecureAuthVault.save(getApplicationContext(), json);
        }

        @JavascriptInterface
        public String getSecureAuth() {
            return SecureAuthVault.read(getApplicationContext());
        }

        @JavascriptInterface
        public boolean clearSecureAuth() {
            return SecureAuthVault.clear(getApplicationContext());
        }
    }
}
