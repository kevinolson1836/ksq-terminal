//! Running sessions: a program in a pseudo-terminal (local shells and ssh), a serial port or telnet.

use crate::logger::Logger;
use crate::telnet::Telnet;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Deserialize;
use serialport::{DataBits, FlowControl, Parity, SerialPort, StopBits};
use std::io::{self, Read, Write};
use std::net::{Shutdown, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Output the window may fall behind by before reading pauses, so `yes` can't eat all memory.
const MAX_BEHIND: usize = 1 << 20;

#[derive(Deserialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Target {
    Local {
        #[serde(default)]
        shell: String,
    },
    /// Claude Code, with the developer link to this app.
    Claude {},
    Ssh {
        host: String,
        #[serde(default)]
        user: String,
        #[serde(default)]
        port: Option<u16>,
        #[serde(default)]
        key: String,
        #[serde(default)]
        jump: String,
        #[serde(default)]
        legacy: bool,
        /// A key whose public half this session puts on the host, instead of opening a shell.
        #[serde(default)]
        install: String,
    },
    Serial {
        port: String,
        baud: u32,
        #[serde(default)]
        framing: String,
        #[serde(default)]
        flow: String,
        #[serde(default)]
        enter: String,
        #[serde(default)]
        echo: bool,
    },
    Telnet {
        host: String,
        #[serde(default)]
        port: Option<u16>,
        #[serde(default)]
        enter: String,
        #[serde(default)]
        echo: bool,
    },
}

impl Target {
    /// Serial and telnet reach devices, where a password in the log can be wanted. Shells never do.
    fn is_device(&self) -> bool {
        matches!(self, Target::Serial { .. } | Target::Telnet { .. })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub name: String,
    pub target: Target,
    pub cols: u16,
    pub rows: u16,
    pub log: bool,
    #[serde(default)]
    pub log_dir: String,
    /// Log passwords typed in serial and telnet sessions.
    #[serde(default)]
    pub log_passwords: bool,
}

pub trait Sink: Send + Sync + 'static {
    fn data(&self, bytes: &[u8]);
    fn ended(&self, message: &str);
}

struct Shared {
    sink: Box<dyn Sink>,
    logger: Mutex<Option<Logger>>,
    closing: AtomicBool,
    ended: AtomicBool,
    behind: AtomicUsize,
    /// Set while the app itself reads points, which would fill the log.
    quiet: AtomicBool,
}

impl Shared {
    fn show(&self, bytes: &[u8]) {
        if !self.quiet.load(Ordering::SeqCst) {
            if let Some(l) = self.logger.lock().unwrap().as_mut() {
                l.output(bytes);
            }
        }
        self.behind.fetch_add(bytes.len(), Ordering::SeqCst);
        self.sink.data(bytes);
    }

    /// Shows output, then waits if the window can't keep up. Only for the threads that read.
    fn output(&self, bytes: &[u8]) {
        self.show(bytes);
        while self.behind.load(Ordering::SeqCst) > MAX_BEHIND && !self.closing.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    fn end(&self, message: &str) {
        if !self.ended.swap(true, Ordering::SeqCst) {
            self.closing.store(true, Ordering::SeqCst);
            if let Some(mut l) = self.logger.lock().unwrap().take() {
                l.end(message);
            }
            self.sink.ended(message);
        }
    }
}

type Master = Arc<Mutex<Option<Box<dyn MasterPty + Send>>>>;

enum Kind {
    Pty { master: Master, killer: Box<dyn ChildKiller + Send + Sync> },
    Serial { port: Box<dyn SerialPort>, enter: String, echo: bool },
    Telnet { stream: TcpStream, telnet: Arc<Mutex<Telnet>>, enter: String, echo: bool },
}

pub struct Session {
    shared: Arc<Shared>,
    input: Sender<Vec<u8>>,
    kind: Kind,
    pub log_path: Option<PathBuf>,
    /// Set when logging was asked for and could not start.
    pub log_error: Option<String>,
}

pub fn expand(path: &str) -> PathBuf {
    if let Some(rest) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        if let Some(h) = dirs::home_dir() {
            return h.join(rest);
        }
    }
    PathBuf::from(path)
}

/// Shells found on this computer, best first, as (id to save, label).
pub fn shells() -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = Vec::new();
    #[cfg(windows)]
    {
        for (exe, label) in [("pwsh.exe", "PowerShell 7"), ("powershell.exe", "Windows PowerShell"), ("cmd.exe", "Command Prompt"), ("wsl.exe", "WSL")] {
            if on_path(exe) {
                v.push((exe.into(), label.into()));
            }
        }
        for var in ["ProgramFiles", "LocalAppData"] {
            if let Some(d) = std::env::var_os(var) {
                for sub in ["Git\\bin\\bash.exe", "Programs\\Git\\bin\\bash.exe"] {
                    let p = PathBuf::from(&d).join(sub);
                    if p.is_file() {
                        v.push((p.display().to_string(), "Git Bash".into()));
                    }
                }
            }
        }
    }
    #[cfg(unix)]
    {
        if let Ok(s) = std::env::var("SHELL") {
            if Path::new(&s).is_file() {
                v.push((s.clone(), s));
            }
        }
        for s in ["/bin/zsh", "/bin/bash", "/usr/bin/zsh", "/usr/bin/bash", "/usr/bin/fish", "/opt/homebrew/bin/fish", "/bin/sh"] {
            let same_name = |x: &(String, String)| Path::new(&x.0).file_name() == Path::new(s).file_name();
            if Path::new(s).is_file() && !v.iter().any(same_name) {
                v.push((s.into(), s.into()));
            }
        }
    }
    v
}

pub fn on_path(exe: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d.join(exe).is_file()))
}

fn plain(what: &str, s: &str, extra: &str) -> Result<(), String> {
    let ok = !s.is_empty() && !s.starts_with('-') && s.chars().all(|c| c.is_alphanumeric() || extra.contains(c));
    if ok { Ok(()) } else { Err(format!("The {what} \"{s}\" has characters that ssh can't use.")) }
}

/// The ssh command's arguments. Nothing goes through a shell, and nothing typed can become an option.
pub fn ssh_args(t: &Target) -> Result<Vec<String>, String> {
    let Target::Ssh { host, user, port, key, jump, legacy, .. } = t else { return Err("Not an SSH host".into()) };
    plain("address", host, ".-_:%")?;
    let mut a: Vec<String> = vec!["-o".into(), "ServerAliveInterval=30".into()];
    if let Some(p) = port {
        a.extend(["-p".into(), p.to_string()]);
    }
    if !user.is_empty() {
        plain("user name", user, ".-_\\+@$")?;
        a.extend(["-l".into(), user.clone()]);
    }
    if !key.is_empty() {
        a.extend(["-i".into(), expand(key).display().to_string()]);
    }
    if !jump.is_empty() {
        plain("jump host", jump, ".-_:@,")?;
        a.extend(["-J".into(), jump.clone()]);
    }
    if *legacy {
        // Old switches and controllers that only know SHA-1 and CBC.
        for o in ["HostKeyAlgorithms=+ssh-rsa", "PubkeyAcceptedAlgorithms=+ssh-rsa", "KexAlgorithms=+diffie-hellman-group14-sha1,diffie-hellman-group1-sha1", "Ciphers=+aes128-cbc,aes256-cbc,3des-cbc"] {
            a.extend(["-o".into(), o.into()]);
        }
    }
    a.extend(["--".into(), host.clone()]);
    Ok(a)
}

fn command(t: &Target) -> Result<CommandBuilder, String> {
    let mut cmd = match t {
        Target::Ssh { install, .. } => {
            let exe = if cfg!(windows) { "ssh.exe" } else { "ssh" };
            if !on_path(exe) {
                return Err(if cfg!(windows) {
                    "Windows' SSH client isn't installed. Add it under Settings > System > Optional features > OpenSSH Client.".into()
                } else {
                    "The ssh command isn't installed on this computer.".to_string()
                });
            }
            let mut c = CommandBuilder::new(exe);
            c.args(ssh_args(t)?);
            if !install.is_empty() {
                c.arg(crate::keys::install_command(Path::new(install))?);
            }
            c
        }
        Target::Claude {} => {
            let config = crate::store::config_dir().join("claude-mcp.json");
            let own = dirs::home_dir().map(|h| h.join(".local/bin").join(if cfg!(windows) { "claude.exe" } else { "claude" }));
            let mut c = match own.filter(|p| p.is_file()) {
                Some(p) => CommandBuilder::new(p),
                None if on_path("claude.exe") || (cfg!(unix) && on_path("claude")) => CommandBuilder::new("claude"),
                None if cfg!(windows) && on_path("claude.cmd") => {
                    let mut c = CommandBuilder::new("cmd.exe");
                    c.args(["/c", "claude"]);
                    c
                }
                None => return Err("Claude Code isn't installed on this computer. See https://code.claude.com/docs".into()),
            };
            c.arg("--mcp-config");
            c.arg(config);
            c
        }
        Target::Local { shell } => {
            let shell = if shell.is_empty() {
                shells().into_iter().next().map(|s| s.0).ok_or("No shell was found on this computer")?
            } else {
                expand(shell).display().to_string()
            };
            let mut c = CommandBuilder::new(&shell);
            if cfg!(target_os = "macos") {
                c.arg("-l"); // apps on macOS start without the PATH from your profile
            }
            c
        }
        Target::Serial { .. } | Target::Telnet { .. } => unreachable!(),
    };
    if let Some(h) = dirs::home_dir() {
        cmd.cwd(h);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    if cfg!(target_os = "macos") && std::env::var_os("LANG").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }
    clean_env(|v| cmd.env_remove(v));
    Ok(cmd)
}

/// Names the variables that other programs must not inherit from this one.
pub fn clean_env(mut remove: impl FnMut(&str)) {
    // An AppImage points these at its own files, which would break programs run in the shell.
    if std::env::var_os("APPIMAGE").is_some() {
        for v in ["LD_LIBRARY_PATH", "GDK_PIXBUF_MODULE_FILE", "GTK_PATH", "GTK_EXE_PREFIX", "GTK_DATA_PREFIX", "GTK_IM_MODULE_FILE", "GIO_MODULE_DIR", "GIO_EXTRA_MODULES", "GSETTINGS_SCHEMA_DIR", "PYTHONHOME", "PYTHONPATH", "PERLLIB", "QT_PLUGIN_PATH", "APPDIR", "APPIMAGE", "ARGV0"] {
            remove(v);
        }
    }
}

fn framing(s: &str) -> Result<(DataBits, Parity, StopBits), String> {
    let s = if s.is_empty() { "8N1" } else { s };
    let bad = || format!("\"{s}\" isn't a serial format. Use one like 8N1 or 7E1.");
    let c: Vec<char> = s.to_uppercase().chars().collect();
    if c.len() != 3 {
        return Err(bad());
    }
    Ok((
        match c[0] { '5' => DataBits::Five, '6' => DataBits::Six, '7' => DataBits::Seven, '8' => DataBits::Eight, _ => return Err(bad()) },
        match c[1] { 'N' => Parity::None, 'E' => Parity::Even, 'O' => Parity::Odd, _ => return Err(bad()) },
        match c[2] { '1' => StopBits::One, '2' => StopBits::Two, _ => return Err(bad()) },
    ))
}

fn serial_error(port: &str, e: &serialport::Error) -> String {
    let text = e.to_string();
    match e.kind() {
        serialport::ErrorKind::NoDevice | serialport::ErrorKind::Io(io::ErrorKind::NotFound) => format!("{port} isn't connected."),
        serialport::ErrorKind::Io(io::ErrorKind::PermissionDenied) if cfg!(target_os = "linux") => {
            format!("No permission to open {port}. Run: sudo usermod -aG dialout $USER, then log out and back in.")
        }
        _ if text.contains("denied") || text.contains("busy") => format!("{port} is in use by another program."),
        _ => format!("Could not open {port}: {text}"),
    }
}

fn dial(host: &str, port: u16) -> Result<TcpStream, String> {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let all = (host, port).to_socket_addrs().map_err(|_| format!("No address was found for {host}."))?;
    let mut why = format!("No address was found for {host}.");
    for a in all {
        match TcpStream::connect_timeout(&a, Duration::from_secs(8)) {
            Ok(s) => return Ok(s),
            Err(e) => {
                why = match e.kind() {
                    io::ErrorKind::TimedOut => format!("{host} didn't answer on port {port}."),
                    io::ErrorKind::ConnectionRefused => format!("{host} refused the connection on port {port}. Telnet may be switched off there."),
                    _ => format!("Could not connect to {host}: {e}"),
                }
            }
        }
    }
    Err(why)
}

fn about(t: &Target) -> String {
    match t {
        Target::Claude {} => "Claude Code".into(),
        Target::Local { shell } => format!("Local shell {shell}"),
        Target::Ssh { host, user, port, .. } => format!("SSH {}{host}:{}", if user.is_empty() { String::new() } else { format!("{user}@") }, port.unwrap_or(22)),
        Target::Serial { port, baud, framing, .. } => format!("Serial {port} at {baud} {}", if framing.is_empty() { "8N1" } else { framing }),
        Target::Telnet { host, port, .. } => format!("Telnet {host}:{}", port.unwrap_or(23)),
    }
}

impl Session {
    pub fn open(req: &Request, default_logs: &Path, sink: Box<dyn Sink>) -> Result<Session, String> {
        let shared = Arc::new(Shared {
            sink,
            logger: Mutex::new(None),
            closing: AtomicBool::new(false),
            ended: AtomicBool::new(false),
            behind: AtomicUsize::new(0),
            quiet: AtomicBool::new(false),
        });
        let (tx, rx) = channel::<Vec<u8>>();
        let mut log_path = None;
        let mut log_error = None;
        // Called once the connection is open, so that failed tries leave no empty logs.
        let mut start_log = || {
            if req.log {
                let dir = if req.log_dir.is_empty() { default_logs.to_path_buf() } else { expand(&req.log_dir) };
                match Logger::create(&dir, &req.name, &about(&req.target), req.cols, req.rows) {
                    Ok(mut l) => {
                        l.keep_passwords(req.log_passwords && req.target.is_device());
                        log_path = l.path().map(Path::to_path_buf);
                        *shared.logger.lock().unwrap() = Some(l);
                    }
                    Err(e) => log_error = Some(format!("This session isn't being logged. {}: {e}", dir.display())),
                }
            }
        };

        let kind = match &req.target {
            Target::Serial { port, baud, framing: f, flow, enter, echo } => {
                let (data, parity, stop) = framing(f)?;
                let flow = match flow.as_str() {
                    "hardware" => FlowControl::Hardware,
                    "software" => FlowControl::Software,
                    _ => FlowControl::None,
                };
                let p = serialport::new(port, *baud)
                    .data_bits(data)
                    .parity(parity)
                    .stop_bits(stop)
                    .flow_control(flow)
                    .timeout(Duration::from_millis(50))
                    .open()
                    .map_err(|e| serial_error(port, &e))?;
                start_log();
                let mut reader = p.try_clone().map_err(|e| serial_error(port, &e))?;
                let mut writer = p.try_clone().map_err(|e| serial_error(port, &e))?;
                let (s, name) = (shared.clone(), port.clone());
                std::thread::spawn(move || {
                    let mut buf = [0u8; 4096];
                    while !s.closing.load(Ordering::SeqCst) {
                        match reader.read(&mut buf) {
                            Ok(0) => {
                                s.end(&format!("{name} was disconnected"));
                            }
                            Ok(n) => s.output(&buf[..n]),
                            Err(e) if matches!(e.kind(), io::ErrorKind::TimedOut | io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock) => {}
                            Err(_) => s.end(&format!("{name} was disconnected")),
                        }
                    }
                });
                let s = shared.clone();
                std::thread::spawn(move || {
                    for data in rx {
                        let mut left = &data[..];
                        while !left.is_empty() && !s.closing.load(Ordering::SeqCst) {
                            match writer.write(left) {
                                Ok(n) => left = &left[n..],
                                Err(e) if matches!(e.kind(), io::ErrorKind::TimedOut | io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock) => {}
                                Err(_) => return,
                            }
                        }
                    }
                });
                Kind::Serial { port: p, enter: enter.clone(), echo: *echo }
            }
            Target::Telnet { host, port, enter, echo } => {
                let stream = dial(host, port.unwrap_or(23))?;
                let _ = stream.set_nodelay(true);
                stream.set_read_timeout(Some(Duration::from_millis(200))).map_err(|e| e.to_string())?;
                start_log();
                let mut reader = stream.try_clone().map_err(|e| e.to_string())?;
                let mut writer = stream.try_clone().map_err(|e| e.to_string())?;
                let telnet = Arc::new(Mutex::new(Telnet::new(req.cols, req.rows)));
                let (s, t, answer, name) = (shared.clone(), telnet.clone(), tx.clone(), host.clone());
                std::thread::spawn(move || {
                    let mut buf = [0u8; 4096];
                    while !s.closing.load(Ordering::SeqCst) {
                        match reader.read(&mut buf) {
                            Ok(0) => s.end(&format!("{name} closed the connection")),
                            Ok(n) => {
                                let (text, reply) = t.lock().unwrap().read(&buf[..n]);
                                if !reply.is_empty() {
                                    let _ = answer.send(reply);
                                }
                                if !text.is_empty() {
                                    s.output(&text);
                                }
                            }
                            Err(e) if matches!(e.kind(), io::ErrorKind::TimedOut | io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock) => {}
                            Err(_) => s.end(&format!("The connection to {name} was lost")),
                        }
                    }
                });
                std::thread::spawn(move || {
                    for data in rx {
                        if writer.write_all(&data).is_err() {
                            return;
                        }
                    }
                });
                Kind::Telnet { stream, telnet, enter: enter.clone(), echo: *echo }
            }
            t => {
                let cmd = command(t)?;
                let pair = native_pty_system()
                    .openpty(PtySize { rows: req.rows.max(1), cols: req.cols.max(1), pixel_width: 0, pixel_height: 0 })
                    .map_err(|e| format!("Could not open a terminal: {e}"))?;
                let mut child = pair.slave.spawn_command(cmd).map_err(|e| format!("Could not start: {e}"))?;
                drop(pair.slave);
                start_log();
                let killer = child.clone_killer();
                let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
                let mut writer = pair.master.take_writer().map_err(|e| e.to_string())?;
                let master: Master = Arc::new(Mutex::new(Some(pair.master)));

                let s = shared.clone();
                let read = std::thread::spawn(move || {
                    let mut buf = vec![0u8; 32 * 1024];
                    loop {
                        match reader.read(&mut buf) {
                            Ok(0) => break,
                            Ok(n) => s.output(&buf[..n]),
                            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                            Err(_) => break,
                        }
                        if s.closing.load(Ordering::SeqCst) {
                            break;
                        }
                    }
                });
                std::thread::spawn(move || {
                    for data in rx {
                        if writer.write_all(&data).and_then(|_| writer.flush()).is_err() {
                            return;
                        }
                    }
                });
                let (s, m) = (shared.clone(), master.clone());
                let ssh = matches!(t, Target::Ssh { .. });
                std::thread::spawn(move || {
                    let status = child.wait();
                    // Windows only ends the output once the terminal itself is closed. Something left
                    // in the background can also hold it open, so the last output gets a moment.
                    std::thread::sleep(Duration::from_millis(100));
                    drop(m.lock().unwrap().take());
                    for _ in 0..100 {
                        if read.is_finished() {
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    s.end(&match status {
                        Ok(st) if ssh && st.exit_code() == 255 => "Connection closed or could not be made".into(),
                        Ok(st) if st.success() => "Session finished".into(),
                        Ok(st) => format!("Session finished with code {}", st.exit_code()),
                        Err(_) => "Session finished".into(),
                    });
                });
                Kind::Pty { master, killer }
            }
        };
        Ok(Session { shared, input: tx, kind, log_path, log_error })
    }

    /// Whether a program is reading a password: echo is off, but whole lines are still being read.
    fn echo_off(&self) -> bool {
        #[cfg(unix)]
        if let Kind::Pty { master, .. } = &self.kind {
            if let Some(fd) = master.lock().unwrap().as_ref().and_then(|m| m.as_raw_fd()) {
                let mut t = std::mem::MaybeUninit::<libc::termios>::uninit();
                // SAFETY: the descriptor stays open while the lock is held, and t is read only on success.
                unsafe {
                    if libc::tcgetattr(fd, t.as_mut_ptr()) == 0 {
                        let f = t.assume_init().c_lflag;
                        return f & libc::ICANON != 0 && f & libc::ECHO == 0;
                    }
                }
            }
        }
        false
    }

    pub fn write(&self, data: &str) {
        let no_echo = self.echo_off();
        if !self.shared.quiet.load(Ordering::SeqCst) {
            if let Some(l) = self.shared.logger.lock().unwrap().as_mut() {
                l.input(data, no_echo);
            }
        }
        let bytes = match &self.kind {
            Kind::Serial { enter, echo, .. } => {
                let sent = match enter.as_str() {
                    "lf" => data.replace('\r', "\n"),
                    "crlf" => data.replace('\r', "\r\n"),
                    _ => data.to_string(),
                };
                if *echo {
                    self.shared.show(data.replace('\r', "\r\n").as_bytes());
                }
                sent.into_bytes()
            }
            Kind::Telnet { enter, echo, .. } => {
                // Telnet sends a lone CR as CR NUL, and its usual Enter is CR LF.
                let sent = match enter.as_str() {
                    "lf" => data.replace('\r', "\n"),
                    "cr" => data.replace('\r', "\r\0"),
                    _ => data.replace('\r', "\r\n"),
                };
                if *echo {
                    self.shared.show(data.replace('\r', "\r\n").as_bytes());
                }
                sent.into_bytes()
            }
            Kind::Pty { .. } => data.as_bytes().to_vec(),
        };
        let _ = self.input.send(bytes);
    }

    pub fn ack(&self, n: usize) {
        // Only counts bytes that were added first, so this can't go below zero in practice.
        let now = self.shared.behind.load(Ordering::SeqCst);
        self.shared.behind.fetch_sub(n.min(now), Ordering::SeqCst);
    }

    pub fn set_quiet(&self, on: bool) {
        self.shared.quiet.store(on, Ordering::SeqCst);
    }

    pub fn note(&self, text: &str) {
        if let Some(l) = self.shared.logger.lock().unwrap().as_mut() {
            l.note(text);
        }
    }

    pub fn logging(&self) -> bool {
        self.shared.logger.lock().unwrap().as_ref().is_some_and(Logger::working)
    }

    pub fn resize(&self, cols: u16, rows: u16) {
        if let Some(l) = self.shared.logger.lock().unwrap().as_mut() {
            l.resize(cols, rows);
        }
        match &self.kind {
            Kind::Pty { master, .. } => {
                if let Some(m) = master.lock().unwrap().as_ref() {
                    let _ = m.resize(PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 });
                }
            }
            Kind::Telnet { telnet, .. } => {
                if let Some(b) = telnet.lock().unwrap().resize(cols, rows) {
                    let _ = self.input.send(b);
                }
            }
            Kind::Serial { .. } => {}
        }
    }

    pub fn set_baud(&mut self, baud: u32) -> Result<(), String> {
        let Kind::Serial { port, .. } = &mut self.kind else { return Err("Not a serial session".into()) };
        port.set_baud_rate(baud).map_err(|e| format!("Could not change the speed: {e}"))?;
        if let Some(l) = self.shared.logger.lock().unwrap().as_mut() {
            l.note(&format!("speed changed to {baud}"));
        }
        Ok(())
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.shared.closing.store(true, Ordering::SeqCst);
        if let Kind::Pty { killer, master } = &mut self.kind {
            let _ = killer.kill();
            drop(master.lock().unwrap().take());
        }
        if let Kind::Telnet { stream, .. } = &self.kind {
            let _ = stream.shutdown(Shutdown::Both);
        }
        self.shared.end("closed");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[derive(Clone, Default)]
    struct Rec(Arc<Mutex<(Vec<u8>, Option<String>)>>);
    impl Sink for Rec {
        fn data(&self, b: &[u8]) {
            self.0.lock().unwrap().0.extend_from_slice(b);
        }
        fn ended(&self, m: &str) {
            self.0.lock().unwrap().1 = Some(m.into());
        }
    }
    impl Rec {
        fn wait(&self, what: &str, f: impl Fn(&str, &Option<String>) -> bool) -> String {
            let t = Instant::now();
            loop {
                let g = self.0.lock().unwrap();
                let s = String::from_utf8_lossy(&g.0).to_string();
                if f(&s, &g.1) {
                    return s;
                }
                assert!(t.elapsed() < Duration::from_secs(20), "waiting for {what}, got {s:?} {:?}", g.1);
                drop(g);
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }

    fn req(target: Target, dir: &Path) -> Request {
        Request { name: "test".into(), target, cols: 80, rows: 24, log: true, log_dir: dir.display().to_string(), log_passwords: true }
    }

    fn ssh(host: &str, user: &str) -> Target {
        Target::Ssh { host: host.into(), user: user.into(), port: Some(2222), key: String::new(), jump: String::new(), legacy: false, install: String::new() }
    }

    #[test]
    fn ssh_arguments() {
        let a = ssh_args(&ssh("truenas.local", "truenas_admin")).unwrap().join(" ");
        assert!(a.ends_with("-p 2222 -l truenas_admin -- truenas.local"), "{a}");
        for bad in ["-oProxyCommand=x", "a b", "", "a;b", "$(x)"] {
            assert!(ssh_args(&ssh(bad, "")).is_err(), "{bad}");
        }
        assert!(ssh_args(&ssh("ok", "-x")).is_err());
        assert!(ssh_args(&ssh("fe80::1%eth0", "")).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn local_shell_runs_logs_and_hides_passwords() {
        let d = tempfile::tempdir().unwrap();
        let r = Rec::default();
        let s = Session::open(&req(Target::Local { shell: "/bin/bash".into() }, d.path()), d.path(), Box::new(r.clone())).unwrap();
        s.write("echo $((20+22))x\r");
        r.wait("sum", |t, _| t.contains("42x"));
        // A prompt with no telling word, so only the echo setting gives it away.
        s.write("read -s -p 'Speak friend ' v; echo; echo got${#v}\r");
        r.wait("prompt", |t, _| t.matches("Speak friend ").count() > 1);
        std::thread::sleep(Duration::from_millis(100));
        s.write("mellon99\r");
        r.wait("reply", |t, _| t.contains("got8"));
        s.write("exit 3\r");
        r.wait("end", |_, e| e.as_deref() == Some("Session finished with code 3"));
        let log = std::fs::read_to_string(s.log_path.as_ref().unwrap()).unwrap();
        assert!(log.contains(">> echo $((20+22))x") && log.contains("] 42x"), "{log}");
        assert!(log.contains("[hidden") && !log.contains("mellon99"), "{log}");
        assert!(log.contains("[Session finished with code 3]"), "{log}");
    }

    #[cfg(windows)]
    #[test]
    fn windows_shells_run_and_log() {
        for (shell, sum) in [("cmd.exe", "set /a 20+22"), ("powershell.exe", "20+22")] {
            let d = tempfile::tempdir().unwrap();
            let r = Rec::default();
            let s = Session::open(&req(Target::Local { shell: shell.into() }, d.path()), d.path(), Box::new(r.clone())).unwrap();
            // Windows may ask where the cursor is and wait. The real window answers by itself.
            if r.wait("start", |t, _| t.contains('>') || t.contains("\x1b[6n")).contains("\x1b[6n") {
                s.write("\x1b[1;1R");
            }
            r.wait("prompt", |t, _| t.contains('>'));
            s.write(&format!("{sum}\r"));
            r.wait("sum", |t, _| t.contains("42"));
            s.write("exit\r");
            r.wait("end", |_, e| e.is_some());
            let log = std::fs::read_to_string(s.log_path.as_ref().unwrap()).unwrap();
            println!("{log}");
            assert!(log.contains(&format!(">> {sum}")) && log.contains("42") && !log.contains('\x1b'), "{log}");
            assert!(!log.contains(">> \n") && !log.contains("1;1R"), "{log}");
        }
        assert!(on_path("ssh.exe"));
    }

    #[cfg(unix)]
    #[test]
    fn fast_output_pauses_until_read() {
        let d = tempfile::tempdir().unwrap();
        let r = Rec::default();
        let s = Session::open(&req(Target::Local { shell: "/usr/bin/yes".into() }, d.path()), d.path(), Box::new(r.clone())).unwrap();
        std::thread::sleep(Duration::from_millis(700));
        let n = r.0.lock().unwrap().0.len();
        assert!(n > MAX_BEHIND && n < MAX_BEHIND + 100_000, "{n}");
        s.ack(n);
        r.wait("more", |t, _| t.len() > n);
        drop(s);
    }

    #[test]
    fn telnet_round_trip() {
        let d = tempfile::tempdir().unwrap();
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let t = Target::Telnet { host: "127.0.0.1".into(), port: Some(port), enter: String::new(), echo: false };
        let r = Rec::default();
        let s = Session::open(&req(t.clone(), d.path()), d.path(), Box::new(r.clone())).unwrap();
        let (mut c, _) = server.accept().unwrap();
        c.write_all(&[255, 251, 1, 255, 253, 31]).unwrap();
        let mut got = [0u8; 15];
        c.read_exact(&mut got).unwrap();
        assert_eq!(got, [255, 253, 1, 255, 251, 31, 255, 250, 31, 0, 80, 0, 24, 255, 240]);
        c.write_all(b">Enter user password : ").unwrap();
        r.wait("prompt", |t, _| t.ends_with("password : "));
        s.write("panelpw\r");
        let mut got = [0u8; 9];
        c.read_exact(&mut got).unwrap();
        assert_eq!(&got, b"panelpw\r\n");
        drop(c);
        r.wait("end", |_, e| e.as_deref() == Some("127.0.0.1 closed the connection"));
        let log = std::fs::read_to_string(s.log_path.as_ref().unwrap()).unwrap();
        assert!(log.contains(">> panelpw") && log.contains(&format!("# Telnet 127.0.0.1:{port}")), "{log}");
        drop(server);
        assert!(Session::open(&req(t, d.path()), d.path(), Box::new(Rec::default())).is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn serial_port_round_trip() {
        let d = tempfile::tempdir().unwrap();
        let (a, b) = (d.path().join("a"), d.path().join("b"));
        let mut socat = std::process::Command::new("socat")
            .args([format!("pty,raw,echo=0,link={}", a.display()), format!("pty,raw,echo=0,link={}", b.display())])
            .spawn()
            .unwrap();
        while !b.exists() {
            std::thread::sleep(Duration::from_millis(20));
        }
        let mut dev = serialport::new(b.to_str().unwrap(), 9600).timeout(Duration::from_secs(3)).open().unwrap();
        let r = Rec::default();
        let t = Target::Serial { port: a.display().to_string(), baud: 9600, framing: "7E1".into(), flow: String::new(), enter: "crlf".into(), echo: true };
        let mut s = Session::open(&req(t, d.path()), d.path(), Box::new(r.clone())).unwrap();
        dev.write_all(b"Ready\r\n").unwrap();
        r.wait("hello", |t, _| t.contains("Ready"));
        s.write("AT\r");
        let mut got = [0u8; 4];
        dev.read_exact(&mut got).unwrap();
        assert_eq!(&got, b"AT\r\n");
        r.wait("echo", |t, _| t.contains("AT\r\n"));
        s.set_baud(19200).unwrap();
        socat.kill().unwrap();
        socat.wait().unwrap();
        drop(dev);
        r.wait("unplug", |_, e| e.as_deref().is_some_and(|m| m.contains("was disconnected")));
        let log = std::fs::read_to_string(s.log_path.as_ref().unwrap()).unwrap();
        assert!(log.contains("Ready") && log.contains(">> AT") && log.contains("speed changed to 19200"), "{log}");
        let gone = Target::Serial { port: a.display().to_string(), baud: 9600, framing: String::new(), flow: String::new(), enter: String::new(), echo: false };
        let e = Session::open(&req(gone, d.path()), d.path(), Box::new(Rec::default())).err().unwrap();
        assert!(e.contains("isn't connected"), "{e}");
    }
}
