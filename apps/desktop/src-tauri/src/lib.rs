use std::fs::{self, File};
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, UdpSocket};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::path::BaseDirectory;
use tauri::{Manager, RunEvent};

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
                        "<!doctype html><html><head><meta charset=\"utf-8\"><title>APP ADMIN</title></head>",
                        "<body style=\"font-family:sans-serif;background:#1e1f22;color:#e7eef2;display:grid;place-items:center;height:90vh\">",
                        "<div style=\"text-align:center\"><h2>{}</h2><p>Có thể đóng tab này và quay lại APP ADMIN.</p></div></body></html>"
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

/// Tải bộ cài bản mới từ trạm chủ, kiểm tra đúng mã SHA-256, rồi chạy cài đặt âm thầm (/S) và mở lại app.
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
            let out = Command::new("powershell.exe")
                .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", dl_script])
                .env("UPD_URL", &url_for_dl)
                .env("UPD_DEST", &dest_for_dl)
                .env("UPD_SHA", &sha_for_dl)
                .stdin(Stdio::null())
                .creation_flags(0x0800_0000)
                .output()
                .map_err(|e| format!("Không chạy được bộ tải cập nhật: {e}"))?;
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
            "Start-Process -FilePath $env:UPD_EXE -ArgumentList '/S' -Wait\r\n",
            "Remove-Item -LiteralPath $env:UPD_EXE -Force -ErrorAction SilentlyContinue\r\n",
            "if ($env:UPD_APP -and (Test-Path -LiteralPath $env:UPD_APP)) {\r\n",
            "  Start-Process -FilePath $env:UPD_APP\r\n",
            "}\r\n",
            "Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue\r\n"
        );
        fs::write(&apply_script_path, apply_script).map_err(|e| format!("Không tạo được script cài đặt: {e}"))?;

        use std::os::windows::process::CommandExt;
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
            // CREATE_NO_WINDOW | DETACHED_PROCESS để script tiếp tục sống sau khi app thoát
            .creation_flags(0x0800_0000 | 0x0000_0008)
            .spawn()
            .map_err(|e| format!("Không khởi chạy được trình cài đặt: {e}"))?;

        // Chờ 250 ms để lệnh invoke kịp trả kết quả về giao diện rồi mới thoát app gọn.
        let handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(250));
            handle.exit(0);
        });
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = (app, name, sha);
        open_external(url)?;
        Err("Đã mở liên kết tải bộ cài – chạy gói vừa tải để hoàn tất cập nhật trên hệ điều hành này.".into())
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
        .invoke_handler(tauri::generate_handler![start_host_server, host_server_exit_code, lan_ip, tailscale_ip, open_external, oauth_listen, oauth_wait, install_update])
        .build(tauri::generate_context!())
        .expect("lỗi khởi động app")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                stop_server(app);
            }
        });
}
