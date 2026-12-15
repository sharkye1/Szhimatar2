use crate::{
    ffmpeg_probe_command, load_ffmpeg_config, probe_gpu_encoder, save_ffmpeg_config, FfmpegConfig,
    FfmpegStatus,
};
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf, Prefix};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use walkdir::WalkDir;

static SEARCH: Mutex<Option<(String, CancellationToken)>> = Mutex::new(None);

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchProgress {
    search_id: String,
    entries_checked: u64,
    builds_checked: u64,
}

struct ProgressReporter {
    window: tauri::Window,
    search_id: String,
    entries: AtomicU64,
    builds: AtomicU64,
    last_emitted: Mutex<Instant>,
}

impl ProgressReporter {
    fn emit(&self, force: bool) {
        if let Ok(mut last) = self.last_emitted.lock() {
            if !force && last.elapsed() < Duration::from_millis(250) {
                return;
            }
            let _ = self.window.emit(
                "ffmpeg-deep-search-progress",
                SearchProgress {
                    search_id: self.search_id.clone(),
                    entries_checked: self.entries.load(Ordering::Relaxed),
                    builds_checked: self.builds.load(Ordering::Relaxed),
                },
            );
            *last = Instant::now();
        }
    }
}

#[cfg(windows)]
fn fixed_drives() -> Vec<u8> {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLogicalDrives() -> u32;
        fn GetDriveTypeW(root: *const u16) -> u32;
    }
    const DRIVE_FIXED: u32 = 3;
    // Both calls query the OS without modifying drive state. The root is a NUL-terminated drive letter.
    let mask = unsafe { GetLogicalDrives() };
    (b'A'..=b'Z')
        .filter(|&letter| {
            let root = [u16::from(letter), u16::from(b':'), u16::from(b'\\'), 0];
            mask & (1 << (letter - b'A')) != 0
                && unsafe { GetDriveTypeW(root.as_ptr()) } == DRIVE_FIXED
        })
        .collect()
}

#[cfg(not(windows))]
fn fixed_drives() -> Vec<u8> {
    Vec::new()
}

fn on_fixed_drive(path: &Path, drives: &[u8]) -> bool {
    match path.components().next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
                drives.contains(&letter.to_ascii_uppercase())
            }
            _ => false,
        },
        _ => false,
    }
}

fn fast_dirs(app: Option<PathBuf>, path: &std::ffi::OsStr) -> Vec<PathBuf> {
    let mut dirs = crate::standard_binary_dirs();
    if let Some(app) = app {
        dirs.push(app.join("ffmpeg").join("bin"));
        dirs.push(app);
    }
    dirs.extend(std::env::split_paths(path).filter(|dir| dir.is_absolute()));
    dirs
}

// Never crawl user folders at startup. A full drive scan is explicit and cancellable.
fn candidate_paths(
    config: FfmpegConfig,
    deep: bool,
    sender: mpsc::Sender<PathBuf>,
    progress: Option<Arc<ProgressReporter>>,
) {
    let drives = fixed_drives();
    let mut seen = HashSet::new();
    let mut send_candidate = |path: &Path| {
        if sender.is_closed() {
            return false;
        }
        if on_fixed_drive(path, &drives) {
            if let Ok(path) = path.canonicalize() {
                if on_fixed_drive(&path, &drives) && path.is_file() && seen.insert(path.clone()) {
                    return sender.blocking_send(path).is_ok();
                }
            }
        }
        true
    };
    let path = std::env::var_os("PATH").unwrap_or_default();
    let app = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    for dir in fast_dirs(app, &path) {
        if !send_candidate(&dir.join("ffmpeg.exe")) || !send_candidate(&dir.join("ffprobe.exe")) {
            return;
        }
    }
    if !send_candidate(Path::new(&config.ffmpeg_path))
        || !send_candidate(Path::new(&config.ffprobe_path))
        || !deep
    {
        return;
    }

    let roots = drives
        .iter()
        .map(|&letter| PathBuf::from(format!("{}:\\", char::from(letter))));
    for root in roots {
        if sender.is_closed() {
            return;
        }
        let files = WalkDir::new(root)
            .follow_links(false)
            .follow_root_links(false)
            .into_iter()
            .filter_entry(|entry| {
                if !entry.file_type().is_dir() {
                    return true;
                }
                let name = entry.file_name().to_ascii_lowercase();
                if name == "$recycle.bin" || name == "system volume information" {
                    return false;
                }
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
                    return entry.metadata().is_ok_and(|info| {
                        info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
                    });
                }
                #[cfg(not(windows))]
                true
            });
        for entry in files.filter_map(Result::ok) {
            if let Some(progress) = &progress {
                progress.entries.fetch_add(1, Ordering::Relaxed);
                progress.emit(false);
            }
            if sender.is_closed()
                || (entry.file_type().is_file()
                    && (entry.file_name().eq_ignore_ascii_case("ffmpeg.exe")
                        || entry.file_name().eq_ignore_ascii_case("ffprobe.exe"))
                    && !send_candidate(entry.path()))
            {
                return;
            }
        }
    }
}

async fn version(path: &Path, prefix: &str) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    let mut cmd = ffmpeg_probe_command(path);
    cmd.arg("-version");
    let output = tokio::time::timeout(Duration::from_secs(5), cmd.output())
        .await
        .ok()?
        .ok()?;
    let line = std::str::from_utf8(&output.stdout).ok()?.lines().next()?;
    (output.status.success() && line.starts_with(prefix)).then(|| line.to_owned())
}

fn display_path(path: &Path) -> String {
    path.to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_owned()
}

#[derive(Default)]
struct Selection {
    // Prefer a complete pair. Within each tier keep the first install in search order.
    gpu: Option<FfmpegStatus>,
    cpu: Option<FfmpegStatus>,
    probe: Option<(String, String)>,
}

impl Selection {
    fn add(&mut self, status: FfmpegStatus, gpu: bool) {
        let slot = if gpu { &mut self.gpu } else { &mut self.cpu };
        if slot
            .as_ref()
            .is_none_or(|old| !old.ffprobe_found && status.ffprobe_found)
        {
            *slot = Some(status);
        }
    }

    fn finish(self) -> Option<FfmpegStatus> {
        let mut status = self.gpu.or(self.cpu)?;
        if !status.ffprobe_found {
            if let Some((path, version)) = self.probe {
                status.ffprobe_found = true;
                status.ffprobe_bytes = crate::file_bytes(&path);
                status.ffprobe_path = path;
                status.ffprobe_version = version;
            }
        }
        Some(status)
    }
}

async fn inspect(path: &Path, probe: &Path) -> Option<FfmpegStatus> {
    let ffmpeg_version = version(path, "ffmpeg version ").await?;
    let ffprobe = version(probe, "ffprobe version ").await;
    Some(FfmpegStatus {
        ffmpeg_found: true,
        ffmpeg_path: display_path(path),
        ffmpeg_bytes: crate::file_bytes(&display_path(path)),
        ffprobe_bytes: ffprobe
            .as_ref()
            .and_then(|_| crate::file_bytes(&display_path(probe))),
        ffmpeg_version,
        ffprobe_found: ffprobe.is_some(),
        ffprobe_path: if ffprobe.is_some() {
            display_path(probe)
        } else {
            String::new()
        },
        ffprobe_version: ffprobe.unwrap_or_default(),
        ..Default::default()
    })
}

async fn select(
    mut receiver: mpsc::Receiver<PathBuf>,
    progress: Option<Arc<ProgressReporter>>,
) -> Option<FfmpegStatus> {
    let mut best = Selection::default();
    let mut builds = Vec::new();
    while let Some(path) = receiver.recv().await {
        if path
            .file_name()
            .is_some_and(|n| n.eq_ignore_ascii_case("ffprobe.exe"))
        {
            if best.probe.is_none() {
                if let Some(ver) = version(&path, "ffprobe version ").await {
                    best.probe = Some((display_path(&path), ver));
                }
            }
            continue;
        }
        let Some(mut status) = inspect(&path, &path.with_file_name("ffprobe.exe")).await else {
            continue;
        };
        if status.ffprobe_found && best.probe.is_none() {
            best.probe = Some((status.ffprobe_path.clone(), status.ffprobe_version.clone()));
        }
        status.gpu = probe_gpu_encoder(&path, false).await.ok();
        if let Some(progress) = &progress {
            progress.builds.fetch_add(1, Ordering::Relaxed);
            progress.emit(true);
        }
        let gpu = status.gpu.as_ref().is_some_and(|result| result.available);
        builds.push(status.clone());
        best.add(status, gpu);
    }
    let mut selected = best.finish()?;
    selected.builds = builds;
    Some(selected)
}

async fn search(
    config: FfmpegConfig,
    deep: bool,
    progress: Option<Arc<ProgressReporter>>,
) -> Option<FfmpegStatus> {
    let (sender, receiver) = mpsc::channel(8);
    let traversal_progress = progress.clone();
    tauri::async_runtime::spawn_blocking(move || {
        candidate_paths(config, deep, sender, traversal_progress)
    });
    let result = select(receiver, progress.clone()).await;
    if let Some(progress) = progress {
        progress.emit(true);
    }
    result
}

pub(super) async fn configure(
    startup: bool,
    search_id: Option<String>,
    window: Option<tauri::Window>,
) -> Result<FfmpegStatus, String> {
    let config = load_ffmpeg_config();
    if startup && config.manual {
        if let Some(mut status) = inspect(
            Path::new(&config.ffmpeg_path),
            Path::new(&config.ffprobe_path),
        )
        .await
        {
            if status.ffprobe_found {
                status.manual = true;
                if let Some(scan) = search(config.clone(), false, None).await {
                    status.builds = scan.builds;
                }
                return Ok(status);
            }
        }
    }
    let result = if let Some(id) = search_id {
        let token = CancellationToken::new();
        {
            let mut active = SEARCH.lock().map_err(|error| error.to_string())?;
            if active.is_some() {
                return Err("An FFmpeg search is already running".into());
            }
            *active = Some((id.clone(), token.clone()));
        }
        let progress = window.map(|window| {
            Arc::new(ProgressReporter {
                window,
                search_id: id,
                entries: AtomicU64::new(0),
                builds: AtomicU64::new(0),
                last_emitted: Mutex::new(Instant::now()),
            })
        });
        if let Some(progress) = &progress {
            progress.emit(true);
        }
        let result = tokio::select! {
            biased;
            _ = token.cancelled() => None,
            result = search(config.clone(), true, progress) => result,
        };
        SEARCH.lock().map_err(|error| error.to_string())?.take();
        result
    } else {
        search(config.clone(), false, None).await
    };

    let Some(mut status) = result else {
        return crate::check_ffmpeg_status();
    };
    // A previous search must not undo a manual save made while it was running.
    let latest = load_ffmpeg_config();
    if latest.discovered_at != config.discovered_at && !latest.ffmpeg_path.is_empty() {
        return crate::check_ffmpeg_status();
    }
    if status.ffmpeg_path != config.ffmpeg_path
        || status.ffprobe_path != config.ffprobe_path
        || config.manual
    {
        save_ffmpeg_config(&FfmpegConfig {
            ffmpeg_path: status.ffmpeg_path.clone(),
            ffprobe_path: status.ffprobe_path.clone(),
            ..Default::default()
        })?;
    }
    // Let the regular GPU check handle UI testing overrides.
    if crate::load_hardware_override().is_some() {
        status.gpu = None;
    }
    Ok(status)
}

#[tauri::command]
pub(crate) fn cancel_compatible_ffmpeg_search(search_id: String) {
    if let Ok(active) = SEARCH.lock() {
        if let Some((id, token)) = active.as_ref() {
            if id == &search_id {
                token.cancel();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(name: &str, paired: bool) -> FfmpegStatus {
        FfmpegStatus {
            ffmpeg_found: true,
            ffmpeg_path: name.to_owned(),
            ffmpeg_version: "ffmpeg version test".into(),
            ffprobe_found: paired,
            ffprobe_path: if paired {
                format!("{name}/ffprobe")
            } else {
                String::new()
            },
            ffprobe_version: String::new(),
            ..Default::default()
        }
    }

    #[test]
    fn nvenc_beats_first_cpu_pair_and_prefers_its_own_probe() {
        let mut best = Selection::default();
        best.add(status("installed", true), false);
        best.add(status("orphan", false), true);
        assert!(!best.gpu.as_ref().unwrap().ffprobe_found);
        best.add(status("portable", true), true);
        assert_eq!(best.finish().unwrap().ffprobe_path, "portable/ffprobe");
    }

    #[test]
    fn installed_cpu_pair_beats_saved_download_when_neither_can_encode_on_gpu() {
        let mut best = Selection::default();
        best.add(status("installed", true), false);
        best.add(status("download", true), false);
        assert_eq!(best.finish().unwrap().ffmpeg_path, "installed");
    }

    #[test]
    fn uses_valid_standalone_probe_if_gpu_build_lacks_a_sibling() {
        let mut best = Selection::default();
        best.add(status("portable", false), true);
        best.probe = Some(("standalone".into(), "ffprobe version test".into()));
        let result = best.finish().unwrap();
        assert!(result.ffprobe_found);
        assert_eq!(result.ffprobe_path, "standalone");
    }

    #[test]
    fn old_configs_are_eligible_for_rediscovery() {
        let config: FfmpegConfig = serde_json::from_str(
            r#"{"ffmpeg_path":"old","ffprobe_path":"probe","discovered_at":"date"}"#,
        )
        .unwrap();
        assert!(!config.manual);
    }

    #[cfg(windows)]
    #[test]
    fn installed_directory_precedes_portable_and_path_download() {
        let dirs = fast_dirs(
            Some(PathBuf::from(r"C:\app")),
            std::ffi::OsStr::new(r"C:\Downloads\bin"),
        );
        assert_eq!(dirs[0], PathBuf::from(r"C:\ffmpeg\bin"));
        assert!(dirs.ends_with(&[
            r"C:\app\ffmpeg\bin".into(),
            r"C:\app".into(),
            r"C:\Downloads\bin".into()
        ]));
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "requires two local FFmpeg builds and an NVIDIA GPU"]
    async fn real_nvenc_selection() {
        let incompatible = PathBuf::from(std::env::var_os("FFMPEG_INCOMPATIBLE").unwrap());
        let compatible = PathBuf::from(std::env::var_os("FFMPEG_COMPATIBLE").unwrap());
        assert!(
            !probe_gpu_encoder(&incompatible, false)
                .await
                .unwrap()
                .available
        );
        let (sender, receiver) = mpsc::channel(2);
        sender.send(incompatible).await.unwrap();
        sender.send(compatible.clone()).await.unwrap();
        drop(sender);
        let result = select(receiver, None).await.unwrap();
        assert!(result.gpu.as_ref().unwrap().available);
        assert_eq!(result.builds.len(), 2);
        assert!(!result.builds[0].gpu.as_ref().unwrap().available);
        assert_eq!(
            result.ffmpeg_bytes,
            Some(compatible.metadata().unwrap().len())
        );
        assert!(result.ffprobe_bytes.unwrap() > 0);
        assert_eq!(result.ffmpeg_path, display_path(&compatible));
        assert_eq!(
            result.ffprobe_path,
            display_path(&compatible.with_file_name("ffprobe.exe"))
        );
    }
}
