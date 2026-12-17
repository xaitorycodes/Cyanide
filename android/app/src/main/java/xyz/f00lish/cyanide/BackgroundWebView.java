package xyz.f00lish.cyanide;

import android.content.Context;
import android.util.AttributeSet;
import android.util.Log;
import android.view.View;
import com.getcapacitor.CapacitorWebView;

/**
 * Custom CapacitorWebView that prevents Android Chromium WebView from pausing
 * YouTube IFrame / HTML5 media playback when the Activity leaves the foreground
 * (pressing Home, switching apps, or locking the screen).
 *
 * When Android hides an Activity window, ViewRootImpl dispatches
 * onWindowVisibilityChanged(View.GONE) to the WebView. Chromium translates that
 * into PageVisibilityState::kHidden and immediately pauses <video> playback.
 * Intercepting it to View.VISIBLE while audio is playing keeps playback running
 * smoothly in the background alongside MediaSessionService.
 */
public class BackgroundWebView extends CapacitorWebView {
    private static final String TAG = "CyanideAudio";

    public BackgroundWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override
    protected void onWindowVisibilityChanged(int visibility) {
        if (visibility != View.VISIBLE && MainActivity.isAudioPlayingNow()) {
            Log.d(TAG, "BackgroundWebView: intercepting window visibility=" + visibility + " -> View.VISIBLE");
            super.onWindowVisibilityChanged(View.VISIBLE);
            return;
        }
        super.onWindowVisibilityChanged(visibility);
    }

    @Override
    public void onPause() {
        if (MainActivity.isAudioPlayingNow()) {
            Log.d(TAG, "BackgroundWebView: skipping WebView.onPause() while playing");
            return;
        }
        super.onPause();
    }

    @Override
    public void pauseTimers() {
        if (MainActivity.isAudioPlayingNow()) {
            return;
        }
        super.pauseTimers();
    }
}
