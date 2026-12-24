//! Optional local keep-geometry completion. Matches the exact identities used
//! in Better Endfield's DSH lib/bem/{resources,native}.js. Paths come from
//! the separately configured inventory and never from the BEM being viewed.
use crate::reader::{msg, Inventory, Package, Payload, Source};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
};

pub fn open_local(root: &Path, name: &str) -> Result<File, String> {
    let invalid = "原生预览资源路径无效";
    if name.contains(['\\', ':']) || name.split('/').any(|v| matches!(v, "" | "." | "..")) {
        return Err(invalid.into());
    }
    let path = root.join(name).canonicalize().map_err(msg)?;
    if !path.starts_with(root) || !path.is_file() {
        return Err(invalid.into());
    }
    File::open(path).map_err(msg)
}

const JSON_LIMIT: u64 = 8 * 1024 * 1024;

fn read_json(root: &Path, name: &str) -> Result<Value, String> {
    let file = open_local(root, name)?;
    if file.metadata().map_err(msg)?.len() > JSON_LIMIT {
        return Err("预览资源索引过大".into());
    }
    serde_json::from_reader(std::io::BufReader::new(file.take(JSON_LIMIT))).map_err(msg)
}

fn version(v: &str) -> Option<[u32; 4]> {
    v.split('.')
        .map(str::parse)
        .collect::<Result<Vec<u32>, _>>()
        .ok()?
        .try_into()
        .ok()
}

fn resolve(dir: &Path, platform: &str) -> Result<PathBuf, String> {
    if !matches!(platform, "windows" | "android") {
        return Err("请选择 Windows 或 Android 预览资源".into());
    }
    let root = dir.canonicalize().map_err(msg)?;
    if root.join("manifest.json").is_file() {
        return Ok(root);
    }
    let folder = root.join("preview").join(platform);
    let pin = if root.join("state.json").is_file() {
        let state = read_json(&root, "state.json")?;
        let key = format!("preview.{platform}");
        state[key].as_str().map(str::to_owned)
    } else {
        None
    };
    let target = if let Some(pin) = pin {
        version(&pin).ok_or("预览资源版本号不正确")?;
        pin
    } else {
        fs::read_dir(&folder)
            .map_err(msg)?
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                entry.file_type().ok()?.is_dir().then_some(())?;
                Some((version(&name)?, name))
            })
            .max()
            .ok_or("未找到预览资源")?
            .1
    };
    let resolved = folder.join(target).canonicalize().map_err(msg)?;
    if !resolved.starts_with(&root) {
        return Err("预览资源目录无效".into());
    }
    Ok(resolved)
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

#[derive(Default)]
struct Extra {
    missing_textures: usize,
    by_file: HashMap<String, u32>,
    textures: HashMap<String, u32>,
    entries: Inventory,
    meta: Vec<Value>,
    meshes: Vec<Value>,
    bindings: HashMap<usize, Value>,
}

struct Pack<'a> {
    root: &'a Path,
    files: &'a Value,
    prefix: &'a str,
    data: &'a Value,
    first_texture: usize,
}

impl Pack<'_> {
    fn payload(&self, extra: &mut Extra, name: &Value, size: Option<u64>) -> Result<u32, String> {
        let name = format!("{}/{}", self.prefix, name.as_str().ok_or("缺少资源文件名")?);
        if !name.ends_with(".bin") {
            return Err("预览资源后缀错误".into());
        }
        let bytes = self.files[&name].as_u64().ok_or("文件未列入原生资源清单")?;
        if bytes == 0 || bytes > 64 * 1024 * 1024 || size.is_some_and(|n| bytes != n) {
            return Err("预览数据长度与清单不符".into());
        }
        if let Some(&id) = extra.by_file.get(&name) {
            return Ok(id);
        }
        let id = 16384 + extra.entries.len() as u32;
        let source = Source::Resource {
            root: self.root.to_owned(),
            name: name.clone(),
        };
        extra.entries.insert(id, Payload { source, bytes });
        extra.by_file.insert(name, id);
        Ok(id)
    }

    fn texture(&self, extra: &mut Extra, binding: &Value) -> Result<u32, String> {
        let native_id = binding["id"].as_str().ok_or("缺少原生贴图索引")?;
        let key = format!("{}:{native_id}", self.prefix);
        if let Some(id) = extra.textures.get(&key) {
            return Ok(*id);
        }
        let texture = list(&self.data["textures"])
            .iter()
            .find(|v| v["id"] == native_id)
            .ok_or("原生贴图不在索引中")?;
        let format = match texture["format"].as_str() {
            Some("RGBA32") => 4,
            Some("BC7") => 25,
            Some("ASTC_6x6") => 50,
            _ => return Err("预览包贴图格式不支持".into()),
        };
        let id = self.first_texture + extra.meta.len();
        let payload = self.payload(extra, &texture["payload"], texture["bytes"].as_u64())?;
        let row = json!({
            "original_name":texture["name"], "format":format,"width":texture["width"],
            "height":texture["height"],"mips":texture["mips"],"srgb":texture["srgb"]!=false,
            "payload":payload,
        });
        crate::texture::Texture::parse(&row).ok_or("原生贴图尺寸异常")?;
        extra.meta.push(row);
        extra.textures.insert(key, id as u32);
        Ok(id as u32)
    }

    fn bind(
        &self,
        extra: &mut Extra,
        index: usize,
        renderer: &Value,
        keep: bool,
    ) -> Result<(), String> {
        let mut materials = Vec::new();
        let mut projected = false;
        for material in list(&renderer["materials"]) {
            projected |= list(&material["shader"]["asset_paths"]).iter().any(|p| {
                p.as_str()
                    .is_some_and(|s| s.contains("overlayshadow.shader"))
            });
            let mut entry = Value::Null;
            if let Some(binding) = list(&material["textures"])
                .iter()
                .find(|v| v["property"] == "_BaseMap" && v["id"].is_string())
            {
                let Ok(texture) = self.texture(extra, binding) else {
                    // A broken optional texture must not remove an otherwise usable mesh.
                    extra.missing_textures += 1;
                    materials.push(Value::Null);
                    continue;
                };
                entry = json!({"texture":texture, "uv":[
                    binding["scale"]["X"].as_f64().unwrap_or(1.),binding["scale"]["Y"].as_f64().unwrap_or(1.),
                    binding["offset"]["X"].as_f64().unwrap_or(0.),binding["offset"]["Y"].as_f64().unwrap_or(0.)
                ]});
            }
            materials.push(entry);
        }
        extra.bindings.insert(index, Value::Array(materials));
        if !keep || projected {
            return Ok(());
        }
        let mesh =
            &self.data["meshes"][renderer["previewMesh"].as_u64().ok_or("缺少原生几何")? as usize];
        let vertices = mesh["vertex_count"]
            .as_u64()
            .filter(|n| (1..=1_048_576).contains(n))
            .ok_or("无效原生顶点数")?;
        let files = &mesh["payloads"];
        let positions = self.payload(extra, &files["positions"], Some(vertices * 12))?;
        let uvs = self.payload(extra, &files["uvs"], Some(vertices * 8))?;
        let mut first = 0u64;
        let mut draws = Vec::new();
        for (slot, sub) in list(&mesh["submeshes"]).iter().enumerate() {
            let count = sub["index_count"]
                .as_u64()
                .filter(|n| *n > 0 && *n <= 16_777_216 && n % 3 == 0)
                .ok_or("原生索引长度不正确")?;
            if sub["topology"].as_str().is_some_and(|s| s != "Triangles") {
                return Err("原生几何并非三角面".into());
            }
            draws.push(json!({"start":first,"count":count,"material_slot":slot,
                "material_component":index,"material_name":renderer["materials"][slot]["name"],"textures":[]}));
            first += count;
        }
        let indices = self.payload(extra, &files["indices"], Some(first * 4))?;
        extra.meshes.push(json!({
            "nativeTarget":index,"vertex_count":vertices,"index_size":4,
            "indices":indices,"index_count":first,"draws":draws,
            "streams":[{"stride":12,"payload":positions},{"stride":8,"payload":uvs}],
            "attributes":[[0,0,3,0,0],[4,0,2,1,0]]
        }));
        Ok(())
    }
}

fn matching(component: &Value, renderer: &Value, resource: Option<&Value>, legacy: &str) -> bool {
    if !component["mesh_name"].is_string() || renderer["name"] != component["mesh_name"] {
        return false;
    }
    if let Some(resource) = resource {
        let prefix = format!("{}/", renderer["resource_root"].as_str().unwrap_or(""));
        let path = renderer["path"].as_str().unwrap_or("");
        if component["renderer_path"] != path.strip_prefix(&prefix).unwrap_or(path)
            || !list(&renderer["resource_asset_paths"]).contains(&resource["asset_path"])
        {
            return false;
        }
    } else if renderer["resource_root"] != legacy {
        return false;
    }
    let a = list(&component["materials"]);
    let b = list(&renderer["materials"]);
    !a.is_empty()
        && a.len() == b.len()
        && a.iter()
            .zip(b)
            .enumerate()
            .all(|(i, (name, mat))| mat["slot"] == i && mat["name"] == *name)
}

fn may_keep(m: &Value, index: usize) -> bool {
    if let Some(rule) = list(&m["component_rules"])
        .iter()
        .find(|r| r["target"] == index)
    {
        return list(&rule["candidates"])
            .iter()
            .any(|op| op["operation"] == "keep");
    }
    list(&m["appearances"]).iter().any(|a| {
        list(&a["components"])
            .iter()
            .find(|c| c["target"] == index)
            .is_none_or(|c| c["operation"] == "keep")
    })
}

pub fn complete(pkg: &mut Package, dir: &Path, platform: &str) -> Result<Value, String> {
    let root = resolve(dir, platform)?;
    let pack = read_json(&root, "manifest.json")?;
    if pack["schemaVersion"] != 1
        || pack["kind"] != "betterendfield-resource-pack"
        || pack["packageType"] != "preview"
        || pack["platform"] != platform
        || version(pack["version"].as_str().unwrap_or("")).is_none()
    {
        return Err("预览资源与所选平台或格式不匹配".into());
    }
    let files = &pack["files"];
    let read = |name: &str| -> Result<Value, String> {
        let size = open_local(&root, name)?.metadata().map_err(msg)?.len();
        if files[name] != size {
            return Err("预览索引与清单不符".into());
        }
        read_json(&root, name)
    };
    let index = read("characters.json")?;
    if index["schemaVersion"] != 1 {
        return Err("原生角色清单版本不兼容".into());
    }
    let m = &mut pkg.manifest;
    let target = &m["target"];
    let character = target["character_id"]
        .as_str()
        .or_else(|| target["id"].as_str())
        .unwrap_or("");
    let fallback = format!("{character}_postmodel");
    let legacy = target["world_resource"].as_str().unwrap_or(&fallback);
    let mut packs = HashMap::new();
    let mut extra = Extra::default();
    let mut skipped = 0;
    for (i, c) in list(&target["components"]).iter().enumerate() {
        let resources = list(&target["resources"]);
        let resource = resources.iter().find(|r| r["id"] == c["resource"]);
        if !resources.is_empty() && resource.is_none() {
            continue;
        }
        let mut entries = list(&index["characters"]).iter().filter(|e| {
            e["character"] == character
                && match resource {
                    Some(r) => list(&e["assetPaths"]).contains(&r["asset_path"]),
                    None => list(&e["resourceRoots"]).iter().any(|v| v == legacy),
                }
        });
        let Some(row) = entries.next() else { continue };
        if entries.next().is_some() {
            skipped += 1;
            continue;
        }
        let prefix = row["path"].as_str().ok_or("缺少角色预览路径")?;
        if !packs.contains_key(prefix) {
            let data = read(&format!("{prefix}/pack.json"))?;
            if data["schema"] != 1
                || data["kind"] != "native-head-preview-prototype"
                || data["character"] != character
            {
                return Err("原生角色预览清单不匹配".into());
            }
            packs.insert(prefix, data);
        }
        let data = &packs[prefix];
        let local = Pack {
            root: &root,
            files,
            prefix,
            data,
            first_texture: list(&m["textures"]).len(),
        };
        let mut matches = list(&data["renderers"])
            .iter()
            .filter(|renderer| matching(c, renderer, resource, legacy));
        let Some(renderer) = matches.next() else {
            skipped += 1;
            continue;
        };
        if matches.next().is_some() || local.bind(&mut extra, i, renderer, may_keep(m, i)).is_err()
        {
            skipped += 1;
        }
    }

    let count = extra.meshes.len();
    let status = if extra.bindings.is_empty() {
        "unmatched"
    } else if skipped > 0 || extra.missing_textures > 0 {
        "partial"
    } else {
        "ready"
    };
    for (index, materials) in extra.bindings {
        m["target"]["components"][index]["nativeMaterials"] = materials;
    }
    m["textures"].as_array_mut().unwrap().extend(extra.meta);
    m["meshes"].as_array_mut().unwrap().extend(extra.meshes);
    pkg.inventory.extend(extra.entries);
    Ok(
        json!({"status":status,"version":pack["version"],"meshes":count,"skipped":skipped,
        "missingTextures":extra.missing_textures}),
    )
}
