// ============================ 网易云扫码登录 (eapi 协议, PC 客户端通道) ============================
// 网易已对部分 IP 关闭网页 weapi 通道 (200 空响应), 官方 4.34.1 也改走:
//   POST https://interfacepc.music.163.com/eapi/<path>
// eapi 加密: message = "nobody<path>use<data>md5forencrypt" -> md5
//   data = "<path>-36cd479b6b5-<json>-36cd479b6b5-<md5>" -> AES-128-ECB(e82ckenh8dichen8) hex 大写
// payload: { type:3, header:{...PC 客户端指纹}, timestamp } (key/check 同构)
// 轮询 803 时响应 Set-Cookie 带 MUSIC_U -> 存 ~/.tool-hub/music-netease-cookie.json

use aes::cipher::block_padding::Pkcs7;
use aes::cipher::{BlockModeEncrypt, KeyInit};
use rand::RngCore;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::OnceLock;

const EAPI_KEY: &[u8; 16] = b"e82ckenh8dichen8";
const EAPI_DOMAIN: &str = "https://interfacepc.music.163.com";
const IOS_UA: &str = "NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)";

fn request_id(now_ms: u64) -> String {
    let mut b = [0u8; 4];
    rand::thread_rng().fill_bytes(&mut b);
    format!("{}_{:04}", now_ms, u32::from_le_bytes(b) % 10000)
}

fn random_alnum(len: usize) -> String {
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let mut buf = vec![0u8; len];
    rand::thread_rng().fill_bytes(&mut buf);
    buf.iter()
        .map(|b| CHARS[(*b as usize) % CHARS.len()] as char)
        .collect()
}

/// 官方 request.js 同构的匿名设备指纹 (含 _ntes_nuid/_ntes_nnid/WNMCID/WEVNSM 等,
/// 缺这些会被网易网关静默丢包 — 200 空响应). 进程内复用同一指纹。
fn device_fingerprint() -> &'static Value {
    static FP: OnceLock<Value> = OnceLock::new();
    FP.get_or_init(|| {
        let now = now_ms();
        let nuid = random_alnum(32);
        let wnmcid = format!(
            "{}.{}.01.0",
            random_alnum(6),
            now
        );
        json!({
            "__remember_me": "true",
            "ntes_kaola_ad": "1",
            "_ntes_nuid": nuid,
            "_ntes_nnid": format!("{nuid},{now}"),
            "WNMCID": wnmcid,
            "WEVNSM": "1.0.0",
            "osver": "Microsoft-Windows-10-Professional-build-19045-64bit",
            "deviceId": "undefined",
            "os": "pc",
            "appver": "3.1.17.204416",
            "versioncode": "140",
            "mobilename": "",
            "buildver": (now / 1000).to_string(),
            "resolution": "1920x1080",
            "__csrf": "",
            "channel": "netease",
            "requestId": request_id(now),
        })
    })
}

fn device_header_json() -> Value {
    let mut fp = device_fingerprint().clone();
    // requestId 每请求刷新 (官方行为)
    if let Some(obj) = fp.as_object_mut() {
        obj.insert("requestId".into(), json!(request_id(now_ms())));
    }
    fp
}

fn md5_hex(data: &[u8]) -> String {
    md5::compute(data).iter().map(|b| format!("{:02x}", b)).collect()
}

fn hex_upper(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{:02X}", b));
    }
    out
}

fn eapi_encrypt(uri: &str, text: &str) -> String {
    let digest = md5_hex(format!("nobody{uri}use{text}md5forencrypt").as_bytes());
    let data = format!("{uri}-36cd479b6b5-{text}-36cd479b6b5-{digest}");
    type Enc = ecb::Encryptor<aes::Aes128>;
    let key_arr = aes::cipher::Array::try_from(&EAPI_KEY[..]).unwrap();
    let enc = <Enc as KeyInit>::new(&key_arr);
    hex_upper(&enc.encrypt_padded_vec::<Pkcs7>(data.as_bytes()))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

async fn eapi_post(uri: &str, payload: Value) -> Result<(Value, Vec<String>), String> {
    eapi_post_with_cookie(uri, payload, "").await
}

/// cookie_extra: 已登录时传 "MUSIC_U=xxx" (追加到设备指纹 cookie 后)
async fn eapi_post_with_cookie(
    uri: &str,
    payload: Value,
    cookie_extra: &str,
) -> Result<(Value, Vec<String>), String> {
    let text = payload.to_string();
    let params = eapi_encrypt(uri, &text);
    let fp = device_fingerprint();
    let mut cookie = fp
        .as_object()
        .map(|o| {
            o.iter()
                .map(|(k, v)| match v {
                    Value::String(s) => format!("{k}={s}"),
                    other => format!("{k}={other}"),
                })
                .collect::<Vec<_>>()
                .join("; ")
        })
        .unwrap_or_default();
    if !cookie_extra.is_empty() {
        if !cookie.is_empty() {
            cookie.push_str("; ");
        }
        cookie.push_str(cookie_extra);
    }
    let resp = crate::http_client()
        .post(format!("{EAPI_DOMAIN}/eapi{uri}"))
        .header("User-Agent", IOS_UA)
        .header("Cookie", cookie)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .form(&[("params", params.as_str())])
        .send()
        .await
        .map_err(|e| format!("eapi 请求失败: {e}"))?;
    let set_cookies: Vec<String> = resp
        .headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(String::from)
        .collect();
    let data: Value = resp
        .json()
        .await
        .map_err(|e| format!("eapi 响应解析失败: {e}"))?;
    Ok((data, set_cookies))
}

// ---------------- Cookie 持久化 ----------------

fn cookie_file() -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        return PathBuf::from(profile)
            .join(".tool-hub")
            .join("music-netease-cookie.json");
    }
    std::env::temp_dir().join("music-netease-cookie.json")
}

pub fn load_cookie() -> String {
    if let Ok(text) = std::fs::read_to_string(cookie_file()) {
        if let Ok(v) = serde_json::from_str::<Value>(&text) {
            return v.get("cookie").and_then(|c| c.as_str()).unwrap_or("").to_string();
        }
    }
    String::new()
}

pub fn save_cookie(cookie: &str) {
    let path = cookie_file();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let v = json!({ "cookie": cookie, "saved_at": now_ms() / 1000 });
    let _ = std::fs::write(path, v.to_string());
}

pub fn clear_cookie() {
    let _ = std::fs::remove_file(cookie_file());
}

fn extract_music_u(set_cookie_headers: &[String]) -> String {
    let mut music_u = String::new();
    let mut rest: Vec<String> = Vec::new();
    for line in set_cookie_headers {
        if let Some(kv) = line.split(';').next() {
            let kv = kv.trim();
            if kv.is_empty() || kv.contains("DELETE") {
                continue;
            }
            if kv.starts_with("MUSIC_U=") && music_u.is_empty() {
                music_u = kv.to_string();
            } else if !rest.iter().any(|x| x == kv) && !kv.starts_with("MUSIC_A=") {
                rest.push(kv.to_string());
            }
        }
    }
    if music_u.is_empty() {
        String::new()
    } else {
        let mut all = vec![music_u];
        all.extend(rest);
        all.join("; ")
    }
}

// ---------------- QR 登录接口 ----------------

pub async fn qr_key() -> Result<String, String> {
    let payload = json!({ "type": 3, "header": device_header_json(), "timestamp": now_ms() });
    let (data, _) = eapi_post("/api/login/qrcode/unikey", payload).await?;
    data.get("unikey")
        .and_then(|v| v.as_str())
        .map(String::from)
        .ok_or_else(|| format!("unikey 返回异常: {data}"))
}

/// 800 过期 / 801 等待 / 802 已扫待确认 / 803 成功(带 cookie)
pub async fn qr_check(key: &str) -> Result<(u16, String, String), String> {
    let payload = json!({
        "key": key,
        "type": 3,
        "header": device_header_json(),
        "timestamp": now_ms(),
    });
    let (data, set_cookies) = eapi_post("/api/login/qrcode/client/login", payload).await?;
    let code = data
        .get("code")
        .and_then(|c| c.as_u64())
        .map(|c| c as u16)
        .unwrap_or(0);
    let cookie = extract_music_u(&set_cookies);
    Ok((code, cookie, data.to_string()))
}

/// 带当前 cookie 查询登录账户信息; 未登录 profile=null
pub async fn account_info() -> Result<Value, String> {
    let saved = load_cookie();
    if saved.is_empty() {
        return Ok(json!({ "profile": null, "code": 200 }));
    }
    // 关键: MUSIC_U 必须同时出现在 (a) Cookie 头 (b) payload header — 缺一处网关即按匿名处理
    let music_u = saved
        .split("; ")
        .find(|kv| kv.starts_with("MUSIC_U="))
        .map(|kv| kv.trim_start_matches("MUSIC_U=").to_string())
        .unwrap_or_default();
    let mut fp = device_header_json();
    if let Some(obj) = fp.as_object_mut() {
        obj.insert("MUSIC_U".into(), json!(music_u));
    }
    let payload = json!({ "timestamp": now_ms(), "header": fp, "e_r": false });
    let (data, _) =
        eapi_post_with_cookie("/api/nuser/account/get", payload, &saved).await?;
    Ok(data)
}

/// 用户歌单列表 (uid 从 account 得来)
pub async fn user_playlists(uid: i64) -> Result<Value, String> {
    let saved = load_cookie();
    let music_u = saved
        .split("; ")
        .find(|kv| kv.starts_with("MUSIC_U="))
        .map(|kv| kv.trim_start_matches("MUSIC_U=").to_string())
        .unwrap_or_default();
    let mut fp = device_header_json();
    if let Some(obj) = fp.as_object_mut() {
        obj.insert("MUSIC_U".into(), json!(music_u));
    }
    let payload = json!({
        "uid": uid,
        "limit": 60,
        "offset": 0,
        "includeVideo": true,
        "timestamp": now_ms(),
        "header": fp,
        "e_r": false,
    });
    let (data, _) = eapi_post_with_cookie("/api/user/playlist", payload, &saved).await?;
    Ok(data)
}

/// 歌单详情 (含全部曲目 id)
pub async fn playlist_detail(playlist_id: i64) -> Result<Value, String> {
    let saved = load_cookie();
    let music_u = saved
        .split("; ")
        .find(|kv| kv.starts_with("MUSIC_U="))
        .map(|kv| kv.trim_start_matches("MUSIC_U=").to_string())
        .unwrap_or_default();
    let mut fp = device_header_json();
    if let Some(obj) = fp.as_object_mut() {
        obj.insert("MUSIC_U".into(), json!(music_u));
    }
    let payload = json!({
        "id": playlist_id,
        "n": 1000,
        "s": 8,
        "timestamp": now_ms(),
        "header": fp,
        "e_r": false,
    });
    let (data, _) = eapi_post_with_cookie("/api/playlist/detail", payload, &saved).await?;
    Ok(data)
}

/// 歌曲详情 (最多 1000 首, 返回 name/artist/duration 等)
pub async fn song_details(ids: &[i64]) -> Result<Value, String> {
    let saved = load_cookie();
    let music_u = saved
        .split("; ")
        .find(|kv| kv.starts_with("MUSIC_U="))
        .map(|kv| kv.trim_start_matches("MUSIC_U=").to_string())
        .unwrap_or_default();
    let mut fp = device_header_json();
    if let Some(obj) = fp.as_object_mut() {
        obj.insert("MUSIC_U".into(), json!(music_u));
    }
    let c = format!(
        "[{}]",
        ids.iter()
            .map(|id| format!("{{\"id\":{id}}}"))
            .collect::<Vec<_>>()
            .join(",")
    );
    let payload = json!({
        "c": c,
        "timestamp": now_ms(),
        "header": fp,
        "e_r": false,
    });
    let (data, _) = eapi_post_with_cookie("/api/v3/song/detail", payload, &saved).await?;
    Ok(data)
}

/// 网易云音质直链 v1 接口 (支持 standard / higher / exhigh / lossless / hires / jyeffect / sky / jymaster)
pub async fn song_url_v1(song_id: i64, level: &str) -> Result<Value, String> {
    let saved = load_cookie();
    let music_u = saved
        .split("; ")
        .find(|kv| kv.starts_with("MUSIC_U="))
        .map(|kv| kv.trim_start_matches("MUSIC_U=").to_string())
        .unwrap_or_default();
    let mut fp = device_header_json();
    if let Some(obj) = fp.as_object_mut() {
        obj.insert("MUSIC_U".into(), json!(music_u));
        obj.insert("os".into(), json!("pc"));
        obj.insert("appver".into(), json!("3.0.18.203152"));
    }
    let encode_type = match level {
        "standard" | "higher" | "exhigh" => "mp3",
        _ => "flac",
    };
    let payload = json!({
        "ids": format!("[{song_id}]"),
        "level": level,
        "encodeType": encode_type,
        "immerseType": if level == "sky" { "c51" } else { "" },
        "header": fp,
    });
    let uri = "/api/song/enhance/player/url/v1";
    let params = eapi_encrypt(uri, &payload.to_string());
    let mut cookie = String::from("os=pc; appver=3.0.18.203152");
    if !saved.is_empty() {
        cookie.push_str("; ");
        cookie.push_str(&saved);
    }
    let resp = crate::http_client()
        .post(format!("{EAPI_DOMAIN}/eapi/song/enhance/player/url/v1"))
        .header("User-Agent", IOS_UA)
        .header("Cookie", cookie)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .form(&[("params", params.as_str())])
        .send()
        .await
        .map_err(|e| format!("eapi v1 请求失败: {e}"))?;
    let data: Value = resp
        .json()
        .await
        .map_err(|e| format!("eapi v1 解析失败: {e}"))?;
    Ok(data)
}

/// 网易云每日推荐歌曲 (需登录态)
pub async fn daily_recommend() -> Result<Value, String> {
    let saved = load_cookie();
    if saved.is_empty() {
        return Err("请先在设置中扫码登录网易云账号".into());
    }
    let music_u = saved
        .split("; ")
        .find(|kv| kv.starts_with("MUSIC_U="))
        .map(|kv| kv.trim_start_matches("MUSIC_U=").to_string())
        .unwrap_or_default();
    let mut fp = device_header_json();
    if let Some(obj) = fp.as_object_mut() {
        obj.insert("MUSIC_U".into(), json!(music_u));
    }
    let payload = json!({
        "timestamp": now_ms(),
        "header": fp,
        "e_r": false,
    });
    let (data, _) =
        eapi_post_with_cookie("/api/v3/discovery/recommend/songs", payload, &saved).await?;
    Ok(data)
}

/// 网易云私人漫游 (Personal FM)
pub async fn personal_fm() -> Result<Value, String> {
    let saved = load_cookie();
    let music_u = saved
        .split("; ")
        .find(|kv| kv.starts_with("MUSIC_U="))
        .map(|kv| kv.trim_start_matches("MUSIC_U=").to_string())
        .unwrap_or_default();
    let mut fp = device_header_json();
    if let Some(obj) = fp.as_object_mut() {
        if !music_u.is_empty() {
            obj.insert("MUSIC_U".into(), json!(music_u));
        }
    }
    let payload = json!({
        "timestamp": now_ms(),
        "header": fp,
        "e_r": false,
    });
    let (data, _) = eapi_post_with_cookie("/api/v1/radio/get", payload, &saved).await?;
    Ok(data)
}

// 我喜欢的音乐的歌单 id = 账户 userId (网易云约定: 收藏夹 id == uid)
// 这里直接拉该歌单详情即可。红心接口 /api/radio/like 仅用于收藏动作, 同步不需要。

// ---------------- MD5 (RFC 1321 紧凑实现, 免第三方依赖) ----------------

mod md5 {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
        5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
        4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613,
        0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193,
        0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d,
        0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
        0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122,
        0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
        0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244,
        0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
        0xeb86d391,
    ];

    pub fn compute(data: &[u8]) -> [u8; 16] {
        let mut a0: u32 = 0x67452301;
        let mut b0: u32 = 0xefcdab89;
        let mut c0: u32 = 0x98badcfe;
        let mut d0: u32 = 0x10325476;
        let mut msg = data.to_vec();
        let bit_len = (data.len() as u64).wrapping_mul(8);
        msg.push(0x80);
        while msg.len() % 64 != 56 {
            msg.push(0);
        }
        msg.extend_from_slice(&bit_len.to_le_bytes());
        for chunk in msg.chunks(64) {
            let mut m = [0u32; 16];
            for (i, w) in m.iter_mut().enumerate() {
                *w = u32::from_le_bytes(chunk[i * 4..i * 4 + 4].try_into().unwrap());
            }
            let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
            for i in 0..64 {
                let (mut f, g) = match i / 16 {
                    0 => ((b & c) | (!b & d), i),
                    1 => ((d & b) | (!d & c), (5 * i + 1) % 16),
                    2 => (b ^ c ^ d, (3 * i + 5) % 16),
                    _ => (c ^ (b | !d), (7 * i) % 16),
                };
                f = f.wrapping_add(a).wrapping_add(K[i]).wrapping_add(m[g]);
                a = d;
                d = c;
                c = b;
                b = b.wrapping_add(f.rotate_left(S[i]));
            }
            a0 = a0.wrapping_add(a);
            b0 = b0.wrapping_add(b);
            c0 = c0.wrapping_add(c);
            d0 = d0.wrapping_add(d);
        }
        let mut out = [0u8; 16];
        out[0..4].copy_from_slice(&a0.to_le_bytes());
        out[4..8].copy_from_slice(&b0.to_le_bytes());
        out[8..12].copy_from_slice(&c0.to_le_bytes());
        out[12..16].copy_from_slice(&d0.to_le_bytes());
        out
    }
}

// ---------------- 单测 ----------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_md5() {
        // RFC 1321 标准测试向量
        assert_eq!(md5_hex(b""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(md5_hex(b"abc"), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(
            md5_hex(b"The quick brown fox jumps over the lazy dog"),
            "9e107d9d372bb6826bd81d3542a419d6"
        );
    }

    #[test]
    fn test_eapi_encrypt_shape() {
        let enc = eapi_encrypt("/api/test", r#"{"a":1}"#);
        assert_eq!(enc.len() % 32, 0); // 16 字节块的 hex 表示
        assert!(enc.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn test_extract_music_u() {
        let headers = vec![
            "__csrf=xyz; Path=/".to_string(),
            "MUSIC_U=abc123; Expires=Wed, 30 Dec 2026 12:00:00 GMT; Path=/".to_string(),
            "NMTID=00xyz; Path=/".to_string(),
        ];
        let c = extract_music_u(&headers);
        assert!(c.starts_with("MUSIC_U=abc123"));
        assert!(c.contains("__csrf=xyz"));
    }
}
