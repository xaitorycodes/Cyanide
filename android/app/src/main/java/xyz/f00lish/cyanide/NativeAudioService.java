package xyz.f00lish.cyanide;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.PlaybackParams;
import android.media.audiofx.Equalizer;
import android.media.audiofx.LoudnessEnhancer;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.media.app.NotificationCompat.MediaStyle;
import androidx.media.session.MediaButtonReceiver;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Single authoritative native Android MediaSession, Foreground Service,
 * Dual-MediaPlayer gapless/crossfade engine, and hardware AudioFX pipeline for Cyanide.
 *
 * Supports two mutually exclusive engines without AudioFocus conflict:
 * 1. Direct native MediaPlayer streaming (local audio proxy URL, background/lockscreen ready,
 *    gapless setNextMediaPlayer / overlapping crossfade, Equalizer, LoudnessEnhancer, PlaybackParams).
 * 2. External WebView mirror mode (when iframe fallback plays in Chromium WebView):
 *    NativeAudioService owns the MediaSession + notification + lock-screen/Bluetooth
 *    controls while letting Chromium manage AudioFocus exclusively.
 */
public class NativeAudioService extends Service {
    private static final String TAG = "CyanideAudio";
    public static final String CHANNEL_ID = "cyanide_media_playback";
    public static final int NOTIFICATION_ID = 4301;

    public static final String ACTION_PLAY_URL = "xyz.f00lish.cyanide.NATIVE_PLAY_URL";
    public static final String ACTION_PREPARE_NEXT = "xyz.f00lish.cyanide.NATIVE_PREPARE_NEXT";
    public static final String ACTION_CLEAR_NEXT = "xyz.f00lish.cyanide.NATIVE_CLEAR_NEXT";
    public static final String ACTION_APPLY_DSP = "xyz.f00lish.cyanide.NATIVE_APPLY_DSP";
    public static final String ACTION_PAUSE = "xyz.f00lish.cyanide.NATIVE_PAUSE";
    public static final String ACTION_RESUME = "xyz.f00lish.cyanide.NATIVE_RESUME";
    public static final String ACTION_SEEK = "xyz.f00lish.cyanide.NATIVE_SEEK";
    public static final String ACTION_SET_VOLUME = "xyz.f00lish.cyanide.NATIVE_SET_VOLUME";
    public static final String ACTION_STOP = "xyz.f00lish.cyanide.NATIVE_STOP";
    public static final String ACTION_PREV = "xyz.f00lish.cyanide.NATIVE_PREV";
    public static final String ACTION_NEXT = "xyz.f00lish.cyanide.NATIVE_NEXT";
    public static final String ACTION_SYNC_EXTERNAL = "xyz.f00lish.cyanide.NATIVE_SYNC_EXTERNAL";
    public static final String ACTION_UPDATE_META = "xyz.f00lish.cyanide.NATIVE_UPDATE_META";
    public static final String ACTION_TOGGLE_LIKE = "xyz.f00lish.cyanide.NATIVE_TOGGLE_LIKE";
    public static final String ACTION_CYCLE_REPEAT = "xyz.f00lish.cyanide.NATIVE_CYCLE_REPEAT";

    private static final String CUSTOM_ACTION_LIKE = "CUSTOM_LIKE";
    private static final String CUSTOM_ACTION_REPEAT = "CUSTOM_REPEAT";
    private static final int[] STANDARD_BAND_HZ = new int[] { 60, 230, 910, 3600, 14000 };

    private MediaPlayer mediaPlayer;
    private MediaPlayer nextPlayer;
    private Equalizer hardwareEq;
    private LoudnessEnhancer loudnessEnhancer;
    private MediaSessionCompat mediaSession;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;
    private PowerManager.WakeLock wakeLock;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService artExecutor = Executors.newSingleThreadExecutor();

    private boolean externalEngine = false;
    private boolean externalPlaying = false;
    private long externalPosMs = 0L;
    private boolean isForeground = false;

    private boolean prepared = false;
    private boolean playWhenReady = true;
    private boolean pausedByTransientLoss = false;
    private boolean noisyRegistered = false;
    private boolean playbackParamsTouched = false;
    private float currentVolume = 1.0f;
    private int activePlaySeq = 0;
    private boolean completionDispatched = false;

    private String currentTitle = "Cyanide";
    private String currentArtist = "";
    private String currentAlbum = "";
    private String currentArtworkUrl = "";
    private Bitmap currentArtworkBitmap = null;
    private long currentDurationMs = 0L;
    private boolean currentLiked = false;
    private String currentRepeatMode = "off";
    private float currentLoudnessDb = Float.NaN;

    // Standby gapless / crossfade deck state
    private boolean nextPrepared = false;
    private boolean crossfadeActive = false;
    private long crossfadeStartMs = 0L;
    private long crossfadeDurationMs = 0L;
    private String nextTrackId = "";
    private int nextPlaySeq = 0;
    private String nextTitle = "";
    private String nextArtist = "";
    private String nextAlbum = "";
    private String nextArtworkUrl = "";
    private long nextDurationMs = 0L;
    private float nextLoudnessDb = Float.NaN;

    // Native DSP configuration
    private boolean dspBypassed = false;
    private boolean dspEqEnabled = true;
    private final float[] dspBandGainsDb = new float[] { 0f, 0f, 0f, 0f, 0f };
    private boolean dspLoudnessEnabled = false;
    private float dspTargetLufs = -14f;
    private float dspTempo = 1.0f;
    private int dspPitchSemitones = 0;
    private float dspCrossfadeSec = 0f;
    private boolean sleepEndOfTrack = false;

    private final Runnable completionIdleTimeout = () -> {
        if (!externalEngine && completionDispatched) {
            Log.d(TAG, "completionIdleTimeout: no next track started within 8s -> settling to paused");
            releaseWakeLock();
            DiscordPresenceManager.getInstance().onTrackPausedOrStopped();
            updateSessionPlaybackState(PlaybackStateCompat.STATE_PAUSED, currentDurationMs);
            updateNotification(false);
        }
    };

    private final Runnable crossfadeTicker = new Runnable() {
        @Override
        public void run() {
            if (!crossfadeActive || mediaPlayer == null || nextPlayer == null || !nextPrepared) {
                crossfadeActive = false;
                return;
            }
            long elapsed = SystemClock.elapsedRealtime() - crossfadeStartMs;
            float p = crossfadeDurationMs > 0
                ? Math.max(0f, Math.min(1f, (float) elapsed / (float) crossfadeDurationMs))
                : 1f;
            double angle = p * (Math.PI / 2.0);
            float outCurve = (float) Math.cos(angle);
            float inCurve = (float) Math.sin(angle);

            float outNorm = computeAttenuationMultiplier(currentLoudnessDb);
            float inNorm = computeAttenuationMultiplier(nextLoudnessDb);
            try {
                float outVol = Math.max(0.001f, currentVolume * outNorm * outCurve);
                float inVol = Math.max(0.001f, currentVolume * inNorm * inCurve);
                mediaPlayer.setVolume(outVol, outVol);
                nextPlayer.setVolume(inVol, inVol);
            } catch (Exception ignored) {
            }

            if (p >= 1f) {
                promoteNextPlayer("crossfade_advance");
                return;
            }
            handler.postDelayed(this, 50);
        }
    };

    private final Runnable positionTicker = new Runnable() {
        @Override
        public void run() {
            if (!externalEngine && mediaPlayer != null && prepared) {
                try {
                    boolean playing = mediaPlayer.isPlaying();
                    long posMs = Math.max(0, mediaPlayer.getCurrentPosition());
                    long durMs = Math.max(currentDurationMs, mediaPlayer.getDuration());
                    if (durMs > 0) currentDurationMs = durMs;
                    MainActivity.dispatchNativeAudioEvent("time", posMs / 1000.0, durMs / 1000.0, playing, activePlaySeq);
                    if (playing) {
                        maybeBeginNativeCrossfade(posMs, durMs);
                        handler.postDelayed(this, 250);
                    }
                } catch (Exception ignored) {
                }
            }
        }
    };

    private final AudioManager.OnAudioFocusChangeListener focusListener = focusChange -> {
        if (externalEngine) return;
        if (focusChange == AudioManager.AUDIOFOCUS_LOSS) {
            pausedByTransientLoss = false;
            pauseInternal(true);
        } else if (focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            if (mediaPlayer != null && prepared && mediaPlayer.isPlaying()) {
                pausedByTransientLoss = true;
                pauseInternal(true);
            }
        } else if (focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
            if (mediaPlayer != null && prepared) {
                float mul = computeAttenuationMultiplier(currentLoudnessDb);
                mediaPlayer.setVolume(currentVolume * mul * 0.25f, currentVolume * mul * 0.25f);
            }
        } else if (focusChange == AudioManager.AUDIOFOCUS_GAIN) {
            if (mediaPlayer != null && prepared) {
                float mul = computeAttenuationMultiplier(currentLoudnessDb);
                mediaPlayer.setVolume(currentVolume * mul, currentVolume * mul);
            }
            if (pausedByTransientLoss) {
                pausedByTransientLoss = false;
                resumeInternal(true);
            }
        }
    };

    private final BroadcastReceiver noisyReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                Log.d(TAG, "NativeAudioService: headphones/Bluetooth disconnected -> pausing");
                pauseInternal(true);
            }
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Cyanide::NativeMedia");
            wakeLock.setReferenceCounted(false);
        }
        createNotificationChannel();
        initMediaSession();
    }

    private void initMediaSession() {
        ComponentName mbrComponent = new ComponentName(this, MediaButtonReceiver.class);
        PendingIntent mbrPendingIntent = MediaButtonReceiver.buildMediaButtonPendingIntent(
            this,
            PlaybackStateCompat.ACTION_PLAY_PAUSE
        );
        mediaSession = new MediaSessionCompat(this, "CyanideMediaSession", mbrComponent, mbrPendingIntent);
        mediaSession.setCallback(new MediaSessionCompat.Callback() {
            @Override
            public void onPlay() {
                if (externalEngine) {
                    MainActivity.dispatchAudioCommand("resume");
                } else {
                    resumeInternal(true);
                }
            }

            @Override
            public void onPause() {
                if (externalEngine) {
                    MainActivity.dispatchAudioCommand("pause");
                } else {
                    pauseInternal(true);
                }
            }

            @Override
            public void onSkipToNext() {
                MainActivity.dispatchAudioCommand("next");
            }

            @Override
            public void onSkipToPrevious() {
                MainActivity.dispatchAudioCommand("prev");
            }

            @Override
            public void onSeekTo(long pos) {
                if (externalEngine) {
                    externalPosMs = Math.max(0L, pos);
                    updateSessionPlaybackState(
                        externalPlaying ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED,
                        externalPosMs
                    );
                    MainActivity.dispatchNativeSeek(pos / 1000.0);
                } else {
                    seekInternal(pos, false);
                }
            }

            @Override
            public void onStop() {
                if (externalEngine) {
                    MainActivity.dispatchAudioCommand("stop");
                }
                stopInternal();
            }

            @Override
            public void onCustomAction(String action, Bundle extras) {
                if (CUSTOM_ACTION_LIKE.equals(action)) {
                    MainActivity.dispatchAudioCommand("toggleLike");
                } else if (CUSTOM_ACTION_REPEAT.equals(action)) {
                    MainActivity.dispatchAudioCommand("cycleRepeat");
                }
            }
        });
        mediaSession.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) return START_NOT_STICKY;
        if (mediaSession != null) {
            MediaButtonReceiver.handleIntent(mediaSession, intent);
        }
        String action = intent.getAction();
        if (action == null) return START_NOT_STICKY;

        switch (action) {
            case ACTION_PLAY_URL: {
                handler.removeCallbacks(completionIdleTimeout);
                clearNextPlayerInternal();
                externalEngine = false;
                externalPlaying = false;
                playWhenReady = true;
                int seq = intent.getIntExtra("playSeq", activePlaySeq + 1);
                activePlaySeq = seq;
                completionDispatched = false;
                String url = intent.getStringExtra("url");
                currentTitle = safe(intent.getStringExtra("title"), "Cyanide");
                currentArtist = safe(intent.getStringExtra("artist"), "");
                currentAlbum = safe(intent.getStringExtra("album"), "");
                currentLiked = intent.getBooleanExtra("liked", currentLiked);
                String rep = intent.getStringExtra("repeatMode");
                if (rep != null && !rep.isEmpty()) currentRepeatMode = rep;
                String artUrl = safe(intent.getStringExtra("artworkUrl"), "");
                currentDurationMs = (long) (intent.getDoubleExtra("durationSec", 0) * 1000.0);
                currentLoudnessDb = intent.getFloatExtra("loudnessDb", Float.NaN);
                if (mediaSession != null && !mediaSession.isActive()) {
                    mediaSession.setActive(true);
                }
                MainActivity.setAudioPlayingState(true);
                updateArtworkIfNeeded(artUrl);
                if (url != null && !url.isEmpty()) {
                    Log.d(TAG, "ACTION_PLAY_URL seq=" + seq + " title=" + currentTitle);
                    updateSessionMetadata();
                    updateSessionPlaybackState(PlaybackStateCompat.STATE_BUFFERING, 0);
                    startForegroundNow(true);
                    playStreamUrl(url, seq);
                }
                break;
            }
            case ACTION_PREPARE_NEXT: {
                if (externalEngine || sleepEndOfTrack || "one".equals(currentRepeatMode)) break;
                String url = intent.getStringExtra("url");
                String trackId = safe(intent.getStringExtra("trackId"), "");
                int seq = intent.getIntExtra("playSeq", activePlaySeq + 1);
                String title = safe(intent.getStringExtra("title"), "Cyanide");
                String artist = safe(intent.getStringExtra("artist"), "");
                String album = safe(intent.getStringExtra("album"), "");
                String artUrl = safe(intent.getStringExtra("artworkUrl"), "");
                long durMs = (long) (intent.getDoubleExtra("durationSec", 0) * 1000.0);
                float loudnessDb = intent.getFloatExtra("loudnessDb", Float.NaN);
                if (url != null && !url.isEmpty() && !trackId.isEmpty()) {
                    prepareNextStreamUrl(url, trackId, seq, title, artist, album, artUrl, durMs, loudnessDb);
                }
                break;
            }
            case ACTION_CLEAR_NEXT:
                clearNextPlayerInternal();
                break;
            case ACTION_APPLY_DSP: {
                dspBypassed = intent.getBooleanExtra("bypassed", false);
                dspEqEnabled = intent.getBooleanExtra("eqEnabled", true);
                dspBandGainsDb[0] = intent.getFloatExtra("band0", 0f);
                dspBandGainsDb[1] = intent.getFloatExtra("band1", 0f);
                dspBandGainsDb[2] = intent.getFloatExtra("band2", 0f);
                dspBandGainsDb[3] = intent.getFloatExtra("band3", 0f);
                dspBandGainsDb[4] = intent.getFloatExtra("band4", 0f);
                dspLoudnessEnabled = intent.getBooleanExtra("loudnessEnabled", false);
                dspTargetLufs = intent.getFloatExtra("targetLufs", -14f);
                dspTempo = Math.max(0.5f, Math.min(2.0f, intent.getFloatExtra("tempo", 1.0f)));
                dspPitchSemitones = Math.max(-6, Math.min(6, intent.getIntExtra("pitchSemitones", 0)));
                dspCrossfadeSec = Math.max(0f, Math.min(12f, intent.getFloatExtra("crossfadeSec", 0f)));
                sleepEndOfTrack = intent.getBooleanExtra("sleepEndOfTrack", false);
                if (sleepEndOfTrack || "one".equals(currentRepeatMode)) {
                    clearNextPlayerInternal();
                } else {
                    syncNextMediaPlayerAttachment();
                }
                if (!externalEngine && mediaPlayer != null && prepared) {
                    applyAllDspToActivePlayer();
                }
                break;
            }
            case ACTION_SYNC_EXTERNAL: {
                clearNextPlayerInternal();
                externalEngine = true;
                handler.removeCallbacks(positionTicker);
                if (mediaPlayer != null || prepared) {
                    prepared = false;
                    releaseMediaPlayer();
                    abandonAudioFocus();
                }
                externalPlaying = intent.getBooleanExtra("playing", false);
                currentTitle = safe(intent.getStringExtra("title"), "Cyanide");
                currentArtist = safe(intent.getStringExtra("artist"), "");
                currentAlbum = safe(intent.getStringExtra("album"), "");
                currentLiked = intent.getBooleanExtra("liked", false);
                currentRepeatMode = safe(intent.getStringExtra("repeatMode"), "off");
                externalPosMs = Math.max(0L, (long) (intent.getDoubleExtra("positionSec", 0) * 1000.0));
                currentDurationMs = Math.max(0L, (long) (intent.getDoubleExtra("durationSec", 0) * 1000.0));
                String artUrl = safe(intent.getStringExtra("artworkUrl"), "");
                if (mediaSession != null && !mediaSession.isActive()) {
                    mediaSession.setActive(true);
                }
                MainActivity.setAudioPlayingState(externalPlaying);
                updateArtworkIfNeeded(artUrl);
                if (externalPlaying) {
                    acquireWakeLock();
                    registerNoisyReceiver();
                } else {
                    releaseWakeLock();
                }
                updateSessionMetadata();
                updateSessionPlaybackState(
                    externalPlaying ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED,
                    externalPosMs
                );
                if (externalPlaying) {
                    notifyDiscordPlaying(externalPosMs);
                } else {
                    DiscordPresenceManager.getInstance().onTrackPausedOrStopped();
                }
                if (externalPlaying || isForeground) {
                    startForegroundNow(externalPlaying);
                }
                break;
            }
            case ACTION_UPDATE_META: {
                currentLiked = intent.getBooleanExtra("liked", currentLiked);
                String rep = intent.getStringExtra("repeatMode");
                if (rep != null && !rep.isEmpty()) currentRepeatMode = rep;
                if ("one".equals(currentRepeatMode)) clearNextPlayerInternal();
                if (intent.hasExtra("title")) currentTitle = safe(intent.getStringExtra("title"), currentTitle);
                if (intent.hasExtra("artist")) currentArtist = safe(intent.getStringExtra("artist"), currentArtist);
                if (intent.hasExtra("album")) currentAlbum = safe(intent.getStringExtra("album"), currentAlbum);
                boolean activePlaying = externalEngine ? externalPlaying : safeIsPlaying();
                boolean startingNative = !externalEngine && playWhenReady && !prepared && mediaPlayer != null;
                long posMs = externalEngine ? externalPosMs : safeGetPosition();
                updateSessionMetadata();
                if (startingNative) {
                    updateSessionPlaybackState(PlaybackStateCompat.STATE_BUFFERING, 0);
                    if (isForeground) updateNotification(true);
                } else {
                    updateSessionPlaybackState(
                        activePlaying ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED,
                        posMs
                    );
                    if (activePlaying) {
                        notifyDiscordPlaying(posMs);
                    }
                    if (isForeground) updateNotification(activePlaying);
                }
                break;
            }
            case ACTION_PAUSE:
                pauseInternal(intent.getBooleanExtra("notifyJs", false));
                break;
            case ACTION_RESUME:
                resumeInternal(intent.getBooleanExtra("notifyJs", false));
                break;
            case ACTION_SEEK: {
                long posMs = (long) (intent.getDoubleExtra("positionSec", 0) * 1000.0);
                boolean autoPlay = intent.getBooleanExtra("autoPlay", false);
                seekInternal(posMs, autoPlay);
                break;
            }
            case ACTION_SET_VOLUME: {
                currentVolume = Math.max(0f, Math.min(1f, intent.getFloatExtra("volume", 1f)));
                if (!externalEngine && mediaPlayer != null && prepared && !crossfadeActive) {
                    float mul = computeAttenuationMultiplier(currentLoudnessDb);
                    mediaPlayer.setVolume(currentVolume * mul, currentVolume * mul);
                }
                break;
            }
            case ACTION_PREV:
                MainActivity.dispatchAudioCommand("prev");
                break;
            case ACTION_NEXT:
                MainActivity.dispatchAudioCommand("next");
                break;
            case ACTION_TOGGLE_LIKE:
                MainActivity.dispatchAudioCommand("toggleLike");
                break;
            case ACTION_CYCLE_REPEAT:
                MainActivity.dispatchAudioCommand("cycleRepeat");
                break;
            case ACTION_STOP:
                stopInternal();
                break;
        }
        return START_NOT_STICKY;
    }

    private float computeGainDeltaDb(float ytLoudnessDb) {
        if (dspBypassed || !dspLoudnessEnabled || Float.isNaN(ytLoudnessDb)) {
            return 0f;
        }
        float measuredLufs = -14.0f + ytLoudnessDb;
        float clampedTarget = Math.max(-20f, Math.min(-11f, dspTargetLufs));
        float delta = clampedTarget - measuredLufs;
        return Math.max(-12f, Math.min(6f, delta));
    }

    private float computeAttenuationMultiplier(float ytLoudnessDb) {
        float delta = computeGainDeltaDb(ytLoudnessDb);
        if (delta >= 0f) return 1.0f;
        return (float) Math.pow(10.0, delta / 20.0);
    }

    private float effectiveTempo() {
        return Math.max(0.5f, Math.min(2.0f, dspTempo));
    }

    private float effectivePitch() {
        return Math.max(0.5f, Math.min(2.0f, (float) Math.pow(2.0, dspPitchSemitones / 12.0)));
    }

    private void releaseAudioEffects() {
        if (hardwareEq != null) {
            try {
                hardwareEq.release();
            } catch (Exception ignored) {
            }
            hardwareEq = null;
        }
        if (loudnessEnhancer != null) {
            try {
                loudnessEnhancer.release();
            } catch (Exception ignored) {
            }
            loudnessEnhancer = null;
        }
    }

    private void ensureAudioEffectsAttached(MediaPlayer mp) {
        if (mp == null) return;
        int sessionId;
        try {
            sessionId = mp.getAudioSessionId();
        } catch (Exception ignored) {
            return;
        }
        if (sessionId <= 0) return;

        if (hardwareEq == null) {
            try {
                hardwareEq = new Equalizer(0, sessionId);
            } catch (Exception e) {
                Log.w(TAG, "Hardware Equalizer init failed: " + e.getMessage());
                hardwareEq = null;
            }
        }
        if (loudnessEnhancer == null) {
            try {
                loudnessEnhancer = new LoudnessEnhancer(sessionId);
            } catch (Exception e) {
                Log.w(TAG, "LoudnessEnhancer init failed: " + e.getMessage());
                loudnessEnhancer = null;
            }
        }
    }

    private void applyAllDspToActivePlayer() {
        if (mediaPlayer == null || !prepared) return;
        ensureAudioEffectsAttached(mediaPlayer);

        // 1. Hardware Equalizer
        if (hardwareEq != null) {
            try {
                boolean activeEq = !dspBypassed && dspEqEnabled;
                hardwareEq.setEnabled(activeEq);
                if (activeEq) {
                    short numBands = hardwareEq.getNumberOfBands();
                    short[] range = hardwareEq.getBandLevelRange();
                    short minMb = range != null && range.length >= 2 ? range[0] : -1200;
                    short maxMb = range != null && range.length >= 2 ? range[1] : 1200;

                    for (short b = 0; b < numBands; b++) {
                        int centerHz = hardwareEq.getCenterFreq(b) / 1000;
                        int nearestIdx = 0;
                        int nearestDiff = Integer.MAX_VALUE;
                        for (int i = 0; i < STANDARD_BAND_HZ.length; i++) {
                            int diff = Math.abs(centerHz - STANDARD_BAND_HZ[i]);
                            if (diff < nearestDiff) {
                                nearestDiff = diff;
                                nearestIdx = i;
                            }
                        }
                        int targetMb = Math.round(dspBandGainsDb[nearestIdx] * 100f);
                        short clampedMb = (short) Math.max(minMb, Math.min(maxMb, targetMb));
                        hardwareEq.setBandLevel(b, clampedMb);
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "Applying hardware Equalizer failed: " + e.getMessage());
            }
        }

        // 2. Loudness Normalization (attenuation via player volume, boost via LoudnessEnhancer)
        float gainDelta = computeGainDeltaDb(currentLoudnessDb);
        if (!crossfadeActive) {
            float mul = computeAttenuationMultiplier(currentLoudnessDb);
            try {
                mediaPlayer.setVolume(currentVolume * mul, currentVolume * mul);
            } catch (Exception ignored) {
            }
        }
        if (loudnessEnhancer != null) {
            try {
                boolean useEnhancer = !dspBypassed && dspLoudnessEnabled && gainDelta > 0.1f;
                loudnessEnhancer.setEnabled(useEnhancer);
                if (useEnhancer) {
                    int boostMb = Math.max(0, Math.min(600, Math.round(gainDelta * 100f)));
                    loudnessEnhancer.setTargetGain(boostMb);
                } else {
                    loudnessEnhancer.setTargetGain(0);
                }
            } catch (Exception e) {
                Log.w(TAG, "Applying LoudnessEnhancer failed: " + e.getMessage());
            }
        }

        // 3. PlaybackParams speed & independent pitch (ONLY when playing so paused player never auto-resumes)
        applyPlaybackParamsIfPlaying(mediaPlayer);
        if (safeIsPlaying()) {
            updateSessionPlaybackState(PlaybackStateCompat.STATE_PLAYING, safeGetPosition());
        }
    }

    private void applyPlaybackParamsIfPlaying(MediaPlayer mp) {
        if (mp == null || !prepared) return;
        try {
            if (!mp.isPlaying()) return;
            float speed = effectiveTempo();
            float pitch = effectivePitch();
            boolean isDefault = Math.abs(speed - 1.0f) < 0.005f && Math.abs(pitch - 1.0f) < 0.005f;
            if (isDefault && !playbackParamsTouched) {
                return;
            }
            PlaybackParams params = mp.getPlaybackParams();
            params.setSpeed(speed);
            params.setPitch(pitch);
            mp.setPlaybackParams(params);
            playbackParamsTouched = !isDefault;
        } catch (Exception e) {
            Log.w(TAG, "setPlaybackParams failed: " + e.getMessage());
        }
    }

    private void updateArtworkIfNeeded(String artUrl) {
        if (artUrl.isEmpty()) {
            currentArtworkUrl = "";
            currentArtworkBitmap = null;
            return;
        }
        if (!artUrl.equals(currentArtworkUrl)) {
            currentArtworkUrl = artUrl;
            currentArtworkBitmap = null;
            fetchArtworkAsync(artUrl);
        }
    }

    private void setPlayerDataSource(MediaPlayer mp, String url) throws Exception {
        if (url != null && (url.startsWith("content://") || url.startsWith("file://"))) {
            mp.setDataSource(getApplicationContext(), Uri.parse(url));
        } else {
            mp.setDataSource(url);
        }
    }

    private void prepareNextStreamUrl(
        String url,
        String trackId,
        int seq,
        String title,
        String artist,
        String album,
        String artUrl,
        long durMs,
        float loudnessDb
    ) {
        if (trackId.equals(nextTrackId) && nextPlayer != null && nextPrepared) {
            return;
        }
        clearNextPlayerInternal();

        nextTrackId = trackId;
        nextPlaySeq = seq;
        nextTitle = title;
        nextArtist = artist;
        nextAlbum = album;
        nextArtworkUrl = artUrl;
        nextDurationMs = durMs;
        nextLoudnessDb = loudnessDb;
        nextPrepared = false;

        try {
            nextPlayer = new MediaPlayer();
            nextPlayer.setWakeMode(getApplicationContext(), PowerManager.PARTIAL_WAKE_LOCK);
            nextPlayer.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build()
            );
            setPlayerDataSource(nextPlayer, url);
            MediaPlayer targetMp = nextPlayer;
            nextPlayer.setOnPreparedListener(mp -> {
                if (mp != nextPlayer || !trackId.equals(nextTrackId)) return;
                nextPrepared = true;
                long actualDur = mp.getDuration();
                if (actualDur > 0) nextDurationMs = actualDur;
                syncNextMediaPlayerAttachment();
                Log.d(TAG, "Next MediaPlayer prepared trackId=" + trackId + " durMs=" + nextDurationMs);
            });
            nextPlayer.setOnErrorListener((mp, what, extra) -> {
                if (mp == targetMp) {
                    Log.w(TAG, "Next MediaPlayer preload error what=" + what + " extra=" + extra);
                    clearNextPlayerInternal();
                }
                return true;
            });
            nextPlayer.prepareAsync();
        } catch (Exception e) {
            Log.w(TAG, "Failed preparing next MediaPlayer", e);
            clearNextPlayerInternal();
        }
    }

    private void syncNextMediaPlayerAttachment() {
        if (mediaPlayer == null || !prepared) return;
        try {
            if (nextPlayer != null && nextPrepared && dspCrossfadeSec <= 0f && !sleepEndOfTrack && !"one".equals(currentRepeatMode)) {
                mediaPlayer.setNextMediaPlayer(nextPlayer);
            } else {
                mediaPlayer.setNextMediaPlayer(null);
            }
        } catch (Exception e) {
            Log.w(TAG, "setNextMediaPlayer failed: " + e.getMessage());
        }
    }

    private void maybeBeginNativeCrossfade(long posMs, long durMs) {
        if (crossfadeActive || sleepEndOfTrack || "one".equals(currentRepeatMode)) return;
        if (dspCrossfadeSec <= 0f || nextPlayer == null || !nextPrepared || mediaPlayer == null || !prepared) return;
        if (durMs < 10_000L) return;

        long minDurMs = nextDurationMs >= 10_000L ? Math.min(durMs, nextDurationMs) : durMs;
        long maxAllowedMs = Math.round(minDurMs * 0.35);
        long effectiveFadeMs = Math.min(Math.round(dspCrossfadeSec * 1000f), maxAllowedMs);
        if (effectiveFadeMs < 500L) return;

        long remainingMs = durMs - posMs;
        if (remainingMs <= effectiveFadeMs && remainingMs > 200L) {
            try {
                mediaPlayer.setNextMediaPlayer(null);
                nextPlayer.setVolume(0.001f, 0.001f);
                nextPlayer.start();
                applyPlaybackParamsIfPlaying(nextPlayer);
                crossfadeDurationMs = effectiveFadeMs;
                crossfadeStartMs = SystemClock.elapsedRealtime();
                crossfadeActive = true;
                handler.removeCallbacks(crossfadeTicker);
                handler.post(crossfadeTicker);
                Log.d(TAG, "Started native overlapping crossfade (" + effectiveFadeMs + "ms) -> " + nextTitle);
            } catch (Exception e) {
                Log.w(TAG, "Failed starting native crossfade", e);
                clearNextPlayerInternal();
            }
        }
    }

    private void attachMainListeners(MediaPlayer mp, int seq) {
        mp.setOnCompletionListener(finished -> {
            if (seq != activePlaySeq || finished != mediaPlayer || !prepared || completionDispatched) return;
            if (!sleepEndOfTrack && !"one".equals(currentRepeatMode) && nextPlayer != null && nextPrepared && dspCrossfadeSec <= 0f) {
                promoteNextPlayer("gapless_advance");
                return;
            }
            if (crossfadeActive && nextPlayer != null && nextPrepared) {
                promoteNextPlayer("crossfade_advance");
                return;
            }
            completionDispatched = true;
            handler.removeCallbacks(positionTicker);
            Log.d(TAG, "onCompletion seq=" + seq + " title=" + currentTitle);
            acquireWakeLock();
            updateSessionPlaybackState(PlaybackStateCompat.STATE_BUFFERING, currentDurationMs);
            handler.removeCallbacks(completionIdleTimeout);
            handler.postDelayed(completionIdleTimeout, 8000);
            MainActivity.dispatchNativeAudioEvent("ended", currentDurationMs / 1000.0, currentDurationMs / 1000.0, false, seq);
        });
        mp.setOnErrorListener((errMp, what, extra) -> {
            if (seq != activePlaySeq || errMp != mediaPlayer) return true;
            Log.e(TAG, "NativeAudioService MediaPlayer error seq=" + seq + " what=" + what + " extra=" + extra);
            handler.removeCallbacks(positionTicker);
            handler.removeCallbacks(completionIdleTimeout);
            clearNextPlayerInternal();
            prepared = false;
            completionDispatched = true;
            MainActivity.dispatchNativeAudioEvent("error", 0, 0, false, seq);
            return true;
        });
    }

    private void promoteNextPlayer(String transitionType) {
        handler.removeCallbacks(crossfadeTicker);
        handler.removeCallbacks(positionTicker);
        crossfadeActive = false;

        MediaPlayer incoming = nextPlayer;
        if (incoming == null || !nextPrepared) return;

        String promotedTrackId = nextTrackId;
        int promotedSeq = nextPlaySeq;
        String promotedTitle = nextTitle;
        String promotedArtist = nextArtist;
        String promotedAlbum = nextAlbum;
        String promotedArtUrl = nextArtworkUrl;
        long promotedDurMs = nextDurationMs;
        float promotedLoudness = nextLoudnessDb;

        // Clear nextPlayer reference before releasing outgoing so clearNextPlayerInternal doesn't kill incoming
        nextPlayer = null;
        nextPrepared = false;
        nextTrackId = "";
        nextPlaySeq = 0;

        releaseMediaPlayer();

        mediaPlayer = incoming;
        prepared = true;
        playWhenReady = true;
        completionDispatched = false;
        playbackParamsTouched = false;
        activePlaySeq = promotedSeq;
        currentTitle = safe(promotedTitle, "Cyanide");
        currentArtist = safe(promotedArtist, "");
        currentAlbum = safe(promotedAlbum, "");
        currentDurationMs = Math.max(0L, promotedDurMs);
        currentLoudnessDb = promotedLoudness;

        attachMainListeners(mediaPlayer, promotedSeq);
        try {
            if (!mediaPlayer.isPlaying()) {
                mediaPlayer.start();
            }
        } catch (Exception ignored) {
        }

        MainActivity.setAudioPlayingState(true);
        if (mediaSession != null && !mediaSession.isActive()) {
            mediaSession.setActive(true);
        }
        applyAllDspToActivePlayer();
        updateArtworkIfNeeded(safe(promotedArtUrl, ""));
        updateSessionMetadata();
        long posMs = safeGetPosition();
        updateSessionPlaybackState(PlaybackStateCompat.STATE_PLAYING, posMs);
        notifyDiscordPlaying(posMs);
        startForegroundNow(true);
        handler.post(positionTicker);

        MainActivity.dispatchNativeTransition(
            transitionType,
            promotedTrackId,
            promotedSeq,
            currentDurationMs / 1000.0
        );
        Log.d(TAG, "Promoted next player (" + transitionType + ") title=" + currentTitle);
    }

    private void clearNextPlayerInternal() {
        handler.removeCallbacks(crossfadeTicker);
        crossfadeActive = false;
        nextPrepared = false;
        nextTrackId = "";
        nextPlaySeq = 0;
        if (mediaPlayer != null) {
            try {
                mediaPlayer.setNextMediaPlayer(null);
                if (prepared) {
                    float mul = computeAttenuationMultiplier(currentLoudnessDb);
                    mediaPlayer.setVolume(currentVolume * mul, currentVolume * mul);
                }
            } catch (Exception ignored) {
            }
        }
        if (nextPlayer != null) {
            try {
                nextPlayer.reset();
                nextPlayer.release();
            } catch (Exception ignored) {
            }
            nextPlayer = null;
        }
    }

    private void playStreamUrl(String url, int seq) {
        handler.removeCallbacks(positionTicker);
        handler.removeCallbacks(completionIdleTimeout);
        prepared = false;
        completionDispatched = false;
        playbackParamsTouched = false;
        releaseMediaPlayer();

        if (!requestAudioFocus()) {
            Log.w(TAG, "NativeAudioService: AudioFocus not granted");
        }
        acquireWakeLock();
        registerNoisyReceiver();

        try {
            mediaPlayer = new MediaPlayer();
            mediaPlayer.setWakeMode(getApplicationContext(), PowerManager.PARTIAL_WAKE_LOCK);
            mediaPlayer.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build()
            );
            setPlayerDataSource(mediaPlayer, url);
            mediaPlayer.setOnPreparedListener(mp -> {
                if (seq != activePlaySeq || mp != mediaPlayer) return;
                prepared = true;
                long dur = mp.getDuration();
                if (dur > 0) currentDurationMs = dur;
                float mul = computeAttenuationMultiplier(currentLoudnessDb);
                mp.setVolume(currentVolume * mul, currentVolume * mul);
                updateSessionMetadata();
                if (playWhenReady) {
                    mp.start();
                    MainActivity.setAudioPlayingState(true);
                    if (mediaSession != null && !mediaSession.isActive()) {
                        mediaSession.setActive(true);
                    }
                    applyAllDspToActivePlayer();
                    updateSessionPlaybackState(PlaybackStateCompat.STATE_PLAYING, 0);
                    notifyDiscordPlaying(0L);
                    startForegroundNow(true);
                    MainActivity.dispatchNativeAudioEvent("playing", 0, currentDurationMs / 1000.0, true, seq);
                    handler.post(positionTicker);
                } else {
                    try {
                        if (mp.isPlaying()) mp.pause();
                    } catch (Exception ignored) {
                    }
                    MainActivity.setAudioPlayingState(false);
                    applyAllDspToActivePlayer();
                    updateSessionPlaybackState(PlaybackStateCompat.STATE_PAUSED, 0);
                    updateNotification(false);
                    MainActivity.dispatchNativeAudioEvent("paused", 0, currentDurationMs / 1000.0, false, seq);
                }
            });
            attachMainListeners(mediaPlayer, seq);
            updateSessionMetadata();
            updateSessionPlaybackState(PlaybackStateCompat.STATE_BUFFERING, 0);
            mediaPlayer.prepareAsync();
        } catch (Exception e) {
            Log.e(TAG, "NativeAudioService failed to load stream seq=" + seq, e);
            MainActivity.dispatchNativeAudioEvent("error", 0, 0, false, seq);
        }
    }

    private void pauseInternal(boolean notifyJs) {
        playWhenReady = false;
        handler.removeCallbacks(positionTicker);
        handler.removeCallbacks(crossfadeTicker);
        handler.removeCallbacks(completionIdleTimeout);
        clearNextPlayerInternal();
        MainActivity.setAudioPlayingState(false);
        releaseWakeLock();
        long pos = externalEngine ? externalPosMs : 0L;
        if (externalEngine) {
            externalPlaying = false;
        } else if (mediaPlayer != null) {
            if (prepared) {
                try {
                    pos = Math.max(0L, mediaPlayer.getCurrentPosition());
                } catch (Exception ignored) {
                }
            }
            try {
                if (prepared || mediaPlayer.isPlaying()) {
                    mediaPlayer.pause();
                }
            } catch (Exception ignored) {
            }
        }
        DiscordPresenceManager.getInstance().onTrackPausedOrStopped();
        if (isForeground || externalEngine || prepared || mediaPlayer != null) {
            updateSessionPlaybackState(PlaybackStateCompat.STATE_PAUSED, pos);
            updateNotification(false);
        }
        if (notifyJs) {
            MainActivity.dispatchAudioCommand("pause");
        }
    }

    private void resumeInternal(boolean notifyJs) {
        playWhenReady = true;
        MainActivity.setAudioPlayingState(true);
        if (mediaSession != null && !mediaSession.isActive()) {
            mediaSession.setActive(true);
        }
        if (externalEngine) {
            externalPlaying = true;
            acquireWakeLock();
            registerNoisyReceiver();
            updateSessionPlaybackState(PlaybackStateCompat.STATE_PLAYING, externalPosMs);
            notifyDiscordPlaying(externalPosMs);
            startForegroundNow(true);
            if (notifyJs) {
                MainActivity.dispatchAudioCommand("resume");
            }
            return;
        }
        if (mediaPlayer != null && prepared) {
            requestAudioFocus();
            acquireWakeLock();
            registerNoisyReceiver();
            try {
                mediaPlayer.start();
                applyAllDspToActivePlayer();
                long pos = mediaPlayer.getCurrentPosition();
                updateSessionPlaybackState(PlaybackStateCompat.STATE_PLAYING, pos);
                notifyDiscordPlaying(pos);
                startForegroundNow(true);
                handler.post(positionTicker);
                if (notifyJs) {
                    MainActivity.dispatchAudioCommand("resume");
                }
            } catch (Exception ignored) {
            }
        } else if (notifyJs) {
            MainActivity.dispatchAudioCommand("resume");
        }
    }

    private void seekInternal(long posMs, boolean autoPlay) {
        handler.removeCallbacks(completionIdleTimeout);
        if (crossfadeActive) {
            clearNextPlayerInternal();
        }
        completionDispatched = false;
        if (!externalEngine && mediaPlayer != null && prepared) {
            try {
                int clamped = (int) Math.max(0, Math.min(currentDurationMs > 0 ? currentDurationMs : posMs, posMs));
                mediaPlayer.seekTo(clamped);
                if (autoPlay && !mediaPlayer.isPlaying()) {
                    playWhenReady = true;
                    requestAudioFocus();
                    acquireWakeLock();
                    registerNoisyReceiver();
                    mediaPlayer.start();
                    applyAllDspToActivePlayer();
                    startForegroundNow(true);
                    handler.removeCallbacks(positionTicker);
                    handler.post(positionTicker);
                }
                boolean playing = mediaPlayer.isPlaying();
                updateSessionPlaybackState(
                    playing ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED,
                    clamped
                );
                if (playing) {
                    notifyDiscordPlaying(clamped);
                }
                MainActivity.dispatchNativeAudioEvent(
                    playing ? "playing" : "time",
                    clamped / 1000.0,
                    currentDurationMs / 1000.0,
                    playing,
                    activePlaySeq
                );
            } catch (Exception ignored) {
            }
        }
    }

    private void stopInternal() {
        handler.removeCallbacks(positionTicker);
        handler.removeCallbacks(completionIdleTimeout);
        clearNextPlayerInternal();
        DiscordPresenceManager.getInstance().onTrackPausedOrStopped();
        MainActivity.setAudioPlayingState(false);
        prepared = false;
        externalEngine = false;
        externalPlaying = false;
        isForeground = false;
        releaseMediaPlayer();
        releaseWakeLock();
        abandonAudioFocus();
        unregisterNoisyReceiver();
        updateSessionPlaybackState(PlaybackStateCompat.STATE_STOPPED, 0);
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private boolean isEffectivelyPlayingOrStarting() {
        if (externalEngine) return externalPlaying;
        return safeIsPlaying() || (playWhenReady && !prepared && mediaPlayer != null);
    }

    private boolean safeIsPlaying() {
        try {
            return mediaPlayer != null && prepared && mediaPlayer.isPlaying();
        } catch (Exception ignored) {
            return false;
        }
    }

    private long safeGetPosition() {
        try {
            return (mediaPlayer != null && prepared) ? Math.max(0L, mediaPlayer.getCurrentPosition()) : 0L;
        } catch (Exception ignored) {
            return 0L;
        }
    }

    private void fetchArtworkAsync(String artUrl) {
        if (artUrl == null || artUrl.isEmpty()) return;
        artExecutor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(artUrl).openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("User-Agent", "Cyanide/1.4");
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(5000);
                conn.connect();
                try (InputStream in = conn.getInputStream()) {
                    Bitmap raw = BitmapFactory.decodeStream(in);
                    if (raw != null && artUrl.equals(currentArtworkUrl)) {
                        Bitmap scaled = raw;
                        int maxDim = Math.max(raw.getWidth(), raw.getHeight());
                        if (maxDim > 512) {
                            float ratio = 512f / maxDim;
                            int w = Math.max(1, Math.round(raw.getWidth() * ratio));
                            int h = Math.max(1, Math.round(raw.getHeight() * ratio));
                            scaled = Bitmap.createScaledBitmap(raw, w, h, true);
                            if (scaled != raw) raw.recycle();
                        }
                        currentArtworkBitmap = scaled;
                        handler.post(() -> {
                            updateSessionMetadata();
                            boolean playing = isEffectivelyPlayingOrStarting();
                            if (isForeground) updateNotification(playing);
                        });
                    }
                }
            } catch (Exception ignored) {
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private void updateSessionMetadata() {
        if (mediaSession == null) return;
        MediaMetadataCompat.Builder meta = new MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, currentTitle)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, currentArtist)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, currentAlbum)
            .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, currentDurationMs);
        if (currentArtworkBitmap != null) {
            meta.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, currentArtworkBitmap);
            meta.putBitmap(MediaMetadataCompat.METADATA_KEY_ART, currentArtworkBitmap);
        }
        mediaSession.setMetadata(meta.build());
    }

    private int repeatIconRes() {
        if ("one".equals(currentRepeatMode)) return R.drawable.ic_media_repeat_one;
        if ("all".equals(currentRepeatMode)) return R.drawable.ic_media_repeat_active;
        return R.drawable.ic_media_repeat;
    }

    private void updateSessionPlaybackState(int state, long posMs) {
        if (mediaSession == null) return;
        long actions = PlaybackStateCompat.ACTION_PLAY
            | PlaybackStateCompat.ACTION_PAUSE
            | PlaybackStateCompat.ACTION_PLAY_PAUSE
            | PlaybackStateCompat.ACTION_SKIP_TO_NEXT
            | PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS
            | PlaybackStateCompat.ACTION_SEEK_TO
            | PlaybackStateCompat.ACTION_STOP;
        float speed = state == PlaybackStateCompat.STATE_PLAYING
            ? (externalEngine ? 1.0f : effectiveTempo())
            : 0f;
        PlaybackStateCompat.Builder builder = new PlaybackStateCompat.Builder()
            .setActions(actions)
            .setState(state, posMs, speed, SystemClock.elapsedRealtime());
        builder.addCustomAction(
            new PlaybackStateCompat.CustomAction.Builder(
                CUSTOM_ACTION_LIKE,
                currentLiked ? "Unlike" : "Like",
                currentLiked ? R.drawable.ic_media_heart_filled : R.drawable.ic_media_heart_outline
            ).build()
        );
        builder.addCustomAction(
            new PlaybackStateCompat.CustomAction.Builder(
                CUSTOM_ACTION_REPEAT,
                "Repeat",
                repeatIconRes()
            ).build()
        );
        mediaSession.setPlaybackState(builder.build());
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Now Playing",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Cyanide media playback controls");
            channel.setShowBadge(false);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.createNotificationChannel(channel);
        }
    }

    private Notification buildNotification(boolean playing) {
        Intent launch = new Intent(this, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
            this, 0, launch, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        PendingIntent likeIntent = serviceIntent(ACTION_TOGGLE_LIKE, 0);
        PendingIntent prevIntent = serviceIntent(ACTION_PREV, 1);
        PendingIntent toggleIntent = serviceIntent(playing ? ACTION_PAUSE : ACTION_RESUME, 2);
        PendingIntent nextIntent = serviceIntent(ACTION_NEXT, 3);
        PendingIntent repeatIntent = serviceIntent(ACTION_CYCLE_REPEAT, 4);

        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_cyanide)
            .setContentTitle(currentTitle)
            .setContentText(currentArtist)
            .setSubText(currentAlbum)
            .setContentIntent(contentIntent)
            .setOngoing(playing)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setColorized(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .addAction(
                currentLiked ? R.drawable.ic_media_heart_filled : R.drawable.ic_media_heart_outline,
                currentLiked ? "Unlike" : "Like",
                likeIntent
            )
            .addAction(R.drawable.ic_media_prev, "Previous", prevIntent)
            .addAction(
                playing ? R.drawable.ic_media_pause : R.drawable.ic_media_play,
                playing ? "Pause" : "Play",
                toggleIntent
            )
            .addAction(R.drawable.ic_media_next, "Next", nextIntent)
            .addAction(repeatIconRes(), "Repeat", repeatIntent)
            .setStyle(
                new MediaStyle()
                    .setMediaSession(mediaSession.getSessionToken())
                    .setShowActionsInCompactView(1, 2, 3)
            );
        if (currentArtworkBitmap != null) {
            b.setLargeIcon(currentArtworkBitmap);
        }
        return b.build();
    }

    private PendingIntent serviceIntent(String action, int reqCode) {
        Intent i = new Intent(this, NativeAudioService.class);
        i.setAction(action);
        if (ACTION_PAUSE.equals(action) || ACTION_RESUME.equals(action)) {
            i.putExtra("notifyJs", true);
        }
        return PendingIntent.getService(
            this, reqCode, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private void startForegroundNow(boolean playing) {
        Notification n = buildNotification(playing);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, n);
            }
            isForeground = true;
        } catch (Exception e) {
            Log.w(TAG, "startForeground failed", e);
        }
    }

    private void updateNotification(boolean playing) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) {
            nm.notify(NOTIFICATION_ID, buildNotification(playing));
        }
    }

    private boolean requestAudioFocus() {
        if (audioManager == null) return true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (focusRequest == null) {
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(
                        new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .build()
                    )
                    .setOnAudioFocusChangeListener(focusListener)
                    .build();
            }
            return audioManager.requestAudioFocus(focusRequest) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        }
        return audioManager.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN)
            == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
    }

    private void abandonAudioFocus() {
        if (audioManager == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusRequest != null) {
            audioManager.abandonAudioFocusRequest(focusRequest);
        } else {
            audioManager.abandonAudioFocus(focusListener);
        }
    }

    private void acquireWakeLock() {
        if (wakeLock != null && !wakeLock.isHeld()) {
            try {
                wakeLock.acquire(4 * 60 * 60 * 1000L);
            } catch (Exception ignored) {
            }
        }
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) {
            try {
                wakeLock.release();
            } catch (Exception ignored) {
            }
        }
    }

    private void registerNoisyReceiver() {
        if (!noisyRegistered) {
            IntentFilter f = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(noisyReceiver, f, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(noisyReceiver, f);
            }
            noisyRegistered = true;
        }
    }

    private void unregisterNoisyReceiver() {
        if (noisyRegistered) {
            try {
                unregisterReceiver(noisyReceiver);
            } catch (Exception ignored) {
            }
            noisyRegistered = false;
        }
    }

    private void releaseMediaPlayer() {
        releaseAudioEffects();
        if (mediaPlayer != null) {
            try {
                mediaPlayer.reset();
                mediaPlayer.release();
            } catch (Exception ignored) {
            }
            mediaPlayer = null;
        }
    }

    private void notifyDiscordPlaying(long posMs) {
        DiscordPresenceManager.getInstance().onTrackPlaying(
            currentTitle,
            currentArtist,
            currentAlbum,
            currentArtworkUrl,
            Math.max(0L, posMs),
            Math.max(0L, currentDurationMs)
        );
    }

    private static String safe(String s, String fb) {
        return (s != null && !s.isEmpty()) ? s : fb;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        boolean playing = externalEngine ? externalPlaying : safeIsPlaying();
        if (!playing) {
            stopInternal();
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacks(positionTicker);
        handler.removeCallbacks(completionIdleTimeout);
        clearNextPlayerInternal();
        isForeground = false;
        releaseMediaPlayer();
        releaseWakeLock();
        abandonAudioFocus();
        unregisterNoisyReceiver();
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
            mediaSession = null;
        }
        DiscordPresenceManager.getInstance().onServiceDestroyed();
        artExecutor.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
