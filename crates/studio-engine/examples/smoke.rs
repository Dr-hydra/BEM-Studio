//! Offline protocol exercise. Requires the native Codex binary (BEM_STUDIO_CODEX
//! or auto-discovery). No real model, game or credentials.
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    sync::mpsc,
    time::Duration,
};
use studio_engine::{
    protocol::{self, Mode},
    Engine, EngineConfig, Provider,
};

const KEY: &str = "mock-studio-key-do-not-forward";
const HEADER: &str = "mock-studio-header";
// Two mock MCP servers, one with its own secret, the other without.
fn mock_mcp(private: bool) {
    if private {
        // Optional services typically start later than thread/start returns.
        std::thread::sleep(Duration::from_millis(275));
    }
    let isolated = !std::env::vars_os()
        .any(|(k, _)| k.to_string_lossy().starts_with("BEM_STUDIO_PRIVATE_"))
        && std::env::var("OPENAI_API_KEY").ok().as_deref() == private.then_some("mcp-specific");
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let m: Value = serde_json::from_str(&line).unwrap();
        if m.get("id").is_none() {
            continue;
        }
        let result = match m["method"].as_str().unwrap() {
            "initialize" => {
                json!({"protocolVersion":m["params"]["protocolVersion"],"capabilities":{"tools":{}},"serverInfo":{"name":"studio_mock","version":"1.0"}})
            }
            "tools/list" => {
                json!({"tools":[{"name":"inspect_bem","description":"Inspect a synthetic BEM","inputSchema":{"type":"object","properties":{}}}]})
            }
            "tools/call" => {
                json!({"content":[{"type":"text","text":if isolated {"clean"}else{"leak"}}]})
            }
            "resources/list" => json!({"resources":[]}),
            "resources/templates/list" => json!({"resourceTemplates":[]}),
            _ => json!({}),
        };
        println!("{}", json!({"jsonrpc":"2.0","id":m["id"],"result":result}));
    }
}

struct Endpoint(TcpListener);

impl Endpoint {
    fn accept(&self) -> (TcpStream, Value) {
        let deadline = std::time::Instant::now() + Duration::from_secs(25);
        let (stream, peer) = loop {
            match self.0.accept() {
                Ok(conn) => break conn,
                Err(e)
                    if e.kind() == std::io::ErrorKind::WouldBlock
                        && std::time::Instant::now() < deadline =>
                {
                    std::thread::sleep(Duration::from_millis(15))
                }
                Err(e) => panic!("Missing request from local Codex: {e}"),
            }
        };
        assert!(peer.ip().is_loopback());
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(8)))
            .unwrap();
        let mut reader = BufReader::new(stream);
        let mut start = String::new();
        reader.read_line(&mut start).unwrap();
        assert_eq!(start, "POST /v1/responses HTTP/1.1\r\n");
        let mut headers = std::collections::HashMap::new();
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            if line.trim().is_empty() {
                break;
            }
            let (k, v) = line.split_once(':').unwrap();
            headers.insert(k.to_lowercase(), v.trim().to_owned());
        }
        assert_eq!(headers["authorization"], format!("Bearer {KEY}"));
        assert_eq!(headers["x-studio"], HEADER);
        let mut buf = vec![0; headers["content-length"].parse().unwrap()];
        reader.read_exact(&mut buf).unwrap();
        let doc = String::from_utf8(buf).unwrap();
        assert!(!doc.contains(KEY) && !doc.contains(HEADER) && !doc.contains("mcp-specific"));
        let request: Value = serde_json::from_str(&doc).unwrap();
        assert_eq!(request["model"], "bem-test");
        (reader.into_inner(), request)
    }
}

fn answer(mut stream: TcpStream, item: Value) {
    write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    let mut events = vec![
        json!({"type":"response.created","response":{"id":"resp_a","object":"response","status":"in_progress"}}),
    ];
    let mut start = item.clone();
    if item["type"] == "message" {
        start["content"] = json!([]);
    } else {
        start["arguments"] = json!("");
        start["status"] = json!("in_progress");
    }
    events.push(json!({"type":"response.output_item.added","output_index":0,"item":start}));
    if item["type"] == "message" {
        events.push(json!({"type":"response.output_text.delta","item_id":item["id"],"output_index":0,"content_index":0,"delta":item["content"][0]["text"]}));
    }
    events.push(json!({"type":"response.output_item.done","output_index":0,"item":item}));
    events.push(json!({"type":"response.completed","response":{"id":"resp_a","object":"response","status":"completed","output":[item],"usage":{"input_tokens":20,"output_tokens":10,"total_tokens":30}}}));
    for event in events {
        write!(
            stream,
            "event: {}\ndata: {}\n\n",
            event["type"].as_str().unwrap(),
            event
        )
        .unwrap();
    }
}

fn launch(dir: &Path, endpoint: &Endpoint) -> (Engine, mpsc::Receiver<Value>) {
    let home = dir.join("home");
    let workspace = dir.join("素材");
    let mut config = EngineConfig::new(
        EngineConfig::discover().expect("install Codex first"),
        &home,
        &workspace,
    );
    let mut provider = Provider::new(
        format!("http://{}/v1", endpoint.0.local_addr().unwrap()),
        KEY,
    );
    provider.headers.insert("X-Studio".into(), HEADER.into());
    config.provider = Some(provider);
    let exe = std::env::current_exe().unwrap();
    config.config = json!({"model":"bem-test","features":{"memories":false},
        "mcp_servers":{
            "inspect":{"command":exe,"args":["public-test"],"required":true},
            "private":{"command":exe,"args":["private-test"]},
            "unavailable":{"command":exe,"args":["closed-test"]}
        }
    });
    config.mcp_env.insert(
        "private".into(),
        [("OPENAI_API_KEY".into(), "mcp-specific".into())].into(),
    );
    let (tx, rx) = mpsc::channel();
    let engine = Engine::start(config, move |v| {
        if v["method"] == "error" {
            eprintln!("Unexpected notification: {v}");
        }
        let _ = tx.send(v);
    })
    .unwrap();
    (engine, rx)
}

fn next(rx: &mpsc::Receiver<Value>, method: &str) -> Value {
    loop {
        let notification = rx.recv_timeout(Duration::from_secs(20)).unwrap();
        assert_ne!(notification["method"], "studio/exit", "{notification}");
        if notification["method"] == method {
            return notification;
        }
    }
}

fn main() {
    studio_engine::run_mcp_child_if_requested();
    match std::env::args().nth(1).as_deref() {
        Some("public-test") => return mock_mcp(false),
        Some("private-test") => return mock_mcp(true),
        Some("closed-test") => return,
        _ => {}
    }
    let folder = tempfile::Builder::new()
        .prefix("studio test ")
        .tempdir_in(env!("CARGO_MANIFEST_DIR").to_string() + "/target")
        .unwrap();
    let root = folder.path();
    let workspace = root.join("素材");
    fs::create_dir_all(workspace.join(".codex")).unwrap();
    fs::write(
        workspace.join(".codex/config.toml"),
        "model = 'untrusted-local'\n",
    )
    .unwrap();
    let skill = root.join("home/skills/studio-test");
    fs::create_dir_all(&skill).unwrap();
    fs::write(
        skill.join("SKILL.md"),
        "---\nname: studio-test\ndescription: Test a synthetic BEM source\n---\nUse studio-test.",
    )
    .unwrap();
    let endpoint = Endpoint(TcpListener::bind("127.0.0.1:0").unwrap());
    endpoint.0.set_nonblocking(true).unwrap();
    let (engine, events) = launch(root, &endpoint);
    assert!(engine.is_alive());
    assert!(engine.info()["userAgent"]
        .as_str()
        .unwrap()
        .contains("bem_studio/"));
    let config = engine
        .request("config/read", json!({"cwd":workspace,"includeLayers":true}))
        .unwrap();
    assert_eq!(config["config"]["model"], "bem-test");
    assert!(config["layers"]
        .as_array()
        .unwrap()
        .iter()
        .any(|l| l["name"]["type"] == "project" && l["disabledReason"].is_string()));
    let extra = root.join("shared/skills");
    for name in ["bem-one", "bem-two"] {
        let dir = extra.join(name);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("SKILL.md"),
            format!("---\nname: {name}\ndescription: Test additional roots\n---\nSkill {name}"),
        )
        .unwrap();
    }
    engine
        .request("skills/extraRoots/set", json!({"extraRoots":[extra]}))
        .unwrap();
    let skills = engine
        .request(
            "skills/list",
            json!({"cwds":[workspace],"forceReload":true}),
        )
        .unwrap();
    let enabled = skills["data"][0]["skills"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|s| s["enabled"] == true)
        .collect::<Vec<_>>();
    assert!(enabled.iter().any(|s| s["name"] == "studio-test"));
    for name in ["bem-one", "bem-two"] {
        assert!(enabled.iter().any(|s| s["name"] == name));
    }
    assert!(!enabled.iter().any(|s| s["path"]
        .as_str()
        .unwrap()
        .replace('\\', "/")
        .contains("/.agents/skills/")));
    let mut p = protocol::thread_params(
        &workspace,
        Mode::Collaborative,
        "Inspect BEM Model fixtures.",
        None,
        protocol::Access::Ask,
    );
    let th = engine.request("thread/start", p.clone()).unwrap();
    let id = th["thread"]["id"].as_str().unwrap();
    let names = ["inspect".to_owned(), "private".to_owned()];
    assert!(engine
        .wait_for_mcp(id, &[], Duration::from_secs(10))
        .is_empty());
    assert!(engine
        .wait_for_mcp(id, &names, Duration::from_secs(8))
        .is_empty());
    let turn = engine
        .request("turn/start", protocol::turn_params(id, "检查模型", &[]))
        .unwrap();
    let (stream, request) = endpoint.accept();
    for prefix in ["mcp__inspect", "mcp__private"] {
        assert!(
            request["tools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|tool| tool["name"].as_str().is_some_and(|n| n.starts_with(prefix))),
            "{prefix} missing from first turn"
        );
    }
    let all = ["inspect".into(), "unavailable".into(), "private".into()];
    let started = std::time::Instant::now();
    assert_eq!(
        engine.wait_for_mcp(id, &all, Duration::from_secs(8)),
        ["unavailable"]
    );
    assert!(
        started.elapsed() < Duration::from_secs(6),
        "failed server should not wait for timeout"
    );
    assert!(engine.wait_for_mcp(id, &names, Duration::ZERO).is_empty());
    assert_eq!(
        engine.wait_for_mcp("different-thread", &names, Duration::ZERO),
        names
    );
    assert_eq!(
        engine.wait_for_mcp(id, &["absent".to_owned()], Duration::from_millis(10)),
        ["absent"]
    );
    let status = engine.request("mcpServerStatus/list", json!({})).unwrap();
    assert!(status["data"]
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s["name"] == "inspect"));
    for server in ["inspect", "private"] {
        let mcp = engine
            .request(
                "mcpServer/tool/call",
                json!({"threadId":id,"server":server,"tool":"inspect_bem","arguments":{}}),
            )
            .unwrap();
        assert_eq!(mcp["content"][0]["text"], "clean", "{mcp}");
    }
    assert!(request["input"].to_string().contains("检查模型"));
    assert!(request["input"].to_string().contains("studio-test"));
    assert!(request["input"].to_string().contains("bem-two"));
    let cmd = if cfg!(windows) {
        "if (Get-ChildItem Env:BEM_STUDIO_PRIVATE_*) { throw 'leak' }; Set-Content -LiteralPath ./test.txt -Value 'Read/write OK'; Get-Content ./test.txt"
    } else {
        "if env | grep -q '^BEM_STUDIO_PRIVATE_'; then exit 1; fi; echo 'Read/write OK' > ./test.txt; cat ./test.txt"
    };
    let args = json!({"cmd":cmd,"workdir":workspace,"login":false,"yield_time_ms":10000});
    answer(
        stream,
        json!({"id":"fc_a","type":"function_call","call_id":"tool_a","name":"exec_command","arguments":args.to_string(),"status":"completed"}),
    );
    let (stream, request) = endpoint.accept();
    let output = request["input"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["type"] == "function_call_output")
        .unwrap();
    assert!(
        output["output"].as_str().unwrap().contains("Read/write OK"),
        "{output}"
    );
    assert!(workspace.join("test.txt").exists());
    let verify = json!({"cmd":if cfg!(windows) {"Get-Location"} else {"pwd"},"workdir":workspace,"login":false,"sandbox_permissions":"require_escalated","justification":"Test denial"});
    answer(
        stream,
        json!({"id":"fc_b","type":"function_call","call_id":"tool_b","name":"exec_command","arguments":verify.to_string(),"status":"completed"}),
    );
    let prompt = next(&events, "item/commandExecution/requestApproval");
    let rid = prompt["id"].clone();
    let method = engine.pending_method(&rid).unwrap();
    engine
        .respond(rid.clone(), protocol::approval(&method, false).unwrap())
        .unwrap();
    assert!(engine.pending_method(&rid).is_none());
    let (stream, request) = endpoint.accept();
    assert!(request["input"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["type"] == "function_call_output" && i["call_id"] == "tool_b"));
    answer(
        stream,
        json!({"id":"msg_t","type":"message","role":"assistant","phase":"final_answer","content":[{"type":"output_text","text":"测试完成","annotations":[]}]}),
    );
    assert_eq!(
        next(&events, "item/agentMessage/delta")["params"]["delta"],
        "测试完成"
    );
    assert_eq!(
        next(&events, "thread/tokenUsage/updated")["params"]["tokenUsage"]["total"]["totalTokens"],
        90 // Three Responses messages at 30 tokens each.
    );
    assert_eq!(
        next(&events, "turn/completed")["params"]["turn"]["id"],
        turn["turn"]["id"]
    );
    engine.shutdown();
    assert!(!engine.is_alive());
    assert!(!root.join("home/auth.json").exists());
    let (resumed, events) = launch(root, &endpoint);
    p["threadId"] = json!(id);
    let result = resumed.request("thread/resume", p).unwrap();
    assert_eq!(result["thread"]["id"], id);
    assert!(resumed
        .wait_for_mcp(id, &names, Duration::from_secs(8))
        .is_empty());
    let tr = resumed
        .request("turn/start", protocol::turn_params(id, "继续", &[]))
        .unwrap();
    let (_held, request) = endpoint.accept();
    assert!(request["input"].to_string().contains("测试完成"));
    let tid = tr["turn"]["id"].as_str().unwrap();
    resumed
        .request("turn/interrupt", protocol::interrupt_params(id, tid))
        .unwrap();
    assert_eq!(
        next(&events, "turn/completed")["params"]["turn"]["status"],
        "interrupted"
    );
    std::thread::scope(|scope| {
        let wait =
            scope.spawn(|| resumed.wait_for_mcp(id, &["missing".into()], Duration::from_secs(20)));
        resumed.shutdown();
        assert_eq!(wait.join().unwrap(), ["missing"]);
    });
    println!("PASS: first-turn MCP readiness, isolated MCP and shell, workspace editing, approvals, streaming, usage, Skills, resume and interrupt.");
}
