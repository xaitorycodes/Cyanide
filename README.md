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

## Public Cloud Backend on `f00lish.xyz` (Cloudflare Worker)

To ship a **public Windows `.exe`** without ever putting private API keys inside GitHub or the installer, deploy `/cloudflare/cyanide-api-worker.js` to Cloudflare Workers:

1. In Cloudflare Dashboard → **Workers & Pages** → create a Worker and paste `/cloudflare/cyanide-api-worker.js`.
2. Add two routes on `f00lish.xyz`:
   - `f00lish.xyz/auth/*`
   - `f00lish.xyz/api/cyanide/*`
3. Under the Worker's **Settings → Variables and Secrets**, add:
   - `GEMINI_API_KEY` *(Secret)*
   - `SPOTIFY_CLIENT_ID` *(Text)* & `SPOTIFY_CLIENT_SECRET` *(Secret)*
   - `GOOGLE_CLIENT_ID` *(Text)* & `GOOGLE_CLIENT_SECRET` *(Secret)*
   - `DISCORD_CLIENT_ID` *(Text)*
4. Add `https://f00lish.xyz/auth/spotify/callback` in the Spotify Developer Dashboard and `https://f00lish.xyz/auth/google/callback` in Google Cloud Console under **Redirect URIs**.

Once deployed, any public `Cyanide-Setup.exe` build automatically connects to `https://f00lish.xyz` with zero `.env` setup required by end users.

## Building the Windows Installer (`.exe`)

Run `build-windows.bat` on Windows or execute:

```bash
npm run build
npm run desktop:dist
```

The NSIS installer and portable executable are output to `release/`.
