//! Keep the official BEM CLI as the single authority for package validation.
//! Child processes never run from a creator's work directory.
use serde_json::{json, Value};
use std::{
    env,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const CONVERTER: &str = "BetterEndfieldNext.BemConverter.exe";

fn as_cli(path: &Path) -> Option<PathBuf> {
    if path.is_dir() {
        return [
            path.join("bem-tools").join(CONVERTER),
            path.join(CONVERTER),
            path.join("tools/BemConverter").join(CONVERTER),
            path.join("tools/CustomModel/bem_tool.py"),
            path.join("bem_tool.py"),
        ]
        .into_iter()
        .find(|p| p.is_file());
    }
    let ext = path.extension()?.to_str()?;
    (path.is_file() && (ext.eq_ignore_ascii_case("exe") || ext.eq_ignore_ascii_case("py")))
        .then(|| path.to_owned())
}

/// Only application configuration, trusted installation paths and a sibling
/// checkout in a development build participate in discovery. Never scan a project.
pub fn locate(configured: Option<&Path>, resource_dir: Option<&Path>) -> Option<PathBuf> {
    if let Some(path) = configured.filter(|p| !p.as_os_str().is_empty()) {
        return path.is_absolute().then(|| as_cli(path)).flatten();
    }
    if let Some(path) = env::var_os("BEM_CLI")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        if let Some(item) = as_cli(&path) {
            return Some(item);
        }
    }
    if let Some(item) = resource_dir.and_then(as_cli) {
        return Some(item);
    }
    if let Some(item) = env::current_exe()
        .ok()
        .and_then(|p| p.parent().and_then(as_cli))
    {
        return Some(item);
    }
    #[cfg(debug_assertions)]
    if let Some(base) = Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(3) {
        return as_cli(&base.join("Better Endfield"));
    }
    None
}

pub fn inspect(cli: &Path, path: &Path) -> Result<Value, String> {
    run(cli, path, "inspect")
}

pub fn validate(cli: &Path, path: &Path) -> Result<Value, String> {
    run(cli, path, "validate")
}

fn run(cli: &Path, path: &Path, verb: &str) -> Result<Value, String> {
    let cli = locate(Some(cli), None).ok_or("未找到 BEM Tools，请检查转换器路径")?;
    let path = path
        .canonicalize()
        .map_err(|e| format!("找不到文件：{e}"))?;
    let mut cmd = if cli
        .extension()
        .is_some_and(|v| v.eq_ignore_ascii_case("py"))
    {
        let mut command = Command::new(if cfg!(windows) {
            "python.exe"
        } else {
            "python3"
        });
        command.args(["-E", "-B", "-X", "utf8"]).arg(&cli);
        command
    } else {
        Command::new(&cli)
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd.current_dir(cli.parent().ok_or("无效的 BEM Tools 目录")?);
    run_prepared(cmd, &path, verb)
}

/// Used by platform launchers which supply an interpreter and the CLI path.
pub fn run_prepared(mut cmd: Command, path: &Path, verb: &str) -> Result<Value, String> {
    if !matches!(verb, "inspect" | "validate") {
        return Err("未知检查操作".into());
    }
    let mut child = cmd
        .arg(verb)
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法启动 BEM Tools：{e}"))?;

    // Drain both pipes concurrently. A malformed tool must not block the UI
    // forever or exhaust memory with arbitrarily large diagnostic output.
    fn collect(input: impl Read + Send + 'static, max: u64) -> thread::JoinHandle<Vec<u8>> {
        thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = input.take(max).read_to_end(&mut bytes);
            bytes
        })
    }
    let out = collect(child.stdout.take().unwrap(), 64 * 1024 * 1024);
    let err = collect(child.stderr.take().unwrap(), 256 * 1024);
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() < Duration::from_secs(240) => {
                thread::sleep(Duration::from_millis(20))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("BEM Tools 检查超时或进程异常，请检查工具和文件".into());
            }
        }
    };
    let bytes = out.join().map_err(|_| "无法读取转换器输出")?;
    let error_bytes = err.join().unwrap_or_default();
    let report: Value = serde_json::from_slice(&bytes).map_err(|_| {
        let last = String::from_utf8_lossy(&error_bytes);
        let detail: String = last
            .lines()
            .last()
            .unwrap_or("未返回有效的 JSON 报告")
            .chars()
            .take(320)
            .collect();
        format!("BEM Tools {verb}（{status}）：{detail}")
    })?;
    if report["command"] != verb || !report["success"].is_boolean() {
        return Err("无法识别 BEM Tools 报告，请检查转换器版本".into());
    }
    Ok(summary(
        &report,
        status.success(),
        path.metadata().map(|m| m.len()).unwrap_or(0),
    ))
}

fn summary(report: &Value, ok: bool, size: u64) -> Value {
    let m = &report["package"];
    let text = |key: &str| m[key].as_str().unwrap_or("");
    let len = |key: &str| m[key].as_array().map_or(0, Vec::len);
    let mut issues = report["issues"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|i| {
            let diagnostic = i["message"]
                .as_str()
                .or_else(|| i.as_str())
                .or_else(|| i["code"].as_str())
                .unwrap_or("未提供详情")
                .chars()
                .take(1024)
                .collect::<String>();
            // Keep the exact CLI message after the human-readable first line.
            // A ZIP or an unrelated diagnostic must not be labelled as truncated.
            if matches!(
                diagnostic.as_str(),
                "Truncated BEM header" | "Invalid BEM sizes"
            ) {
                if let Some(hint) = crate::reader::size_issue(size) {
                    return format!("{hint}\n{diagnostic}");
                }
            }
            diagnostic
        })
        .take(30)
        .collect::<Vec<_>>();
    let success = ok && report["success"] == true;
    if !success && issues.is_empty() {
        issues.push("BEM Tools 未能完成检查".to_owned());
    }
    let format = report["format_version"]
        .as_str()
        .filter(|s| !s.contains('/'))
        .or_else(|| report["format"].as_str())
        .unwrap_or("");
    let vertices = m["meshes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v["vertex_count"].as_u64())
        .fold(0u64, u64::saturating_add);
    json!({
        "command":report["command"], "success":success, "issues":issues, "renderVerified":false,
        "name":text("name"), "author":text("author"), "id":text("package_id"), "version":text("version"),
        "target":m["target"]["character_id"].as_str().or_else(||m["target"]["id"].as_str()).unwrap_or(""),
        "format":format, "toolVersion":report["tool_version"].as_str().unwrap_or(""),
        "size":size, "meshes":len("meshes"), "textures":len("textures"), "vertices":vertices,
        "options":len("option_groups")+len("appearances"), "parameters":len("parameters"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn size_hint_preserves_the_cli_diagnostics() {
        let cli =
            json!({"success":false,"issues":[{"message":"Truncated BEM header"},"other issue"]});
        let report = summary(&cli, false, 19);
        let text = report["issues"][0].as_str().unwrap();
        assert!(text.contains("19 字节") && !text.contains("GiB"));
        assert!(text.ends_with("Truncated BEM header"));
        assert_eq!(report["issues"][1], "other issue");
        let large = crate::reader::size_issue((2_u64 << 30) + 1).unwrap();
        assert!(large.contains("2 GiB") && !large.contains("文件头"));
    }
}
