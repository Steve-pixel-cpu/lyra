<div align="center">

<img src="ui/icon.png" alt="Lyra" width="120" />

# Lyra

[中文](README.md) | **English**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Rust](https://img.shields.io/badge/Rust-Tauri%20v2-orange?logo=rust&logoColor=white)](https://tauri.app/)
[![Release](https://img.shields.io/github/v/release/Steve-pixel-cpu/lyra)](https://github.com/Steve-pixel-cpu/lyra/releases)
[![CI](https://github.com/Steve-pixel-cpu/lyra/actions/workflows/ci.yml/badge.svg)](https://github.com/Steve-pixel-cpu/lyra/actions/workflows/ci.yml)

Named after the Ancient Greek constellation Lyra and Apollo's lyre. A lightweight, native desktop music player built with **Rust + Tauri v2** (~1.6 MB NSIS installer, zero Python/Electron overhead), featuring NetEase Cloud Music & Bilibili audio streaming, synced bilingual lyrics, a 10-band WebAudio EQ, and a built-in **MCP server** for AI agents.

</div>

## Features

- **Dual Sources & Discovery**: Search NetEase Cloud Music & Bilibili audio with NetEase Hot Search, Daily Mix, Personal FM, and search history. Custom `mstream://` protocol supports instant HTTP Range seeking.
- **Immersive Now Playing**: Spinning vinyl cover art, live audio frequency visualizer, synced bilingual lyrics (click any line to seek), and inline read-only NetEase comments underneath.
- **10-Band WebAudio Equalizer**: 8 acoustic presets (Flat, Pop, Rock, Jazz, Classical, Electronic, Vocal, Bass Boost), bass shelf, stereo width control, and smooth play/pause fading.
- **Desktop Ergonomics**: Repeat All, Repeat One, Shuffle, **Stop After Track**, Sleep Timer, Always-on-Top Mini Mode, Windows SMTC MediaSession controls, and local listening stats.
- **NetEase QR Login & Playlists**: Scan-to-login support for syncing cloud favorites and playlists, plus local custom playlists and batch downloading.
- **Clean Modern UI**: Light & Dark themes, curated accent palettes + custom RGB color picker, instant Chinese / English language switching, and a collapsible sidebar.

## Built-in MCP Server

Enable the local Streamable HTTP MCP server in **Settings → MCP Service** (default: `http://127.0.0.1:17654/mcp`) to let AI agents (Claude Code, Cursor, Aulos, etc.) search, queue, play, control EQ, and read lyrics or comments directly.

```json
{
  "mcpServers": {
    "lyra": {
      "url": "http://127.0.0.1:17654/mcp"
    }
  }
}
```

Includes **17 MCP tools**: `music_search`, `music_hot_search`, `music_daily_recommend`, `music_personal_fm`, `music_comments`, `music_lyric`, `music_play`, `music_control`, `music_state`, `music_queue_add`, `music_queue_list`, `music_queue_clear`, `music_sleep_timer`, `music_favorites`, `music_playlists`, `music_downloads`, and `music_eq`.

## Keyboard Shortcuts

| Action | Shortcut |
| --- | --- |
| Search tracks | `Ctrl + F` |
| Open settings | `Ctrl + ,` |
| Play / Pause | `Space` |
| Previous / Next track | `Ctrl + ←` / `Ctrl + →` |
| Seek -5s / +5s | `←` / `→` |
| Close modal / Collapse overlay | `Esc` |

## Development & Building

Prerequisites:
- [Rust](https://www.rust-lang.org/tools/install) (stable toolchain)
- [Tauri CLI v2](https://tauri.app/start/prerequisites/): `cargo install tauri-cli --version "^2"`

```bash
# Run Rust unit tests
cd src-tauri
cargo test

# Run in development mode
cargo tauri dev

# Build release executable & Windows NSIS installer
cargo tauri build
```

## Disclaimer

Lyra is a personal desktop client created for learning and non-commercial use. It does not host, store, or distribute copyrighted audio. All online metadata, lyrics, comments, and streams are retrieved from public third-party interfaces. Please respect copyright and support official music services; users are solely responsible for complying with applicable laws and platform terms.

## License

[MIT License](LICENSE) © 2026 steve-pixel-cpu
