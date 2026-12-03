# ADMxTV v1.1.01

## Cross-Platform Release Assets
- **Windows PC**: `.exe` Installer (`setup.exe`) & Portable `.exe`
- **macOS (Intel & Apple Silicon)**: Universal `.dmg` & `.zip`
- **Linux**: `.AppImage` & `.deb` packages
- **Android Smartphone / Tablet / TV**: `.apk`, `.aab` & `.xapk` bundles
- **iPhone / iPad (iOS)**: Unsigned `.ipa` (for Sideloadly / AltStore / Xcode signing) + Safari PWA ("Add to Home Screen")
- **Web Suite**: Standalone `.zip` bundle for self-hosting or GitHub Pages

## Highlights
- **Guest Mode (Login-Free Launch):** Launches directly into live TV playback on every device without requiring sign-in.
- **Optional Cross-Device Cloud Sync:** Sign in with Google anytime from Favorites or Settings to sync your favorite channels across devices via Cloud Firestore.
- **Voice Channel Search (Web & Desktop):** Use the microphone button in the search bar (Web Speech API) to find channels hands-free.
- **Desktop Keyboard Shortcuts:** `Space` (Play/Pause), `F` (Fullscreen), `M` (Mute), `P` (Picture-in-Picture), `S` (Settings), `Arrow Keys` / `ChannelUp` / `ChannelDown` (Channel zapping).
- **Stability & Performance:** Resolved Chromium WebView renderer crashes on low-memory Android devices and improved HLS/FLV stream buffering.
