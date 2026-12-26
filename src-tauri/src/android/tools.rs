use crate::{android, store::Store, text, Result};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};
use studio_engine::EngineConfig;

pub type Paths = BTreeMap<String, PathBuf>;

pub fn detect(s: &Store, settings: &Value) -> Paths {
    let mut paths = Paths::new();
    if let Ok(dir) = android::prepare(s) {
        paths.insert("codex".into(), dir.join("libstudio_codex.so"));
        paths.insert("python".into(), "/usr/bin/python3".into());
        paths.insert("blender".into(), s.resources.join("blender-community"));
        paths.insert("bem".into(), s.resources.join("bem-tools/bem_tool.py"));
    }
    let preview = PathBuf::from(text(&settings["overrides"], "preview"));
    if preview.is_absolute() && preview.is_dir() {
        if let Ok(p) = crate::store::inside(&s.base.join("catalogs"), &preview) {
            paths.insert("preview".into(), p);
        }
    }
    paths
}

pub fn list(s: &Store, settings: &Value) -> Value {
    let found = detect(s, settings);
    let mut rows = vec![];
    if android::blender::backend(s).is_ok_and(|choice| choice == "headless") {
        let ready = found.contains_key("blender") && android::blender::bundled(s);
        rows.push(
            json!({"id":"blender-headless","name":"Blender","path":"5.1.2 · 后台",
            "selectable":false,"ready":ready,"status":if ready {"已内置"} else {"缺少组件"}}),
        );
    }
    for (key, title, label) in [
        (
            "codex",
            "Codex App Server",
            if cfg!(target_arch = "x86_64") {
                "0.171.0 · x86_64"
            } else {
                "0.171.0 · ARM64"
            },
        ),
        ("python", "Python", "3.14 · Linux"),
        ("bem", "BEM Tools", "Android CLI"),
        ("preview", "原生预览资源", ""),
    ] {
        let ready = found.contains_key(key);
        let display = if key == "preview" {
            text(&settings["overrides"], "preview")
        } else {
            label
        };
        rows.push(json!({"id":key,"name":title,"path":display,"selectable":key=="preview","warning":if key=="codex" {android::abi_warning()} else {None},
            "ready":ready,"status":if !ready {"待配置"}else if key=="preview" {"已导入"} else {"已内置"}}));
    }
    Value::Array(rows)
}

pub fn configure(cfg: &mut EngineConfig, paths: &Paths) -> Result<()> {
    cfg.env.insert("PATH".into(), "/usr/bin:/bin".into());
    if let Some(path) = paths.get("preview") {
        cfg.env
            .insert("BEM_PREVIEW_RESOURCES".into(), path.display().to_string());
    }
    Ok(())
}

pub fn choose(s: &Store, key: &str) -> Result<Value> {
    if key != "preview" {
        return Err("此组件随安卓安装包更新".into());
    }
    Ok(json!(android::market_folder(s)?))
}

pub fn launch(_s: &Store, _settings: &Value, tool: &str, path: Option<&Path>) -> Result<()> {
    if tool != "blender" {
        return Err("请在当前工程内调用此工具".into());
    }
    match path {
        Some(p) => android::request("openBlend", json!({"path":p}))?,
        None => android::request("launchBlender", json!({}))?,
    };
    Ok(())
}

pub fn blender_session(s: &Store, settings: &Value, path: Option<&Path>) -> Result<Value> {
    launch(s, settings, "blender", path)?;
    Ok(json!(
        "已打开 Blender，请在 Studio 面板开启连接。返回后可使用「读取场景」。"
    ))
}
