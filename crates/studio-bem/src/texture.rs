//! Optional CPU fallback for GPU formats the current WebView cannot upload.
use serde_json::Value;

pub struct Texture {
    pub payload: u32,
    width: usize,
    height: usize,
    format: u32,
}

impl Texture {
    pub fn parse(value: &Value) -> Option<Self> {
        let width = usize::try_from(value.get("width")?.as_u64()?).ok()?;
        let height = usize::try_from(value.get("height")?.as_u64()?).ok()?;
        if width == 0 || height == 0 || width > 32768 || height > 32768 {
            return None;
        }
        Some(Self {
            payload: value.get("payload")?.as_u64()?.try_into().ok()?,
            format: value.get("format")?.as_u64()?.try_into().ok()?,
            width,
            height,
        })
    }

    pub fn rgba(&self, mut data: Vec<u8>) -> Result<Vec<u8>, String> {
        let (w, h) = (self.width, self.height);
        let pixels = w * h;
        // CPU expansion is only needed when direct block upload isn't available.
        // Avoid allocating a multi-GiB surface for one unusually large texture.
        if pixels > 8192 * 8192 {
            return Err("当前设备无法直接上传这张贴图，CPU 预览展开将超过 256 MiB".into());
        }
        let block = match self.format {
            4 if data.len() >= pixels * 4 => {
                data.truncate(pixels * 4);
                return Ok(data);
            }
            63 if data.len() >= pixels => {
                return Ok(data[..pixels]
                    .iter()
                    .flat_map(|&r| [r, r, r, 255])
                    .collect())
            }
            10 | 12 | 25 | 26 | 27 | 48 => 4,
            49 => 5,
            50 => 6,
            _ => return Err("未知贴图格式或长度异常".into()),
        };
        let bytes = if matches!(self.format, 10 | 26) {
            8
        } else {
            16
        };
        let stride = w.div_ceil(block);
        let level = stride * h.div_ceil(block) * bytes;
        let base = data.get(..level).ok_or("贴图基础层数据不完整")?;
        let mut rgba = vec![0u8; pixels * 4];
        let mut square = [0u32; 36];
        for (i, raw) in base.chunks_exact(bytes).enumerate() {
            use texture2ddecoder::*;
            match self.format {
                10 => decode_bc1_block(raw, &mut square),
                12 => decode_bc3_block(raw, &mut square),
                25 => decode_bc7_block(raw, &mut square),
                26 => decode_bc4_block(raw, &mut square),
                27 => decode_bc5_block(raw, &mut square),
                _ => decode_astc_block(raw, block, block, &mut square),
            }
            let x = i % stride * block;
            let y = i / stride * block;
            for dy in 0..block.min(h - y) {
                for dx in 0..block.min(w - x) {
                    let [b, g, r, a] = square[dy * block + dx].to_le_bytes();
                    let dest = ((y + dy) * w + x + dx) * 4;
                    let color = match self.format {
                        26 => [r, r, r, 255],
                        27 => [r, g, 0, 255],
                        _ => [r, g, b, a],
                    };
                    rgba[dest..dest + 4].copy_from_slice(&color);
                }
            }
        }
        Ok(rgba)
    }
}
