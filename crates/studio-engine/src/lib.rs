//! BEM Studio's synchronous, streaming Codex App Server client.
mod config;
mod mcp;
mod process;
pub mod protocol;
#[cfg(windows)]
mod windows;

pub use config::{EngineConfig, Provider, PROVIDER_ID};
pub use mcp::run_mcp_child_if_requested;
pub use process::Engine;
