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
 * Single authoritative native Android MediaSession & Foreground Service for Cyanide.
 *
 * Supports two mutually exclusive engines without AudioFocus conflict:
 * 1. Direct native MediaPlayer streaming (local audio proxy URL, background/lockscreen ready).
 * 2. External WebView mirror mode (when iframe fallback plays in Chromium WebView):
 *    NativeAudioService owns the MediaSession + notification + lock-screen/Bluetooth
 *    controls while letting Chromium manage AudioFocus exclusively.
 */
public class NativeAudioService extends Service {
    private static final String TAG = "CyanideAudio";
    public static final String CHANNEL_ID = "cyanide_media_playback";
    public static final int NOTIFICATION_ID = 4301;

    public static final String ACTION_PLAY_URL = "xyz.f00lish.cyanide.NATIVE_PLAY_URL";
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

    private MediaPlayer mediaPlayer;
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

    private final Runnable completionIdleTimeout = () -> {
        if (!externalEngine && completionDispatched) {
            Log.d(TAG, "completionIdleTimeout: no next track started within 8s -> settling to paused");
            releaseWakeLock();
            updateSessionPlaybackState(PlaybackStateCompat.STATE_PAUSED, currentDurationMs);
            updateNotification(false);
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
                mediaPlayer.setVolume(currentVolume * 0.25f, currentVolume * 0.25f);
            }
        } else if (focusChange == AudioManager.AUDIOFOCUS_GAIN) {
            if (mediaPlayer != null && prepared) {
                mediaPlayer.setVolume(currentVolume, currentVolume);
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
                updateArtworkIfNeeded(artUrl);
                if (url != null && !url.isEmpty()) {
                    Log.d(TAG, "ACTION_PLAY_URL seq=" + seq + " title=" + currentTitle);
                    startForegroundNow(true);
                    playStreamUrl(url, seq);
                }
                break;
            }
            case ACTION_SYNC_EXTERNAL: {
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
                if (externalPlaying || isForeground) {
                    startForegroundNow(externalPlaying);
                }
                break;
            }
            case ACTION_UPDATE_META: {
                currentLiked = intent.getBooleanExtra("liked", currentLiked);
                String rep = intent.getStringExtra("repeatMode");
                if (rep != null && !rep.isEmpty()) currentRepeatMode = rep;
                if (intent.hasExtra("title")) currentTitle = safe(intent.getStringExtra("title"), currentTitle);
                if (intent.hasExtra("artist")) currentArtist = safe(intent.getStringExtra("artist"), currentArtist);
                if (intent.hasExtra("album")) currentAlbum = safe(intent.getStringExtra("album"), currentAlbum);
                boolean playing = externalEngine
                    ? externalPlaying
                    : (mediaPlayer != null && prepared && safeIsPlaying());
                long posMs = externalEngine ? externalPosMs : safeGetPosition();
                updateSessionMetadata();
                updateSessionPlaybackState(
                    playing ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED,
                    posMs
                );
                if (isForeground) updateNotification(playing);
                break;
            }
            case ACTION_PAUSE:
                pauseInternal(false);
                break;
            case ACTION_RESUME:
                resumeInternal(false);
                break;
            case ACTION_SEEK: {
                long posMs = (long) (intent.getDoubleExtra("positionSec", 0) * 1000.0);
                boolean autoPlay = intent.getBooleanExtra("autoPlay", false);
                seekInternal(posMs, autoPlay);
                break;
            }
            case ACTION_SET_VOLUME: {
                currentVolume = Math.max(0f, Math.min(1f, intent.getFloatExtra("volume", 1f)));
                if (!externalEngine && mediaPlayer != null && prepared) {
                    mediaPlayer.setVolume(currentVolume, currentVolume);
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

    private void playStreamUrl(String url, int seq) {
        handler.removeCallbacks(positionTicker);
        handler.removeCallbacks(completionIdleTimeout);
        prepared = false;
        completionDispatched = false;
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
            mediaPlayer.setDataSource(url);
            mediaPlayer.setOnPreparedListener(mp -> {
                if (seq != activePlaySeq || mp != mediaPlayer) return;
                prepared = true;
                long dur = mp.getDuration();
                if (dur > 0) currentDurationMs = dur;
                mp.setVolume(currentVolume, currentVolume);
                updateSessionMetadata();
                if (playWhenReady) {
                    mp.start();
                    updateSessionPlaybackState(PlaybackStateCompat.STATE_PLAYING, 0);
                    startForegroundNow(true);
                    MainActivity.dispatchNativeAudioEvent("playing", 0, currentDurationMs / 1000.0, true, seq);
                    handler.post(positionTicker);
                } else {
                    updateSessionPlaybackState(PlaybackStateCompat.STATE_PAUSED, 0);
                    updateNotification(false);
                    MainActivity.dispatchNativeAudioEvent("paused", 0, currentDurationMs / 1000.0, false, seq);
                }
            });
            mediaPlayer.setOnCompletionListener(mp -> {
                if (seq != activePlaySeq || mp != mediaPlayer || !prepared || completionDispatched) return;
                completionDispatched = true;
                handler.removeCallbacks(positionTicker);
                Log.d(TAG, "onCompletion seq=" + seq + " title=" + currentTitle);
                acquireWakeLock();
                updateSessionPlaybackState(PlaybackStateCompat.STATE_BUFFERING, currentDurationMs);
                handler.removeCallbacks(completionIdleTimeout);
                handler.postDelayed(completionIdleTimeout, 8000);
                MainActivity.dispatchNativeAudioEvent("ended", currentDurationMs / 1000.0, currentDurationMs / 1000.0, false, seq);
            });
            mediaPlayer.setOnErrorListener((mp, what, extra) -> {
                if (seq != activePlaySeq || mp != mediaPlayer) return true;
                Log.e(TAG, "NativeAudioService MediaPlayer error seq=" + seq + " what=" + what + " extra=" + extra);
                handler.removeCallbacks(positionTicker);
                handler.removeCallbacks(completionIdleTimeout);
                prepared = false;
                completionDispatched = true;
                MainActivity.dispatchNativeAudioEvent("error", 0, 0, false, seq);
                return true;
            });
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
        handler.removeCallbacks(completionIdleTimeout);
        if (!isForeground && !externalEngine && !prepared) {
            return;
        }
        long pos = externalEngine ? externalPosMs : 0L;
        if (externalEngine) {
            externalPlaying = false;
        } else if (mediaPlayer != null && prepared) {
            try {
                pos = mediaPlayer.getCurrentPosition();
                if (mediaPlayer.isPlaying()) mediaPlayer.pause();
            } catch (Exception ignored) {
            }
        }
        releaseWakeLock();
        updateSessionPlaybackState(PlaybackStateCompat.STATE_PAUSED, pos);
        updateNotification(false);
        if (notifyJs) {
            MainActivity.dispatchAudioCommand("pause");
        }
    }

    private void resumeInternal(boolean notifyJs) {
        playWhenReady = true;
        if (externalEngine) {
            externalPlaying = true;
            acquireWakeLock();
            registerNoisyReceiver();
            updateSessionPlaybackState(PlaybackStateCompat.STATE_PLAYING, externalPosMs);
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
                long pos = mediaPlayer.getCurrentPosition();
                updateSessionPlaybackState(PlaybackStateCompat.STATE_PLAYING, pos);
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
                    startForegroundNow(true);
                    handler.removeCallbacks(positionTicker);
                    handler.post(positionTicker);
                }
                boolean playing = mediaPlayer.isPlaying();
                updateSessionPlaybackState(
                    playing ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED,
                    clamped
                );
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
                            boolean playing = externalEngine ? externalPlaying : safeIsPlaying();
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
        PlaybackStateCompat.Builder builder = new PlaybackStateCompat.Builder()
            .setActions(actions)
            .setState(
                state,
                posMs,
                state == PlaybackStateCompat.STATE_PLAYING ? 1.0f : 0f,
                SystemClock.elapsedRealtime()
            );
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
        if (mediaPlayer != null) {
            try {
                mediaPlayer.reset();
                mediaPlayer.release();
            } catch (Exception ignored) {
            }
            mediaPlayer = null;
        }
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
        artExecutor.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
