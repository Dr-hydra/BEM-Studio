//! Typed builders for the Studio subset of Codex protocol v2.
use serde_json::{json, Value};
use std::path::Path;

#[derive(Clone, Copy, Debug)]
pub enum Mode {
    Plan,
    Collaborative,
    Autonomous,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Access {
    Ask,
    Auto,
    Full,
}

pub fn thread_params(
    cwd: &Path,
    mode: Mode,
    instructions: &str,
    model: Option<&str>,
    access: Access,
) -> Value {
    // The reviewer decides requests outside the sandbox. Never synthesize
    // approval responses for an automated review or a tool's own questions.
    let (sandbox, policy, reviewer) = match (mode, access) {
        (Mode::Plan, _) => ("read-only", "never", "user"),
        (_, Access::Ask) => ("workspace-write", "on-request", "user"),
        (_, Access::Auto) => ("workspace-write", "on-request", "auto_review"),
        (_, Access::Full) => ("danger-full-access", "never", "user"),
    };
    let mut p = json!({
        "cwd":cwd, "developerInstructions": instructions,
        "sandbox":sandbox, "approvalPolicy":policy, "approvalsReviewer":reviewer
    });
    if let Some(model) = model.filter(|s| !s.is_empty()) {
        p["model"] = json!(model);
    }
    p
}

#[test]
fn permissions_are_independent_of_creative_mode() {
    let params = |mode, access| thread_params(Path::new("work"), mode, "", None, access);
    for mode in [Mode::Autonomous, Mode::Collaborative] {
        let ask = params(mode, Access::Ask);
        let auto = params(mode, Access::Auto);
        let full = params(mode, Access::Full);
        assert_eq!(ask["sandbox"], "workspace-write");
        assert_eq!(ask["approvalsReviewer"], "user");
        assert_eq!(auto["sandbox"], ask["sandbox"]);
        assert_eq!(auto["approvalPolicy"], "on-request");
        assert_eq!(auto["approvalsReviewer"], "auto_review");
        assert_eq!(full["sandbox"], "danger-full-access");
        assert_eq!(full["approvalPolicy"], "never");
    }
    for access in [Access::Ask, Access::Auto, Access::Full] {
        let plan = params(Mode::Plan, access);
        assert_eq!(plan["sandbox"], "read-only");
        assert_eq!(plan["approvalPolicy"], "never");
        assert_eq!(plan["approvalsReviewer"], "user");
    }
}

pub fn turn_params(thread: &str, text: &str, images: &[&Path]) -> Value {
    let mut input = vec![json!({"type":"text","text":text,"text_elements":[]})];
    input.extend(images.iter().map(|p| json!({"type":"localImage","path":p})));
    json!({"threadId":thread,"input":input})
}

pub fn steer_params(thread: &str, turn: &str, text: &str) -> Value {
    let mut p = turn_params(thread, text, &[]);
    p["expectedTurnId"] = json!(turn);
    p
}

pub fn interrupt_params(thread: &str, turn: &str) -> Value {
    json!({"threadId":thread,"turnId":turn})
}

/// Predefined single-action decisions. A blanket "yes" cannot grant a wider
/// permission profile, submit a form or impersonate the user's tool answers.
pub fn approval(method: &str, allow: bool) -> Result<Value, String> {
    match method {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
            Ok(json!({"decision":if allow {"accept"} else {"decline"}}))
        }
        "applyPatchApproval" | "execCommandApproval" => {
            Ok(json!({"decision":if allow {"approved"} else {"denied"}}))
        }
        "item/permissions/requestApproval" if !allow => {
            Ok(json!({"permissions":{},"scope":"turn"}))
        }
        "mcpServer/elicitation/request" if !allow => Ok(json!({"action":"decline","content":null})),
        "item/tool/requestUserInput" if !allow => Ok(json!({"answers":{}})),
        _ => Err("该请求需要专用表单或权限范围，不能使用普通确认".to_owned()),
    }
}
