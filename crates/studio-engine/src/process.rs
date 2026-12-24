use crate::config::EngineConfig;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

type Reply = Result<Value, String>;
type Queue<T> = mpsc::Sender<T>;

#[derive(Clone, Copy, PartialEq)]
enum McpStartup {
    Starting,
    Ready,
    Failed,
}

#[derive(Clone)]
pub struct Engine(Arc<Owner>);

struct Owner {
    shared: Arc<Shared>,
    process: Mutex<Option<Process>>,
    timeout: Duration,
    initialize: OnceLock<Value>,
}

/// Workers hold only Shared, so a blocked read or a detached MCP cannot keep
/// the child process alive after the last Engine handle is released.
struct Shared {
    outbound: Mutex<Option<Queue<Vec<u8>>>>,
    events: Queue<Value>,
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, Queue<Reply>>>,
    approvals: Mutex<HashMap<String, String>>,
    mcp: Mutex<HashMap<String, HashMap<String, McpStartup>>>,
    mcp_changed: Condvar,
    closed: AtomicBool,
    last_error: Mutex<String>,
    secrets: Vec<String>,
}

struct Process {
    child: Child,
    #[cfg(windows)]
    _job: Option<crate::windows::Job>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn worker(name: &str, f: impl FnOnce() + Send + 'static) -> Result<(), String> {
    thread::Builder::new()
        .name(format!("bem-codex-{name}"))
        .spawn(f)
        .map(|_| ())
        .map_err(|e| format!("无法创建 Codex 通信线程：{e}"))
}

impl Engine {
    /// Blocking startup; call outside the GUI event loop. The event sink is
    /// invoked in protocol order on a dedicated thread. `id` identifies requests
    /// initiated by Codex that require respond/reject.
    pub fn start(
        config: EngineConfig,
        events: impl Fn(Value) + Send + Sync + 'static,
    ) -> Result<Self, String> {
        let timeout = config.request_timeout;
        let mut launch = config.prepare()?;
        #[cfg(windows)]
        crate::windows::hide(&mut launch.cmd);
        let mut child = launch
            .cmd
            .spawn()
            .map_err(|e| format!("无法启动 Codex App Server：{e}"))?;
        #[cfg(windows)]
        let job = crate::windows::Job::attach(&child);
        let mut input = child.stdin.take().unwrap();
        let output = child.stdout.take().unwrap();
        let diagnostics = child.stderr.take().unwrap();
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        let (event_tx, event_rx) = mpsc::channel::<Value>();
        let shared = Arc::new(Shared {
            outbound: Mutex::new(Some(tx)),
            events: event_tx,
            next: AtomicU64::new(1),
            waiting: Mutex::new(HashMap::new()),
            approvals: Mutex::new(HashMap::new()),
            mcp: Mutex::new(HashMap::new()),
            mcp_changed: Condvar::new(),
            closed: AtomicBool::new(false),
            last_error: Mutex::new(String::new()),
            secrets: launch.secrets,
        });
        let engine = Self(Arc::new(Owner {
            shared: shared.clone(),
            timeout,
            process: Mutex::new(Some(Process {
                child,
                #[cfg(windows)]
                _job: job,
            })),
            initialize: OnceLock::new(),
        }));
        worker("events", move || {
            for event in event_rx {
                events(event);
            }
        })?;
        let inner = shared.clone();
        worker("stderr", move || {
            for line in BufReader::new(diagnostics).lines().map_while(Result::ok) {
                if !line.trim().is_empty() {
                    *lock(&inner.last_error) = inner.redact(line.chars().take(560).collect());
                }
            }
        })?;
        let inner = shared.clone();
        worker("stdin", move || {
            for frame in rx {
                if inner.closed.load(Ordering::Acquire) {
                    break;
                }
                if let Err(e) = input.write_all(&frame).and_then(|_| input.flush()) {
                    inner.finish(Some(format!("向 Codex 写入失败：{e}")));
                    break;
                }
            }
        })?;
        worker("stdout", move || {
            let failure = shared.read(output).err().unwrap_or_else(|| {
                let tail = lock(&shared.last_error);
                if tail.is_empty() {
                    "Codex 进程已退出".into()
                } else {
                    format!("Codex 已退出：{tail}")
                }
            });
            shared.finish(Some(failure));
        })?;
        let info = engine.request("initialize", json!({
            "clientInfo": {"name":"bem_studio","version":env!("CARGO_PKG_VERSION"),"title":"BEM Studio"},
            "capabilities":{"experimentalApi":true,"optOutNotificationMethods":["item/reasoning/textDelta"]}
        }))?;
        let reported = info["codexHome"]
            .as_str()
            .and_then(|p| Path::new(p).canonicalize().ok());
        if reported.as_ref() != Some(&launch.home) {
            return Err("Codex 未使用指定的 Studio 数据目录，已停止启动".into());
        }
        let _ = engine.0.initialize.set(info);
        engine
            .0
            .shared
            .send(json!({"method":"initialized","params":{}}))?;
        Ok(engine)
    }

    /// JSON-RPC is intentionally a Rust-only surface. Do not expose arbitrary
    /// method names or arbitrary params directly to a renderer.
    pub fn request(&self, method: &str, params: Value) -> Reply {
        self.request_with_timeout(method, params, self.0.timeout)
    }

    /// Timeouts remove the local waiter and discard any late response. Never
    /// retry a mutating operation merely because its reply was late.
    pub fn request_with_timeout(&self, method: &str, params: Value, timeout: Duration) -> Reply {
        let shared = &self.0.shared;
        let id = shared.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        lock(&shared.waiting).insert(id, tx);
        let outgoing = json!({"id":id, "method":method, "params":params});
        let result = shared.send(outgoing).and_then(|()| {
            rx.recv_timeout(timeout).map_err(|err| match err {
                mpsc::RecvTimeoutError::Timeout => {
                    format!("Codex 请求 {method} 等待超时，操作可能尚在进行")
                }
                mpsc::RecvTimeoutError::Disconnected => "Codex 通道已关闭".to_owned(),
            })?
        });
        lock(&shared.waiting).remove(&id);
        result
    }

    pub fn respond(&self, id: Value, result: Value) -> Result<(), String> {
        self.0.shared.reply(json!({"id":id,"result":result}))
    }

    pub fn reject(&self, id: Value, message: &str) -> Result<(), String> {
        self.0
            .shared
            .reply(json!({"id":id,"error":{"code":-32601,"message":message}}))
    }

    /// Returns the method associated with a live server request. Derive any
    /// approval/decline payload from this, not from a client-supplied method.
    pub fn pending_method(&self, id: &Value) -> Option<String> {
        lock(&self.0.shared.approvals).get(&id.to_string()).cloned()
    }

    pub fn info(&self) -> &Value {
        self.0
            .initialize
            .get()
            .expect("Engine::start initializes before returning")
    }

    pub fn is_alive(&self) -> bool {
        !self.0.shared.closed.load(Ordering::Acquire)
    }

    /// Wait for the thread's configured servers before submitting its first
    /// turn. Returns failed, cancelled and still missing servers in input order.
    /// A single timeout covers all servers and compatibility requests.
    pub fn wait_for_mcp(
        &self,
        thread_id: &str,
        names: &[String],
        timeout: Duration,
    ) -> Vec<String> {
        if names.is_empty() {
            return Vec::new();
        }
        let start = Instant::now();
        let shared = &self.0.shared;
        let mut states = lock(&shared.mcp);
        let mut probe_after = Duration::from_millis(300);
        let mut discovered = HashSet::new();
        loop {
            let status = |name: &str| {
                states
                    .get(thread_id)
                    .and_then(|m| m.get(name))
                    .copied()
                    .or_else(|| discovered.contains(name).then_some(McpStartup::Ready))
            };
            let elapsed = start.elapsed();
            if !self.is_alive() {
                return names.to_vec();
            }
            if elapsed >= timeout
                || names.iter().all(|name| {
                    matches!(status(name), Some(McpStartup::Ready | McpStartup::Failed))
                })
            {
                return names
                    .iter()
                    .filter(|name| status(name) != Some(McpStartup::Ready))
                    .cloned()
                    .collect();
            }
            // Older servers lack startup notifications. Only probe when no
            // thread has emitted any, and never count an empty placeholder.
            if states.is_empty() && elapsed >= probe_after {
                drop(states);
                let ready = self.legacy_mcp_servers(thread_id, timeout - elapsed);
                states = lock(&shared.mcp);
                if states.is_empty() {
                    discovered = ready;
                }
                probe_after = start.elapsed() + Duration::from_millis(500);
                continue;
            }
            let wake = if states.is_empty() {
                timeout.min(probe_after)
            } else {
                timeout
            };
            (states, _) = shared
                .mcp_changed
                .wait_timeout(states, wake - elapsed)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
    }

    fn legacy_mcp_servers(&self, thread_id: &str, remaining: Duration) -> HashSet<String> {
        let Ok(result) = self.request_with_timeout(
            "mcpServerStatus/list",
            json!({"threadId":thread_id}),
            remaining.min(Duration::from_secs(1)),
        ) else {
            return HashSet::new();
        };
        result["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|s| {
                s["tools"].as_object().is_some_and(|v| !v.is_empty())
                    || s["resources"].as_array().is_some_and(|v| !v.is_empty())
                    || s["resourceTemplates"]
                        .as_array()
                        .is_some_and(|v| !v.is_empty())
            })
            .filter_map(|s| s["name"].as_str().map(str::to_owned))
            .collect()
    }

    /// Stops all clones. The last dropped clone also performs this shutdown.
    pub fn shutdown(&self) {
        self.0.stop();
    }
}

impl Owner {
    fn stop(&self) {
        self.shared.finish(None);
        if let Some(mut process) = lock(&self.process).take() {
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline {
                match process.child.try_wait() {
                    Ok(Some(_)) => return,
                    Ok(None) => thread::sleep(Duration::from_millis(15)),
                    Err(_) => break,
                }
            }
            let _ = process.child.kill();
            let _ = process.child.wait();
        }
    }
}

impl Drop for Owner {
    fn drop(&mut self) {
        self.stop();
    }
}

impl Shared {
    fn send(&self, value: Value) -> Result<(), String> {
        let mut bytes = serde_json::to_vec(&value).map_err(|e| e.to_string())?;
        bytes.push(b'\n');
        lock(&self.outbound)
            .as_ref()
            .ok_or("Codex 已停止")?
            .send(bytes)
            .map_err(|_| "Codex 通道已关闭".to_owned())
    }

    fn reply(&self, value: Value) -> Result<(), String> {
        let id = value["id"].to_string();
        if lock(&self.approvals).remove(&id).is_none() {
            return Err("请求已结束或不存在".into());
        }
        self.send(value)
    }

    fn finish(&self, failure: Option<String>) {
        if self.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        lock(&self.outbound).take();
        let reason = failure.as_deref().unwrap_or("Codex 已停止");
        for (_, waiter) in lock(&self.waiting).drain() {
            let _ = waiter.send(Err(reason.to_owned()));
        }
        lock(&self.approvals).clear();
        // Acquire the condition's mutex even on shutdown so no waiter can
        // miss the transition between checking is_alive and going to sleep.
        lock(&self.mcp).clear();
        self.mcp_changed.notify_all();
        if let Some(message) = failure {
            let _ = self
                .events
                .send(json!({"method":"studio/exit","params":{"message":message}}));
        }
    }

    fn redact(&self, mut text: String) -> String {
        for token in &self.secrets {
            if !token.is_empty() && text.contains(token) {
                text = text.replace(token, "[redacted]");
            }
        }
        text
    }

    fn read(&self, output: impl Read) -> Result<(), String> {
        let mut reader = BufReader::new(output);
        let mut raw = String::new();
        loop {
            raw.clear();
            if reader.read_line(&mut raw).map_err(|e| e.to_string())? == 0
                || self.closed.load(Ordering::Acquire)
            {
                return Ok(());
            }
            if raw.trim().is_empty() {
                continue;
            }
            let message: Value =
                serde_json::from_str(&raw).map_err(|e| format!("Codex 返回无效 JSON：{e}"))?;
            if let Some(method) = message["method"].as_str() {
                if let Some(id) = message.get("id") {
                    lock(&self.approvals).insert(id.to_string(), method.to_owned());
                } else if method == "serverRequest/resolved" {
                    lock(&self.approvals).remove(&message["params"]["requestId"].to_string());
                } else if method == "mcpServer/startupStatus/updated" {
                    let params = &message["params"];
                    let status = match params["status"].as_str() {
                        Some("starting") => Some(McpStartup::Starting),
                        Some("ready") => Some(McpStartup::Ready),
                        Some("failed" | "cancelled" | "canceled") => Some(McpStartup::Failed),
                        _ => None,
                    };
                    if let (Some(id), Some(name), Some(status)) =
                        (params["threadId"].as_str(), params["name"].as_str(), status)
                    {
                        lock(&self.mcp)
                            .entry(id.to_owned())
                            .or_default()
                            .insert(name.to_owned(), status);
                        self.mcp_changed.notify_all();
                    }
                } else if method == "thread/closed" {
                    if let Some(id) = message["params"]["threadId"].as_str() {
                        lock(&self.mcp).remove(id);
                        self.mcp_changed.notify_all();
                    }
                }
                self.events
                    .send(message)
                    .map_err(|_| "Codex 事件接收器已关闭")?;
            } else if let Some(id) = message["id"].as_u64() {
                if let Some(tx) = lock(&self.waiting).remove(&id) {
                    let result = if let Some(error) = message.get("error") {
                        let msg = error["message"].as_str().unwrap_or("未知 Codex 错误");
                        Err(self.redact(format!("Codex {}：{msg}", error["code"])))
                    } else {
                        message
                            .get("result")
                            .cloned()
                            .ok_or_else(|| "Codex 没有返回结果".to_owned())
                    };
                    let _ = tx.send(result);
                }
            }
        }
    }
}
