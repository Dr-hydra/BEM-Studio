use crate::{err, store::Store, text, Result};
use reqwest::blocking::{Client, Response};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader, Read},
    time::Duration,
};
use studio_engine::Provider;

#[cfg(target_os = "android")]
use crate::android::protect;
#[cfg(windows)]
fn protect(bytes: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into().map_err(err)?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut out = CRYPT_INTEGER_BLOB::default();
    // Windows DPAPI owns the returned buffer until LocalFree. The input stays live for the call.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 || out.pbData.is_null() {
            return Err("Windows 凭据保护失败，请使用原 Windows 账号重新配置".into());
        }
        let data = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData.cast());
        Ok(data)
    }
}
impl Store {
    pub fn secret(&self, id: &str) -> Result<Option<Value>> {
        let data: Option<Vec<u8>> = self
            .db()?
            .query_row("SELECT sealed FROM vault WHERE id=?", [id], |r| r.get(0))
            .optional()
            .map_err(err)?;
        data.map(|buf| serde_json::from_slice(&protect(&buf, false)?).map_err(err))
            .transpose()
    }
    pub fn seal(&self, id: &str, value: &Value) -> Result<()> {
        let sealed = protect(&serde_json::to_vec(value).map_err(err)?, true)?;
        self.db()?
            .execute(
                "INSERT OR REPLACE INTO vault VALUES(?,?)",
                params![id, sealed],
            )
            .map_err(err)?;
        Ok(())
    }
    pub fn configure_provider(&self, profile: &Value, secret: &Value) -> Result<Provider> {
        let mut url = text(profile, "url")
            .trim()
            .trim_end_matches('/')
            .trim_end_matches("/responses")
            .to_owned();
        let parsed = url::Url::parse(&url)
            .map_err(|_| "请输入完整的服务地址，例如 https://api.openai.com/v1")?;
        if parsed.path() == "/" {
            url.push_str("/v1");
        }
        let prev = self
            .secret(&format!("provider/{}", text(profile, "id")))?
            .unwrap_or_default();
        let same = text(&prev, "url") == url;
        let key = match secret.get("key").and_then(Value::as_str) {
            Some(k) if !k.is_empty() => k.trim(),
            _ if same => text(&prev, "key"),
            _ if !text(&prev, "key").is_empty() => {
                return Err("服务地址已更改，请重新输入密钥，或另存为新供应商".into())
            }
            _ => "",
        };
        let headers = match secret.get("headers").and_then(Value::as_str) {
            Some(s) if !s.trim().is_empty() => serde_json::from_str::<BTreeMap<String, String>>(s)
                .map_err(|_| "请求头请填写 JSON 字符串键值对")?,
            _ if same => serde_json::from_value(prev["headers"].clone()).unwrap_or_default(),
            _ => BTreeMap::new(),
        };
        let mut provider = Provider::new(url, key);
        provider.headers = headers;
        provider.validate()?;
        if parsed.scheme() == "http"
            && !(key.is_empty() && provider.headers.is_empty())
            && !matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
        {
            return Err("发送凭据到远程供应商时请使用 HTTPS".into());
        }
        Ok(provider)
    }
    pub fn provider(&self, op: &str, p: &Value, secret: &Value) -> Result<Value> {
        let id = text(p, "id");
        let mut list = self
            .pref("profiles")?
            .as_array()
            .cloned()
            .unwrap_or_default();
        let vault = format!("provider/{id}");
        if op == "delete" {
            list.retain(|x| text(x, "id") != id);
            self.put("profiles", &json!(list))?;
            self.db()?
                .execute("DELETE FROM vault WHERE id=?", [vault])
                .map_err(err)?;
            return Ok(json!(list));
        }
        let provider = self.configure_provider(p, secret)?;
        if op == "save" {
            if id.is_empty() || id == "chatgpt" || text(p, "name").trim().is_empty() {
                return Err("请填写供应商名称".into());
            }
            let mut safe = json!({"id":id,"name":text(p,"name").trim(),"url":provider.base_url,"hasKey":!provider.api_key.is_empty(),"hasHeaders":!provider.headers.is_empty()});
            for f in [
                "models", "context", "compact", "priceIn", "priceOut", "vision",
            ] {
                if p.get(f).is_some() {
                    safe[f] = p[f].clone()
                }
            }
            self.seal(
                &vault,
                &json!({"url":provider.base_url,"key":provider.api_key,"headers":provider.headers}),
            )?;
            if let Some(x) = list.iter_mut().find(|x| text(x, "id") == id) {
                *x = safe
            } else {
                list.push(safe)
            }
            self.put("profiles", &json!(list))?;
            return Ok(json!(list));
        }
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(45))
            .build()
            .map_err(err)?;
        let at = |url: &str| format!("{}/{}", provider.base_url, url);
        let mut req = match op {
            "models" => client.get(at("models")),
            "test" | "testTool" | "testVision" => {
                let model = p["models"]
                    .get(0)
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .ok_or("请先填写要测试的模型")?;
                let mut body = json!({
                    "model":model,"store":false,"stream":true,"instructions":"Reply briefly.",
                    "input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"Reply only OK."}]}],
                    "max_output_tokens":128
                });
                if op == "testTool" {
                    body["input"][0]["content"][0]["text"] =
                        json!("Call studio_ping once with no arguments.");
                    body["tools"] = json!([{"type":"function","name":"studio_ping","description":"Local connection check",
                       "parameters":{"type":"object","properties":{},"additionalProperties":false}}]);
                    body["tool_choice"] = json!({"type":"function","name":"studio_ping"});
                } else if op == "testVision" {
                    use base64::Engine;
                    let image = base64::engine::general_purpose::STANDARD
                        .encode(include_bytes!("../icons/128x128.png"));
                    body["input"][0]["content"] = json!([
                      {"type":"input_text","text":"Identify the brightest main color of this logo in one English word."},
                      {"type":"input_image","image_url":format!("data:image/png;base64,{image}"),"detail":"low"}]);
                }
                client
                    .post(at("responses"))
                    .header("Accept", "text/event-stream")
                    .json(&body)
            }
            _ => return Err("未知供应商操作".into()),
        };
        if !provider.api_key.is_empty() {
            req = req.bearer_auth(&provider.api_key);
        }
        for (key, val) in &provider.headers {
            req = req.header(key, val);
        }
        let res = req
            .send()
            .map_err(|e| format!("连接失败 · {}", e.without_url()))?;
        if !res.status().is_success() {
            let code = res.status().as_u16();
            let e: Value = serde_json::from_reader(res.take(16384)).unwrap_or_default();
            let info = match (text(&e["error"], "code"), code) {
                ("model_not_found", _) => "当前分组未开放该模型，检查模型名称和账号分组",
                (_, 401 | 403) => "鉴权失败，请检查密钥或权限",
                (_, 429) => "请求受限，请检查额度和频率",
                (_, 404) => "路径或模型不存在，请检查服务地址和模型名称",
                _ => "请求被拒绝，请确认模型支持 Responses 流式请求",
            };
            return Err(format!("HTTP {code} · {info}"));
        }
        if op == "models" {
            let v: Value = serde_json::from_reader(res.take(8_388_608))
                .map_err(|_| "未能读取模型列表，请手动填写")?;
            let names: Vec<_> = v["data"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|x| x["id"].as_str())
                .collect();
            if names.is_empty() {
                return Err("服务未返回可用模型，请手动填写".into());
            }
            return Ok(json!(names));
        }
        parse_stream(res, op)
    }
}
fn parse_stream(res: Response, op: &str) -> Result<Value> {
    if res
        .headers()
        .get("Content-Type")
        .and_then(|h| h.to_str().ok())
        .is_some_and(|v| v.contains("application/json"))
    {
        return Err("已连接，但供应商返回了普通 JSON。Codex 需要流式 Responses 支持。".into());
    }
    let mut response_text = String::new();
    let mut called = false;
    for line in BufReader::new(res.take(2_097_152)).lines() {
        let line = line.map_err(|_| "流式请求中断")?;
        let Some(data) = line.strip_prefix("data:") else {
            continue;
        };
        if data.trim() == "[DONE]" {
            break;
        }
        let Ok(event) = serde_json::from_str::<Value>(data) else {
            continue;
        };
        match text(&event, "type") {
            "response.output_text.delta" => response_text.push_str(text(&event, "delta")),
            "response.output_item.done" => {
                called |= event["item"]["type"] == "function_call"
                    && event["item"]["name"] == "studio_ping";
            }
            "response.completed" => {
                let output = event["response"]["output"].as_array().into_iter().flatten();
                for item in output {
                    called |= item["type"] == "function_call" && item["name"] == "studio_ping";
                    for part in item["content"].as_array().into_iter().flatten() {
                        if part["type"] == "output_text" {
                            response_text.push_str(text(part, "text"))
                        }
                    }
                }
                return match op {
                    "testTool" if called => Ok(json!("模型正确返回了工具调用，未执行任何命令。")),
                    "testTool" => Err("已连接，但没有收到预期的工具调用。".into()),
                    "testVision"
                        if response_text.to_lowercase().contains("yellow")
                            || response_text.contains('黄') =>
                    {
                        Ok(json!("模型已识别测试图标的亮黄色。"))
                    }
                    "testVision" => Err("请求完成，但测试图标识别结果与预期不符。".into()),
                    _ if response_text.is_empty() => {
                        Err("连接建立，但模型没有返回有效文本。".into())
                    }
                    _ => Ok(json!("Responses 流式连接正常")),
                };
            }
            "error" | "response.failed" => {
                return Err("模型返回执行错误，请检查账号、模型和配额".into())
            }
            _ => {}
        }
    }
    Err(if !response_text.is_empty() {
        "已收到文本，但缺少 response.completed 事件"
    } else {
        "未收到有效的 Responses 事件"
    }
    .into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn credential_isolation() {
        let root = tempfile::tempdir().unwrap();
        let s = Store::new(root.path().join("store"), root.path().to_owned()).unwrap();
        let mut p =
            json!({"id":"p1","name":"local","url":"https://example.invalid","models":["m"]});
        let result = s
            .provider(
                "save",
                &p,
                &json!({"key":"test-only-secret","headers":"{\"X-Test\":\"private-header\"}"}),
            )
            .unwrap();
        assert!(!result.to_string().contains("private-header"));
        assert!(!s
            .settings()
            .unwrap()
            .to_string()
            .contains("test-only-secret"));
        let config = s.configure_provider(&p, &Value::Null).unwrap();
        assert_eq!(config.base_url, "https://example.invalid/v1");
        assert_eq!(config.api_key, "test-only-secret");
        p["url"] = json!("https://other.invalid");
        assert!(s.configure_provider(&p, &Value::Null).is_err());
        s.provider("delete", &p, &Value::Null).unwrap();
        assert!(s.secret("provider/p1").unwrap().is_none());
    }
}
