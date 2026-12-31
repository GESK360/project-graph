use super::harness::publish_update;
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};
use tauri::{Manager, Webview};

const TAGS: &str = "https://registry.npmjs.org/-/package/@deepseek-ai%2Fdsh/dist-tags";
const NODE: &str = "v26.15.1";
const CLI: &str = "node_modules/@deepseek-ai/dsh/lib/bin.js";
static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn distribution() -> Result<(&'static str, &'static str), String> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => Ok((
            "win-x64",
            "d2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e",
        )),
        ("windows", "aarch64") => Ok((
            "win-arm64",
            "41319cc1ed09ff2ec785fcc23343867d03e9479c5ebed3546a7fa50fb220729a",
        )),
        ("macos", "x86_64") => Ok((
            "darwin-x64",
            "e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32",
        )),
        ("macos", "aarch64") => Ok((
            "darwin-arm64",
            "61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515",
        )),
        ("linux", "x86_64") => Ok((
            "linux-x64",
            "1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd",
        )),
        ("linux", "aarch64") => Ok((
            "linux-arm64",
            "445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5",
        )),
        _ => Err("Unsupported Node platform".into()),
    }
}

pub(super) fn root(webview: &Webview) -> Result<PathBuf, String> {
    if webview.label() != webview.window().label() {
        return Err("Invalid Harness host".into());
    }
    Ok(webview
        .app_handle()
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("harness/runtime"))
}

pub(super) fn command(node: &Path) -> Result<Command, String> {
    let mut cmd = Command::new(node);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    for (key, _) in std::env::vars_os() {
        let name = key.to_string_lossy().to_ascii_uppercase();
        if name.starts_with("DSH_")
            || name.starts_with("FLUX_DSH_")
            || name.starts_with("DEEPSEEK_")
            || name.starts_with("NPM_CONFIG_")
            || matches!(name.as_str(), "NODE_OPTIONS" | "NODE_PATH")
        {
            cmd.env_remove(key);
        }
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    let paths = node
        .parent()
        .into_iter()
        .map(Path::to_path_buf)
        .chain(std::env::split_paths(&path));
    cmd.env(
        "PATH",
        std::env::join_paths(paths).map_err(|e| e.to_string())?,
    );
    Ok(cmd)
}

async fn download(url: &str, seconds: u64) -> Result<reqwest::Response, String> {
    reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(seconds))
        .build()
        .map_err(|e| e.to_string())?
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| e.to_string())
}

pub(super) fn node_path(root: &Path) -> Result<PathBuf, String> {
    let (platform, _) = distribution()?;
    let exe = if cfg!(windows) {
        "node.exe"
    } else {
        "bin/node"
    };
    Ok(root.join(format!("node-{NODE}-{platform}")).join(exe))
}

async fn ensure_node(root: &Path) -> Result<PathBuf, String> {
    let (platform, digest) = distribution()?;
    let base = format!("node-{NODE}-{platform}");
    let exe = if cfg!(windows) {
        "node.exe"
    } else {
        "bin/node"
    };
    let dest = root.join(&base);
    let node = node_path(root)?;
    if node.is_file() {
        return Ok(node);
    }
    let ext = if cfg!(windows) { "zip" } else { "tar.gz" };
    let tmp = tempfile::tempdir_in(root).map_err(|e| e.to_string())?;
    let archive = tmp.path().join(format!("node.{ext}"));
    let mut response =
        download(&format!("https://nodejs.org/dist/{NODE}/{base}.{ext}"), 300).await?;
    let mut file = fs::File::create(&archive).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut size = 0;
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        size += chunk.len();
        if size > 150_000_000 {
            return Err("Invalid Node archive size".into());
        }
        hash.update(&chunk);
        file.write_all(&chunk).map_err(|e| e.to_string())?;
    }
    drop(file);
    if format!("{:x}", hash.finalize()) != digest {
        return Err("Node checksum mismatch".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        let tar = PathBuf::from(std::env::var_os("SystemRoot").ok_or("No SystemRoot")?)
            .join("System32/tar.exe");
        #[cfg(not(windows))]
        let tar = PathBuf::from("/usr/bin/tar");
        let status = command(&tar)?
            .arg("-xf")
            .arg(archive)
            .current_dir(tmp.path())
            .status()
            .map_err(|e| e.to_string())?;
        let unpacked = tmp.path().join(base);
        if !status.success() || !unpacked.join(exe).is_file() {
            return Err("Node extraction failed".into());
        }
        fs::rename(unpacked, dest).map_err(|e| e.to_string())?;
        Ok(node)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Deserialize, Serialize)]
pub struct Tags {
    latest: String,
    next: Option<String>,
    #[serde(skip_deserializing)]
    update: Option<String>,
}

fn version(value: &str) -> Result<Version, String> {
    let parsed = Version::parse(value).map_err(|e| e.to_string())?;
    if !parsed.build.is_empty() || value.len() > 80 {
        return Err("Unsupported release".into());
    }
    Ok(parsed)
}

async fn tags() -> Result<Tags, String> {
    let mut tags = download(TAGS, 30)
        .await?
        .json::<Tags>()
        .await
        .map_err(|e| e.to_string())?;
    let stable = version(&tags.latest)?;
    tags.next = tags.next.filter(|s| version(s).is_ok_and(|v| v > stable));
    Ok(tags)
}

#[tauri::command]
pub async fn harness_check(webview: Webview, current: String) -> Result<Tags, String> {
    root(&webview)?;
    let mut tags = tags().await?;
    let current = version(&current)?;
    let latest = version(&tags.latest)?;
    if latest > current {
        tags.update = Some(tags.latest.clone());
    } else if current > latest {
        tags.update = tags
            .next
            .clone()
            .filter(|s| version(s).is_ok_and(|v| v > current));
    }
    let status = match &tags.update {
        Some(release) => json!({"phase":"available","version":release}),
        None => json!({"phase":"idle"}),
    };
    publish_update(&webview, status)?;
    Ok(tags)
}

pub(super) fn cli(root: &Path, release: &str) -> Result<PathBuf, String> {
    version(release)?;
    Ok(root.join("releases").join(release).join(CLI))
}

pub(super) fn installed(root: &Path) -> Option<String> {
    let release = fs::read_to_string(root.join("active")).ok()?;
    cli(root, &release).ok()?.is_file().then_some(release)
}

pub(super) fn activate(root: &Path, release: &str) -> Result<(), String> {
    if !cli(root, release)?.is_file() {
        return Err("Missing release".into());
    }
    let mut tmp = tempfile::NamedTempFile::new_in(root).map_err(|e| e.to_string())?;
    tmp.write_all(release.as_bytes())
        .map_err(|e| e.to_string())?;
    tmp.persist(root.join("active"))
        .map_err(|e| e.to_string())?;
    Ok(())
}

async fn install(root: &Path, node: &Path, release: &str) -> Result<(), String> {
    let path = cli(root, release)?;
    if path.is_file() {
        return Ok(());
    }
    let script = root.join("harness-install.mjs");
    fs::write(&script, include_bytes!("harness-install.mjs")).map_err(|e| e.to_string())?;
    let mut cmd = command(node)?;
    cmd.arg(script)
        .arg(release)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let result = tauri::async_runtime::spawn_blocking(move || cmd.status())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    if !result.success() || !path.is_file() {
        return Err("Harness installation failed".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn harness_install(webview: Webview, release: String) -> Result<(), String> {
    let root = root(&webview)?;
    let _guard = INSTALL.lock().await;
    let tags = tags().await?;
    if tags.latest != release && tags.next.as_ref() != Some(&release) {
        return Err("Release changed".into());
    }
    let node = ensure_node(&root).await?;
    publish_update(&webview, json!({"phase":"installing","version":release}))?;
    if let Err(error) = install(&root, &node, &release).await {
        publish_update(&webview, json!({"phase":"error","failure":"install"}))?;
        return Err(error);
    }
    publish_update(&webview, json!({"phase":"ready","version":release}))
}

pub(super) async fn prepare(
    root: &Path,
    requested: Option<String>,
) -> Result<(PathBuf, String, bool), String> {
    let _guard = INSTALL.lock().await;
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let node = ensure_node(root).await?;
    if let Some(release) = requested {
        if !cli(root, &release)?.is_file() {
            return Err("Release not installed".into());
        }
        return Ok((node, release, true));
    }
    if let Some(release) = installed(root) {
        return Ok((node, release, false));
    }
    let release = tags().await?.latest;
    install(root, &node, &release).await?;
    Ok((node, release, true))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn activation_requires_an_installed_release() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let old = "0.3.0-rc.5";
        let new = "0.4.0-rc.1";
        for invalid in ["../main", "latest", "1.0.0/../../x", "1.0.0+local"] {
            assert!(cli(root, invalid).is_err());
        }
        for release in [old, new] {
            let path = cli(root, release).unwrap();
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "").unwrap();
        }
        activate(root, old).unwrap();
        assert!(activate(root, "999.0.0").is_err());
        assert_eq!(installed(root).as_deref(), Some(old));
        activate(root, new).unwrap();
        assert_eq!(installed(root).as_deref(), Some(new));
        activate(root, old).unwrap();
        assert_eq!(installed(root).as_deref(), Some(old));
    }

    #[tokio::test]
    #[ignore = "downloads the official Node archive and checks npm release tags"]
    async fn bootstrap_private_node() {
        let dir = tempfile::tempdir().unwrap();
        let tags = tags().await.unwrap();
        println!("latest={} next={:?}", tags.latest, tags.next);
        let node = ensure_node(dir.path()).await.unwrap();
        let output = command(&node).unwrap().arg("--version").output().unwrap();
        assert!(output.status.success());
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), NODE);
        assert_eq!(ensure_node(dir.path()).await.unwrap(), node);
    }
}
