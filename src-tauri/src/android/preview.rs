//! Bound the extra JNI/WebView copies made while moving a decompressed block.
//! There is only one preview in the app and its Android reader is sequential.
use crate::{err, Result};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};

struct Block {
    session: String,
    stamp: String,
    file: PathBuf,
    index: u32,
    texture: Option<u32>,
    bytes: Vec<u8>,
    position: usize,
}

static ACTIVE: Mutex<Option<Block>> = Mutex::new(None);
const STEP: usize = 384 * 1024;

pub fn chunk(
    file: &Path,
    stamp: &str,
    index: u32,
    texture: Option<u32>,
    session: &str,
    offset: i64,
) -> Result<Vec<u8>> {
    let mut slot = ACTIVE.lock().map_err(err)?;
    if offset < 0 {
        if slot.as_ref().is_some_and(|b| b.session == session) {
            slot.take();
        }
        return Ok(Vec::new());
    }
    if offset == 0 {
        slot.take();
        let data = studio_bem::payload(file, stamp, index, texture)?;
        if data.len() > u32::MAX as usize {
            return Err("当前数据块超过 WebView 可寻址长度".into());
        }
        *slot = Some(Block {
            session: session.to_owned(),
            stamp: stamp.to_owned(),
            file: file.to_owned(),
            index,
            texture,
            bytes: data,
            position: 0,
        });
    }
    let block = slot
        .as_mut()
        .filter(|b| {
            b.session == session
                && b.file == file
                && b.stamp == stamp
                && b.index == index
                && b.texture == texture
                && b.position as i64 == offset
        })
        .ok_or("预览数据已切换，请刷新")?;
    let end = (block.position + STEP).min(block.bytes.len());
    let mut piece = Vec::with_capacity(4 + end - block.position);
    piece.extend_from_slice(&(block.bytes.len() as u32).to_le_bytes());
    piece.extend_from_slice(&block.bytes[block.position..end]);
    block.position = end;
    if end == block.bytes.len() {
        slot.take();
    }
    Ok(piece)
}
