//! Offline-first extension directory. Browsing reads only bundled data/SQLite.
//! Remote JSON never provides a command, an interpreter or an install target.
use crate::{
    err,
    store::{absolute, id, inside, now, Store},
    text, Result,
};
use reqwest::blocking::Client;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

const BUILTIN: &str = "studio";
const CACHE: &str = "marketSources";
const JSON_MAX: u64 = 2 * 1024 * 1024;
const FILE_MAX: u64 = 16 * 1024 * 1024;
const LOCATIONS: [&str; 3] = [
    ".agents/plugins/marketplace.json",
    "marketplace.json",
    "config/marketplace.json",
];
static UPDATES: Mutex<()> = Mutex::new(());

fn atom(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && !name.starts_with('.')
        && !name.ends_with('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn repo_ok(repo: &str) -> bool {
    repo.split_once('/')
        .is_some_and(|(owner, name)| atom(owner) && atom(name))
}

fn valid_relative(name: &str) -> bool {
    // These are *both* URL components and Windows filenames. Reject drive
    // prefixes, alternate streams, encoded traversal and DOS device aliases.
    name.len() <= 400
        && name.split('/').all(|part| {
            let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
            atom(part)
                && !matches!(stem.as_str(), "CON" | "AUX" | "NUL" | "PRN")
                && !(stem.len() == 4
                    && (stem.starts_with("LPT") || stem.starts_with("COM"))
                    && stem.as_bytes()[3].is_ascii_digit())
        })
}

fn github(source: &str) -> Result<(String, String)> {
    let raw = source.trim_end_matches('/');
    let (slug, revision) = raw.rsplit_once('@').unwrap_or((raw, "HEAD"));
    let slug = slug
        .strip_prefix("https://github.com/")
        .unwrap_or(slug)
        .trim_end_matches(".git");
    if !repo_ok(slug) || !revision.split('/').all(atom) {
        return Err("请输入 owner/repo、owner/repo@分支、GitHub 仓库链接或本地目录".into());
    }
    Ok((slug.to_owned(), revision.to_owned()))
}

fn client() -> Result<Client> {
    Client::builder()
        .user_agent("BEM-Studio-Market")
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(7))
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(err)
}

fn bounded(input: impl Read, budget: u64) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    input
        .take(budget + 1)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() as u64 > budget {
        return Err("扩展文件太大，请检查来源后手动导入".into());
    }
    Ok(bytes)
}

fn fetch(
    client: &Client,
    repo: &str,
    revision: &str,
    path: &str,
    limit: u64,
) -> Result<Option<Vec<u8>>> {
    // repo and revision must have passed github() or install_plan(). Paths
    // are hard-coded locations or strict relative paths from the pinned list.
    let url = format!("https://raw.githubusercontent.com/{repo}/{revision}/{path}");
    let response = client
        .get(url)
        .send()
        .map_err(|_| "无法访问 GitHub，请检查网络或稍后重试")?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(format!("GitHub 返回 {}，请稍后重试", response.status()));
    }
    bounded(response, limit).map(Some)
}

fn parse(bytes: &[u8]) -> Result<Value> {
    let data = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
    serde_json::from_slice(data).map_err(|e| format!("扩展目录 JSON 无效：{e}"))
}

fn local_index(path: &Path) -> Result<(PathBuf, Value)> {
    let (root, file) = if path.is_dir() {
        let file = LOCATIONS
            .iter()
            .map(|name| path.join(name))
            .find(|p| p.is_file())
            .ok_or("目录中未找到 marketplace.json")?;
        (path, inside(path, &file)?)
    } else {
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
        {
            return Err("请选择扩展目录或 JSON 索引".into());
        }
        let up = if path.ends_with(".agents/plugins/marketplace.json") {
            3
        } else {
            1
        };
        (
            path.ancestors().nth(up).ok_or("扩展目录无效")?,
            path.to_owned(),
        )
    };
    let data = bounded(fs::File::open(file).map_err(err)?, JSON_MAX)?;
    Ok((root.to_owned(), parse(&data)?))
}

fn first<'a>(values: &[&'a str]) -> &'a str {
    values.iter().copied().find(|x| !x.is_empty()).unwrap_or("")
}

fn install_plan(item: &Value, name: &str, repo: &str) -> Option<Value> {
    let rev = text(item, "revision");
    let relative = text(item, "path");
    let dir = if relative == "./" {
        "."
    } else {
        relative.strip_prefix("./").unwrap_or(relative)
    };
    let license = first(&[text(item, "licenseFile"), "LICENSE"]);
    if !repo_ok(repo)
        || !valid_relative(name)
        || name.contains('/')
        || rev.len() != 40
        || !rev.bytes().all(|b| b.is_ascii_hexdigit())
        || (dir != "." && !valid_relative(dir))
        || !valid_relative(license)
        || text(item, "license").trim().is_empty()
    {
        return None;
    }
    let files = item.get("files")?.as_array()?;
    let mut seen = HashSet::new();
    if files.len() > 128
        || !files.iter().any(|v| v == "SKILL.md")
        || !files.iter().all(|v| {
            v.as_str().is_some_and(|f| {
                valid_relative(f)
                    && seen.insert(f.to_ascii_lowercase())
                    && !(f.contains('/') && f.to_ascii_lowercase().ends_with("/skill.md"))
            })
        })
    {
        return None;
    }
    Some(json!({"revision":rev,"repo":repo,"path":dir,"licenseFile":license,"files":files}))
}

fn normalize(input: &Value, source: &str, uid: &str, local: Option<&Path>) -> Result<Value> {
    let index = input
        .get("items")
        .or_else(|| input.get("plugins"))
        .and_then(Value::as_array)
        .ok_or("扩展源缺少 items 或 plugins 列表")?;
    let mut names = HashSet::new();
    let mut items = Vec::new();
    let name = first(&[
        text(&input["interface"], "displayName"),
        text(input, "name"),
        source,
    ]);
    let source_repo = github(source).ok().map(|v| v.0).unwrap_or_default();
    for item in index {
        let title = text(item, "name").trim();
        if title.is_empty() || title.chars().count() > 160 || !names.insert(title.to_lowercase()) {
            return Err("扩展名称重复、缺失或过长".into());
        }
        if item["policy"]["installation"] == "NOT_AVAILABLE" {
            continue;
        }
        let rel = text(&item["source"], "path")
            .strip_prefix("./")
            .filter(|s| valid_relative(s));
        // A local Codex catalog can keep display text in a plugin sidecar.
        // Limit reads to that specific JSON within the catalog's own root.
        let plugin = local
            .zip(rel)
            .and_then(|(root, rel)| {
                let file = inside(root, &root.join(rel).join(".codex-plugin/plugin.json")).ok()?;
                if !file.is_file() {
                    return None;
                }
                parse(&bounded(fs::File::open(file).ok()?, 256 * 1024).ok()?).ok()
            })
            .unwrap_or(Value::Null);
        let kind = match text(item, "kind") {
            "skill" => "skill",
            "mcp" => "mcp",
            _ => "plugin",
        };
        let repo = first(&[text(item, "repo"), &source_repo]);
        let mut url = if repo_ok(repo) {
            format!("https://github.com/{repo}")
        } else {
            String::new()
        };
        let author = first(&[
            item["author"].as_str().unwrap_or(""),
            text(&item["author"], "name"),
            text(&plugin["author"], "name"),
            repo.split('/').next().unwrap_or(""),
        ]);
        let description = first(&[
            text(item, "description"),
            text(&plugin, "description"),
            text(&plugin["interface"], "shortDescription"),
            text(&item["interface"], "shortDescription"),
            text(item, "category"),
            "查看扩展来源和安装说明",
        ]);
        let plan = if kind == "skill" {
            install_plan(item, title, repo)
        } else {
            None
        };
        let dependencies = item["dependencies"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>();
        // A refreshed entry that points at another revision should no longer
        // satisfy an earlier, pending installation confirmation.
        let entry_id = if let Some(plan) = &plan {
            let revision = text(plan, "revision");
            let dir = text(plan, "path");
            url.push_str(&format!("/tree/{revision}"));
            if dir != "." {
                url.push_str(&format!("/{dir}"));
            }
            format!("market:{uid}:{title}:{repo}@{revision}")
        } else {
            if let Some(path) = rel.filter(|_| !url.is_empty() && repo == source_repo) {
                let revision = source.rsplit_once('@').map_or("HEAD", |s| s.1);
                url.push_str(&format!("/tree/{revision}/{path}"));
            }
            format!("market:{uid}:{title}")
        };
        items.push(json!({
            "id":entry_id,"sourceId":uid,"kind":kind,
            "name":title,"description":description,"author":author,"url":url,
            "version":first(&[text(item,"version"),text(&plugin,"version")]),
            "license":first(&[text(item,"license"),text(&plugin,"license")]),
            "dependencies":dependencies,"installable":plan.is_some(),"plan":plan
        }));
    }
    Ok(
        json!({"id":uid,"name":name,"source":source,"builtin":uid==BUILTIN,"updated":now(),"items":items}),
    )
}

fn load_source(source: &str, uid: &str) -> Result<Value> {
    if Path::new(source).is_absolute() {
        let path = absolute(Path::new(source))?;
        let (root, index) = local_index(&path)?;
        return normalize(&index, &path.to_string_lossy(), uid, Some(&root));
    }
    let (repo, reference) = github(source)?;
    let client = client()?;
    for path in LOCATIONS {
        if let Some(data) = fetch(&client, &repo, &reference, path, JSON_MAX)? {
            let canonical = if reference == "HEAD" {
                repo
            } else {
                format!("{repo}@{reference}")
            };
            return normalize(&parse(&data)?, &canonical, uid, None);
        }
    }
    Err("此仓库没有公开 marketplace.json，请检查仓库或分支".into())
}

fn cached(s: &Store) -> Result<Vec<Value>> {
    Ok(s.pref(CACHE)?.as_array().cloned().unwrap_or_default())
}

fn all(s: &Store) -> Result<Vec<Value>> {
    let mut builtin = normalize(
        &parse(include_bytes!("../../config/marketplace.json"))?,
        "BEM Studio",
        BUILTIN,
        None,
    )?;
    builtin["updated"] = json!(0);
    let mut sources = vec![builtin];
    sources.extend(cached(s)?);
    Ok(sources)
}

fn installed(rows: &Value, name: &str, wid: &str) -> bool {
    rows.as_array().into_iter().flatten().any(|row| {
        row["kind"] == "skill"
            && name.eq_ignore_ascii_case(text(row, "name"))
            && (wid.is_empty() || text(row, "workspace").is_empty() || row["workspace"] == wid)
    })
}

fn snapshot(s: &Store, wid: &str) -> Result<Value> {
    let extensions = s.pref("extensions")?;
    let mut sources = all(s)?;
    let mut items = vec![];
    for source in &mut sources {
        for mut row in source
            .as_object_mut()
            .and_then(|o| o.remove("items"))
            .and_then(|a| a.as_array().cloned())
            .unwrap_or_default()
        {
            let present = row["kind"] == "skill" && installed(&extensions, text(&row, "name"), wid);
            row["installed"] = json!(present);
            row.as_object_mut().unwrap().remove("plan");
            items.push(row);
        }
    }
    Ok(json!({"sources":sources,"items":items}))
}

fn update(s: &Store, op: &str, arg: &Value) -> Result<()> {
    let _guard = UPDATES.lock().map_err(err)?;
    let uid = text(arg, "id");
    let mut sources = cached(s)?;
    match op {
        "marketAdd" => {
            let mut input = text(arg, "source").trim().to_owned();
            if input.is_empty() {
                #[cfg(target_os = "android")]
                let Some(folder) = crate::android::market_folder(s)?
                else {
                    return Ok(());
                };
                #[cfg(windows)]
                let Some(folder) = rfd::FileDialog::new()
                    .set_title("选择含 marketplace.json 的目录")
                    .pick_folder()
                else {
                    return Ok(());
                };
                input = folder.to_string_lossy().to_string();
            }
            let data = load_source(&input, &id())?;
            if sources
                .iter()
                .any(|v| text(v, "source").eq_ignore_ascii_case(text(&data, "source")))
            {
                return Err("此扩展源已添加".into());
            }
            sources.push(data)
        }
        "marketRefresh" => {
            for row in &mut sources {
                let current = text(row, "id");
                if !uid.is_empty() && current != uid {
                    continue;
                }
                match load_source(text(row, "source"), current) {
                    Ok(refreshed) => *row = refreshed,
                    Err(reason) => row["error"] = json!(reason),
                }
            }
        }
        "marketRemove" => {
            let count = sources.len();
            sources.retain(|v| v["id"] != uid);
            if count == sources.len() {
                return Err("扩展源未找到或为内置源".into());
            }
        }
        _ => return Err("未知商店操作".into()),
    }
    s.put(CACHE, &Value::Array(sources))
}

fn assert_available(s: &Store, name: &str, wid: &str) -> Result<Vec<Value>> {
    let builtins = parse(include_bytes!("../../config/skills.json"))?;
    let installed_rows = s.pref("extensions")?;
    if builtins["skills"]
        .as_object()
        .is_some_and(|b| b.keys().any(|k| k.eq_ignore_ascii_case(name)))
        || installed(&installed_rows, name, wid)
    {
        return Err("同名 Skill 已安装，未覆盖现有版本".into());
    }
    Ok(installed_rows.as_array().cloned().unwrap_or_default())
}

fn install(s: &Store, wid: &str, arg: &Value) -> Result<()> {
    let uid = text(arg, "id");
    let scope = match text(arg, "scope") {
        "workspace" if !wid.is_empty() => {
            s.root(wid)?;
            wid
        }
        "workspace" => return Err("先打开要安装扩展的工作区".into()),
        "global" | "" => "",
        _ => return Err("无法识别扩展作用域".into()),
    };
    // The client only supplies a catalog entry ID, never file names or URLs.
    let requested = all(s)?
        .into_iter()
        .find_map(|source| {
            source["items"]
                .as_array()?
                .iter()
                .find(|v| v["id"] == uid)
                .cloned()
        })
        .ok_or("此扩展已从商店移除")?;
    if requested["kind"] != "skill" || requested["installable"] != true {
        return Err("该项目需先查看上游说明，再通过扩展管理导入".into());
    }
    let plan = &requested["plan"];
    let repo = text(plan, "repo");
    let revision = text(plan, "revision");
    let client = client()?;
    register(s, scope, &requested, |path| {
        fetch(&client, repo, revision, path, FILE_MAX)?
            .ok_or_else(|| format!("固定版本中缺少 {path}"))
    })
}

fn register(
    s: &Store,
    wid: &str,
    row: &Value,
    download: impl Fn(&str) -> Result<Vec<u8>>,
) -> Result<()> {
    let plan = &row["plan"];
    let name = text(row, "name");
    let repo = text(plan, "repo");
    // Always validate the cached download plan as carefully as a fresh one.
    let mut description = plan.clone();
    description["license"] = row["license"].clone();
    let checked =
        install_plan(&description, name, repo).ok_or("下载计划缺少固定版本、许可信息或文件清单")?;
    assert_available(s, name, wid)?;
    let licenses = download(text(&checked, "licenseFile"))?;
    let license_text = std::str::from_utf8(&licenses).map_err(|_| "无法读取上游许可证")?;
    if license_text.trim().is_empty()
        || (row["license"] == "MIT"
            && !license_text.contains("Permission is hereby granted, free of charge"))
    {
        return Err("当前上游许可证与目录记录不符，未安装".into());
    }
    let temp = tempfile::tempdir_in(&s.base).map_err(err)?;
    let root = temp.path().join("extension");
    let folder = root.join("skills").join(name);
    fs::create_dir_all(&folder).map_err(err)?;
    fs::write(root.join("LICENSE"), licenses).map_err(err)?;
    let mut remaining = 64 * 1024 * 1024usize;
    for rel in checked["files"].as_array().ok_or("下载目录无效")? {
        let filename = rel.as_str().ok_or("扩展文件名缺失")?;
        let path = text(&checked, "path");
        let file_path = if path == "." {
            filename.to_owned()
        } else {
            format!("{path}/{filename}")
        };
        let bytes = download(&file_path)?;
        remaining = remaining
            .checked_sub(bytes.len())
            .ok_or("扩展体积过大，请手动导入")?;
        if filename == "SKILL.md" {
            let declared = std::str::from_utf8(&bytes)
                .ok()
                .and_then(|s| {
                    s.trim_start_matches('\u{feff}')
                        .trim_start()
                        .strip_prefix("---")
                })
                .and_then(|s| s.split_once("\n---"))
                .and_then(|(front, _)| front.lines().find_map(|v| v.strip_prefix("name:")))
                .map(|n| n.trim().trim_matches(['\'', '"']));
            if declared != Some(name) {
                return Err("Skill 名称与安装清单不匹配".into());
            }
        }
        let file = folder.join(filename);
        fs::create_dir_all(file.parent().ok_or("扩展路径无效")?).map_err(err)?;
        use std::io::Write;
        fs::File::create_new(&file)
            .map_err(err)?
            .write_all(&bytes)
            .map_err(err)?;
    }
    // EL4CTEO's tool discovery is relative to the *runner*, not the current
    // directory. Share the trusted bundled entry points without duplicating the
    // entire preinstalled skill set or exposing another SKILL.md.
    if repo == "EL4CTEO/blender-skills" && row["sourceId"] == BUILTIN {
        let common = Path::new("skills/blender-core/scripts");
        let local = s.resources.join(common);
        if local.join("run_in_blender.py").is_file() {
            fs::create_dir_all(root.join(common)).map_err(err)?;
            for filename in ["run_in_blender.py", "skill_aliases.txt"] {
                let source = local.join(filename);
                if source.is_file() {
                    fs::copy(source, root.join(common).join(filename)).map_err(err)?;
                }
            }
        }
    }
    let _guard = UPDATES.lock().map_err(err)?;
    if !all(s)?.iter().any(|source| {
        source["items"].as_array().is_some_and(|items| {
            items
                .iter()
                .any(|item| item["id"] == row["id"] && item["plan"] == row["plan"])
        })
    }) {
        return Err("扩展目录已更新，请检查来源后重新安装".into());
    }
    let mut rows = assert_available(s, name, wid)?;
    let key = id();
    let base = s.base.join("extensions");
    fs::create_dir_all(&base).map_err(err)?;
    let install_dir = base.join(&key);
    // Only publish a fully staged and validated directory.
    fs::rename(root, &install_dir).map_err(err)?;
    let mut item = row.clone();
    item.as_object_mut().ok_or("扩展元数据无效")?.remove("plan");
    item["marketId"] = row["id"].clone();
    item["id"] = json!(key);
    item["custom"] = json!(true);
    item["origin"] = json!(format!("商店 · {repo}"));
    item["path"] = json!(install_dir.join("skills").join(name));
    item["workspace"] = json!(wid);
    item["scope"] = json!(if wid.is_empty() {
        "global"
    } else {
        "workspace"
    });
    item["installed"] = json!(true);
    item["installable"] = json!(false);
    item["revision"] = checked["revision"].clone();
    rows.push(item);
    if let Err(error) = s.put("extensions", &Value::Array(rows)) {
        // Only the directory allocated by this invocation may be rolled back.
        let _ = fs::rename(&install_dir, temp.path().join("failed"));
        return Err(error);
    }
    Ok(())
}

pub fn dispatch(s: &Store, wid: &str, op: &str, arg: &Value) -> Result<Value> {
    match op {
        "market" => {}
        "marketInstall" => install(s, wid, arg)?,
        "marketAdd" | "marketRefresh" | "marketRemove" => update(s, op, arg)?,
        _ => return Err("未知商店操作".into()),
    }
    snapshot(s, wid)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_directory_has_an_offline_snapshot_and_explicit_refresh() {
        let td = tempfile::tempdir().unwrap();
        let store = Store::new(td.path().join("state"), td.path().into()).unwrap();
        let root = td.path().join("本地目录");
        let index = root.join(".agents/plugins/marketplace.json");
        let detail = root.join("plugins/preview/.codex-plugin/plugin.json");
        fs::create_dir_all(index.parent().unwrap()).unwrap();
        fs::create_dir_all(detail.parent().unwrap()).unwrap();
        fs::write(
            &index,
            json!({"name":"sample","plugins":[
                {"name":"preview","source":{"source":"local","path":"./plugins/preview"}},
                {"name":"hidden","policy":{"installation":"NOT_AVAILABLE"}}
            ]})
            .to_string(),
        )
        .unwrap();
        fs::write(&detail, json!({"description":"测试工具"}).to_string()).unwrap();
        let added = dispatch(&store, "", "marketAdd", &json!({"source":root})).unwrap();
        let source = &added["sources"][1];
        let entries = added["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|i| i["sourceId"] == source["id"])
            .collect::<Vec<_>>();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["description"], "测试工具");
        assert_eq!(entries[0]["installable"], false);
        fs::remove_file(index).unwrap();
        assert_eq!(snapshot(&store, "").unwrap()["items"], added["items"]);
        let refreshed = dispatch(&store, "", "marketRefresh", &json!({"id":""})).unwrap();
        assert!(refreshed["sources"][1]["error"].is_string());
        assert_eq!(refreshed["items"], added["items"]);
        let result = dispatch(&store, "", "marketRemove", source).unwrap();
        assert_eq!(result["sources"].as_array().unwrap().len(), 1);
        assert!(detail.is_file());
    }

    #[test]
    fn only_complete_pinned_directory_is_registered_and_scope_is_honored() {
        let td = tempfile::tempdir().unwrap();
        let store = Store::new(td.path().join("state"), td.path().into()).unwrap();
        let sources = all(&store).unwrap();
        let row = sources[0]["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["installable"] == true)
            .unwrap();
        let name = text(row, "name");
        let download = |file: &str| -> Result<Vec<u8>> {
            Ok(match file {
                "LICENSE" => b"Permission is hereby granted, free of charge".to_vec(),
                f if f.ends_with("/SKILL.md") => format!("---\nname: {name}\n---\n").into_bytes(),
                _ => b"plain data".to_vec(),
            })
        };
        assert!(register(&store, "a", row, |p| if p.ends_with(".py") {
            Err("offline".into())
        } else {
            download(p)
        })
        .is_err());
        assert_eq!(store.pref("extensions").unwrap(), Value::Null);
        assert!(!store.base.join("extensions").exists());
        register(&store, "a", row, download).unwrap();
        let rows = store.pref("extensions").unwrap();
        assert!(installed(&rows, name, "a"));
        assert!(!installed(&rows, name, "b"));
        assert!(register(&store, "", row, download).is_err());
        let folder = Path::new(text(&rows[0], "path"));
        assert!(folder.join("SKILL.md").is_file());
        assert!(folder.join("../../LICENSE").is_file());
        let mut altered = row["plan"].clone();
        altered["license"] = row["license"].clone();
        altered["files"] = json!(["SKILL.md", "../startup"]);
        assert!(install_plan(&altered, name, text(&altered, "repo")).is_none());
        assert!(github("https://localhost:8080/owner/repo").is_err());
        assert!(github("owner/repo@../main").is_err());
        assert_eq!(
            github("https://github.com/org/catalog.git").unwrap(),
            ("org/catalog".to_owned(), "HEAD".to_owned())
        );
    }
}
