package xyz.f00lish.cyanide;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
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
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.media.app.NotificationCompat.MediaStyle;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Real native Android audio engine running inside a mediaPlayback Foreground Service.
 *
 * Completely independent of the WebView / Activity lifecycle:
 * - Plays direct audio streams via Android MediaPlayer (zero SurfaceView dependency).
 * - Owns MediaSessionCompat + NotificationCompat.MediaStyle with album artwork,
 *   live seekbar, Previous / Play-Pause / Next buttons, and Android/One UI lock-screen
 *   & Bluetooth output card.
 * - Handles AudioFocus, PARTIAL_WAKE_LOCK, and ACTION_AUDIO_BECOMING_NOISY.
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

    private MediaPlayer mediaPlayer;
    private MediaSessionCompat mediaSession;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;
    private PowerManager.WakeLock wakeLock;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService artExecutor = Executors.newSingleThreadExecutor();

    private boolean prepared = false;
    private boolean pausedByTransientLoss = false;
    private boolean noisyRegistered = false;
    private float currentVolume = 1.0f;
    private String currentTitle = "Cyanide";
    private String currentArtist = "";
    private String currentAlbum = "";
    private String currentArtworkUrl = "";
    private Bitmap currentArtworkBitmap = null;
    private long currentDurationMs = 0L;

    private final Runnable positionTicker = new Runnable() {
        @Override
        public void run() {
            if (mediaPlayer != null && prepared) {
                try {
                    boolean playing = mediaPlayer.isPlaying();
                    long posMs = Math.max(0, mediaPlayer.getCurrentPosition());
                    long durMs = Math.max(currentDurationMs, mediaPlayer.getDuration());
                    if (durMs > 0) currentDurationMs = durMs;
                    MainActivity.dispatchNativeAudioEvent("time", posMs / 1000.0, durMs / 1000.0, playing);
                    if (playing) {
                        handler.postDelayed(this, 250);
                    }
                } catch (Exception ignored) {
                }
            }
        }
    };

    private final AudioManager.OnAudioFocusChangeListener focusListener = focusChange -> {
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
        mediaSession = new MediaSessionCompat(this, "CyanideMediaSession");
        mediaSession.setCallback(new MediaSessionCompat.Callback() {
            @Override
            public void onPlay() {
                resumeInternal(true);
            }

            @Override
            public void onPause() {
                pauseInternal(true);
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
                seekInternal(pos);
            }

            @Override
            public void onStop() {
                stopInternal();
            }
        });
        mediaSession.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) return START_NOT_STICKY;
        String action = intent.getAction();
        if (action == null) return START_NOT_STICKY;

        switch (action) {
            case ACTION_PLAY_URL: {
                String url = intent.getStringExtra("url");
                currentTitle = safe(intent.getStringExtra("title"), "Cyanide");
                currentArtist = safe(intent.getStringExtra("artist"), "");
                currentAlbum = safe(intent.getStringExtra("album"), "");
                String artUrl = safe(intent.getStringExtra("artworkUrl"), "");
                currentDurationMs = (long) (intent.getDoubleExtra("durationSec", 0) * 1000.0);
                if (!artUrl.equals(currentArtworkUrl)) {
                    currentArtworkUrl = artUrl;
                    currentArtworkBitmap = null;
                    fetchArtworkAsync(artUrl);
                }
                if (url != null && !url.isEmpty()) {
                    startForegroundNow(true);
                    playStreamUrl(url);
                }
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
                seekInternal(posMs);
                break;
            }
            case ACTION_SET_VOLUME: {
                currentVolume = Math.max(0f, Math.min(1f, intent.getFloatExtra("volume", 1f)));
                if (mediaPlayer != null && prepared) {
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
            case ACTION_STOP:
                stopInternal();
                break;
        }
        return START_NOT_STICKY;
    }

    private void playStreamUrl(String url) {
        handler.removeCallbacks(positionTicker);
        prepared = false;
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
                prepared = true;
                long dur = mp.getDuration();
                if (dur > 0) currentDurationMs = dur;
                mp.setVolume(currentVolume, currentVolume);
                mp.start();
                updateSessionMetadata();
                updateSessionPlaybackState(PlaybackStateCompat.STATE_PLAYING, 0);
                startForegroundNow(true);
                MainActivity.dispatchNativeAudioEvent("playing", 0, currentDurationMs / 1000.0, true);
                handler.post(positionTicker);
            });
            mediaPlayer.setOnCompletionListener(mp -> {
                handler.removeCallbacks(positionTicker);
                updateSessionPlaybackState(PlaybackStateCompat.STATE_PAUSED, currentDurationMs);
                MainActivity.dispatchNativeAudioEvent("ended", currentDurationMs / 1000.0, currentDurationMs / 1000.0, false);
            });
            mediaPlayer.setOnErrorListener((mp, what, extra) -> {
                Log.e(TAG, "NativeAudioService MediaPlayer error what=" + what + " extra=" + extra);
                handler.removeCallbacks(positionTicker);
                prepared = false;
                MainActivity.dispatchNativeAudioEvent("error", 0, 0, false);
                return true;
            });
            updateSessionMetadata();
            updateSessionPlaybackState(PlaybackStateCompat.STATE_BUFFERING, 0);
            mediaPlayer.prepareAsync();
        } catch (Exception e) {
            Log.e(TAG, "NativeAudioService failed to load stream", e);
            MainActivity.dispatchNativeAudioEvent("error", 0, 0, false);
        }
    }

    private void pauseInternal(boolean notifyJs) {
        handler.removeCallbacks(positionTicker);
        long pos = 0;
        if (mediaPlayer != null && prepared) {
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

    private void seekInternal(long posMs) {
        if (mediaPlayer != null && prepared) {
            try {
                int clamped = (int) Math.max(0, Math.min(currentDurationMs > 0 ? currentDurationMs : posMs, posMs));
                mediaPlayer.seekTo(clamped);
                boolean playing = mediaPlayer.isPlaying();
                updateSessionPlaybackState(
                    playing ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED,
                    clamped
                );
                MainActivity.dispatchNativeAudioEvent("time", clamped / 1000.0, currentDurationMs / 1000.0, playing);
            } catch (Exception ignored) {
            }
        }
    }

    private void stopInternal() {
        handler.removeCallbacks(positionTicker);
        prepared = false;
        releaseMediaPlayer();
        releaseWakeLock();
        abandonAudioFocus();
        unregisterNoisyReceiver();
        updateSessionPlaybackState(PlaybackStateCompat.STATE_STOPPED, 0);
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private void fetchArtworkAsync(String artUrl) {
        if (artUrl == null || artUrl.isEmpty()) return;
        artExecutor.execute(() -> {
            try {
                HttpURLConnection conn = (HttpURLConnection) new URL(artUrl).openConnection();
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(5000);
                conn.connect();
                try (InputStream in = conn.getInputStream()) {
                    Bitmap bmp = BitmapFactory.decodeStream(in);
                    if (bmp != null && artUrl.equals(currentArtworkUrl)) {
                        currentArtworkBitmap = bmp;
                        handler.post(() -> {
                            updateSessionMetadata();
                            boolean playing = mediaPlayer != null && prepared && mediaPlayer.isPlaying();
                            updateNotification(playing);
                        });
                    }
                }
            } catch (Exception ignored) {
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

    private void updateSessionPlaybackState(int state, long posMs) {
        if (mediaSession == null) return;
        long actions = PlaybackStateCompat.ACTION_PLAY
            | PlaybackStateCompat.ACTION_PAUSE
            | PlaybackStateCompat.ACTION_PLAY_PAUSE
            | PlaybackStateCompat.ACTION_SKIP_TO_NEXT
            | PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS
            | PlaybackStateCompat.ACTION_SEEK_TO
            | PlaybackStateCompat.ACTION_STOP;
        mediaSession.setPlaybackState(
            new PlaybackStateCompat.Builder()
                .setActions(actions)
                .setState(state, posMs, state == PlaybackStateCompat.STATE_PLAYING ? 1.0f : 0f)
                .build()
        );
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

        PendingIntent prevIntent = serviceIntent(ACTION_PREV, 1);
        PendingIntent toggleIntent = serviceIntent(playing ? ACTION_PAUSE : ACTION_RESUME, 2);
        PendingIntent nextIntent = serviceIntent(ACTION_NEXT, 3);

        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(currentTitle)
            .setContentText(currentArtist)
            .setSubText(currentAlbum)
            .setContentIntent(contentIntent)
            .setOngoing(playing)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .addAction(android.R.drawable.ic_media_previous, "Previous", prevIntent)
            .addAction(
                playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                playing ? "Pause" : "Play",
                toggleIntent
            )
            .addAction(android.R.drawable.ic_media_next, "Next", nextIntent)
            .setStyle(
                new MediaStyle()
                    .setMediaSession(mediaSession.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2)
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
    public void onDestroy() {
        handler.removeCallbacks(positionTicker);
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
