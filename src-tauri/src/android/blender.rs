//! Two distinct scene owners. Never choose a different scene after a failed call.
use super::{begin_job, busy, confirm, prepare, runtime, Job, SceneJob};
use crate::{
    agent::Runner,
    store::{self, Store},
    text, Result,
};
use serde_json::{json, Value};
use std::{
    io::Read,
    path::{Component, Path},
    process::Stdio,
    thread,
    time::{Duration, Instant},
};

const MODE: &str = "android/blenderBackend";
const BIN: &str = "/usr/bin/blender-headless";

pub fn bundled(s: &Store) -> bool {
    s.resources.join("blender-headless.json").is_file()
}

pub fn backend(s: &Store) -> Result<&'static str> {
    let pref = s.pref(MODE)?;
    Ok(match pref.as_str() {
        Some("headless") => "headless",
        Some("external") => "external",
        // Preserve an external pairing on upgrade. A new installation of
        // the bundled edition should work without an app switch or a token.
        _ if bundled(s)
            && !s
                .secret("android/blender")?
                .is_some_and(|v| !text(&v, "token").is_empty()) =>
        {
            "headless"
        }
        _ => "external",
    })
}

pub fn select(s: &Store, runner: &Runner, choice: &str) -> Result<Value> {
    if busy() {
        return Err("当前任务仍在运行，请结束后再切换 Blender".into());
    }
    if choice == "headless" {
        prepare(s)?;
        if !bundled(s) {
            return Err("此安装包未包含后台 Blender，请安装带 Blender 的版本".into());
        }
    } else if choice != "external" {
        return Err("未知的 Blender 运行方式".into());
    }
    if backend(s)? != choice {
        runner.stop();
    }
    s.put(MODE, &json!(choice))?;
    Ok(Value::Null)
}

pub fn server(wid: &str) -> Value {
    json!({
        "command":"/usr/bin/python3",
        "args":["-B","/opt/studio/server.py","headless"],
        "env":{"BEM_PROJECT_ID":wid, "BEM_HEADLESS_BIN":BIN, "BEM_HEADLESS_ALLOW_PYTHON":"1"},
        "env_vars":["BEM_WORKSPACE","BEM_HEADLESS_BLENDER","BLENDER_SYSTEM_RESOURCES","BLENDER_SYSTEM_DATAFILES","BLENDER_SYSTEM_SCRIPTS","BLENDER_SYSTEM_PYTHON","BLENDER_USER_RESOURCES","PYTHONPATH","OPENBLAS_NUM_THREADS","OMP_NUM_THREADS","XDG_CACHE_HOME","PYTHONHOME","PYTHONUTF8"],
        "startup_timeout_sec":35, "tool_timeout_sec":300,
        "default_tools_approval_mode":"prompt",
        "tools":{
            "get_scene_info":{"approval_mode":"auto"},
            "get_object_info":{"approval_mode":"auto"},
            "execute_blender_code":{"approval_mode":"prompt"},
            "open_blend":{"approval_mode":"prompt"},
            "save_blend_copy":{"approval_mode":"prompt"}
        }
    })
}

pub fn instructions() -> &'static str {
    concat!(
        "已选择内置后台 Blender。场景和外部 Blender 应用相互独立，不用打开界面、配对或访问 9876 端口。",
        "插件直接使用当前工作区。先 get_scene_info，按需用 open_blend 打开工程内的相对路径。",
        "场景操作需要用户授权。阶段完成后通过 save_blend_copy 在工作区另存一个具名版本，保留初始文件。",
        "使用后台 Python 时不依赖窗口或 VIEW_3D 上下文。注意当前 .blend 的相对贴图引用。",
        "中断后先读场景和文件状态，不自动重放操作。"
    )
}

// Retain just the diagnostic tail. Blender and PRoot may log startup chatter.
fn tail(mut source: impl Read + Send + 'static, limit: usize) -> thread::JoinHandle<String> {
    thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut out = Vec::new();
        while let Ok(n) = source.read(&mut buf) {
            if n == 0 {
                break;
            }
            out.extend_from_slice(&buf[..n]);
            if out.len() > limit {
                out.drain(..out.len() - limit);
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    })
}

pub fn action(s: &Store, runner: &Runner, wid: &str, arg: &Value) -> Result<Value> {
    if wid.is_empty() {
        return Err("请先打开工作区，后台场景按工程保存".into());
    }
    let dir = s.root(wid)?;
    let env = runtime(s)?;
    if !bundled(s) {
        return Err("当前安装包不含后台 Blender".into());
    }
    if backend(s)? != "headless" {
        return Err("请在运行环境中选择内置后台 Blender".into());
    }
    let mut cmd = env.command(&dir, "/usr/bin/python3")?;
    cmd.args(["-B", "/opt/studio/server.py", "headless"]);
    let mode = text(arg, "action");
    match mode {
        "scene" => {
            cmd.arg("--probe");
        }
        "sceneThumbnail" => {
            cmd.arg("--thumbnail");
        }
        "sceneOpen" | "sceneCopy" => {
            let source = Path::new(text(arg, "path"));
            let relative = source.strip_prefix(&dir).unwrap_or(source);
            if relative
                .components()
                .any(|p| !matches!(p, Component::Normal(_)))
                || relative.starts_with(".bemstudio")
                || relative.starts_with(".git")
                || !relative
                    .extension()
                    .is_some_and(|v| v.eq_ignore_ascii_case("blend"))
            {
                return Err("请选择工程中的 .blend 文件".into());
            }
            if mode == "sceneOpen" {
                let file = store::inside(&dir, relative)?;
                if !file.is_file() {
                    return Err("找不到指定的 Blender 文件".into());
                }
                if !confirm("切换后台场景？",&format!("将打开 {} 的工作副本，替换本工程当前的后台场景。原文件保持不变。如需保留当前进度，请先取消并另存。",relative.display()))? {
                    return Ok(Value::Null);
                }
                cmd.arg("--open");
            } else {
                if dir.join(relative).exists() {
                    return Err("同名文件已存在，请换一个名称或版本号".into());
                }
                cmd.arg("--copy");
            }
            cmd.arg(relative);
        }
        _ => return Err("不支持的场景操作".into()),
    }
    // Release idle MCP processes (and the potentially large live scene).
    // The next turn reopens the latest successful checkpoint on demand.
    let warning = begin_job(Job::Scene)?;
    let _job = SceneJob;
    runner.stop();
    let mut child = cmd
        .env("BEM_PROJECT_ID", wid)
        .env("BEM_HEADLESS_BIN", BIN)
        .env("BEM_WORKSPACE", &dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法启动后台 Blender。{e}"))?;
    let reader = tail(child.stdout.take().unwrap(), 2 * 1024 * 1024);
    let diag = tail(child.stderr.take().unwrap(), 32 * 1024);
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if start.elapsed() < Duration::from_secs(300) => {
                thread::sleep(Duration::from_millis(80))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("后台 Blender 超时或已中断，请检查工程文件后再操作".into());
            }
        }
    };
    let body = reader.join().map_err(|_| "无法读取场景信息")?;
    let diagnostics = diag.join().unwrap_or_default();
    if let Some(data) = body
        .lines()
        .rev()
        .find_map(|l| serde_json::from_str::<Value>(l).ok())
    {
        if status.success()
            && data["ok"] == true
            && data["name"].is_string()
            && data["object_count"].is_number()
        {
            if (mode == "sceneCopy" && !data["copy"]["path"].is_string())
                || (mode == "sceneThumbnail" && !data["thumbnail"].is_string())
            {
                return Err("未收到有效的 Blender 输出，请检查工程目录".into());
            }
            return Ok(
                json!({"backend":"headless","studio":true,"name":data["name"],"version":data["version"],
                "objects":data["object_count"],"checkpoint":data["checkpoint"],"file":data["file"],
                "source":data["source"],"saved":data["saved"],"warning":data["warning"],"copy":data["copy"],
                "thumbnail":data["thumbnail"],"renderer":data["renderer"],"backgroundWarning":warning}),
            );
        }
        if let Some(msg) = data["error"].as_str() {
            return Err(msg.chars().take(512).collect());
        }
    }
    let last = diagnostics
        .lines()
        .rev()
        .find(|l| !l.is_empty())
        .unwrap_or("未返回场景信息");
    Err(format!(
        "后台 Blender 操作未完成 ({status})。{}",
        last.chars().take(320).collect::<String>()
    ))
}
