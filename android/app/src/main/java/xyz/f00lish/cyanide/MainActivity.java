package xyz.f00lish.cyanide;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import java.lang.ref.WeakReference;

public class MainActivity extends BridgeActivity {

    private static final String TAG = "CyanideAudio";
    private static WeakReference<MainActivity> activeInstance = new WeakReference<>(null);
    private volatile boolean audioPlaying = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        activeInstance = new WeakReference<>(this);

        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            WebSettings settings = webView.getSettings();
            settings.setMediaPlaybackRequiresUserGesture(false);
            webView.addJavascriptInterface(new CyanideAndroidBridge(), "CyanideAndroid");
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
        try {
            Intent stop = new Intent(this, BackgroundAudioService.class);
            stop.setAction(BackgroundAudioService.ACTION_STOP);
            startService(stop);
        } catch (Exception ignored) {
        }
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

    private class CyanideAndroidBridge {
        @JavascriptInterface
        public void setPlaybackState(boolean playing, String title, String artist) {
            Log.d(TAG, "setPlaybackState playing=" + playing + " title=" + title);
            audioPlaying = playing;
            runOnUiThread(() -> {
                Intent intent = new Intent(MainActivity.this, BackgroundAudioService.class);
                if (playing) {
                    intent.setAction(BackgroundAudioService.ACTION_START);
                    intent.putExtra(BackgroundAudioService.EXTRA_TITLE, title != null ? title : "Cyanide");
                    intent.putExtra(BackgroundAudioService.EXTRA_ARTIST, artist != null ? artist : "");
                    try {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            startForegroundService(intent);
                        } else {
                            startService(intent);
                        }
                    } catch (Exception ignored) {
                    }
                } else {
                    intent.setAction(BackgroundAudioService.ACTION_STOP);
                    try {
                        startService(intent);
                    } catch (Exception ignored) {
                    }
                }
            });
        }
    }
}
