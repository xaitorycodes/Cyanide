# Third-Party Notices and Attribution

Cyanide is licensed under the **GNU General Public License v3.0 or later** (`GPL-3.0-or-later`).
See [`LICENSE`](./LICENSE) for the full license text.

In accordance with **GPL-3.0 Sections 4 and 5**, Cyanide retains and documents the following copyright and upstream attribution notices:

## Upstream Foundations

1. **YumaPlayer**
   - Upstream Repository: https://github.com/MuwMx/YumaPlayer
   - Author / Copyright: MuwMix (2026)
   - License: GNU General Public License v3.0 (GPL-3.0)
   - Role in Cyanide: Crossfade curve concepts, Audio Lab / DSP feature design, multi-provider lyrics orchestration concepts, free lyrics translation fallback patterns, sleep-timer end-of-track behavior, catalog/discovery architecture, and Stage 2 lossless ecosystem ports/adaptations (`TrackMatcher.kt` -> `server/lossless/trackMatcher.ts`, `FlacQuality.kt` quality tier mapping, `FlacStreamRegistry.kt` multi-provider resolution patterns, `SupportedLocalAudio.kt` format handling, and `SafDirectoryManager.kt` Android SAF persistence concepts).

2. **ArchiveTune**
   - Author / Copyright: Rukamori (https://github.com/rukamori, 2026)
   - License: GNU GPL-3.0
   - Upstream foundation of YumaPlayer (acknowledged in YumaPlayer's source headers).

3. **Metrolist, SimpMusic, and Mochy-Music**
   - License: GNU GPL-3.0
   - Upstream projects acknowledged by YumaPlayer for InnerTube catalog patterns and community lyrics API conventions.

## Cyanide Original / Platform-Specific Code

The following subsystems in Cyanide are independently implemented for Windows, macOS, Android, and Web while preserving Cyanide's GPL-3.0 obligations:
- Cross-platform React / TypeScript / Tailwind CSS interface (`src/`)
- Express / Node YouTube Music catalog, matching, stream proxy, and free lyrics aggregator (`server.ts`, `server/`)
- Electron desktop shell, Windows SMTC / taskbar integration, macOS media key integration, OS-encrypted auth storage, and Discord IPC Listening Status (`electron/`)
- Single authoritative Android `NativeAudioService` Foreground Service, `MediaSessionCompat`, and Keystore AES-256-GCM vault (`android/`)
- Cloudflare Worker OAuth2 proxy and social/sync backend (`cloudflare/`)

## Key Open-Source Libraries Used

- **React & React DOM** (MIT)
- **Vite & TypeScript** (MIT / Apache-2.0)
- **Tailwind CSS** (MIT)
- **Express & cookie-parser** (MIT)
- **Lucide React** (ISC)
- **Electron & electron-builder** (MIT)
- **Capacitor & @capacitor/android** (MIT)
- **@capawesome/capacitor-nodejs** (MIT)

## External Free Public Data Providers

When used, Cyanide queries public endpoints including YouTube Music InnerTube, LyricsPlus, BetterLyrics, LRCLIB, KuGou, SimpMusic Lyrics, Unison, Deezer public charts, SponsorBlock, and Google Translate / Unison translation endpoints. No private or leaked user credential pools are bundled or used.
