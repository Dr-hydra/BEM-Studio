#[cfg(target_os = "android")]
pub use crate::android::{explorer, pick_files, prompts};
use crate::{
    err,
    store::{absolute, id, inside, Store},
    text, Result,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::params;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
#[cfg(windows)]
use std::{os::windows::process::CommandExt, process::Command};

fn entry(p: &Path, marks: &HashSet<String>) -> Result<Value> {
    let m = fs::metadata(p).map_err(err)?;
    let s = p.to_string_lossy();
    let time = m
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |x| x.as_millis() as u64);
    Ok(
        json!({"name":p.file_name().unwrap_or_default().to_string_lossy(),"path":s,"size":m.len(),"modified":time,"dir":m.is_dir(),"marked":marks.contains(s.as_ref())}),
    )
}
pub fn directories(s: &Store, op: &str, wid: &str, raw: &str) -> Result<Value> {
    let root = s.root(wid)?;
    let p = inside(&root, Path::new(raw))?;
    let db = s.db()?;
    let mut query = db
        .prepare("SELECT path FROM marks WHERE workspace=?")
        .map_err(err)?;
    let marks = query
        .query_map([wid], |r| r.get::<_, String>(0))
        .map_err(err)?
        .collect::<std::result::Result<HashSet<_>, _>>()
        .map_err(err)?;
    drop(query);
    if op == "mark" {
        let name = p.to_string_lossy();
        if marks.contains(name.as_ref()) {
            db.execute(
                "DELETE FROM marks WHERE workspace=? AND path=?",
                params![wid, name],
            )
            .map_err(err)?;
        } else {
            db.execute(
                "INSERT OR IGNORE INTO marks VALUES(?,?)",
                params![wid, name],
            )
            .map_err(err)?;
        }
        return Ok(json!(!marks.contains(name.as_ref())));
    }
    drop(db);
    match op {
        "stat" => entry(&p, &marks),
        "read" => {
            let ext = p
                .extension()
                .unwrap_or_default()
                .to_string_lossy()
                .to_ascii_lowercase();
            let max = if matches!(ext.as_str(), "png" | "webp" | "jpg" | "jpeg" | "gif") {
                24 * 1024 * 1024
            } else {
                1024 * 1024
            };
            if !p.is_file() || p.metadata().map_err(err)?.len() > max {
                return Err("文件较大，建议在本机应用中查看".into());
            }
            let mime = match ext.as_str() {
                "jpg" | "jpeg" => "jpeg",
                "png" => "png",
                "webp" => "webp",
                "gif" => "gif",
                "txt" | "md" | "json" | "ini" | "toml" | "py" | "xml" | "log" | "csv" | "yaml"
                | "yml" | "js" | "ts" | "hlsl" | "glsl" | "shader" | "css" | "html" => {
                    return Ok(
                        json!({"text":fs::read_to_string(p).map_err(|_|"文本编码不是 UTF-8")?}),
                    )
                }
                _ => return Ok(Value::Null),
            };
            Ok(
                json!({"image":format!("data:image/{mime};base64,{}", STANDARD.encode(fs::read(p).map_err(err)?))}),
            )
        }
        "browse" => {
            let mut list = Vec::new();
            for f in fs::read_dir(&p).map_err(err)?.flatten() {
                if matches!(f.file_name().to_str(), Some(".git" | ".bemstudio")) {
                    continue;
                }
                if let Ok(child) = inside(&root, &f.path()) {
                    if let Ok(v) = entry(&child, &marks) {
                        list.push(v);
                    }
                }
            }
            list.sort_by_cached_key(|x| {
                (
                    !x["dir"].as_bool().unwrap_or(false),
                    !x["marked"].as_bool().unwrap_or(false),
                    text(x, "name").to_lowercase(),
                )
            });
            Ok(json!({"path":p,"entries":list}))
        }
        _ => Err("未知文件操作".into()),
    }
}
#[cfg(windows)]
pub fn pick_root(s: &Store, create: bool) -> Result<Value> {
    let path = if create {
        let Some(path) = rfd::FileDialog::new()
            .set_title("新建工作区 · 选择父目录并输入文件夹名")
            .set_file_name("BEM 工作区")
            .save_file()
        else {
            return Ok(Value::Null);
        };
        if path.exists() {
            return Err("该路径已存在。请换个名称，或使用「打开工作区」".into());
        }
        fs::create_dir(&path).map_err(err)?;
        path
    } else {
        let Some(p) = rfd::FileDialog::new().set_title("打开工作区").pick_folder() else {
            return Ok(Value::Null);
        };
        p
    };
    s.open(&path)
}
#[cfg(windows)]
pub fn pick_files(_: &Store, _: &str) -> Result<Vec<PathBuf>> {
    Ok(rfd::FileDialog::new()
        .set_title("引用素材 · 工作区外文件会复制到素材目录")
        .pick_files()
        .unwrap_or_default())
}
pub fn attachments(
    s: &Store,
    wid: &str,
    paths: Vec<PathBuf>,
    paste: Option<&str>,
    from_preview: bool,
) -> Result<Value> {
    let root = s.root(wid)?;
    let mut results = Vec::new();
    let import_dir = || -> Result<PathBuf> {
        let dir = root.join("素材");
        if !dir.exists() {
            fs::create_dir(&dir).map_err(err)?
        }
        inside(&root, &dir)
    };
    if let Some(image) = paste {
        let (prefix, data) = image.split_once(',').ok_or("无法读取图片数据")?;
        let ext = match prefix {
            "data:image/png;base64" => "png",
            "data:image/jpeg;base64" => "jpg",
            "data:image/webp;base64" => "webp",
            _ => return Err("支持粘贴 PNG、JPEG、WebP 图片".into()),
        };
        let bytes = STANDARD.decode(data).map_err(err)?;
        let label = if from_preview {
            "模型预览"
        } else {
            "剪贴板"
        };
        let path = import_dir()?.join(format!("{label}-{}.{ext}", &id()[..8]));
        fs::File::create_new(&path)
            .map_err(err)?
            .write_all(&bytes)
            .map_err(err)?;
        results.push(path)
    }
    for raw in paths {
        let p = absolute(&raw)?;
        if p.starts_with(&root) {
            results.push(p);
            continue;
        }
        if !p.is_file() {
            return Err("外部目录请通过「打开工作区」添加，或先选中需要的文件".into());
        }
        let dir = import_dir()?;
        let mut dest = dir.join(p.file_name().ok_or("无法获取文件名")?);
        if dest.exists() {
            let suffix = p
                .extension()
                .and_then(|s| s.to_str())
                .map(|x| format!(".{x}"))
                .unwrap_or_default();
            dest = dir.join(format!(
                "{}-{}{}",
                p.file_stem().unwrap_or_default().to_string_lossy(),
                &id()[..6],
                suffix
            ));
        }
        let mut temp = tempfile::NamedTempFile::new_in(&dir).map_err(err)?;
        std::io::copy(&mut fs::File::open(p).map_err(err)?, temp.as_file_mut()).map_err(err)?;
        temp.persist_noclobber(&dest).map_err(err)?;
        results.push(dest)
    }
    Ok(json!(results))
}
#[cfg(windows)]
pub fn explorer(path: &Path) -> Result<()> {
    let path = absolute(path)?;
    let mut cmd = Command::new("explorer.exe");
    if path.is_file() {
        cmd.arg("/select,");
    }
    cmd.arg(path)
        .creation_flags(0x08000000)
        .spawn()
        .map_err(err)?;
    Ok(())
}
pub fn external(url: &str, login: bool) -> Result<()> {
    let u = url::Url::parse(url).map_err(|_| "无效链接")?;
    let host = u.host_str().ok_or("无效链接")?;
    if u.scheme() != "https"
        || u.password().is_some()
        || !u.username().is_empty()
        || login && !matches!(host, "auth.openai.com" | "chatgpt.com" | "auth0.openai.com")
    {
        return Err("仅支持使用可信的 HTTPS 链接".into());
    }
    #[cfg(target_os = "android")]
    crate::android::request("external", json!({"url":u.as_str()}))?;
    #[cfg(windows)]
    Command::new("rundll32.exe")
        .args(["url.dll,FileProtocolHandler", u.as_str()])
        .creation_flags(0x08000000)
        .spawn()
        .map_err(err)?;
    Ok(())
}
#[cfg(windows)]
pub fn prompts(op: &str, v: &Value) -> Result<Value> {
    let dialog = rfd::FileDialog::new().add_filter("BEM Studio 提示词", &["json"]);
    if op == "import" {
        if let Some(p) = dialog.pick_file() {
            let obj: Value = serde_json::from_str(
                fs::read_to_string(p)
                    .map_err(err)?
                    .trim_start_matches('\u{feff}'),
            )
            .map_err(err)?;
            if ["core", "auto", "global", "collaborate", "plan"]
                .iter()
                .any(|&x| !obj[x].is_string())
            {
                return Err("提示词预设缺少必要字段".into());
            }
            return Ok(obj);
        }
    } else if let Some(p) = dialog.set_file_name("BEM Studio 提示词.json").save_file() {
        crate::store::save_file(&p, &serde_json::to_vec_pretty(&v).map_err(err)?)?;
        return Ok(json!(true));
    }
    Ok(Value::Null)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn copies_never_overwrite_and_marks_persist() {
        let dir = tempfile::tempdir().unwrap();
        let s = Store::new(dir.path().join("db"), dir.path().into()).unwrap();
        let root = dir.path().join("组 A");
        fs::create_dir(&root).unwrap();
        let wid = s.open(&root).unwrap()["id"].as_str().unwrap().to_owned();
        let f = dir.path().join("模型.bem");
        fs::write(&f, "one").unwrap();
        let a = attachments(&s, &wid, vec![f.clone()], None, false).unwrap();
        fs::write(&f, "two").unwrap();
        let b = attachments(&s, &wid, vec![f], None, false).unwrap();
        assert_ne!(a, b);
        let name = a[0].as_str().unwrap();
        assert_eq!(fs::read_to_string(name).unwrap(), "one");
        let data = Some("data:image/png;base64,iVBORw0KGgo=");
        for (preview, label) in [(true, "模型预览-"), (false, "剪贴板-")] {
            let imported = attachments(&s, &wid, vec![], data, preview).unwrap();
            let image = Path::new(imported[0].as_str().unwrap());
            assert!(image
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with(label));
            assert!(image.starts_with(root.join("素材")));
        }
        directories(&s, "mark", &wid, name).unwrap();
        assert_eq!(directories(&s, "stat", &wid, name).unwrap()["marked"], true);
    }
}
