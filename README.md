# Cyanide

A sleek, high-craft desktop & web music player combining YouTube Music full-length playback, Spotify catalog & playlist syncing, Apple Music–style word-glide synchronized lyrics, Gemini AI similar-song discovery, a live 5-band Audio Lab DSP engine, and Discord Rich Presence.

> Cyanide was partially built on [YumaPlayer](https://github.com/MuwMx/YumaPlayer)'s architecture — an awesome open-source Android music player. Please star [MuwMx/YumaPlayer](https://github.com/MuwMx/YumaPlayer) on GitHub!

## Features

- **Unified Spotify + YouTube Music Search**: Searches both catalogs, ranks popular studio versions first, and routes every Spotify song through **YouTube Music full-length playback** automatically.
- **Apple Music–Style Synced Lyrics**: Auto-fetched duration-matched lyrics from LRCLIB with smooth word-by-word glide, manual sync nudge, Romaji/Translation toggle, and collapsible Lyrics Controls.
- **Gemini AI Similar Songs**: Discovers sonically matched tracks using Gemini (`GEMINI_API_KEY`) and resolves every pick to full-length YouTube Music audio.
- **Audio Lab DSP & Live Visualizer**: 5-band equalizer (`60 Hz – 14 kHz`), preamp, Hall Reverb, EBU R128 loudness boost, 8D Spatial Orbit, pitch & tempo controls, real-time FFT spectrum + oscilloscope waveform, and sleep timer with fade-out.
- **Account Sync & Installer**: Pre-customization onboarding for Google/YouTube and Spotify playlist sync, public playlist URL importer, Discord Rich Presence (Windows `.exe`), and NSIS Windows installer build (`build-windows.bat`).

## Local Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in the keys you want to use (`.env` is gitignored so your secrets are never pushed to GitHub):
   ```env
   GEMINI_API_KEY="your-gemini-api-key"
   SPOTIFY_CLIENT_ID="your-spotify-client-id"
   SPOTIFY_CLIENT_SECRET="your-spotify-client-secret"
   SPOTIFY_REDIRECT_URI="https://f00lish.xyz/auth/spotify/callback"
   GOOGLE_CLIENT_ID="your-google-client-id"
   GOOGLE_CLIENT_SECRET="your-google-client-secret"
   DISCORD_CLIENT_ID="your-discord-app-id"
   ```
3. Start in development mode:
   ```bash
   npm run dev
   ```
   Opens at `http://localhost:3000`.

## Spotify OAuth Redirect via `f00lish.xyz` (Cloudflare)

Cyanide routes Spotify sign-in through `https://f00lish.xyz/auth/spotify/callback` and forwards the authorization code safely back to Cyanide (web or Windows `.exe`).

- **Option A — Cloudflare Worker**: Deploy `/cloudflare/spotify-redirect-worker.js` and bind route `f00lish.xyz/auth/spotify/callback*`.
- **Option B — Cloudflare Pages / Static Hosting**: Drop `/cloudflare/auth/spotify/callback/index.html` into your `f00lish.xyz` site at `/auth/spotify/callback/index.html`.
- In the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), add `https://f00lish.xyz/auth/spotify/callback` under **Redirect URIs**.

## Building the Windows Installer (`.exe`)

Run `build-windows.bat` on Windows or execute:

```bash
npm run build
npm run desktop:dist
```

The NSIS installer and portable executable are output to `release/`.
