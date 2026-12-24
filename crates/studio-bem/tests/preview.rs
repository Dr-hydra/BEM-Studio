//! Small generated containers exercise the bridge, including hostile headers.
//! No game data or licensed character packages are part of the tests.
use serde_json::{json, Value};
use std::{
    fs::{self, File},
    io::Write,
};
use studio_bem::{payload, preview, preview_with_resources};
use tempfile::tempdir;

fn manifest() -> Value {
    json!({
        "package_id":"studio.synthetic",
        "target":{"character_id":"sample","components":[{"mesh_name":"hat","materials":["cloth"]}]},
        "meshes":[],"textures":[{"payload":0,"width":4,"height":4,"format":10}],
        "component_rules":[{"target":0,"candidates":[{"operation":"keep"}]}]
    })
}

fn binary(data: &Value, raw: &[u8]) -> Vec<u8> {
    let encoded = zstd::encode_all(raw, 1).unwrap();
    let manifest = serde_json::to_vec(data).unwrap();
    let offset = 40 + manifest.len() as u64 + 32;
    let mut b = b"BEM\0PKG\0".to_vec();
    b.extend(1u16.to_le_bytes());
    b.extend(6u16.to_le_bytes());
    b.extend(40u32.to_le_bytes());
    b.extend((offset + encoded.len() as u64).to_le_bytes());
    b.extend((manifest.len() as u64).to_le_bytes());
    b.extend(1u32.to_le_bytes());
    b.extend(0u32.to_le_bytes());
    b.extend(manifest);
    b.extend(1u32.to_le_bytes());
    b.extend(0u32.to_le_bytes());
    b.extend(offset.to_le_bytes());
    b.extend((encoded.len() as u64).to_le_bytes());
    b.extend((raw.len() as u64).to_le_bytes());
    b.extend(encoded);
    b
}

#[test]
fn streamed_payloads_are_bound_to_the_file_and_declared_lengths() {
    let root = tempdir().unwrap();
    let path = root.path().join("春装.bem");
    let other = root.path().join("另一包.bem");
    let data = [0u8, 248, 0, 0, 0, 0, 0, 0]; // DXT1 red block
    let mut bytes = binary(&manifest(), &data);
    fs::write(&path, &bytes).unwrap();
    fs::write(&other, &bytes).unwrap();
    let m = preview(&path).unwrap();
    let id = m["stamp"].as_str().unwrap();
    assert_eq!(m["format"], "1.6");
    assert_eq!(payload(&path, id, 0, None).unwrap(), data);
    let pixels = payload(&path, id, 0, Some(0)).unwrap();
    assert_eq!(pixels.len(), 64);
    assert!(pixels[0] > 240 && pixels[1] == 0 && pixels[2] == 0 && pixels[3] == 255);
    assert!(payload(&path, id, 0, Some(1)).is_err());
    assert!(payload(&other, id, 0, None).is_err());
    let table = 40 + serde_json::to_vec(&manifest()).unwrap().len();
    bytes[table + 24..table + 32].copy_from_slice(&1u64.to_le_bytes());
    fs::write(&path, &bytes).unwrap();
    let stale = preview(&path).unwrap();
    assert!(payload(&path, stale["stamp"].as_str().unwrap(), 0, None).is_err());
    bytes[table + 8..table + 16].copy_from_slice(&u64::MAX.to_le_bytes());
    fs::write(&path, &bytes).unwrap();
    assert!(preview(&path).is_err());
    fs::write(&path, [0u8; 19]).unwrap();
    let message = preview(&path).unwrap_err();
    assert!(message.contains("19 字节") && message.contains("40 字节") && !message.contains("GiB"));
    assert!(payload(&path, id, 0, None).is_err());
}

#[test]
fn wrapped_zip_is_read_only_and_ignores_ui() {
    use zip::{write::SimpleFileOptions, ZipWriter};
    let root = tempdir().unwrap();
    for bad in [false, true] {
        let path = root.path().join("样本.zip");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        for (key, value) in [
            (
                "package/manifest.json",
                serde_json::to_vec(&manifest()).unwrap(),
            ),
            ("package/payloads/0000.bin", vec![7; 8]),
            (
                if bad {
                    "package/../invalid"
                } else {
                    "package/ui/index.html"
                },
                b"<script>fail()</script>".to_vec(),
            ),
        ] {
            writer
                .start_file(key, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(&value).unwrap();
        }
        drop(writer.finish().unwrap());
        if bad {
            assert!(preview(&path).is_err());
            continue;
        }
        let scene = preview(&path).unwrap();
        assert_eq!(
            payload(&path, scene["stamp"].as_str().unwrap(), 0, None).unwrap(),
            vec![7; 8]
        );
        assert!(!scene.to_string().contains("script"));
        assert_eq!(root.path().read_dir().unwrap().count(), 1);
    }
}

#[test]
fn optional_native_completion_requires_a_unique_renderer_and_matching_materials() {
    let root = tempdir().unwrap();
    let file = root.path().join("demo.bem");
    let path = root.path().join("preview");
    let folder = path.join("sample");
    fs::create_dir_all(&folder).unwrap();
    let index = json!({"schemaVersion":1,"characters":[{
        "character":"sample","path":"sample","resourceRoots":["sample_postmodel"]
    }]})
    .to_string();
    let data = json!({
        "schema":1,"kind":"native-head-preview-prototype","character":"sample",
        "renderers":[{"name":"hat","resource_root":"sample_postmodel","previewMesh":0,
            "materials":[{"slot":0,"name":"cloth","textures":[]}]}],
        "meshes":[{"vertex_count":3,"submeshes":[{"index_count":3,"topology":"Triangles"}],
            "payloads":{"positions":"positions.bin","uvs":"uvs.bin","indices":"indices.bin"}}]
    })
    .to_string();
    fs::write(path.join("characters.json"), &index).unwrap();
    fs::write(folder.join("pack.json"), &data).unwrap();
    fs::write(folder.join("positions.bin"), [1; 36]).unwrap();
    fs::write(
        path.join("manifest.json"),
        json!({
            "schemaVersion":1,"kind":"betterendfield-resource-pack","packageType":"preview",
            "platform":"windows","version":"1.0.0.0",
            "files":{"characters.json":index.len(),"sample/pack.json":data.len(),
                "sample/positions.bin":36,"sample/uvs.bin":24,"sample/indices.bin":12}
        })
        .to_string(),
    )
    .unwrap();
    let mut m = manifest();
    fs::write(&file, binary(&m, &[1; 8])).unwrap();
    let s = preview_with_resources(&file, &path, "windows").unwrap();
    let positions = s["manifest"]["meshes"][0]["streams"][0]["payload"]
        .as_u64()
        .unwrap() as u32;
    assert_eq!(
        payload(&file, s["stamp"].as_str().unwrap(), positions, None).unwrap(),
        vec![1; 36]
    );
    m["target"]["components"][0]["materials"] = json!(["wrong"]);
    fs::write(&file, binary(&m, &[1; 8])).unwrap();
    let s = preview_with_resources(&file, &path, "windows").unwrap();
    assert_eq!(s["native"]["status"], "unmatched");
    assert_eq!(s["manifest"]["meshes"], json!([]));
}
