// 音乐 — 纯 Rust + Tauri v2 独立轻量桌面音乐播放器
// 零 Python / 零 sidecar / 零本地端口 / 零 regex / Windows 原生 Schannel TLS
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![deny(warnings, clippy::all)]

use futures_util::StreamExt;
use mcp::MCP_PORT;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tokio::io::AsyncWriteExt;

mod mcp;
mod netease_login;

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const NETEASE_BASE: &str = "https://music.163.com";
const BILI_SEARCH_URL: &str = "https://search.bilibili.com/all";
const BILI_PLAYURL_API: &str = "https://api.bilibili.com/x/player/playurl";
const BILI_LINK_TTL: Duration = Duration::from_secs(30 * 60);

fn http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(UA)
            .gzip(true)
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(30))
            .pool_max_idle_per_host(8)
            .build()
            .expect("failed to build reqwest client")
    })
}

fn dl_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(UA)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(300))
            .build()
            .expect("failed to build download client")
    })
}

type BiliLinkCache = RwLock<HashMap<String, (Vec<String>, Instant)>>;

fn bili_link_cache() -> &'static BiliLinkCache {
    static CACHE: OnceLock<BiliLinkCache> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

fn dl_cancel_map() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static MAP: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn next_seq() -> u64 {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    SEQ.fetch_add(1, Ordering::Relaxed)
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
struct SongBrief {
    id: serde_json::Value,
    name: String,
    artist: String,
    album: String,
    duration: f64,
    fee: i64,
    pic: String,
    source: String,
}

#[derive(serde::Serialize)]
struct SearchResultDto {
    kw: String,
    songs: Vec<SongBrief>,
}

#[derive(serde::Serialize, Clone)]
struct SongUrlDto {
    id: String,
    url: Option<String>,
    source: String,
    level: Option<String>,
    br: Option<u64>,
    format: Option<String>,
}

fn quality_file() -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        return PathBuf::from(profile).join(".tool-hub").join("lyra-quality.txt");
    }
    std::env::temp_dir().join("lyra-quality.txt")
}

fn normalize_quality(q: &str) -> &'static str {
    match q.trim().to_ascii_lowercase().as_str() {
        "standard" => "standard",
        "higher" => "higher",
        "exhigh" => "exhigh",
        "lossless" => "lossless",
        "hires" => "hires",
        "jyeffect" => "jyeffect",
        "sky" => "sky",
        "jymaster" => "jymaster",
        _ => "exhigh",
    }
}

fn audio_quality_store() -> &'static RwLock<String> {
    static STORE: OnceLock<RwLock<String>> = OnceLock::new();
    STORE.get_or_init(|| {
        let initial = std::fs::read_to_string(quality_file())
            .ok()
            .map(|s| normalize_quality(&s).to_string())
            .unwrap_or_else(|| "exhigh".to_string());
        RwLock::new(initial)
    })
}

fn current_audio_quality() -> String {
    audio_quality_store()
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "exhigh".to_string())
}

type NeteaseLinkCache = RwLock<HashMap<String, (SongUrlDto, Instant)>>;

fn netease_link_cache() -> &'static NeteaseLinkCache {
    static CACHE: OnceLock<NeteaseLinkCache> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

#[tauri::command]
fn get_audio_quality() -> String {
    current_audio_quality()
}

#[tauri::command]
fn set_audio_quality(level: String) -> Result<String, String> {
    let norm = normalize_quality(&level).to_string();
    if let Ok(mut g) = audio_quality_store().write() {
        *g = norm.clone();
    }
    if let Ok(mut c) = netease_link_cache().write() {
        c.clear();
    }
    let path = quality_file();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(path, &norm).map_err(|e| e.to_string())?;
    Ok(norm)
}

#[derive(serde::Serialize, Clone)]
struct MusicDownloadDto {
    path: String,
    name: String,
    size: u64,
    modified: u64,
}

fn upgrade_https(url: &str) -> String {
    if let Some(rest) = url.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        url.to_string()
    }
}

fn url_encode_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for &b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(v) = u8::from_str_radix(hex, 16) {
                    out.push(v);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn html_unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(idx) = rest.find('&') {
        out.push_str(&rest[..idx]);
        let after = &rest[idx..];
        if let Some(semi) = after.find(';') {
            if semi <= 10 {
                let ent = &after[1..semi];
                let decoded = match ent {
                    "amp" => Some("&".to_string()),
                    "lt" => Some("<".to_string()),
                    "gt" => Some(">".to_string()),
                    "quot" => Some("\"".to_string()),
                    "apos" | "#39" | "#x27" => Some("'".to_string()),
                    "nbsp" => Some(" ".to_string()),
                    _ if ent.starts_with("#x") || ent.starts_with("#X") => {
                        u32::from_str_radix(&ent[2..], 16)
                            .ok()
                            .and_then(char::from_u32)
                            .map(|c| c.to_string())
                    }
                    _ if ent.starts_with('#') => ent[1..]
                        .parse::<u32>()
                        .ok()
                        .and_then(char::from_u32)
                        .map(|c| c.to_string()),
                    _ => None,
                };
                if let Some(ch) = decoded {
                    out.push_str(&ch);
                    rest = &after[semi + 1..];
                    continue;
                }
            }
        }
        out.push('&');
        rest = &rest[idx + 1..];
    }
    out.push_str(rest);
    out
}

fn parse_dur_secs(text: &str) -> f64 {
    let mut secs: u64 = 0;
    let mut any = false;
    for part in text.trim().split(':') {
        if let Ok(v) = part.parse::<u64>() {
            secs = secs * 60 + v;
            any = true;
        } else {
            return 0.0;
        }
    }
    if any { secs as f64 } else { 0.0 }
}

// ============================ 网易云音乐 ============================

#[tauri::command]
async fn netease_search(kw: String, limit: Option<usize>) -> Result<SearchResultDto, String> {
    let kw = kw.trim().to_string();
    if kw.is_empty() {
        return Ok(SearchResultDto { kw, songs: Vec::new() });
    }
    let lim = limit.unwrap_or(30).clamp(1, 50);
    let url = format!(
        "{NETEASE_BASE}/api/search/get/web?s={}&type=1&limit={lim}&offset=0",
        url_encode_component(&kw)
    );
    let resp = http_client()
        .get(&url)
        .header("Referer", NETEASE_BASE)
        .send()
        .await
        .map_err(|e| format!("网易云搜索请求失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("网易云接口 HTTP {}", resp.status().as_u16()));
    }
    let data: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("网易云返回 JSON 解析失败: {e}"))?;

    let mut songs = Vec::new();
    if let Some(arr) = data.pointer("/result/songs").and_then(|v| v.as_array()) {
        for s in arr {
            let Some(id) = s.get("id").filter(|v| !v.is_null()) else { continue };
            let artists = s
                .get("artists")
                .or_else(|| s.get("ar"))
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .take(3)
                        .filter_map(|x| x.get("name").and_then(|n| n.as_str()))
                        .collect::<Vec<_>>()
                        .join(" / ")
                })
                .filter(|x| !x.is_empty())
                .unwrap_or_else(|| "未知歌手".into());
            let album_obj = s.get("album").or_else(|| s.get("al"));
            let album = album_obj
                .and_then(|a| a.get("name"))
                .and_then(|n| n.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let pic = album_obj
                .and_then(|a| a.get("picUrl"))
                .and_then(|n| n.as_str())
                .map(upgrade_https)
                .unwrap_or_default();
            let dur_ms = s
                .get("duration")
                .or_else(|| s.get("dt"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let fee = s.get("fee").and_then(|v| v.as_i64()).unwrap_or(0);
            let name = s
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            songs.push(SongBrief {
                id: id.clone(),
                name,
                artist: artists,
                album,
                duration: (dur_ms / 100.0).round() / 10.0,
                fee,
                pic,
                source: "netease".into(),
            });
        }
    }
    // /api/search/get/web 通常不返回 album.picUrl, 批量补齐歌曲封面 (容错不阻塞搜索)
    let missing_ids: Vec<i64> = songs
        .iter()
        .filter(|s| s.pic.is_empty())
        .filter_map(|s| s.id.as_i64().or_else(|| s.id.as_str().and_then(|v| v.parse().ok())))
        .collect();
    if !missing_ids.is_empty() {
        if let Ok(detail) = crate::netease_login::song_details(&missing_ids).await {
            let mut pic_map = std::collections::HashMap::<i64, String>::new();
            if let Some(arr) = detail.get("songs").and_then(|v| v.as_array()) {
                for s in arr {
                    if let (Some(id), Some(url)) = (
                        s.get("id").and_then(|v| v.as_i64()),
                        s.pointer("/al/picUrl").and_then(|v| v.as_str()).filter(|u| !u.is_empty()),
                    ) {
                        pic_map.insert(id, upgrade_https(url));
                    }
                }
            }
            for song in &mut songs {
                if song.pic.is_empty() {
                    if let Some(id) = song.id.as_i64().or_else(|| song.id.as_str().and_then(|v| v.parse().ok())) {
                        if let Some(url) = pic_map.get(&id) {
                            song.pic = url.clone();
                        }
                    }
                }
            }
        }
    }
    Ok(SearchResultDto { kw, songs })
}

#[tauri::command]
async fn netease_song_pic(id: String) -> Result<String, String> {
    let num_id: i64 = id.trim().parse().map_err(|_| "无效的网易云歌曲 ID".to_string())?;
    let detail = crate::netease_login::song_details(&[num_id]).await?;
    let pic = detail
        .pointer("/songs/0/al/picUrl")
        .and_then(|v| v.as_str())
        .filter(|u| !u.is_empty())
        .map(upgrade_https)
        .unwrap_or_default();
    Ok(pic)
}

#[tauri::command]
async fn netease_url(id: String, br: Option<u32>, level: Option<String>) -> Result<SongUrlDto, String> {
    let song_id = id.trim().to_string();
    let eff_level = level
        .as_deref()
        .map(normalize_quality)
        .map(str::to_string)
        .unwrap_or_else(current_audio_quality);
    let cache_key = format!("{song_id}:{eff_level}");
    if let Ok(cache) = netease_link_cache().read() {
        if let Some((dto, ts)) = cache.get(&cache_key) {
            if ts.elapsed() < Duration::from_secs(600) && dto.url.is_some() {
                return Ok(dto.clone());
            }
        }
    }

    // 1) 优先走 EAPI v1 音质接口 (支持 HQ / 无损 SQ / Hi-Res / 高清环绕 / 沉浸环绕 / 超清母带)
    if let Ok(num_id) = song_id.parse::<i64>() {
        if let Ok(v1) = crate::netease_login::song_url_v1(num_id, &eff_level).await {
            if let Some(item) = v1.pointer("/data/0") {
                let audio_url = item
                    .get("url")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(upgrade_https);
                if audio_url.is_some() {
                    let dto = SongUrlDto {
                        id: song_id.clone(),
                        url: audio_url,
                        source: "netease".into(),
                        level: item.get("level").and_then(|v| v.as_str()).map(str::to_string),
                        br: item.get("br").and_then(|v| v.as_u64()),
                        format: item
                            .get("type")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_ascii_lowercase()),
                    };
                    if let Ok(mut cache) = netease_link_cache().write() {
                        cache.insert(cache_key, (dto.clone(), Instant::now()));
                    }
                    return Ok(dto);
                }
            }
        }
    }

    // 2) 回退旧接口 (兼容匿名/弱网场景, 按请求的音质档位映射码率)
    let fallback_br = match eff_level.as_str() {
        "standard" => 128000,
        "higher" => 192000,
        "exhigh" => 320000,
        _ => 999000,
    };
    let bitrate = br.unwrap_or(fallback_br);
    let url = format!(
        "{NETEASE_BASE}/api/song/enhance/player/url?ids=[{}]&br={bitrate}",
        url_encode_component(&song_id)
    );
    let cookie = crate::netease_login::load_cookie();
    let mut req = http_client()
        .get(&url)
        .header("Referer", NETEASE_BASE);
    if !cookie.is_empty() {
        req = req.header("Cookie", cookie);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("网易云音频地址请求失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("网易云接口 HTTP {}", resp.status().as_u16()));
    }
    let data: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("网易云地址解析失败: {e}"))?;
    let item = data.pointer("/data/0");
    let audio_url = item
        .and_then(|i| i.get("url"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(upgrade_https);
    let dto = SongUrlDto {
        id: song_id,
        url: audio_url,
        source: "netease".into(),
        level: item
            .and_then(|i| i.get("level"))
            .and_then(|v| v.as_str())
            .map(str::to_string),
        br: item.and_then(|i| i.get("br")).and_then(|v| v.as_u64()),
        format: item
            .and_then(|i| i.get("type"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_ascii_lowercase()),
    };
    if dto.url.is_some() {
        if let Ok(mut cache) = netease_link_cache().write() {
            cache.insert(cache_key, (dto.clone(), Instant::now()));
        }
    }
    Ok(dto)
}

#[derive(serde::Serialize)]
struct HotSearchItemDto {
    word: String,
    score: i64,
    content: String,
    icon_type: i64,
}

#[tauri::command]
async fn netease_hot_search() -> Result<Vec<HotSearchItemDto>, String> {
    // 1) 优先拉取带热度与简介的详情热搜榜
    let detail_url = format!("{NETEASE_BASE}/api/search/hot/detail");
    let cookie = crate::netease_login::load_cookie();
    let mut req = http_client()
        .get(&detail_url)
        .header("Referer", NETEASE_BASE);
    if !cookie.is_empty() {
        req = req.header("Cookie", &cookie);
    }
    if let Ok(resp) = req.send().await {
        if resp.status().is_success() {
            if let Ok(data) = resp.json::<serde_json::Value>().await {
                if let Some(arr) = data.get("data").and_then(|v| v.as_array()) {
                    let items: Vec<HotSearchItemDto> = arr
                        .iter()
                        .filter_map(|it| {
                            let word = it
                                .get("searchWord")
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())?
                                .to_string();
                            let score = it.get("score").and_then(|v| v.as_i64()).unwrap_or(0);
                            let content = it
                                .get("content")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .trim()
                                .to_string();
                            let icon_type =
                                it.get("iconType").and_then(|v| v.as_i64()).unwrap_or(0);
                            Some(HotSearchItemDto {
                                word,
                                score,
                                content,
                                icon_type,
                            })
                        })
                        .take(20)
                        .collect();
                    if !items.is_empty() {
                        return Ok(items);
                    }
                }
            }
        }
    }

    // 2) 回退经典简版热搜接口
    let fallback_url = format!("{NETEASE_BASE}/api/search/hot?type=1111");
    let resp = http_client()
        .get(&fallback_url)
        .header("Referer", NETEASE_BASE)
        .send()
        .await
        .map_err(|e| format!("获取网易云热搜失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("网易云热搜接口 HTTP {}", resp.status().as_u16()));
    }
    let data: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("热搜 JSON 解析失败: {e}"))?;
    let items = data
        .pointer("/result/hots")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let word = it
                        .get("first")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())?
                        .to_string();
                    let icon_type = it.get("iconType").and_then(|v| v.as_i64()).unwrap_or(0);
                    Some(HotSearchItemDto {
                        word,
                        score: 0,
                        content: String::new(),
                        icon_type,
                    })
                })
                .take(20)
                .collect()
        })
        .unwrap_or_default();
    Ok(items)
}

#[derive(serde::Serialize)]
struct CommentItemDto {
    id: i64,
    user_name: String,
    avatar: String,
    content: String,
    time_ms: i64,
    time_str: String,
    liked_count: i64,
    location: String,
    reply_user: String,
    reply_content: String,
}

#[derive(serde::Serialize)]
struct SongCommentsDto {
    total: i64,
    more: bool,
    hot_comments: Vec<CommentItemDto>,
    comments: Vec<CommentItemDto>,
}

fn parse_comment_list(arr: Option<&Vec<serde_json::Value>>) -> Vec<CommentItemDto> {
    let Some(list) = arr else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|c| {
            let content = c
                .get("content")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if content.is_empty() {
                return None;
            }
            let id = c.get("commentId").and_then(|v| v.as_i64()).unwrap_or(0);
            let user_name = c
                .pointer("/user/nickname")
                .and_then(|v| v.as_str())
                .unwrap_or("网易云用户")
                .to_string();
            let avatar = c
                .pointer("/user/avatarUrl")
                .and_then(|v| v.as_str())
                .map(upgrade_https)
                .unwrap_or_default();
            let time_ms = c.get("time").and_then(|v| v.as_i64()).unwrap_or(0);
            let time_str = c
                .get("timeStr")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let liked_count = c.get("likedCount").and_then(|v| v.as_i64()).unwrap_or(0);
            let location = c
                .pointer("/ipLocation/location")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let first_reply = c
                .get("beReplied")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first());
            let reply_user = first_reply
                .and_then(|r| r.pointer("/user/nickname"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let reply_content = first_reply
                .and_then(|r| r.get("content"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            Some(CommentItemDto {
                id,
                user_name,
                avatar,
                content,
                time_ms,
                time_str,
                liked_count,
                location,
                reply_user,
                reply_content,
            })
        })
        .collect()
}

#[tauri::command]
async fn netease_comments(
    id: String,
    limit: Option<usize>,
    offset: Option<usize>,
) -> Result<SongCommentsDto, String> {
    let song_id = id.trim();
    if song_id.is_empty() {
        return Err("无效的歌曲 ID".into());
    }
    let lim = limit.unwrap_or(20).clamp(1, 50);
    let off = offset.unwrap_or(0);
    let url = format!(
        "{NETEASE_BASE}/api/v1/resource/comments/R_SO_4_{}?limit={lim}&offset={off}",
        url_encode_component(song_id)
    );
    let cookie = crate::netease_login::load_cookie();
    let mut req = http_client()
        .get(&url)
        .header("Referer", NETEASE_BASE);
    if !cookie.is_empty() {
        req = req.header("Cookie", cookie);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("获取评论失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("网易云评论接口 HTTP {}", resp.status().as_u16()));
    }
    let data: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("评论 JSON 解析失败: {e}"))?;

    let total = data.get("total").and_then(|v| v.as_i64()).unwrap_or(0);
    let more = data.get("more").and_then(|v| v.as_bool()).unwrap_or(false);
    let hot_comments = parse_comment_list(data.get("hotComments").and_then(|v| v.as_array()));
    let comments = parse_comment_list(data.get("comments").and_then(|v| v.as_array()));

    Ok(SongCommentsDto {
        total,
        more,
        hot_comments,
        comments,
    })
}

#[derive(serde::Serialize)]
struct LyricDto {
    lrc: String,
    tlyric: String,
}

#[tauri::command]
async fn netease_lyric(id: String) -> Result<LyricDto, String> {
    let song_id = id.trim();
    if song_id.is_empty() {
        return Err("无效的歌曲 ID".into());
    }
    let url = format!(
        "{NETEASE_BASE}/api/song/lyric?id={}&lv=1&tv=1",
        url_encode_component(song_id)
    );
    let cookie = crate::netease_login::load_cookie();
    let mut req = http_client().get(&url).header("Referer", NETEASE_BASE);
    if !cookie.is_empty() {
        req = req.header("Cookie", cookie);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("获取歌词失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("网易云歌词接口 HTTP {}", resp.status().as_u16()));
    }
    let data: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("歌词 JSON 解析失败: {e}"))?;
    let lrc = data
        .pointer("/lrc/lyric")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let tlyric = data
        .pointer("/tlyric/lyric")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    Ok(LyricDto { lrc, tlyric })
}

fn parse_netease_song_brief(s: &serde_json::Value) -> Option<SongBrief> {
    let id = s.get("id").filter(|v| !v.is_null())?.clone();
    let name = s
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("未知歌曲")
        .trim()
        .to_string();
    let artist = s
        .get("ar")
        .or_else(|| s.get("artists"))
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .take(3)
                .filter_map(|x| x.get("name").and_then(|n| n.as_str()))
                .collect::<Vec<_>>()
                .join(" / ")
        })
        .filter(|x| !x.is_empty())
        .unwrap_or_else(|| "未知歌手".into());
    let album_obj = s.get("al").or_else(|| s.get("album"));
    let album = album_obj
        .and_then(|a| a.get("name"))
        .and_then(|n| n.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let pic = album_obj
        .and_then(|a| a.get("picUrl"))
        .and_then(|n| n.as_str())
        .map(upgrade_https)
        .unwrap_or_default();
    let dur_ms = s
        .get("dt")
        .or_else(|| s.get("duration"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let fee = s.get("fee").and_then(|v| v.as_i64()).unwrap_or(0);
    Some(SongBrief {
        id,
        name,
        artist,
        album,
        duration: (dur_ms / 100.0).round() / 10.0,
        fee,
        pic,
        source: "netease".into(),
    })
}

#[tauri::command]
async fn netease_daily_recommend() -> Result<Vec<SongBrief>, String> {
    let data = netease_login::daily_recommend().await?;
    let arr = data
        .pointer("/data/dailySongs")
        .or_else(|| data.pointer("/recommend"))
        .and_then(|v| v.as_array())
        .ok_or_else(|| "未获取到每日推荐 (请确认已登录网易云)".to_string())?;
    Ok(arr.iter().filter_map(parse_netease_song_brief).collect())
}

#[tauri::command]
async fn netease_personal_fm() -> Result<Vec<SongBrief>, String> {
    let data = netease_login::personal_fm().await?;
    let arr = data
        .get("data")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "未获取到私人漫游曲目".to_string())?;
    Ok(arr.iter().filter_map(parse_netease_song_brief).collect())
}

#[tauri::command]
fn set_mini_mode(win: tauri::WebviewWindow, on: bool) -> Result<(), String> {
    use tauri::LogicalSize;
    if on {
        capture_win_state(&win, true);
        let _ = win.unmaximize();
        let _ = win.set_min_size(Some(LogicalSize::new(360.0, 84.0)));
        let _ = win.set_size(LogicalSize::new(420.0, 92.0));
        let _ = win.set_always_on_top(true);
    } else {
        let _ = win.set_always_on_top(false);
        let _ = win.set_min_size(Some(LogicalSize::new(740.0, 500.0)));
        let st = win_state_cache()
            .lock()
            .map(|g| g.0)
            .unwrap_or_else(|_| load_win_state());
        let _ = win.set_size(LogicalSize::new(st.width.max(740.0), st.height.max(500.0)));
        if st.maximized {
            let _ = win.maximize();
        }
    }
    Ok(())
}

// ============================ B 站音频 ============================

fn parse_bili_search_html(body: &str, limit: usize) -> Vec<SongBrief> {
    const ANCHOR: &str = "<a href=\"//www.bilibili.com/video/";
    const TITLE_MARK: &str = "class=\"bili-video-card__info--tit\" title=\"";
    const COVER_MARK: &str = "<source srcset=\"//i0.hdslb.com/";
    const DUR_MARK: &str = "class=\"bili-video-card__stats__duration\"";

    let mut starts: Vec<(usize, String)> = Vec::new();
    let mut cursor = 0usize;
    while let Some(rel) = body[cursor..].find(ANCHOR) {
        let abs = cursor + rel;
        let id_start = abs + ANCHOR.len();
        if let Some(rest) = body.get(id_start..id_start + 12) {
            if rest.starts_with("BV1")
                && rest.bytes().all(|b| b.is_ascii_alphanumeric())
                && body[id_start + 12..].starts_with("/\"")
                && starts.last().map(|(_, prev)| prev != rest).unwrap_or(true)
            {
                starts.push((abs, rest.to_string()));
                if starts.len() >= limit {
                    break;
                }
            }
        }
        cursor = id_start;
    }

    let mut out = Vec::with_capacity(starts.len());
    for i in 0..starts.len() {
        let (seg_start, ref bvid) = starts[i];
        let seg_end = if i + 1 < starts.len() {
            starts[i + 1].0
        } else {
            (seg_start + 4096).min(body.len())
        };
        let seg = &body[seg_start..seg_end];

        let title = seg
            .find(TITLE_MARK)
            .and_then(|p| {
                let s = &seg[p + TITLE_MARK.len()..];
                s.find('"').map(|e| html_unescape(&s[..e]).trim().to_string())
            })
            .unwrap_or_default();

        let pic = seg
            .find(COVER_MARK)
            .and_then(|p| {
                let s = &seg[p + "<source srcset=\"".len()..];
                s.find('"').map(|e| format!("https:{}", &s[..e]))
            })
            .unwrap_or_default();

        let dur = seg
            .find(DUR_MARK)
            .and_then(|p| {
                let s = &seg[p + DUR_MARK.len()..];
                let gt = s.find('>')?;
                let inner = &s[gt + 1..];
                let lt = inner.find('<')?;
                Some(parse_dur_secs(&inner[..lt]))
            })
            .unwrap_or(0.0);

        if !title.is_empty() {
            out.push(SongBrief {
                id: serde_json::Value::String(bvid.clone()),
                name: title,
                artist: "B站视频".into(),
                album: String::new(),
                duration: dur,
                fee: 0,
                pic,
                source: "bili".into(),
            });
        }
    }
    out
}

fn extract_bili_cid(html_body: &str) -> Option<u64> {
    const MARK: &str = "\"cid\":";
    let mut cursor = 0usize;
    while let Some(rel) = html_body[cursor..].find(MARK) {
        let pos = cursor + rel + MARK.len();
        let digits: String = html_body[pos..]
            .bytes()
            .take_while(|b| b.is_ascii_digit())
            .map(|b| b as char)
            .collect();
        if let Ok(cid) = digits.parse::<u64>() {
            if cid > 0 {
                return Some(cid);
            }
        }
        cursor = pos;
    }
    None
}

#[tauri::command]
async fn bili_search(kw: String, limit: Option<usize>) -> Result<SearchResultDto, String> {
    let kw = kw.trim().to_string();
    if kw.is_empty() {
        return Ok(SearchResultDto { kw, songs: Vec::new() });
    }
    let lim = limit.unwrap_or(30).clamp(1, 50);
    let url = format!("{BILI_SEARCH_URL}?keyword={}", url_encode_component(&kw));
    let resp = http_client()
        .get(&url)
        .header("Referer", "https://www.bilibili.com/")
        .send()
        .await
        .map_err(|e| format!("B 站搜索请求失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("B 站接口 HTTP {}", resp.status().as_u16()));
    }
    let body = resp
        .text()
        .await
        .map_err(|e| format!("读取 B 站响应失败: {e}"))?;
    let songs = parse_bili_search_html(&body, lim);
    Ok(SearchResultDto { kw, songs })
}

async fn resolve_bili_cid(bvid: &str) -> Result<u64, String> {
    // 1) 优先走官方 view JSON 接口, 精准拿到主视频 cid (避免 HTML 匹配到推荐视频 cid)
    let view_url = format!(
        "https://api.bilibili.com/x/web-interface/view?bvid={}",
        url_encode_component(bvid)
    );
    if let Ok(resp) = http_client()
        .get(&view_url)
        .header("Referer", "https://www.bilibili.com/")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(v) = resp.json::<serde_json::Value>().await {
                if let Some(cid) = v
                    .pointer("/data/cid")
                    .or_else(|| v.pointer("/data/pages/0/cid"))
                    .and_then(|c| c.as_u64())
                {
                    if cid > 0 {
                        return Ok(cid);
                    }
                }
            }
        }
    }

    // 2) 回退抓视频页 HTML
    let page_url = format!("https://www.bilibili.com/video/{bvid}");
    let page_resp = http_client()
        .get(&page_url)
        .header("Referer", "https://www.bilibili.com/")
        .send()
        .await
        .map_err(|e| format!("B 站视频页请求失败: {e}"))?;
    if !page_resp.status().is_success() {
        return Err(format!("B 站视频页 HTTP {}", page_resp.status().as_u16()));
    }
    let body = page_resp
        .text()
        .await
        .map_err(|e| format!("读取 B 站视频页失败: {e}"))?;
    extract_bili_cid(&body).ok_or_else(|| format!("视频页拿不到 cid: {bvid}"))
}

fn collect_track_urls(track: &serde_json::Value) -> Vec<String> {
    let mut urls = Vec::new();
    for key in ["baseUrl", "base_url"] {
        if let Some(u) = track.get(key).and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            urls.push(upgrade_https(u));
            break;
        }
    }
    for key in ["backupUrl", "backup_url"] {
        if let Some(arr) = track.get(key).and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(u) = item.as_str().filter(|s| !s.is_empty()) {
                    let hu = upgrade_https(u);
                    if !urls.contains(&hu) {
                        urls.push(hu);
                    }
                }
            }
        }
    }
    urls
}

async fn resolve_bili_audio_urls(bvid: &str) -> Result<Vec<String>, String> {
    if let Ok(cache) = bili_link_cache().read() {
        if let Some((urls, exp)) = cache.get(bvid) {
            if *exp > Instant::now() && !urls.is_empty() {
                return Ok(urls.clone());
            }
        }
    }

    let cid = resolve_bili_cid(bvid).await?;
    let api_url = format!(
        "{BILI_PLAYURL_API}?bvid={}&cid={cid}&fnval=16&fourk=1",
        url_encode_component(bvid)
    );
    let api_resp = http_client()
        .get(&api_url)
        .header("Referer", "https://www.bilibili.com/")
        .send()
        .await
        .map_err(|e| format!("B 站音频接口请求失败: {e}"))?;
    let data: serde_json::Value = api_resp
        .json()
        .await
        .map_err(|e| format!("B 站音频 JSON 解析失败: {e}"))?;

    let mut urls = Vec::new();
    if let Some(arr) = data.pointer("/data/dash/audio").and_then(|v| v.as_array()) {
        // 优先挑选 WebView2 原生 100% 兼容的 AAC 音轨 (mp4a / id 30280,30232,30216), 避开杜比/Hi-Res 导致无法解码
        let is_aac = |a: &&serde_json::Value| {
            let codecs = a.get("codecs").and_then(|c| c.as_str()).unwrap_or("");
            let id = a.get("id").and_then(|i| i.as_u64()).unwrap_or(0);
            codecs.starts_with("mp4a") || matches!(id, 30216 | 30232 | 30280)
        };
        let best_aac = arr
            .iter()
            .filter(is_aac)
            .max_by_key(|a| a.get("bandwidth").and_then(|b| b.as_u64()).unwrap_or(0));
        let chosen = best_aac.or_else(|| {
            arr.iter()
                .max_by_key(|a| a.get("bandwidth").and_then(|b| b.as_u64()).unwrap_or(0))
        });
        if let Some(track) = chosen {
            urls.extend(collect_track_urls(track));
        }
    }

    if urls.is_empty() {
        if let Some(durl) = data.pointer("/data/durl/0") {
            if let Some(u) = durl.get("url").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                urls.push(upgrade_https(u));
            }
            if let Some(arr) = durl.get("backup_url").and_then(|v| v.as_array()) {
                for item in arr {
                    if let Some(u) = item.as_str().filter(|s| !s.is_empty()) {
                        let hu = upgrade_https(u);
                        if !urls.contains(&hu) {
                            urls.push(hu);
                        }
                    }
                }
            }
        }
    }

    if urls.is_empty() {
        return Err("该 B 站视频没有可播音频轨".to_string());
    }

    if let Ok(mut cache) = bili_link_cache().write() {
        cache.insert(bvid.to_string(), (urls.clone(), Instant::now() + BILI_LINK_TTL));
    }
    Ok(urls)
}

#[tauri::command]
async fn bili_url(bvid: String) -> Result<SongUrlDto, String> {
    let id = bvid.trim().to_string();
    let _ = resolve_bili_audio_urls(&id).await?;
    // 走自定义 mstream 协议流式透传 Referer 与分片 Range，零本地端口
    Ok(SongUrlDto {
        url: Some(format!("http://mstream.localhost/bili/{}", url_encode_component(&id))),
        id,
        source: "bili".into(),
        level: None,
        br: None,
        format: None,
    })
}

// ============================ 本地曲库 (收藏 / 歌单) ============================

fn music_library_file() -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        return PathBuf::from(profile).join(".tool-hub").join("music-library.json");
    }
    std::env::temp_dir().join("music-library.json")
}

#[tauri::command]
fn load_music_library() -> serde_json::Value {
    std::fs::read_to_string(music_library_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| serde_json::json!({ "favorites": [], "playlists": [] }))
}

#[tauri::command]
fn save_music_library(data: serde_json::Value) -> Result<(), String> {
    let path = music_library_file();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("无法创建曲库目录: {e}"))?;
    }
    let s = serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &s).map_err(|e| format!("写入曲库失败: {e}"))?;
    if std::fs::rename(&tmp, &path).is_err() {
        let _ = std::fs::remove_file(&tmp);
        std::fs::write(&path, s).map_err(|e| format!("保存曲库失败: {e}"))?;
    }
    Ok(())
}

// ============================ 下载引擎 (纯 Rust 异步流式下载 + 精确进度 + 真取消) ============================

fn default_music_download_dir() -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let base = PathBuf::from(&profile).join("Music");
        if base.is_dir() {
            return base.join("ToolHub");
        }
        return PathBuf::from(profile).join("Downloads").join("ToolHub-Music");
    }
    std::env::temp_dir().join("ToolHub-Music")
}

fn resolve_music_dir(dir: Option<String>) -> PathBuf {
    match dir.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => default_music_download_dir(),
    }
}

fn sanitize_music_filename(raw: &str, default_ext: &str) -> String {
    let ext = match default_ext.trim().trim_start_matches('.').to_lowercase().as_str() {
        "mp3" | "m4a" | "flac" | "wav" | "ogg" | "aac" => {
            default_ext.trim().trim_start_matches('.').to_lowercase()
        }
        _ => "mp3".to_string(),
    };
    let mut base: String = raw
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    base = base.trim().trim_matches('.').trim().to_string();
    if base.is_empty() {
        base = "music".to_string();
    }
    if base.chars().count() > 120 {
        base = base.chars().take(120).collect::<String>().trim().to_string();
    }
    let lower = base.to_lowercase();
    if lower.ends_with(".mp3")
        || lower.ends_with(".m4a")
        || lower.ends_with(".flac")
        || lower.ends_with(".wav")
        || lower.ends_with(".ogg")
        || lower.ends_with(".aac")
    {
        base
    } else {
        format!("{base}.{ext}")
    }
}

fn infer_audio_ext(url: &str, source: Option<&str>) -> &'static str {
    let path_part = url.split('?').next().unwrap_or(url).to_lowercase();
    if path_part.ends_with(".flac") {
        return "flac";
    }
    if path_part.ends_with(".m4a") || path_part.ends_with(".m4s") {
        return "m4a";
    }
    if path_part.ends_with(".wav") {
        return "wav";
    }
    if path_part.ends_with(".ogg") {
        return "ogg";
    }
    if path_part.ends_with(".aac") {
        return "aac";
    }
    if path_part.ends_with(".mp3") {
        return "mp3";
    }
    if source == Some("bili") { "m4a" } else { "mp3" }
}

fn is_audio_file(path: &Path) -> bool {
    path.extension()
        .map(|e| {
            matches!(
                e.to_string_lossy().to_lowercase().as_str(),
                "mp3" | "m4a" | "flac" | "wav" | "ogg" | "aac"
            )
        })
        .unwrap_or(false)
}

fn mime_for_audio(path: &Path) -> &'static str {
    match path
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .as_deref()
    {
        Some("mp3") => "audio/mpeg",
        Some("m4a") | Some("aac") => "audio/mp4",
        Some("flac") => "audio/flac",
        Some("wav") => "audio/wav",
        Some("ogg") => "audio/ogg",
        _ => "application/octet-stream",
    }
}

#[tauri::command]
fn get_music_download_dir() -> String {
    default_music_download_dir().to_string_lossy().into_owned()
}

#[tauri::command]
fn cancel_music_download(task_id: Option<String>) {
    if let Ok(map) = dl_cancel_map().lock() {
        if let Some(id) = task_id {
            if let Some(flag) = map.get(&id) {
                flag.store(true, Ordering::Relaxed);
            }
        } else {
            for flag in map.values() {
                flag.store(true, Ordering::Relaxed);
            }
        }
    }
}

#[tauri::command]
async fn download_music(
    app: tauri::AppHandle,
    id: String,
    filename: String,
    source: Option<String>,
    dir: Option<String>,
    task_id: Option<String>,
    level: Option<String>,
) -> Result<MusicDownloadDto, String> {
    let src = source.as_deref().unwrap_or("netease");
    let candidate_urls: Vec<String> = if src == "bili" {
        resolve_bili_audio_urls(id.trim()).await?
    } else {
        let u = netease_url(id.clone(), None, level)
            .await?
            .url
            .ok_or_else(|| "无法获取音频下载地址 (可能无版权或需 VIP)".to_string())?;
        vec![u]
    };
    let download_url = candidate_urls[0].clone();

    let ext = infer_audio_ext(&download_url, Some(src));
    let clean_name = sanitize_music_filename(&filename, ext);
    let target_dir = resolve_music_dir(dir);
    let tid = task_id.unwrap_or_else(|| format!("{src}:{id}"));

    tokio::fs::create_dir_all(&target_dir)
        .await
        .map_err(|e| format!("无法创建下载目录: {e}"))?;

    let final_path = target_dir.join(&clean_name);
    let tmp_path = target_dir.join(format!(".{clean_name}.{}.part", next_seq()));

    let cancel_flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut map) = dl_cancel_map().lock() {
        map.insert(tid.clone(), cancel_flag.clone());
    }

    let mut req = dl_client().get(&download_url);
    if src == "bili" {
        req = req.header("Referer", "https://www.bilibili.com/");
    } else {
        req = req.header("Referer", NETEASE_BASE);
    }

    let result: Result<MusicDownloadDto, String> = async {
        let resp = req
            .send()
            .await
            .map_err(|e| format!("下载请求失败: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("下载失败 HTTP {}", resp.status().as_u16()));
        }
        let total = resp.content_length().unwrap_or(0);
        let mut file = tokio::fs::File::create(&tmp_path)
            .await
            .map_err(|e| format!("创建临时文件失败: {e}"))?;

        let mut stream = resp.bytes_stream();
        let mut downloaded: u64 = 0;
        let started = Instant::now();
        let mut last_emit = Instant::now();

        while let Some(chunk_res) = stream.next().await {
            if cancel_flag.load(Ordering::Relaxed) {
                return Err("已取消下载".into());
            }
            let chunk = chunk_res.map_err(|e| format!("下载中断: {e}"))?;
            file.write_all(&chunk)
                .await
                .map_err(|e| format!("写入文件失败: {e}"))?;
            downloaded += chunk.len() as u64;

            if last_emit.elapsed() >= Duration::from_millis(140) {
                last_emit = Instant::now();
                let elapsed = started.elapsed().as_secs_f64().max(0.05);
                let speed_bps = (downloaded as f64 / elapsed) as u64;
                let pct = if total > 0 {
                    ((downloaded as f64 / total as f64) * 100.0).min(100.0)
                } else {
                    0.0
                };
                let _ = app.emit(
                    "music-dl-progress",
                    serde_json::json!({
                        "id": tid,
                        "bytes": downloaded,
                        "total": total,
                        "pct": pct,
                        "speed": speed_bps,
                    }),
                );
            }
        }
        file.flush()
            .await
            .map_err(|e| format!("刷新文件失败: {e}"))?;
        drop(file);

        if downloaded < 1024 {
            return Err("下载内容无效 (文件过小，可能无版权或需 VIP)".into());
        }
        if final_path.exists() {
            let _ = tokio::fs::remove_file(&final_path).await;
        }
        tokio::fs::rename(&tmp_path, &final_path)
            .await
            .map_err(|e| format!("保存文件失败: {e}"))?;

        let modified = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);

        Ok(MusicDownloadDto {
            path: final_path.to_string_lossy().into_owned(),
            name: clean_name,
            size: downloaded,
            modified,
        })
    }
    .await;

    if let Ok(mut map) = dl_cancel_map().lock() {
        map.remove(&tid);
    }
    if result.is_err() {
        let _ = tokio::fs::remove_file(&tmp_path).await;
    }
    result
}

#[tauri::command]
fn list_music_downloads(dir: Option<String>) -> Vec<MusicDownloadDto> {
    let target_dir = resolve_music_dir(dir);
    let Ok(entries) = std::fs::read_dir(&target_dir) else {
        return Vec::new();
    };
    let mut items = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_file() || !is_audio_file(&p) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        items.push(MusicDownloadDto {
            path: p.to_string_lossy().into_owned(),
            name,
            size: meta.len(),
            modified,
        });
    }
    items.sort_by_key(|a| std::cmp::Reverse(a.modified));
    items
}

#[tauri::command]
fn open_music_downloads_dir(dir: Option<String>, select_file: Option<String>) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if let Some(f) = select_file.filter(|s| !s.trim().is_empty()) {
            let p = PathBuf::from(&f);
            if p.exists() {
                let abs = p.canonicalize().unwrap_or(p);
                let s = abs.to_string_lossy();
                let clean = s.strip_prefix(r"\\?\").unwrap_or(&s);
                std::process::Command::new("explorer.exe")
                    .raw_arg(format!("/select,\"{clean}\""))
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
                    .map(|_| ())
                    .map_err(|e| format!("打开文件夹失败: {e}"))?;
                return Ok(());
            }
        }
        let target_dir = resolve_music_dir(dir);
        let _ = std::fs::create_dir_all(&target_dir);
        std::process::Command::new("explorer.exe")
            .arg(&target_dir)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("打开文件夹失败: {e}"))
    }
    #[cfg(not(windows))]
    {
        let _ = (dir, select_file);
        Ok(())
    }
}

#[tauri::command]
fn delete_music_download(path: String, dir: Option<String>) -> Result<(), String> {
    let base = resolve_music_dir(dir);
    let base_canon = base.canonicalize().map_err(|_| "下载目录不存在".to_string())?;
    let target = PathBuf::from(&path);
    let target_canon = target.canonicalize().map_err(|_| "文件不存在".to_string())?;
    if !target_canon.starts_with(&base_canon) || !is_audio_file(&target_canon) {
        return Err("仅允许删除下载目录内的音频文件".into());
    }
    std::fs::remove_file(&target_canon).map_err(|e| format!("删除失败: {e}"))
}

// ============================ 网易云扫码登录 ============================

#[tauri::command]
async fn netease_qr_key() -> Result<String, String> {
    netease_login::qr_key().await
}

#[derive(serde::Serialize)]
struct NeteaseQrCheckDto {
    code: u16,   // 800 过期 / 801 等待 / 802 已扫 / 803 成功
    cookie: String,
    raw: String,
}

#[tauri::command]
async fn netease_qr_check(key: String) -> Result<NeteaseQrCheckDto, String> {
    let (code, cookie, raw) = netease_login::qr_check(&key).await?;
    if code == 803 && !cookie.is_empty() {
        netease_login::save_cookie(&cookie);
    }
    Ok(NeteaseQrCheckDto { code, cookie: String::new(), raw })
}

#[derive(serde::Serialize)]
struct NeteaseAccountDto {
    logged_in: bool,
    nickname: String,
    avatar: String,
    user_id: i64,
    vip_type: i64,
}

#[tauri::command]
async fn netease_account() -> Result<NeteaseAccountDto, String> {
    let data = netease_login::account_info().await?;
    // profile 为 null (未登录) 或缺失都算未登录 — get() 返回 Some(Value::Null) 需显式排除
    let Some(profile) = data.get("profile").filter(|p| !p.is_null()) else {
        return Ok(NeteaseAccountDto { logged_in: false, nickname: String::new(), avatar: String::new(), user_id: 0, vip_type: 0 });
    };
    Ok(NeteaseAccountDto {
        logged_in: true,
        nickname: profile.get("nickname").and_then(|v| v.as_str()).unwrap_or("").into(),
        avatar: profile.get("avatarUrl").and_then(|v| v.as_str()).unwrap_or("").into(),
        user_id: profile.get("userId").and_then(|v| v.as_i64()).unwrap_or(0),
        vip_type: data.pointer("/data/vipType").and_then(|v| v.as_i64()).unwrap_or(0),
    })
}

#[tauri::command]
fn netease_logout() -> bool {
    netease_login::clear_cookie();
    true
}

#[tauri::command]
fn netease_has_cookie() -> bool {
    !netease_login::load_cookie().is_empty()
}

#[derive(serde::Serialize)]
struct NeteasePlaylistDto {
    id: i64,
    name: String,
    track_count: i64,
    play_count: i64,
}

/// 当前登录账号的歌单列表 (第一个是"我喜欢的音乐")
#[tauri::command]
async fn netease_user_playlists() -> Result<Vec<NeteasePlaylistDto>, String> {
    let acct = netease_login::account_info().await?;
    let uid = acct
        .pointer("/profile/userId")
        .or_else(|| acct.pointer("/data/profile/userId"))
        .and_then(|v| v.as_i64())
        .ok_or("未登录或账号信息异常")?;
    let data = netease_login::user_playlists(uid).await?;
    let mut out = Vec::new();
    if let Some(arr) = data
        .pointer("/playlist")
        .or_else(|| data.pointer("/data/playlist"))
        .and_then(|p| p.as_array())
    {
        for pl in arr {
            out.push(NeteasePlaylistDto {
                id: pl.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
                name: pl
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                track_count: pl
                    .get("trackCount")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0),
                play_count: pl
                    .get("playCount")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0),
            });
        }
    }
    Ok(out)
}

use serde_json::{json, Value};

/// 拉取歌单全部曲目, 映射为前端 SongBrief 兼容格式
#[tauri::command]
async fn netease_playlist_tracks(playlist_id: i64) -> Result<Vec<serde_json::Value>, String> {
    let data = netease_login::playlist_detail(playlist_id).await?;
    // eapi 返回包裹在 result 里 (weapi 才是顶层 playlist) — 两处都兼容
    let pl_obj = data
        .get("playlist")
        .or_else(|| data.pointer("/result"))
        .cloned()
        .unwrap_or(Value::Null);
    let mut track_ids: Vec<i64> = pl_obj
        .get("trackIds")
        .and_then(|t| t.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|t| t.get("id").and_then(|v| v.as_i64()))
                .collect()
        })
        .unwrap_or_default();
    if track_ids.is_empty() {
        // 兜底: 有些响应直接给 tracks 数组
        track_ids = pl_obj
            .get("tracks")
            .and_then(|t| t.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|t| t.get("id").and_then(|v| v.as_i64()))
                    .collect()
            })
            .unwrap_or_default();
    }
    track_ids.truncate(1000);
    if track_ids.is_empty() {
        return Ok(Vec::new());
    }
    let details = netease_login::song_details(&track_ids).await?;
    // v3/song/detail 在 eapi 下同样可能包裹 result
    let songs = details
        .get("songs")
        .or_else(|| details.pointer("/result/songs"))
        .and_then(|s| s.as_array())
        .cloned()
        .unwrap_or_default();
    let out = songs
        .iter()
        .map(|s| {
            json!({
                "id": s.get("id").cloned().unwrap_or(json!(0)),
                "name": s.get("name").cloned().unwrap_or(json!("未知歌曲")),
                "artist": s.get("ar")
                    .and_then(|ar| ar.as_array())
                    .map(|ar| ar.iter()
                        .filter_map(|a| a.get("name").and_then(|n| n.as_str()))
                        .collect::<Vec<_>>()
                        .join("/"))
                    .unwrap_or_else(|| "未知歌手".into()),
                "album": s.get("al")
                    .and_then(|al| al.get("name"))
                    .and_then(|n| n.as_str())
                    .unwrap_or("")
                    .to_string(),
                "duration": s.get("dt").and_then(|v| v.as_i64())
                    .map(|ms| ms as f64 / 1000.0)
                    .unwrap_or(0.0),
                "source": "netease",
                "fee": s.get("fee").and_then(|v| v.as_i64()).unwrap_or(0),
                "pic": s.pointer("/al/picUrl").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            })
        })
        .collect::<Vec<_>>();
    Ok(out)
}

// ============================ MCP 点歌服务 ============================

#[tauri::command]
fn report_playback_state(state: serde_json::Value) {
    mcp::update_playback_state(state);
}

#[tauri::command]
fn mcp_set_enabled(app: tauri::AppHandle, enabled: bool) -> Result<McpStatusDto, String> {
    if enabled {
        mcp::start(app);
    } else {
        mcp::stop();
    }
    Ok(mcp_status())
}

#[derive(serde::Serialize)]
struct McpStatusDto {
    enabled: bool,
    port: u16,
}

#[tauri::command]
fn mcp_status() -> McpStatusDto {
    McpStatusDto {
        enabled: mcp::is_enabled(),
        port: MCP_PORT,
    }
}

// ============================ 自定义音频流协议 (mstream://) ============================
// 1) http://mstream.localhost/bili/<bvid>  → 透传 Range + Referer 播 B 站音频 (零本地端口)
// 2) http://mstream.localhost/local?path=<enc>&dir=<enc> → 分片 Range 播本地音频 (零全文件内存拷贝)

fn parse_range_header(range: &str, total: u64) -> Option<(u64, u64)> {
    let rest = range.trim().strip_prefix("bytes=")?;
    let (s, e) = rest.split_once('-')?;
    if s.is_empty() {
        let suffix: u64 = e.parse().ok()?;
        let start = total.saturating_sub(suffix);
        return Some((start, total.saturating_sub(1)));
    }
    let start: u64 = s.parse().ok()?;
    if start >= total {
        return None;
    }
    let end = if e.is_empty() {
        (start + 1024 * 1024 - 1).min(total - 1) // 默认每次回 1 MB 分片, 流畅且极省内存
    } else {
        e.parse::<u64>().ok()?.min(total - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

fn query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(percent_decode(v));
            }
        }
    }
    None
}

fn err_response(status: u16, msg: &str) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Access-Control-Allow-Origin", "*")
        .body(msg.as_bytes().to_vec())
        .unwrap()
}

/// 将开放式 `bytes=N-` 截断为最多 1 MB 窗口，避免 B 站长音频全量缓冲超时
fn cap_open_range(range: Option<&str>) -> String {
    const CHUNK: u64 = 1024 * 1024;
    if let Some(r) = range {
        if let Some(rest) = r.trim().strip_prefix("bytes=") {
            if let Some((s, e)) = rest.split_once('-') {
                if !s.is_empty() && e.is_empty() {
                    if let Ok(start) = s.parse::<u64>() {
                        return format!("bytes={start}-{}", start + CHUNK - 1);
                    }
                }
                return r.trim().to_string();
            }
        }
    }
    format!("bytes=0-{}", CHUNK - 1)
}

async fn handle_mstream(req: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let uri = req.uri();
    let path = uri.path();
    let range_hdr = req
        .headers()
        .get("range")
        .and_then(|v| v.to_str().ok())
        .map(String::from);

    if let Some(bvid_raw) = path.strip_prefix("/bili/") {
        let bvid = percent_decode(bvid_raw.trim_matches('/'));
        let urls = match resolve_bili_audio_urls(&bvid).await {
            Ok(u) => u,
            Err(e) => return err_response(502, &e),
        };
        let upstream_range = cap_open_range(range_hdr.as_deref());
        let mut last_err = String::from("音频流拉取失败");
        for audio_url in &urls {
            let resp = match http_client()
                .get(audio_url)
                .header("Referer", "https://www.bilibili.com/")
                .header("Range", &upstream_range)
                .send()
                .await
            {
                Ok(x) => x,
                Err(e) => {
                    last_err = format!("音频流拉取失败: {e}");
                    continue;
                }
            };
            let mut status = resp.status().as_u16();
            if status >= 400 {
                last_err = format!("音频节点返回 HTTP {status}");
                continue;
            }
            let ctype = resp
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("audio/mp4")
                .split(';')
                .next()
                .unwrap_or("audio/mp4")
                .trim()
                .to_string();
            let crange = resp
                .headers()
                .get("content-range")
                .and_then(|v| v.to_str().ok())
                .map(String::from);
            if crange.is_some() && status == 200 {
                status = 206;
            }
            let bytes = match resp.bytes().await {
                Ok(b) => b.to_vec(),
                Err(e) => {
                    last_err = format!("读取音频流失败: {e}");
                    continue;
                }
            };
            let mut builder = tauri::http::Response::builder()
                .status(status)
                .header("Content-Type", ctype)
                .header("Accept-Ranges", "bytes")
                .header("Content-Length", bytes.len().to_string())
                .header("Access-Control-Allow-Origin", "*");
            if let Some(cr) = crange {
                builder = builder.header("Content-Range", cr);
            }
            return builder.body(bytes).unwrap_or_else(|_| err_response(500, "build error"));
        }
        return err_response(502, &last_err);
    }

    if let Some(song_id_raw) = path.strip_prefix("/netease/") {
        // 网易云直链代理: 统一走 mstream 使其带 CORS 头, 供 WebAudio (音效) 使用
        let song_id = percent_decode(song_id_raw.trim_matches('/'));
        let req_level = req.uri().query().and_then(|q| {
            q.split('&').find_map(|kv| {
                let (k, v) = kv.split_once('=')?;
                if k == "level" || k == "q" {
                    let dec = percent_decode(v);
                    if !dec.is_empty() { Some(dec) } else { None }
                } else {
                    None
                }
            })
        });
        let u = match netease_url(song_id.clone(), None, req_level).await {
            Ok(u) => {
                eprintln!("[mstream/netease] id={} FULL_URL={}", song_id, u.url.as_deref().unwrap_or("NONE"));
                u
            }
            Err(e) => {
                eprintln!("[mstream/netease] id={} ERR: {}", song_id, e);
                return err_response(502, &e);
            }
        };
        let Some(audio_url) = u.url else {
            return err_response(404, "no audio url (可能无版权或需 VIP)");
        };
        let upstream_range = cap_open_range(range_hdr.as_deref());
        let resp = match http_client()
            .get(&audio_url)
            .header("Referer", NETEASE_BASE)
            .header("Range", &upstream_range)
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => return err_response(502, &format!("网易云音频流拉取失败: {e}")),
        };
        let status = resp.status().as_u16();
        if status >= 400 {
            return err_response(502, &format!("网易云音频节点 HTTP {status}"));
        }
        let mut status = status;
        let ctype = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("audio/mpeg")
            .split(';')
            .next()
            .unwrap_or("audio/mpeg")
            .trim()
            .to_string();
        let mut crange = resp
            .headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
            .map(String::from);
        // 先取字节 (resp 被 move 前提取完所有需要的头)
        let bytes = match resp.bytes().await {
            Ok(b) => b.to_vec(),
            Err(e) => return err_response(502, &format!("读取网易云音频流失败: {e}")),
        };
        let bytes_len_hint = bytes.len() as u64;
        // 归档存储 (GLACIER) 的 206 可能缺 Content-Range,
        // 用 bytes=0-0 探针取总大小自行构造 (缺失时 WebView 进度恒 0 播不动)
        if crange.is_none() {
            let probe_url = audio_url.clone();
            if let Ok(pr) = http_client()
                .get(&probe_url)
                .header("Referer", NETEASE_BASE)
                .header("Range", "bytes=0-0")
                .send()
                .await
            {
                if let Some(pcr) = pr
                    .headers()
                    .get("content-range")
                    .and_then(|v| v.to_str().ok())
                {
                    // "bytes 0-0/TOTAL" → 总长
                    if let Some(total) = pcr.rsplit('/').next() {
                        let start = upstream_range
                            .strip_prefix("bytes=")
                            .and_then(|r| r.split('-').next())
                            .and_then(|s| s.parse::<u64>().ok())
                            .unwrap_or(0);
                        let end = start + bytes_len_hint - 1;
                        crange = Some(format!("bytes {start}-{end}/{total}"));
                    }
                }
            }
        }
        if crange.is_some() && status == 200 {
            status = 206;
        }
        let len = bytes.len();
        eprintln!("[mstream/netease] id={} upstream_status={} body_len={}", song_id, status, len);
        let mut builder = tauri::http::Response::builder()
            .status(if status == 206 { 206 } else { 200 })
            .header("Content-Type", ctype)
            .header("Accept-Ranges", "bytes")
            .header("Content-Length", len.to_string())
            .header("Access-Control-Allow-Origin", "*");
        if let Some(cr) = crange {
            builder = builder.header("Content-Range", cr);
        }
        return builder
            .body(bytes)
            .unwrap_or_else(|_| err_response(500, "build error"));
    }

    if path == "/local" {
        let q = uri.query().unwrap_or("");
        let Some(file_str) = query_param(q, "path") else {
            return err_response(400, "missing path");
        };
        let dir_opt = query_param(q, "dir").filter(|s| !s.is_empty());
        let base = resolve_music_dir(dir_opt);
        let Ok(base_canon) = base.canonicalize() else {
            return err_response(404, "download dir not found");
        };
        let Ok(target_canon) = PathBuf::from(&file_str).canonicalize() else {
            return err_response(404, "file not found");
        };
        if !target_canon.starts_with(&base_canon) || !is_audio_file(&target_canon) {
            return err_response(403, "forbidden");
        }
        let Ok(meta) = std::fs::metadata(&target_canon) else {
            return err_response(404, "cannot stat file");
        };
        let total = meta.len();
        let ctype = mime_for_audio(&target_canon);

        use std::io::{Read, Seek, SeekFrom};
        let Ok(mut f) = std::fs::File::open(&target_canon) else {
            return err_response(500, "cannot open file");
        };

        if let Some(ref rng) = range_hdr {
            if let Some((start, end)) = parse_range_header(rng, total) {
                let len = (end - start + 1) as usize;
                let mut buf = vec![0u8; len];
                if f.seek(SeekFrom::Start(start)).is_ok() && f.read_exact(&mut buf).is_ok() {
                    return tauri::http::Response::builder()
                        .status(206)
                        .header("Content-Type", ctype)
                        .header("Accept-Ranges", "bytes")
                        .header("Content-Range", format!("bytes {start}-{end}/{total}"))
                        .header("Content-Length", len.to_string())
                        .header("Access-Control-Allow-Origin", "*")
                        .body(buf)
                        .unwrap_or_else(|_| err_response(500, "build error"));
                }
            }
            return err_response(416, "range not satisfiable");
        }

        let mut buf = Vec::with_capacity(total as usize);
        if f.read_to_end(&mut buf).is_err() {
            return err_response(500, "read error");
        }
        return tauri::http::Response::builder()
            .status(200)
            .header("Content-Type", ctype)
            .header("Accept-Ranges", "bytes")
            .header("Content-Length", buf.len().to_string())
            .header("Access-Control-Allow-Origin", "*")
            .body(buf)
            .unwrap_or_else(|_| err_response(500, "build error"));
    }

    err_response(404, "not found")
}

// ============================ Win11 DWM 原生圆角 + 系统托盘 ============================

#[cfg(windows)]
fn apply_win11_rounding(win: &tauri::WebviewWindow) {
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, SWP_FRAMECHANGED, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    };
    let Ok(hwnd) = win.hwnd() else { return };
    let hwnd = windows::Win32::Foundation::HWND(hwnd.0);
    let pref = DWMWCP_ROUND.0 as u32;
    let none = DWMWA_COLOR_NONE;
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            (&pref as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            (&none as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        );
        let _ = SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
        );
    }
}

#[cfg(not(windows))]
fn apply_win11_rounding(_win: &tauri::WebviewWindow) {}

fn setup_tray(app: &tauri::AppHandle) {
    use tauri::menu::{MenuBuilder, MenuItemBuilder};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let Ok(m_show) = MenuItemBuilder::with_id("show", "显示 Lyra 窗口").build(app) else { return };
    let Ok(m_quit) = MenuItemBuilder::with_id("quit", "退出").build(app) else { return };
    let Ok(menu) = MenuBuilder::new(app).items(&[&m_show, &m_quit]).build() else { return };

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Lyra")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                if let Some(w) = tray.app_handle().get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
        });

    if let Some(ic) = app.default_window_icon().cloned() {
        builder = builder.icon(ic);
    }
    let _ = builder.build(app);
}

// ============================ 窗口尺寸与最大化状态记忆 ============================

#[derive(serde::Serialize, serde::Deserialize, Clone, Copy)]
struct WinSizeState {
    width: f64,
    height: f64,
    #[serde(default)]
    maximized: bool,
}

fn appearance_file() -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        return PathBuf::from(profile).join(".tool-hub").join("lyra-appearance.json");
    }
    std::env::temp_dir().join("lyra-appearance.json")
}

#[tauri::command]
fn load_appearance() -> Option<serde_json::Value> {
    let s = std::fs::read_to_string(appearance_file()).ok()?;
    serde_json::from_str(&s).ok()
}

#[tauri::command]
fn save_appearance(mode: String, accent: String, rgb: Option<String>) -> Result<(), String> {
    let path = appearance_file();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let val = serde_json::json!({
        "mode": mode,
        "accent": accent,
        "rgb": rgb,
    });
    let text = serde_json::to_string_pretty(&val).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| e.to_string())
}

fn win_state_file() -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        return PathBuf::from(profile).join(".tool-hub").join("music-window.json");
    }
    std::env::temp_dir().join("music-window.json")
}

fn win_state_cache() -> &'static Mutex<(WinSizeState, Option<Instant>)> {
    static STATE: OnceLock<Mutex<(WinSizeState, Option<Instant>)>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new((load_win_state(), None)))
}

fn load_win_state() -> WinSizeState {
    let default = WinSizeState {
        width: 980.0,
        height: 660.0,
        maximized: false,
    };
    let Ok(s) = std::fs::read_to_string(win_state_file()) else {
        return default;
    };
    let Ok(mut st) = serde_json::from_str::<WinSizeState>(&s) else {
        return default;
    };
    if !st.width.is_finite() || !st.height.is_finite() {
        return default;
    }
    st.width = st.width.clamp(740.0, 3840.0);
    st.height = st.height.clamp(500.0, 2160.0);
    st
}

fn flush_win_state(st: WinSizeState) {
    let path = win_state_file();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(s) = serde_json::to_string_pretty(&st) {
        let _ = std::fs::write(path, s);
    }
}

fn capture_win_state(win: &tauri::WebviewWindow, force_flush: bool) {
    if win.is_minimized().unwrap_or(false) {
        return;
    }
    let is_max = win.is_maximized().unwrap_or(false);
    let mut to_flush = None;
    if let Ok(mut guard) = win_state_cache().lock() {
        guard.0.maximized = is_max;
        if !is_max {
            if let (Ok(sz), Ok(scale)) = (win.inner_size(), win.scale_factor()) {
                if sz.width > 0 && sz.height > 0 && scale > 0.0 {
                    let lw = (sz.width as f64 / scale).round();
                    let lh = (sz.height as f64 / scale).round();
                    if lw >= 740.0 && lh >= 500.0 {
                        guard.0.width = lw.clamp(740.0, 3840.0);
                        guard.0.height = lh.clamp(500.0, 2160.0);
                    }
                }
            }
        }
        let due = force_flush
            || guard
                .1
                .map(|t| t.elapsed() >= Duration::from_millis(400))
                .unwrap_or(true);
        if due {
            guard.1 = Some(Instant::now());
            to_flush = Some(guard.0);
        }
    }
    if let Some(st) = to_flush {
        flush_win_state(st);
    }
}

// ============================ 应用内自动更新 (tauri-plugin-updater) ============================

static PENDING_UPDATE: std::sync::LazyLock<Mutex<Option<tauri_plugin_updater::Update>>> =
    std::sync::LazyLock::new(|| Mutex::new(None));
static INSTALL_STARTED: std::sync::LazyLock<Mutex<bool>> =
    std::sync::LazyLock::new(|| Mutex::new(false));
type PendingInstall = Mutex<Option<(tauri_plugin_updater::Update, Vec<u8>)>>;
static PENDING_INSTALL: std::sync::LazyLock<PendingInstall> =
    std::sync::LazyLock::new(|| Mutex::new(None));

// phase: 0=空闲 1=下载中 2=安装中 3=下载失败 4=已下载待安装
static UPD_PHASE: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);
static UPD_RECEIVED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static UPD_TOTAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[tauri::command]
fn app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    use tauri_plugin_updater::UpdaterExt;
    let current = app.package_info().version.to_string();
    let updater = app
        .updater()
        .map_err(|e| format!("更新器未就绪: {e}"))?;
    match updater.check().await {
        Ok(Some(update)) => {
            let ver = update.version.clone();
            let notes = update.body.clone();
            *PENDING_UPDATE.lock().unwrap() = Some(update);
            Ok(serde_json::json!({
                "hasUpdate": true,
                "currentVersion": current,
                "version": ver,
                "notes": notes,
            }))
        }
        Ok(None) => {
            *PENDING_UPDATE.lock().unwrap() = None;
            Ok(serde_json::json!({
                "hasUpdate": false,
                "currentVersion": current,
            }))
        }
        Err(e) => Err(format!("检查更新失败: {e}")),
    }
}

#[tauri::command]
async fn install_update() -> Result<(), String> {
    use std::sync::atomic::Ordering;
    let update = {
        let mut pending = PENDING_UPDATE.lock().unwrap();
        let Some(u) = pending.take() else {
            return Err("没有待安装的更新（请先检查更新）".into());
        };
        *pending = Some(u.clone());
        u
    };
    {
        let mut started = INSTALL_STARTED.lock().unwrap();
        if *started {
            return Err("更新正在下载中".into());
        }
        *started = true;
    }
    UPD_TOTAL.store(0, Ordering::SeqCst);
    UPD_RECEIVED.store(0, Ordering::SeqCst);
    UPD_PHASE.store(1, Ordering::SeqCst);

    tauri::async_runtime::spawn(async move {
        let res = update
            .download(
                |chunk, total| {
                    if let Some(t) = total {
                        UPD_TOTAL.store(t, Ordering::SeqCst);
                    }
                    UPD_RECEIVED.fetch_add(chunk as u64, Ordering::SeqCst);
                },
                || {},
            )
            .await;
        match res {
            Ok(bytes) => {
                *PENDING_INSTALL.lock().unwrap() = Some((update, bytes));
                UPD_PHASE.store(4, Ordering::SeqCst);
            }
            Err(_) => {
                UPD_PHASE.store(3, Ordering::SeqCst);
                *INSTALL_STARTED.lock().unwrap() = false;
            }
        }
    });
    Ok(())
}

#[tauri::command]
async fn apply_update(app: tauri::AppHandle) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    let Some((update, bytes)) = PENDING_INSTALL.lock().unwrap().take() else {
        return Err("没有已下载的更新包（请先下载）".into());
    };
    UPD_PHASE.store(2, Ordering::SeqCst);
    let r = tauri::async_runtime::spawn_blocking(move || update.install(bytes)).await;
    match r {
        Ok(Ok(())) => {
            #[allow(unreachable_code)]
            {
                app.restart();
                Ok(())
            }
        }
        Ok(Err(e)) => {
            UPD_PHASE.store(4, Ordering::SeqCst);
            Err(format!("安装失败: {e}"))
        }
        Err(e) => {
            UPD_PHASE.store(4, Ordering::SeqCst);
            Err(format!("安装任务失败: {e}"))
        }
    }
}

#[tauri::command]
fn update_status() -> serde_json::Value {
    use std::sync::atomic::Ordering;
    serde_json::json!({
        "phase": UPD_PHASE.load(Ordering::SeqCst),
        "received": UPD_RECEIVED.load(Ordering::SeqCst),
        "total": UPD_TOTAL.load(Ordering::SeqCst),
    })
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .register_asynchronous_uri_scheme_protocol("mstream", |_ctx, req, responder| {
            tauri::async_runtime::spawn(async move {
                let resp = handle_mstream(req).await;
                responder.respond(resp);
            });
        })
        .setup(|app| {
            let st = load_win_state();
            if let Ok(mut g) = win_state_cache().lock() {
                g.0 = st;
            }
            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Lyra")
                .inner_size(st.width, st.height)
                .min_inner_size(740.0, 500.0)
                .resizable(true)
                .decorations(false)
                .shadow(false)
                .transparent(true);
            if st.maximized {
                builder = builder.maximized(true);
            }
            let win = builder.build()?;
            apply_win11_rounding(&win);
            setup_tray(app.handle());
            // MCP 点歌服务: 默认开启, 前端可经 mcp_set_enabled 开关
            mcp::start(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            netease_search,
            netease_url,
            netease_hot_search,
            netease_comments,
            netease_lyric,
            netease_daily_recommend,
            netease_personal_fm,
            set_mini_mode,
            bili_search,
            bili_url,
            load_music_library,
            save_music_library,
            get_music_download_dir,
            download_music,
            cancel_music_download,
            list_music_downloads,
            open_music_downloads_dir,
            delete_music_download,
            report_playback_state,
            mcp_set_enabled,
            mcp_status,
            netease_qr_key,
            netease_qr_check,
            netease_account,
            netease_logout,
            netease_has_cookie,
            netease_user_playlists,
            netease_playlist_tracks,
            netease_song_pic,
            app_version,
            check_update,
            install_update,
            apply_update,
            update_status,
            load_appearance,
            save_appearance,
            get_audio_quality,
            set_audio_quality
        ])
        .build(tauri::generate_context!())
        .expect("error building music-player")
        .run(|app_handle, event| match &event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Resized(_),
                ..
            } if label == "main" => {
                if let Some(w) = app_handle.get_webview_window("main") {
                    capture_win_state(&w, false);
                }
            }
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::CloseRequested { .. },
                ..
            } if label == "main" => {
                if let Some(w) = app_handle.get_webview_window("main") {
                    capture_win_state(&w, true);
                }
            }
            tauri::RunEvent::Exit => {
                if let Ok(g) = win_state_cache().lock() {
                    flush_win_state(g.0);
                }
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parsers_and_helpers() {
        assert_eq!(html_unescape("A &amp; B &lt;3&gt; &#39;ok&#39;"), "A & B <3> 'ok'");
        assert_eq!(parse_dur_secs("03:45"), 225.0);
        assert_eq!(parse_dur_secs("1:02:03"), 3723.0);
        assert_eq!(extract_bili_cid(r#"{"bvid":"BV1xx","cid":123456789,"page":1}"#), Some(123456789));
        assert_eq!(sanitize_music_filename("周杰伦 - 晴天", "mp3"), "周杰伦 - 晴天.mp3");
        assert_eq!(parse_range_header("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range_header("bytes=500-", 1000), Some((500, 999)));
    }
}
