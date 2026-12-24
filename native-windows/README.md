# Cyanide Windows playback preview

Run on Windows with the Media Feature Pack and a wgpu-compatible graphics adapter. From this folder run `cargo run --locked --release`. Drop local audio files onto the window to start a queue. Use Space to toggle playback. Search filters the current queue by filename. Codec availability depends on Windows.

This is an isolated Rust/egui prototype using Windows MediaPlayer and MediaPlaybackList. It does not sign into Discord, connect to the online catalog or access the Electron profile. The original app remains the reference for navigation, artwork, typography, animations, DSP, lyrics, playlists, sync, social features, settings and account behavior. Keep the original desktop build as the shipping target until parity is verified.

## Performance checks

Run `cargo test --locked -- --nocapture` with a Windows output device. The integration test queues two silent WAV items and checks that the position advances on both. The printed times are elapsed from adding the first file. They do not measure acoustic latency or the gap between tracks.

The preview samples the Playing state after a manual track selection and counts observed buffering transitions. Short interruptions can fall between samples. Compare release builds on the same machine, same output device and same tracks. Check cold start, repeat play, rapid switching, queue transitions, minimized playback and long sessions. Record memory, CPU, time to first output, and stalls separately.

For the Electron branch, inspect the latest Performance measures named cyanide:start and cyanide:buffer in renderer DevTools. These cover player initialization or load to PLAYING and subsequent buffering to PLAYING. They exclude upstream search and resolution. Compare Audio Lab open, closed and minimized. Correlate freezes with network waits, renderer long tasks and audio device events before assigning a cause.

## Windows shell and playlists

Home, Search, Library, Liked Songs, Stats, Audio Lab tempo controls, Settings and Always-On Display use a native egui layout. Other navigation destinations show preview notices. Mood and service chips are display-only. The logo is loaded from the original public assets. The icon atlas is rendered from the project's lucide-react package, with attribution in assets/LUCIDE-LICENSE. Fonts fall back to Segoe UI. The queue, liked paths, playlist metadata, sidebar, pure black setting, volume, repeat and shuffle are saved locally on normal exit in %LOCALAPPDATA%\CyanideNativePreview\library.json. Reopening restores the queue without autoplay. Close the preview before removing this file to reset the library.

Use Library → Add local files to select audio, then Import playlists to choose a YouTube Music CSV. The importer reads Video ID or Title columns and optional Artist. Files are matched by filename stem against the ID or Artist - Title (Title alone without an artist). Duplicate matches are left unresolved. The list provides shortcuts to the local playback queue. Next and Previous follow that queue. Import never opens links or paths in the CSV. Streaming, account sync and online catalog search are unavailable.


## Windows integration

Open Settings → Open panel to start a WebView2 child window containing a bundled diagnostic page. The title changes to WebView2 connected when the page sends a readiness signal. Close the panel or navigate away to drop the child window. The WebView2 Runtime is needed for this check only. Its profile is separate from the existing Cyanide app. No streaming provider is connected.

Use Ctrl+B to collapse the sidebar, the moon icon for Always-On Display, Esc to leave it, Space to toggle playback and Ctrl+Left or Ctrl+Right to change tracks. Audio Lab currently adjusts the Windows playback rate. Equalization, pitch, effects and crossfade remain unported.
