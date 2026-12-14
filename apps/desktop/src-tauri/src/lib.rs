use std::fs::{self, File};
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, UdpSocket};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::path::BaseDirectory;
use tauri::{Emitter, Manager, RunEvent};

const PORT: u16 = 47800;
const AUTOSTART_FLAG: &str = "--autostart";

/// Tiến trình server khi máy này là trạm chủ.
struct ServerProc(Mutex<Option<Child>>);

/// Bỏ tiền tố `\\?\` Windows mà Tauri trả về: Node không đọc được dạng này.
fn plain(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    match s.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
        _ => p,
    }
}

fn node_path() -> Result<PathBuf, String> {
    // Tauri đặt sidecar (externalBin) cạnh file chạy chính, bỏ phần target-triple.
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    Ok(plain(exe.parent().ok_or("không có thư mục app")?.join(name)))
}

#[derive(serde::Serialize)]
struct HostInfo {
    port: u16,
    data_dir: String,
    log_file: String,
}

/// Chạy server kèm app. Đã chạy rồi thì trả về luôn.
#[tauri::command]
fn start_host_server(
    app: tauri::AppHandle,
    state: tauri::State<ServerProc>,
    data_dir: Option<String>,
    backup_dir: Option<String>,
) -> Result<HostInfo, String> {
    let app_dir = plain(app.path().app_data_dir().map_err(|e| e.to_string())?);
    let data = match data_dir.filter(|s| !s.trim().is_empty()) {
        Some(d) => PathBuf::from(d.trim()),
        None => app_dir.join("server-data"),
    };
    let log_path = app_dir.join("server.log");
    let info = HostInfo {
        port: PORT,
        data_dir: data.display().to_string(),
        log_file: log_path.display().to_string(),
    };

    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(child) = guard.as_mut() {
        if child.try_wait().map_err(|e| e.to_string())?.is_none() {
            return Ok(info);
        }
    }

    fs::create_dir_all(&data).map_err(|e| format!("Không tạo được thư mục dữ liệu {}: {e}", data.display()))?;
    fs::create_dir_all(&app_dir).map_err(|e| e.to_string())?;
    let script = plain(
        app.path()
            .resolve("server/server.mjs", BaseDirectory::Resource)
            .map_err(|e| e.to_string())?,
    );
    let log = File::create(&log_path).map_err(|e| e.to_string())?;
    let log_err = log.try_clone().map_err(|e| e.to_string())?;

    let mut cmd = Command::new(node_path()?);
    cmd.arg(&script)
        .env("APP_DATA_DIR", &data)
        .env("APP_PORT", PORT.to_string())
        .env("APP_VERSION", app.package_info().version.to_string())
        .env("APP_BACKUP_DIR", backup_dir.unwrap_or_default().trim())
        .env("APP_EXIT_ON_STDIN_CLOSE", "1")
        .stdin(Stdio::piped())
        .stdout(log)
        .stderr(log_err);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let child = cmd.spawn().map_err(|e| format!("Không chạy được server: {e}"))?;
    *guard = Some(child);
    Ok(info)
}

/// Server còn chạy không. Đã thoát thì trả mã thoát để app báo lỗi rõ, không chờ mãi.
#[tauri::command]
fn host_server_exit_code(state: tauri::State<ServerProc>) -> Result<Option<i32>, String> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    match guard.as_mut() {
        Some(child) => Ok(child.try_wait().map_err(|e| e.to_string())?.map(|s| s.code().unwrap_or(-1))),
        None => Ok(None),
    }
}

#[cfg(windows)]
fn open_windows(target: &str) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            op: *const u16,
            file: *const u16,
            params: *const u16,
            dir: *const u16,
            show: i32,
        ) -> isize;
    }
    let wide = |s: &str| -> Vec<u16> { OsStr::new(s).encode_wide().chain(Some(0)).collect() };
    let op = wide("open");
    let file = wide(target);
    // explorer.exe bị lỗi với URL dài / có dấu & (như link đăng nhập Google OAuth) nên hay mở nhầm File Explorer.
    // ShellExecuteW mở thẳng trình duyệt mặc định với URL dài và mở được cả thư mục.
    let r = unsafe { ShellExecuteW(0, op.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), 1) };
    if r <= 32 {
        return Err(format!("Không mở được trên Windows (mã {r})"));
    }
    Ok(())
}

/// Mở link họp/đăng nhập (https/http) bằng trình duyệt mặc định, hoặc mở một thư mục có thật bằng trình quản lý file.
/// Chỉ nhận hai loại này để trang web không thể chạy lệnh tùy ý.
#[tauri::command]
fn open_external(target: String) -> Result<(), String> {
    let is_url = target.starts_with("https://") || target.starts_with("http://");
    if !is_url && !PathBuf::from(&target).is_dir() {
        return Err(format!("Không mở được: {target}"));
    }
    #[cfg(windows)]
    {
        open_windows(&target)
    }
    #[cfg(not(windows))]
    {
        Command::new("xdg-open").arg(&target).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
}

/// IP LAN của máy này, để báo cho máy thành viên. Không gửi gói tin nào ra ngoài.
#[tauri::command]
fn lan_ip() -> Option<String> {
    let s = UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("8.8.8.8:80").ok()?;
    Some(s.local_addr().ok()?.ip().to_string())
}

/// IP Tailscale (100.x) của máy này, để máy ở xa kết nối. Không có Tailscale thì trả None.
#[tauri::command]
fn tailscale_ip() -> Option<String> {
    let candidates = if cfg!(windows) {
        vec!["tailscale".to_string(), r"C:\Program Files\Tailscale\tailscale.exe".to_string()]
    } else {
        vec!["tailscale".to_string()]
    };
    for exe in candidates {
        let mut cmd = Command::new(&exe);
        cmd.args(["ip", "-4"]).stdin(Stdio::null()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        if let Ok(out) = cmd.output() {
            let ip = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if out.status.success() && ip.starts_with("100.") {
                return Some(ip);
            }
        }
    }
    None
}

/// Cổng tạm nhận mã đăng nhập Google (Gmail của từng người) ngay trên máy này: OAuth loopback.
struct OAuthListener(Mutex<Option<TcpListener>>);

/// Mở cổng ngẫu nhiên trên 127.0.0.1, trả số cổng để làm địa chỉ chuyển hướng http://127.0.0.1:<cổng>/
#[tauri::command]
fn oauth_listen(state: tauri::State<OAuthListener>) -> Result<u16, String> {
    let l = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("Không mở được cổng nhận mã: {e}"))?;
    let port = l.local_addr().map_err(|e| e.to_string())?.port();
    *state.0.lock().map_err(|e| e.to_string())? = Some(l);
    Ok(port)
}

/// Chờ trình duyệt quay về cổng đã mở, trả phần query (code=…&state=… hoặc error=…). Quá hạn thì báo lỗi.
#[tauri::command]
async fn oauth_wait(state: tauri::State<'_, OAuthListener>, timeout_secs: u64) -> Result<String, String> {
    let l = state.0.lock().map_err(|e| e.to_string())?.take().ok_or("Chưa mở cổng nhận mã")?;
    let secs = timeout_secs.clamp(10, 900);
    tauri::async_runtime::spawn_blocking(move || accept_redirect(l, Duration::from_secs(secs)))
        .await
        .map_err(|e| e.to_string())?
}

fn accept_redirect(l: TcpListener, timeout: Duration) -> Result<String, String> {
    l.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        match l.accept() {
            Ok((mut s, _)) => {
                let _ = s.set_nonblocking(false);
                let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
                let mut line = String::new();
                if BufReader::new(&s).read_line(&mut line).is_err() {
                    continue;
                }
                // "GET /?code=…&state=… HTTP/1.1"; trình duyệt có thể hỏi thêm /favicon.ico: bỏ qua.
                let path = line.split_whitespace().nth(1).unwrap_or("");
                let Some(query) = path.strip_prefix("/?") else {
                    let _ = s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    continue;
                };
                let ok = !query.contains("error=");
                let body = format!(
                    concat!(
                        "<!doctype html><html><head><meta charset=\"utf-8\"><title>CoreDesk</title></head>",
                        "<body style=\"font-family:sans-serif;background:#1e1f22;color:#e7eef2;display:grid;place-items:center;height:90vh\">",
                        "<div style=\"text-align:center\"><h2>{}</h2><p>Có thể đóng tab này và quay lại CoreDesk.</p></div></body></html>"
                    ),
                    if ok { "Đã kết nối Gmail" } else { "Chưa kết nối Gmail" }
                );
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = s.write_all(head.as_bytes());
                let _ = s.write_all(body.as_bytes());
                return Ok(query.to_string());
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("Quá thời gian chờ đăng nhập Google – bấm Kết nối Gmail lại".into())
}

/// Hệ điều hành / định dạng gói đang chạy: "win", "appimage", "deb", hoặc "mac".
#[tauri::command]
fn runtime_platform() -> &'static str {
    #[cfg(windows)]
    { "win" }
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("APPIMAGE").is_some() { "appimage" } else { "deb" }
    }
    #[cfg(target_os = "macos")]
    { "mac" }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    { "deb" }
}

#[derive(Clone, serde::Serialize)]
struct UpdateProgress {
    phase: &'static str, // "download" rồi "install"
    loaded: u64,
}

/// Chạy lệnh tải bộ cài; mỗi 200 ms báo số byte đã ghi vào `dest` qua sự kiện `update-progress`.
fn download_with_progress(app: &tauri::AppHandle, cmd: &mut Command, dest: &Path) -> Result<std::process::Output, String> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Không chạy được bộ tải cập nhật: {e}"))?;
    while child.try_wait().map_err(|e| e.to_string())?.is_none() {
        let loaded = fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
        let _ = app.emit("update-progress", UpdateProgress { phase: "download", loaded });
        std::thread::sleep(Duration::from_millis(200));
    }
    child.wait_with_output().map_err(|e| e.to_string())
}

/// Tải bộ cài bản mới từ trạm chủ, kiểm tra đúng mã SHA-256, rồi tự cài và mở lại bản mới
/// (Windows .exe chạy /P /R: hiện tiến trình cài và tự mở app; Linux .AppImage hoặc .deb).
#[tauri::command]
async fn install_update(
    app: tauri::AppHandle,
    download_url: String,
    file_name: String,
    expected_sha256: String,
) -> Result<(), String> {
    let url = download_url.trim().to_string();
    if !(url.starts_with("http://") || url.starts_with("https://"))
        || url.len() > 1024
        || url.chars().any(|c| c.is_control())
    {
        return Err("Địa chỉ tải bộ cài không hợp lệ".into());
    }

    let name = file_name.trim().to_string();
    let valid_name = !name.is_empty()
        && name.len() <= 140
        && !name.contains("..")
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    if !valid_name {
        return Err("Tên file bộ cài không hợp lệ".into());
    }

    let sha = expected_sha256.trim().to_ascii_lowercase();
    if sha.len() != 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Mã kiểm tra SHA-256 không hợp lệ".into());
    }

    #[cfg(windows)]
    {
        if !name.to_ascii_lowercase().ends_with(".exe") {
            return Err("Bản cập nhật trên Windows phải là file cài đặt .exe".into());
        }

        let update_dir = std::env::temp_dir().join("app-admin-update");
        let dest = update_dir.join(&name);
        let dest_for_dl = dest.clone();
        let url_for_dl = url.clone();
        let sha_for_dl = sha.clone();
        let app_dl = app.clone();

        tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            use std::os::windows::process::CommandExt;
            fs::create_dir_all(&update_dir).map_err(|e| format!("Không tạo được thư mục tạm: {e}"))?;
            let dl_script = concat!(
                "$ErrorActionPreference = 'Stop'; ",
                "$wc = New-Object System.Net.WebClient; ",
                "$wc.DownloadFile($env:UPD_URL, $env:UPD_DEST); ",
                "$got = (Get-FileHash -Path $env:UPD_DEST -Algorithm SHA256).Hash.ToLowerInvariant(); ",
                "if ($got -ne $env:UPD_SHA) { ",
                "  Remove-Item -LiteralPath $env:UPD_DEST -Force -ErrorAction SilentlyContinue; ",
                "  Write-Error ('File tai ve bi hong (SHA-256 khong khop: ' + $got + ')'); ",
                "  exit 2 ",
                "}"
            );
            let out = download_with_progress(
                &app_dl,
                Command::new("powershell.exe")
                    .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", dl_script])
                    .env("UPD_URL", &url_for_dl)
                    .env("UPD_DEST", &dest_for_dl)
                    .env("UPD_SHA", &sha_for_dl)
                    .creation_flags(0x0800_0000),
                &dest_for_dl,
            )?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                return Err(if err.is_empty() {
                    "Tải bộ cài thất bại – kiểm tra lại kết nối tới trạm chủ".into()
                } else {
                    format!("Tải bộ cài thất bại: {err}")
                });
            }
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;

        let current_exe = plain(std::env::current_exe().map_err(|e| e.to_string())?);
        let apply_script_path = std::env::temp_dir().join("app-admin-update").join("apply.ps1");
        let apply_script = concat!(
            "$ErrorActionPreference = 'SilentlyContinue'\r\n",
            "$pidNum = [int]$env:UPD_PID\r\n",
            "for ($i = 0; $i -lt 40; $i++) {\r\n",
            "  if (-not (Get-Process -Id $pidNum -ErrorAction SilentlyContinue)) { break }\r\n",
            "  Start-Sleep -Milliseconds 500\r\n",
            "}\r\n",
            // /P: hiện cửa sổ tiến trình cài, không hỏi gì; /R: cài xong bộ cài tự mở lại app; /UPDATE: giữ lối tắt cũ.
            // Chờ riêng bộ cài: -Wait của PowerShell 5.1 chờ cả app mà bộ cài vừa mở lại nên sẽ treo tới khi app đóng.
            "(Start-Process -FilePath $env:UPD_EXE -ArgumentList '/P','/R','/UPDATE' -PassThru).WaitForExit()\r\n",
            "Remove-Item -LiteralPath $env:UPD_EXE -Force -ErrorAction SilentlyContinue\r\n",
            "Start-Sleep -Seconds 3\r\n",
            "$name = [System.IO.Path]::GetFileNameWithoutExtension($env:UPD_APP)\r\n",
            "if (-not (Get-Process -Name $name -ErrorAction SilentlyContinue) -and (Test-Path -LiteralPath $env:UPD_APP)) {\r\n",
            "  Start-Process -FilePath $env:UPD_APP\r\n",
            "}\r\n",
            "Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue\r\n"
        );
        fs::write(&apply_script_path, apply_script).map_err(|e| format!("Không tạo được script cài đặt: {e}"))?;

        use std::os::windows::process::CommandExt;
        let apply = |flags: u32| {
            Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    apply_script_path.to_string_lossy().as_ref(),
                ])
                .env("UPD_PID", std::process::id().to_string())
                .env("UPD_EXE", &dest)
                .env("UPD_APP", &current_exe)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(flags)
                .spawn()
        };
        // CREATE_NO_WINDOW: tiến trình con trên Windows vẫn sống sau khi app thoát. Không dùng DETACHED_PROCESS:
        // powershell.exe chạy với cờ đó được tạo ra nhưng không chạy script (đo thật trên Windows 10, 15/12/2026).
        // Thêm CREATE_BREAKAWAY_FROM_JOB; job không cho tách ra thì chạy không có cờ đó.
        apply(0x0800_0000 | 0x0100_0000)
            .or_else(|_| apply(0x0800_0000))
            .map_err(|e| format!("Không khởi chạy được trình cài đặt: {e}"))?;
        let _ = app.emit("update-progress", UpdateProgress { phase: "install", loaded: 0 });

        // Chờ 250 ms để lệnh invoke kịp trả kết quả về giao diện rồi mới thoát app gọn.
        let handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(250));
            handle.exit(0);
        });
        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        let low = name.to_ascii_lowercase();
        let is_appimage = low.ends_with(".appimage");
        let is_deb = low.ends_with(".deb");
        if !is_appimage && !is_deb {
            return Err("Bản cập nhật trên Linux phải là file .AppImage hoặc .deb".into());
        }

        let target_dir = if is_deb {
            resolve_downloads_dir(&app)?
        } else {
            std::env::temp_dir().join("coredesk-update")
        };
        let dest = target_dir.join(&name);
        let dest_dl = dest.clone();
        let url_dl = url.clone();
        let sha_dl = sha.clone();
        let app_dl = app.clone();

        tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            fs::create_dir_all(&target_dir).map_err(|e| format!("Không tạo được thư mục tải: {e}"))?;
            let dl_sh = concat!(
                "set -e\n",
                "if command -v curl >/dev/null 2>&1; then\n",
                "  curl -fsSL --retry 2 \"$UPD_URL\" -o \"$UPD_DEST\"\n",
                "elif command -v wget >/dev/null 2>&1; then\n",
                "  wget -qO \"$UPD_DEST\" \"$UPD_URL\"\n",
                "else\n",
                "  echo 'Thiếu curl hoặc wget để tải bộ cài' >&2; exit 3\n",
                "fi\n",
                "GOT=$(sha256sum \"$UPD_DEST\" | awk '{print tolower($1)}')\n",
                "if [ \"$GOT\" != \"$UPD_SHA\" ]; then\n",
                "  rm -f \"$UPD_DEST\"\n",
                "  echo \"File tải về bị hỏng (SHA-256 không khớp: $GOT)\" >&2; exit 2\n",
                "fi\n"
            );
            let out = download_with_progress(
                &app_dl,
                Command::new("sh")
                    .args(["-c", dl_sh])
                    .env("UPD_URL", &url_dl)
                    .env("UPD_DEST", &dest_dl)
                    .env("UPD_SHA", &sha_dl),
                &dest_dl,
            )?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                return Err(if err.is_empty() {
                    "Tải bộ cài thất bại – kiểm tra lại kết nối tới trạm chủ".into()
                } else {
                    format!("Tải bộ cài thất bại: {err}")
                });
            }
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;

        if is_appimage {
            let cur_appimage = std::env::var_os("APPIMAGE").map(PathBuf::from);
            if let Some(target_ai) = cur_appimage {
                let apply_sh = concat!(
                    "set -e\n",
                    "for i in $(seq 1 40); do kill -0 \"$UPD_PID\" 2>/dev/null || break; sleep 0.3; done\n",
                    "chmod +x \"$UPD_SRC\"\n",
                    "cp -f \"$UPD_DST\" \"$UPD_DST.bak\" 2>/dev/null || true\n",
                    "mv -f \"$UPD_SRC\" \"$UPD_DST\"\n",
                    "rm -f \"$UPD_DST.bak\" 2>/dev/null || true\n",
                    "nohup \"$UPD_DST\" >/dev/null 2>&1 &\n"
                );
                Command::new("sh")
                    .args(["-c", apply_sh])
                    .env("UPD_PID", std::process::id().to_string())
                    .env("UPD_SRC", &dest)
                    .env("UPD_DST", &target_ai)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .map_err(|e| format!("Không khởi chạy được cập nhật AppImage: {e}"))?;
                let _ = app.emit("update-progress", UpdateProgress { phase: "install", loaded: 0 });

                let handle = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(250));
                    handle.exit(0);
                });
                return Ok(());
            } else {
                let _ = Command::new("chmod").args(["+x", &dest.to_string_lossy()]).status();
                let _ = reveal_in_folder(dest.to_string_lossy().to_string());
                return Ok(());
            }
        }

        // Gói .deb: cài bằng pkexec (hiện hộp thoại nhập mật khẩu Ubuntu) hoặc mở bằng trình cài đặt mặc định.
        let current_exe = plain(std::env::current_exe().unwrap_or_else(|_| PathBuf::from("/usr/bin/app-admin")));
        let deb_sh = concat!(
            "if command -v pkexec >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then\n",
            "  pkexec apt-get install -y --allow-downgrades \"$UPD_DEB\" && {\n",
            "    kill \"$UPD_PID\" 2>/dev/null\n",
            "    for i in $(seq 1 30); do kill -0 \"$UPD_PID\" 2>/dev/null || break; sleep 0.3; done\n",
            "    nohup \"$UPD_APP\" >/dev/null 2>&1 &\n",
            "  }\n",
            "else\n",
            "  xdg-open \"$UPD_DEB\" >/dev/null 2>&1 &\n",
            "fi\n"
        );
        Command::new("sh")
            .args(["-c", deb_sh])
            .env("UPD_PID", std::process::id().to_string())
            .env("UPD_DEB", &dest)
            .env("UPD_APP", &current_exe)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Không mở được trình cài đặt .deb: {e}"))?;
        let _ = app.emit("update-progress", UpdateProgress { phase: "install", loaded: 0 });
        return Ok(());
    }

    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = (app, name, sha);
        open_external(url)?;
        Err("Đã mở liên kết tải bộ cài – chạy gói vừa tải để hoàn tất cập nhật trên hệ điều hành này.".into())
    }
}

#[derive(Clone, serde::Serialize)]
struct DownloadProgress {
    id: String,
    loaded: u64,
    total: u64,
}

fn resolve_downloads_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Ok(d) = app.path().download_dir() {
        return Ok(plain(d));
    }
    if let Ok(h) = app.path().home_dir() {
        return Ok(plain(h.join("Downloads")));
    }
    Ok(plain(std::env::temp_dir()))
}

fn sanitize_download_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() || trimmed == ".." {
        "download.bin".to_string()
    } else {
        trimmed.chars().take(160).collect()
    }
}

fn unique_dest_path(dir: &Path, file_name: &str) -> PathBuf {
    let first = dir.join(file_name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(file_name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or(file_name);
    let ext = p.extension().and_then(|s| s.to_str());
    for i in 1..=999 {
        let candidate = match ext {
            Some(e) if !e.is_empty() => dir.join(format!("{stem} ({i}).{e}")),
            _ => dir.join(format!("{stem} ({i})")),
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem}-{}", std::process::id()))
}

/// Tải file từ URL về thẳng thư mục Downloads, phát sự kiện `download-progress` và trả đường dẫn thật trên máy.
#[tauri::command]
async fn download_url_to_downloads(
    app: tauri::AppHandle,
    id: String,
    url: String,
    file_name: String,
) -> Result<String, String> {
    let clean_url = url.trim().to_string();
    if !(clean_url.starts_with("http://") || clean_url.starts_with("https://"))
        || clean_url.len() > 2048
        || clean_url.chars().any(|c| c.is_control())
    {
        return Err("Địa chỉ tải file không hợp lệ".into());
    }
    let dir = resolve_downloads_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|e| format!("Không tạo được thư mục Downloads: {e}"))?;
    let clean_name = sanitize_download_name(&file_name);
    let dest = unique_dest_path(&dir, &clean_name);
    let dest_str = plain(dest.clone()).to_string_lossy().to_string();
    let app_handle = app.clone();

    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let script = concat!(
                "$ErrorActionPreference = 'Stop'; ",
                "$req = [System.Net.HttpWebRequest]::Create($env:DL_URL); ",
                "$req.Method = 'GET'; ",
                "$resp = $req.GetResponse(); ",
                "try { ",
                "  $total = [int64]$resp.ContentLength; if ($total -lt 0) { $total = 0 }; ",
                "  $in = $resp.GetResponseStream(); ",
                "  $out = [System.IO.File]::Create($env:DL_DEST); ",
                "  try { ",
                "    $buf = New-Object byte[] 65536; $loaded = [int64]0; $sw = [System.Diagnostics.Stopwatch]::StartNew(); ",
                "    while (($n = $in.Read($buf, 0, $buf.Length)) -gt 0) { ",
                "      $out.Write($buf, 0, $n); $loaded += $n; ",
                "      if ($sw.ElapsedMilliseconds -ge 80) { ",
                "        [Console]::Out.WriteLine(('P:' + $loaded + ':' + $total)); [Console]::Out.Flush(); $sw.Restart(); ",
                "      } ",
                "    } ",
                "    [Console]::Out.WriteLine(('P:' + $loaded + ':' + $total)); [Console]::Out.Flush(); ",
                "  } finally { $out.Dispose(); $in.Dispose(); } ",
                "} finally { $resp.Dispose(); }"
            );
            let mut child = Command::new("powershell.exe")
                .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script])
                .env("DL_URL", &clean_url)
                .env("DL_DEST", &dest)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .creation_flags(0x0800_0000)
                .spawn()
                .map_err(|e| format!("Không khởi chạy được tiến trình tải: {e}"))?;

            if let Some(stdout) = child.stdout.take() {
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    if let Some(rest) = line.strip_prefix("P:") {
                        let mut parts = rest.split(':');
                        if let (Some(l), Some(t)) = (
                            parts.next().and_then(|s| s.parse::<u64>().ok()),
                            parts.next().and_then(|s| s.parse::<u64>().ok()),
                        ) {
                            let _ = app_handle.emit("download-progress", DownloadProgress {
                                id: id.clone(),
                                loaded: l,
                                total: t,
                            });
                        }
                    }
                }
            }
            let out = child.wait_with_output().map_err(|e| e.to_string())?;
            if !out.status.success() {
                let _ = fs::remove_file(&dest);
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                return Err(if err.is_empty() { "Tải file thất bại".into() } else { err });
            }
            Ok(dest_str)
        }
        #[cfg(not(windows))]
        {
            let out = Command::new("curl")
                .args(["-fsSL", "-o"])
                .arg(&dest)
                .arg(&clean_url)
                .stdin(Stdio::null())
                .output()
                .map_err(|e| format!("Không chạy được curl: {e}"))?;
            if !out.status.success() {
                let _ = fs::remove_file(&dest);
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                return Err(if err.is_empty() { "Tải file thất bại".into() } else { err });
            }
            let sz = fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
            let _ = app_handle.emit("download-progress", DownloadProgress { id, loaded: sz, total: sz });
            Ok(dest_str)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Lưu dữ liệu file xuất (Markdown, Excel/CSV mẫu, PNG/SVG) vào thư mục Downloads và trả đường dẫn thật.
#[tauri::command]
async fn save_bytes_to_downloads(
    app: tauri::AppHandle,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let dir = resolve_downloads_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|e| format!("Không tạo được thư mục Downloads: {e}"))?;
    let clean_name = sanitize_download_name(&file_name);
    let dest = unique_dest_path(&dir, &clean_name);
    let dest_str = plain(dest.clone()).to_string_lossy().to_string();
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        fs::write(&dest, &bytes).map_err(|e| format!("Không ghi được file: {e}"))?;
        Ok(dest_str)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Mở thư mục chứa file vừa tải và chọn sẵn đúng file đó trong File Explorer.
#[tauri::command]
fn reveal_in_folder(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control() || c == '"') {
        return Err("Đường dẫn file không hợp lệ".into());
    }
    let p = Path::new(trimmed);
    if !p.exists() {
        return Err("Không còn thấy file ở vị trí đã lưu".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{}\"", trimmed))
            .spawn()
            .map_err(|e| format!("Không mở được File Explorer: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open").args(["-R", trimmed]).spawn().map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = p.parent().unwrap_or(p);
        Command::new("xdg-open").arg(dir).spawn().map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[derive(serde::Serialize)]
struct ClipboardImage {
    mime: String,
    name: String,
    data: Vec<u8>,
}

#[cfg(target_os = "linux")]
fn percent_decode_path(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(target_os = "linux")]
fn read_linux_clipboard_image() -> Option<ClipboardImage> {
    const MAX_BYTES: usize = 25 * 1024 * 1024;
    let cb = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);

    // 1. Ưu tiên đọc đúng luồng ảnh gốc (PNG/JPEG/WebP/GIF) từ clipboard (chụp màn hình, Copy Image trên trình duyệt).
    for (mime, ext) in [
        ("image/png", "png"),
        ("image/jpeg", "jpg"),
        ("image/webp", "webp"),
        ("image/gif", "gif"),
    ] {
        let atom = gtk::gdk::Atom::intern(mime);
        if cb.wait_is_target_available(&atom) {
            if let Some(sel) = cb.wait_for_contents(&atom) {
                let data = sel.data();
                if !data.is_empty() && data.len() <= MAX_BYTES {
                    return Some(ClipboardImage {
                        mime: mime.to_string(),
                        name: format!("clipboard.{ext}"),
                        data,
                    });
                }
            }
        }
    }

    // 2. Fallback: GdkPixbuf (BMP/TIFF/ảnh thô từ phần mềm đồ họa Linux) → nén PNG trong RAM.
    if cb.wait_is_image_available() {
        if let Some(pixbuf) = cb.wait_for_image() {
            if let Ok(data) = pixbuf.save_to_bufferv("png", &[]) {
                if !data.is_empty() && data.len() <= MAX_BYTES {
                    return Some(ClipboardImage {
                        mime: "image/png".to_string(),
                        name: "clipboard.png".to_string(),
                        data,
                    });
                }
            }
        }
    }

    // 3. Fallback: người dùng bấm Ctrl+C vào file ảnh trong trình quản lý tệp (Nautilus/Nemo/Dolphin).
    if cb.wait_is_uris_available() {
        for uri in cb.wait_for_uris() {
            let s = uri.as_str().trim();
            let path_part = match s.strip_prefix("file://localhost") {
                Some(p) => p,
                None => match s.strip_prefix("file://") {
                    Some(p) => p,
                    None => continue,
                },
            };
            let decoded = percent_decode_path(path_part);
            let p = Path::new(&decoded);
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
            let mime = match ext.as_str() {
                "png" => "image/png",
                "jpg" | "jpeg" => "image/jpeg",
                "webp" => "image/webp",
                "gif" => "image/gif",
                "bmp" => "image/bmp",
                _ => continue,
            };
            if let Ok(meta) = fs::metadata(p) {
                if meta.is_file() && meta.len() > 0 && (meta.len() as usize) <= MAX_BYTES {
                    if let Ok(data) = fs::read(p) {
                        let name = p
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("clipboard.png")
                            .to_string();
                        return Some(ClipboardImage {
                            mime: mime.to_string(),
                            name,
                            data,
                        });
                    }
                }
            }
        }
    }
    None
}

/// Đọc ảnh đang có trong clipboard hệ thống (phục vụ Linux WebKitGTK nơi <textarea> thường không nhận ảnh khi Ctrl+V).
#[tauri::command]
async fn read_clipboard_image(app: tauri::AppHandle) -> Result<Option<ClipboardImage>, String> {
    #[cfg(target_os = "linux")]
    {
        let (tx, rx) = std::sync::mpsc::channel::<Option<ClipboardImage>>();
        app.run_on_main_thread(move || {
            let _ = tx.send(read_linux_clipboard_image());
        })
        .map_err(|e| e.to_string())?;
        return tauri::async_runtime::spawn_blocking(move || {
            rx.recv_timeout(Duration::from_secs(3))
                .map_err(|_| "Hết thời gian đọc ảnh từ clipboard".to_string())
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        Ok(None)
    }
}

/// Tắt server gọn: đóng stdin để server sao lưu lần cuối và đóng DB, quá 15 s thì buộc tắt.
fn stop_server(app: &tauri::AppHandle) {
    let state = app.state::<ServerProc>();
    let Ok(mut guard) = state.0.lock() else { return };
    if let Some(mut child) = guard.take() {
        drop(child.stdin.take());
        let t = Instant::now();
        while t.elapsed() < Duration::from_secs(15) {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = child.kill();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Chặn mở trùng: đăng ký đầu tiên trước khi khởi tạo WebView2 để không đụng khóa EBWebView (0x800700AA).
        // Nếu đã có bản CoreDesk đang chạy thì tự khôi phục và đưa cửa sổ đó lên trên cùng.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_notification::init())
        // Khởi động cùng hệ thống (Windows: khóa Run trong registry của người dùng). Mở kèm cờ --autostart.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_FLAG]),
        ))
        .setup(|app| {
            // Tự mở lúc bật máy: thu nhỏ xuống thanh tác vụ, server trạm chủ vẫn chạy bình thường.
            if std::env::args().any(|a| a == AUTOSTART_FLAG) {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.minimize();
                }
            }
            Ok(())
        })
        .manage(ServerProc(Mutex::new(None)))
        .manage(OAuthListener(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            start_host_server, host_server_exit_code, lan_ip, tailscale_ip, open_external,
            oauth_listen, oauth_wait, runtime_platform, install_update, read_clipboard_image,
            download_url_to_downloads, save_bytes_to_downloads, reveal_in_folder
        ])
        .build(tauri::generate_context!())
        .expect("lỗi khởi động app")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                stop_server(app);
            }
        });
}
