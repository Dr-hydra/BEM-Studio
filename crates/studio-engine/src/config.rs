use http::{HeaderName, HeaderValue};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::env;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;
use url::Url;

pub const PROVIDER_ID: &str = "bem_studio";
pub(crate) const PRIVATE: &str = "BEM_STUDIO_PRIVATE_";

pub(crate) fn validate_endpoint(value: &str) -> Result<Url, String> {
    let url = Url::parse(value.trim()).map_err(|_| "服务地址无效")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || url.password().is_some()
        || !url.username().is_empty()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Base URL 应仅包含 HTTP(S) 地址和路径，凭据请单独填写".into());
    }
    Ok(url)
}

/// A Responses endpoint. Deliberately neither Debug nor Serialize.
pub struct Provider {
    pub base_url: String,
    pub api_key: String,
    pub headers: BTreeMap<String, String>,
}

impl Provider {
    /// An empty key is allowed for local servers that do not require authentication.
    pub fn new(base_url: impl Into<String>, api_key: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into(),
            api_key: api_key.into(),
            headers: BTreeMap::new(),
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        let url = validate_endpoint(&self.base_url)?;
        if url.scheme() == "http"
            && !(self.api_key.is_empty() && self.headers.is_empty())
            && !matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
        {
            return Err("远程模型服务带凭据时需要 HTTPS".into());
        }
        let mut seen = HashSet::new();
        for (name, value) in &self.headers {
            let name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| "请求头名称无效")?;
            if matches!(
                name.as_str(),
                "host" | "content-length" | "transfer-encoding" | "connection"
            ) || (name.as_str() == "authorization" && !self.api_key.trim().is_empty())
                || !seen.insert(name)
            {
                return Err("请求头重复或与内置请求头冲突".into());
            }
            HeaderValue::from_str(value).map_err(|_| "请求头包含无效字符")?;
        }
        HeaderValue::from_str(&self.api_key).map_err(|_| "API Key 包含无效字符")?;
        Ok(())
    }
}

/// The host must supply a private directory outside the working tree as home.
/// Only trusted Rust code should populate config/env or choose the executable.
pub struct EngineConfig {
    #[cfg(target_os = "android")]
    pub android: Option<crate::AndroidRuntime>,
    pub executable: PathBuf,
    pub home: PathBuf,
    pub cwd: PathBuf,
    /// None selects OpenAI with Codex-managed OAuth.
    pub provider: Option<Provider>,
    /// Additional Codex overrides, expressed as a JSON object. No credentials here.
    pub config: Value,
    /// Tool locations and other non-secret environment overrides.
    pub env: BTreeMap<String, String>,
    /// Sensitive environment (stdio) or private HTTP headers, by configured MCP id.
    pub mcp_env: BTreeMap<String, BTreeMap<String, String>>,
    /// Applies only to RPC acknowledgements, not streamed turn duration.
    pub request_timeout: Duration,
}

impl EngineConfig {
    pub fn new(
        executable: impl Into<PathBuf>,
        home: impl Into<PathBuf>,
        cwd: impl Into<PathBuf>,
    ) -> Self {
        Self {
            #[cfg(target_os = "android")]
            android: None,
            executable: executable.into(),
            home: home.into(),
            cwd: cwd.into(),
            provider: None,
            config: json!({}),
            env: BTreeMap::new(),
            mcp_env: BTreeMap::new(),
            request_timeout: Duration::from_secs(90),
        }
    }

    /// Prefer the pinned sidecar or real native npm binary, never a shell shim.
    pub fn discover() -> Option<PathBuf> {
        let mut candidates = Vec::new();
        if let Some(path) = env::var_os("BEM_STUDIO_CODEX") {
            candidates.push(PathBuf::from(path));
        }
        let name = if cfg!(windows) { "codex.exe" } else { "codex" };
        if let Some(app) = env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(Path::to_owned))
        {
            for rel in [
                "codex/bin",
                "codex",
                "resources/codex/bin",
                "resources/codex",
                "",
            ] {
                candidates.push(app.join(rel).join(name));
            }
        }
        #[cfg(windows)]
        if let Some(roaming) = env::var_os("APPDATA") {
            let npm = PathBuf::from(roaming).join("npm/node_modules/@openai");
            for (arch, target) in [("x64", "x86_64"), ("arm64", "aarch64")] {
                let package =
                    format!("codex-win32-{arch}/vendor/{target}-pc-windows-msvc/bin/codex.exe");
                candidates.push(npm.join("codex/node_modules/@openai").join(&package));
                candidates.push(npm.join(package));
            }
        }
        if let Some(path) = env::var_os("PATH") {
            candidates.extend(
                env::split_paths(&path)
                    .filter(|p| p.is_absolute())
                    .map(|p| p.join(name)),
            );
        }
        candidates
            .into_iter()
            .find(|p| p.is_absolute() && p.is_file())
    }

    pub(crate) fn prepare(self) -> Result<Launch, String> {
        if !self.home.is_absolute() || !self.cwd.is_absolute() || !self.executable.is_absolute() {
            return Err("Codex 程序、独立目录和工作区都需使用绝对路径".into());
        }
        if !self.executable.is_file() || !self.cwd.is_dir() {
            return Err("未找到 Codex 程序或工作区".into());
        }
        #[cfg(windows)]
        if !self
            .executable
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
        {
            return Err("请指定原生 codex.exe，不支持 .cmd 或脚本启动器".into());
        }
        fs::create_dir_all(&self.home).map_err(|e| format!("无法创建 Codex 独立目录：{e}"))?;
        let home = self.home.canonicalize().map_err(|e| e.to_string())?;
        let cwd = self.cwd.canonicalize().map_err(|e| e.to_string())?;
        if home.starts_with(&cwd)
            || personal_homes().any(|h| h.canonicalize().ok().as_ref() == Some(&home))
        {
            return Err("请选择独立于工作区和个人 Codex 配置的 Studio 目录".into());
        }
        #[cfg(not(target_os = "android"))]
        let mut cmd = Command::new(&self.executable);
        #[cfg(target_os = "android")]
        let mut cmd = self
            .android
            .as_ref()
            .ok_or("未安装安卓运行环境")?
            .command(&cwd, "/opt/codex/bin/codex")?;
        cmd.arg("app-server")
            .args(["--listen", "stdio://"])
            .current_dir(&self.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        inherit_env(&mut cmd, &self.executable, self.env)?;
        #[cfg(target_os = "android")]
        self.android.as_ref().unwrap().environment(&mut cmd);
        cmd.env("CODEX_HOME", &self.home)
            .env("CODEX_SQLITE_HOME", &self.home);
        let mut config = self.config;
        if !config.is_object()
            || [
                "skills",
                "windows",
                "features",
                "analytics",
                "feedback",
                "mcp_servers",
            ]
            .iter()
            .any(|section| !config[*section].is_null() && !config[*section].is_object())
        {
            return Err("Codex 配置必须是对象".into());
        }
        let mut secrets = Vec::new();
        if let Some(provider) = self.provider {
            provider.validate()?;
            let mut settings = json!({
                "name": "BEM Studio",
                "base_url": provider.base_url.trim().trim_end_matches('/'),
                "wire_api": "responses",
                "supports_websockets": false
            });
            if !provider.api_key.trim().is_empty() {
                let name = format!("{PRIVATE}KEY");
                cmd.env(&name, &provider.api_key);
                settings["env_key"] = json!(name);
                secrets.push(provider.api_key);
            }
            for (index, (header, value)) in provider.headers.into_iter().enumerate() {
                let name = format!("{PRIVATE}HEADER_{index}");
                cmd.env(&name, &value);
                settings["env_http_headers"][header] = json!(name);
                if !value.is_empty() {
                    secrets.push(value);
                }
            }
            config["model_provider"] = json!(PROVIDER_ID);
            config["model_providers"] = json!({ (PROVIDER_ID): settings });
            config["cli_auth_credentials_store"] = json!("ephemeral");
        } else {
            config["model_provider"] = json!("openai");
            config["cli_auth_credentials_store"] = json!("keyring");
        }
        config["mcp_oauth_credentials_store"] = json!("keyring");
        config["analytics"]["enabled"] = json!(false);
        config["feedback"]["enabled"] = json!(false);
        config["check_for_update_on_startup"] = json!(false);
        config["features"]["apps"] = json!(false);
        // Studio owns the extension directory. The built-in discovery path
        // otherwise starts a background Git clone even on the mock endpoint.
        for feature in ["plugins", "remote_plugin", "skill_mcp_dependency_install"] {
            if config["features"][feature].is_null() {
                config["features"][feature] = json!(false);
            }
        }
        config["allow_login_shell"] = json!(false);
        config["shell_environment_policy"] = json!({
            "inherit": "all",
            "ignore_default_excludes": false,
            "exclude": [format!("{PRIVATE}*")]
        });
        for (k, v) in [
            ("web_search", "disabled"),
            ("sandbox_mode", "read-only"),
            ("approval_policy", "on-request"),
        ] {
            if config[k].is_null() {
                config[k] = json!(v);
            }
        }
        #[cfg(windows)]
        if config["windows"]["sandbox"].is_null() {
            if config["features"]["prefer_mxc"].is_null() {
                config["features"]["prefer_mxc"] = json!(true);
            }
            config["windows"]["sandbox"] = json!("unelevated");
        }
        // An explicit CLI override prevents an accidentally inherited trusted
        // project entry from enabling a workspace's hooks or provider settings.
        let mut project_root = self.cwd.as_path();
        for path in self.cwd.ancestors() {
            if path.join(".git").exists() {
                project_root = path;
                break;
            }
        }
        config["projects"] = json!({
            (self.cwd.to_string_lossy()): {"trust_level":"untrusted"},
            (project_root.to_string_lossy()): {"trust_level":"untrusted"}
        });
        isolate_skills(&mut config)?;
        // Explicit MCP env passthrough must not name provider credentials.
        if let Some(servers) = config["mcp_servers"].as_object() {
            for server in servers.values() {
                if ["env_vars", "env_http_headers", "bearer_token_env_var"]
                    .iter()
                    .any(|key| {
                        server[*key]
                            .to_string()
                            .to_ascii_uppercase()
                            .contains(PRIVATE)
                    })
                {
                    return Err("MCP 不能引用 Studio 私有凭据".into());
                }
            }
        }
        crate::mcp::configure(&mut cmd, &mut config, self.mcp_env, &mut secrets)?;
        for (key, value) in config.as_object().unwrap() {
            if value.is_null() {
                continue;
            }
            if !key
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
            {
                return Err("Codex 配置键无效".into());
            }
            let value =
                toml::Value::try_from(value).map_err(|_| format!("Codex 设置 {key} 的值无效"))?;
            cmd.arg("-c").arg(format!("{key}={value}"));
        }
        Ok(Launch { cmd, home, secrets })
    }
}

pub(crate) struct Launch {
    pub cmd: Command,
    pub home: PathBuf,
    pub secrets: Vec<String>,
}

fn user_profile() -> Option<PathBuf> {
    env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(Into::into)
}

fn personal_homes() -> impl Iterator<Item = PathBuf> {
    user_profile()
        .map(|p| p.join(".codex"))
        .into_iter()
        .chain(env::var_os("CODEX_HOME").map(PathBuf::from))
}

fn isolate_skills(config: &mut Value) -> Result<(), String> {
    // Codex also scans ~/.agents/skills, regardless of CODEX_HOME. Disable
    // those by *path*, so same-named Studio skills are still loaded.
    let Some(profile) = user_profile() else {
        return Ok(());
    };
    let Ok(dirs) = fs::read_dir(profile.join(".agents/skills")) else {
        return Ok(());
    };
    if config["skills"]["config"].is_null() {
        config["skills"]["config"] = json!([]);
    }
    let disabled = config["skills"]["config"]
        .as_array_mut()
        .ok_or("skills.config 应为数组")?;
    for dir in dirs.flatten() {
        let path = dir.path().join("SKILL.md");
        if path.is_file() {
            disabled.push(json!({"path":path, "enabled":false}));
        }
    }
    Ok(())
}

fn inherit_env(
    cmd: &mut Command,
    exe: &Path,
    mut extra: BTreeMap<String, String>,
) -> Result<(), String> {
    cmd.env_clear();
    // Start from essential OS/runtime variables, not the interactive shell's
    // credentials or the desktop host's CODEX_*/OPENAI_* configuration.
    for (key, value) in env::vars_os() {
        if matches!(
            key.to_string_lossy().to_ascii_uppercase().as_str(),
            "HOME"
                | "USERPROFILE"
                | "HOMEPATH"
                | "HOMEDRIVE"
                | "USERNAME"
                | "USERDOMAIN"
                | "TMP"
                | "TEMP"
                | "TMPDIR"
                | "WINDIR"
                | "PATHEXT"
                | "PSMODULEPATH"
                | "LOCALAPPDATA"
                | "APPDATA"
                | "PROGRAMFILES"
                | "PROGRAMFILES(X86)"
                | "PROGRAMW6432"
                | "PROGRAMDATA"
                | "NUMBER_OF_PROCESSORS"
                | "PROCESSOR_ARCHITECTURE"
                | "SYSTEMROOT"
                | "SYSTEMDRIVE"
                | "COMSPEC"
                | "PUBLIC"
                | "ALLUSERSPROFILE"
                | "LANG"
                | "LANGUAGE"
                | "LC_ALL"
                | "TERM"
                | "SSL_CERT_FILE"
                | "SSL_CERT_DIR"
                | "CURL_CA_BUNDLE"
                | "XDG_RUNTIME_DIR"
        ) {
            cmd.env(key, value);
        }
    }
    let path = extra
        .remove("PATH")
        .map(OsString::from)
        .or_else(|| env::var_os("PATH"))
        .unwrap_or_default();
    let vendor_path = exe
        .parent()
        .and_then(Path::parent)
        .map(|dir| dir.join("codex-path"));
    let paths = vendor_path
        .into_iter()
        .filter(|p| p.is_dir())
        .chain(env::split_paths(&path).filter(|p| p.is_absolute()));
    cmd.env("PATH", env::join_paths(paths).map_err(|e| e.to_string())?);
    cmd.envs(extra);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_configuration_keeps_private_values_out_of_arguments() {
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().join("workspace");
        fs::create_dir(&cwd).unwrap();
        let mut config =
            EngineConfig::new(env::current_exe().unwrap(), root.path().join("home"), cwd);
        let mut provider = Provider::new("https://example.org/v1", "synthetic-api-key");
        provider
            .headers
            .insert("X-Api-Header".into(), "synthetic-header".into());
        config.provider = Some(provider);
        config.config = json!({"mcp_servers":{"example":{"url":"https://example.org/mcp"}}});
        config.mcp_env.insert(
            "example".into(),
            [("Authorization".into(), "Bearer synthetic-bearer".into())].into(),
        );
        let launch = config.prepare().unwrap();
        let args = launch
            .cmd
            .get_args()
            .map(|s| s.to_string_lossy())
            .collect::<Vec<_>>()
            .join(" ");
        assert!(args.contains("env_http_headers"));
        assert!(!args.contains("synthetic-"));
        assert_eq!(launch.secrets.len(), 3);
    }

    #[test]
    fn refuses_url_secrets_ambiguous_headers_and_plaintext_remote_keys() {
        for url in [
            "https://user@host/v1",
            "https://host/v1?token=a",
            "http://host/v1",
        ] {
            assert!(Provider::new(url, "private").validate().is_err());
        }
        let mut provider = Provider::new("http://127.0.0.1:8080/v1", "");
        assert!(provider.validate().is_ok());
        provider.headers.insert("X-Bem".into(), "ok".into());
        provider.headers.insert("x-bem".into(), "another".into());
        assert!(provider.validate().is_err());
    }
}
