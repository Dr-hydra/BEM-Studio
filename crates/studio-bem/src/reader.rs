//! Read only the directory first. BEM v1.0–1.6 layout follows the creator
//! specification and Better Endfield's DSH lib/bem/container.js. Never write
//! archive names to disk or open optional HTML/JS, shaders or INI files.
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::PathBuf,
};
use zip::ZipArchive;

const MIB: u64 = 1024 * 1024;
const HEADER_BYTES: usize = 40;
const MAX_MANIFEST: u64 = 4 * MIB;
const MAX_PAYLOAD: u64 = 512 * MIB;
const MAX_COUNT: u32 = 16_384;

pub(crate) enum Source {
    Block {
        offset: u64,
        stored: u64,
        zstd: bool,
    },
    Member(usize),
    Resource {
        root: PathBuf,
        name: String,
    },
}

pub(crate) struct Payload {
    pub source: Source,
    pub bytes: u64,
}
pub(crate) type Inventory = HashMap<u32, Payload>;
pub(crate) struct Package {
    pub manifest: Value,
    pub format: String,
    pub inventory: Inventory,
}

pub(crate) fn msg(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn read_sized(reader: impl Read, size: u64) -> Result<Vec<u8>, String> {
    if size == 0 || size > MAX_PAYLOAD {
        return Err("数据块长度超过 BEM 规范".into());
    }
    let mut data = Vec::with_capacity(size.min(4 * MIB) as usize);
    reader.take(size + 1).read_to_end(&mut data).map_err(msg)?;
    if data.len() as u64 != size {
        return Err("读取到的数据长度与声明不符".into());
    }
    Ok(data)
}

impl Payload {
    pub fn read(&self, mut file: File) -> Result<Vec<u8>, String> {
        match &self.source {
            Source::Block {
                offset,
                stored,
                zstd,
            } => {
                file.seek(SeekFrom::Start(*offset)).map_err(msg)?;
                let block = file.take(*stored);
                if *zstd {
                    let mut decoder = zstd::stream::read::Decoder::new(block).map_err(msg)?;
                    decoder.window_log_max(29).map_err(msg)?;
                    read_sized(decoder, self.bytes)
                } else {
                    read_sized(block, self.bytes)
                }
            }
            Source::Member(n) => {
                let mut archive = ZipArchive::new(file).map_err(msg)?;
                let entry = archive.by_index(*n).map_err(msg)?;
                read_sized(entry, self.bytes)
            }
            Source::Resource { root, name } => {
                read_sized(crate::native::open_local(root, name)?, self.bytes)
            }
        }
    }
}

fn parse_manifest(data: &[u8]) -> Result<Value, String> {
    let mut m: Value = serde_json::from_slice(data).map_err(|e| format!("模型清单不可读：{e}"))?;
    if !m["package_id"].is_string()
        || !m["target"]["components"].is_array()
        || !m["textures"].is_array()
        || !m["meshes"].is_array()
    {
        return Err("缺少 BEM 目标、网格或贴图表".into());
    }
    // The webview only needs static draw and selection data. Keep large rest
    // pose graphs, package UI ids and any unknown metadata out of IPC.
    let obj = m.as_object_mut().ok_or("缺少 BEM 清单")?;
    obj.retain(|k, _| {
        matches!(
            k.as_str(),
            "package_id"
                | "name"
                | "author"
                | "version"
                | "target"
                | "format_version"
                | "meshes"
                | "textures"
                | "texture_slots"
                | "default_appearance_id"
                | "appearances"
                | "option_groups"
                | "component_rules"
                | "selection_constraints"
                | "parameters"
                | "mesh_deformations"
        )
    });
    let target = m["target"].as_object_mut().unwrap();
    target.retain(|k, _| {
        matches!(
            k.as_str(),
            "character_id" | "kind" | "id" | "world_resource" | "components" | "resources"
        )
    });
    for component in m["target"]["components"].as_array_mut().unwrap() {
        let value = component.as_object_mut().ok_or("目标部件格式错误")?;
        value.retain(|k, _| {
            matches!(
                k.as_str(),
                "mesh_name" | "materials" | "resource" | "renderer_path"
            )
        });
    }
    for mesh in m["meshes"].as_array_mut().unwrap() {
        let value = mesh.as_object_mut().ok_or("网格格式错误")?;
        value.remove("bones");
        value.remove("nativeTarget");
    }
    Ok(m)
}

pub(crate) fn size_issue(len: u64) -> Option<String> {
    if len < HEADER_BYTES as u64 {
        Some(format!("文件只有 {len} 字节，BEM 文件头需要 {HEADER_BYTES} 字节。请重新下载或导出完整的模型包。"))
    } else if len > 2048 * MIB {
        Some("文件超过单个 BEM 模型包的 2 GiB 上限。请将模型拆分打包，或从合集中单独取出要查看的模型。".into())
    } else {
        None
    }
}

pub fn read(mut file: File) -> Result<Package, String> {
    let len = file.metadata().map_err(msg)?.len();
    if let Some(hint) = size_issue(len) {
        return Err(hint);
    }
    let mut header = [0u8; HEADER_BYTES];
    file.read_exact(&mut header).map_err(msg)?;
    if header.starts_with(b"PK\x03\x04") {
        file.rewind().map_err(msg)?;
        return read_zip(file);
    }
    let version = u16::from_le_bytes([header[10], header[11]]);
    if &header[..8] != b"BEM\0PKG\0" || header[8..10] != [1, 0] || version > 6 {
        return Err("预览支持 BEM 1.0 至 1.6 成品和单模型 ZIP".into());
    }
    let u32_at = |bytes: &[u8], i| u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap());
    let u64_at = |bytes: &[u8], i| u64::from_le_bytes(bytes[i..i + 8].try_into().unwrap());
    let manifest_len = u64_at(&header, 24);
    let count = u32_at(&header, 32);
    if u32_at(&header, 12) != HEADER_BYTES as u32
        || u64_at(&header, 16) != len
        || u32_at(&header, 36) != 0
        || !(1..=MAX_MANIFEST).contains(&manifest_len)
        || count > MAX_COUNT
    {
        return Err("BEM 文件头、清单或目录长度无效".into());
    }
    let mut offset = HEADER_BYTES as u64 + manifest_len + count as u64 * 32;
    if offset > len {
        return Err("BEM 目录超出文件末尾".into());
    }
    let manifest = parse_manifest(&read_sized((&mut file).take(manifest_len), manifest_len)?)?;
    let mut table = vec![0u8; count as usize * 32];
    file.read_exact(&mut table).map_err(msg)?;
    let mut inventory = Inventory::new();
    for (index, entry) in table.chunks_exact(32).enumerate() {
        let codec = u32_at(entry, 0);
        let stored = u64_at(entry, 16);
        let bytes = u64_at(entry, 24);
        if codec > 1
            || u32_at(entry, 4) != 0
            || u64_at(entry, 8) != offset
            || stored == 0
            || stored > len - offset
            || !(1..=MAX_PAYLOAD).contains(&bytes)
            || (codec == 0 && stored != bytes)
        {
            return Err(format!("BEM 数据块 {index} 的位置或长度无效"));
        }
        let source = Source::Block {
            offset,
            stored,
            zstd: codec == 1,
        };
        inventory.insert(index as u32, Payload { source, bytes });
        offset += stored;
    }
    if offset != len {
        return Err("BEM 文件末尾有未声明的数据".into());
    }
    Ok(Package {
        manifest,
        inventory,
        format: format!("1.{version}"),
    })
}

fn read_zip(file: File) -> Result<Package, String> {
    let mut archive = ZipArchive::new(file).map_err(msg)?;
    if archive.len() > 8192 {
        return Err("ZIP 条目数超过 BEM 规范".into());
    }
    let mut files = HashMap::new();
    let mut roots = HashSet::new();
    for i in 0..archive.len() {
        let entry = archive.by_index_raw(i).map_err(msg)?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().replace('\\', "/");
        if entry.is_symlink()
            || name.contains(':')
            || name.split('/').any(|s| matches!(s, "" | "." | ".."))
        {
            return Err("ZIP 包含无效路径".into());
        }
        if let Some((root, _)) = name.split_once('/') {
            roots.insert(root.to_owned());
        }
        if files.insert(name, (i, entry.size())).is_some() {
            return Err("ZIP 文件名重复".into());
        }
    }
    let prefix = if files.contains_key("manifest.json") {
        String::new()
    } else if roots.len() == 1 {
        format!("{}/", roots.into_iter().next().unwrap())
    } else {
        String::new()
    };
    let &(i, size) = files
        .get(&format!("{prefix}manifest.json"))
        .ok_or("当前 ZIP 不是单模型包。请从合集中选择单独的 BEM 文件")?;
    if size > MAX_MANIFEST {
        return Err("ZIP 清单超过 4 MiB".into());
    }
    let manifest = parse_manifest(&read_sized(archive.by_index(i).map_err(msg)?, size)?)?;
    let format = manifest["format_version"]
        .as_str()
        .unwrap_or("ZIP")
        .to_owned();
    let mut inventory = Inventory::new();
    for (name, (id, bytes)) in files {
        let Some(relative) = name.strip_prefix(&prefix) else {
            continue;
        };
        let Some(num) = relative
            .strip_prefix("payloads/")
            .unwrap_or(relative)
            .strip_suffix(".bin")
        else {
            continue;
        };
        if !num.bytes().all(|v| v.is_ascii_digit()) {
            continue;
        }
        let Ok(index) = num.parse::<u32>() else {
            continue;
        };
        if index >= MAX_COUNT
            || bytes == 0
            || bytes > MAX_PAYLOAD
            || inventory
                .insert(
                    index,
                    Payload {
                        source: Source::Member(id),
                        bytes,
                    },
                )
                .is_some()
        {
            return Err(format!("ZIP 数据块 {index} 重复或长度无效"));
        }
    }
    Ok(Package {
        manifest,
        format,
        inventory,
    })
}
