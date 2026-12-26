//! The guest only gets a private, validated project directory. Android owns the
//! durable document-tree grant and selects which files cross that boundary.
use super::{busy, confirm, request};
use crate::{
    err,
    store::{self, Store},
    text, Result,
};
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

fn project(root: &Path, path: &Path) -> Result<PathBuf> {
    let path = store::inside(root, path)?;
    if path.parent() != Some(root) || !path.is_dir() {
        return Err("请选择 Studio 工作区".into());
    }
    Ok(path)
}

fn registered(s: &Store) -> Result<Vec<String>> {
    let db = s.db()?;
    let mut stmt = db.prepare("SELECT path FROM workspace").map_err(err)?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(err)?;
    rows.map(|r| {
        r.map(|p| {
            Path::new(&p)
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        })
        .map_err(err)
    })
    .collect()
}

// Android can contain two distinct directories that SQLite's NOCASE key
// considers identical. Never attach one directory to the other's history.
fn open_exact(s: &Store, root: &Path, folder: PathBuf) -> Result<Value> {
    let occupied: Option<String> = s
        .db()?
        .query_row(
            "SELECT path FROM workspace WHERE path=?1",
            [folder.to_string_lossy().into_owned()],
            |row| row.get(0),
        )
        .optional()
        .map_err(err)?;
    let Some(other) = occupied.filter(|p| {
        Path::new(p) != folder.as_path()
            && store::absolute(Path::new(p)).ok().as_ref() != Some(&folder)
    }) else {
        return s.open(&folder);
    };
    let name = folder.file_name().unwrap_or_default().to_string_lossy();
    let taken = Path::new(&other)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy();
    if !confirm("这两个工作区重名了", &format!("「{name}」与已有记录「{taken}」仅大小写不同。是否给未登记的「{name}」目录添加序号后打开？原工作区和对话会保留。"))?{
        return Ok(Value::Null)
    }
    let moved = request(
        "workspace",
        json!({"mode":"deduplicate","dir":root,"project":folder,"reserved":registered(s)?}),
    )?;
    s.open(&project(root, Path::new(text(&moved, "path")))?)
}

pub fn dispatch(s: &Store, wid: &str, arg: &Value) -> Result<Value> {
    let mode = text(arg, "mode");
    if matches!(mode, "cancel" | "progress") {
        return request("workspace", json!({"mode":mode,"job":text(arg,"job")}));
    }
    if busy() && !matches!(mode, "location" | "library" | "unregistered") {
        return Err("请先结束当前创作任务再管理工作区".into());
    }
    let root = s.base.join("projects");
    fs::create_dir_all(&root).map_err(err)?;
    let root = store::absolute(&root)?;
    let mut params = json!({"mode":mode,"dir":root,"job":text(arg,"job")});
    if matches!(
        mode,
        "private" | "new" | "copy" | "connect" | "unregistered"
    ) {
        params["reserved"] = json!(registered(s)?);
    }
    let opens = match mode {
        "resume" => {
            let name = text(arg, "name");
            if name.is_empty()
                || name.contains('/')
                || matches!(name, "." | "..")
                || name.starts_with(".incoming-")
            {
                return Err("请选择已有工作区".into());
            }
            return open_exact(s, &root, project(&root, &root.join(name))?);
        }
        "private" | "new" => {
            let name = text(arg, "name").trim();
            if name.contains(['/', '\\', ':', '\0'])
                || matches!(name, "." | "..")
                || name.starts_with(".incoming-")
            {
                return Err("工程名称不能包含路径或冒号".into());
            }
            params["name"] = json!(name);
            true
        }
        "copy" => true,
        "connect" => {
            params["importFiles"] = json!(text(arg, "importFiles") != "no");
            true
        }
        "library" | "unregistered" => false,
        "location" | "bind" | "pull" | "push" | "unlink" => {
            params["project"] = json!(project(&root, &s.root(wid)?)?);
            false
        }
        _ => return Err("未知的工作区操作".into()),
    };
    let mut result = request("workspace", params)?;
    if opens && !result.is_null() {
        let path = project(&root, Path::new(text(&result, "path")))?;
        let opened = open_exact(s, &root, path)?;
        if opened.is_null() {
            return Ok(Value::Null);
        }
        result["id"] = opened["id"].clone();
        result["path"] = opened["path"].clone();
    }
    Ok(result)
}
