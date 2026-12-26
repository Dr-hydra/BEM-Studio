//! Android ships ELF files inside the APK's native library directory. PRoot
//! supplies a Linux filesystem for the upstream musl client and Python.
//! This is a compatibility layer, not a command sandbox.
use std::{
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Clone)]
pub struct AndroidRuntime {
    pub libraries: PathBuf,
    pub resources: PathBuf,
    pub home: PathBuf,
    pub extensions: PathBuf,
    pub preview: Option<PathBuf>,
}

impl AndroidRuntime {
    pub fn command(&self, cwd: &Path, program: &str) -> Result<Command, String> {
        let fs = self.resources.join("linux");
        let exe = self.libraries.join("libstudio_proot.so");
        if !exe.is_file() || !fs.join("etc/passwd").is_file() {
            return Err("手机运行环境尚未就绪，请在设置中重新准备".into());
        }
        let mut c = Command::new(exe);
        c.current_dir(cwd)
            .env_clear()
            .args(["--kill-on-exit", "-0", "-r"])
            .arg(&fs)
            .args(["-b", "/dev", "-b", "/proc"])
            .arg("-b")
            .arg(format!("{}:/.studio-lib", self.libraries.display()))
            .arg("-b")
            .arg(format!("{}/bem-tools:/opt/bem", self.resources.display()))
            .arg("-b")
            .arg(format!(
                "{}/blender-community:/opt/studio",
                self.resources.display()
            ));
        // Codex resolves /proc/self/exe and locates its helpers relative to
        // the canonical bin/ directory. Bind each file at its package name.
        // PRoot's trailing ! preserves the alias even with the symlinks in
        // older runtime snapshots, whose targets live under /.studio-lib.
        for (library, guest) in [
            ("libstudio_codex.so", "bin/codex"),
            ("libstudio_code.so", "bin/codex-code-mode-host"),
            ("libstudio_bwrap.so", "codex-resources/bwrap"),
            ("libstudio_rg.so", "codex-path/rg"),
        ] {
            c.arg("-b").arg(format!(
                "{}/{}:/opt/codex/{}!",
                self.libraries.display(),
                library,
                guest
            ));
        }
        let headless = self.resources.join("blender-headless.json").is_file()
            && self.libraries.join("libstudio_blender.so").is_file();
        if headless {
            // Resolve blender's binary path in the guest so its own resource
            // discovery and any child process see the same executable name.
            c.arg("-b").arg(format!(
                "{}/libstudio_blender.so:/usr/bin/blender-headless!",
                self.libraries.display()
            ));
            let user = self
                .resources
                .parent()
                .ok_or("无法定位 Blender 用户目录")?
                .join("blender-user");
            if user.is_dir() {
                c.arg("-b")
                    .arg(format!("{}:/root/.config/blender/5.1", user.display()));
            }
        }
        for path in [
            cwd,
            self.home.as_path(),
            &self.extensions,
            &self.resources.join("skills"),
        ]
        .into_iter()
        .chain(self.preview.as_deref())
        {
            if !path.is_absolute() || path.as_os_str().to_string_lossy().contains(':') {
                return Err("工程路径不能包含冒号，请改用其他工程名".into());
            }
            if path.is_dir() {
                // Preserve absolute paths across the RPC boundary.
                c.arg("-b").arg(path);
            }
        }
        c.arg("-w").arg(cwd).args([
            "/usr/bin/env",
            "-u",
            "LD_LIBRARY_PATH",
            "-u",
            "PROOT_LOADER",
            "-u",
            "PROOT_TMP_DIR",
            "-u",
            "PROOT_DONT_SHARE_LIBANDROID_SHMEM",
            "HOME=/root",
            "SHELL=/bin/bash",
            "TMPDIR=/tmp",
            "USER=root",
            "LANG=C.UTF-8",
            "LC_ALL=C.UTF-8",
            "PATH=/usr/bin:/bin:/opt/codex/bin:/opt/codex/codex-path",
            "SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt",
            "PYTHONDONTWRITEBYTECODE=1",
            "PYTHONUTF8=1",
            "PYTHONHOME=/usr",
            "BEM_CLI=/opt/bem/bem_tool.py",
        ]);
        if headless {
            c.args([
                "BEM_HEADLESS_BLENDER=/usr/bin/blender-headless",
                "BLENDER_SYSTEM_RESOURCES=/usr/share/blender/5.1",
                "BLENDER_SYSTEM_DATAFILES=/usr/share/blender/5.1/datafiles",
                "BLENDER_SYSTEM_SCRIPTS=/usr/share/blender/5.1/scripts",
                "BLENDER_SYSTEM_PYTHON=/usr",
                "BLENDER_USER_RESOURCES=/root/.config/blender/5.1",
                "XDG_CACHE_HOME=/tmp",
                "PYTHONPATH=/usr/lib/python3.14/site-packages",
                "OPENBLAS_NUM_THREADS=1",
                "OMP_NUM_THREADS=2",
            ]);
        }
        c.arg(program);
        self.environment(&mut c);
        Ok(c)
    }

    pub(crate) fn environment(&self, c: &mut Command) {
        c.env(
            "LD_LIBRARY_PATH",
            format!(
                "{}:{}/android-libs",
                self.libraries.display(),
                self.resources.display()
            ),
        )
        .env("PROOT_LOADER", self.libraries.join("libstudio_loader.so"))
        .env("PROOT_DONT_SHARE_LIBANDROID_SHMEM", "1")
        .env("PROOT_TMP_DIR", self.resources.join("tmp"));
    }
}
