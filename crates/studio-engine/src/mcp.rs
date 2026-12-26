//! Per-server secret transport. Never place secret values in command lines,
//! MCP server configuration or persistent thread metadata.
use crate::config::{validate_endpoint, PRIVATE};
use http::{HeaderName, HeaderValue};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    env,
    process::{self, Command, Stdio},
};

const CHILD_SWITCH: &str = "--bem-studio-mcp-child";
const ENV_PREFIX: &str = "BEM_STUDIO_PRIVATE_MCP_";

pub(crate) fn configure(
    codex: &mut Command,
    config: &mut Value,
    mcp_env: BTreeMap<String, BTreeMap<String, String>>,
    redact: &mut Vec<String>,
) -> Result<(), String> {
    for (index, (id, vars)) in mcp_env.into_iter().enumerate() {
        if vars.is_empty() {
            continue;
        }
        let server = config
            .get_mut("mcp_servers")
            .and_then(|s| s.get_mut(&id))
            .filter(|s| s.is_object())
            .ok_or_else(|| format!("未找到 MCP 配置 {id}"))?;
        if server.get("enabled") == Some(&Value::Bool(false)) {
            continue;
        }
        redact.extend(vars.values().filter(|s| !s.is_empty()).cloned());
        let slot = format!("{ENV_PREFIX}{index}");
        if let Some(url) = server["url"].as_str() {
            let url = validate_endpoint(url)?;
            if url.scheme() == "http"
                && !matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
            {
                return Err(format!("远程 MCP {id} 带凭据时需要 HTTPS"));
            }
            if server["env_http_headers"].is_null() {
                server["env_http_headers"] = json!({});
            }
            let headers = server["env_http_headers"]
                .as_object_mut()
                .ok_or("env_http_headers 应为对象")?;
            for (n, (header, value)) in vars.into_iter().enumerate() {
                let name =
                    HeaderName::from_bytes(header.as_bytes()).map_err(|_| "MCP 请求头名称无效")?;
                HeaderValue::from_str(&value).map_err(|_| "MCP 请求头含无效字符")?;
                if matches!(
                    name.as_str(),
                    "host" | "transfer-encoding" | "content-length" | "connection"
                ) || headers
                    .keys()
                    .any(|existing| existing.eq_ignore_ascii_case(&header))
                {
                    return Err("MCP 请求头重复或与内置请求头冲突".into());
                }
                let variable = format!("{slot}_HEADER_{n}");
                headers.insert(header, json!(variable));
                codex.env(variable, value);
            }
        } else {
            if !server["command"].is_string()
                || vars.iter().any(|(key, value)| {
                    key.is_empty()
                        || key.contains(['\0', '='])
                        || value.contains('\0')
                        || key.to_ascii_uppercase().starts_with(PRIVATE)
                })
            {
                return Err(format!("MCP {id} 缺少命令或环境变量格式无效"));
            }
            // Only this MCP inherits this one variable. Names (including
            // OPENAI_API_KEY) are restored after entering the stdio child.
            codex.env(
                &slot,
                serde_json::to_string(&vars).map_err(|e| e.to_string())?,
            );
            let args = server["args"].take();
            let mut child_args = vec![json!(CHILD_SWITCH), json!(slot), server["command"].take()];
            if !args.is_null() {
                child_args.extend(args.as_array().ok_or("MCP 参数应为数组")?.iter().cloned());
            }
            #[cfg(not(target_os = "android"))]
            {
                server["command"] = json!(env::current_exe().map_err(|e| e.to_string())?);
            }
            #[cfg(target_os = "android")]
            {
                // On Android the app process is ART, not a standalone executable.
                server["command"] = json!("/usr/bin/python3");
                child_args[0] = json!("/opt/studio/mcp_env.py");
            }
            server["args"] = json!(child_args);
            if server["env_vars"].is_null() {
                server["env_vars"] = json!([]);
            }
            server["env_vars"]
                .as_array_mut()
                .ok_or("env_vars 应为数组")?
                .push(json!(slot));
        }
    }
    Ok(())
}

/// Call once at the very start of the host executable, before processing CLI
/// parameters or opening Tauri. No-op for normal launches.
pub fn run_mcp_child_if_requested() {
    let mut args = env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new(CHILD_SWITCH)) {
        return;
    }
    let result = (|| -> Option<i32> {
        let slot = args.next()?.into_string().ok()?;
        slot.strip_prefix(ENV_PREFIX)?.parse::<usize>().ok()?;
        let vars: BTreeMap<String, String> = serde_json::from_str(&env::var(&slot).ok()?).ok()?;
        let mut cmd = Command::new(args.next()?);
        cmd.args(args)
            .env_remove(slot)
            .envs(vars)
            .stdin(Stdio::inherit())
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit());
        #[cfg(windows)]
        crate::windows::hide(&mut cmd);
        let mut child = cmd.spawn().ok()?;
        #[cfg(windows)]
        let _job = crate::windows::Job::attach(&child);
        child.wait().ok()?.code()
    })();
    if result.is_none() {
        eprintln!("BEM Studio could not launch the configured MCP tool.");
    }
    process::exit(result.unwrap_or(1));
}
