# Cyanide

Desktop music player for Windows. Plays full tracks from YouTube Music, syncs your YouTube and Spotify playlists, and shows time-synced lyrics. Includes an equalizer, Discord Rich Presence, and a compact mini player.

Based on [YumaPlayer](https://github.com/MuwMx/YumaPlayer) (GPL-3.0).

## Features

- Search across YouTube Music and Spotify; Spotify tracks play through the matching YouTube Music upload
- Synced lyrics from LRCLIB with manual offset and translation
- Similar-song suggestions (optional, needs `GEMINI_API_KEY`)
- Equalizer, reverb, loudness, 8D panning, pitch and tempo
- Google/YouTube and Spotify playlist sync, public playlist import
- Windows media controls, Discord Rich Presence, mini player

## Development

```bash
npm install
cp .env.example .env   # fill in the keys you need
npm run dev            # http://localhost:3000
```

## Cloud backend (`f00lish.xyz`)

Public builds keep secrets in a Cloudflare Worker (`cloudflare/cyanide-api-worker.js`):

1. Create a Worker with that script and add the routes `f00lish.xyz/auth/*` and `f00lish.xyz/api/cyanide/*`.
2. Add the variables `GEMINI_API_KEY`, `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `DISCORD_CLIENT_ID`.
3. Register `https://f00lish.xyz/auth/spotify/callback` (Spotify dashboard) and `https://f00lish.xyz/auth/google/callback` (Google Cloud Console) as redirect URIs.

## Windows build

```bash
build-windows.bat
# or
npm run build:win
```

The installer and portable `.exe` are written to `release-win/`.
