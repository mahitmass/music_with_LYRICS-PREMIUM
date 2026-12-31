# yt-client (Phase 2)

Reserved for the isolated YouTube Music client mode (`https://music.youtube.com/` in a separate sandboxed `BrowserWindow` with `partition: 'persist:ytmusic'`).

Zero code from `local/` will be loaded when this mode is active. Switch wiring lives in root `main.js`.
