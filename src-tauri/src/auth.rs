//! Sign in with ChatGPT for local open-source apps. Never inspect personal Codex credentials.
//! https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server
use crate::{
    err, files,
    store::{id, now, Store},
    text, Result,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use jsonwebtoken::{jwk::JwkSet, Algorithm, DecodingKey, Validation};
use reqwest::blocking::Client;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    sync::Mutex,
    time::{Duration, Instant},
};
use url::Url;

const API: &str = "https://api.openai.com/v1";
const TOKEN: &str = "https://auth.openai.com/api/accounts/oauth/token";
const ISSUER: &str = "https://auth.openai.com";
const SCOPE: &str = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const SESSION: &str = "chatgpt/session";
use std::sync::atomic::{AtomicBool, Ordering};
static CANCELLED: AtomicBool = AtomicBool::new(false);
pub fn cancel() {
    CANCELLED.store(true, Ordering::Release)
}
static ACCESS: Mutex<()> = Mutex::new(());

fn http() -> Result<Client> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(err)
}
fn permitted(scope: &str) -> bool {
    scope
        .split_whitespace()
        .any(|s| s == "chatgpt.tokens.use.direct")
        && scope.split_whitespace().any(|s| s == "resource.invoke")
}
fn expires(token: &Value) -> i64 {
    now() / 1000 + token["expires_in"].as_i64().unwrap_or(3600)
}
fn verify(token: &str, client: &str, nonce: &str) -> Result<Value> {
    let header = jsonwebtoken::decode_header(token).map_err(|_| "登录身份格式无效")?;
    let keys: JwkSet = http()?
        .get("https://auth.openai.com/.well-known/jwks.json")
        .send()
        .and_then(|res| res.error_for_status())
        .and_then(|res| res.json())
        .map_err(|_| "无法读取 OpenAI 登录验证信息")?;
    let jwk = keys
        .find(&header.kid.ok_or("缺少登录签名标识")?)
        .ok_or("无法确认登录签名")?;
    let key = DecodingKey::from_jwk(jwk).map_err(|_| "登录签名格式错误")?;
    let mut v = Validation::new(Algorithm::RS256);
    v.set_audience(&[client]);
    v.set_issuer(&[ISSUER]);
    v.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
    let claims = jsonwebtoken::decode::<Value>(token, &key, &v)
        .map_err(|_| "账号身份未通过验证")?
        .claims;
    if text(&claims, "nonce") != nonce || text(&claims, "sub").is_empty() {
        return Err("登录会话不匹配".into());
    }
    Ok(claims)
}

fn callback(listener: &TcpListener, state: &str) -> Result<HashMap<String, String>> {
    listener.set_nonblocking(true).map_err(err)?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(180) {
        if CANCELLED.load(Ordering::Acquire) {
            return Err("登录已取消".into());
        }
        let mut conn = match listener.accept() {
            Ok((s, a)) if a.ip().is_loopback() => s,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(80));
                continue;
            }
            _ => return Err("无法接收登录回调".into()),
        };
        conn.set_read_timeout(Some(Duration::from_secs(3)))
            .map_err(err)?;
        let mut line = String::new();
        use std::io::Read;
        if BufReader::new(&conn)
            .take(32768)
            .read_line(&mut line)
            .is_err()
        {
            continue;
        }
        let Some(uri) = line
            .strip_prefix("GET ")
            .and_then(|l| l.split_whitespace().next())
            .filter(|s| s.starts_with("/auth/callback?"))
        else {
            continue;
        };
        let Ok(u) = Url::parse(&format!("http://127.0.0.1{uri}")) else {
            continue;
        };
        let params: HashMap<_, _> = u.query_pairs().into_owned().collect();
        if params.get("state").map(String::as_str) != Some(state) {
            let _ = conn.write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
            continue;
        }
        let _=conn.write_all("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n<!doctype html><title>BEM Studio</title><h2>BEM Studio</h2><p>已收到授权结果，请返回 Studio 查看登录状态。现在可以关闭此页。</p>".as_bytes());
        if params.contains_key("error") {
            return Err("未完成 ChatGPT 授权".into());
        }
        return Ok(params);
    }
    Err("等待浏览器授权超时，请重新登录".into())
}
pub fn account(s: &Store) -> Result<Value> {
    let a = s.secret(SESSION)?.unwrap_or_default();
    let logged = !text(&a, "access_token").is_empty() && permitted(text(&a, "scope"));
    Ok(
        json!({"loggedIn":logged,"registered":!text(&a,"client_id").is_empty(),"label":if logged{text(&a,"label")}else{"尚未登录"},"plan":if logged{"ChatGPT 套餐授权"}else{""}}),
    )
}
pub fn login(s: &Store, other: bool) -> Result<Value> {
    let _lock = ACCESS
        .try_lock()
        .map_err(|_| "正在处理登录，请先完成浏览器授权")?;
    CANCELLED.store(false, Ordering::Release);
    let host = s
        .pref("chatgptHost")?
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(id);
    s.put("chatgptHost", &json!(host))?;
    let prior = if other {
        Value::Null
    } else {
        s.secret(SESSION)?.unwrap_or_default()
    };
    let old = text(&prior, "client_id");
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(err)?;
    let redirect = format!(
        "http://127.0.0.1:{}/auth/callback",
        listener.local_addr().map_err(err)?.port()
    );
    let state = id();
    let nonce = id();
    let verifier = format!("{}{}", id(), id());
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut url = Url::parse("https://auth.openai.com/api/accounts/authorize").map_err(err)?;
    url.query_pairs_mut().extend_pairs([
        (
            "client_id",
            if old.is_empty() {
                "dynamic_agent_client"
            } else {
                old
            },
        ),
        ("ext_agent_host_id", host.as_str()),
        ("response_type", "code"),
        ("redirect_uri", &redirect),
        ("resource", API),
        ("scope", SCOPE),
        ("state", &state),
        ("nonce", &nonce),
        ("code_challenge_method", "S256"),
        ("code_challenge", &challenge),
    ]);
    if old.is_empty() {
        url.query_pairs_mut()
            .append_pair("agent_name_hint", "BEM Studio");
    }
    files::external(url.as_str(), true)?;
    let reply = callback(&listener, &state)?;
    let issued = reply.get("client_id").map(String::as_str).unwrap_or(old);
    if issued.is_empty() || issued == "dynamic_agent_client" || (!old.is_empty() && issued != old) {
        return Err("授权返回的注册信息不匹配".into());
    }
    let code = reply.get("code").ok_or("未收到登录授权码")?;
    let creds: Value = http()?
        .post(TOKEN)
        .form(&[
            ("client_id", issued),
            ("code", code),
            ("grant_type", "authorization_code"),
            ("code_verifier", &verifier),
            ("redirect_uri", &redirect),
            ("resource", API),
        ])
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.json())
        .map_err(|_| "授权交换失败，请重新登录")?;
    let claims = verify(text(&creds, "id_token"), issued, &nonce)?;
    if !old.is_empty() && text(&prior, "sub") != text(&claims, "sub") {
        return Err("返回的用户与上次授权的账号不一致".into());
    }
    if !permitted(text(&creds, "scope")) || text(&creds, "access_token").is_empty() {
        return Err("已验证身份，但尚未授权使用套餐额度".into());
    }
    let session = json!({"access_token":creds["access_token"],"refresh_token":creds["refresh_token"],"id_token":creds["id_token"],
   "client_id":issued,"expires":expires(&creds),"scope":creds["scope"],"sub":claims["sub"],"label":claims["email"].as_str().unwrap_or("ChatGPT")});
    if CANCELLED.load(Ordering::Acquire) {
        return Err("登录已取消".into());
    }
    s.seal(SESSION, &session)?;
    account(s)
}
pub fn token(s: &Store) -> Result<String> {
    let _lock = ACCESS.lock().map_err(err)?;
    let mut session = s
        .secret(SESSION)?
        .ok_or("请使用 ChatGPT 登录或选择 API 供应商")?;
    if !permitted(text(&session, "scope")) || text(&session, "access_token").is_empty() {
        return Err("请先使用 ChatGPT 登录并授权使用套餐".into());
    }
    if now() / 1000 + 180 >= session["expires"].as_i64().unwrap_or(0) {
        let replacement: Value = http()?
            .post(TOKEN)
            .form(&[
                ("grant_type", "refresh_token"),
                ("client_id", text(&session, "client_id")),
                ("resource", API),
                ("refresh_token", text(&session, "refresh_token")),
            ])
            .send()
            .and_then(|r| r.error_for_status())
            .and_then(|r| r.json())
            .map_err(|_| "续期失败，请重新使用 ChatGPT 登录")?;
        if text(&replacement, "access_token").is_empty()
            || replacement
                .get("scope")
                .is_some_and(|v| !permitted(v.as_str().unwrap_or("")))
        {
            return Err("需要重新授权使用 ChatGPT 套餐".into());
        }
        for k in ["access_token", "refresh_token", "scope"] {
            if !text(&replacement, k).is_empty() {
                session[k] = replacement[k].clone()
            }
        }
        session["expires"] = json!(expires(&replacement));
        s.seal(SESSION, &session)?;
    }
    Ok(text(&session, "access_token").to_owned())
}
pub fn models(s: &Store) -> Result<Value> {
    let token = token(s)?;
    let v: Value = http()?
        .get(format!("{API}/models"))
        .bearer_auth(token)
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.json())
        .map_err(|_| "无法获取 ChatGPT 模型列表")?;
    let names: Vec<_> = v["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["visibility"] == "list")
        .filter_map(|m| m["slug"].as_str())
        .collect();
    if names.is_empty() {
        return Err("未获取到当前账号可用的模型".into());
    }
    Ok(json!(names))
}
pub fn logout(s: &Store) -> Result<Value> {
    let _lock = ACCESS.try_lock().map_err(|_| "请先完成登录")?;
    let prior = s.secret(SESSION)?.unwrap_or_default();
    let token = text(&prior, "refresh_token");
    let mut revoked = token.is_empty();
    if !revoked {
        if let Ok(client) = http() {
            for i in 0..2 {
                if i > 0 {
                    std::thread::sleep(Duration::from_millis(500))
                }
                match client
                    .post("https://auth.openai.com/api/accounts/oauth/revoke")
                    .form(&[
                        ("token", token),
                        ("token_type_hint", "refresh_token"),
                        ("client_id", text(&prior, "client_id")),
                    ])
                    .send()
                {
                    Ok(v) if v.status().is_success() => {
                        revoked = true;
                        break;
                    }
                    Ok(v) if v.status().is_client_error() => break,
                    _ => {}
                }
            }
        }
    }
    s.seal(
        SESSION,
        &json!({"sub":prior["sub"],"client_id":prior["client_id"]}),
    )?;
    Ok(json!({"revoked":revoked}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn plan_use_needs_explicit_scopes() {
        assert!(!permitted("openid profile email"));
        assert!(!permitted("resource.invoke chatgpt.tokens.use.directly"));
        assert!(permitted(SCOPE))
    }
}
