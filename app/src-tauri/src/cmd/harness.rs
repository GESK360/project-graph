use super::harness_runtime as runtime;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdin, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, LazyLock, Mutex,
    },
};
use tauri::{
    ipc::Channel, webview::WebviewBuilder, LogicalPosition, LogicalSize, Manager, Webview,
    WebviewUrl,
};

struct Session {
    #[cfg(windows)]
    wrapper: Mutex<Option<(usize, usize)>>,
    events: Channel<Value>,
    update: Mutex<Value>,
    input: Mutex<ChildStdin>,
    url: Mutex<Option<tauri::Url>>,
    drag_surface: Mutex<Option<(f64, f64, f64)>>,
    resize_sequence: AtomicU64,
}

static SESSIONS: LazyLock<Mutex<HashMap<String, Arc<Session>>>> = LazyLock::new(Default::default);

struct WarmHost {
    version: String,
    child: tokio::sync::oneshot::Receiver<Child>,
}

static WARM: Mutex<Option<WarmHost>> = Mutex::new(None);

fn spawn_host(home: &Path, node: &Path, cli: &Path) -> Result<Child, String> {
    std::fs::create_dir_all(home).map_err(|e| e.to_string())?;
    let script = home.join("harness-host.mjs");
    std::fs::write(&script, include_bytes!("harness-host.mjs")).map_err(|e| e.to_string())?;
    std::fs::write(
        home.join("harness-session.mjs"),
        include_bytes!("harness-session.mjs"),
    )
    .map_err(|e| e.to_string())?;
    std::fs::write(
        home.join("flux-native.md"),
        include_bytes!("flux-native.md"),
    )
    .map_err(|e| e.to_string())?;
    runtime::command(node)?
        .arg(script)
        .arg(cli)
        .env("DSH_HOME", home)
        .current_dir(home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())
}

pub fn prewarm(app: &tauri::AppHandle) {
    if std::env::args_os().any(|arg| {
        arg == "--output" || arg == "-o" || arg.to_string_lossy().starts_with("--output=")
    }) || std::env::var_os("PROJECT_GRAPH_CLI_DESKTOP_ACCEPTANCE_MANIFEST_PATH").is_some()
    {
        return;
    }
    let Ok(home) = app
        .path()
        .app_local_data_dir()
        .map(|dir| dir.join("harness"))
    else {
        return;
    };
    let root = home.join("runtime");
    // Never download anything on startup or launch a second host for the standby window.
    let Some(version) = runtime::installed(&root) else {
        return;
    };
    let Ok(node) = runtime::node_path(&root) else {
        return;
    };
    let Ok(cli) = runtime::cli(&root, &version) else {
        return;
    };
    if !node.is_file() {
        return;
    }
    let (tx, child) = tokio::sync::oneshot::channel();
    let Ok(mut slot) = WARM.lock() else { return };
    *slot = Some(WarmHost { version, child });
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(host) = spawn_host(&home.join("main"), &node, &cli) {
            let _ = tx.send(host);
        }
    });
}

#[tauri::command]
pub fn harness_preloaded(webview: Webview) -> bool {
    webview.label() == "main" && WARM.lock().is_ok_and(|slot| slot.is_some())
}

pub fn disconnect(label: &str) {
    if label == "main" {
        if let Ok(mut slot) = WARM.lock() {
            slot.take();
        }
    }
    if let Ok(mut sessions) = SESSIONS.lock() {
        sessions.remove(label);
    }
}

fn session(view: &Webview) -> Result<Arc<Session>, String> {
    SESSIONS
        .lock()
        .map_err(|e| e.to_string())?
        .get(view.label())
        .cloned()
        .ok_or_else(|| "Harness disconnected".into())
}

fn send(input: &mut ChildStdin, value: Value) -> Result<(), String> {
    writeln!(input, "{value}").map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn harness_start(
    webview: Webview,
    tools: Value,
    release: Option<String>,
    events: Channel<Value>,
) -> Result<(), String> {
    let label = webview.label().to_owned();
    let root = runtime::root(&webview)?;
    let (node, version, activate) = runtime::prepare(&root, release).await?;
    let cli = runtime::cli(&root, &version)?;
    events
        .send(json!({"type":"starting","version":version}))
        .map_err(|e| e.to_string())?;
    let app = webview.app_handle();
    if let Some(view) = app.get_webview(&format!("harness-{label}")) {
        view.close().map_err(|e| e.to_string())?;
    }
    let warm = if label == "main" {
        WARM.lock().map_err(|e| e.to_string())?.take()
    } else {
        None
    };
    disconnect(&label);
    let home = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("harness")
        .join(&label);
    let cached = match warm {
        Some(host) if host.version == version => host.child.await.ok(),
        _ => None,
    };
    let mut child = match cached {
        Some(mut child) => match child.try_wait() {
            Ok(None) => child,
            _ => spawn_host(&home, &node, &cli)?,
        },
        None => spawn_host(&home, &node, &cli)?,
    };
    let mut input = child.stdin.take().ok_or("No Harness input")?;
    let output = child.stdout.take().ok_or("No Harness output")?;
    send(&mut input, json!({ "tools": tools }))?;
    let active = Arc::new(Session {
        #[cfg(windows)]
        wrapper: Mutex::new(None),
        events: events.clone(),
        update: Mutex::new(json!({"phase":"idle"})),
        input: Mutex::new(input),
        url: Mutex::new(None),
        drag_surface: Mutex::new(None),
        resize_sequence: AtomicU64::new(0),
    });
    let weak = Arc::downgrade(&active);
    SESSIONS
        .lock()
        .map_err(|e| e.to_string())?
        .insert(label.clone(), active);
    // The reader must not keep stdin alive after the owning window closes.
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let Some(active) = weak.upgrade() else { break };
            let Ok(mut message) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if message["type"] == "ready" {
                let Some(url) = message["url"]
                    .as_str()
                    .and_then(|s| tauri::Url::parse(s).ok())
                else {
                    break;
                };
                if url.scheme() != "http"
                    || url.host_str() != Some("127.0.0.1")
                    || url.port().is_none()
                {
                    break;
                }
                let Ok(mut entry) = active.url.lock() else {
                    break;
                };
                // Only promote a new release after its Web UI and Flux MCP tools are both available.
                if activate && runtime::activate(&root, &version).is_err() {
                    break;
                }
                *entry = Some(url);
                message = json!({"type":"ready","version":version});
            }
            if events.send(message).is_err() {
                break;
            }
        }
        if let Some(active) = weak.upgrade() {
            if let Ok(mut sessions) = SESSIONS.lock() {
                if sessions
                    .get(&label)
                    .is_some_and(|current| Arc::ptr_eq(current, &active))
                {
                    sessions.remove(&label);
                }
            }
            let _ = events.send(json!({"type":"error","code":"exit"}));
        }
        let _ = child.wait();
    });
    Ok(())
}

#[tauri::command]
pub async fn harness_reply(webview: Webview, id: String, result: Value) -> Result<(), String> {
    let active = session(&webview)?;
    if id.starts_with("local:") {
        let view = webview
            .app_handle()
            .get_webview(&format!("harness-{}", webview.label()))
            .ok_or("Harness not ready")?;
        return view
            .eval(format!(
                "window.__fluxQuickReply?.({}, {result})",
                json!(id)
            ))
            .map_err(|e| e.to_string());
    }
    let mut input = active.input.lock().map_err(|e| e.to_string())?;
    send(&mut input, json!({ "id": id, "result": result }))
}

fn show_update(view: &Webview, status: &Value) -> Result<(), String> {
    view.eval(format!("window.__fluxUpdate?.({status})"))
        .map_err(|e| e.to_string())
}

pub(super) fn publish_update(parent: &Webview, status: Value) -> Result<(), String> {
    let active = session(parent)?;
    *active.update.lock().map_err(|e| e.to_string())? = status.clone();
    if let Some(view) = parent
        .app_handle()
        .get_webview(&format!("harness-{}", parent.label()))
    {
        show_update(&view, &status)?;
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    #[serde(default)]
    dragging: bool,
}

fn set_chat_width(view: &Webview, width: Option<f64>) -> Result<(), String> {
    view.eval(format!("window.__fluxResize?.({})", json!(width)))
        .map_err(|e| e.to_string())
}

#[cfg(windows)]
fn move_chat(active: &Session, view: &Webview, bounds: &Bounds, scale: f64) -> Result<(), String> {
    use windows::Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{
            GetParent, SetWindowPos, SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
        },
    };
    let position = LogicalPosition::new(bounds.x, bounds.y);
    let pixel = position.to_physical::<i32>(scale);
    set_chat_width(view, Some(bounds.width))?;
    // Wry resets WebView2 bounds even on set_position. Move only its wrapper HWND.
    if let Some((wrapper, parent)) = *active.wrapper.lock().map_err(|e| e.to_string())? {
        let hwnd = HWND(wrapper as *mut _);
        // Only move our direct child while the owning WebView session is alive.
        let moved = unsafe {
            GetParent(hwnd).is_ok_and(|handle| handle.0 as usize == parent)
                && SetWindowPos(
                    hwnd,
                    None,
                    pixel.x,
                    pixel.y,
                    0,
                    0,
                    SWP_ASYNCWINDOWPOS | SWP_NOACTIVATE | SWP_NOSIZE | SWP_NOZORDER,
                )
                .is_ok()
        };
        if moved {
            return Ok(());
        }
    }
    view.set_position(position).map_err(|e| e.to_string())
}

fn resize_chat(active: &Session, view: &Webview, bounds: &Bounds) -> Result<(), String> {
    let position = LogicalPosition::new(bounds.x, bounds.y);
    // The parent clips the extra surface on the right. Moving it avoids reallocating
    // the WebView backing texture on every frame of a horizontal drag.
    let surface = bounds
        .dragging
        .then_some(((bounds.x + bounds.width).max(bounds.width), bounds.height));
    let last = *active.drag_surface.lock().map_err(|e| e.to_string())?;
    if let Some((w, h, scale)) = last {
        if surface == Some((w, h)) {
            #[cfg(windows)]
            return move_chat(active, view, bounds, scale);
            #[cfg(not(windows))]
            {
                set_chat_width(view, Some(bounds.width))?;
                return view.set_position(position).map_err(|e| e.to_string());
            }
        }
    }
    if bounds.dragging {
        set_chat_width(view, Some(bounds.width))?;
    }
    let (width, height) = surface.unwrap_or((bounds.width, bounds.height));
    view.set_bounds(tauri::Rect {
        position: position.into(),
        size: LogicalSize::new(width, height).into(),
    })
    .map_err(|e| e.to_string())?;
    if !bounds.dragging && last.is_some() {
        set_chat_width(view, None)?;
    }
    let cached = if let Some((w, h)) = surface {
        Some((
            w,
            h,
            view.window().scale_factor().map_err(|e| e.to_string())?,
        ))
    } else {
        None
    };
    *active.drag_surface.lock().map_err(|e| e.to_string())? = cached;
    Ok(())
}

#[tauri::command]
pub fn harness_resize(webview: Webview, bounds: Bounds, sequence: u64) -> Result<(), String> {
    let active = session(&webview)?;
    // Native IPC can deliver pointer frames out of order, especially during startup.
    if active
        .resize_sequence
        .fetch_max(sequence, Ordering::Relaxed)
        >= sequence
    {
        return Ok(());
    }
    let label = format!("harness-{}", webview.label());
    let view = webview
        .app_handle()
        .get_webview(&label)
        .ok_or("Harness not ready")?;
    resize_chat(&active, &view, &bounds)
}

#[tauri::command]
pub async fn harness_view(
    webview: Webview,
    bounds: Option<Bounds>,
    draft: Option<String>,
    resize_only: Option<bool>,
    preload: Option<bool>,
    focus_parent: Option<bool>,
) -> Result<(), String> {
    let label = format!("harness-{}", webview.label());
    let current = webview.app_handle().get_webview(&label);
    let warm = bounds.is_none() && preload.unwrap_or(false) && current.is_none();
    let bounds = if warm {
        Bounds {
            x: -2000.0,
            y: 0.0,
            width: 480.0,
            height: 720.0,
            dragging: false,
        }
    } else if let Some(bounds) = bounds {
        bounds
    } else {
        if let Some(view) = current {
            view.hide().map_err(|e| e.to_string())?;
            if focus_parent.unwrap_or(false) && webview.window().is_focused().unwrap_or(false) {
                webview.set_focus().map_err(|e| e.to_string())?;
            }
        }
        return Ok(());
    };
    let active = session(&webview)?;
    let url = active
        .url
        .lock()
        .map_err(|e| e.to_string())?
        .clone()
        .ok_or("Harness not ready")?;
    let position = LogicalPosition::new(bounds.x, bounds.y);
    let size = LogicalSize::new(bounds.width, bounds.height);
    let script = draft.map(|text| {
        include_str!("harness-draft.js")
            .replace("__FLUX_REQUEST__", &uuid::Uuid::new_v4().to_string())
            .replace("__FLUX_DRAFT__", &json!(text).to_string())
    });
    if let Some(view) = current {
        resize_chat(&active, &view, &bounds)?;
        if !resize_only.unwrap_or(false) {
            view.show().map_err(|e| e.to_string())?;
        }
        if let Some(script) = script {
            view.eval(script).map_err(|e| e.to_string())?;
        }
    } else {
        let origin = url.origin();
        let channel = active.events.clone();
        let session = Arc::downgrade(&active);
        let quick_key = uuid::Uuid::new_v4().to_string();
        let quick = include_str!("harness-quick.js").replace("__FLUX_QUICK_KEY__", &quick_key);
        let mut builder = WebviewBuilder::new(label, WebviewUrl::External(url))
            .initialization_script(include_str!("harness-resize.js"))
            .initialization_script(include_str!("harness-updates.js"))
            .initialization_script(quick)
            .focused(false)
            .on_navigation(move |target| {
                if target.origin() != origin {
                    return false;
                }
                if target.path() == "/__flux_graph__/updates" {
                    let _ = channel.send(json!({"type":"updates"}));
                    return false;
                }
                if matches!(
                    target.path(),
                    "/__flux_graph__/quick"
                        | "/__flux_graph__/external"
                        | "/__flux_graph__/conversation"
                        | "/__flux_graph__/mention"
                        | "/__flux_graph__/settled"
                        | "/__flux_graph__/prepare"
                ) {
                    if target.as_str().len() < 16384 {
                        let args: HashMap<_, _> = target.query_pairs().collect();
                        if args.get("key").is_some_and(|key| *key == quick_key) {
                            if target.path() == "/__flux_graph__/external" {
                                if let Some(link) = args
                                    .get("url")
                                    .and_then(|value| tauri::Url::parse(value).ok())
                                    .filter(|url| {
                                        matches!(url.scheme(), "http" | "https")
                                            && url.origin() != origin
                                            && url.username().is_empty()
                                            && url.password().is_none()
                                    })
                                {
                                    let _ = channel
                                        .send(json!({"type":"external","url":link.as_str()}));
                                }
                                return false;
                            }
                            if target.path() != "/__flux_graph__/quick" {
                                if let Some(id) = args.get("sessionId") {
                                    let kind = match target.path() {
                                        "/__flux_graph__/prepare" => "prepare",
                                        "/__flux_graph__/mention" => "mention",
                                        "/__flux_graph__/settled" => "settled",
                                        _ => "conversation",
                                    };
                                    let _ = channel.send(json!({
                                        "type": kind, "sessionId": id, "refs": args.get("refs"),
                                        "sample": args.get("sample"), "elapsed": args.get("elapsed")
                                    }));
                                }
                                return false;
                            }
                            if let Some(mut action) = args
                                .get("request")
                                .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
                                .filter(is_quick_action)
                            {
                                action["type"] = json!("tool");
                                let _ = channel.send(action);
                            }
                        }
                    }
                    return false;
                }
                true
            })
            .on_page_load(move |view, payload| {
                if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                    if let Some(active) = session.upgrade() {
                        if let Ok(status) = active.update.lock() {
                            if show_update(&view, &status).is_err() {
                                let _ =
                                    active.events.send(json!({"type":"error","code":"updates"}));
                            }
                        }
                    }
                }
            });
        if let Some(script) = script {
            builder = builder.initialization_script(script);
        }
        let view = webview
            .window()
            .add_child(builder, position, size)
            .map_err(|e| e.to_string())?;
        #[cfg(windows)]
        {
            let parent = webview.window().hwnd().map_err(|e| e.to_string())?.0 as usize;
            view.with_webview(move |platform| {
                let mut hwnd = windows::Win32::Foundation::HWND::default();
                if unsafe { platform.controller().ParentWindow(&mut hwnd) }.is_ok() {
                    if let Ok(mut wrapper) = active.wrapper.lock() {
                        *wrapper = Some((hwnd.0 as usize, parent));
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        }
        if warm {
            view.hide().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn is_quick_action(value: &Value) -> bool {
    value["sessionId"].as_str().is_some_and(|id| !id.is_empty())
        && value["id"]
            .as_str()
            .and_then(|s| s.strip_prefix("local:"))
            .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
        && value["input"].is_object()
        && (value["name"] != "app_settings"
            || (value["input"]["toCanvas"] == true && value["input"].get("set").is_none())
            || value["input"]["set"].as_object().is_some_and(|patch| {
                patch.len() == 1 && patch.keys().all(|key| matches!(key.as_str(), "windowBackgroundAlpha" | "workspaceTreeOpacity"))
            }))
        && (value["name"] != "shortcuts" || (value["input"]["toCanvas"] == true && value["input"].get("change").is_none()))
        && matches!(
            value["name"].as_str(),
            Some(
                "import_images"
                    | "import_text"
                    | "export_canvas"
                    | "edit_settings"
                    | "app_settings"
                    | "edit_sidebar"
                    | "shortcuts"
                    | "arrange_nodes"
                    | "edit_nodes"
                    | "clear_edges"
                    | "orient_edges"
                    | "classify_canvas"
                    | "expand_branch"
                    | "header_table"
                    | "create_nodes"
                    | "organize_tree"
                    | "edit_table"
            )
        )
}
