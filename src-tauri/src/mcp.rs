// ============================ MCP 点歌服务器 (Streamable HTTP @ 127.0.0.1) ============================
// 在已运行的播放器进程内监听 127.0.0.1:8766/mcp, 对外提供点歌/播放控制服务。
// 仅实现 MCP 规范的 Streamable-HTTP JSON 子集 (无 SSE 推送, 纯 JSON 响应, 每请求一连接):
//   initialize / notifications/initialized / ping / tools/list / tools/call
// 播放控制权在前端 WebView: 工具调用通过 emit 事件通知前端执行, 播放状态由前端上报。

use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub const MCP_PORT: u16 = 8766;
const MCP_PATH: &str = "/mcp";
const MAX_BODY: usize = 1024 * 1024;
const SERVER_NAME: &str = "lyra";
const SERVER_VERSION: &str = "1.0.0";

// ---------------- 播放状态 (前端上报, MCP 工具读取) ----------------

#[derive(Clone, Default)]
pub struct PlaybackState {
    pub song: Option<Value>, // 当前歌曲 { id, name, artist, source, ... }
    pub playing: bool,
    pub position: f64, // 秒
    pub duration: f64,
    pub volume: u32, // 0-100
    pub queue: Vec<Value>,
    pub queue_index: i64,
    pub mode: String, // order | one | shuffle | stop
    pub sleep_remaining_sec: i64,
    pub stats: Value,
}

fn playback_state() -> &'static Mutex<PlaybackState> {
    static ST: OnceLock<Mutex<PlaybackState>> = OnceLock::new();
    ST.get_or_init(|| Mutex::new(PlaybackState {
        mode: "order".into(),
        queue_index: -1,
        ..Default::default()
    }))
}

pub fn update_playback_state(v: Value) {
    if let Ok(mut st) = playback_state().lock() {
        st.song = v.get("song").filter(|s| s.is_object()).cloned();
        st.playing = v.get("playing").and_then(|p| p.as_bool()).unwrap_or(false);
        st.position = v.get("position").and_then(|p| p.as_f64()).unwrap_or(0.0);
        st.duration = v.get("duration").and_then(|p| p.as_f64()).unwrap_or(0.0);
        st.volume = v.get("volume").and_then(|p| p.as_u64()).unwrap_or(0) as u32;
        st.queue = v
            .get("queue")
            .and_then(|q| q.as_array())
            .cloned()
            .unwrap_or_default();
        st.queue_index = v.get("index").and_then(|i| i.as_i64()).unwrap_or(-1);
        st.mode = v
            .get("mode")
            .and_then(|m| m.as_str())
            .unwrap_or("order")
            .to_string();
        st.sleep_remaining_sec = v
            .get("sleep_remaining_sec")
            .and_then(|s| s.as_i64())
            .unwrap_or(0);
        if let Some(stats) = v.get("stats") {
            if stats.is_object() {
                st.stats = stats.clone();
            }
        }
    }
}

fn enabled_flag() -> &'static AtomicBool {
    static F: AtomicBool = AtomicBool::new(false);
    &F
}

pub fn is_enabled() -> bool {
    enabled_flag().load(Ordering::Relaxed)
}

pub fn set_enabled(on: bool) {
    enabled_flag().store(on, Ordering::Relaxed);
}

// ---------------- 服务器生命周期 ----------------

static SHUTDOWN: OnceLock<tokio::sync::watch::Sender<bool>> = OnceLock::new();

/// 启动 MCP 监听循环 (幂等: 已在监听则只更新开关)
pub fn start(app: AppHandle) {
    set_enabled(true);
    if SHUTDOWN.get().is_some() {
        return; // 接受循环已在跑
    }
    let (tx, mut rx) = tokio::sync::watch::channel(false);
    if SHUTDOWN.set(tx).is_err() {
        return;
    }
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let listener = match tokio::net::TcpListener::bind(("127.0.0.1", MCP_PORT)).await {
            Ok(l) => l,
            Err(e) => {
                eprintln!("[mcp] 监听 127.0.0.1:{MCP_PORT} 失败: {e}");
                set_enabled(false);
                let _ = app2.emit("mcp-state-changed", json!({ "enabled": false, "error": format!("{e}") }));
                return;
            }
        };
        let _ = app2.emit("mcp-state-changed", json!({ "enabled": true }));
        loop {
            tokio::select! {
                _ = rx.changed() => {
                    if !*rx.borrow() { continue; }
                    break; // 停机
                }
                accepted = listener.accept() => {
                    match accepted {
                        Ok((stream, _addr)) => {
                            let app3 = app2.clone();
                            tauri::async_runtime::spawn(async move {
                                let _ = handle_connection(stream, app3).await;
                            });
                        }
                        Err(_) => continue,
                    }
                }
            }
        }
    });
}

pub fn stop() {
    set_enabled(false);
    if let Some(tx) = SHUTDOWN.get() {
        let _ = tx.send(true);
    }
}

// ---------------- 极简 HTTP 解析 (Connection: close, 一请求一连接) ----------------

async fn handle_connection(mut stream: tokio::net::TcpStream, app: AppHandle) -> std::io::Result<()> {
    // 读到头部结束 (含 Content-Length body)
    let mut buf = Vec::with_capacity(8 * 1024);
    let mut chunk = [0u8; 4096];
    let header_end;
    loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            return Ok(()); // 客户端关闭
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.len() > MAX_BODY + 64 * 1024 {
            write_response(&mut stream, 413, "payload too large", &[]).await?;
            return Ok(());
        }
        if let Some(pos) = find_header_end(&buf) {
            header_end = pos;
            break;
        }
    }
    let head = String::from_utf8_lossy(&buf[..header_end]).into_owned();
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_uppercase();
    let target = parts.next().unwrap_or("/").to_string();
    let path = target.split('?').next().unwrap_or("/").to_string();

    let mut content_length = 0usize;
    let mut origin: Option<String> = None;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let k = k.trim().to_ascii_lowercase();
            let v = v.trim();
            if k == "content-length" {
                content_length = v.parse().unwrap_or(0);
            } else if k == "origin" {
                origin = Some(v.to_string());
            }
        }
    }
    if content_length > MAX_BODY {
        write_response(&mut stream, 413, "payload too large", &[]).await?;
        return Ok(());
    }
    let body_start = header_end + 4;
    while buf.len() < body_start + content_length {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.len() > body_start + MAX_BODY {
            write_response(&mut stream, 413, "payload too large", &[]).await?;
            return Ok(());
        }
    }
    let body = buf
        .get(body_start..(body_start + content_length).min(buf.len()))
        .unwrap_or(&[])
        .to_vec();

    // 路由
    if path == MCP_PATH {
        if !origin_ok(origin.as_deref()) {
            write_response(&mut stream, 403, "forbidden origin", &[]).await?;
            return Ok(());
        }
        if method == "POST" {
            let (status, ctype, payload) = handle_mcp_post(&body, &app).await;
            write_response(&mut stream, status, &payload, &[("Content-Type", ctype)]).await?;
        } else {
            // 无服务端推送流: GET/SSE 不支持, 返回 405 (规范允许)
            write_response(&mut stream, 405, "method not allowed", &[]).await?;
        }
        return Ok(());
    }
    if path == "/" || path == "" {
        let info = format!(
            "music-player MCP server\r\nPOST {MCP_PATH} with JSON-RPC 2.0 (MCP Streamable HTTP)\r\n"
        );
        write_response(&mut stream, 200, &info, &[("Content-Type", "text/plain; charset=utf-8")]).await?;
        return Ok(());
    }
    write_response(&mut stream, 404, "not found", &[]).await?;
    Ok(())
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

/// 仅放行 localhost 来源 (浏览器场景防 DNS rebinding); 无 Origin 头 (curl/SDK) 放行
fn origin_ok(origin: Option<&str>) -> bool {
    match origin {
        None => true,
        Some(o) => {
            let host = o
                .strip_prefix("http://")
                .or_else(|| o.strip_prefix("https://"))
                .unwrap_or(o)
                .split('/')
                .next()
                .unwrap_or("");
            let host = host.split(':').next().unwrap_or(host);
            matches!(host, "localhost" | "127.0.0.1" | "[::1]" | "mcp.localhost")
        }
    }
}

async fn write_response(
    stream: &mut tokio::net::TcpStream,
    status: u16,
    body: &str,
    extra_headers: &[(&str, &str)],
) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        202 => "Accepted",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        _ => "Internal Server Error",
    };
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in extra_headers {
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(body.as_bytes()).await?;
    stream.flush().await?;
    Ok(())
}

// ---------------- MCP JSON-RPC 分发 ----------------

async fn handle_mcp_post(body: &[u8], app: &AppHandle) -> (u16, &'static str, String) {
    let parsed: Result<Value, _> = serde_json::from_slice(body);
    let Ok(msg) = parsed else {
        return (
            400,
            "application/json",
            json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } })
                .to_string(),
        );
    };

    // 批量与单条均支持
    let is_batch = msg.is_array();
    let items: Vec<Value> = if is_batch {
        msg.as_array().unwrap().clone()
    } else {
        vec![msg]
    };

    let mut out: Vec<Value> = Vec::new();
    for item in items {
        if let Some(resp) = dispatch_message(&item, app).await {
            out.push(resp);
        }
    }
    if out.is_empty() {
        return (202, "application/json", String::new()); // 纯通知: 202 无 body
    }
    let payload = if is_batch {
        Value::Array(out).to_string()
    } else {
        out.remove(0).to_string()
    };
    (200, "application/json", payload)
}

/// 返回 None 表示该消息是通知, 无需响应
async fn dispatch_message(msg: &Value, app: &AppHandle) -> Option<Value> {
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or_else(|| json!({}));

    if id.is_none() {
        // 通知 (notifications/initialized 等): 不回包
        return None;
    }
    let result = match method {
        "initialize" => Some(initialize_result(params)),
        "ping" => Some(json!({})),
        "tools/list" => Some(json!({ "tools": tool_specs() })),
        "tools/call" => Some(call_tool(&params, app).await),
        _ => None,
    };
    let Some(result) = result else {
        return Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32601, "message": format!("Method not found: {method}") }
        }));
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

fn initialize_result(params: Value) -> Value {
    let client_proto = params
        .get("protocolVersion")
        .and_then(|v| v.as_str())
        .unwrap_or("2025-06-18")
        .to_string();
    json!({
        "protocolVersion": client_proto,
        "capabilities": { "tools": {} },
        "serverInfo": { "name": SERVER_NAME, "version": SERVER_VERSION },
        "instructions": "Lyra 音乐播放器 MCP 服务: 支持搜歌(search_songs)、点歌(request_song)、加队列(queue_add)、查看播放状态(get_now_playing)、播放控制/跳转/切模式/收藏(playback_control)、调音量(set_volume)、睡眠定时(set_sleep_timer)、切换音效(set_eq_preset)、查热搜(get_hot_search)、查歌词(get_lyrics)、查评论(get_comments)、每日推荐(get_daily_recommend)、私人漫游FM(play_personal_fm)、查看与播放本地曲库/歌单(get_library / play_playlist)、查询听歌统计(get_listening_stats)、迷你置顶模式(set_mini_mode)。"
    })
}

// ---------------- 工具声明 ----------------

fn song_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "keyword": { "type": "string", "description": "歌名 / 歌手关键词" },
            "id": { "type": "string", "description": "歌曲 ID (netease 数字 id 或 bili BV 号), 与 source 搭配直选歌曲" },
            "source": { "type": "string", "enum": ["netease", "bili"], "description": "音源 (给 id 时必填)" }
        }
    })
}

fn tool_specs() -> Value {
    json!([
        {
            "name": "search_songs",
            "description": "按关键词搜索歌曲 (网易云 / B站), 返回候选列表",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "keyword": { "type": "string", "description": "歌名 / 歌手关键词" },
                    "source": { "type": "string", "enum": ["netease", "bili"], "description": "音源, 默认 netease" },
                    "limit": { "type": "integer", "description": "返回条数, 默认 10, 上限 50" }
                },
                "required": ["keyword"]
            }
        },
        {
            "name": "request_song",
            "description": "点歌: 搜索并立即在播放器中播放 (打断当前播放, 插入队列当前曲目之后)",
            "inputSchema": song_schema()
        },
        {
            "name": "queue_add",
            "description": "把歌曲追加到播放队列末尾 (不打断当前播放)",
            "inputSchema": song_schema()
        },
        {
            "name": "get_now_playing",
            "description": "查询播放器当前状态: 正在播放的歌曲、进度、音量、播放模式、队列接下来几首",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "playback_control",
            "description": "播放控制: play 播放 / pause 暂停 / toggle 切换 / next 下一首 / prev 上一首 / seek 跳转进度(需 position_sec) / set_mode 切播放模式(需 mode: order|one|shuffle|stop) / clear_queue 清空队列 / favorite_current 收藏或取消收藏当前歌曲",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["play", "pause", "toggle", "next", "prev", "seek", "set_mode", "clear_queue", "favorite_current"] },
                    "position_sec": { "type": "number", "minimum": 0, "description": "action=seek 时目标秒数" },
                    "mode": { "type": "string", "enum": ["order", "one", "shuffle", "stop"], "description": "action=set_mode 时的播放模式" }
                },
                "required": ["action"]
            }
        },
        {
            "name": "set_volume",
            "description": "设置播放器音量",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "volume": { "type": "integer", "minimum": 0, "maximum": 100, "description": "音量 0-100" }
                },
                "required": ["volume"]
            }
        },
        {
            "name": "set_sleep_timer",
            "description": "设置睡眠定时器: 传 minutes(分钟数, 0 表示取消) 或 after_track=true(播完当前歌曲即停)",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "minutes": { "type": "integer", "minimum": 0, "maximum": 480, "description": "倒计时分钟数, 0 为取消" },
                    "after_track": { "type": "boolean", "description": "true 表示播完当前曲目后停止" }
                }
            }
        },
        {
            "name": "set_eq_preset",
            "description": "切换均衡器音效预设或开关音效",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "preset": { "type": "string", "enum": ["flat", "pop", "rock", "jazz", "classical", "electronic", "vocal", "bass"], "description": "音效预设" },
                    "enabled": { "type": "boolean", "description": "是否启用音效" }
                }
            }
        },
        {
            "name": "get_hot_search",
            "description": "获取网易云音乐当前热搜榜词条列表",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "get_lyrics",
            "description": "获取网易云歌曲歌词(含翻译), 不传 id 则自动获取当前播放歌曲的歌词",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "网易云歌曲 ID (留空取当前播放曲目)" }
                }
            }
        },
        {
            "name": "get_comments",
            "description": "获取网易云歌曲精彩评论与最新评论, 不传 id 则自动获取当前播放歌曲的评论",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "网易云歌曲 ID (留空取当前播放曲目)" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 30, "description": "返回条数, 默认 10" }
                }
            }
        },
        {
            "name": "get_daily_recommend",
            "description": "获取已登录网易云账号的每日推荐歌曲列表",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "play_now": { "type": "boolean", "description": "true 时直接开始播放每日推荐" }
                }
            }
        },
        {
            "name": "play_personal_fm",
            "description": "拉取网易云私人漫游 (Personal FM) 推荐曲目并立即开始播放",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "get_library",
            "description": "查看本地曲库概览: 收藏数、全部自建歌单(ID/名称/曲目数)及本地下载数量",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "play_playlist",
            "description": "播放或追加本地歌单/收藏夹/本地下载",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": { "type": "string", "description": "歌单名称、歌单 ID, 或 'favorites'(我喜欢的) / 'downloads'(本地下载)" },
                    "append": { "type": "boolean", "description": "true 表示追加到播放队列而非替换当前队列" }
                },
                "required": ["target"]
            }
        },
        {
            "name": "get_listening_stats",
            "description": "查询本地听歌统计: 累计听歌时长、播放次数、最常听歌曲 Top 榜与最常听歌手 Top 榜",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "set_mini_mode",
            "description": "开启或关闭 Lyra 迷你置顶悬浮模式",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "enabled": { "type": "boolean", "description": "true 开启迷你置顶模式, false 恢复标准窗口" }
                },
                "required": ["enabled"]
            }
        }
    ])
}

// ---------------- 工具实现 ----------------

fn text_result(text: &str) -> Value {
    json!({
        "content": [ { "type": "text", "text": text } ],
        "isError": false
    })
}

fn error_result(text: &str) -> Value {
    json!({
        "content": [ { "type": "text", "text": text } ],
        "isError": true
    })
}

fn brief_songs(songs: &[crate::SongBrief]) -> Value {
    json!(songs
        .iter()
        .map(|s| json!({
            "id": s.id,
            "name": s.name,
            "artist": s.artist,
            "album": s.album,
            "duration": s.duration,
            "source": s.source,
            "vip": s.fee == 1,
        }))
        .collect::<Vec<_>>())
}

async fn search_songs(kw: &str, source: &str, limit: usize) -> Result<Vec<crate::SongBrief>, String> {
    let lim = Some(limit.clamp(1, 50));
    if source == "bili" {
        Ok(crate::bili_search(kw.to_string(), lim).await?.songs)
    } else {
        Ok(crate::netease_search(kw.to_string(), lim).await?.songs)
    }
}

/// 从参数解析出目标歌曲: 优先 id+source 直选, 否则按 keyword 搜第一个可播的
async fn pick_song(args: &Value) -> Result<(crate::SongBrief, String), String> {
    let id = args
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let source = args
        .get("source")
        .and_then(|v| v.as_str())
        .unwrap_or("netease");
    if let Some(id) = id {
        let (name, artist) = match source {
            "bili" => ("B站视频".into(), id.to_string()),
            _ => ("网易云歌曲".into(), String::new()),
        };
        return Ok((
            crate::SongBrief {
                id: json!(id),
                name,
                artist,
                album: String::new(),
                duration: 0.0,
                fee: 0,
                pic: String::new(),
                source: if source == "bili" { "bili" } else { "netease" }.into(),
            },
            String::new(),
        ));
    }
    let kw = args
        .get("keyword")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "需要提供 keyword 或 id+source".to_string())?;
    let songs = search_songs(kw, source, 10).await?;
    let chosen = songs
        .iter()
        .find(|s| !(source == "netease" && s.fee == 1))
        .ok_or_else(|| format!("「{kw}」没有可播放的结果 (可能全是 VIP 歌曲)"))?;
    let alternatives = brief_songs(&songs[..songs.len().min(5)]).to_string();
    Ok((chosen.clone(), alternatives))
}

async fn call_tool(params: &Value, app: &AppHandle) -> Value {
    let name = params.get("name").and_then(|n| n.as_str()).unwrap_or("");
    let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
    let result = run_tool(name, &args, app).await;
    match result {
        Ok(text) => text_result(&text),
        Err(e) => error_result(&e),
    }
}

async fn run_tool(name: &str, args: &Value, app: &AppHandle) -> Result<String, String> {
    match name {
        "search_songs" => {
            let kw = args
                .get("keyword")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "keyword 不能为空".to_string())?;
            let source = args.get("source").and_then(|v| v.as_str()).unwrap_or("netease");
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(10)
                .min(50) as usize;
            let songs = search_songs(kw, source, limit).await?;
            if songs.is_empty() {
                return Ok(format!("「{kw}」没有搜索到歌曲"));
            }
            Ok(format!(
                "共 {} 首 (音源 {}):\n{}",
                songs.len(),
                source,
                serde_json::to_string_pretty(&brief_songs(&songs)).map_err(|e| e.to_string())?
            ))
        }
        "request_song" => {
            let (song, alternatives) = pick_song(args).await?;
            let payload = json!({ "song": song });
            let _ = app.emit("mcp-req-play", payload);
            let mut text = format!(
                "已点歌: 「{}」 - {} (音源 {}), 播放器将立即播放",
                song.name, song.artist, song.source
            );
            if !alternatives.is_empty() {
                text.push_str(&format!("\n其他候选: {alternatives}"));
            }
            Ok(text)
        }
        "queue_add" => {
            let (song, _) = pick_song(args).await?;
            let _ = app.emit("mcp-req-queue", json!({ "song": song }));
            Ok(format!(
                "已加入队列: 「{}」 - {} (音源 {})",
                song.name, song.artist, song.source
            ))
        }
        "get_now_playing" => {
            let st = playback_state()
                .lock()
                .map(|g| g.clone())
                .map_err(|_| "状态锁不可用".to_string())?;
            let upcoming: Vec<Value> = st
                .queue
                .iter()
                .skip((st.queue_index + 1).max(0) as usize)
                .take(10)
                .cloned()
                .collect();
            let body = json!({
                "now_playing": st.song,
                "playing": st.playing,
                "position_sec": st.position,
                "duration_sec": st.duration,
                "volume": st.volume,
                "mode": st.mode,
                "sleep_remaining_sec": st.sleep_remaining_sec,
                "queue_len": st.queue.len(),
                "queue_index": st.queue_index,
                "up_next": upcoming,
            });
            serde_json::to_string_pretty(&body).map_err(|e| e.to_string())
        }
        "playback_control" => {
            let action = args
                .get("action")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少 action".to_string())?;
            if !matches!(
                action,
                "play" | "pause" | "toggle" | "next" | "prev" | "seek" | "set_mode" | "clear_queue" | "favorite_current"
            ) {
                return Err(format!("未知 action: {action}"));
            }
            let mut payload = json!({ "action": action });
            if action == "seek" {
                let pos = args
                    .get("position_sec")
                    .and_then(|v| v.as_f64())
                    .ok_or_else(|| "seek 需要提供 position_sec".to_string())?;
                payload["value"] = json!(pos.max(0.0));
            } else if action == "set_mode" {
                let m = args
                    .get("mode")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "set_mode 需要提供 mode".to_string())?;
                if !matches!(m, "order" | "one" | "shuffle" | "stop") {
                    return Err(format!("不支持的模式: {m}"));
                }
                payload["value"] = json!(m);
            }
            let _ = app.emit("mcp-req-control", payload);
            Ok(format!("已执行: {action}"))
        }
        "set_volume" => {
            let vol = args
                .get("volume")
                .and_then(|v| v.as_u64())
                .ok_or_else(|| "缺少 volume".to_string())?
                .clamp(0, 100) as u32;
            let _ = app.emit("mcp-req-control", json!({ "action": "volume", "value": vol }));
            Ok(format!("音量已设为 {vol}"))
        }
        "set_sleep_timer" => {
            let after_track = args.get("after_track").and_then(|v| v.as_bool()).unwrap_or(false);
            let minutes = args.get("minutes").and_then(|v| v.as_u64()).unwrap_or(0);
            let _ = app.emit(
                "mcp-req-control",
                json!({ "action": "sleep_timer", "minutes": minutes, "after_track": after_track }),
            );
            if after_track {
                Ok("已设置为播完当前曲目后停止".into())
            } else if minutes == 0 {
                Ok("已关闭睡眠定时器".into())
            } else {
                Ok(format!("已设置睡眠定时器: {minutes} 分钟后停止播放"))
            }
        }
        "set_eq_preset" => {
            let preset = args.get("preset").and_then(|v| v.as_str()).map(String::from);
            let enabled = args.get("enabled").and_then(|v| v.as_bool());
            let _ = app.emit(
                "mcp-req-control",
                json!({ "action": "eq", "preset": preset, "enabled": enabled }),
            );
            Ok("已更新音效设置".into())
        }
        "get_hot_search" => {
            let items = crate::netease_hot_search().await?;
            serde_json::to_string_pretty(&items).map_err(|e| e.to_string())
        }
        "get_lyrics" => {
            let id = resolve_netease_song_id(args)?;
            let lyr = crate::netease_lyric(id).await?;
            serde_json::to_string_pretty(&lyr).map_err(|e| e.to_string())
        }
        "get_comments" => {
            let id = resolve_netease_song_id(args)?;
            let lim = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(10).clamp(1, 30) as usize;
            let cm = crate::netease_comments(id, Some(lim), Some(0)).await?;
            serde_json::to_string_pretty(&cm).map_err(|e| e.to_string())
        }
        "get_daily_recommend" => {
            let songs = crate::netease_daily_recommend().await?;
            let play_now = args.get("play_now").and_then(|v| v.as_bool()).unwrap_or(false);
            if play_now && !songs.is_empty() {
                let _ = app.emit("mcp-req-list", json!({ "name": "每日推荐", "songs": songs, "append": false }));
            }
            serde_json::to_string_pretty(&brief_songs(&songs)).map_err(|e| e.to_string())
        }
        "play_personal_fm" => {
            let songs = crate::netease_personal_fm().await?;
            if songs.is_empty() {
                return Err("私人漫游未返回曲目".into());
            }
            let _ = app.emit("mcp-req-list", json!({ "name": "私人漫游", "songs": songs, "append": false }));
            Ok(format!(
                "已开启私人漫游，首曲: 「{}」 - {}",
                songs[0].name, songs[0].artist
            ))
        }
        "get_library" => {
            let lib = crate::load_music_library();
            let fav_count = lib.get("favorites").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
            let pls: Vec<Value> = lib
                .get("playlists")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .map(|p| json!({
                            "id": p.get("id"),
                            "name": p.get("name"),
                            "count": p.get("songs").and_then(|s| s.as_array()).map(|a| a.len()).unwrap_or(0),
                        }))
                        .collect()
                })
                .unwrap_or_default();
            let dl_count = crate::list_music_downloads(None).len();
            serde_json::to_string_pretty(&json!({
                "favorites_count": fav_count,
                "downloads_count": dl_count,
                "playlists": pls,
            }))
            .map_err(|e| e.to_string())
        }
        "play_playlist" => {
            let target = args
                .get("target")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "需要提供 target".to_string())?;
            let append = args.get("append").and_then(|v| v.as_bool()).unwrap_or(false);
            let _ = app.emit(
                "mcp-req-control",
                json!({ "action": "play_playlist", "target": target, "append": append }),
            );
            Ok(format!("已发送歌单播放指令: {target}"))
        }
        "get_listening_stats" => {
            let st = playback_state()
                .lock()
                .map(|g| g.stats.clone())
                .map_err(|_| "状态锁不可用".to_string())?;
            serde_json::to_string_pretty(&st).map_err(|e| e.to_string())
        }
        "set_mini_mode" => {
            let enabled = args.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
            let _ = app.emit("mcp-req-control", json!({ "action": "mini_mode", "value": enabled }));
            Ok(if enabled { "已开启迷你置顶模式".into() } else { "已退出迷你模式".into() })
        }
        _ => Err(format!("未知工具: {name}")),
    }
}

fn resolve_netease_song_id(args: &Value) -> Result<String, String> {
    if let Some(id) = args.get("id").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
        return Ok(id.to_string());
    }
    let st = playback_state()
        .lock()
        .map(|g| g.song.clone())
        .map_err(|_| "状态锁不可用".to_string())?;
    let Some(song) = st else {
        return Err("未提供 id 且当前没有正在播放的歌曲".into());
    };
    let src = song.get("source").and_then(|v| v.as_str()).unwrap_or("netease");
    if src != "netease" {
        return Err("当前播放曲目不是网易云音乐".into());
    }
    let id_val = song.get("id").ok_or_else(|| "当前曲目缺少 id".to_string())?;
    if let Some(s) = id_val.as_str() {
        Ok(s.to_string())
    } else if let Some(n) = id_val.as_i64() {
        Ok(n.to_string())
    } else {
        Err("当前曲目 id 无效".into())
    }
}
