mod agent;
#[cfg(target_os = "android")]
mod android;
mod auth;
mod distribution;
mod extensions;
mod files;
mod market;
mod provider;
mod store;
#[cfg(windows)]
mod tools;
#[cfg(target_os = "android")]
#[path = "android/tools.rs"]
mod tools;

use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use store::Store;
use tauri::{AppHandle, Emitter, Manager};

type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}

struct Studio {
    store: Store,
    runner: agent::Runner,
    dropped: Mutex<HashSet<PathBuf>>,
}
fn resolve_package(store: &Store, path: &str) -> Result<PathBuf> {
    let file = store::absolute(Path::new(path))?;
    if !file.is_file()
        || !matches!(
            file.extension()
                .unwrap_or_default()
                .to_string_lossy()
                .to_ascii_lowercase()
                .as_str(),
            "bem" | "zip"
        )
    {
        return Err("请选择 .bem 或单模型 ZIP".into());
    }
    let db = store.db()?;
    let mut st = db
        .prepare("SELECT path FROM workspace WHERE recent>0")
        .map_err(err)?;
    let rows = st.query_map([], |r| r.get::<_, String>(0)).map_err(err)?;
    if rows.flatten().any(|dir| file.starts_with(dir)) {
        Ok(file)
    } else {
        Err("模型文件必须位于已打开的工作区中".into())
    }
}

fn dispatch(
    app: &AppHandle,
    studio: &Studio,
    op: &str,
    wid: &str,
    tid: &str,
    arg: Value,
) -> Result<Value> {
    let s = &studio.store;
    #[cfg(target_os = "android")]
    if op == "init" {
        // A damaged tool installation must not lock out projects or previews.
        let _ = android::prepare(s);
    }
    let path = text(&arg, "path");
    let tool = text(&arg, "id");
    match op {
        "about" => distribution::about(text(&arg, "op")),
        "init" => Ok(
            json!({"settings":s.settings()?,"workspaces":s.workspaces()?,"account":auth::account(s).unwrap_or(json!({"loggedIn":false,"label":"需重新登录"}))}),
        ),
        "settings" => {
            s.save_settings(&arg)?;
            Ok(Value::Null)
        }
        "workspaces" => s.workspaces(),
        #[cfg(windows)]
        "open" => files::pick_root(s, arg["create"] == true),
        "touch" | "forget" | "create" | "read" | "save" | "archive" | "archived" | "restore"
        | "rename" => s.history(op, wid, tid, arg),
        "memory" => s.memory(wid, None),
        "memorySave" => s.memory(wid, Some(&arg)),
        "memoryReveal" => {
            #[cfg(windows)]
            files::explorer(&s.home)?;
            #[cfg(target_os = "android")]
            {
                let path = ["memories_v2", "memories"]
                    .map(|v| s.home.join(v))
                    .into_iter()
                    .find(|p| p.is_dir())
                    .ok_or("还没有可导出的本机经验")?;
                files::explorer(&path)?;
            }
            Ok(Value::Null)
        }
        "agent" => {
            let app = app.clone();
            let emit: agent::Emit = Arc::new(move |payload| {
                let _ = app.emit("studio-event", payload);
            });
            #[cfg(target_os = "android")]
            let starting = arg["action"] == "start";
            #[cfg(target_os = "android")]
            if starting {
                if let Some(e) = android::begin_turn(tid)? {
                    emit(
                        json!({"thread":tid,"event":{"method":"studio/permissionNotice","params":{"message":format!("无法注册后台任务，操作时请保持 Studio 在前台。{e}")}}}),
                    );
                }
            }
            let result = agent::execute(
                s,
                &studio.runner,
                &emit,
                text(&arg, "action"),
                wid,
                tid,
                &arg,
            );
            #[cfg(target_os = "android")]
            if starting && result.is_err() {
                android::finish_turn(tid);
            }
            result
        }
        "resetEngine" => {
            studio.runner.stop();
            Ok(Value::Null)
        }
        "account" => auth::account(s),
        "cancelLogin" => {
            auth::cancel();
            Ok(Value::Null)
        }
        "login" => {
            studio.runner.stop();
            auth::login(s, arg["other"] == true)
        }
        "logout" => {
            studio.runner.stop();
            auth::logout(s)
        }
        "accountModels" => auth::models(s),
        "provider" => {
            let action = text(&arg, "action");
            if matches!(action, "save" | "delete") {
                studio.runner.stop();
            }
            s.provider(action, &arg["profile"], &arg["secret"])
        }
        "tools" => Ok(tools::list(s, &s.settings()?)),
        #[cfg(windows)]
        "selectTool" => tools::choose(tool),
        #[cfg(target_os = "android")]
        "selectTool" => tools::choose(s, tool),
        "openTool" => {
            let settings = s.settings()?;
            if tool == "blender-session" {
                let file = if !path.is_empty() {
                    Some(store::inside(&s.root(wid)?, Path::new(path))?)
                } else {
                    None
                };
                return tools::blender_session(s, &settings, file.as_deref());
            } else if tool == "blender-addon" {
                #[cfg(target_os = "android")]
                return android::dispatch(s, &studio.runner, wid, &json!({"action":"addon"}))
                    .map(|_| Value::Null);
                #[cfg(windows)]
                {
                    let base = s
                        .resources
                        .join(if settings["mcp"] == "official" {
                            "blender-official"
                        } else {
                            "blender-community"
                        })
                        .join("addon");
                    files::explorer(&base)?;
                }
            } else {
                let file = if !path.is_empty() {
                    Some(store::inside(&s.root(wid)?, Path::new(path))?)
                } else {
                    None
                };
                tools::launch(s, &settings, tool, file.as_deref())?;
            }
            Ok(Value::Null)
        }
        "extensions" => extensions::list(s, wid, &s.settings()?),
        "market" | "marketAdd" | "marketRefresh" | "marketRemove" | "marketInstall" => {
            market::dispatch(s, wid, op, &arg)
        }
        "marketLocal" => market::dispatch(s, wid, "marketAdd", &json!({"source":""})),
        "extImport" => extensions::import(
            s,
            if arg["scope"] == "workspace" { wid } else { "" },
            text(&arg, "kind"),
            text(&arg, "config"),
        ),
        "extRemove" => {
            extensions::remove(s, tool)?;
            Ok(Value::Null)
        }
        "exportPrompts" => files::prompts("export", &arg),
        "importPrompts" => files::prompts("import", &arg),
        "browse" | "stat" | "mark" | "fileRead" => {
            files::directories(s, if op == "fileRead" { "read" } else { op }, wid, path)
        }
        "attach" => {
            let paths = if let Some(array) = arg["paths"].as_array() {
                let mut list = array
                    .iter()
                    .filter_map(Value::as_str)
                    .map(PathBuf::from)
                    .collect::<Vec<_>>();
                let root = s.root(wid)?;
                let mut dropped = studio.dropped.lock().map_err(err)?;
                for file in &mut list {
                    *file = if dropped.remove(file) {
                        store::absolute(file)?
                    } else {
                        store::inside(&root, file)?
                    };
                }
                list
            } else if arg["image"].is_string() {
                vec![]
            } else {
                files::pick_files(s, wid)?
            };
            files::attachments(
                s,
                wid,
                paths,
                arg["image"].as_str(),
                arg["source"] == "preview",
            )
        }
        "reveal" => {
            let dest = Path::new(path);
            let mut allowed = s
                .root(wid)
                .ok()
                .and_then(|root| store::inside(&root, dest).ok());
            if allowed.is_none() {
                let settings = s.settings()?;
                let extras = extensions::list(s, wid, &settings)?;
                if extras
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|it| text(it, "path") == path && !path.is_empty())
                {
                    allowed = Some(dest.to_owned());
                }
            }
            files::explorer(&allowed.ok_or("该文件不在当前工作区")?)?;
            Ok(Value::Null)
        }
        "external" => {
            files::external(text(&arg, "url"), false)?;
            Ok(Value::Null)
        }
        "inspect" | "validate" => {
            let file = resolve_package(s, path)?;
            #[cfg(target_os = "android")]
            {
                crate::android::check_package(s, &s.root(wid)?, &file, op)
            }
            #[cfg(windows)]
            {
                let paths = tools::detect(s, &s.settings()?);
                let cli = paths
                    .get("bem")
                    .ok_or("运行环境中未找到 BEM Tools，请选择转换器路径")?;
                if op == "inspect" {
                    studio_bem::inspect(cli, &file)
                } else {
                    studio_bem::validate(cli, &file)
                }
            }
        }
        #[cfg(target_os = "android")]
        "mobile" => android::dispatch(s, &studio.runner, wid, &arg),
        _ => Err("未知操作".into()),
    }
}

#[tauri::command]
async fn studio(app: AppHandle, op: String, wid: String, tid: String, arg: Value) -> Result<Value> {
    let backend = app.state::<Arc<Studio>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || dispatch(&app, &backend, &op, &wid, &tid, arg))
        .await
        .map_err(err)?
}
#[tauri::command]
async fn bem_preview(app: AppHandle, path: String) -> Result<Value> {
    let s = app.state::<Arc<Studio>>().store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let p = resolve_package(&s, &path)?;
        let settings = s.settings()?;
        let paths = tools::detect(&s, &settings);
        let platform = if settings["previewPlatform"] == "android" {
            "android"
        } else {
            "windows"
        };
        if let Some(dir) = paths.get("preview") {
            studio_bem::preview_with_resources(&p, dir, platform)
        } else {
            studio_bem::preview(&p)
        }
    })
    .await
    .map_err(err)?
}
#[tauri::command]
async fn bem_payload(
    app: AppHandle,
    path: String,
    stamp: String,
    index: u32,
    texture: Option<u32>,
    chunk: Option<(String, i64)>,
) -> Result<tauri::ipc::Response> {
    let s = app.state::<Arc<Studio>>().store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let file = resolve_package(&s, &path)?;
        #[cfg(target_os = "android")]
        if let Some((session, offset)) = chunk {
            return android::preview::chunk(&file, &stamp, index, texture, &session, offset)
                .map(tauri::ipc::Response::new);
        }
        #[cfg(not(target_os = "android"))]
        let _ = chunk;
        studio_bem::payload(&file, &stamp, index, texture).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(err)?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    studio_engine::run_mcp_child_if_requested();
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }));
    #[cfg(target_os = "android")]
    let builder = builder.plugin(android::plugin());
    builder
        .setup(|app| {
            #[cfg(windows)]
            let mut resources = dunce::simplified(&app.path().resource_dir()?).join("runtime");
            #[cfg(windows)]
            if cfg!(debug_assertions) && !resources.is_dir() {
                resources = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .parent()
                    .unwrap()
                    .join("runtime");
            }
            let mut base = app.path().app_local_data_dir()?.join("profile");
            if cfg!(debug_assertions) {
                if let Some(dir) = std::env::var_os("BEM_STUDIO_TEST_DATA")
                    .map(PathBuf::from)
                    .filter(|p| p.is_absolute())
                {
                    base = dir
                }
            }
            #[cfg(target_os = "android")]
            let base = {
                std::fs::create_dir_all(&base)?;
                base.canonicalize()?
            };
            #[cfg(target_os = "android")]
            let resources = base.join("runtime");
            let store = Store::new(base, resources).map_err(std::io::Error::other)?;
            let shared = Arc::new(Studio {
                store,
                runner: agent::Runner::default(),
                dropped: Mutex::new(HashSet::new()),
            });
            #[cfg(target_os = "android")]
            {
                let weak = Arc::downgrade(&shared);
                std::thread::Builder::new()
                    .name("studio-idle".into())
                    .spawn(move || loop {
                        std::thread::sleep(std::time::Duration::from_secs(60));
                        let Some(studio) = weak.upgrade() else { break };
                        studio.runner.reap();
                    })?;
            }
            app.manage(shared);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let Some(studio) = window.try_state::<Arc<Studio>>() {
                match event {
                    tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                        if let Ok(mut grants) = studio.dropped.lock() {
                            *grants = paths.iter().cloned().collect();
                        }
                    }
                    tauri::WindowEvent::Destroyed => studio.runner.stop(),
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![studio, bem_preview, bem_payload])
        .run(tauri::generate_context!())
        .expect("启动 BEM Studio 失败");
}
