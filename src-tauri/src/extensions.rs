use crate::{
    err,
    store::{id, Store},
    text,
    tools::Paths,
    Result,
};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
};
use studio_engine::EngineConfig;

fn skills() -> Value {
    serde_json::from_str(include_str!("../../config/skills.json")).expect("bundled skills.json")
}
fn custom(store: &Store) -> Result<Vec<Value>> {
    Ok(store
        .pref("extensions")?
        .as_array()
        .cloned()
        .unwrap_or_default())
}
fn visible(v: &Value, wid: &str) -> bool {
    text(v, "workspace").is_empty() || text(v, "workspace") == wid
}
fn disabled(settings: &Value, key: &str) -> bool {
    settings["disabledSkills"]
        .as_array()
        .is_some_and(|a| a.iter().any(|v| v == key))
}
fn blender_dir(s: &Store, backend: &str) -> PathBuf {
    s.resources.join(if backend == "official" {
        "blender-official"
    } else {
        "blender-community"
    })
}

pub fn list(s: &Store, wid: &str, settings: &Value) -> Result<Value> {
    let mut result = vec![];
    #[cfg(windows)]
    let backends = [
        (
            "community",
            "MCP for Blender",
            "社区版 · 场景、截图、建模与可选生成服务",
            "https://github.com/ahujasid/mcp-for-blender",
        ),
        (
            "official",
            "Blender Lab MCP Server",
            "官方版 · Blender Python、场景与后台处理",
            "https://www.blender.org/lab/mcp-server/",
        ),
    ];
    #[cfg(target_os = "android")]
    let backends = [(
        "community",
        "Blender",
        if crate::android::blender::backend(s)? == "headless" {
            if crate::android::blender::bundled(s) {
                "内置后台 · 直接处理当前工作区，支持建模、场景预览与另存副本"
            } else {
                "本安装包没有后台组件，可在运行环境中切换到外部插件"
            }
        } else {
            "外部插件 · 连接 Studio 插件或兼容的社区插件，支持场景、建模、截图与文件交换"
        },
        "https://github.com/Dr-hydra/BEM-Studio",
    )];
    for (backend, name, desc, url) in backends {
        let dir = blender_dir(s, backend);
        let active = settings["mcp"].as_str().unwrap_or("community") == backend;
        result.push(json!({"id":format!("blender-{backend}"),"kind":"mcp","name":name,"description":desc,"url":url,"path":dir,"origin":"内置","enabled":active,"installed":dir.is_dir()}));
    }
    let manifest = skills();
    for (name, desc) in manifest["skills"].as_object().unwrap() {
        let folder = s.resources.join("skills").join(name);
        let builtin = name.starts_with("bem-");
        result.push(json!({"id":name,"name":name,"kind":"skill","description":desc,"origin":if builtin{"BEM Studio"}else{"EL4CTEO"},"url":if builtin{""}else{text(&manifest,"upstream")},"path":folder,"installed":folder.join("SKILL.md").is_file(),"enabled":!disabled(settings,name)}));
    }
    for mut item in custom(s)?.into_iter().filter(|item| visible(item, wid)) {
        let enabled = !disabled(settings, text(&item, "id"));
        item["enabled"] = json!(enabled);
        if item["kind"] == "skill" {
            item["installed"] = json!(Path::new(text(&item, "path")).join("SKILL.md").is_file());
        }
        result.push(item)
    }
    Ok(json!(result))
}
fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
        && !matches!(name, "." | "..")
}
fn validate_mcp(s: &str) -> Result<Vec<(String, Value)>> {
    let v: Value = serde_json::from_str(s)
        .or_else(|_| toml::from_str::<Value>(s))
        .map_err(|_| "请输入 MCP 的 JSON 或 TOML 配置")?;
    let data = v
        .get("mcpServers")
        .or_else(|| v.get("mcp_servers"))
        .unwrap_or(&v)
        .as_object()
        .ok_or("未找到服务器配置")?;
    let mut output = vec![];
    for (name, row) in data {
        if !valid_name(name)
            || matches!(
                name.as_str(),
                "blender" | "blender-community" | "blender-official"
            )
            || (cfg!(target_os = "android") && name == "studio_project")
        {
            return Err(format!("无效或保留的 MCP 名称 {name}"));
        }
        let mut config = json!({});
        if let Some(cmd) = row["command"].as_str().filter(|s| !s.trim().is_empty()) {
            config["command"] = json!(cmd);
            if row.get("args").is_some() {
                config["args"] = json!(serde_json::from_value::<Vec<String>>(row["args"].clone())
                    .map_err(|_| "args 仅支持字符串列表")?)
            }
            config["secrets"] = row["env"].clone();
        } else if let Some(endpoint) = row["url"].as_str() {
            let u = url::Url::parse(endpoint).map_err(|_| "无效 MCP 地址")?;
            if !matches!(u.scheme(), "http" | "https")
                || !u.username().is_empty()
                || u.password().is_some()
                || u.query().is_some()
            {
                return Err("MCP 地址须为 HTTP(S)，凭据请使用 headers 传递".into());
            }
            config["url"] = json!(endpoint);
            config["secrets"] = row.get("headers").unwrap_or(&row["http_headers"]).clone();
        } else {
            return Err("每个 MCP 需提供 command 或 url".into());
        }
        if !config["secrets"].is_null() {
            serde_json::from_value::<BTreeMap<String, String>>(config["secrets"].clone())
                .map_err(|_| "环境变量或请求头请填写字符串键值对")?;
        }
        output.push((name.clone(), config))
    }
    if output.is_empty() {
        return Err("配置中没有可用服务器".into());
    }
    Ok(output)
}
fn unpack(archive: &Path, root: &Path) -> Result<PathBuf> {
    let mut z = zip::ZipArchive::new(fs::File::open(archive).map_err(err)?).map_err(err)?;
    let mut entries = vec![];
    let mut budget: u64 = 512 * 1024 * 1024;
    for i in 0..z.len() {
        let mut item = z.by_index(i).map_err(err)?;
        let name = item.enclosed_name().ok_or("压缩包路径无效")?;
        if item.is_symlink() || name.to_string_lossy().contains(':') {
            return Err("不支持压缩包中的链接或设备路径".into());
        }
        if item.is_dir() {
            continue;
        }
        let dst = root.join(name);
        fs::create_dir_all(dst.parent().ok_or("路径无效")?).map_err(err)?;
        if item.size() > budget {
            return Err("压缩包过大，请先手动解压再选择 SKILL.md".into());
        }
        let n = std::io::copy(
            &mut item.by_ref().take(budget + 1),
            &mut fs::File::create_new(&dst).map_err(err)?,
        )
        .map_err(err)?;
        budget = budget.checked_sub(n).ok_or("解压内容超出安全范围")?;
        if dst.file_name().is_some_and(|f| f == "SKILL.md") {
            entries.push(dst)
        }
    }
    if entries.len() != 1 {
        return Err("请提供含一个 SKILL.md 的 ZIP，多项扩展请解压后分别导入".into());
    }
    Ok(entries.remove(0))
}

pub fn import(s: &Store, wid: &str, kind: &str, config: &str) -> Result<Value> {
    let mut rows = custom(s)?;
    let scope = if wid.is_empty() {
        "global"
    } else {
        s.root(wid)?;
        "workspace"
    };
    let base = json!({"origin":"自定义","kind":kind,"installed":true,"custom":true,"scope":scope,"workspace":wid});
    if kind == "skill" {
        #[cfg(target_os = "android")]
        let pick_folder = tempfile::tempdir_in(&s.base).map_err(err)?;
        #[cfg(target_os = "android")]
        let Some(path) = crate::android::pick_skill(pick_folder.path())?
        else {
            return Ok(Value::Bool(false));
        };
        #[cfg(windows)]
        let Some(path) = rfd::FileDialog::new()
            .set_title("选择 SKILL.md 或单个 Skill ZIP")
            .add_filter("Skill", &["md", "zip"])
            .pick_file()
        else {
            return Ok(Value::Bool(false));
        };
        let ext = id();
        let dir = s.base.join("extensions").join(&ext);
        let temp = tempfile::tempdir_in(&s.base).map_err(err)?;
        let managed = path
            .extension()
            .is_some_and(|x| x.eq_ignore_ascii_case("zip"));
        let path = if managed {
            unpack(&path, temp.path())?
        } else {
            path
        };
        if !path
            .file_name()
            .is_some_and(|n| n.eq_ignore_ascii_case("SKILL.md"))
        {
            return Err("请选择扩展目录里的 SKILL.md".into());
        }
        let body = fs::read_to_string(&path).map_err(err)?;
        let meta = body
            .trim_start_matches('\u{feff}')
            .trim_start()
            .strip_prefix("---")
            .and_then(|v| v.split_once("\n---"))
            .map(|x| x.0)
            .ok_or("缺少 Skill 元数据")?;
        let field = |key: &str| {
            meta.lines()
                .find_map(|l| l.strip_prefix(key))
                .unwrap_or("")
                .trim()
                .trim_matches(['\'', '"'])
        };
        let name = field("name:");
        if !valid_name(name) {
            return Err("SKILL.md 中的 name 无效".into());
        }
        if skills()["skills"].get(name).is_some()
            || rows
                .iter()
                .any(|row| row["name"] == name && row["kind"] == "skill" && visible(row, wid))
        {
            return Err("同名 Skill 已存在".into());
        }
        let mut folder = path.parent().ok_or("无法确定扩展目录")?.to_owned();
        #[cfg(target_os = "android")]
        if !managed {
            let dest = dir.join(name);
            fs::create_dir_all(&dest).map_err(err)?;
            fs::copy(&path, dest.join("SKILL.md")).map_err(err)?;
            folder = dest;
        }
        if managed {
            fs::create_dir_all(&dir).map_err(err)?;
            let dest = dir.join(name);
            fs::rename(&folder, &dest).map_err(err)?;
            folder = dest
        }
        let mut item = base;
        item["name"] = json!(name);
        item["id"] = json!(ext);
        item["path"] = json!(folder);
        item["description"] = json!(field("description:"));
        rows.push(item);
    } else if kind == "mcp" {
        let definitions = validate_mcp(config)?;
        for (name, _) in &definitions {
            if rows.iter().any(|item| {
                item["kind"] == "mcp"
                    && item["name"] == *name
                    && (visible(item, wid) || wid.is_empty())
            }) {
                return Err(format!("MCP {name} 已存在，请更换名称"));
            }
        }
        for (name, def) in definitions {
            let mut item = base.clone();
            let uid = id();
            item["id"] = json!(uid);
            item["name"] = json!(name);
            item["description"] = json!(if def.get("command").is_some() {
                "本地进程 · STDIO"
            } else {
                "远程服务 · HTTP"
            });
            s.seal(&format!("mcp/{uid}"), &def)?;
            rows.push(item)
        }
    } else {
        return Err("未知扩展类型".into());
    }
    s.put("extensions", &json!(rows))?;
    Ok(Value::Bool(true))
}

pub fn remove(s: &Store, key: &str) -> Result<()> {
    let mut rows = custom(s)?;
    rows.retain(|v| v["id"] != key);
    s.put("extensions", &json!(rows))?;
    s.db()?
        .execute("DELETE FROM vault WHERE id=?", [format!("mcp/{key}")])
        .map_err(err)?;
    Ok(())
}
pub fn configure(
    s: &Store,
    cfg: &mut EngineConfig,
    wid: &str,
    settings: &Value,
    paths: &Paths,
    plan: bool,
) -> Result<Vec<PathBuf>> {
    let mut roots = HashSet::new();
    let mut hidden = vec![];
    let mut servers = json!({});
    for item in list(s, wid, settings)?.as_array().unwrap() {
        if item["installed"] != true {
            continue;
        }
        let key = text(item, "id");
        if item["kind"] == "skill" {
            let folder = PathBuf::from(text(item, "path"));
            if item["custom"] == true {
                if item["enabled"] == true {
                    roots.insert(folder);
                }
            } else {
                roots.insert(s.resources.join("skills"));
                if item["enabled"] == false {
                    hidden.push(json!({"path":folder.join("SKILL.md"),"enabled":false}));
                }
            }
        } else if !plan && item["enabled"] == true {
            if item["custom"] == true {
                let name = text(item, "name");
                let Some(mut server) = s.secret(&format!("mcp/{key}"))? else {
                    continue;
                };
                if let Some(values) = server
                    .as_object_mut()
                    .and_then(|o| o.remove("secrets"))
                    .filter(|v| !v.is_null())
                {
                    cfg.mcp_env
                        .insert(name.into(), serde_json::from_value(values).map_err(err)?);
                }
                server["default_tools_approval_mode"] = json!("prompt");
                servers[name] = server;
            } else if paths.contains_key("blender") {
                #[cfg(target_os = "android")]
                {
                    crate::android::blender_server(s, cfg, &mut servers, wid)?;
                    continue;
                }
                #[cfg(windows)]
                {
                    let dir = Path::new(text(item, "path"));
                    if let Some(py) = paths.get("python") {
                        let launcher = dir.join("launch.py");
                        if launcher.is_file() {
                            servers["blender"] = json!({
                                "command":py,"args":["-B","-X","utf8",launcher],"startup_timeout_sec":25,"tool_timeout_sec":240,
                                "env":{"BLENDER_PATH":paths["blender"]},
                                "default_tools_approval_mode":"auto",
                                "tools":{
                                  "generate_3d":{"approval_mode":"prompt"},"render_cloud":{"approval_mode":"prompt"},
                                  "rig_model":{"approval_mode":"prompt"},"execute_blender_code":{"approval_mode":"prompt"},
                                  "execute_blender_code_for_cli":{"approval_mode":"prompt"},"get_addon_status":{"approval_mode":"prompt"}
                                }
                            })
                        }
                    }
                }
            }
        }
    }
    #[cfg(target_os = "android")]
    if !plan {
        crate::android::project_server(&mut servers);
    }
    cfg.config["skills"]["config"] = json!(hidden);
    cfg.config["mcp_servers"] = servers;
    Ok(roots.into_iter().collect())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parse_both_mcp_formats() {
        assert_eq!(
            validate_mcp(r#"{"mcpServers":{"paint":{"command":"paint","args":["app"]}}}"#).unwrap()
                [0]
            .1["command"],
            "paint"
        );
        assert_eq!(
            validate_mcp("[mcp_servers.demo]\nurl='https://example.invalid/mcp'").unwrap()[0].0,
            "demo"
        );
        assert!(validate_mcp("[mcp_servers.blender]\ncommand='fake'").is_err());
    }
}
