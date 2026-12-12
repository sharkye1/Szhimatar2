use lazy_static::lazy_static;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

lazy_static! {
    static ref MERGER_RE: Regex =
        Regex::new(r#"\[Merger\]\s+Merging formats into "([^"]+)""#).expect("valid merger regex");
    static ref DEST_RE: Regex =
        Regex::new(r#"\[download\]\s+Destination:\s+(.+)$"#).expect("valid dest regex");
    static ref ALREADY_DOWNLOADED_RE: Regex =
        Regex::new(r#"\[download\]\s+(.+?)\s+has already been downloaded"#).expect("valid already downloaded regex");
    static ref EXTRACT_AUDIO_RE: Regex =
        Regex::new(r#"\[ExtractAudio\]\s+Destination:\s+(.+)$"#).expect("valid extract audio regex");
    static ref PROXY_REQUIRED_HOSTS: Arc<Mutex<HashSet<String>>> =
        Arc::new(Mutex::new(HashSet::new()));
}

pub fn sanitize_url_input(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some((scheme, address)) = trimmed.split_once("://") {
        if matches!(scheme, "http" | "https") {
            // Only remove a repeated URL. Embed links can contain another URL.
            for (offset, _) in address.match_indices("://") {
                for suffix in ["https", "http"] {
                    if let Some(first) = address[..offset].strip_suffix(suffix) {
                        if first == &address[offset + 3..] {
                            return trimmed[..scheme.len() + 3 + first.len()].to_string();
                        }
                    }
                }
            }
        }
    }
    trimmed.to_string()
}

pub fn extract_host_from_url(url: &str) -> Option<String> {
    let clean = sanitize_url_input(url);
    let parsed = if clean.contains("://") {
        reqwest::Url::parse(&clean)
    } else {
        reqwest::Url::parse(&format!("https://{clean}"))
    }.ok()?;
    Some(parsed.host_str()?.trim_start_matches("www.").to_string())
}

pub fn mark_host_requires_proxy(url: &str) {
    if let Some(host) = extract_host_from_url(url) {
        if let Ok(mut set) = PROXY_REQUIRED_HOSTS.lock() {
            set.insert(host);
        }
    }
}

pub fn unmark_host_requires_proxy(url: &str) {
    if let Some(host) = extract_host_from_url(url) {
        if let Ok(mut set) = PROXY_REQUIRED_HOSTS.lock() {
            set.remove(&host);
        }
    }
}

pub fn does_host_require_proxy(url: &str) -> bool {
    if let Some(host) = extract_host_from_url(url) {
        if let Ok(set) = PROXY_REQUIRED_HOSTS.lock() {
            return set.iter().any(|d| host == *d || host.ends_with(&format!(".{}", d)));
        }
    }
    false
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FormatOption {
    pub label: String,
    pub quality: String,
    pub format: String,
    pub ext: String,
    pub height: Option<u32>,
    pub filesize: Option<u64>,
    pub is_audio_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoMetadataResponse {
    pub title: Option<String>,
    pub duration: Option<f64>,
    pub formats: Vec<FormatOption>,
}

#[derive(Debug, Deserialize)]
struct YtDlpFormat {
    ext: Option<String>,
    height: Option<u32>,
    filesize: Option<u64>,
    filesize_approx: Option<u64>,
    acodec: Option<String>,
    vcodec: Option<String>,
}

impl YtDlpFormat {
    fn effective_filesize(&self) -> Option<u64> {
        self.filesize.or(self.filesize_approx)
    }

    fn has_video(&self) -> bool {
        match self.vcodec.as_deref() {
            Some(codec) => codec != "none",
            None => !matches!(
                self.ext.as_deref(),
                Some("aac" | "flac" | "m4a" | "mka" | "mp3" | "oga" | "ogg" | "opus" | "wav")
            ),
        }
    }

    fn has_audio(&self) -> bool {
        self.acodec.as_deref() != Some("none")
    }
}

#[derive(Debug, Deserialize)]
struct YtDlpInfo {
    title: Option<String>,
    duration: Option<f64>,
    #[serde(default)]
    formats: Vec<YtDlpFormat>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DownloadStartedPayload {
    pub job_id: String,
    pub url: String,
    pub title: Option<String>,
    pub save_path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DownloadProgressPayload {
    pub job_id: String,
    pub url: String,
    pub title: Option<String>,
    pub progress_percent: Option<f64>,
    pub eta: Option<String>,
    pub eta_for_current_stream: bool,
    pub speed: Option<String>,
    pub total_size: Option<String>,
    pub line: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DownloadCompletePayload {
    pub job_id: String,
    pub url: String,
    pub title: String,
    pub file_path: String,
    pub file_size: String,
    pub file_size_bytes: u64,
    pub duration_seconds: Option<f64>,
    pub duration_formatted: Option<String>,
    pub save_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TechnicalDetails {
    pub timestamp: String,
    pub url: String,
    pub command: String,
    pub executable: String,
    pub arguments: Vec<String>,
    pub exit_code: Option<i32>,
    pub status: String,
    pub error_classification: Option<String>,
    pub stdout: Option<String>,
    pub stderr: Option<String>,
    pub os: String,
    pub arch: String,
    pub is_network_error: bool,
    pub hint: Option<String>,
    pub environment: Option<Vec<String>>,
}

impl std::fmt::Display for TechnicalDetails {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} (exit code: {:?})", self.status, self.exit_code)
    }
}

impl std::error::Error for TechnicalDetails {}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadErrorPayload {
    pub job_id: String,
    pub url: String,
    pub error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<TechnicalDetails>,
}

fn yt_dlp_executable_name() -> &'static str {
    if cfg!(windows) {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    }
}

fn yt_dlp_root_dir() -> Result<PathBuf, String> {
    Ok(crate::get_app_data_dir().join("yt-dlp"))
}

fn yt_dlp_path() -> Result<PathBuf, String> {
    Ok(yt_dlp_root_dir()?.join(yt_dlp_executable_name()))
}

fn format_bytes(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;

    let b = bytes as f64;
    if b >= GB {
        format!("{:.1} GB", b / GB)
    } else if b >= MB {
        format!("{:.1} MB", b / MB)
    } else if b >= KB {
        format!("{:.1} KB", b / KB)
    } else {
        format!("{} B", bytes)
    }
}

fn format_duration_compact(seconds: f64) -> String {
    let s = seconds.round().max(0.0) as u64;
    let mins = s / 60;
    let secs = s % 60;
    if mins >= 60 {
        let hrs = mins / 60;
        let mins_rem = mins % 60;
        format!("{:02}:{:02}:{:02}", hrs, mins_rem, secs)
    } else {
        format!("{:02}:{:02}", mins, secs)
    }
}

fn resolve_ffmpeg_location() -> Option<PathBuf> {
    let config_path = crate::get_app_data_dir().join("ffmpeg.json");
    if config_path.exists() {
        if let Ok(content) = fs::read_to_string(&config_path) {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&content) {
                if let Some(ffmpeg_path_str) = value.get("ffmpeg_path").and_then(|v| v.as_str()) {
                    let trimmed = ffmpeg_path_str.trim().trim_matches('"').trim_matches('\'');
                    if !trimmed.is_empty() {
                        let path = PathBuf::from(trimmed);
                        if path.exists() {
                            if let Some(parent) = path.parent() {
                                return Some(parent.to_path_buf());
                            } else {
                                return Some(path);
                            }
                        }
                    }
                }
            }
        }
    }

    #[cfg(windows)]
    {
        for dir in &[
            PathBuf::from("C:\\ffmpeg\\bin"),
            PathBuf::from("C:\\ffmpeg"),
            PathBuf::from("C:\\Program Files\\ffmpeg\\bin"),
            PathBuf::from("C:\\Program Files\\ffmpeg"),
            PathBuf::from("C:\\Program Files (x86)\\ffmpeg\\bin"),
            PathBuf::from("C:\\Program Files (x86)\\ffmpeg"),
        ] {
            if dir.join("ffmpeg.exe").exists() {
                return Some(dir.clone());
            }
        }
    }

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            #[cfg(windows)]
            let ffmpeg_binary = dir.join("ffmpeg.exe");
            #[cfg(not(windows))]
            let ffmpeg_binary = dir.join("ffmpeg");

            if ffmpeg_binary.is_file() {
                return Some(dir);
            }
        }
    }

    None
}

fn yt_dlp_download_filename() -> Result<&'static str, String> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => Ok("yt-dlp.exe"),
        ("macos", "x86_64") | ("macos", "aarch64") => Ok("yt-dlp_macos"),
        ("linux", "x86_64") => Ok("yt-dlp_linux"),
        (os, arch) => Err(format!("Unsupported OS/Arch: {}/{}", os, arch)),
    }
}

fn yt_dlp_download_url() -> Result<String, String> {
    let filename = yt_dlp_download_filename()?;
    Ok(format!(
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/{}",
        filename
    ))
}

fn ensure_parent_dir(path: &PathBuf) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Failed to resolve yt-dlp directory".to_string())?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())
}

fn install_permissions(_path: &PathBuf) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;

        let mut perms = fs::metadata(_path)
            .map_err(|e| e.to_string())?
            .permissions();
        perms.set_mode(0o755);
        fs::set_permissions(_path, perms).map_err(|e| e.to_string())?;
    }

    Ok(())
}

pub fn is_network_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("timed out")
        || lower.contains("timeout")
        || lower.contains("timedout")
        || lower.contains("getaddrinfo")
        || lower.contains("urlopen error")
        || lower.contains("connection refused")
        || lower.contains("connection reset")
        || lower.contains("network is unreachable")
        || lower.contains("network is down")
        || lower.contains("no route to host")
        || lower.contains("temporary failure in name resolution")
        || lower.contains("nodename nor servname")
        || lower.contains("name or service not known")
        || lower.contains("remote end closed")
        || lower.contains("remotedisconnected")
        || lower.contains("certificate verify failed")
        || lower.contains("ssl error")
        || lower.contains("tls error")
        || lower.contains("http error 403")
        || lower.contains("http error 401")
        || lower.contains("http error 451")
        || lower.contains("georestricted")
        || lower.contains("geo-restricted")
        || lower.contains("not available in your country")
        || lower.contains("blocked in your country")
        || lower.contains("http error 429")
        || lower.contains("winerror 10060")
        || lower.contains("winerror 10054")
        || lower.contains("winerror 10051")
        || lower.contains("errno 60")
        || lower.contains("errno 8")
        || lower.contains("сбой сети")
        || lower.contains("таймаут")
}

pub fn classify_error_message(err: &str) -> (bool, Option<String>) {
    let lower = err.to_ascii_lowercase();

    // 1. Connection Reset / ECONNRESET
    if lower.contains("errno 54")
        || lower.contains("10054")
        || lower.contains("connection reset")
        || lower.contains("remotedisconnected")
        || lower.contains("remote end closed")
    {
        return (
            true,
            Some("Сброс соединения (ECONNRESET / Errno 54 / WinError 10054). Сетевой поток разорван сервером или промежуточным оборудованием (DPI / блокировка провайдером / РКН).".to_string()),
        );
    }

    // 2. Timeout
    if lower.contains("timed out")
        || lower.contains("timeout")
        || lower.contains("timedout")
        || lower.contains("errno 60")
        || lower.contains("winerror 10060")
        || lower.contains("таймаут")
    {
        return (
            true,
            Some("Таймаут подключения (ETIMEDOUT / Errno 60 / WinError 10060). Превышено время ожидания ответа от сервера; возможна потеря пакетов или замедление/блокировка фаерволом/DPI.".to_string()),
        );
    }

    // 3. DNS Lookup Failure
    if lower.contains("getaddrinfo")
        || lower.contains("nodename nor servname")
        || lower.contains("name or service not known")
        || lower.contains("temporary failure in name resolution")
        || lower.contains("errno 8")
        || lower.contains("errno 11001")
    {
        return (
            true,
            Some("Сбой DNS (getaddrinfo / Errno 8 / WinError 11001). Не удалось разрешить доменное имя в IP-адрес. Проверьте интернет или настройки DNS.".to_string()),
        );
    }

    // 4. Connection Refused
    if lower.contains("connection refused")
        || lower.contains("winerror 10061")
        || lower.contains("errno 61")
    {
        return (
            true,
            Some("Соединение отклонено (ECONNREFUSED / Errno 61 / WinError 10061). Удаленный сервер или локальный прокси отклонил попытку подключения.".to_string()),
        );
    }

    // 5. Network / Host Unreachable
    if lower.contains("network is unreachable")
        || lower.contains("network is down")
        || lower.contains("no route to host")
        || lower.contains("winerror 10051")
        || lower.contains("errno 65")
    {
        return (
            true,
            Some("Сеть недоступна (ENETUNREACH / EHOSTUNREACH). Отсутствует сетевой маршрут к хосту либо отключен интернет.".to_string()),
        );
    }

    // 6. TLS / SSL Failure
    if lower.contains("certificate verify failed")
        || lower.contains("ssl error")
        || lower.contains("tls error")
        || lower.contains("sslv3")
        || lower.contains("handshake_failure")
    {
        return (
            true,
            Some("Сбой TLS/SSL рукопожатия. Ошибка проверки сертификата или перехват зашифрованного HTTPS-трафика.".to_string()),
        );
    }

    // 7. HTTP 403 Forbidden
    if lower.contains("http error 403") || lower.contains("403 forbidden") {
        return (
            false,
            Some("HTTP 403 Forbidden. Доступ к медиа запрещен сервером (гео-блокировка по стране/IP, приватный доступ или устаревший токен).".to_string()),
        );
    }

    // 8. HTTP 429 Too Many Requests
    if lower.contains("http error 429") || lower.contains("too many requests") {
        return (
            false,
            Some("HTTP 429 Too Many Requests. Превышен лимит запросов к серверу платформы (Rate Limiting).".to_string()),
        );
    }

    // 9. Bot detection / Captcha
    if lower.contains("sign in to confirm")
        || lower.contains("confirm you")
        || lower.contains("bot")
        || lower.contains("captcha")
    {
        return (
            false,
            Some("Защита от ботов / Требуется вход. Сервис заблокировал автоматический запрос и требует авторизацию через браузер.".to_string()),
        );
    }

    // 10. Private / Unavailable video
    if lower.contains("video unavailable")
        || lower.contains("private video")
        || lower.contains("this video has been removed")
    {
        return (
            false,
            Some("Медиафайл недоступен. Видео удалено автором, скрыто приватностью или ограничено для вашего региона.".to_string()),
        );
    }

    // 11. Unsupported URL
    if lower.contains("unsupported url") {
        return (
            false,
            Some("yt-dlp не нашёл медиа по этому адресу. Попробуйте ссылку на отдельную запись или на файл.".to_string()),
        );
    }

    if lower.contains("requested format is not available") {
        return (
            false,
            Some("Выбранный формат недоступен. Проверьте ссылку заново или выберите «Best Quality (Auto)».".to_string()),
        );
    }

    if lower.contains("only works when logged-in")
        || lower.contains("login required")
        || lower.contains("you need to log in")
    {
        return (
            false,
            Some("Для этой ссылки сайт требует вход в аккаунт.".to_string()),
        );
    }

    // 12. HTTP 404 Not Found
    if lower.contains("http error 404") || lower.contains("404: not found") || lower.contains("404 not found") {
        return (
            false,
            Some("HTTP 404 Not Found. Запрашиваемая страница или медиафайл не найдены на сервере платформы.".to_string()),
        );
    }

    // 13. HTTP 5xx Server Errors
    if lower.contains("http error 500")
        || lower.contains("http error 502")
        || lower.contains("http error 503")
        || lower.contains("http error 504")
        || lower.contains("502 bad gateway")
        || lower.contains("503 service unavailable")
        || lower.contains("504 gateway time-out")
        || lower.contains("gateway timeout")
    {
        return (
            true,
            Some("Сбой сервера платформы (HTTP 5xx / Bad Gateway / Service Unavailable). Сервер источника перегружен или временно недоступен.".to_string()),
        );
    }

    // 14. FFmpeg / Postprocessor Error
    if lower.contains("ffprobe and ffmpeg not found")
        || lower.contains("ffmpeg not found")
        || lower.contains("ffmpeg is not installed")
        || lower.contains("ffprobe not found")
        || lower.contains("postprocessing: error opening output")
        || lower.contains("please install or provide the path to a working ffmpeg")
    {
        return (
            false,
            Some("Ошибка постобработки / Отсутствует FFmpeg. yt-dlp не смог объединить видео и аудио или сконвертировать файл.".to_string()),
        );
    }

    // 15. Members-only / Premium / DRM
    if lower.contains("join this channel to get access")
        || lower.contains("members-only")
        || lower.contains("music premium members")
        || lower.contains("drm protected")
        || lower.contains("this video is drm protected")
    {
        return (
            false,
            Some("Платный или защищенный DRM контент. Видео доступно только спонсорам канала, подписчикам Premium или защищено DRM-шифрованием.".to_string()),
        );
    }

    // 16. Extractor / JS Player Failure
    if lower.contains("unable to extract yt initial data")
        || lower.contains("unable to extract video data")
        || lower.contains("unable to extract js player")
        || lower.contains("extractor error")
    {
        return (
            false,
            Some("Сбой экстрактора yt-dlp. Изменились внутренние алгоритмы платформы видеохостинга.".to_string()),
        );
    }

    let is_net = is_network_error(err);
    (
        is_net,
        if is_net {
            Some("Сетевая ошибка при обращении к ресурсу".to_string())
        } else {
            None
        },
    )
}

pub fn build_technical_details(
    url: &str,
    executable: &Path,
    args: &[String],
    exit_code: Option<i32>,
    status: String,
    stdout: Option<String>,
    stderr: Option<String>,
) -> TechnicalDetails {
    let combined = format!(
        "{}\n{}\n{}",
        status,
        stderr.as_deref().unwrap_or_default(),
        stdout.as_deref().unwrap_or_default()
    );
    let (is_net, classification) = classify_error_message(&combined);

    let command_str = format!(
        "\"{}\" {}",
        executable.to_string_lossy(),
        args.iter()
            .map(|a| {
                if a.contains(' ') || a.contains('"') {
                    format!("\"{}\"", a.replace('"', "\\\""))
                } else {
                    a.clone()
                }
            })
            .collect::<Vec<_>>()
            .join(" ")
    );

    let hint = if is_net {
        Some("Проверьте интернет-соединение или включите VPN/прокси (возможно, ресурс заблокирован в вашем регионе).".to_string())
    } else if let Some(ref cls) = classification {
        if cls.contains("FFmpeg") {
            Some("Убедитесь, что в системе установлен FFmpeg или укажите путь к нему в настройках приложения.".to_string())
        } else if cls.contains("экстрактора") {
            Some("Возможно, видеохостинг обновил плеер. Обновите yt-dlp в настройках или повторите попытку позже.".to_string())
        } else if cls.contains("404") {
            Some("Проверьте правильность ссылки, возможно видео или страница были удалены.".to_string())
        } else if cls.contains("DRM") || cls.contains("Платный") {
            Some("Этот контент требует платной авторизации или защищен DRM, поэтому его невозможно скачать напрямую.".to_string())
        } else {
            Some(cls.clone())
        }
    } else {
        None
    };

    let mut environment = Vec::new();
    let re_cred = Regex::new(r"://[^@]+@").ok();
    let mut seen_vars = std::collections::HashSet::new();
    for var in &["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy"] {
        let upper = var.to_uppercase();
        if seen_vars.contains(&upper) {
            continue;
        }
        if let Ok(val) = std::env::var(var) {
            seen_vars.insert(upper);
            let sanitized = if let Some(ref re) = re_cred {
                re.replace_all(&val, "://***:***@").to_string()
            } else {
                val
            };
            environment.push(format!("{}: {}", var, sanitized));
        }
    }

    if let Some(effective_proxy) = crate::proxy_manager::resolve_effective_proxy_url() {
        let sanitized = if let Some(ref re) = re_cred {
            re.replace_all(&effective_proxy, "://***:***@").to_string()
        } else {
            effective_proxy
        };
        environment.push(format!("Configured/Detected Proxy: {}", sanitized));
    }

    if environment.is_empty() {
        environment.push("Proxy: Прямое подключение (прокси не обнаружен в окружении)".to_string());
    }

    TechnicalDetails {
        timestamp: chrono::Utc::now().to_rfc3339(),
        url: url.to_string(),
        command: command_str,
        executable: executable.to_string_lossy().to_string(),
        arguments: args.to_vec(),
        exit_code,
        status,
        error_classification: classification,
        stdout: stdout.filter(|s| !s.trim().is_empty()),
        stderr: stderr.filter(|s| !s.trim().is_empty()),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        is_network_error: is_net,
        hint,
        environment: Some(environment),
    }
}

pub async fn ensure_yt_dlp_installed(app_handle: &AppHandle) -> Result<PathBuf, String> {
    static INSTALL_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _install_lock = INSTALL_LOCK.lock().await;
    let yt_dlp_path = yt_dlp_path()?;

    if yt_dlp_path.exists() {
        return Ok(yt_dlp_path);
    }

    ensure_parent_dir(&yt_dlp_path)?;

    let url = yt_dlp_download_url()?;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let response = client.get(&url).send().await.map_err(|e| {
        format!(
            "Не удалось загрузить модуль yt-dlp с GitHub ({}). Проверьте подключение к интернету или включите VPN/прокси.\n{}",
            url, e
        )
    })?;

    if !response.status().is_success() {
        return Err(format!(
            "Не удалось загрузить yt-dlp с {}: статус {}. Проверьте подключение к интернету или включите VPN/прокси.",
            url,
            response.status()
        ));
    }

    let bytes = response.bytes().await.map_err(|e| e.to_string())?;
    let temporary = yt_dlp_path.with_extension("installing");
    tokio::fs::write(&temporary, bytes).await.map_err(|e| e.to_string())?;
    install_permissions(&temporary)?;
    tokio::fs::rename(&temporary, &yt_dlp_path).await.map_err(|e| e.to_string())?;

    let _ = app_handle.emit_all(
        "download-manager-log",
        format!("yt-dlp downloaded to {}", yt_dlp_path.display()),
    );

    Ok(yt_dlp_path)
}

pub fn bootstrap_yt_dlp(app_handle: AppHandle) {
    tauri::async_runtime::spawn(async move {
        match ensure_yt_dlp_installed(&app_handle).await {
            Ok(_) => update_yt_dlp_in_background(app_handle),
            Err(error) => eprintln!("Failed to bootstrap yt-dlp: {}", error),
        }
    });
}

pub fn update_yt_dlp_in_background(app_handle: AppHandle) {
    let yt_dlp_path = match yt_dlp_path() {
        Ok(path) => path,
        Err(error) => {
            eprintln!("Failed to resolve yt-dlp path for update: {}", error);
            return;
        }
    };

    if !yt_dlp_path.exists() {
        eprintln!(
            "yt-dlp update skipped because binary does not exist: {}",
            yt_dlp_path.display()
        );
        return;
    }

    tauri::async_runtime::spawn(async move {
        let mut cmd = tokio::process::Command::new(&yt_dlp_path);
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        cmd.env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUTF8", "1")
            .arg("-U");
        let output = cmd.output().await;

        match output {
            Ok(output) => {
                if output.status.success() {
                    let _ = app_handle.emit_all(
                        "download-manager-log",
                        String::from_utf8_lossy(&output.stdout).to_string(),
                    );
                } else {
                    eprintln!(
                        "yt-dlp update failed: {}",
                        String::from_utf8_lossy(&output.stderr)
                    );
                }
            }
            Err(error) => {
                eprintln!("Failed to run yt-dlp update command: {}", error);
            }
        }
    });
}


const VIDEO_QUALITY_AUTO: &str = "bestvideo*+bestaudio/bestvideo*";
const AUDIO_QUALITY_AUTO: &str = "bestaudio/best[acodec!=?none]";

fn choose_best_video_formats(info: &YtDlpInfo) -> Vec<FormatOption> {
    let mut by_height: BTreeMap<u32, &YtDlpFormat> = BTreeMap::new();
    let mut has_video = false;
    let has_audio = info.formats.iter().any(YtDlpFormat::has_audio);

    for format in &info.formats {
        if !format.has_video() {
            continue;
        }

        has_video = true;

        if let Some(height) = format.height {
            if height == 0 {
                continue;
            }

            let entry = by_height.entry(height).or_insert(format);
            let ext = format.ext.as_deref().unwrap_or("");
            let existing_ext = entry.ext.as_deref().unwrap_or("");

            if existing_ext != "mp4" && ext == "mp4" {
                *entry = format;
            } else if ext == existing_ext {
                let size = format.effective_filesize().unwrap_or(0);
                let existing_size = entry.effective_filesize().unwrap_or(0);
                if size > existing_size {
                    *entry = format;
                }
            }
        }
    }

    let mut options = Vec::new();

    if has_video {
        options.push(FormatOption {
            label: "Best Quality (Auto)".to_string(),
            quality: VIDEO_QUALITY_AUTO.to_string(),
            format: "best".to_string(),
            ext: "best".to_string(),
            height: None,
            filesize: None,
            is_audio_only: false,
        });

        options.push(FormatOption {
            label: "MP4 (Auto)".to_string(),
            quality: VIDEO_QUALITY_AUTO.to_string(),
            format: "mp4".to_string(),
            ext: "mp4".to_string(),
            height: None,
            filesize: None,
            is_audio_only: false,
        });

        for (height, format) in by_height.iter().rev() {
            let (container, label) = match format.ext.as_deref() {
                Some("mp4") => ("mp4", "MP4"),
                Some("webm") => ("webm", "WEBM"),
                _ => ("best", "Original"),
            };
            options.push(FormatOption {
                label: format!("{label} {height}p"),
                quality: format!("bestvideo*[height={height}]+bestaudio/bestvideo*[height={height}]"),
                format: container.to_string(),
                ext: container.to_string(),
                height: Some(*height),
                filesize: format.effective_filesize(),
                is_audio_only: false,
            });
        }
    }

    if has_audio {
        options.push(FormatOption {
            label: if has_video { "Audio Only (MP3)" } else { "Audio (MP3)" }.to_string(),
            quality: AUDIO_QUALITY_AUTO.to_string(),
            format: "mp3".to_string(),
            ext: "mp3".to_string(),
            height: None,
            filesize: None,
            is_audio_only: true,
        });
    }

    if has_audio && !has_video {
        options.push(FormatOption {
            label: "Audio (Original)".to_string(),
            quality: AUDIO_QUALITY_AUTO.to_string(),
            format: "best".to_string(),
            ext: "best".to_string(),
            height: None,
            filesize: None,
            is_audio_only: true,
        });
    }

    options
}

#[tauri::command]
pub fn get_system_download_dir() -> Result<String, String> {
    let dir = dirs::download_dir()
        .or_else(dirs::desktop_dir)
        .unwrap_or_else(|| crate::get_app_data_dir().join("downloads"));
    Ok(dir.display().to_string())
}

async fn fetch_formats_with_yt_dlp(
    app_handle: &AppHandle,
    url: &str,
    proxy: Option<&str>,
) -> Result<VideoMetadataResponse, TechnicalDetails> {
    let mut args = vec![
        "--dump-json".to_string(),
        "--encoding".to_string(),
        "utf-8".to_string(),
        "--force-ipv4".to_string(),
        "--socket-timeout".to_string(),
        "15".to_string(),
        "--retries".to_string(),
        "2".to_string(),
        "--fragment-retries".to_string(),
        "2".to_string(),
        "--no-check-certificates".to_string(),
        "--no-colors".to_string(),
        "--user-agent".to_string(),
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36".to_string(),
        "--no-warnings".to_string(),
        "--no-playlist".to_string(),
        "--playlist-items".to_string(),
        "1".to_string(),
        "--no-check-formats".to_string(),
        "--skip-download".to_string(),
        "--compat-options".to_string(),
        "no-youtube-unavailable-videos".to_string(),
    ];

    if let Some(p) = proxy {
        args.push("--proxy".to_string());
        args.push(p.to_string());
    }

    if let Some(ffmpeg_loc) = resolve_ffmpeg_location() {
        let normalized = ffmpeg_loc.to_string_lossy().replace('\\', "/");
        args.push("--ffmpeg-location".to_string());
        args.push(normalized);
    }

    let clean_url = sanitize_url_input(url);
    args.push(clean_url.clone());

    let yt_dlp_path = match ensure_yt_dlp_installed(app_handle).await {
        Ok(path) => path,
        Err(e) => {
            let details = build_technical_details(
                &clean_url,
                &PathBuf::from(yt_dlp_executable_name()),
                &args,
                None,
                format!("yt-dlp executable installation failed: {}", e),
                None,
                Some(e),
            );
            return Err(details);
        }
    };

    let mut command = tokio::process::Command::new(&yt_dlp_path);
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
        .kill_on_drop(true)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .args(&args);

    let timeout_duration = if proxy.is_some() {
        Duration::from_secs(25)
    } else {
        Duration::from_secs(20)
    };

    let output = match tokio::time::timeout(timeout_duration, command.output()).await {
        Ok(Ok(out)) => out,
        Ok(Err(e)) => {
            let details = build_technical_details(
                &clean_url,
                &yt_dlp_path,
                &args,
                None,
                format!("Failed to execute yt-dlp: {}", e),
                None,
                Some(e.to_string()),
            );
            return Err(details);
        }
        Err(_) => {
            let details = build_technical_details(
                url,
                &yt_dlp_path,
                &args,
                None,
                format!(
                    "Превышено время ожидания проверки ссылки (таймаут сети {} сек)",
                    timeout_duration.as_secs()
                ),
                None,
                Some(format!(
                    "Таймаут подключения ({} секунд). Сервер не ответил на запрос или соединение было сброшено/заблокировано сетевым оборудованием или провайдером (DPI / РКН / VPN).",
                    timeout_duration.as_secs()
                )),
            );
            return Err(details);
        }
    };

    if !output.status.success() {
        let stdout_str = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let stderr_str = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let details = build_technical_details(
            url,
            &yt_dlp_path,
            &args,
            output.status.code(),
            format!("yt-dlp format discovery failed with status: {}", output.status),
            if !stdout_str.is_empty() { Some(stdout_str) } else { None },
            if !stderr_str.is_empty() { Some(stderr_str) } else { None },
        );
        return Err(details);
    }

    let info: YtDlpInfo = match serde_json::from_slice(&output.stdout) {
        Ok(parsed) => parsed,
        Err(e) => {
            let stdout_str = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let stderr_str = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let details = build_technical_details(
                url,
                &yt_dlp_path,
                &args,
                output.status.code(),
                format!("Failed to parse metadata JSON from yt-dlp: {}", e),
                if !stdout_str.is_empty() { Some(stdout_str) } else { None },
                if !stderr_str.is_empty() { Some(stderr_str) } else { None },
            );
            return Err(details);
        }
    };

    let formats = choose_best_video_formats(&info);
    if formats.is_empty() {
        return Err(build_technical_details(
            url,
            &yt_dlp_path,
            &args,
            output.status.code(),
            "По ссылке не найдено доступное видео или аудио. Вставьте ссылку на отдельную запись.".to_string(),
            None,
            None,
        ));
    }
    Ok(VideoMetadataResponse {
        title: info.title,
        duration: info.duration,
        formats,
    })
}

#[tauri::command]
pub async fn get_video_formats(
    app_handle: AppHandle,
    url: String,
) -> Result<VideoMetadataResponse, TechnicalDetails> {
    let settings = crate::load_settings().unwrap_or_default();
    let proxy_mode = settings.proxy_mode;
    let effective_proxy = crate::proxy_manager::resolve_effective_proxy_url();

    let start_with_proxy = match proxy_mode.as_str() {
        "disabled" => false,
        "always" => effective_proxy.is_some(),
        _ => effective_proxy.is_some() && does_host_require_proxy(&url),
    };

    if start_with_proxy {
        if let Some(ref p) = effective_proxy {
            let res = fetch_formats_with_yt_dlp(&app_handle, &url, Some(p)).await;
            if res.is_ok() {
                mark_host_requires_proxy(&url);
                return res;
            }
            if proxy_mode != "always" {
                let _ = app_handle.emit_all(
                    "download-manager-log",
                    format!(
                        "Proxy attempt failed for {}, falling back to direct connection...",
                        url
                    ),
                );
                let direct_res = fetch_formats_with_yt_dlp(&app_handle, &url, None).await;
                if direct_res.is_ok() {
                    unmark_host_requires_proxy(&url);
                    return direct_res;
                }
            }
            return res;
        }
    }

    // Stage 1: Direct attempt
    let first_attempt = fetch_formats_with_yt_dlp(&app_handle, &url, None).await;
    match first_attempt {
        Ok(res) => {
            unmark_host_requires_proxy(&url);
            let _ = app_handle.emit_all(
                "download-manager-log",
                format!(
                    "Discovered yt-dlp formats for {}",
                    res.title.as_deref().unwrap_or("media")
                ),
            );
            Ok(res)
        }
        Err(direct_err) => {
            // Stage 2: Fallback to proxy if available and not disabled
            if proxy_mode != "disabled" {
                let fallback_proxy = effective_proxy
                    .clone()
                    .or_else(crate::proxy_manager::resolve_effective_proxy_url);
                if let Some(ref p_url) = fallback_proxy {
                    let _ = app_handle.emit_all(
                        "download-manager-log",
                        format!(
                            "Direct format discovery failed for {}, retrying via proxy ({})...",
                            url, p_url
                        ),
                    );

                    let second_attempt =
                        fetch_formats_with_yt_dlp(&app_handle, &url, Some(p_url)).await;
                    match second_attempt {
                        Ok(res) => {
                            mark_host_requires_proxy(&url);
                            let _ = app_handle.emit_all(
                                "download-manager-log",
                                format!(
                                    "Discovered yt-dlp formats for {} via proxy ({})",
                                    res.title.as_deref().unwrap_or("media"),
                                    p_url
                                ),
                            );
                            return Ok(res);
                        }
                        Err(mut proxy_err) => {
                            proxy_err.hint = Some(format!(
                                "Прямое подключение не удалось ({}), и подключение через прокси {} также завершилось ошибкой. Проверьте настройки прокси.",
                                direct_err.status, p_url
                            ));
                            return Err(proxy_err);
                        }
                    }
                }
            }
            Err(direct_err)
        }
    }
}

fn sanitize_meta_field(s: &str) -> Option<String> {
    let trimmed = s.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("na")
        || trimmed.eq_ignore_ascii_case("n/a")
        || trimmed.eq_ignore_ascii_case("unknown")
        || trimmed.eq_ignore_ascii_case("none")
    {
        None
    } else {
        Some(trimmed.to_string())
    }
}

const DOWNLOAD_PROGRESS_PREFIX: &str = "SZ_PROGRESS:";
const DOWNLOAD_STREAMS_PREFIX: &str = "SZ_STREAMS:";

#[derive(Deserialize)]
struct TransferProgress {
    status: String,
    downloaded_bytes: Option<u64>,
    total_bytes: Option<u64>,
    total_bytes_estimate: Option<f64>,
    fragment_index: Option<u64>,
    fragment_count: Option<u64>,
    #[serde(rename = "_eta_str")]
    eta: Option<String>,
    #[serde(rename = "eta")]
    eta_seconds: Option<f64>,
    #[serde(rename = "_speed_str")]
    speed: Option<String>,
    #[serde(rename = "speed")]
    bytes_per_second: Option<f64>,
}

impl TransferProgress {
    fn finished(&self) -> bool {
        self.status == "finished"
    }

    fn download_speed(&self) -> Option<f64> {
        self.bytes_per_second.filter(|speed| speed.is_finite() && *speed > 0.0)
    }

    fn remaining_seconds(&self) -> Option<f64> {
        self.eta_seconds
            .filter(|seconds| seconds.is_finite() && *seconds >= 0.0)
            .or_else(|| {
                let remaining = self.total_bytes?.saturating_sub(self.downloaded_bytes?);
                Some(remaining as f64 / self.download_speed()?)
            })
            .filter(|seconds| seconds.is_finite())
    }

    fn display_eta(&self) -> Option<String> {
        if self.finished() {
            return None;
        }
        self.eta.as_deref().and_then(sanitize_meta_field)
            .or_else(|| self.remaining_seconds().map(format_duration_compact))
    }

    fn fraction(&self) -> Option<f64> {
        if self.finished() {
            return Some(1.0);
        }
        let fraction = match (self.downloaded_bytes, self.total_bytes, self.fragment_count) {
            (Some(downloaded), Some(total), _) if total > 0 => downloaded as f64 / total as f64,
            // yt-dlp extrapolates byte estimates from the first fragments, whose
            // sizes can differ substantially from the rest of the stream.
            (_, _, Some(count)) if count > 1 => self.fragment_index? as f64 / count as f64,
            (Some(downloaded), _, Some(1)) => {
                let total = self.total_bytes_estimate.filter(|&total| total > 0.0)?;
                downloaded as f64 / total
            }
            _ => return None,
        };
        Some(fraction.min(1.0))
    }

    fn display_size(&self) -> Option<String> {
        self.total_bytes
            .map(format_bytes)
            .or_else(|| {
                self.total_bytes_estimate
                    .map(|size| format!("~{}", format_bytes(size as u64)))
            })
            .or_else(|| self.downloaded_bytes.map(format_bytes))
    }
}

#[derive(Deserialize)]
struct TransferMetadata {
    format_id: Option<String>,
    title: Option<String>,
    duration: Option<f64>,
}

fn parse_transfer(line: &str) -> Option<(TransferProgress, TransferMetadata)> {
    let (progress, info) = line.strip_prefix(DOWNLOAD_PROGRESS_PREFIX)?.split_once('|')?;
    Some((serde_json::from_str(progress).ok()?, serde_json::from_str(info).ok()?))
}

#[derive(Deserialize)]
struct DownloadStream {
    format_id: String,
    filesize: Option<u64>,
    filesize_approx: Option<u64>,
}

impl DownloadStream {
    fn size(&self) -> Option<u64> {
        self.filesize.or(self.filesize_approx).filter(|&size| size > 0)
    }
}

#[derive(Default)]
struct DownloadProgress {
    streams: Vec<DownloadStream>,
    fractions: BTreeMap<String, Option<f64>>,
}

struct DownloadProgressReport {
    percent: Option<f64>,
    size: Option<String>,
    eta: Option<String>,
    eta_for_current_stream: bool,
}

impl DownloadProgress {
    fn stream_fraction(&self, stream: &DownloadStream) -> Option<f64> {
        self.fractions.get(&stream.format_id).copied().unwrap_or(Some(0.0))
    }

    fn total_eta(&self, active_id: &str, transfer: &TransferProgress) -> Option<String> {
        let remaining_bytes = self.streams.iter()
            .filter(|stream| stream.format_id != active_id)
            .try_fold(0.0, |total, stream| {
                let fraction = self.stream_fraction(stream)?;
                if fraction == 1.0 {
                    return Some(total);
                }
                Some(total + stream.size()? as f64 * (1.0 - fraction))
            })?;
        if remaining_bytes == 0.0 {
            return transfer.display_eta();
        }
        let seconds = transfer.remaining_seconds()? + remaining_bytes / transfer.download_speed()?;
        seconds.is_finite().then(|| format_duration_compact(seconds))
    }

    fn update(
        &mut self,
        transfer: &TransferProgress,
        format_id: Option<&str>,
    ) -> DownloadProgressReport {
        let fraction = transfer.fraction();
        let eta = transfer.display_eta();
        let Some(format_id) = format_id.filter(|id| {
            self.streams.len() > 1 && self.streams.iter().any(|stream| stream.format_id == *id)
        }) else {
            return DownloadProgressReport {
                percent: fraction.map(|value| value * 98.0),
                size: transfer.display_size(),
                eta,
                eta_for_current_stream: false,
            };
        };

        self.fractions.insert(format_id.to_owned(), fraction);
        let total_size = self
            .streams
            .iter()
            .try_fold(0u64, |total, stream| total.checked_add(stream.size()?));
        let total_weight = total_size.map_or(self.streams.len() as f64, |size| size as f64);
        let completed_weight = self.streams.iter().try_fold(0.0, |total, stream| {
            let weight = total_size.and(stream.size()).map_or(1.0, |size| size as f64);
            Some(total + weight * self.stream_fraction(stream)?)
        });
        let size = total_size.map(|size| {
            let formatted = format_bytes(size);
            if self.streams.iter().all(|stream| stream.filesize.is_some()) {
                formatted
            } else {
                format!("~{formatted}")
            }
        });
        let total_eta = eta.as_ref().and_then(|_| self.total_eta(format_id, transfer));
        DownloadProgressReport {
            percent: completed_weight.map(|value| value / total_weight * 98.0),
            size,
            eta_for_current_stream: eta.is_some() && total_eta.is_none(),
            eta: total_eta.or(eta),
        }
    }
}

// A separate name per request also isolates concurrent downloads and qualities.
fn download_output_template() -> String {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let sequence = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("%(title).100s [%(id).40s]-{}-{}-{}.%(ext)s",
        std::process::id(), chrono::Utc::now().timestamp_micros(), sequence)
}

struct DownloadRegistration(String);

impl DownloadRegistration {
    fn new(job_id: &str, token: &tokio_util::sync::CancellationToken) -> Result<Self, String> {
        let mut manager = crate::process_manager::PROCESS_MANAGER.lock().map_err(|e| e.to_string())?;
        if manager.has_process(job_id) { return Err("Download job already exists".to_string()); }
        if manager.take_stopped(job_id) { token.cancel(); }
        manager.register(job_id.to_string(), crate::process_manager::TaskType::Download, None, token.clone());
        Ok(Self(job_id.to_string()))
    }
}

impl Drop for DownloadRegistration {
    fn drop(&mut self) {
        if let Ok(mut manager) = crate::process_manager::PROCESS_MANAGER.lock() {
            manager.unregister(&self.0);
        }
    }
}

fn emit_download_stopped(app: &AppHandle, job_id: &str) {
    let _ = app.emit_all("download-stopped", serde_json::json!({
        "job_id": job_id, "stopped_by": "user"
    }));
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadTimeRange {
    start_seconds: f64,
    end_seconds: Option<f64>,
}

impl DownloadTimeRange {
    fn validate(&self) -> Result<(), String> {
        if !self.start_seconds.is_finite() || self.start_seconds < 0.0
            || self.start_seconds > 9_007_199_254_740_991.0
            || self.end_seconds.map_or(false, |end| !end.is_finite()
                || end <= self.start_seconds || end > 9_007_199_254_740_991.0)
            || (self.start_seconds == 0.0 && self.end_seconds.is_none()) {
            return Err("Некорректный диапазон скачивания: конец должен быть позже начала".into());
        }
        Ok(())
    }

    fn section(&self) -> String {
        format!("*{}-{}", self.start_seconds,
            self.end_seconds.map(|end| end.to_string()).unwrap_or_else(|| "inf".into()))
    }
}

fn build_download_command_args(
    normalized_save_path_str: &str,
    format: &str,
    quality: &str,
    url: &str,
    proxy: Option<&str>,
    output_template: &str,
    time_range: Option<&DownloadTimeRange>,
) -> Vec<String> {
    let mut command_args: Vec<String> = vec![
        "--encoding".to_string(),
        "utf-8".to_string(),
        "--newline".to_string(),
        "--no-colors".to_string(),
        "--force-ipv4".to_string(),
        "--socket-timeout".to_string(),
        if proxy.is_some() { "20".to_string() } else { "15".to_string() },
        "--retries".to_string(),
        if proxy.is_some() { "3".to_string() } else { "2".to_string() },
        "--fragment-retries".to_string(),
        if proxy.is_some() { "3".to_string() } else { "2".to_string() },
        "--no-check-certificates".to_string(),
        "--windows-filenames".to_string(),
        "--user-agent".to_string(),
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36".to_string(),
        "--no-warnings".to_string(),
        "--no-playlist".to_string(),
        "--playlist-items".to_string(),
        "1".to_string(),
        "--compat-options".to_string(),
        "no-youtube-unavailable-videos".to_string(),
        "-P".to_string(),
        normalized_save_path_str.to_string(),
        "-o".to_string(),
        output_template.to_string(),
        "--no-simulate".to_string(),
        "--no-quiet".to_string(),
        "--print".to_string(),
        "after_move:SZ_FILEPATH:%(filepath)j".to_string(),
        "--print".to_string(),
        format!("before_dl:{DOWNLOAD_STREAMS_PREFIX}%(requested_formats.:.{{format_id,filesize,filesize_approx}}|[])j"),
        "--progress".to_string(),
        "--progress-template".to_string(),
        format!("download:{DOWNLOAD_PROGRESS_PREFIX}%(progress.{{status,downloaded_bytes,total_bytes,total_bytes_estimate,fragment_index,fragment_count,eta,speed,_eta_str,_speed_str}})j|%(info.{{format_id,title,duration}})j"),
        "--progress-template".to_string(),
        "postprocess:SZ_POST:%(progress.status)s|%(info.filepath)s|%(info.title)s|%(info.duration)s".to_string(),
    ];

    if let Some(p) = proxy {
        command_args.push("--proxy".to_string());
        command_args.push(p.to_string());
    }

    if let Some(ffmpeg_loc) = resolve_ffmpeg_location() {
        let normalized_ffmpeg = ffmpeg_loc.to_string_lossy().replace('\\', "/");
        command_args.push("--ffmpeg-location".to_string());
        command_args.push(normalized_ffmpeg);
    }

    if format.eq_ignore_ascii_case("mp3") {
        command_args.extend(["-f", AUDIO_QUALITY_AUTO, "-x", "--audio-format", "mp3"].map(String::from));
    } else {
        let container = format.to_lowercase();
        if !quality.trim().is_empty() {
            command_args.extend(["-f", quality].map(String::from));
        }
        match container.as_str() {
            "mp4" | "webm" => {
                let sort = if container == "mp4" {
                    "res,vext:mp4,aext:m4a"
                } else {
                    "res,vext:webm,aext:webm"
                };
                // Let yt-dlp merge into the native container before converting if needed.
                command_args.extend(["-S", sort, "--recode-video", &container].map(String::from));
            }
            "best" => {}
            _ => {
                command_args.extend([
                    "--merge-output-format".to_string(), container.clone(),
                    "--remux-video".to_string(), container,
                ]);
            }
        }
    }

    if let Some(range) = time_range {
        // yt-dlp seeks the remote inputs with FFmpeg; never fall back to a full download.
        command_args.extend([
            "--download-sections".into(), range.section(),
            "--downloader".into(), "ffmpeg".into(),
            "--force-keyframes-at-cuts".into(),
        ]);
    }
    command_args.push(url.to_string());
    command_args
}

#[tauri::command]
pub async fn download_media_link(
    app_handle: AppHandle,
    url: String,
    quality: String,
    format: String,
    save_path: String,
    job_id: Option<String>,
    initial_title: Option<String>,
    time_range: Option<DownloadTimeRange>,
) -> Result<String, String> {
    if let Some(range) = &time_range { range.validate()?; }
    let clean_url = sanitize_url_input(&url);
    let job_id =
        job_id.unwrap_or_else(|| format!("download-{}", chrono::Utc::now().timestamp_millis()));
    let cancel_token = tokio_util::sync::CancellationToken::new();
    let registration = DownloadRegistration::new(&job_id, &cancel_token)?;
    // Installation may be shared by other requests; cancelling this request must
    // not interrupt a write of the executable used by those requests.
    let install_app = app_handle.clone();
    let install = tauri::async_runtime::spawn(async move { ensure_yt_dlp_installed(&install_app).await });
    let yt_dlp_path = tokio::select! {
        biased;
        _ = cancel_token.cancelled() => {
            emit_download_stopped(&app_handle, &job_id);
            return Ok(job_id);
        }
        result = install => result.map_err(|e| e.to_string())??,
    };

    
    let clean_path_str = save_path.trim().trim_matches('"').trim_matches('\'').trim();
    let is_placeholder = clean_path_str.is_empty() 
        || clean_path_str.eq_ignore_ascii_case("downloads") 
        || clean_path_str == "Папка загрузок" 
        || clean_path_str == "Downloads folder";

    let resolved_save_path = if is_placeholder || !Path::new(clean_path_str).is_absolute() {
        dirs::download_dir()
            .or_else(dirs::desktop_dir)
            .unwrap_or_else(|| crate::get_app_data_dir().join("downloads"))
    } else {
        PathBuf::from(clean_path_str)
    };

    tokio::fs::create_dir_all(&resolved_save_path).await.map_err(|e| e.to_string())?;

    let normalized_save_path_str = resolved_save_path.to_string_lossy().replace('\\', "/");
    let job_id_clone = job_id.clone();
    let cancel_token_clone = cancel_token.clone();
    let output_template = download_output_template();

    let _ = app_handle.emit_all(
        "download-started",
        DownloadStartedPayload {
            job_id: job_id_clone.clone(),
            url: clean_url.clone(),
            title: initial_title.clone(),
            save_path: resolved_save_path.display().to_string(),
        },
    );

    let clean_url_task = clean_url.clone();
    tauri::async_runtime::spawn(async move {
        let _registration = registration;
        let url = clean_url_task;
        let settings = crate::load_settings().unwrap_or_default();
        let proxy_mode = settings.proxy_mode;
        let effective_proxy = crate::proxy_manager::resolve_effective_proxy_url();

        let initial_use_proxy = match proxy_mode.as_str() {
            "disabled" => false,
            "always" => effective_proxy.is_some(),
            _ => effective_proxy.is_some() && does_host_require_proxy(&url),
        };

        let mut current_proxy = if initial_use_proxy {
            effective_proxy.clone()
        } else {
            None
        };

        let discovered_title: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(initial_title.clone()));
        let discovered_duration: Arc<Mutex<Option<f64>>> = Arc::new(Mutex::new(None));
        let discovered_filepath: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let final_output: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

        let mut attempt = 0;
        while attempt < 2 {
            if cancel_token_clone.is_cancelled() {
                emit_download_stopped(&app_handle, &job_id_clone);
                break;
            }
            attempt += 1;

            let command_args = build_download_command_args(
                &normalized_save_path_str,
                &format,
                &quality,
                &url,
                current_proxy.as_deref(),
                &output_template,
                time_range.as_ref(),
            );

            let mut command = tokio::process::Command::new(&yt_dlp_path);
            #[cfg(target_os = "windows")]
            {
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                command.creation_flags(CREATE_NO_WINDOW);
            }
            #[cfg(unix)]
            {
                use std::os::unix::process::CommandExt;
                command.as_std_mut().process_group(0);
            }
            command
                .kill_on_drop(true)
                .env("PYTHONIOENCODING", "utf-8")
                .env("PYTHONUTF8", "1")
                .env("PYTHONLEGACYWINDOWSSTDIO", "utf-8")
                .args(&command_args)
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());

            let mut child = match command.spawn() {
                Ok(c) => c,
                Err(e) => {
                    let details = build_technical_details(
                        &url,
                        &yt_dlp_path,
                        &command_args,
                        None,
                        format!("Failed to spawn yt-dlp: {}", e),
                        None,
                        Some(e.to_string()),
                    );
                    let _ = app_handle.emit_all(
                        "download-error",
                        DownloadErrorPayload {
                            job_id: job_id_clone.clone(),
                            url: url.clone(),
                            error: format!("Failed to spawn yt-dlp: {}", e),
                            details: Some(details),
                        },
                    );
                    break;
                }
            };

            // Register in ProcessManager
            {
                if let Ok(mut manager) = crate::process_manager::PROCESS_MANAGER.lock() {
                    manager.register(
                        job_id_clone.clone(),
                        crate::process_manager::TaskType::Download,
                        child.id(),
                        cancel_token_clone.clone(),
                    );
                }
            }

            let stdout = child.stdout.take();
            let stderr = child.stderr.take();

            let app_handle_progress = app_handle.clone();
            let job_id_progress = job_id_clone.clone();
            let url_progress = url.clone();

            let title_for_stdout = Arc::clone(&discovered_title);
            let duration_for_stdout = Arc::clone(&discovered_duration);
            let filepath_for_stdout = Arc::clone(&discovered_filepath);
            let final_output_stdout = Arc::clone(&final_output);

            let mut stdout_handle = tokio::spawn(async move {
                let mut captured_lines: Vec<String> = Vec::new();
                let mut last_emit = Instant::now() - Duration::from_millis(200);
                let mut progress = DownloadProgress::default();

                if let Some(stdout) = stdout {
                    use tokio::io::AsyncBufReadExt;
                    let reader = tokio::io::BufReader::new(stdout);
                    let mut lines = reader.lines();

                    while let Ok(Some(line)) = lines.next_line().await {
                        let trimmed = line.trim();

                        if let Some(payload) = trimmed.strip_prefix(DOWNLOAD_STREAMS_PREFIX) {
                            if let Ok(streams) = serde_json::from_str(payload) {
                                progress = DownloadProgress { streams, ..Default::default() };
                            }
                            continue;
                        }

                        if let Some(payload) = trimmed.strip_prefix("SZ_POST:") {
                            let parts: Vec<&str> = payload.split('|').collect();
                            let status = parts.first().map(|s| s.trim()).unwrap_or("");

                            if let Some(path) = parts.get(1).and_then(|s| sanitize_meta_field(s)) {
                                let clean_path = path.trim_matches('"').to_string();
                                let is_intermediate = clean_path.ends_with(".part")
                                    || clean_path.ends_with(".ytdl")
                                    || clean_path.contains(".temp.")
                                    || clean_path.contains(".f1")
                                    || clean_path.contains(".f2")
                                    || clean_path.contains(".f3");

                                if let Ok(mut lock) = filepath_for_stdout.lock() {
                                    let lock_is_final = lock.as_ref().map(|curr| {
                                        curr.ends_with(".mp3") || curr.ends_with(".mp4")
                                    }).unwrap_or(false);

                                    let new_is_target = clean_path.ends_with(".mp3") || clean_path.ends_with(".mp4");

                                    if (status == "finished" || lock.is_none()) && (!lock_is_final || new_is_target) && !is_intermediate {
                                        *lock = Some(clean_path);
                                    }
                                }
                            }
                            if let Some(title) = parts.get(2).and_then(|s| sanitize_meta_field(s)) {
                                if let Ok(mut lock) = title_for_stdout.lock() {
                                    if lock.is_none() {
                                        *lock = Some(title);
                                    }
                                }
                            }
                            if let Some(dur) = parts.get(3).and_then(|s| sanitize_meta_field(s)).and_then(|s| s.parse::<f64>().ok()) {
                                if let Ok(mut lock) = duration_for_stdout.lock() {
                                    if lock.is_none() {
                                        *lock = Some(dur);
                                    }
                                }
                            }

                            if status == "started" {
                                let cur_title = title_for_stdout.lock().ok().and_then(|t| t.clone());
                                let _ = app_handle_progress.emit_all(
                                    "download-progress",
                                    DownloadProgressPayload {
                                        job_id: job_id_progress.clone(),
                                        url: url_progress.clone(),
                                        title: cur_title,
                                        progress_percent: Some(99.0),
                                        eta: None,
                                        eta_for_current_stream: false,
                                        speed: None,
                                        total_size: None,
                                        line: line.clone(),
                                    },
                                );
                            }
                        }

                        if let Some(payload) = trimmed.strip_prefix("SZ_FILEPATH:") {
                            if let Ok(path) = serde_json::from_str::<String>(payload) {
                                if let Ok(mut lock) = final_output_stdout.lock() {
                                    *lock = Some(path);
                                }
                            }
                        }

                        // Path detectors from yt-dlp logs
                        if let Some(caps) = MERGER_RE.captures(trimmed) {
                            if let Some(m) = caps.get(1) {
                                let clean = m.as_str().trim().trim_matches('"').to_string();
                                if let Ok(mut lock) = filepath_for_stdout.lock() {
                                    *lock = Some(clean);
                                }
                            }
                        } else if let Some(caps) = EXTRACT_AUDIO_RE.captures(trimmed) {
                            if let Some(m) = caps.get(1) {
                                let clean = m.as_str().trim().trim_matches('"').to_string();
                                if let Ok(mut lock) = filepath_for_stdout.lock() {
                                    *lock = Some(clean);
                                }
                            }
                        } else if let Some(caps) = ALREADY_DOWNLOADED_RE.captures(trimmed) {
                            if let Some(m) = caps.get(1) {
                                let clean = m.as_str().trim().trim_matches('"').to_string();
                                if let Ok(mut lock) = filepath_for_stdout.lock() {
                                    *lock = Some(clean);
                                }
                            }
                        } else if let Some(caps) = DEST_RE.captures(trimmed) {
                            if let Some(m) = caps.get(1) {
                                let clean = m.as_str().trim().trim_matches('"').to_string();
                                if let Ok(mut lock) = filepath_for_stdout.lock() {
                                    if lock.is_none() {
                                        *lock = Some(clean);
                                    }
                                }
                            }
                        }

                        if let Some((transfer, metadata)) = parse_transfer(trimmed) {
                            if let Some(title) = metadata.title {
                                if let Ok(mut lock) = title_for_stdout.lock() {
                                    if lock.is_none() {
                                        *lock = Some(title);
                                    }
                                }
                            }
                            if let Some(duration) = metadata.duration {
                                if let Ok(mut lock) = duration_for_stdout.lock() {
                                    if lock.is_none() {
                                        *lock = Some(duration);
                                    }
                                }
                            }

                            let report = progress.update(&transfer, metadata.format_id.as_deref());
                            if last_emit.elapsed() >= Duration::from_millis(80) || transfer.finished() {
                                last_emit = Instant::now();
                                let cur_title = title_for_stdout.lock().ok().and_then(|t| t.clone());
                                let speed = transfer.speed.as_deref().and_then(sanitize_meta_field);
                                let _ = app_handle_progress.emit_all(
                                    "download-progress",
                                    DownloadProgressPayload {
                                        job_id: job_id_progress.clone(),
                                        url: url_progress.clone(),
                                        title: cur_title,
                                        progress_percent: report.percent,
                                        eta: report.eta,
                                        eta_for_current_stream: report.eta_for_current_stream,
                                        speed,
                                        total_size: report.size,
                                        line,
                                    },
                                );
                            }
                            continue;
                        }
                        if !trimmed.is_empty()
                            && !trimmed.starts_with(DOWNLOAD_PROGRESS_PREFIX)
                            && !trimmed.starts_with("SZ_POST:")
                        {
                            if captured_lines.len() < 100 {
                                captured_lines.push(line);
                            }
                        }
                    }
                }
                captured_lines.join("\n")
            });

            let mut stderr_handle = tokio::spawn(async move {
                let mut err_lines = Vec::new();
                if let Some(stderr) = stderr {
                    use tokio::io::AsyncBufReadExt;
                    let reader = tokio::io::BufReader::new(stderr);
                    let mut lines = reader.lines();

                    while let Ok(Some(line)) = lines.next_line().await {
                        let trimmed = line.trim();
                        if !trimmed.is_empty() {
                            if err_lines.len() < 150 {
                                err_lines.push(line);
                            }
                        }
                    }
                }
                err_lines.join("\n")
            });

            tokio::select! {
                res = child.wait() => {
                    let last_stdout: String = (&mut stdout_handle).await.unwrap_or_default();
                    let stderr_output: String = (&mut stderr_handle).await.unwrap_or_default();

                    let status = match res {
                        Ok(s) => s,
                        Err(e) => {
                            let details = build_technical_details(
                                &url,
                                &yt_dlp_path,
                                &command_args,
                                None,
                                format!("yt-dlp wait error: {}", e),
                                None,
                                Some(e.to_string()),
                            );
                            let _ = app_handle.emit_all(
                                "download-error",
                                DownloadErrorPayload {
                                    job_id: job_id_clone.clone(),
                                    url: url.clone(),
                                    error: format!("yt-dlp wait error: {}", e),
                                    details: Some(details),
                                },
                            );
                            break;
                        }
                    };

                    let was_stopped = {
                        if let Ok(mut manager) = crate::process_manager::PROCESS_MANAGER.lock() {
                            manager.take_stopped(&job_id_clone)
                        } else {
                            false
                        }
                    };

                    if was_stopped {
                        let _ = app_handle.emit_all(
                            "download-stopped",
                            serde_json::json!({
                                "job_id": job_id_clone.clone(),
                                "stopped_by": "user"
                            }),
                        );
                        break;
                    } else if status.success() {
                        if current_proxy.is_some() {
                            mark_host_requires_proxy(&url);
                        } else {
                            unmark_host_requires_proxy(&url);
                        }

                        let final_title = discovered_title
                            .lock()
                            .ok()
                            .and_then(|t| t.clone())
                            .unwrap_or_else(|| {
                                "Downloaded Media".to_string()
                            });

                        let final_filepath = final_output.lock().ok().and_then(|f| f.clone())
                            .map(PathBuf::from).filter(|p| p.is_file());
                        let final_filepath = match final_filepath {
                            Some(path) => path,
                            None => {
                                let _ = app_handle.emit_all("download-error", DownloadErrorPayload {
                                    job_id: job_id_clone.clone(), url: url.clone(),
                                    error: "yt-dlp did not report an existing final output file".to_string(), details: None,
                                });
                                break;
                            }
                        };

                        let file_size_bytes = if final_filepath.is_file() {
                            fs::metadata(&final_filepath).map(|m| m.len()).unwrap_or(0)
                        } else {
                            0
                        };

                        let file_size_str = if file_size_bytes > 0 {
                            format_bytes(file_size_bytes)
                        } else {
                            "—".to_string()
                        };

                        let final_duration = if time_range.is_some() {
                            // Source metadata describes the whole video, not the downloaded section.
                            crate::get_video_duration(final_filepath.to_string_lossy().into_owned()).await.ok()
                        } else {
                            discovered_duration.lock().ok().and_then(|d| *d)
                        };
                        let final_duration_str = final_duration.map(format_duration_compact);

                        let _ = app_handle.emit_all(
                            "download-complete",
                            DownloadCompletePayload {
                                job_id: job_id_clone.clone(),
                                url: url.clone(),
                                title: final_title,
                                file_path: final_filepath.display().to_string(),
                                file_size: file_size_str,
                                file_size_bytes,
                                duration_seconds: final_duration,
                                duration_formatted: final_duration_str,
                                save_path: resolved_save_path.display().to_string(),
                            },
                        );
                        break;
                    } else {
                        // Check if we should retry
                        if attempt == 1 && !cancel_token_clone.is_cancelled() && !was_stopped {
                            if current_proxy.is_none() && proxy_mode != "disabled" {
                                let retry_proxy = effective_proxy
                                    .clone()
                                    .or_else(crate::proxy_manager::resolve_effective_proxy_url);
                                if let Some(proxy_url) = retry_proxy {
                                    let _ = app_handle.emit_all(
                                        "download-manager-log",
                                        format!(
                                            "Direct download failed for job {}, retrying via proxy ({})...",
                                            job_id_clone, proxy_url
                                        ),
                                    );
                                    let cur_title = discovered_title
                                        .lock()
                                        .ok()
                                        .and_then(|t| t.clone())
                                        .or_else(|| initial_title.clone());
                                    let _ = app_handle.emit_all(
                                        "download-progress",
                                        DownloadProgressPayload {
                                            job_id: job_id_clone.clone(),
                                            url: url.clone(),
                                            title: cur_title,
                                            progress_percent: Some(0.0),
                                            eta: None,
                                            eta_for_current_stream: false,
                                            speed: None,
                                            total_size: None,
                                            line: "Прямое скачивание не удалось. Повторная попытка через прокси...".to_string(),
                                        },
                                    );
                                    if let Ok(mut lock) = discovered_filepath.lock() {
                                        *lock = None;
                                    }
                                    current_proxy = Some(proxy_url);
                                    continue;
                                }
                            } else if current_proxy.is_some() && proxy_mode == "auto" {
                                let _ = app_handle.emit_all(
                                    "download-manager-log",
                                    format!(
                                        "Proxy download failed for job {}, falling back to direct connection...",
                                        job_id_clone
                                    ),
                                );
                                let cur_title = discovered_title
                                    .lock()
                                    .ok()
                                    .and_then(|t| t.clone())
                                    .or_else(|| initial_title.clone());
                                let _ = app_handle.emit_all(
                                    "download-progress",
                                    DownloadProgressPayload {
                                        job_id: job_id_clone.clone(),
                                        url: url.clone(),
                                        title: cur_title,
                                        progress_percent: Some(0.0),
                                        eta: None,
                                        eta_for_current_stream: false,
                                        speed: None,
                                        total_size: None,
                                        line: "Подключение через прокси не удалось. Повторная попытка напрямую...".to_string(),
                                    },
                                );
                                if let Ok(mut lock) = discovered_filepath.lock() {
                                    *lock = None;
                                }
                                current_proxy = None;
                                continue;
                            }
                        }

                        let raw_err = if !stderr_output.trim().is_empty() {
                            stderr_output.trim().to_string()
                        } else if !last_stdout.trim().is_empty() {
                            last_stdout.trim().to_string()
                        } else {
                            format!("yt-dlp exited with status: {}", status)
                        };

                        let error_msg = if is_network_error(&raw_err) {
                            format!(
                                "Ошибка соединения (таймаут или блокировка сети). Проверьте интернет или включите VPN.\n{}",
                                raw_err
                            )
                        } else {
                            raw_err
                        };

                        let details = build_technical_details(
                            &url,
                            &yt_dlp_path,
                            &command_args,
                            status.code(),
                            format!("yt-dlp exited with status: {}", status),
                            if !last_stdout.trim().is_empty() { Some(last_stdout) } else { None },
                            if !stderr_output.trim().is_empty() { Some(stderr_output) } else { None },
                        );

                        let _ = app_handle.emit_all(
                            "download-error",
                            DownloadErrorPayload {
                                job_id: job_id_clone.clone(),
                                url: url.clone(),
                                error: error_msg,
                                details: Some(details),
                            },
                        );
                        break;
                    }
                }
                _ = cancel_token_clone.cancelled() => {
                    eprintln!("🛑 [yt-dlp] Download {} cancelled by user", job_id_clone);
                    #[cfg(windows)]
                    if let Some(pid) = child.id() {
                        let mut kill = tokio::process::Command::new("taskkill");
                        kill.args(["/PID", &pid.to_string(), "/T", "/F"]);
                        kill.creation_flags(0x08000000);
                        let _ = kill.output().await;
                    }
                    #[cfg(unix)]
                    if let Some(pid) = child.id() {
                        let _ = tokio::process::Command::new("/bin/kill")
                            .args(["-KILL", "--", &format!("-{}", pid)]).status().await;
                    }
                    let _ = child.kill().await;
                    stdout_handle.abort();
                    stderr_handle.abort();
                    let _ = stdout_handle.await;
                    let _ = stderr_handle.await;
                    let _ = app_handle.emit_all(
                        "download-stopped",
                        serde_json::json!({
                            "job_id": job_id_clone.clone(),
                            "stopped_by": "user"
                        }),
                    );
                    break;
                }
            }
        }

    });

    Ok(job_id)
}

#[tauri::command]
pub fn stop_media_download(job_id: String) -> Result<bool, String> {
    let mut manager = crate::process_manager::PROCESS_MANAGER
        .lock()
        .map_err(|e| e.to_string())?;
    Ok(manager.cancel_task(&job_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preparation_cancellation_survives_pid_registration_and_cleans_up() {
        let id = "test-download-preparation-cancel";
        let token = tokio_util::sync::CancellationToken::new();
        let registration = DownloadRegistration::new(id, &token).unwrap();
        {
            let mut manager = crate::process_manager::PROCESS_MANAGER.lock().unwrap();
            assert!(manager.cancel_task(id));
            assert!(token.is_cancelled());
            manager.register(id.to_string(), crate::process_manager::TaskType::Download, Some(123), token.clone());
            assert!(token.is_cancelled());
        }
        drop(registration);
        let manager = crate::process_manager::PROCESS_MANAGER.lock().unwrap();
        assert!(!manager.has_process(id));
        assert!(!manager.is_stopped(id));
    }

    #[test]
    fn cancellation_received_before_command_registration_is_honored() {
        let id = "test-download-early-cancel";
        crate::process_manager::PROCESS_MANAGER.lock().unwrap().cancel_task(id);
        let token = tokio_util::sync::CancellationToken::new();
        let _registration = DownloadRegistration::new(id, &token).unwrap();
        assert!(token.is_cancelled());
    }

    #[test]
    fn output_names_isolate_requests_and_keep_media_identity() {
        let a = download_output_template();
        let b = download_output_template();
        assert_ne!(a, b);
        assert!(a.contains("%(id).40s"));
        assert!(a.ends_with(".%(ext)s"));
    }

    #[test]
    fn requested_container_does_not_narrow_the_available_streams() {
        let quality = "bestvideo*[height=720]+bestaudio/bestvideo*[height=720]";
        for container in ["mp4", "webm"] {
            let args = build_download_command_args("/tmp", container, quality,
                "https://example.com/video", None, "%(id)s.%(ext)s", None);
            assert!(args.windows(2).any(|args| args == ["-f", quality]));
            assert!(!args.iter().any(|arg| arg == "--merge-output-format"));
            assert!(args.windows(2).any(|args| args == ["--recode-video", container]));
            assert!(args.contains(&"after_move:SZ_FILEPATH:%(filepath)j".to_string()));
        }
        let original = build_download_command_args("/tmp", "best", AUDIO_QUALITY_AUTO,
            "https://example.com/audio", None, "%(id)s.%(ext)s", None);
        assert!(original.windows(2).any(|args| args == ["-f", AUDIO_QUALITY_AUTO]));
        assert!(!original.iter().any(|arg| matches!(
            arg.as_str(), "--recode-video" | "--remux-video" | "--merge-output-format"
        )));
    }

    #[test]
    fn download_progress_ignores_percent_signs_in_logs() {
        assert!(parse_transfer("[download] Destination: 99% complete.mp4").is_none());
        assert!(parse_transfer("[info] title containing SZ_PROGRESS:100%").is_none());

        let line = r#"SZ_PROGRESS:{"status":"downloading","downloaded_bytes":20,"total_bytes":200,"_eta_str":"00:12","_speed_str":"2.50MiB/s"}|{"format_id":"http","title":"99% | Clip","duration":30.087}"#;
        let (transfer, metadata) = parse_transfer(line).unwrap();
        assert_eq!(transfer.fraction(), Some(0.1));
        assert_eq!(transfer.eta.as_deref(), Some("00:12"));
        assert_eq!(transfer.speed.as_deref(), Some("2.50MiB/s"));
        assert_eq!(metadata.title.as_deref(), Some("99% | Clip"));
        assert_eq!(metadata.duration, Some(30.087));
    }

    #[test]
    fn test_choose_best_video_formats_audio_only() {
        let info = YtDlpInfo {
            title: Some("SoundCloud Track".to_string()),
            duration: Some(180.0),
            formats: vec![
                YtDlpFormat {
                    ext: Some("m4a".to_string()),
                    height: None,
                    filesize: Some(3_000_000),
                    filesize_approx: None,
                    acodec: Some("mp4a.40.2".to_string()),
                    vcodec: Some("none".to_string()),
                },
            ],
        };

        let options = choose_best_video_formats(&info);
        assert_eq!(options.first().unwrap().label, "Audio (MP3)");
        assert_eq!(options.first().unwrap().format, "mp3");
        assert!(options.first().unwrap().is_audio_only);
    }

    #[test]
    fn metadata_keeps_original_formats_and_only_offers_audio_when_available() {
        let info: YtDlpInfo = serde_json::from_str(r#"{
            "formats": [
                {"ext":"mhtml","vcodec":"none","acodec":"none"},
                {"ext":"mov","height":720,"vcodec":"avc1","acodec":"none"},
                {"ext":"webm","height":480,"vcodec":"vp9","acodec":"none"}
            ]
        }"#).unwrap();
        let options = choose_best_video_formats(&info);
        assert_eq!(options[0].format, "best");
        assert_eq!(options[1].format, "mp4");
        assert_eq!(options[2].label, "Original 720p");
        assert_eq!(options[2].quality, "bestvideo*[height=720]+bestaudio/bestvideo*[height=720]");
        assert_eq!(options[3].label, "WEBM 480p");
        assert!(options.iter().all(|option| !option.is_audio_only));

        let direct: YtDlpInfo = serde_json::from_str(r#"{"formats":[{"ext":"mp4"}]}"#).unwrap();
        assert_eq!(choose_best_video_formats(&direct)[0].format, "best");
        let empty: YtDlpInfo = serde_json::from_str(r#"{"formats":[]}"#).unwrap();
        assert!(choose_best_video_formats(&empty).is_empty());
    }

    #[test]
    fn test_format_bytes() {
        assert_eq!(format_bytes(500), "500 B");
        assert_eq!(format_bytes(1024 * 500), "500.0 KB");
        assert_eq!(format_bytes(1024 * 1024 * 14 + 1024 * 200), "14.2 MB");
    }

    #[test]
    fn test_format_duration_compact() {
        assert_eq!(format_duration_compact(65.0), "01:05");
        assert_eq!(format_duration_compact(213.0), "03:33");
        assert_eq!(format_duration_compact(3665.0), "01:01:05");
    }

    #[test]
    fn test_choose_best_video_formats_with_approx() {
        let info = YtDlpInfo {
            title: Some("Test Video".to_string()),
            duration: Some(120.0),
            formats: vec![
                YtDlpFormat {
                    ext: Some("mp4".to_string()),
                    height: Some(1080),
                    filesize: None,
                    filesize_approx: Some(50_000_000),
                    acodec: Some("mp4a.40.2".to_string()),
                    vcodec: Some("avc1.640028".to_string()),
                },
                YtDlpFormat {
                    ext: Some("mp4".to_string()),
                    height: Some(720),
                    filesize: Some(25_000_000),
                    filesize_approx: None,
                    acodec: Some("mp4a.40.2".to_string()),
                    vcodec: Some("avc1.4d401f".to_string()),
                },
            ],
        };

        let options = choose_best_video_formats(&info);
        assert!(options.iter().any(|o| o.label == "MP4 1080p"));
        assert!(options.iter().any(|o| o.label == "MP4 720p"));
        let opt_1080 = options.iter().find(|o| o.label == "MP4 1080p").unwrap();
        assert_eq!(opt_1080.filesize, Some(50_000_000));
    }

    #[test]
    fn test_sanitize_meta_field() {
        assert_eq!(sanitize_meta_field(""), None);
        assert_eq!(sanitize_meta_field("   "), None);
        assert_eq!(sanitize_meta_field("NA"), None);
        assert_eq!(sanitize_meta_field("N/A"), None);
        assert_eq!(sanitize_meta_field("Unknown"), None);
        assert_eq!(sanitize_meta_field("none"), None);
        assert_eq!(sanitize_meta_field(" 00:15 "), Some("00:15".to_string()));
        assert_eq!(sanitize_meta_field(" 1.50MiB/s "), Some("1.50MiB/s".to_string()));
    }

    #[test]
    fn fragment_progress_uses_the_playlist_instead_of_an_early_byte_estimate() {
        let line = r#"SZ_PROGRESS:{"status":"downloading","downloaded_bytes":990,"total_bytes_estimate":1000.5,"fragment_index":1,"fragment_count":50}|{}"#;
        let (transfer, _) = parse_transfer(line).unwrap();
        assert_eq!(transfer.fraction(), Some(0.02));

        let line = r#"SZ_PROGRESS:{"status":"downloading","downloaded_bytes":990}|{}"#;
        let (transfer, _) = parse_transfer(line).unwrap();
        assert_eq!(transfer.fraction(), None);
    }

    #[test]
    fn download_progress_keeps_video_and_audio_updates_separate() {
        let streams = serde_json::from_str(r#"[
            {"format_id":"136","filesize":950},
            {"format_id":"140","filesize_approx":50}
        ]"#).unwrap();
        let mut progress = DownloadProgress { streams, ..Default::default() };
        let report = |progress: &mut DownloadProgress, line| {
            let (transfer, metadata) = parse_transfer(line).unwrap();
            progress.update(&transfer, metadata.format_id.as_deref()).percent.unwrap()
        };

        // Audio can finish while the much larger video stream is still downloading.
        assert!((report(&mut progress, r#"SZ_PROGRESS:{"status":"finished"}|{"format_id":"140"}"#) - 4.9).abs() < 1e-6);
        assert!((report(&mut progress, r#"SZ_PROGRESS:{"status":"downloading","downloaded_bytes":475,"total_bytes":950}|{"format_id":"136"}"#) - 51.45).abs() < 1e-6);
        assert_eq!(report(&mut progress, r#"SZ_PROGRESS:{"status":"finished"}|{"format_id":"136"}"#), 98.0);
    }

    #[test]
    fn download_eta_accounts_for_the_next_stream_when_its_size_is_known() {
        let streams = serde_json::from_str(r#"[
            {"format_id":"video","filesize":1000},
            {"format_id":"audio","filesize_approx":400}
        ]"#).unwrap();
        let mut progress = DownloadProgress { streams, ..Default::default() };
        let result = |progress: &mut DownloadProgress, line| {
            let (transfer, metadata) = parse_transfer(line).unwrap();
            progress.update(&transfer, metadata.format_id.as_deref())
        };
        let video = result(&mut progress, r#"SZ_PROGRESS:{"status":"downloading","eta":5,"speed":100,"_eta_str":"00:05"}|{"format_id":"video"}"#);
        assert_eq!(video.eta.as_deref(), Some("00:09"));
        assert!(!video.eta_for_current_stream);

        assert_eq!(result(&mut progress, r#"SZ_PROGRESS:{"status":"finished"}|{"format_id":"video"}"#).eta, None);
        let audio = result(&mut progress, r#"SZ_PROGRESS:{"status":"downloading","downloaded_bytes":100,"total_bytes":400,"speed":100}|{"format_id":"audio"}"#);
        assert_eq!(audio.eta.as_deref(), Some("00:03"));
        assert!(!audio.eta_for_current_stream);
    }

    #[test]
    fn download_eta_shows_the_current_stream_when_the_other_size_is_unknown() {
        let streams = serde_json::from_str(r#"[
            {"format_id":"1032"},
            {"format_id":"audio_mp4a-Unknown"}
        ]"#).unwrap();
        let mut progress = DownloadProgress { streams, ..Default::default() };
        let line = r#"SZ_PROGRESS:{"status":"downloading","downloaded_bytes":1488454,"fragment_index":3,"fragment_count":2160,"eta":642.6640965960173,"speed":1239944.5333089302,"_eta_str":"10:42"}|{"format_id":"1032"}"#;
        let (transfer, metadata) = parse_transfer(line).unwrap();
        let video = progress.update(&transfer, metadata.format_id.as_deref());
        assert_eq!(video.eta.as_deref(), Some("10:42"));
        assert!(video.eta_for_current_stream);

        let (finished, _) = parse_transfer(r#"SZ_PROGRESS:{"status":"finished"}|{}"#).unwrap();
        progress.update(&finished, Some("1032"));
        let audio = progress.update(&transfer, Some("audio_mp4a-Unknown"));
        assert_eq!(audio.eta.as_deref(), Some("10:42"));
        assert!(!audio.eta_for_current_stream);
    }

    #[test]
    fn test_already_downloaded_regex() {
        let line = r#"[download] c:\Users\Test\Downloads\Wah pedal test.mp3 has already been downloaded"#;
        let caps = ALREADY_DOWNLOADED_RE.captures(line);
        assert!(caps.is_some());
        assert_eq!(caps.unwrap().get(1).unwrap().as_str(), r#"c:\Users\Test\Downloads\Wah pedal test.mp3"#);
    }

    #[test]
    fn test_classify_error_message_categories() {
        let (is_net, class) = classify_error_message("ERROR: <urlopen error [Errno 54] Connection reset by peer>");
        assert!(is_net);
        assert!(class.unwrap().contains("ECONNRESET"));

        let (is_net_timeout, class_timeout) = classify_error_message("WinError 10060: connection timed out");
        assert!(is_net_timeout);
        assert!(class_timeout.unwrap().contains("ETIMEDOUT"));

        let (is_net_dns, class_dns) = classify_error_message("getaddrinfo failed: nodename nor servname provided");
        assert!(is_net_dns);
        assert!(class_dns.unwrap().contains("DNS"));

        let (is_net_403, class_403) = classify_error_message("HTTP Error 403: Forbidden");
        assert!(!is_net_403);
        assert!(class_403.unwrap().contains("403 Forbidden"));

        let (is_net_404, class_404) = classify_error_message("HTTP Error 404: Not Found");
        assert!(!is_net_404);
        assert!(class_404.unwrap().contains("404 Not Found"));

        let (is_net_502, class_502) = classify_error_message("HTTP Error 502: Bad Gateway");
        assert!(is_net_502);
        assert!(class_502.unwrap().contains("HTTP 5xx"));

        let (is_net_ff, class_ff) = classify_error_message("ERROR: Postprocessing: ffprobe and ffmpeg not found");
        assert!(!is_net_ff);
        assert!(class_ff.unwrap().contains("FFmpeg"));

        let (is_net_mem, class_mem) = classify_error_message("Join this channel to get access to members-only content");
        assert!(!is_net_mem);
        assert!(class_mem.unwrap().contains("Платный"));

        let (is_net_ext, class_ext) = classify_error_message("Unable to extract yt initial data");
        assert!(!is_net_ext);
        assert!(class_ext.unwrap().contains("экстрактора"));

        let (_, format_error) = classify_error_message("Requested format is not available");
        assert!(format_error.unwrap().contains("Best Quality (Auto)"));

        let (is_net_login, login_error) = classify_error_message("The web client only works when logged-in");
        assert!(!is_net_login);
        assert!(login_error.unwrap().contains("вход в аккаунт"));
    }

    #[test]
    fn test_build_technical_details_fields() {
        let args = vec!["-J".to_string(), "https://youtube.com/watch?v=123".to_string()];
        let details = build_technical_details(
            "https://youtube.com/watch?v=123",
            Path::new("/usr/local/bin/yt-dlp"),
            &args,
            Some(1),
            "Process exited with status 1".to_string(),
            Some("stdout text".to_string()),
            Some("ERROR: <urlopen error [Errno 54] Connection reset by peer>".to_string()),
        );

        assert_eq!(details.url, "https://youtube.com/watch?v=123");
        assert_eq!(details.executable, "/usr/local/bin/yt-dlp");
        assert_eq!(details.exit_code, Some(1));
        assert!(details.is_network_error);
        assert!(details.error_classification.unwrap().contains("ECONNRESET"));
        assert!(details.command.contains("/usr/local/bin/yt-dlp"));
        assert!(details.command.contains("-J"));
        assert_eq!(details.stdout, Some("stdout text".to_string()));
        assert!(details.stderr.unwrap().contains("Errno 54"));
        assert!(details.hint.is_some());
    }

    #[test]
    fn test_sanitize_url_input() {
        let single = "https://soundcloud.com/user-323054879/mixing-by-cyb-bpm94-ver2";
        assert_eq!(sanitize_url_input(single), single);

        let glued = "https://soundcloud.com/user/track?si=123https://soundcloud.com/user/track?si=123";
        assert_eq!(sanitize_url_input(glued), "https://soundcloud.com/user/track?si=123");

        let glued_http = "https://soundcloud.com/trackhttp://soundcloud.com/track";
        assert_eq!(sanitize_url_input(glued_http), "https://soundcloud.com/track");

        let embed = "https://player.example/видео?source=https://cdn.example/stream.m3u8&sig=x@y";
        assert_eq!(sanitize_url_input(embed), embed);
        assert_eq!(extract_host_from_url(embed).as_deref(), Some("player.example"));
    }

    #[test]
    fn test_extract_host_from_url() {
        assert_eq!(
            extract_host_from_url("https://soundcloud.com/artist/track"),
            Some("soundcloud.com".to_string())
        );
        assert_eq!(
            extract_host_from_url("http://www.youtube.com/watch?v=123"),
            Some("youtube.com".to_string())
        );
        assert_eq!(
            extract_host_from_url("api-v2.soundcloud.com/stream"),
            Some("api-v2.soundcloud.com".to_string())
        );
        assert_eq!(
            extract_host_from_url("https://user:pass@soundcloud.com/artist/track"),
            Some("soundcloud.com".to_string())
        );
        assert_eq!(extract_host_from_url(""), None);
    }

    #[test]
    fn test_proxy_required_host_tracking() {
        let sc_url = "https://soundcloud.com/user/track-123";
        assert!(!does_host_require_proxy("https://soundcloud.com/test-initial"));

        mark_host_requires_proxy(sc_url);
        assert!(does_host_require_proxy("https://soundcloud.com/other-track"));
        assert!(does_host_require_proxy("https://api-v2.soundcloud.com/stream"));
        assert!(!does_host_require_proxy("https://fake-soundcloud.com/track"));
        assert!(!does_host_require_proxy("https://youtube.com/watch?v=456"));

        unmark_host_requires_proxy(sc_url);
        assert!(!does_host_require_proxy("https://soundcloud.com/other-track"));
    }

    #[test]
    fn test_is_network_error_extensions() {
        assert!(is_network_error("HTTP Error 401: Unauthorized"));
        assert!(is_network_error("HTTP Error 403: Forbidden"));
        assert!(is_network_error("HTTP Error 451: Unavailable For Legal Reasons"));
        assert!(is_network_error("Video is georestricted in your country"));
        assert!(is_network_error("The track is not available in your country"));
        assert!(!is_network_error("invalid ffmpeg arguments"));
    }

    #[test]
    fn section_download_keeps_range_for_all_formats_and_proxy_attempts() {
        let range = DownloadTimeRange { start_seconds: 90.5, end_seconds: Some(120.0) };
        assert!(range.validate().is_ok());
        for format in ["mp4", "webm", "mp3", "best"] {
            for proxy in [None, Some("http://localhost:7890")] {
                let args = build_download_command_args("/tmp", format, "bestvideo+bestaudio/best",
                    "https://youtube.com/watch?v=test", proxy, "%(id)s.%(ext)s", Some(&range));
                let index = args.iter().position(|arg| arg == "--download-sections").unwrap();
                assert_eq!(args[index + 1], "*90.5-120");
                let index = args.iter().position(|arg| arg == "--downloader").unwrap();
                assert_eq!(args[index + 1], "ffmpeg");
                assert!(args.iter().any(|arg| arg == "--force-keyframes-at-cuts"));
            }
        }
        let open = DownloadTimeRange { start_seconds: 90.0, end_seconds: None };
        assert_eq!(open.section(), "*90-inf");
        let full = build_download_command_args("/tmp", "mp4", "best", "https://example.com", None,
            "%(id)s.%(ext)s", None);
        assert!(!full.iter().any(|arg| arg == "--download-sections"));
    }

    #[test]
    fn rejects_invalid_download_ranges() {
        for (start, end) in [(0.0, None), (-1.0, Some(2.0)), (2.0, Some(2.0)),
            (3.0, Some(2.0)), (f64::NAN, Some(2.0)), (0.0, Some(f64::INFINITY))] {
            assert!(DownloadTimeRange { start_seconds: start, end_seconds: end }.validate().is_err());
        }
    }

    #[test]
    fn test_build_download_command_args_with_and_without_proxy() {
        let args_direct = build_download_command_args(
            "/tmp/downloads",
            "mp4",
            "bestvideo+bestaudio",
            "https://youtube.com/watch?v=123",
            None,
            "%(id)s.%(ext)s",
            None,
        );
        assert!(!args_direct.contains(&"--proxy".to_string()));
        assert!(args_direct.contains(&"-P".to_string()));
        assert!(args_direct.contains(&"/tmp/downloads".to_string()));

        let args_proxy = build_download_command_args(
            "/tmp/downloads",
            "mp3",
            "",
            "https://soundcloud.com/artist/song",
            Some("http://127.0.0.1:7890"),
            "%(id)s.%(ext)s",
            None,
        );
        assert!(args_proxy.contains(&"--proxy".to_string()));
        assert!(args_proxy.contains(&"http://127.0.0.1:7890".to_string()));
        assert!(args_proxy.contains(&"-x".to_string()));
        assert!(args_proxy.contains(&"--audio-format".to_string()));
        assert!(args_proxy.contains(&"mp3".to_string()));
        assert!(args_proxy.windows(2).any(|args| args == ["-f", AUDIO_QUALITY_AUTO]));
    }
}

