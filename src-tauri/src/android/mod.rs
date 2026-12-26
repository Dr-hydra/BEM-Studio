//! Android-only host services. The WebView can only name Studio operations.
//! Never forward arbitrary method names, terminal input or native paths to Kotlin.
use crate::{
    agent::Runner,
    err,
    store::{self, Store},
    text, Result,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use studio_engine::{AndroidRuntime, EngineConfig};
use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    Wry,
};

static BRIDGE: Mutex<Option<PluginHandle<Wry>>> = Mutex::new(None);
pub mod blender;
pub mod preview;
pub mod workspace;
static LIBRARIES: OnceLock<PathBuf> = OnceLock::new();
static PREFERRED_ABI: OnceLock<String> = OnceLock::new();
static TRANSLATION_OK: OnceLock<()> = OnceLock::new();
static INSTALL: Mutex<()> = Mutex::new(());
// An idle agent and a manual file action must not edit two in-memory
// versions of the same .blend at once.
enum Job {
    Turn(String),
    Scene,
}
static JOB: Mutex<Option<Job>> = Mutex::new(None);

pub fn plugin() -> TauriPlugin<Wry> {
    Builder::new("studio-android")
        .setup(|_, api| {
            let handle =
                api.register_android_plugin("studio.betterendfield.bem", "StudioPlugin")?;
            *BRIDGE.lock().unwrap_or_else(|e| e.into_inner()) = Some(handle);
            Ok(())
        })
        .build()
}

pub fn request(op: &str, mut args: Value) -> Result<Value> {
    args["op"] = json!(op);
    let bridge = BRIDGE
        .lock()
        .map_err(err)?
        .as_ref()
        .cloned()
        .ok_or("Android 宿主尚未连接")?;
    bridge.run_mobile_plugin("perform", args).map_err(err)
}

pub fn protect(bytes: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    let out = request(
        "vault",
        json!({"value":STANDARD.encode(bytes),"seal":encrypt}),
    )?;
    STANDARD
        .decode(out.as_str().ok_or("设备密钥返回格式无效")?)
        .map_err(err)
}

pub fn confirm(title: &str, body: &str) -> Result<bool> {
    Ok(request("confirm", json!({"title":title,"text":body}))? == true)
}

pub fn prepare(s: &Store) -> Result<&'static Path> {
    if let Some(libs) = LIBRARIES.get() {
        return Ok(libs);
    }
    let _lock = INSTALL.lock().map_err(err)?;
    if let Some(libs) = LIBRARIES.get() {
        return Ok(libs);
    }
    let value = request("prepare", json!({"base":s.base}))?;
    let path = PathBuf::from(
        value["libraries"]
            .as_str()
            .ok_or("Android 未返回工具目录")?,
    );
    if !path.join("libstudio_codex.so").is_file() || !path.join("libstudio_loader.so").is_file() {
        return Err(format!(
            "当前 APK 缺少适合 {} 的本机引擎",
            std::env::consts::ARCH
        ));
    }
    let _ = PREFERRED_ABI.set(text(&value, "preferredAbi").to_owned());
    let _ = LIBRARIES.set(path);
    Ok(LIBRARIES.get().unwrap())
}

pub fn abi_warning() -> Option<&'static str> {
    match (std::env::consts::ARCH,PREFERRED_ABI.get()?.as_str()) {
        ("aarch64","x86_64")=>Some("此设备优先使用 x86_64，当前是 ARM64 包。建议覆盖安装 x86_64 版，避免本机工具在转译时卡住。"),
        ("x86_64","arm64-v8a")=>Some("此设备优先使用 ARM64，当前是 x86_64 包。建议覆盖安装 ARM64 版。"),
        _=>None
    }
}

fn runtime(s: &Store) -> Result<AndroidRuntime> {
    let libraries = prepare(s)?.to_owned();
    let _ = request("network", json!({"base":s.base}));
    let runtime = AndroidRuntime {
        libraries,
        resources: s.resources.clone(),
        home: s.home.clone(),
        extensions: s.base.join("extensions"),
        preview: None,
    };
    // A native bridge can load the GUI while the guest tracer stalls.
    // Only test translated installs, never prevent opening/exporting projects.
    if let Some(hint) = abi_warning().filter(|_| TRANSLATION_OK.get().is_none()) {
        let mut child = runtime
            .command(&s.home, "/bin/true")?
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("{hint} 工具启动失败。{e}"))?;
        let start = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => {
                    let _ = TRANSLATION_OK.set(());
                    break;
                }
                Ok(None) if start.elapsed() < Duration::from_secs(5) => {
                    std::thread::sleep(Duration::from_millis(50))
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("本机工具未能在转译环境下启动。{hint}"));
                }
            }
        }
    }
    Ok(runtime)
}

fn selected(folder: &Path, multiple: bool) -> Result<Vec<PathBuf>> {
    fs::create_dir_all(folder).map_err(err)?;
    let value = request("select", json!({"dir":folder,"multiple":multiple}))?;
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|p| store::inside(folder, Path::new(p)))
        .collect()
}

pub fn pick_files(s: &Store, wid: &str) -> Result<Vec<PathBuf>> {
    let root = s.root(wid)?;
    let assets = root.join("素材");
    if !assets.exists() {
        fs::create_dir(&assets).map_err(err)?
    }
    selected(&store::inside(&root, &assets)?, true)
}

pub fn market_folder(s: &Store) -> Result<Option<PathBuf>> {
    let base = s.base.join("catalogs");
    let v = request("folder", json!({"dir":base}))?;
    v.as_str()
        .map(|p| store::inside(&base, Path::new(p)))
        .transpose()
}

pub fn pick_skill(folder: &Path) -> Result<Option<PathBuf>> {
    Ok(selected(folder, false)?.into_iter().next())
}

fn save(file: &Path, name: &str) -> Result<Value> {
    request("save", json!({"path":file,"name":name}))
}

pub fn explorer(path: &Path) -> Result<()> {
    let mut name = path
        .file_name()
        .ok_or("未选择文件")?
        .to_string_lossy()
        .into_owned();
    if path.is_dir() {
        name.push_str(".zip")
    }
    save(path, &name)?;
    Ok(())
}

pub fn prompts(op: &str, value: &Value) -> Result<Value> {
    let tmp = tempfile::tempdir_in(prepare_base()?).map_err(err)?;
    if op == "import" {
        let Some(file) = selected(tmp.path(), false)?.into_iter().next() else {
            return Ok(Value::Null);
        };
        let v: Value = serde_json::from_str(
            fs::read_to_string(file)
                .map_err(err)?
                .trim_start_matches('\u{feff}'),
        )
        .map_err(err)?;
        if ["core", "auto", "global", "collaborate", "plan"]
            .iter()
            .any(|k| !v[*k].is_string())
        {
            return Err("提示词预设缺少必要字段".into());
        }
        return Ok(v);
    }
    let path = tmp.path().join("prompts.json");
    fs::write(&path, serde_json::to_vec_pretty(value).map_err(err)?).map_err(err)?;
    save(&path, "BEM Studio 提示词.json")
}

fn prepare_base() -> Result<PathBuf> {
    let value = request("cache", json!({}))?;
    Ok(PathBuf::from(value.as_str().ok_or("找不到应用缓存")?))
}

pub fn prepare_engine(
    s: &Store,
    cfg: &mut EngineConfig,
    dir: &Path,
    plan: bool,
    full: bool,
) -> Result<()> {
    let mut env = runtime(s)?;
    if let Some(path) = cfg.env.get("BEM_PREVIEW_RESOURCES") {
        env.preview = Some(store::inside(&s.base.join("catalogs"), Path::new(path))?);
    }
    cfg.android = Some(env);
    cfg.env
        .insert("BEM_WORKSPACE".into(), dir.to_string_lossy().into_owned());
    cfg.config["features"]["shell_tool"] = json!(!plan && full);
    // Keep the native permission policy in agent.rs. The stock Linux command
    // sandbox cannot be assumed to work on Android. Explicit, narrow MCP tools
    // remain usable without automatically elevating the whole conversation.
    if plan || !full {
        cfg.config["features"]["unified_exec"] = json!(false);
    }
    Ok(())
}

pub fn check_package(s: &Store, dir: &Path, file: &Path, verb: &str) -> Result<Value> {
    let file = store::inside(dir, file)?;
    let mut cmd = runtime(s)?.command(dir, "/usr/bin/python3")?;
    cmd.args(["-B", "-E", "/opt/bem/bem_tool.py"]);
    studio_bem::run_prepared(cmd, &file, verb)
}

pub fn instructions(s: &Store, settings: &Value) -> Result<String> {
    let base=concat!(
        "当前是 Android 64 位本机工作区。通过 studio_project 的工程读写及 bem_tools 处理文件，命令参数用数组传递。先查阅随包 Skill。",
        "仅完全访问允许通用 shell，可调用 python3 -B /opt/bem/bem_tool.py。沙箱失败不能视为同意升级权限。",
    );
    let desc = if settings["mode"] == "plan" {
        "本次为只读规划，不调用工程或 Blender 工具。"
    } else if settings["mcp"] == "off" {
        "用户已停用 Blender MCP，不启动 Blender。"
    } else if blender::backend(s)? == "headless" {
        if blender::bundled(s) {
            blender::instructions()
        } else {
            "当前安装包不含已选的后台 Blender，无法建模。请提示用户切换到外部插件或安装完整版本。"
        }
    } else {
        concat!(
            "Blender 是另一款 Android 应用，工程路径不能直接传给 Blender。优先用 blender MCP 的 get_scene_info 核对场景与 exchange 目录。缓存的场景快照不能用作修改成功的依据。",
            "若可用，用 send_project_file 和 receive_project_file 按相对路径逐个交换模型、贴图和成果。在 Studio 插件的 Blender Python 里通过 studio_exchange 访问该目录。",
            "切后台或断开后先复查成果，不自动重放操作。")
    };
    Ok(format!("{base}\n{desc}"))
}

pub fn project_server(servers: &mut Value) {
    servers["studio_project"] = json!({
        "command":"/usr/bin/python3","args":["-B","/opt/studio/server.py","project"],
        "env_vars":["BEM_WORKSPACE"], "startup_timeout_sec":35, "tool_timeout_sec":300,
        "default_tools_approval_mode":"prompt",
        "tools":{"list_files":{"approval_mode":"auto"},"read_text":{"approval_mode":"auto"}}
    });
}

pub fn blender_server(
    s: &Store,
    cfg: &mut EngineConfig,
    servers: &mut Value,
    wid: &str,
) -> Result<()> {
    if blender::backend(s)? == "headless" {
        if blender::bundled(s) {
            servers["blender"] = blender::server(wid);
        }
        return Ok(());
    }
    let secret = s.secret("android/blender")?.unwrap_or(Value::Null);
    let token = text(&secret, "token");
    if !token.is_empty() {
        cfg.mcp_env.insert(
            "blender".into(),
            [("BEM_BLENDER_TOKEN".into(), token.into())].into(),
        );
    }
    servers["blender"] = json!({
        "command":"/usr/bin/python3","args":["-B","/opt/studio/server.py","blender"],
        "env":{"BEM_PROJECT_ID":wid},"env_vars":["BEM_WORKSPACE"],"startup_timeout_sec":35, "tool_timeout_sec":300,
        "default_tools_approval_mode":"prompt",
        "tools":{"get_scene_info":{"approval_mode":"auto"},"get_object_info":{"approval_mode":"auto"}}
    });
    Ok(())
}

pub fn busy() -> bool {
    JOB.lock().map_or(true, |job| job.is_some())
}

fn begin_job(job: Job) -> Result<Option<String>> {
    let mut active = JOB.lock().map_err(err)?;
    if active.is_some() {
        return Err("当前正在处理创作任务，请稍后再试".into());
    }
    *active = Some(job);
    // A device may refuse to register a foreground service. Keep the
    // current operation available and tell the user to keep Studio open.
    Ok(request("work", json!({"active":true})).err())
}

pub fn begin_turn(tid: &str) -> Result<Option<String>> {
    begin_job(Job::Turn(tid.into()))
}

pub fn finish_turn(tid: &str) {
    finish_job(|job| matches!(job, Job::Turn(t) if tid.is_empty() || t == tid))
}

fn finish_job(done: impl FnOnce(&Job) -> bool) {
    if let Ok(mut active) = JOB.lock() {
        if active.as_ref().is_some_and(done) {
            *active = None;
            let _ = request("work", json!({"active":false}));
        }
    }
}

struct SceneJob;
impl Drop for SceneJob {
    fn drop(&mut self) {
        finish_job(|job| matches!(job, Job::Scene))
    }
}

pub fn probe(s: &Store) -> Result<Value> {
    let secret = s.secret("android/blender")?.unwrap_or(Value::Null);
    let mut socket = TcpStream::connect_timeout(
        &SocketAddr::from(([127, 0, 0, 1], 9876)),
        Duration::from_secs(2),
    )
    .map_err(|_| "本机 9876 端口未连接，请先在 Blender 里开启插件")?;
    let timeout = Some(Duration::from_secs(6));
    socket.set_read_timeout(timeout).map_err(err)?;
    socket.set_write_timeout(timeout).map_err(err)?;
    let mut query = json!({"type":"get_scene_info","params":{}});
    if let Some(token) = secret["token"].as_str() {
        query["token"] = json!(token);
    }
    writeln!(socket, "{query}").map_err(err)?;
    let mut bytes = Vec::new();
    let mut buf = [0u8; 8192];
    while bytes.len() < 2 * 1024 * 1024 {
        let count = socket
            .read(&mut buf)
            .map_err(|_| "插件端口已连接，Blender 暂未响应。可短暂切回 Blender 唤醒插件，或使用内置后台模式处理工作区副本。")?;
        if count == 0 {
            break;
        }
        bytes.extend_from_slice(&buf[..count]);
        if let Ok(reply) = serde_json::from_slice::<Value>(&bytes) {
            let scene = &reply["result"];
            if reply["status"] == "success"
                && scene["name"].is_string()
                && scene["object_count"].is_number()
            {
                return Ok(
                    json!({"name":scene["name"],"objects":scene["object_count"],"python":scene["python_enabled"]==true,"studio":reply["bridge"]=="bem-studio",
                      "cached":scene["cached"]==true,"sceneAge":scene["scene_age_ms"], "threadAge":scene["main_thread_age_ms"],"protocol":scene["protocol"]}),
                );
            }
            if reply["code"] == "pairing" {
                return Err("已连接，请检查 Blender 面板上的配对码".into());
            }
            if matches!(
                reply["code"].as_str(),
                Some("blender_busy" | "main_unavailable")
            ) {
                return Err(
                    "插件已连接，Blender 正在处理其他任务或已被系统暂停。此次请求尚未执行。".into(),
                );
            }
            break;
        }
    }
    Err("端口已连接，但没有收到兼容的场景数据".into())
}

pub fn dispatch(s: &Store, runner: &Runner, wid: &str, arg: &Value) -> Result<Value> {
    match text(arg, "action") {
        "workspace" => workspace::dispatch(s, wid, arg),
        "status" => {
            let status = prepare(s);
            Ok(
                json!({"runtime":status.as_ref().is_ok(),"error":status.err(),"blender": request("hasBlender",json!({})).unwrap_or(Value::Bool(false)),
                "headless":blender::bundled(s),"backend":blender::backend(s)?,"arch":std::env::consts::ARCH,"abiWarning":abi_warning(),
                "paired":s.secret("android/blender")?.is_some_and(|v|!text(&v,"token").is_empty())}),
            )
        }
        "blenderBackend" => blender::select(s, runner, text(arg, "backend")),
        "pair" => {
            if busy() {
                return Err("请等待当前创作任务结束后再修改配对".into());
            }
            let token = text(arg, "token").trim();
            if !token.is_empty()
                && !(token.len() == 16 && token.bytes().all(|v| v.is_ascii_hexdigit()))
            {
                return Err("请输入 Blender 面板显示的 16 位配对码".into());
            }
            runner.stop();
            s.seal(
                "android/blender",
                &json!({"token":token.to_ascii_lowercase()}),
            )?;
            // Clearing a token also opts into the external community protocol.
            // Do not switch scene owners when the legacy pairing disappears.
            blender::select(s, runner, "external")
        }
        "scene" if blender::backend(s)? == "external" => probe(s),
        "scene" | "sceneOpen" | "sceneCopy" | "sceneThumbnail" => {
            blender::action(s, runner, wid, arg)
        }
        "addon" => save(
            &s.resources.join("blender-community/bem_studio.py"),
            "bem_studio.py",
        ),
        action @ ("share" | "installBem") => {
            let p = store::inside(&s.root(wid)?, Path::new(text(arg, "path")))?;
            if !p.is_file() {
                return Err("请选择一个文件".into());
            }
            request(action, json!({"path":p}))
        }
        "notices" => save(&s.resources.join("licenses"), "BEM-Studio-licenses.zip"),
        "notifications" => request("notifications", json!({})),
        "background" => request("background", json!({})),
        _ => Err("不支持的安卓操作".into()),
    }
}
