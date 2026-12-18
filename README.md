# Cyanide

Cross-platform music player for Windows, macOS, Android, and Web. Streams full tracks from YouTube Music, syncs playlists, shows word-synced lyrics with translation and romanization, includes Audio Lab DSP, OS-native media controls, mandatory Discord OAuth2 sign-in, and Discord Listening Status.

Based on [YumaPlayer](https://github.com/MuwMx/YumaPlayer) (MuwMix, GPL-3.0) and upstream foundations including ArchiveTune (© Rukamori, GPL-3.0). Licensed under GNU GPL-3.0 — see [`LICENSE`](./LICENSE) and [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md).

## Features

- Search across YouTube Music and imported Spotify/YouTube playlists with instant suggestions and full search overview
- Multi-provider synced lyrics (LyricsPlus, BetterLyrics, SimpMusic, KuGou, Unison, LRCLIB) with manual sync offset, free translation, algorithmic romanization, and shareable PNG lyric cards
- Proactive next-track stream and lyrics prefetching with automatic stream recovery
- Audio Lab DSP: parametric EQ, preamp, reverb, loudness compressor, 8D stereo orbit, spatial stage, tempo & pitch
- Real offline audio byte caching and local file playback (FLAC, MP3, WAV, M4A, Opus)
- Native OS media controls: Windows SMTC & taskbar controls, macOS media controls, Android single authoritative `MediaSessionCompat` + lock-screen & Bluetooth controls
- Mandatory Discord OAuth2 authentication with OS-encrypted credential storage and optional Discord Listening Status on desktop

## Development

```bash
npm install
cp .env.example .env   # fill in the keys you need
npm run dev            # http://localhost:3000
```

## Cloud backend (`f00lish.xyz`)

Public builds keep OAuth client secrets and sync data in Cloudflare Workers (`cloudflare/`):

1. Configure the API Worker routes (`f00lish.xyz/auth/*`, `f00lish.xyz/api/cyanide/*`).
2. Add the variables `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, and optional `GEMINI_API_KEY` / `AUDD_API_KEY`.
3. Register the OAuth redirect URIs in Discord, Google Cloud Console, and Spotify Developer Dashboard.

## Platform builds

```bash
npm run build:win      # Windows installer & portable .exe -> release-win/
npm run build:mac      # macOS build -> release-mac/
npm run build:android  # Signed Android APK -> android/app/build/outputs/apk/release/
```
