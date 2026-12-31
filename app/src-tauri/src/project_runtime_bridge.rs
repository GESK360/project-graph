use crate::project_ownership::{
    app_data_root_directory, canonicalize_project_path, DesktopProjectOwnershipManager,
};
use crate::window_manager::{focus_window, WindowManagerState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

pub(crate) const PROJECT_RUNTIME_INVOCATION_EVENT: &str = "project-runtime-invocation";
const APP_CONTROL_RECORD_FILE: &str = "app-control.json";
const APP_CONTROL_LOCK_FILE: &str = "app-control.lock";

#[derive(Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
enum ProjectRuntimeRequest {
    AppControl {
        action: String,
        #[serde(default)]
        request_id: Option<String>,
        #[serde(default)]
        project_path: Option<String>,
        #[serde(default)]
        save_first: bool,
    },
    Invocation {
        request_id: String,
        project_path: String,
        tool_name: String,
        input: Value,
    },
    Cancellation {
        cancel_request_id: String,
    },
}

#[derive(Clone, Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub(crate) enum ProjectRuntimeEvent {
    Invoke {
        request_id: String,
        project_path: String,
        tool_name: String,
        input: Value,
    },
    Cancel {
        request_id: String,
    },
}

type InvocationEmitter = dyn Fn(ProjectRuntimeEvent) -> Result<(), ()> + Send + Sync;
type AppControlHandler = dyn Fn(
        &str,
        Option<&str>,
        Option<&str>,
        bool,
        &Arc<Mutex<HashMap<String, Sender<Value>>>>,
    ) -> Result<Value, Value>
    + Send
    + Sync;

struct AppControlRegistration {
    _lock_file: File,
    record_path: PathBuf,
}

impl Drop for AppControlRegistration {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.record_path);
    }
}

fn register_app_control_endpoint(endpoint: &str, token: &str) -> Option<AppControlRegistration> {
    let dir = app_data_root_directory()?;
    fs::create_dir_all(&dir).ok()?;
    let lock_path = dir.join(APP_CONTROL_LOCK_FILE);
    let record_path = dir.join(APP_CONTROL_RECORD_FILE);
    let lock_file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&lock_path)
        .ok()?;
    lock_file.try_lock().ok()?;
    let payload = json!({
        "pid": std::process::id(),
        "endpoint": endpoint,
        "nativeToken": token,
    });
    fs::write(&record_path, format!("{payload}\n")).ok()?;
    Some(AppControlRegistration {
        _lock_file: lock_file,
        record_path,
    })
}

pub(crate) struct ProjectRuntimeBridgeManager {
    endpoint: String,
    pending: Arc<Mutex<HashMap<String, Sender<Value>>>>,
    _app_control: Option<AppControlRegistration>,
}

fn dispatch_frontend_project_tool(
    emit: &InvocationEmitter,
    pending: &Arc<Mutex<HashMap<String, Sender<Value>>>>,
    request_id: &str,
    canonical_path: &str,
    tool_name: &str,
    input: Value,
) -> Result<Value, Value> {
    let (response_sender, response_receiver) = mpsc::channel();
    {
        let mut guard = pending.lock().map_err(|_| runtime_host_unavailable())?;
        if guard.contains_key(request_id) {
            return Err(runtime_host_unavailable());
        }
        guard.insert(request_id.to_owned(), response_sender);
    }
    let invocation = ProjectRuntimeEvent::Invoke {
        request_id: request_id.to_owned(),
        project_path: canonical_path.to_owned(),
        tool_name: tool_name.to_owned(),
        input,
    };
    if emit(invocation).is_err() {
        if let Ok(mut guard) = pending.lock() {
            guard.remove(request_id);
        }
        return Err(runtime_host_unavailable());
    }
    let response = response_receiver
        .recv_timeout(Duration::from_secs(15))
        .map_err(|_| runtime_host_unavailable());
    if let Ok(mut guard) = pending.lock() {
        guard.remove(request_id);
    }
    response
}

impl ProjectRuntimeBridgeManager {
    pub(crate) fn start<R: Runtime>(
        app: AppHandle<R>,
        ownership: Arc<DesktopProjectOwnershipManager>,
    ) -> std::io::Result<Arc<Self>> {
        let app_for_emit = app.clone();
        let native_token = uuid::Uuid::new_v4().to_string();
        let expected_token = native_token.clone();
        let ownership_for_emit = Arc::clone(&ownership);
        let emit: Arc<InvocationEmitter> = Arc::new(move |invocation| match &invocation {
            ProjectRuntimeEvent::Invoke {
                project_path,
                tool_name,
                input,
                request_id,
            } if tool_name == "__flux_native__" => {
                if input.get("token").and_then(Value::as_str) != Some(expected_token.as_str()) {
                    return Err(());
                }
                let label = if project_path.is_empty() {
                    app_for_emit
                        .state::<Arc<WindowManagerState>>()
                        .resolve_target_window(&app_for_emit)
                        .ok_or(())?
                        .label()
                        .to_owned()
                } else {
                    ownership_for_emit
                        .host_window_for_path(project_path)
                        .ok_or(())?
                };
                app_for_emit.emit_to(&label, PROJECT_RUNTIME_INVOCATION_EVENT, ProjectRuntimeEvent::Invoke {
                    request_id: request_id.clone(), project_path: project_path.clone(),
                    tool_name: tool_name.clone(), input: json!({"window": label, "request": input.get("request").ok_or(())?}),
                }).map_err(|_| ())
            }
            ProjectRuntimeEvent::Invoke { project_path, .. } => {
                if let Some(host_label) = ownership_for_emit.host_window_for_path(project_path) {
                    app_for_emit
                        .emit_to(&host_label, PROJECT_RUNTIME_INVOCATION_EVENT, invocation)
                        .map_err(|_| ())
                } else {
                    Err(())
                }
            }
            ProjectRuntimeEvent::Cancel { .. } => app_for_emit
                .emit(PROJECT_RUNTIME_INVOCATION_EVENT, invocation)
                .map_err(|_| ()),
        });

        let app_for_ctrl = app.clone();
        let ownership_for_ctrl = Arc::clone(&ownership);
        let emit_for_ctrl = Arc::clone(&emit);
        let app_control_handler: Arc<AppControlHandler> = Arc::new(
            move |action, request_id, project_path, save_first, pending| match action {
                "app_status" => {
                    let wm = app_for_ctrl.state::<Arc<WindowManagerState>>();
                    let focused = wm.last_focused_label();
                    let windows: Vec<Value> = app_for_ctrl
                        .windows()
                        .keys()
                        .filter(|label| !wm.is_standby(label))
                        .map(|label| {
                            json!({
                                "label": label,
                                "isFocused": label == &focused,
                                "isPrimary": wm.is_primary(label),
                            })
                        })
                        .collect();
                    let open_projects = ownership_for_ctrl.list_open_projects();
                    Ok(json!({
                        "ok": true,
                        "value": {
                            "running": true,
                            "pid": std::process::id(),
                            "windows": windows,
                            "openProjects": open_projects,
                        }
                    }))
                }
                "app_open_project" => {
                    let raw_path = project_path.ok_or_else(|| {
                        json!({ "ok": false, "error": { "code": "INVALID_COMMAND", "message": "projectPath is required" } })
                    })?;
                    let canonical = canonicalize_project_path(Path::new(raw_path))
                        .map_err(|_| json!({ "ok": false, "error": { "code": "PROJECT_NOT_FOUND", "message": "Project file was not found." } }))?
                        .to_protocol_string();

                    if let Some(label) = ownership_for_ctrl.host_window_for_path(&canonical) {
                        if let Some(win) = app_for_ctrl.get_window(&label) {
                            focus_window(&win);
                        }
                        if let Some(req_id) = request_id {
                            let _ = dispatch_frontend_project_tool(
                                emit_for_ctrl.as_ref(),
                                pending,
                                req_id,
                                &canonical,
                                "__app_focus_project__",
                                json!({}),
                            );
                        }
                        return Ok(json!({
                            "ok": true,
                            "value": {
                                "status": "already_open",
                                "canonicalPath": canonical,
                                "windowLabel": label,
                            }
                        }));
                    }

                    let wm = app_for_ctrl.state::<Arc<WindowManagerState>>();
                    let Some(target) = wm.resolve_target_window(&app_for_ctrl) else {
                        return Err(runtime_host_unavailable());
                    };
                    let target_label = target.label().to_owned();
                    focus_window(&target);
                    let files = vec![canonical.clone()];
                    if wm.queue_routed_events(&target_label, &files, &[]) {
                        let _ =
                            app_for_ctrl.emit_to(&target_label, "open-file-from-os", &canonical);
                    }

                    let deadline = Instant::now() + Duration::from_secs(8);
                    while Instant::now() < deadline {
                        if let Some(entry) = ownership_for_ctrl
                            .list_open_projects()
                            .into_iter()
                            .find(|item| {
                                item.canonical_path.eq_ignore_ascii_case(&canonical)
                                    && item.is_connectable
                            })
                        {
                            return Ok(json!({
                                "ok": true,
                                "value": {
                                    "status": "opened",
                                    "canonicalPath": canonical,
                                    "windowLabel": entry.window_labels.first().cloned().unwrap_or(target_label),
                                }
                            }));
                        }
                        thread::sleep(Duration::from_millis(50));
                    }

                    Ok(json!({
                        "ok": true,
                        "value": {
                            "status": "opening",
                            "canonicalPath": canonical,
                            "windowLabel": target_label,
                        }
                    }))
                }
                "app_focus_project" => {
                    let raw_path = project_path.ok_or_else(|| {
                        json!({ "ok": false, "error": { "code": "INVALID_COMMAND", "message": "projectPath is required" } })
                    })?;
                    let canonical = canonicalize_project_path(Path::new(raw_path))
                        .map_err(|_| json!({ "ok": false, "error": { "code": "PROJECT_NOT_FOUND", "message": "Project file was not found." } }))?
                        .to_protocol_string();
                    let Some(label) = ownership_for_ctrl.host_window_for_path(&canonical) else {
                        return Err(
                            json!({ "ok": false, "error": { "code": "PROJECT_MUST_BE_OPEN", "message": "Project is not open in desktop app." } }),
                        );
                    };
                    if let Some(win) = app_for_ctrl.get_window(&label) {
                        focus_window(&win);
                    }
                    let req_id = request_id.unwrap_or("app-focus");
                    dispatch_frontend_project_tool(
                        emit_for_ctrl.as_ref(),
                        pending,
                        req_id,
                        &canonical,
                        "__app_focus_project__",
                        json!({}),
                    )
                }
                "app_save_project" => {
                    let raw_path = project_path.ok_or_else(|| {
                        json!({ "ok": false, "error": { "code": "INVALID_COMMAND", "message": "projectPath is required" } })
                    })?;
                    let canonical = canonicalize_project_path(Path::new(raw_path))
                        .map_err(|_| json!({ "ok": false, "error": { "code": "PROJECT_NOT_FOUND", "message": "Project file was not found." } }))?
                        .to_protocol_string();
                    let req_id = request_id.unwrap_or("app-save");
                    dispatch_frontend_project_tool(
                        emit_for_ctrl.as_ref(),
                        pending,
                        req_id,
                        &canonical,
                        "__app_save_project__",
                        json!({}),
                    )
                }
                "app_close_project" => {
                    let raw_path = project_path.ok_or_else(|| {
                        json!({ "ok": false, "error": { "code": "INVALID_COMMAND", "message": "projectPath is required" } })
                    })?;
                    let canonical = canonicalize_project_path(Path::new(raw_path))
                        .map_err(|_| json!({ "ok": false, "error": { "code": "PROJECT_NOT_FOUND", "message": "Project file was not found." } }))?
                        .to_protocol_string();
                    let req_id = request_id.unwrap_or("app-close");
                    dispatch_frontend_project_tool(
                        emit_for_ctrl.as_ref(),
                        pending,
                        req_id,
                        &canonical,
                        "__app_close_project__",
                        json!({ "saveFirst": save_first }),
                    )
                }
                _ => Err(
                    json!({ "ok": false, "error": { "code": "INVALID_COMMAND", "message": format!("Unknown app control action: {action}") } }),
                ),
            },
        );

        Self::start_with_handlers(emit, Some(app_control_handler), Some(native_token))
    }

    #[cfg(test)]
    fn start_with_emitter(
        emit: impl Fn(ProjectRuntimeEvent) -> Result<(), ()> + Send + Sync + 'static,
    ) -> std::io::Result<Arc<Self>> {
        Self::start_with_handlers(Arc::new(emit), None, None)
    }

    fn start_with_handlers(
        emit: Arc<InvocationEmitter>,
        app_control_handler: Option<Arc<AppControlHandler>>,
        native_token: Option<String>,
    ) -> std::io::Result<Arc<Self>> {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        let endpoint = format!("tcp://{}", listener.local_addr()?);
        let pending = Arc::new(Mutex::new(HashMap::new()));
        let app_control =
            native_token.and_then(|token| register_app_control_endpoint(&endpoint, &token));
        let manager = Arc::new(Self {
            endpoint,
            pending: Arc::clone(&pending),
            _app_control: app_control,
        });
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else {
                    break;
                };
                let pending = Arc::clone(&pending);
                let emit = Arc::clone(&emit);
                let app_control_handler = app_control_handler.clone();
                thread::spawn(move || {
                    handle_connection(stream, pending, emit, app_control_handler)
                });
            }
        });
        Ok(manager)
    }

    pub(crate) fn endpoint(&self) -> &str {
        &self.endpoint
    }

    pub(crate) fn respond(&self, request_id: &str, response: Value) -> bool {
        let sender = self
            .pending
            .lock()
            .ok()
            .and_then(|mut pending| pending.remove(request_id));
        sender.is_some_and(|sender| sender.send(response).is_ok())
    }
}

fn handle_connection(
    mut stream: TcpStream,
    pending: Arc<Mutex<HashMap<String, Sender<Value>>>>,
    emit: Arc<InvocationEmitter>,
    app_control_handler: Option<Arc<AppControlHandler>>,
) {
    let response = stream
        .try_clone()
        .map_err(|_| ())
        .map(BufReader::new)
        .and_then(|mut reader| {
            read_request(&mut reader).and_then(|request| match request {
                ProjectRuntimeRequest::AppControl {
                    action,
                    request_id,
                    project_path,
                    save_first,
                } => {
                    let Some(handler) = app_control_handler else {
                        return Err(());
                    };
                    match handler(
                        &action,
                        request_id.as_deref(),
                        project_path.as_deref(),
                        save_first,
                        &pending,
                    ) {
                        Ok(val) | Err(val) => Ok(val),
                    }
                }
                ProjectRuntimeRequest::Cancellation { cancel_request_id } => {
                    emit(ProjectRuntimeEvent::Cancel {
                        request_id: cancel_request_id,
                    })?;
                    Ok(json!({ "ok": true, "value": null }))
                }
                ProjectRuntimeRequest::Invocation {
                    request_id,
                    project_path,
                    tool_name,
                    input,
                } => {
                    if request_id.is_empty() {
                        return Err(());
                    }
                    let project_path = if tool_name == "__flux_native__" && project_path.is_empty()
                    {
                        project_path
                    } else {
                        canonicalize_project_path(Path::new(&project_path))
                            .map_err(|_| ())?
                            .to_protocol_string()
                    };
                    let (response_sender, response_receiver) = mpsc::channel();
                    {
                        let mut pending = pending.lock().map_err(|_| ())?;
                        if pending.contains_key(&request_id) {
                            return Err(());
                        }
                        pending.insert(request_id.clone(), response_sender);
                    }
                    let invocation = ProjectRuntimeEvent::Invoke {
                        request_id: request_id.clone(),
                        project_path,
                        tool_name,
                        input,
                    };
                    if emit(invocation).is_err() {
                        if let Ok(mut pending) = pending.lock() {
                            pending.remove(&request_id);
                        }
                        return Err(());
                    }
                    let cancellation_emit = Arc::clone(&emit);
                    let cancellation_request_id = request_id.clone();
                    let _cancellation_listener = thread::spawn(move || {
                        if let Ok(ProjectRuntimeRequest::Cancellation { cancel_request_id }) =
                            read_request(&mut reader)
                        {
                            if cancel_request_id == cancellation_request_id {
                                let _ = cancellation_emit(ProjectRuntimeEvent::Cancel {
                                    request_id: cancellation_request_id,
                                });
                            }
                        }
                    });
                    let response = response_receiver.recv().map_err(|_| ());
                    if let Ok(mut pending) = pending.lock() {
                        pending.remove(&request_id);
                    }
                    response
                }
            })
        });
    let response = response.unwrap_or_else(|_| runtime_host_unavailable());
    if let Ok(serialized) = serde_json::to_string(&response) {
        let _ = writeln!(stream, "{serialized}");
    }
    let _ = stream.shutdown(Shutdown::Both);
}

fn read_request(reader: &mut impl BufRead) -> Result<ProjectRuntimeRequest, ()> {
    let mut request = String::new();
    reader.read_line(&mut request).map_err(|_| ())?;
    serde_json::from_str(&request).map_err(|_| ())
}

fn runtime_host_unavailable() -> Value {
    json!({
        "ok": false,
        "error": {
            "code": "RUNTIME_HOST_UNAVAILABLE",
            "message": "Open Project Runtime Host is unavailable."
        }
    })
}

#[tauri::command]
pub(crate) fn respond_project_runtime_bridge(
    manager: State<'_, Arc<ProjectRuntimeBridgeManager>>,
    request_id: String,
    response: Value,
) -> bool {
    manager.respond(&request_id, response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project_ownership::{
        default_ownership_directory, DesktopOwnershipAcquisition, DesktopProjectOwnershipManager,
        OWNERSHIP_DIRECTORY_ENVIRONMENT_VARIABLE,
    };
    use serde_json::json;
    use std::fs;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpStream;
    use std::path::PathBuf;
    use std::process::Command;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::mpsc;
    use std::thread;

    static NEXT_TEST_DIRECTORY: AtomicU64 = AtomicU64::new(1);

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new() -> Self {
            let sequence = NEXT_TEST_DIRECTORY.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "project-graph-runtime-host-{}-{sequence}",
                std::process::id()
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &std::path::Path {
            &self.0
        }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn loopback_bridge_forwards_one_runtime_invocation_and_response() {
        let directory = TestDirectory::new();
        let project_path = directory.path().join("graph.prg");
        fs::write(&project_path, b"project").unwrap();
        let (event_sender, event_receiver) = mpsc::channel();
        let bridge = ProjectRuntimeBridgeManager::start_with_emitter(move |invocation| {
            event_sender.send(invocation).map_err(|_| ())
        })
        .unwrap();
        let endpoint = bridge.endpoint().to_owned();
        let invocation_path = project_path.clone();
        let client = thread::spawn(move || {
            let address = endpoint.strip_prefix("tcp://").unwrap();
            let mut stream = TcpStream::connect(address).unwrap();
            writeln!(
                stream,
                "{}",
                json!({
                    "requestId": "request-1",
                    "projectPath": invocation_path,
                    "toolName": "get_all_nodes",
                    "input": {}
                })
            )
            .unwrap();
            let mut response = String::new();
            BufReader::new(stream).read_line(&mut response).unwrap();
            serde_json::from_str::<serde_json::Value>(&response).unwrap()
        });

        let ProjectRuntimeEvent::Invoke {
            request_id,
            project_path: emitted_project_path,
            tool_name,
            ..
        } = event_receiver.recv().unwrap()
        else {
            panic!("expected invocation event");
        };
        assert_eq!(
            emitted_project_path,
            canonicalize_project_path(&project_path)
                .unwrap()
                .to_protocol_string()
        );
        assert_eq!(tool_name, "get_all_nodes");
        assert!(bridge.respond(
            &request_id,
            json!({ "ok": true, "value": { "objects": [{ "ref": "n1" }] } }),
        ));

        assert_eq!(
            client.join().unwrap(),
            json!({ "ok": true, "value": { "objects": [{ "ref": "n1" }] } })
        );
    }

    #[test]
    fn loopback_bridge_returns_a_structured_error_when_the_frontend_rejects_the_invocation() {
        let directory = TestDirectory::new();
        let project_path = directory.path().join("graph.prg");
        fs::write(&project_path, b"project").unwrap();
        let bridge = ProjectRuntimeBridgeManager::start_with_emitter(|_| Err(())).unwrap();
        let address = bridge.endpoint().strip_prefix("tcp://").unwrap();
        let mut stream = TcpStream::connect(address).unwrap();
        writeln!(
            stream,
            "{}",
            json!({
                "requestId": "request-rejected",
                "projectPath": project_path,
                "toolName": "get_all_nodes",
                "input": {}
            })
        )
        .unwrap();
        let mut response = String::new();
        BufReader::new(stream).read_line(&mut response).unwrap();

        assert_eq!(
            serde_json::from_str::<Value>(&response).unwrap(),
            runtime_host_unavailable()
        );
    }

    #[test]
    fn loopback_bridge_forwards_cancellation_for_the_matching_invocation() {
        let directory = TestDirectory::new();
        let project_path = directory.path().join("graph.prg");
        fs::write(&project_path, b"project").unwrap();
        let (event_sender, event_receiver) = mpsc::channel();
        let bridge = ProjectRuntimeBridgeManager::start_with_emitter(move |event| {
            event_sender.send(event).map_err(|_| ())
        })
        .unwrap();
        let address = bridge.endpoint().strip_prefix("tcp://").unwrap();
        let mut invocation = TcpStream::connect(address).unwrap();
        writeln!(
            invocation,
            "{}",
            json!({
                "requestId": "request-cancel",
                "projectPath": project_path,
                "toolName": "get_all_nodes",
                "input": {}
            })
        )
        .unwrap();

        assert!(matches!(
            event_receiver.recv().unwrap(),
            ProjectRuntimeEvent::Invoke { request_id, .. } if request_id == "request-cancel"
        ));
        writeln!(
            invocation,
            "{}",
            json!({ "cancelRequestId": "request-cancel" })
        )
        .unwrap();
        assert!(matches!(
            event_receiver.recv().unwrap(),
            ProjectRuntimeEvent::Cancel { request_id } if request_id == "request-cancel"
        ));
        assert!(bridge.respond(
            "request-cancel",
            json!({
                "ok": false,
                "error": {
                    "code": "CANCELLED",
                    "message": "Project Graph CLI invocation was cancelled."
                }
            }),
        ));
        let mut response = String::new();
        BufReader::new(invocation).read_line(&mut response).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&response).unwrap(),
            json!({
                "ok": false,
                "error": {
                    "code": "CANCELLED",
                    "message": "Project Graph CLI invocation was cancelled."
                }
            })
        );
    }

    #[test]
    fn real_cli_process_attaches_to_the_desktop_runtime_host() {
        let directory = TestDirectory::new();
        let project_path = directory.path().join("graph.prg");
        fs::write(&project_path, b"persisted fallback sentinel").unwrap();
        let before = fs::read(&project_path).unwrap();

        let (event_sender, event_receiver) = mpsc::channel();
        let bridge = ProjectRuntimeBridgeManager::start_with_emitter(move |invocation| {
            event_sender.send(invocation).map_err(|_| ())
        })
        .unwrap();
        let ownership = DesktopProjectOwnershipManager::default();
        let DesktopOwnershipAcquisition::Acquired { ownership_id, .. } = ownership
            .acquire_connectable(&project_path, bridge.endpoint())
            .unwrap()
        else {
            panic!("desktop Runtime Host must acquire the Project");
        };
        let repository_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let ownership_helper_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(format!(
            "target/debug/project-graph-ownership-helper{}",
            std::env::consts::EXE_SUFFIX
        ));
        assert!(ownership_helper_path.is_file());
        let cli_project_path = project_path.clone();
        let cli = thread::spawn(move || {
            Command::new("node")
                .current_dir(repository_root)
                .env("NO_COLOR", "1")
                .env("PROJECT_GRAPH_OWNERSHIP_HELPER_PATH", ownership_helper_path)
                .env(
                    OWNERSHIP_DIRECTORY_ENVIRONMENT_VARIABLE,
                    default_ownership_directory().unwrap(),
                )
                .args([
                    "packages/project-graph-cli/src/cli.mjs",
                    "tool",
                    "invoke",
                    "get_all_nodes",
                    "--project",
                ])
                .arg(cli_project_path)
                .args(["--input", "{}"])
                .output()
                .unwrap()
        });

        let ProjectRuntimeEvent::Invoke {
            request_id,
            project_path: invocation_project_path,
            ..
        } = event_receiver.recv().unwrap()
        else {
            panic!("expected invocation event");
        };
        assert_eq!(
            invocation_project_path,
            canonicalize_project_path(&project_path)
                .unwrap()
                .to_protocol_string()
        );
        assert!(bridge.respond(
            &request_id,
            json!({
                "ok": true,
                "value": {
                    "objects": [{
                        "ref": "n1",
                        "type": "TextNode",
                        "text": "Unsaved live node"
                    }]
                }
            }),
        ));
        let output = cli.join().unwrap();

        assert!(output.status.success());
        assert_eq!(output.stderr, b"");
        assert_eq!(
            String::from_utf8(output.stdout).unwrap(),
            "{\"objects\":[{\"ref\":\"n1\",\"text\":\"Unsaved live node\",\"type\":\"TextNode\"}]}\n"
        );
        assert_eq!(fs::read(&project_path).unwrap(), before);
        assert_eq!(
            ownership
                .acquire_connectable(&project_path, bridge.endpoint())
                .unwrap(),
            DesktopOwnershipAcquisition::AlreadyOwned {
                ownership_id: ownership_id.clone(),
                canonical_path: canonicalize_project_path(&project_path)
                    .unwrap()
                    .to_protocol_string(),
            }
        );
        ownership.release(&ownership_id).unwrap();
    }
}
