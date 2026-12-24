fn main() {
    println!("cargo:rerun-if-env-changed=BEM_STUDIO_REPOSITORY");
    tauri_build::build()
}
