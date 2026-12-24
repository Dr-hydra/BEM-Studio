use crate::{err, store::Store, text, Result};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    env, fs,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
};
use studio_engine::EngineConfig;

pub const TITLES: [(&str, &str); 10] = [
    ("codex", "Codex App Server"),
    ("bem", "BEM Tools"),
    ("python", "Python"),
    ("uv", "uv"),
    ("blender", "Blender"),
    ("node", "Node.js"),
    ("git", "Git"),
    ("animestudio", "AnimeStudio"),
    ("vfs", "VFS 工具目录"),
    ("preview", "原生预览资源"),
];

fn on_path(name: &str) -> Option<PathBuf> {
    env::split_paths(&env::var_os("PATH")?)
        .filter(|s| s.is_absolute())
        .map(|dir| dir.join(name))
        .find(|p| p.is_file() && !p.to_string_lossy().contains("\\WindowsApps\\python"))
}

pub fn blenders() -> Vec<PathBuf> {
    use winreg::{
        enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
        RegKey,
    };
    let mut found = vec![];
    let mut steam = vec![];
    for pf in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
        .iter()
        .filter_map(env::var_os)
        .map(PathBuf::from)
    {
        for base in [
            pf.join("Blender Foundation"),
            pf.join("Programs/Blender Foundation"),
        ] {
            if let Ok(items) = fs::read_dir(base) {
                found.extend(items.flatten().map(|e| e.path().join("blender.exe")));
            }
        }
        steam.push(pf.join("Steam"));
    }
    for (key, sub, value) in [
        (HKEY_CURRENT_USER, r"Software\Valve\Steam", "SteamPath"),
        (
            HKEY_LOCAL_MACHINE,
            r"SOFTWARE\WOW6432Node\Valve\Steam",
            "InstallPath",
        ),
    ] {
        if let Ok(k) = RegKey::predef(key).open_subkey(sub) {
            if let Ok(s) = k.get_value::<String, _>(value) {
                steam.push(s.into())
            }
        }
    }
    for lib in steam.clone() {
        if let Ok(s) = fs::read_to_string(lib.join("steamapps/libraryfolders.vdf")) {
            for line in s.lines() {
                let parts: Vec<_> = line.split('"').collect();
                if parts.get(1) == Some(&"path") && parts.len() >= 4 {
                    steam.push(PathBuf::from(parts[3].replace("\\\\", "\\")));
                }
            }
        }
    }
    for root in steam {
        found.push(root.join(r"steamapps\common\Blender\blender.exe"));
    }
    if let Some(p) = on_path("blender.exe") {
        found.push(p)
    }
    found.retain(|p| p.is_absolute() && p.is_file());
    found.sort();
    found.dedup();
    found.reverse();
    found
}

pub type Paths = BTreeMap<String, PathBuf>;
pub fn detect(s: &Store, settings: &Value) -> Paths {
    let mut paths = Paths::new();
    for (k, _) in TITLES {
        let location = text(&settings["overrides"], k);
        if !location.is_empty() {
            let p = PathBuf::from(location);
            if p.is_absolute()
                && if matches!(k, "vfs" | "preview") {
                    p.is_dir()
                } else {
                    p.is_file()
                }
            {
                paths.insert(k.into(), p);
            }
            continue;
        }
        let bundled = |path: &str| {
            let p = s.resources.join(path);
            p.is_file().then_some(p)
        };
        let path = match k {
            "codex" => bundled("codex/bin/codex.exe").or_else(EngineConfig::discover),
            "python" => bundled("python/python.exe").or_else(|| on_path("python.exe")),
            "uv" => bundled("uv/uv.exe").or_else(|| on_path("uv.exe")),
            "node" => on_path("node.exe"),
            "git" => on_path("git.exe"),
            "bem" => studio_bem::locate(None, Some(&s.resources)),
            "blender" => blenders().into_iter().next(),
            "preview" => env::var_os("BEM_PREVIEW_RESOURCES")
                .map(PathBuf::from)
                .filter(|p| p.is_dir()),
            _ => None,
        };
        if let Some(p) = path {
            paths.insert(k.into(), p);
        }
    }
    paths
}
pub fn list(s: &Store, settings: &Value) -> Value {
    let found = detect(s, settings);
    let mut items = Vec::new();
    for (k, title) in TITLES {
        let path = found.get(k);
        let ready = path.is_some();
        let status = if let Some(p) = path {
            if p.starts_with(&s.resources) {
                "已内置"
            } else {
                "已找到"
            }
        } else if !text(&settings["overrides"], k).is_empty() {
            "路径失效"
        } else if matches!(k, "preview" | "vfs" | "animestudio") {
            "待配置"
        } else {
            "未检测到"
        };
        let url = match k {
            "blender" => "https://store.steampowered.com/app/365670/Blender/",
            "node" => "https://nodejs.org/zh-cn/download",
            "git" => "https://git-scm.com/downloads/win",
            "bem" => "https://github.com/Dr-hydra/Better-Endfield/releases",
            "python" => "https://www.python.org/downloads/windows/",
            "uv" => "https://docs.astral.sh/uv/getting-started/installation/",
            _ => "",
        };
        let display = path
            .map(|x| dunce::simplified(x).to_string_lossy().into_owned())
            .unwrap_or_else(|| text(&settings["overrides"], k).into());
        let mut item = json!({"id":k,"name":title,"ready":ready,"status":status,"path":display,"url":url,"selectable":true});
        if k == "blender" {
            item["choices"] = json!(blenders())
        }
        items.push(item);
    }
    json!(items)
}
pub fn choose(key: &str) -> Result<Value> {
    let (_, title) = TITLES
        .into_iter()
        .find(|(k, _)| *k == key)
        .ok_or("未知工具")?;
    let dialog = rfd::FileDialog::new().set_title(format!("选择 {title}"));
    let file = match key {
        "vfs" | "preview" => dialog.pick_folder(),
        "bem" => dialog.add_filter("BEM CLI", &["exe", "py"]).pick_file(),
        _ => dialog.add_filter("程序", &["exe"]).pick_file(),
    };
    Ok(json!(file))
}
pub fn launch(s: &Store, settings: &Value, k: &str, workfile: Option<&Path>) -> Result<()> {
    let paths = detect(s, settings);
    let p = paths.get(k).ok_or("尚未设置此工具")?;
    if matches!(k, "blender" | "animestudio") {
        let mut cmd = std::process::Command::new(p);
        if k == "blender" {
            cmd.arg("--disable-autoexec");
            if let Some(path) = workfile {
                if !path
                    .extension()
                    .is_some_and(|x| x.eq_ignore_ascii_case("blend"))
                {
                    return Err("请选择 .blend 文件".into());
                }
                cmd.arg(path);
            }
        }
        cmd.creation_flags(0x08000000).spawn().map_err(err)?;
        Ok(())
    } else {
        crate::files::explorer(p)
    }
}
pub fn configure(cfg: &mut EngineConfig, paths: &Paths) -> Result<()> {
    let mut search = vec![];
    for (k, var) in [
        ("bem", "BEM_CLI"),
        ("blender", "BLENDER_EXE"),
        ("blender", "BLENDER_PATH"),
        ("animestudio", "ANIMESTUDIO_EXE"),
        ("vfs", "ENDFIELD_VFS_TOOLS"),
        ("preview", "BEM_PREVIEW_RESOURCES"),
    ] {
        if let Some(path) = paths.get(k) {
            cfg.env
                .insert(var.into(), path.to_string_lossy().into_owned());
        }
    }
    for k in ["python", "uv", "git", "node", "bem"] {
        if let Some(dir) = paths.get(k).and_then(|v| v.parent()) {
            search.push(dir.to_owned());
        }
    }
    search.extend(env::split_paths(&env::var_os("PATH").unwrap_or_default()));
    cfg.env.insert(
        "PATH".into(),
        env::join_paths(search)
            .map_err(err)?
            .to_string_lossy()
            .into_owned(),
    );
    cfg.env.insert("PYTHONUTF8".into(), "1".into());
    cfg.env.insert("PYTHONDONTWRITEBYTECODE".into(), "1".into());
    Ok(())
}

pub fn blender_session(s: &Store, settings: &Value, file: Option<&Path>) -> Result<Value> {
    let backend = match text(settings, "mcp") {
        "community" => "blender-community",
        "official" => "blender-official",
        _ => return Err("请先在扩展管理中选择 Blender MCP".into()),
    };
    let paths = detect(s, settings);
    let blender = paths.get("blender").ok_or("请先指定 Blender 程序路径")?;
    let launcher = s.resources.join(backend).join("session.py");
    let python = s.resources.join("python/python.exe");
    if !launcher.is_file() || !python.is_file() {
        return Err("启动组件缺失，请检查 Studio 运行环境。".into());
    }
    let mut command = std::process::Command::new(python);
    command
        .args(["-B", "-X", "utf8"])
        .arg(launcher)
        .arg("--blender")
        .arg(blender);
    if let Some(path) = file {
        if !path
            .extension()
            .is_some_and(|x| x.eq_ignore_ascii_case("blend"))
        {
            return Err("请选择 .blend 文件".into());
        }
        command.arg("--blend").arg(path);
    }
    if backend == "blender-official" {
        let consent = rfd::MessageDialog::new()
            .set_title("仅允许这次 Blender 会话联网？")
            .set_description("Blender Lab 官方插件要求开启联网权限，即使只连接本机。\n\n确定后，此次独立 Blender 进程可访问互联网。插件只监听 127.0.0.1，不会修改日常 Blender 的偏好设置。\n\n取消将不启动本次会话。若要保持离线，可在扩展管理中选择社区版。")
            .set_buttons(rfd::MessageButtons::OkCancel)
            .show();
        if consent != rfd::MessageDialogResult::Ok {
            return Ok(json!("已取消启动官方 Blender 会话。"));
        }
        command.arg("--allow-online");
    }
    let out = command.creation_flags(0x08000000).output().map_err(err)?;
    let info: Value =
        serde_json::from_slice(&out.stdout).map_err(|_| "无法读取 Blender 会话的启动结果")?;
    if !out.status.success() || info["ok"] != true {
        return Err(text(&info, "message").into());
    }
    Ok(info["message"].clone())
}
