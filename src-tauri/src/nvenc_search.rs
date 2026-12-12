use crate::{
    ffmpeg_probe_command, load_ffmpeg_config, probe_gpu_encoder, save_ffmpeg_paths, FfmpegPaths,
};
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf, Prefix};
use std::sync::Mutex;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use walkdir::WalkDir;

static SEARCH: Mutex<Option<(String, CancellationToken)>> = Mutex::new(None);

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

fn candidate_paths(current: &Path, sender: mpsc::Sender<PathBuf>) {
    let drives = fixed_drives();
    let mut seen = HashSet::new();
    if on_fixed_drive(current, &drives) {
        if let Ok(path) = current.canonicalize() {
            seen.insert(path);
        }
    }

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
    let app_dir = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf));
    let fast_dirs = std::env::split_paths(&path)
        .chain(app_dir)
        .chain(crate::standard_binary_dirs());
    for dir in fast_dirs {
        if !send_candidate(&dir.join("ffmpeg.exe")) {
            return;
        }
    }

    let roots = dirs::download_dir()
        .into_iter()
        .chain(dirs::desktop_dir())
        .chain(
            drives
                .iter()
                .map(|&letter| PathBuf::from(format!("{}:\\", char::from(letter)))),
        );
    for root in roots.filter(|path| on_fixed_drive(path, &drives)) {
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
            if sender.is_closed()
                || (entry.file_type().is_file()
                    && entry.file_name().eq_ignore_ascii_case("ffmpeg.exe")
                    && !send_candidate(entry.path()))
            {
                return;
            }
        }
    }
}

async fn is_ffmpeg_tool(path: &Path, version_prefix: &str) -> bool {
    if !path.is_file() {
        return false;
    }
    let mut cmd = ffmpeg_probe_command(path);
    cmd.arg("-version");
    matches!(tokio::time::timeout(Duration::from_secs(5), cmd.output()).await,
        Ok(Ok(output)) if output.status.success() && output.stdout.starts_with(version_prefix.as_bytes()))
}

fn display_path(path: &Path) -> String {
    path.to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_owned()
}

async fn search() -> Option<FfmpegPaths> {
    let config = load_ffmpeg_config();
    let current_ffmpeg = PathBuf::from(config.ffmpeg_path);
    let current_ffprobe = PathBuf::from(config.ffprobe_path);
    let (sender, mut receiver) = mpsc::channel(8);
    tauri::async_runtime::spawn_blocking(move || candidate_paths(&current_ffmpeg, sender));

    let mut unpaired_candidate = None;
    while let Some(path) = receiver.recv().await {
        if !is_ffmpeg_tool(&path, "ffmpeg version ").await
            || !probe_gpu_encoder(&path, false)
                .await
                .is_ok_and(|result| result.available)
        {
            continue;
        }

        let sibling = path.with_file_name("ffprobe.exe");
        let ffprobe_path = if is_ffmpeg_tool(&sibling, "ffprobe version ").await {
            display_path(&sibling)
        } else if is_ffmpeg_tool(&current_ffprobe, "ffprobe version ").await {
            display_path(&current_ffprobe)
        } else {
            String::new()
        };
        let candidate = FfmpegPaths {
            ffmpeg_path: display_path(&path),
            ffprobe_path,
        };
        if !candidate.ffprobe_path.is_empty() {
            return Some(candidate);
        }
        unpaired_candidate.get_or_insert(candidate);
    }
    unpaired_candidate
}

#[tauri::command]
pub(crate) async fn find_compatible_ffmpeg(
    search_id: String,
) -> Result<Option<FfmpegPaths>, String> {
    let token = CancellationToken::new();
    {
        let mut active = SEARCH.lock().map_err(|error| error.to_string())?;
        if active.is_some() {
            return Err("An FFmpeg search is already running".into());
        }
        *active = Some((search_id, token.clone()));
    }
    let result = tokio::select! {
        _ = token.cancelled() => None,
        result = search() => result,
    };
    SEARCH.lock().map_err(|error| error.to_string())?.take();
    Ok(result)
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

#[tauri::command]
pub(crate) async fn use_compatible_ffmpeg(
    ffmpeg_path: String,
    ffprobe_path: String,
) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("NVENC search is supported on Windows".into());
    }
    let path = Path::new(&ffmpeg_path);
    if !on_fixed_drive(path, &fixed_drives())
        || !is_ffmpeg_tool(path, "ffmpeg version ").await
        || !probe_gpu_encoder(path, false).await?.available
        || !is_ffmpeg_tool(Path::new(&ffprobe_path), "ffprobe version ").await
    {
        return Err("The selected FFmpeg or FFprobe is no longer usable".into());
    }
    save_ffmpeg_paths(ffmpeg_path, ffprobe_path)?;
    Ok(())
}
