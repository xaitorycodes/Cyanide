package xyz.f00lish.cyanide;

import android.os.SystemClock;
import android.util.Log;
import org.json.JSONObject;

/**
 * Coordinates Discord Social SDK Rich Presence on Android.
 * Bridges playback events from NativeAudioService and OAuth2 bearer tokens
 * from MainActivity into libcyanide_discord_jni.so (+ libdiscord_partner_sdk.so when bundled).
 */
public final class DiscordPresenceManager {
    private static final String TAG = "CyanideDiscord";
    private static final DiscordPresenceManager INSTANCE = new DiscordPresenceManager();
    private static final boolean JNI_LOADED;

    static {
        try {
            System.loadLibrary("discord_partner_sdk");
        } catch (UnsatisfiedLinkError ignored) {
            // Expected when libdiscord_partner_sdk.so has not been placed into jniLibs yet.
        }
        boolean loaded = false;
        try {
            System.loadLibrary("cyanide_discord_jni");
            loaded = true;
        } catch (UnsatisfiedLinkError e) {
            Log.w(TAG, "cyanide_discord_jni failed to load: " + e.getMessage());
        }
        JNI_LOADED = loaded;
    }

    private DiscordPresenceManager() {}

    public static DiscordPresenceManager getInstance() {
        return INSTANCE;
    }

    private boolean enabled = true;
    private long applicationId = 0L;
    private String accessToken = "";
    private boolean sdkConnected = false;

    private boolean hasActiveTrack = false;
    private String trackTitle = "";
    private String trackArtist = "";
    private String trackAlbum = "";
    private String trackArtworkUrl = "";
    private long trackPositionMs = 0L;
    private long trackDurationMs = 0L;
    private long snapshotElapsedMs = 0L;
    private String lastPushKey = "";
    private long lastPushElapsedMs = 0L;
    private long lastPushPositionMs = 0L;

    private String statusDisplay = "artist";
    private String activityLayout = "artist_first";
    private boolean showAlbum = true;
    private boolean showTimestamps = true;

    public synchronized void configureToken(long appId, String token) {
        String cleanToken = token != null ? token.trim() : "";
        if (appId <= 0L || cleanToken.isEmpty()) {
            clearToken();
            return;
        }
        boolean tokenChanged = (this.applicationId != appId) || !cleanToken.equals(this.accessToken);
        this.applicationId = appId;
        this.accessToken = cleanToken;

        if (enabled) {
            if (tokenChanged || !sdkConnected) {
                connectNativeLocked();
            }
            if (hasActiveTrack) {
                pushActiveTrackLocked(true);
            }
        }
    }

    public synchronized void clearToken() {
        this.accessToken = "";
        this.sdkConnected = false;
        this.lastPushKey = "";
        if (JNI_LOADED) {
            try {
                nativeClearRichPresence();
                nativeDisconnect();
            } catch (Throwable t) {
                Log.w(TAG, "clearToken native error: " + t.getMessage());
            }
        }
    }

    public synchronized void setEnabled(boolean nextEnabled) {
        if (this.enabled == nextEnabled) {
            return;
        }
        this.enabled = nextEnabled;
        if (!nextEnabled) {
            this.sdkConnected = false;
            this.lastPushKey = "";
            if (JNI_LOADED) {
                try {
                    nativeClearRichPresence();
                    nativeDisconnect();
                } catch (Throwable t) {
                    Log.w(TAG, "disable presence native error: " + t.getMessage());
                }
            }
        } else if (applicationId > 0L && !accessToken.isEmpty()) {
            connectNativeLocked();
            if (hasActiveTrack) {
                pushActiveTrackLocked(true);
            }
        }
    }

    public synchronized void setDisplayOptions(
        String nextStatusDisplay,
        String nextActivityLayout,
        boolean nextShowAlbum,
        boolean nextShowTimestamps
    ) {
        String normDisplay = "song".equals(nextStatusDisplay) || "app".equals(nextStatusDisplay)
            ? nextStatusDisplay
            : "artist";
        String normLayout = "song_first".equals(nextActivityLayout) ? "song_first" : "artist_first";
        if (normDisplay.equals(this.statusDisplay)
            && normLayout.equals(this.activityLayout)
            && this.showAlbum == nextShowAlbum
            && this.showTimestamps == nextShowTimestamps) {
            return;
        }
        this.statusDisplay = normDisplay;
        this.activityLayout = normLayout;
        this.showAlbum = nextShowAlbum;
        this.showTimestamps = nextShowTimestamps;
        this.lastPushKey = "";
        if (enabled && hasActiveTrack && sdkConnected) {
            pushActiveTrackLocked(true);
        }
    }

    public synchronized void onTrackPlaying(
        String title,
        String artist,
        String album,
        String artworkUrl,
        long positionMs,
        long durationMs
    ) {
        String cleanTitle = title != null ? title.trim() : "";
        if (cleanTitle.isEmpty()) cleanTitle = "Cyanide";

        String cleanAlbum = sanitizeAlbum(album);
        this.hasActiveTrack = true;
        this.trackTitle = cleanTitle;
        this.trackArtist = artist != null ? artist.trim() : "";
        this.trackAlbum = cleanAlbum;
        this.trackArtworkUrl = artworkUrl != null ? artworkUrl.trim() : "";
        this.trackPositionMs = Math.max(0L, positionMs);
        this.trackDurationMs = Math.max(0L, durationMs);
        this.snapshotElapsedMs = SystemClock.elapsedRealtime();

        if (!enabled || applicationId <= 0L || accessToken.isEmpty()) {
            return;
        }
        if (!sdkConnected) {
            connectNativeLocked();
        }
        pushActiveTrackLocked(false);
    }

    public synchronized void onTrackPausedOrStopped() {
        this.hasActiveTrack = false;
        this.lastPushKey = "";
        if (JNI_LOADED && sdkConnected) {
            try {
                nativeClearRichPresence();
            } catch (Throwable t) {
                Log.w(TAG, "nativeClearRichPresence failed: " + t.getMessage());
            }
        }
    }

    public synchronized void onServiceDestroyed() {
        this.hasActiveTrack = false;
        this.sdkConnected = false;
        this.lastPushKey = "";
        if (JNI_LOADED) {
            try {
                nativeClearRichPresence();
                nativeDisconnect();
            } catch (Throwable t) {
                Log.w(TAG, "onServiceDestroyed native error: " + t.getMessage());
            }
        }
    }

    public synchronized String getStatusJson() {
        JSONObject out = new JSONObject();
        try {
            out.put("jniLoaded", JNI_LOADED);
            out.put("enabled", enabled);
            out.put("hasToken", applicationId > 0L && !accessToken.isEmpty());
            if (JNI_LOADED) {
                JSONObject nativeStatus = new JSONObject(nativeGetStatus());
                out.put("sdkBundled", nativeStatus.optBoolean("sdkBundled", false));
                out.put("connected", nativeStatus.optBoolean("connected", false));
                out.put("status", nativeStatus.optString("status", "idle"));
                out.put("error", nativeStatus.optString("error", ""));
            } else {
                out.put("sdkBundled", false);
                out.put("connected", false);
                out.put("status", "jni_unavailable");
                out.put("error", "Native JNI library did not load.");
            }
        } catch (Exception e) {
            return "{\"jniLoaded\":false,\"sdkBundled\":false,\"connected\":false,\"status\":\"error\"}";
        }
        return out.toString();
    }

    private void connectNativeLocked() {
        if (!JNI_LOADED || applicationId <= 0L || accessToken.isEmpty()) return;
        sdkConnected = true;
        try {
            nativeConnect(applicationId, accessToken);
        } catch (Throwable t) {
            sdkConnected = false;
            Log.w(TAG, "nativeConnect failed: " + t.getMessage());
        }
    }

    private void pushActiveTrackLocked(boolean force) {
        if (!JNI_LOADED || !enabled || !hasActiveTrack || applicationId <= 0L || accessToken.isEmpty()) {
            return;
        }
        long nowElapsed = SystemClock.elapsedRealtime();
        long nowWallMs = System.currentTimeMillis();
        String key = trackTitle + "|" + trackArtist + "|" + trackAlbum + "|" + trackArtworkUrl + "|" + trackDurationMs
            + "|" + statusDisplay + "|" + activityLayout + "|" + showAlbum + "|" + showTimestamps;

        boolean metadataChanged = !key.equals(lastPushKey);
        long projectedPosMs = lastPushPositionMs + Math.max(0L, nowElapsed - lastPushElapsedMs);
        boolean seekedOrDrifted = Math.abs(trackPositionMs - projectedPosMs) > 3500L;
        if (!force && !metadataChanged && !seekedOrDrifted) {
            return;
        }

        long startEpochMs = showTimestamps ? Math.max(1000L, nowWallMs - trackPositionMs) : 0L;
        long endEpochMs = (showTimestamps && trackDurationMs > 0L) ? (startEpochMs + trackDurationMs) : 0L;

        String cleanArtist = trackArtist.isEmpty() ? "Unknown Artist" : trackArtist;
        boolean artistFirst = !"song_first".equals(activityLayout);
        String detailsOut = artistFirst ? cleanArtist : trackTitle;
        String stateOut = artistFirst ? trackTitle : cleanArtist;
        int displayType;
        if ("app".equals(statusDisplay)) {
            displayType = 0;
        } else if ("song".equals(statusDisplay)) {
            displayType = artistFirst ? 1 : 2;
        } else {
            displayType = artistFirst ? 2 : 1;
        }
        String albumOut = showAlbum ? trackAlbum : "";

        lastPushKey = key;
        lastPushElapsedMs = nowElapsed;
        lastPushPositionMs = trackPositionMs;

        try {
            nativeUpdateRichPresence(
                detailsOut,
                stateOut,
                albumOut,
                trackArtworkUrl,
                startEpochMs,
                endEpochMs,
                displayType
            );
        } catch (Throwable t) {
            Log.w(TAG, "nativeUpdateRichPresence failed: " + t.getMessage());
        }
    }

    private static String sanitizeAlbum(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return "";
        String lower = trimmed.toLowerCase(java.util.Locale.ROOT);
        if ("liked music".equals(lower)
            || "liked songs".equals(lower)
            || "youtube playlist".equals(lower)
            || "youtube music".equals(lower)
            || "youtube".equals(lower)
            || "cyanide".equals(lower)
            || "single".equals(lower)
            || "unknown album".equals(lower)
            || "unknown".equals(lower)) {
            return "";
        }
        return trimmed;
    }

    private static native boolean nativeIsSdkBundled();
    private static native void nativeConnect(long applicationId, String accessToken);
    private static native void nativeUpdateRichPresence(
        String details,
        String state,
        String album,
        String artworkUrl,
        long startEpochMs,
        long endEpochMs,
        int statusDisplayType
    );
    private static native void nativeClearRichPresence();
    private static native void nativeDisconnect();
    private static native String nativeGetStatus();
}
