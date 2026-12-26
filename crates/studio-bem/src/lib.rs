//! Studio's read-only BEM bridge. File authorization belongs to the host.
#![forbid(unsafe_code)]

mod cli;
#[cfg(target_os = "android")]
pub use cli::run_prepared;
pub use cli::{inspect, locate, validate};

mod native;
mod reader;
mod texture;
use reader::{msg, Inventory};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    env,
    fs::{File, Metadata},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::SystemTime,
};
use texture::Texture;

struct Snapshot {
    stamp: String,
    path: PathBuf,
    size: u64,
    modified: SystemTime,
    inventory: Inventory,
    textures: Vec<Option<Texture>>,
}

impl Snapshot {
    fn check(&self, meta: &Metadata) -> Result<(), String> {
        if !meta.is_file()
            || meta.len() != self.size
            || meta.modified().map_err(msg)? != self.modified
        {
            return Err("预览期间文件已修改，请刷新预览".into());
        }
        Ok(())
    }
}

// Only directory entries and dimensions are retained. Payload bytes and file
// handles never remain in this cache. Multiple in-flight views can coexist.
static SNAPSHOTS: Mutex<VecDeque<Arc<Snapshot>>> = Mutex::new(VecDeque::new());
static LAST_ID: AtomicU64 = AtomicU64::new(1);

pub fn preview(path: &Path) -> Result<Value, String> {
    let dir = env::var_os("BEM_PREVIEW_RESOURCES").map(PathBuf::from);
    let platform = env::var("BEM_PREVIEW_PLATFORM").unwrap_or_else(|_| "windows".to_owned());
    load(path, dir.as_deref(), &platform)
}

pub fn preview_with_resources(
    path: &Path,
    resources: &Path,
    platform: &str,
) -> Result<Value, String> {
    load(path, Some(resources), platform)
}

fn load(path: &Path, resources: Option<&Path>, platform: &str) -> Result<Value, String> {
    let path = path.canonicalize().map_err(msg)?;
    if !path.is_file() {
        return Err("请选择模型文件".into());
    }
    let file = File::open(&path).map_err(msg)?;
    let meta = file.metadata().map_err(msg)?;
    let mut pkg = reader::read(file)?;
    let native = match resources {
        Some(root) => native::complete(&mut pkg, root, platform)
            .unwrap_or_else(|message| json!({"status":"invalid","message":message})),
        None => json!({"status":"unavailable"}),
    };
    let textures = pkg.manifest["textures"]
        .as_array()
        .unwrap()
        .iter()
        .map(Texture::parse)
        .collect();
    let entry = Arc::new(Snapshot {
        stamp: LAST_ID.fetch_add(1, Ordering::Relaxed).to_string(),
        size: meta.len(),
        modified: meta.modified().map_err(msg)?,
        path,
        inventory: pkg.inventory,
        textures,
    });
    entry.check(&entry.path.metadata().map_err(msg)?)?;
    let mut result = json!({"stamp":entry.stamp,"format":pkg.format,"native":native});
    result["manifest"] = pkg.manifest;
    let mut snapshots = SNAPSHOTS.lock().map_err(msg)?;
    snapshots.push_front(entry);
    snapshots.truncate(if cfg!(target_os = "android") { 2 } else { 12 });
    Ok(result)
}

/// A snapshot id alone never grants file access. The Tauri host must validate
/// the path again before each call. The UI cannot supply arbitrary offsets or
/// texture dimensions. None returns the original bytes, Some(i) requests RGBA.
pub fn payload(
    path: &Path,
    stamp: &str,
    index: u32,
    texture: Option<u32>,
) -> Result<Vec<u8>, String> {
    let path = path.canonicalize().map_err(msg)?;
    let snapshot = SNAPSHOTS
        .lock()
        .map_err(msg)?
        .iter()
        .find(|s| s.stamp == stamp && s.path == path)
        .cloned()
        .ok_or("预览已失效，请重新打开模型")?;
    let file = File::open(path).map_err(msg)?;
    snapshot.check(&file.metadata().map_err(msg)?)?;
    let entry = snapshot.inventory.get(&index).ok_or("预览数据块不存在")?;
    if let Some(i) = texture {
        let descriptor = snapshot
            .textures
            .get(i as usize)
            .and_then(Option::as_ref)
            .filter(|t| t.payload == index)
            .ok_or("贴图与数据块不匹配")?;
        let data = entry.read(file)?;
        std::panic::catch_unwind(|| descriptor.rgba(data)).map_err(|_| "贴图解码失败")?
    } else {
        entry.read(file)
    }
}
