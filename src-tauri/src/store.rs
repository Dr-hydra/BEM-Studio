use crate::{err, text, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
pub fn id() -> String {
    Uuid::new_v4().to_string()
}
pub fn absolute(path: &Path) -> Result<PathBuf> {
    dunce::canonicalize(path).map_err(|e| format!("路径不可用 · {} ({e})", path.display()))
}
pub fn inside(root: &Path, path: &Path) -> Result<PathBuf> {
    #[cfg(target_os = "android")]
    let root = absolute(root)?;
    let p = absolute(&root.join(path))?;
    if !p.starts_with(root) {
        return Err("仅支持工作区内的文件".into());
    }
    Ok(p)
}
pub fn save_file(path: &Path, data: &[u8]) -> Result<()> {
    use std::io::Write;
    let dir = path.parent().ok_or("缺少目标目录")?;
    let mut f = tempfile::NamedTempFile::new_in(dir).map_err(err)?;
    f.write_all(data).map_err(err)?;
    f.flush().map_err(err)?;
    f.persist(path).map_err(err)?;
    Ok(())
}

#[derive(Clone)]
pub struct Store {
    database: Arc<Mutex<Connection>>,
    pub base: PathBuf,
    pub home: PathBuf,
    pub resources: PathBuf,
}
impl Store {
    pub fn new(base: PathBuf, resources: PathBuf) -> Result<Self> {
        let home = base.join("engine");
        fs::create_dir_all(&home).map_err(err)?;
        // Reuse the same database across the UI and worker threads. Reopening
        // it for every query can resolve to a different file under translation.
        let db = Connection::open(base.join("studio.db")).map_err(err)?;
        db.busy_timeout(std::time::Duration::from_secs(6))
            .map_err(err)?;
        db.execute_batch("PRAGMA foreign_keys=ON;").map_err(err)?;
        db.execute_batch("PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS prefs(key TEXT PRIMARY KEY, value TEXT);
 CREATE TABLE IF NOT EXISTS vault(id TEXT PRIMARY KEY, sealed BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS workspace(id TEXT PRIMARY KEY, path TEXT NOT NULL COLLATE NOCASE UNIQUE, recent INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS thread(id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE, title TEXT NOT NULL, updated INTEGER NOT NULL, remote TEXT, messages TEXT NOT NULL DEFAULT '[]', usage TEXT, archived INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS threads_by_workspace ON thread(workspace,updated);
 CREATE TABLE IF NOT EXISTS marks(workspace TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE, path TEXT NOT NULL, PRIMARY KEY(workspace,path));").map_err(err)?;
        Ok(Self {
            base,
            home,
            resources,
            database: Arc::new(Mutex::new(db)),
        })
    }

    pub fn db(&self) -> Result<MutexGuard<'_, Connection>> {
        self.database.lock().map_err(err)
    }
    pub fn pref(&self, key: &str) -> Result<Value> {
        let v: Option<String> = self
            .db()?
            .query_row("SELECT value FROM prefs WHERE key=?", [key], |r| r.get(0))
            .optional()
            .map_err(err)?;
        match v {
            Some(x) => serde_json::from_str(&x).map_err(err),
            None => Ok(Value::Null),
        }
    }
    pub fn put(&self, key: &str, value: &Value) -> Result<()> {
        self.db()?
            .execute(
                "INSERT OR REPLACE INTO prefs VALUES(?,?)",
                params![key, value.to_string()],
            )
            .map_err(err)?;
        Ok(())
    }
    pub fn settings(&self) -> Result<Value> {
        let mut s = self.pref("settings")?;
        #[cfg(target_os = "android")]
        if s["previewPlatform"].is_null() {
            s["previewPlatform"] = json!("android");
        }
        let profiles = self.pref("profiles")?;
        s["profiles"] = if profiles.is_array() {
            profiles
        } else {
            json!([])
        };
        Ok(s)
    }
    pub fn save_settings(&self, payload: &Value) -> Result<()> {
        // Full access is scoped to an open conversation and never a saved default.
        let mut clean = json!({
            "defaultAccess": if payload["defaultAccess"] == "auto" { "auto" } else { "ask" }
        });
        for key in [
            "mode",
            "detail",
            "effort",
            "summary",
            "provider",
            "model",
            "prompts",
            "memoryRead",
            "memoryWrite",
            "memoryCorrections",
            "overrides",
            "roles",
            "mcp",
            "disabledSkills",
            "persistent",
            "budgetMinutes",
            "budgetTokens",
            "extra",
            "updates",
            "previewPlatform",
        ] {
            if let Some(x) = payload.get(key) {
                clean[key] = x.clone()
            }
        }
        self.put("settings", &clean)
    }
    pub fn open(&self, dir: &Path) -> Result<Value> {
        let dir = absolute(dir)?;
        if !dir.is_dir() {
            return Err("请选择文件夹".into());
        }
        let path = dir.to_string_lossy().into_owned();
        let db = self.db()?;
        let wid:String=db.query_row("INSERT INTO workspace VALUES(?,?,?) ON CONFLICT(path) DO UPDATE SET recent=excluded.recent RETURNING id",params![id(),path,now()],|r|r.get(0)).map_err(err)?;
        Ok(json!({"id":wid,"path":path}))
    }
    pub fn root(&self, wid: &str) -> Result<PathBuf> {
        let path: String = self
            .db()?
            .query_row(
                "SELECT path FROM workspace WHERE id=? AND recent>0",
                [wid],
                |r| r.get(0),
            )
            .map_err(|_| "请先选择一个工作区")?;
        let p = PathBuf::from(path);
        if absolute(&p)? != p || !p.is_dir() {
            return Err("工作区路径已改变，请重新打开原目录".into());
        }
        Ok(p)
    }
    pub fn workspaces(&self) -> Result<Value> {
        let db = self.db()?;
        let mut workspaces = vec![];
        let mut q = db
            .prepare("SELECT id,path,recent FROM workspace WHERE recent>0 ORDER BY recent DESC")
            .map_err(err)?;
        let mut rows = q.query([]).map_err(err)?;
        let mut ts=db.prepare("SELECT id,title,updated FROM thread WHERE workspace=? AND archived=0 ORDER BY updated DESC").map_err(err)?;
        while let Some(row) = rows.next().map_err(err)? {
            let wid: String = row.get(0).map_err(err)?;
            let path: String = row.get(1).map_err(err)?;
            let recent: i64 = row.get(2).map_err(err)?;
            let name = Path::new(&path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(&path);
            let threads=ts.query_map([&wid],|r| Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"updated":r.get::<_,i64>(2)?}))).map_err(err)?.collect::<std::result::Result<Vec<_>,_>>().map_err(err)?;
            workspaces
                .push(json!({"id":wid,"path":path,"name":name,"recent":recent,"threads":threads}));
        }
        Ok(json!(workspaces))
    }
    pub fn history(&self, op: &str, wid: &str, t: &str, arg: Value) -> Result<Value> {
        if matches!(op, "touch" | "create") {
            self.root(wid)?;
        }
        let db = self.db()?;
        match op {
            "touch" => {
                db.execute(
                    "UPDATE workspace SET recent=? WHERE id=?",
                    params![now(), wid],
                )
                .map_err(err)?;
            }
            "forget" => {
                db.execute("UPDATE workspace SET recent=0 WHERE id=?", [wid])
                    .map_err(err)?;
            }
            "create" => {
                let uid = id();
                let title = text(&arg, "title")
                    .trim()
                    .chars()
                    .take(60)
                    .collect::<String>();
                db.execute(
                    "INSERT INTO thread(id,workspace,title,updated) VALUES(?,?,?,?)",
                    params![
                        uid,
                        wid,
                        if title.is_empty() {
                            "新对话"
                        } else {
                            &title
                        },
                        now()
                    ],
                )
                .map_err(err)?;
                return Ok(json!(uid));
            }
            "rename" => {
                let title = text(&arg, "title").trim();
                if !title.is_empty() {
                    db.execute(
                        "UPDATE thread SET title=? WHERE workspace=? AND id=?",
                        params![title, wid, t],
                    )
                    .map_err(err)?;
                }
            }
            "archive" => {
                db.execute(
                    "UPDATE thread SET archived=1 WHERE workspace=? AND id=?",
                    params![wid, t],
                )
                .map_err(err)?;
            }
            "restore" => {
                db.execute(
                    "UPDATE thread SET archived=0 WHERE workspace=? AND id=?",
                    params![wid, t],
                )
                .map_err(err)?;
            }
            "archived" => {
                let mut q=db.prepare("SELECT id,title,updated FROM thread WHERE workspace=? AND archived=1 ORDER BY updated DESC").map_err(err)?;
                let res=q.query_map([wid],|r|Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"updated":r.get::<_,i64>(2)?}))).map_err(err)?.collect::<std::result::Result<Vec<_>,_>>().map_err(err)?;
                return Ok(json!(res));
            }
            "read" => {
                let (items, usage): (String, Option<String>) = db
                    .query_row(
                        "SELECT messages,usage FROM thread WHERE workspace=? AND id=?",
                        params![wid, t],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .map_err(err)?;
                return Ok(
                    json!({"messages":serde_json::from_str::<Value>(&items).map_err(err)?,"usage":serde_json::from_str::<Value>(usage.as_deref().unwrap_or("null")).unwrap_or_default()}),
                );
            }
            "save" => {
                if !arg["messages"].is_array() {
                    return Err("无效对话内容".into());
                }
                db.execute(
                    "UPDATE thread SET messages=?,usage=?,updated=? WHERE workspace=? AND id=?",
                    params![
                        arg["messages"].to_string(),
                        arg["usage"].to_string(),
                        now(),
                        wid,
                        t
                    ],
                )
                .map_err(err)?;
            }
            _ => return Err("未知会话操作".into()),
        }
        Ok(Value::Null)
    }
    pub fn remote(&self, wid: &str, t: &str) -> Result<Option<String>> {
        self.db()?
            .query_row(
                "SELECT remote FROM thread WHERE id=? AND workspace=? AND archived=0",
                params![t, wid],
                |r| r.get(0),
            )
            .map_err(err)
    }
    pub fn bind(&self, wid: &str, t: &str, remote: &str) -> Result<()> {
        if self
            .db()?
            .execute(
                "UPDATE thread SET remote=? WHERE workspace=? AND id=?",
                params![remote, wid, t],
            )
            .map_err(err)?
            != 1
        {
            return Err("未找到目标对话".into());
        }
        Ok(())
    }
    pub fn memory(&self, wid: &str, save: Option<&Value>) -> Result<Value> {
        let mut result = json!({"project":"","notes":"","summary":"","trusted":true});
        let home = &self.home;
        for version in ["memories_v2", "memories"] {
            let file = home.join(version).join("memory_summary.md");
            if let Ok(summary) = fs::read_to_string(file) {
                if !summary.is_empty() {
                    result["summary"] = json!(summary);
                    break;
                }
            }
        }
        if wid.is_empty() {
            return Ok(result);
        }
        let dir = self.root(wid)?;
        let folder = dir.join(".bemstudio");
        if !folder.exists() {
            if save.is_none() {
                return Ok(result);
            }
            fs::create_dir(&folder).map_err(err)?;
        }
        let folder = inside(&dir, &folder)?;
        for (k, filename) in [("project", "instructions.md"), ("notes", "notes.md")] {
            let p = folder.join(filename);
            if p.exists() {
                inside(&folder, &p)?;
            }
            let previous = if p.is_file() {
                fs::read_to_string(&p).map_err(err)?
            } else {
                String::new()
            };
            result[k] = json!(previous);
            if let Some(v) = save {
                if let Some(s) = v.get(k).and_then(Value::as_str) {
                    if let Some(before) = v["original"][k].as_str() {
                        if before != previous && s != previous {
                            let copy = folder.join(format!("conflict-{}-{filename}", id()));
                            save_file(&copy, s.as_bytes())?;
                            return Err(format!(
                                "文件已在外部改变。原文件已保留，你的编辑另存为 {}。",
                                copy.display()
                            ));
                        }
                    }
                    if s != previous {
                        save_file(&p, s.as_bytes())?;
                    }
                    result[k] = json!(s);
                    if k == "project" {
                        self.put(&format!("accepted-instructions/{wid}"), &json!(s))?;
                    }
                }
            }
        }
        result["trusted"] = json!(
            text(&result, "project").is_empty()
                || self.pref(&format!("accepted-instructions/{wid}"))? == result["project"]
        );
        Ok(result)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolate_history_and_notes() {
        let td = tempfile::tempdir().unwrap();
        let s = Store::new(td.path().join("data"), td.path().into()).unwrap();
        let a = td.path().join("角色 A");
        let b = td.path().join("角色 B");
        fs::create_dir(&a).unwrap();
        fs::create_dir(&b).unwrap();
        let wa = s.open(&a).unwrap();
        let wb = s.open(&b).unwrap();
        let key = text(&wa, "id");
        let t = s
            .history("create", key, "", json!({"title":"检查"}))
            .unwrap();
        let tid = t.as_str().unwrap();
        s.bind(key, tid, "test").unwrap();
        let worker = s.clone();
        std::thread::spawn(move || {
            worker.put("sample", &json!("kept")).unwrap();
            worker
                .db()
                .unwrap()
                .execute("CREATE TEMP TABLE shared_session (id INT)", [])
                .unwrap();
        })
        .join()
        .unwrap();
        assert_eq!(s.pref("sample").unwrap(), "kept");
        s.db()
            .unwrap()
            .execute("DROP TABLE shared_session", [])
            .unwrap();
        assert_eq!(s.remote(key, tid).unwrap().as_deref(), Some("test"));
        assert!(s.remote(text(&wb, "id"), tid).is_err());
        assert!(inside(&absolute(&a).unwrap(), &b).is_err());
        s.memory(key, Some(&json!({"notes":"已验证"}))).unwrap();
        assert_eq!(s.memory(key, None).unwrap()["notes"], "已验证");
        fs::write(a.join(".bemstudio/instructions.md"), "来自外部工程").unwrap();
        assert_eq!(s.memory(key, None).unwrap()["trusted"], false);
        assert!(s
            .memory(
                key,
                Some(&json!({"original":{"notes":"此前"},"notes":"我的内容"}))
            )
            .is_err());
        let m = s
            .memory(key, Some(&json!({"project":"认可的指令"})))
            .unwrap();
        assert_eq!(m["notes"], "已验证");
        assert_eq!(m["trusted"], true);
        assert_eq!(s.memory(text(&wb, "id"), None).unwrap()["notes"], "");
        assert!(!b.join(".bemstudio").exists());
        s.history("forget", key, "", Value::Null).unwrap();
        assert!(s.root(key).is_err());
        assert_eq!(s.open(&a).unwrap()["id"], key);
        assert_eq!(s.remote(key, tid).unwrap().as_deref(), Some("test"));
        assert!(a.join(".bemstudio/notes.md").exists());
    }
}
