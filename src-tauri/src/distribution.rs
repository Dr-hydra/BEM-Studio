use crate::{err, text, Result};
use reqwest::blocking::Client;
use serde_json::Value;
use std::time::Duration;

fn version(v: &str) -> Option<(u32, u32, u32)> {
    let clean = v.trim_start_matches('v');
    let mut split = clean.split('.');
    let result = (
        split.next()?.parse().ok()?,
        split.next()?.parse().ok()?,
        split.next()?.parse().ok()?,
    );
    split.next().is_none().then_some(result)
}

pub fn about(op: &str) -> Result<Value> {
    if op == "license" {
        return Ok(Value::String(include_str!("../../LICENSE").to_owned()));
    }
    if op != "update" {
        return Err("未知操作".into());
    }
    let repo = option_env!("BEM_STUDIO_REPOSITORY")
        .filter(|s| !s.is_empty())
        .unwrap_or("Dr-hydra/BEM-Studio");
    if repo.split('/').count() != 2
        || !repo.split('/').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-' || c == b'.')
        })
    {
        return Err("GitHub 发布源格式错误".into());
    }
    let response = Client::builder()
        .user_agent("BEM-Studio")
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(err)?
        .get(format!(
            "https://api.github.com/repos/{repo}/releases/latest"
        ))
        .send()
        .map_err(err)?;
    if response.status().as_u16() == 404 {
        return Ok(Value::String("此发布源暂时没有公开正式版。".into()));
    }
    let info: Value = response
        .error_for_status()
        .and_then(|r| r.json())
        .map_err(err)?;
    let current = version(env!("CARGO_PKG_VERSION")).ok_or("当前版本格式无效")?;
    let tag = text(&info, "tag_name");
    let latest = version(tag).ok_or("无法解析 GitHub 发布版本")?;
    Ok(Value::String(if latest > current {
        format!("发现 {tag}。前往 https://github.com/{repo}/releases 查看新版本。")
    } else {
        "已是最新版本。".into()
    }))
}
