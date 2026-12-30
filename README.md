<div align="center">

<img src="ui/icon.png" alt="Lyra" width="120" />

# Lyra

**中文** | [English](README_EN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Rust](https://img.shields.io/badge/Rust-Tauri%20v2-orange?logo=rust&logoColor=white)](https://tauri.app/)
[![Release](https://img.shields.io/github/v/release/Steve-pixel-cpu/lyra)](https://github.com/Steve-pixel-cpu/lyra/releases)
[![CI](https://github.com/Steve-pixel-cpu/lyra/actions/workflows/ci.yml/badge.svg)](https://github.com/Steve-pixel-cpu/lyra/actions/workflows/ci.yml)

取名自古希腊天琴座与阿波罗里拉琴。基于 **Rust + Tauri v2** 的纯原生轻量桌面音乐播放器，无 Python 运行时、无 Electron 臃肿体积（安装包 ~1.5 MB），支持网易云音乐与 B 站音频流、同步滚动歌词、10 段参量均衡器以及内置 **MCP 点歌服务**。

</div>

<details>
<summary><b>目录</b></summary>

- [功能特性](#功能特性)
- [MCP 点歌与控制服务](#mcp-点歌与控制服务)
- [快捷键](#快捷键)
- [本地开发与打包](#本地开发与打包)
- [项目结构](#项目结构)
- [免责声明](#免责声明)
- [License](#license)

</details>

## 功能特性

- **双音源与发现页**：支持网易云音乐与 B 站音频检索，内置网易云热搜榜、每日推荐、私人漫游 FM 与最近搜索记录；自定义 `mstream://` 协议原生支持 HTTP Range 秒拖进度条。
- **沉浸式正在播放页**：大唱片旋转动效、实时音频频谱可视化、双语同步滚动歌词（点击歌词跳转进度），下方内嵌网易云热评与最新评论（只读分页）。
- **10 段 WebAudio 均衡器**：内置 8 套声学预设（原声/流行/摇滚/爵士/古典/电子/人声突出/低音增强）、低音增强与立体声场宽度调节，支持柔和淡入淡出切歌。
- **多播放模式与桌面体验**：支持顺序循环、单曲循环、随机播放、**播完当前停止**，以及睡眠定时、迷你置顶胶囊模式、Windows SMTC 系统媒体键联动与本地听歌统计。
- **网易云扫码登录与歌单同步**：内置二维码登录，支持同步云端收藏与自建歌单，也可在本地创建/管理自定义歌单与多选批量下载。
- **现代极简 UI**：支持浅色 / 深色主题、自定义主题强调色（含多套精选色板与任意 RGB 拾色器）、中英文界面实时切换，以及可手动折叠的侧边栏。

## MCP 点歌与控制服务

在 **设置 → 点歌服务 (MCP)** 中一键开启本地 Streamable HTTP MCP 服务（默认地址 `http://127.0.0.1:17654/mcp`），即可让 Claude Code、Cursor、Aulos 等 AI Agent 直接帮你搜歌、点歌、切歌、调音效或查询评论与歌词。

客户端配置示例：

```json
{
  "mcpServers": {
    "lyra": {
      "url": "http://127.0.0.1:17654/mcp"
    }
  }
}
```

内置 **17 个 MCP 工具**：

| 分类 | 工具 |
| --- | --- |
| 搜索与发现 | `music_search`、`music_hot_search`、`music_daily_recommend`、`music_personal_fm`、`music_comments`、`music_lyric` |
| 播放与队列 | `music_play`、`music_control`、`music_state`、`music_queue_add`、`music_queue_list`、`music_queue_clear`、`music_sleep_timer` |
| 歌单与下载 | `music_favorites`、`music_playlists`、`music_downloads`、`music_eq` |

## 快捷键

| 功能 | 快捷键 |
| --- | --- |
| 搜索歌曲 | `Ctrl + F` |
| 打开设置 | `Ctrl + ,` |
| 播放 / 暂停 | `Space` |
| 上一首 / 下一首 | `Ctrl + ←` / `Ctrl + →` |
| 快退 / 快进 5 秒 | `←` / `→` |
| 关闭弹窗 / 收起详情页 | `Esc` |

## 本地开发与打包

环境要求：
- [Rust](https://www.rust-lang.org/tools/install)（stable 工具链）
- [Tauri CLI v2](https://tauri.app/start/prerequisites/)：`cargo install tauri-cli --version "^2"`

```bash
# 运行单元测试
cd src-tauri
cargo test

# 启动开发模式
cargo tauri dev

# 构建 Release 可执行文件与 Windows NSIS 安装包
cargo tauri build
```

打包产物位于：
- `src-tauri/target/release/music-player.exe`
- `src-tauri/target/release/bundle/nsis/Lyra_1.0.0_x64-setup.exe`

## 项目结构

```text
music-player/
├── ui/                     # 零构建原生前端 (HTML / CSS / ES6 JS / 中英 i18n)
│   ├── index.html
│   ├── radio.js / radio.css
│   ├── i18n.js / qrcode.js / icon.png
│   └── shared/             # 主题色板、Design Tokens、悬浮提示与外壳样式
├── src-tauri/              # Rust + Tauri v2 原生后端
│   ├── src/main.rs         # 音源搜索、mstream Range 协议、下载管理、窗口状态
│   ├── src/netease_login.rs# 网易云 EAPI 加密、扫码登录、歌单与详情接口
│   └── src/mcp.rs          # 内置 Streamable HTTP MCP 点歌服务
└── .github/workflows/      # CI 测试与 Tag 自动发版工作流
```

## 免责声明

本软件为开源学习与个人本地桌面客户端工具，本身不存储、不提供、不分发任何受版权保护的音频内容。所有在线音乐元数据、歌词、评论及音频流均来自第三方平台公开接口，仅限个人学习与非商业用途体验。请尊重音乐版权，支持正版，并在遵守相关法律法规及平台服务条款的前提下使用本软件；因不当使用产生的任何法律责任由使用者自行承担。

## License

[MIT License](LICENSE) © 2026 steve-pixel-cpu
