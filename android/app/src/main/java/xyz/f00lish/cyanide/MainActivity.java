package xyz.f00lish.cyanide;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Color;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.DocumentsContract;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.util.Locale;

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
    private static final String PREFS_SAF_FOLDERS = "cyanide_saf_folders";
    private static final String KEY_SAF_URIS = "folder_uris_json";
    private static WeakReference<MainActivity> activeInstance = new WeakReference<>(null);

    private static volatile boolean audioPlaying = false;
    private PowerManager.WakeLock wakeLock;
    private boolean noisyReceiverRegistered = false;
    private ActivityResultLauncher<Intent> safFolderLauncher;
    private String pendingNativeOAuthJson = null;
    private volatile String pendingProviderOAuthJson = null;

    public static boolean isAudioPlayingNow() {
        return audioPlaying;
    }

    public static void setAudioPlayingState(boolean playing) {
        audioPlaying = playing;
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

        try {
            Class<?> initCls = Class.forName("com.discord.socialsdk.DiscordSocialSdkInit");
            initCls.getMethod("setEngineActivity", android.app.Activity.class).invoke(null, this);
            Log.d(TAG, "DiscordSocialSdkInit.setEngineActivity initialized");
        } catch (Throwable t) {
            Log.d(TAG, "DiscordSocialSdkInit skipped: " + t.getMessage());
        }

        safFolderLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                if (result.getResultCode() == RESULT_OK && result.getData() != null && result.getData().getData() != null) {
                    Uri treeUri = result.getData().getData();
                    try {
                        int takeFlags = result.getData().getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION;
                        if (takeFlags == 0) takeFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION;
                        getContentResolver().takePersistableUriPermission(treeUri, takeFlags);
                    } catch (Exception e) {
                        Log.w(TAG, "takePersistableUriPermission warning: " + e.getMessage());
                    }
                    persistSafFolderUri(treeUri);
                    dispatchSafFolderEvent(treeUri.toString());
                }
            }
        );

        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Cyanide::PlaybackWakeLock");
            wakeLock.setReferenceCounted(false);
        }

        requestNotificationPermissionIfNeeded();

        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.setBackgroundColor(Color.parseColor("#06070a"));
            WebSettings settings = webView.getSettings();
            settings.setMediaPlaybackRequiresUserGesture(false);
            webView.addJavascriptInterface(new CyanideAndroidBridge(), "CyanideAndroid");
        }
        try {
            getWindow().getDecorView().setBackgroundColor(Color.parseColor("#06070a"));
        } catch (Exception ignored) {
        }
        handleAuthDeepLink(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleAuthDeepLink(intent);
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
                    || "pause".equals(command) || "stop".equals(command)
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

    public static void dispatchNativeTransition(String type, String trackId, int playSeq, double durationSec) {
        MainActivity activity = activeInstance.get();
        if (activity == null || activity.isFinishing()) return;
        activity.runOnUiThread(() -> {
            WebView webView = activity.getBridge() != null ? activity.getBridge().getWebView() : null;
            if (webView != null) {
                wakeWebViewForBackgroundDispatch(webView);
                String safeId = trackId != null ? trackId.replace("\\", "\\\\").replace("\"", "\\\"") : "";
                String detail = "{\"type\":\"" + type + "\",\"trackId\":\"" + safeId + "\",\"playSeq\":" + playSeq + ",\"durationSec\":" + durationSec + ",\"playing\":true}";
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
            playNativeAudioWithMeta(url, title, artist, album, artworkUrl, durationSec, playSeq, Float.NaN);
        }

        @JavascriptInterface
        public void playNativeAudioWithMeta(
            String url,
            String title,
            String artist,
            String album,
            String artworkUrl,
            double durationSec,
            int playSeq,
            double loudnessDb
        ) {
            Log.d(TAG, "playNativeAudioWithMeta seq=" + playSeq + " title=" + title);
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
                i.putExtra("loudnessDb", Double.isNaN(loudnessDb) ? Float.NaN : (float) loudnessDb);
                sendToNativeAudio(i);
            });
        }

        @JavascriptInterface
        public void prepareNextNativeAudio(
            String url,
            String title,
            String artist,
            String album,
            String artworkUrl,
            double durationSec,
            int playSeq,
            String trackId,
            double loudnessDb
        ) {
            runOnUiThread(() -> {
                Intent i = new Intent(MainActivity.this, NativeAudioService.class);
                i.setAction(NativeAudioService.ACTION_PREPARE_NEXT);
                i.putExtra("url", url);
                i.putExtra("title", title);
                i.putExtra("artist", artist);
                i.putExtra("album", album);
                i.putExtra("artworkUrl", artworkUrl);
                i.putExtra("durationSec", durationSec);
                i.putExtra("playSeq", playSeq);
                i.putExtra("trackId", trackId);
                i.putExtra("loudnessDb", Double.isNaN(loudnessDb) ? Float.NaN : (float) loudnessDb);
                sendToNativeAudio(i);
            });
        }

        @JavascriptInterface
        public void clearNextNativeAudio() {
            runOnUiThread(() -> {
                Intent i = new Intent(MainActivity.this, NativeAudioService.class);
                i.setAction(NativeAudioService.ACTION_CLEAR_NEXT);
                sendToNativeAudio(i);
            });
        }

        @JavascriptInterface
        public void applyNativeDsp(
            boolean bypassed,
            boolean eqEnabled,
            double band0,
            double band1,
            double band2,
            double band3,
            double band4,
            boolean loudnessEnabled,
            double targetLufs,
            double tempo,
            int pitchSemitones,
            double crossfadeSec,
            boolean sleepEndOfTrack
        ) {
            runOnUiThread(() -> {
                Intent i = new Intent(MainActivity.this, NativeAudioService.class);
                i.setAction(NativeAudioService.ACTION_APPLY_DSP);
                i.putExtra("bypassed", bypassed);
                i.putExtra("eqEnabled", eqEnabled);
                i.putExtra("band0", (float) band0);
                i.putExtra("band1", (float) band1);
                i.putExtra("band2", (float) band2);
                i.putExtra("band3", (float) band3);
                i.putExtra("band4", (float) band4);
                i.putExtra("loudnessEnabled", loudnessEnabled);
                i.putExtra("targetLufs", (float) targetLufs);
                i.putExtra("tempo", (float) tempo);
                i.putExtra("pitchSemitones", pitchSemitones);
                i.putExtra("crossfadeSec", (float) crossfadeSec);
                i.putExtra("sleepEndOfTrack", sleepEndOfTrack);
                sendToNativeAudio(i);
            });
        }

        @JavascriptInterface
        public void pauseNativeAudio() {
            audioPlaying = false;
            runOnUiThread(() -> {
                releasePlaybackResources();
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

        @JavascriptInterface
        public void pickSafMusicFolder() {
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                    intent.addFlags(
                        Intent.FLAG_GRANT_READ_URI_PERMISSION |
                        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION |
                        Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
                    );
                    safFolderLauncher.launch(intent);
                } catch (Exception e) {
                    Log.w(TAG, "Failed launching SAF folder picker", e);
                }
            });
        }

        @JavascriptInterface
        public String listSafFolders() {
            return buildSafFoldersJson().toString();
        }

        @JavascriptInterface
        public boolean removeSafFolder(String treeUri) {
            return removePersistedSafFolder(treeUri);
        }

        @JavascriptInterface
        public String scanSafFolders() {
            return scanAllSafFoldersJson().toString();
        }

        @JavascriptInterface
        public String readSafHeaderBase64(String contentUri, int maxBytes) {
            int limit = Math.max(4096, Math.min(524288, maxBytes));
            try (InputStream is = getContentResolver().openInputStream(Uri.parse(contentUri))) {
                if (is == null) return "";
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int remaining = limit;
                while (remaining > 0) {
                    int n = is.read(buf, 0, Math.min(buf.length, remaining));
                    if (n <= 0) break;
                    out.write(buf, 0, n);
                    remaining -= n;
                }
                return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
            } catch (Exception e) {
                Log.w(TAG, "readSafHeaderBase64 failed for " + contentUri, e);
                return "";
            }
        }

        @JavascriptInterface
        public String consumePendingDiscordAuth() {
            String json = pendingNativeOAuthJson;
            pendingNativeOAuthJson = null;
            return json != null ? json : "";
        }

        @JavascriptInterface
        public String consumePendingProviderOAuth() {
            String json = pendingProviderOAuthJson;
            pendingProviderOAuthJson = null;
            return json != null ? json : "";
        }

        @JavascriptInterface
        public void setDiscordSdkToken(String applicationId, String accessToken) {
            long appId = 0L;
            if (applicationId != null && !applicationId.trim().isEmpty()) {
                try {
                    appId = Long.parseLong(applicationId.trim());
                } catch (NumberFormatException ignored) {
                }
            }
            DiscordPresenceManager.getInstance().configureToken(appId, accessToken);
        }

        @JavascriptInterface
        public void clearDiscordSdkToken() {
            DiscordPresenceManager.getInstance().clearToken();
        }

        @JavascriptInterface
        public void setDiscordPresenceEnabled(boolean enabled) {
            DiscordPresenceManager.getInstance().setEnabled(enabled);
        }

        @JavascriptInterface
        public void setDiscordDisplayOptions(
            String statusDisplay,
            String activityLayout,
            boolean showAlbum,
            boolean showTimestamps
        ) {
            DiscordPresenceManager.getInstance().setDisplayOptions(
                statusDisplay,
                activityLayout,
                showAlbum,
                showTimestamps
            );
        }

        @JavascriptInterface
        public String getDiscordSdkStatus() {
            return DiscordPresenceManager.getInstance().getStatusJson();
        }

        @JavascriptInterface
        public String getDeviceName() {
            try {
                String globalName = Settings.Global.getString(getContentResolver(), "device_name");
                if (globalName != null && !globalName.trim().isEmpty()) {
                    return globalName.trim();
                }
            } catch (Exception ignored) {
            }
            try {
                String btName = Settings.Secure.getString(getContentResolver(), "bluetooth_name");
                if (btName != null && !btName.trim().isEmpty()) {
                    return btName.trim();
                }
            } catch (Exception ignored) {
            }
            String mfg = Build.MANUFACTURER != null ? Build.MANUFACTURER.trim() : "";
            String model = Build.MODEL != null ? Build.MODEL.trim() : "";
            if (!model.isEmpty()) {
                if (!mfg.isEmpty() && !model.toLowerCase(Locale.ROOT).startsWith(mfg.toLowerCase(Locale.ROOT))) {
                    return mfg + " " + model;
                }
                return model;
            }
            return "Android Phone";
        }

        @JavascriptInterface
        public String getConnectedAudioOutput() {
            try {
                AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
                if (am == null) return "";
                AudioDeviceInfo[] outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
                if (outputs == null) return "";
                String hostName = getDeviceName();
                for (AudioDeviceInfo info : outputs) {
                    if (info == null) continue;
                    int type = info.getType();
                    boolean isBt = type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                        || type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                        || (Build.VERSION.SDK_INT >= 31 && (type == 26 || type == 27));
                    if (!isBt) continue;
                    CharSequence rawName = info.getProductName();
                    String name = rawName != null ? rawName.toString().trim() : "";
                    if (name.isEmpty() || name.equalsIgnoreCase(hostName)) continue;
                    JSONObject obj = new JSONObject();
                    obj.put("name", name);
                    obj.put("type", "bluetooth");
                    return obj.toString();
                }
            } catch (Exception e) {
                Log.w(TAG, "getConnectedAudioOutput warning: " + e.getMessage());
            }
            return "";
        }

        @JavascriptInterface
        public void openBluetoothSettings() {
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Settings.ACTION_BLUETOOTH_SETTINGS);
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(intent);
                } catch (Exception e) {
                    Log.w(TAG, "Failed opening Bluetooth settings", e);
                }
            });
        }
    }

    private void handleAuthDeepLink(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data == null) return;
        String scheme = data.getScheme() != null ? data.getScheme().toLowerCase(Locale.ROOT) : "";
        String host = data.getHost() != null ? data.getHost().toLowerCase(Locale.ROOT) : "";
        String path = data.getPath() != null ? data.getPath() : "";
        if ("cyanide".equals(scheme) && "auth".equals(host) && path.startsWith("/callback")) {
            String token = data.getQueryParameter("token");
            String refresh = data.getQueryParameter("refresh");
            if (refresh == null) refresh = data.getQueryParameter("refreshToken");
            String error = data.getQueryParameter("error");
            intent.setData(null);
            try {
                JSONObject detail = new JSONObject();
                detail.put("token", token != null ? token : JSONObject.NULL);
                detail.put("refreshToken", refresh != null ? refresh : JSONObject.NULL);
                detail.put("error", error != null ? error : JSONObject.NULL);
                detail.put("cancelled", false);
                pendingNativeOAuthJson = detail.toString();
            } catch (Exception ignored) {
            }
            dispatchNativeOAuthResult(token, refresh, error, false);
        } else if ("cyanide".equals(scheme) && "oauth".equals(host)) {
            String provider = path.startsWith("/google") ? "google" : path.startsWith("/spotify") ? "spotify" : path.startsWith("/lastfm") ? "lastfm" : "";
            if (!provider.isEmpty()) {
                String code = data.getQueryParameter("code");
                String token = data.getQueryParameter("token");
                String state = data.getQueryParameter("state");
                String error = data.getQueryParameter("error");
                intent.setData(null);
                try {
                    JSONObject detail = new JSONObject();
                    detail.put("provider", provider);
                    detail.put("code", code != null ? code : JSONObject.NULL);
                    detail.put("token", token != null ? token : JSONObject.NULL);
                    detail.put("state", state != null ? state : JSONObject.NULL);
                    detail.put("error", error != null ? error : JSONObject.NULL);
                    pendingProviderOAuthJson = detail.toString();
                    dispatchNativeProviderOAuthResult(detail);
                } catch (Exception ignored) {
                }
            }
        }
    }

    private void dispatchNativeProviderOAuthResult(JSONObject detail) {
        String payload = detail.toString();
        runOnUiThread(() -> {
            WebView webView = getBridge() != null ? getBridge().getWebView() : null;
            if (webView == null) return;
            try {
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('cyanide:native-provider-oauth', { detail: " + payload + " }));",
                    null
                );
            } catch (Exception e) {
                Log.w(TAG, "Failed dispatching provider OAuth result to WebView", e);
            }
        });
    }

    private void dispatchNativeOAuthResult(String token, String refreshToken, String error, boolean cancelled) {
        runOnUiThread(() -> {
            WebView webView = getBridge() != null ? getBridge().getWebView() : null;
            if (webView == null) return;
            try {
                JSONObject detail = new JSONObject();
                detail.put("token", token != null ? token : JSONObject.NULL);
                detail.put("refreshToken", refreshToken != null ? refreshToken : JSONObject.NULL);
                detail.put("error", error != null ? error : JSONObject.NULL);
                detail.put("cancelled", cancelled);
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('cyanide:native-oauth-result', { detail: " + detail.toString() + " }));",
                    null
                );
            } catch (Exception e) {
                Log.w(TAG, "Failed dispatching OAuth result to WebView", e);
            }
        });
    }

    private void dispatchSafFolderEvent(String uri) {
        runOnUiThread(() -> {
            WebView webView = getBridge() != null ? getBridge().getWebView() : null;
            if (webView != null) {
                String safe = uri.replace("\\", "\\\\").replace("\"", "\\\"");
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('cyanide:saf-folder-picked', { detail: \"" + safe + "\" }));",
                    null
                );
            }
        });
    }

    private SharedPreferences getSafPrefs() {
        return getSharedPreferences(PREFS_SAF_FOLDERS, Context.MODE_PRIVATE);
    }

    private JSONArray loadSafEntriesArray() {
        String raw = getSafPrefs().getString(KEY_SAF_URIS, "[]");
        try {
            return new JSONArray(raw);
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private void saveSafEntriesArray(JSONArray arr) {
        getSafPrefs().edit().putString(KEY_SAF_URIS, arr.toString()).apply();
    }

    private void persistSafFolderUri(Uri treeUri) {
        String s = treeUri.toString();
        JSONArray arr = loadSafEntriesArray();
        for (int i = 0; i < arr.length(); i++) {
            JSONObject obj = arr.optJSONObject(i);
            if (obj != null && s.equals(obj.optString("uri"))) return;
        }
        String name = treeUri.getLastPathSegment();
        if (name != null && name.contains(":")) {
            name = name.substring(name.indexOf(':') + 1);
        }
        if (name == null || name.isEmpty()) name = "Music Folder";
        try {
            JSONObject entry = new JSONObject();
            entry.put("uri", s);
            entry.put("name", name);
            entry.put("addedAt", System.currentTimeMillis());
            arr.put(entry);
            saveSafEntriesArray(arr);
        } catch (Exception ignored) {
        }
    }

    private boolean removePersistedSafFolder(String treeUri) {
        if (treeUri == null) return false;
        try {
            getContentResolver().releasePersistableUriPermission(Uri.parse(treeUri), Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Exception ignored) {
        }
        JSONArray arr = loadSafEntriesArray();
        JSONArray next = new JSONArray();
        boolean removed = false;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject obj = arr.optJSONObject(i);
            if (obj != null && treeUri.equals(obj.optString("uri"))) {
                removed = true;
            } else if (obj != null) {
                next.put(obj);
            }
        }
        saveSafEntriesArray(next);
        return removed;
    }

    private boolean isSafPermissionValid(String treeUriStr) {
        for (android.content.UriPermission perm : getContentResolver().getPersistedUriPermissions()) {
            if (perm.isReadPermission() && perm.getUri().toString().equals(treeUriStr)) {
                return true;
            }
        }
        return false;
    }

    private JSONArray buildSafFoldersJson() {
        JSONArray arr = loadSafEntriesArray();
        JSONArray out = new JSONArray();
        for (int i = 0; i < arr.length(); i++) {
            JSONObject obj = arr.optJSONObject(i);
            if (obj == null) continue;
            try {
                JSONObject item = new JSONObject(obj.toString());
                item.put("available", isSafPermissionValid(obj.optString("uri")));
                out.put(item);
            } catch (Exception ignored) {
            }
        }
        return out;
    }

    private static boolean isSupportedAudioName(String name, String mime) {
        if (name != null) {
            int dot = name.lastIndexOf('.');
            if (dot >= 0) {
                String ext = name.substring(dot + 1).toLowerCase(Locale.ROOT);
                switch (ext) {
                    case "flac":
                    case "alac":
                    case "m4a":
                    case "wav":
                    case "aif":
                    case "aiff":
                    case "mp3":
                    case "aac":
                    case "ogg":
                    case "opus":
                    case "oga":
                    case "wma":
                        return true;
                }
            }
        }
        return mime != null && mime.toLowerCase(Locale.ROOT).startsWith("audio/");
    }

    private JSONObject scanAllSafFoldersJson() {
        JSONArray folders = buildSafFoldersJson();
        JSONArray files = new JSONArray();
        for (int i = 0; i < folders.length(); i++) {
            JSONObject folder = folders.optJSONObject(i);
            if (folder == null || !folder.optBoolean("available", false)) continue;
            String uriStr = folder.optString("uri");
            try {
                Uri treeUri = Uri.parse(uriStr);
                String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                collectSafAudioRecursive(treeUri, rootDocId, uriStr, files, 0);
            } catch (Exception e) {
                Log.w(TAG, "SAF scan failed for " + uriStr, e);
            }
        }
        JSONObject result = new JSONObject();
        try {
            result.put("folders", folders);
            result.put("files", files);
        } catch (Exception ignored) {
        }
        return result;
    }

    private void collectSafAudioRecursive(Uri treeUri, String parentDocId, String folderUri, JSONArray files, int depth) {
        if (depth > 8 || files.length() >= 4000) return;
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        String[] projection = new String[] {
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE
        };
        try (Cursor c = getContentResolver().query(childrenUri, projection, null, null, null)) {
            if (c == null) return;
            while (c.moveToNext()) {
                String docId = c.getString(0);
                String name = c.getString(1);
                String mime = c.getString(2);
                long size = c.getLong(3);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    collectSafAudioRecursive(treeUri, docId, folderUri, files, depth + 1);
                } else if (isSupportedAudioName(name, mime)) {
                    Uri fileUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                    JSONObject rec = new JSONObject();
                    rec.put("folderUri", folderUri);
                    rec.put("uri", fileUri.toString());
                    rec.put("name", name != null ? name : "audio");
                    rec.put("mimeType", mime != null ? mime : "");
                    rec.put("size", size);
                    files.put(rec);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed querying SAF children in " + parentDocId, e);
        }
    }
}
