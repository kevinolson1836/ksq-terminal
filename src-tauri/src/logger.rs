//! Session logs: plain text, one file per session, with the time on every line.
//! Lines that start with ">>" are what was typed. Everything else came from the session.

use chrono::Local;
use regex::Regex;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use vte::{Params, Parser, Perform};

/// Longest line kept in memory. Binary noise on a serial port may never send a line break.
const MAX_LINE: usize = 8192;

/// Follows the cursor far enough to turn terminal output back into the lines a person saw.
struct Screen {
    cols: usize,
    rows: usize,
    /// The logical line being written, which may wrap over several rows.
    line: Vec<char>,
    pos: usize,
    /// Row that `line` starts on.
    row: usize,
    alt: bool,
    done: Vec<String>,
}

impl Screen {
    fn text(&self) -> String {
        self.line.iter().collect::<String>().trim_end().to_string()
    }

    fn finish_line(&mut self) {
        let text = self.text();
        self.done.push(text);
        self.line.clear();
        self.pos = 0;
    }

    fn finish_if_any(&mut self) {
        if !self.text().is_empty() {
            self.finish_line();
        } else {
            self.line.clear();
            self.pos = 0;
        }
    }

    /// Rows that the current line covers after its first.
    fn extra_rows(&self) -> usize {
        self.line.len().max(self.pos + 1).saturating_sub(1) / self.cols
    }

    fn move_to(&mut self, row: usize, col: usize) {
        let col = col.min(self.cols - 1);
        if row >= self.row && row <= self.row + self.extra_rows() {
            self.pos = (row - self.row) * self.cols + col;
        } else {
            self.finish_if_any();
            self.row = row.min(self.rows - 1);
            self.pos = col;
        }
    }
}

fn first(params: &Params, default: usize) -> usize {
    match params.iter().next().and_then(|p| p.first()) {
        Some(0) | None => default,
        Some(n) => *n as usize,
    }
}

impl Perform for Screen {
    fn print(&mut self, c: char) {
        if self.alt {
            return;
        }
        if self.pos >= MAX_LINE {
            self.finish_line();
        }
        if self.line.len() < self.pos {
            self.line.resize(self.pos, ' ');
        }
        if self.pos < self.line.len() {
            self.line[self.pos] = c;
        } else {
            self.line.push(c);
        }
        self.pos += 1;
    }

    fn execute(&mut self, byte: u8) {
        if self.alt {
            return;
        }
        match byte {
            b'\n' | 0x0b | 0x0c => {
                let next = self.row + self.extra_rows() + 1;
                self.finish_line();
                self.row = next.min(self.rows - 1);
            }
            b'\r' => self.pos -= self.pos % self.cols,
            0x08 => self.pos = self.pos.saturating_sub(1),
            b'\t' => self.pos = (self.pos / 8 + 1) * 8,
            _ => {}
        }
    }

    fn csi_dispatch(&mut self, params: &Params, marks: &[u8], _ignore: bool, action: char) {
        if marks == b"?" && (action == 'h' || action == 'l') {
            if params.iter().any(|p| matches!(p.first(), Some(47 | 1047 | 1049))) {
                let on = action == 'h';
                if on && !self.alt {
                    self.finish_if_any();
                    self.done.push("[full-screen program opened, not logged]".into());
                } else if !on && self.alt {
                    self.done.push("[full-screen program closed]".into());
                }
                self.alt = on;
            }
            return;
        }
        if self.alt || !marks.is_empty() {
            return;
        }
        let n = first(params, 1);
        let start = self.pos - self.pos % self.cols;
        match action {
            'C' => self.pos = (self.pos + n).min(start + self.cols - 1),
            'D' => self.pos = self.pos.saturating_sub(n).max(start),
            'G' | '`' => self.pos = start + (n - 1).min(self.cols - 1),
            'H' | 'f' => {
                let mut it = params.iter().map(|p| p.first().copied().unwrap_or(1).max(1) as usize);
                let row = it.next().unwrap_or(1);
                let col = it.next().unwrap_or(1);
                self.move_to(row - 1, col - 1);
            }
            'd' => self.move_to(n - 1, self.pos % self.cols),
            'A' => {
                let row = (self.row + self.pos / self.cols).saturating_sub(n);
                self.move_to(row, self.pos % self.cols);
            }
            'B' => {
                let row = self.row + self.pos / self.cols + n;
                self.move_to(row, self.pos % self.cols);
            }
            'K' => match first(params, 0) {
                0 => self.line.truncate(self.pos),
                1 => {
                    let end = self.pos.min(self.line.len());
                    self.line[start.min(end)..end].fill(' ');
                }
                _ => self.line.truncate(start),
            },
            'J' => match first(params, 0) {
                0 => self.line.truncate(self.pos),
                2 | 3 => {
                    self.finish_if_any();
                    self.row = 0;
                }
                _ => {}
            },
            'P' => {
                let from = self.pos.min(self.line.len());
                let to = (from + n).min(self.line.len());
                self.line.drain(from..to);
            }
            '@' => {
                for _ in 0..n.min(self.cols) {
                    if self.pos <= self.line.len() {
                        self.line.insert(self.pos, ' ');
                    }
                }
            }
            'X' => {
                let from = self.pos.min(self.line.len());
                let to = (from + n).min(self.line.len());
                self.line[from..to].fill(' ');
            }
            _ => {}
        }
    }

    fn esc_dispatch(&mut self, _marks: &[u8], _ignore: bool, byte: u8) {
        if byte == b'c' && !self.alt {
            self.finish_if_any();
            self.row = 0;
        }
    }
}

/// Collects keystrokes into the line that was typed.
#[derive(Default)]
struct Typed {
    line: String,
    keys: Vec<&'static str>,
    hide: bool,
    fresh: bool,
    esc: Esc,
    seq: String,
}

#[derive(Default, PartialEq)]
enum Esc {
    #[default]
    None,
    Start,
    Csi,
    Ss3,
    /// OSC and DCS replies that the terminal sends by itself. They end with BEL or ESC \.
    Text,
    TextEnd,
}

fn secret_prompt(line: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(pass(word|phrase|code|wd)?|\bpin\b|secret|token|api.?key|verification code|one.?time code|\botp\b)[^:?>]*[:?>]\s*$").unwrap()
    })
    .is_match(line)
}

enum Out {
    File(File),
    Off,
}

pub struct Logger {
    parser: Parser,
    screen: Screen,
    typed: Typed,
    out: Out,
    path: Option<PathBuf>,
    ended: bool,
    keep_passwords: bool,
}

pub fn safe_name(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| if c.is_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '_' })
        .take(60)
        .collect();
    let s = s.trim_matches(|c| c == '.' || c == '_').to_string();
    if s.is_empty() { "session".into() } else { s }
}

#[derive(serde::Serialize, Debug)]
pub struct Found {
    pub path: PathBuf,
    /// Local time, as "2026-12-31 17:20:05".
    pub started: String,
    pub size: u64,
}

/// Every log of one host, newest first: those with its name, and those with its address ("10.0.0.5:22")
/// from before it was renamed.
pub fn find(dir: &Path, name: &str, address: &str) -> Vec<Found> {
    use std::io::{BufRead, BufReader};
    let mut v = vec![];
    for day in fs::read_dir(dir).into_iter().flatten().flatten() {
        let date = day.file_name().to_string_lossy().into_owned();
        if chrono::NaiveDate::parse_from_str(&date, "%Y-%m-%d").is_err() {
            continue;
        }
        for f in fs::read_dir(day.path()).into_iter().flatten().flatten() {
            let path = f.path();
            let file = f.file_name().to_string_lossy().into_owned();
            let Some(time) = file.get(..8).filter(|_| file.ends_with(".log")) else { continue };
            let Ok(open) = File::open(&path) else { continue };
            let mut lines = BufReader::new(open.take(2000)).lines().map_while(Result::ok);
            let title = lines.next().unwrap_or_default();
            let about = lines.next().unwrap_or_default();
            let to = about.strip_prefix("# SSH ").or_else(|| about.strip_prefix("# Telnet ")).map(|a| a.rsplit('@').next().unwrap_or(a));
            if title.strip_prefix("# ") == Some(name) || (!address.is_empty() && to == Some(address)) {
                v.push(Found { started: format!("{date} {}", time.replace('-', ":")), size: f.metadata().map_or(0, |m| m.len()), path });
            }
        }
    }
    v.sort_by(|a, b| (&b.started, &b.path).cmp(&(&a.started, &a.path)));
    v
}

impl Logger {
    fn with(out: Out, path: Option<PathBuf>, cols: u16, rows: u16) -> Self {
        Logger {
            parser: Parser::new(),
            screen: Screen {
                cols: cols.max(1) as usize,
                rows: rows.max(1) as usize,
                line: Vec::new(),
                pos: 0,
                row: 0,
                alt: false,
                done: Vec::new(),
            },
            typed: Typed { fresh: true, ..Default::default() },
            out,
            path,
            ended: false,
            keep_passwords: false,
        }
    }

    /// Starts a new file in a folder for today, such as `2026-12-31/17-20-05_truenas.log`.
    pub fn create(dir: &Path, name: &str, about: &str, cols: u16, rows: u16) -> io::Result<Self> {
        let now = Local::now();
        let day = dir.join(now.format("%Y-%m-%d").to_string());
        fs::create_dir_all(&day)?;
        let base = format!("{}_{}", now.format("%H-%M-%S"), safe_name(name));
        for n in 1..1000 {
            let file = if n == 1 { format!("{base}.log") } else { format!("{base}_{n}.log") };
            let path = day.join(file);
            let mut opts = OpenOptions::new();
            opts.write(true).create_new(true);
            // Logs can hold private output, so other users of the computer can't read them.
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            match opts.open(&path) {
                Ok(mut f) => {
                    writeln!(f, "# {name}\n# {about}\n# Started {}\n# Lines with >> are what was typed\n", now.format("%Y-%m-%d %H:%M:%S %z"))?;
                    return Ok(Self::with(Out::File(f), Some(path), cols, rows));
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(io::Error::other("too many logs with the same name"))
    }

    /// Writes what is typed at password prompts too, instead of hiding it.
    pub fn keep_passwords(&mut self, keep: bool) {
        self.keep_passwords = keep;
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    fn write_lines(&mut self, lines: &[String]) {
        if lines.is_empty() {
            return;
        }
        if let Out::File(f) = &mut self.out {
            let at = Local::now().format("[%Y-%m-%d %H:%M:%S%.3f] ").to_string();
            let mut text = String::new();
            for l in lines {
                text.push_str(&at);
                text.push_str(l);
                text.push('\n');
            }
            if f.write_all(text.as_bytes()).is_err() {
                self.out = Out::Off; // disk full or drive removed; the session itself goes on
            }
        }
    }

    /// False once a file that was open can't be written any more.
    pub fn working(&self) -> bool {
        self.path.is_none() || matches!(self.out, Out::File(_))
    }

    pub fn output(&mut self, bytes: &[u8]) {
        if matches!(self.out, Out::Off) {
            return;
        }
        self.parser.advance(&mut self.screen, bytes);
        let done = std::mem::take(&mut self.screen.done);
        self.write_lines(&done);
    }

    /// `no_echo` is whether the local terminal has echo switched off, as for a sudo password.
    pub fn input(&mut self, data: &str, no_echo: bool) {
        if matches!(self.out, Out::Off) {
            return;
        }
        // Output can't change while this runs, so one look at the end of the line is enough.
        let tail = self.screen.line.len().saturating_sub(160);
        let prompt = secret_prompt(&self.screen.line[tail..].iter().collect::<String>());
        let hide = !self.keep_passwords && (no_echo || prompt);
        for c in data.chars() {
            if self.typed.escape(c) || self.screen.alt {
                continue;
            }
            if self.typed.fresh {
                self.typed.fresh = false;
                self.typed.hide = false;
            }
            self.typed.hide |= hide;
            match c {
                '\r' | '\n' => self.end_typed(""),
                '\u{3}' => self.end_typed("^C"),
                '\u{4}' => self.end_typed("^D"),
                '\u{1a}' => self.end_typed("^Z"),
                '\u{7f}' | '\u{8}' => {
                    self.typed.line.pop();
                }
                '\u{15}' => self.typed.line.clear(),
                '\u{17}' => {
                    let t = self.typed.line.trim_end();
                    let cut = t.rfind(' ').map_or(0, |i| i + 1);
                    self.typed.line.truncate(cut);
                }
                '\t' => self.typed.keys.push("Tab"),
                c if c.is_control() => {}
                c => self.typed.line.push(c),
            }
        }
    }

    fn end_typed(&mut self, mark: &str) {
        let t = std::mem::take(&mut self.typed.line);
        let keys = std::mem::take(&mut self.typed.keys);
        let mut line = String::from(">> ");
        if self.typed.hide {
            line.push_str("[hidden: password prompt]");
        } else {
            line.push_str(&t);
            if !keys.is_empty() {
                line.push_str(&format!(" [{}]", keys.join(" ")));
            }
        }
        line.push_str(mark);
        let empty = t.is_empty() && keys.is_empty() && mark.is_empty() && !self.typed.hide;
        self.typed.fresh = true;
        self.typed.hide = false;
        if !empty {
            self.write_lines(&[line]);
        }
    }

    pub fn resize(&mut self, cols: u16, rows: u16) {
        self.screen.cols = cols.max(1) as usize;
        self.screen.rows = rows.max(1) as usize;
        self.screen.row = self.screen.row.min(self.screen.rows - 1);
    }

    /// The last line. Typing that was never sent goes before it.
    pub fn end(&mut self, why: &str) {
        if !self.typed.line.is_empty() {
            self.end_typed(" [not sent]");
        }
        self.note(why);
        self.ended = true;
    }

    pub fn note(&mut self, text: &str) {
        self.screen.finish_if_any();
        let mut done = std::mem::take(&mut self.screen.done);
        done.push(format!("[{text}]"));
        self.write_lines(&done);
    }
}

impl Typed {
    /// Takes the characters of escape sequences: arrow keys, paste marks and automatic replies.
    fn escape(&mut self, c: char) -> bool {
        match self.esc {
            Esc::None => {
                if c != '\u{1b}' {
                    return false;
                }
                self.esc = Esc::Start;
            }
            Esc::Start => {
                self.seq.clear();
                self.esc = match c {
                    '[' => Esc::Csi,
                    'O' => Esc::Ss3,
                    ']' | 'P' | '_' | '^' => Esc::Text,
                    '\u{1b}' => Esc::Start,
                    // Esc by itself, and then another key
                    '\r' | '\n' => {
                        self.esc = Esc::None;
                        return false;
                    }
                    _ => Esc::None,
                };
            }
            Esc::Csi | Esc::Ss3 => {
                if ('@'..='~').contains(&c) {
                    let key = match c {
                        'A' => Some("Up"),
                        'B' => Some("Down"),
                        'C' => Some("Right"),
                        'D' => Some("Left"),
                        _ => None,
                    };
                    if let Some(k) = key {
                        self.keys.push(k);
                    }
                    self.esc = Esc::None;
                } else {
                    self.seq.push(c);
                    if self.seq.len() > 64 {
                        self.esc = Esc::None;
                    }
                }
            }
            Esc::Text => match c {
                '\u{7}' => self.esc = Esc::None,
                '\u{1b}' => self.esc = Esc::TextEnd,
                _ => {}
            },
            Esc::TextEnd => self.esc = Esc::None,
        }
        true
    }
}

impl Drop for Logger {
    fn drop(&mut self) {
        if self.path.is_some() {
            if !self.typed.line.is_empty() {
                self.end_typed(" [not sent]");
            }
            if !self.ended {
                self.note("session ended");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_logs_of_one_host() {
        let d = tempfile::tempdir().unwrap();
        let put = |day: &str, file: &str, head: &str| {
            fs::create_dir_all(d.path().join(day)).unwrap();
            fs::write(d.path().join(day).join(file), head).unwrap();
        };
        put("2026-12-30", "09-00-00_nas.log", "# nas\n# SSH admin@10.0.0.5:22\n");
        put("2027-01-01", "08-00-00_nas.log", "# nas\n# SSH admin@10.0.0.9:22\n");
        put("2027-01-01", "10-00-00_old.log", "# old name\n# SSH root@10.0.0.5:22\n");
        put("2027-01-01", "11-00-00_nas2.log", "# nas2\n# SSH 10.0.0.55:22\n");
        put("notes", "12-00-00_nas.log", "# nas\n");
        put("2027-01-01", "x.log", "");
        let at = |name: &str, a: &str| find(d.path(), name, a).into_iter().map(|f| f.started).collect::<Vec<_>>();
        assert_eq!(at("nas", "10.0.0.5:22"), ["2027-01-01 10:00:00", "2027-01-01 08:00:00", "2026-12-30 09:00:00"]);
        assert_eq!(at("nas2", ""), ["2027-01-01 11:00:00"]);
        assert!(find(&d.path().join("none"), "nas", "").is_empty());
    }

    fn log(f: impl FnOnce(&mut Logger)) -> Vec<String> {
        let dir = tempfile::tempdir().unwrap();
        let mut l = Logger::create(dir.path(), "tru/enas", "ssh", 20, 5).unwrap();
        f(&mut l);
        let path = l.path().unwrap().to_path_buf();
        drop(l);
        fs::read_to_string(path)
            .unwrap()
            .lines()
            .filter(|s| s.starts_with('['))
            .map(|s| s.split_once("] ").unwrap().1.to_string())
            .collect()
    }

    #[test]
    fn output_loses_colors_and_redraws() {
        let l = log(|l| {
            l.output(b"\x1b[31mred\x1b[0m plain\r\n10%\r100%\r\n");
            l.output("caf\u{e9}\r\n".as_bytes());
            l.output(b"ab\x08c\x1b[K\r\n");
        });
        assert_eq!(l, ["red plain", "100%", "café", "ac", "[session ended]"]);
    }

    #[test]
    fn long_lines_stay_whole() {
        let l = log(|l| l.output(b"0123456789012345678901234567890\r\nnext\r\n"));
        assert_eq!(l, ["0123456789012345678901234567890", "next", "[session ended]"]);
    }

    #[test]
    fn windows_redraws_by_position() {
        // PowerShell moves to a fixed place and redraws the command after each key.
        let l = log(|l| {
            l.output(b"\x1b[2J\x1b[HPS> \x1b[1;5Hl\x1b[1;5Hls\x1b[2;1Hfile.txt\x1b[3;1HPS> ");
        });
        assert_eq!(l, ["PS> ls", "file.txt", "PS>", "[session ended]"]);
    }

    #[test]
    fn typing_is_logged() {
        let l = log(|l| {
            l.input("lx\x7fs -la\r", false);
            l.input("\x1b[A\r", false);
            l.input("cd D\t\r", false);
            l.input("\x1b[200~echo pasted\x1b[201~\r", false);
            l.input("sleep 9\r\x03", false);
            // Replies the terminal sends by itself are not typing.
            l.input("\x1b[24;80R\x1b]11;rgb:1/1/1\x1b\\", false);
            l.input("\r", false);
        });
        assert_eq!(l, [">> ls -la", ">>  [Up]", ">> cd D [Tab]", ">> echo pasted", ">> sleep 9", ">> ^C", "[session ended]"]);
    }

    #[test]
    fn passwords_are_hidden() {
        let l = log(|l| {
            l.output(b"root@nas's password: ");
            l.input("hunter2\r", false);
            l.output(b"\r\nEnter PIN: ");
            l.input("12", false);
            l.output(b"**");
            l.input("34\r", false);
            l.output(b"\r\n$ ");
            l.input("sudo secret stuff\r", true);
            l.output(b"\r\n$ ");
            l.input("whoami\r", false);
        });
        let all = l.join("\n");
        assert!(!all.contains("hunter2") && !all.contains("1234") && !all.contains("secret stuff"), "{all}");
        assert_eq!(l.iter().filter(|s| s.contains("[hidden")).count(), 3);
        assert!(l.contains(&">> whoami".to_string()));
    }

    #[test]
    fn unsent_password_is_hidden_when_closed() {
        let l = log(|l| {
            l.output(b"Password: ");
            l.input("hunter2", false);
        });
        assert!(!l.join("").contains("hunter2"));
    }

    #[test]
    fn full_screen_programs_are_skipped() {
        let l = log(|l| {
            l.output(b"$ vim\r\n\x1b[?1049h\x1b[5;5Hstuff");
            l.input("ihello\r", false);
            l.output(b"\x1b[?1049l$ ok\r\n");
        });
        assert_eq!(l, ["$ vim", "[full-screen program opened, not logged]", "[full-screen program closed]", "$ ok", "[session ended]"]);
    }

    #[test]
    fn noise_never_panics() {
        let mut x: u32 = 7;
        log(|l| {
            for i in 0..3000 {
                let chunk: Vec<u8> = (0..40)
                    .map(|_| {
                        x = x.wrapping_mul(1664525).wrapping_add(1013904223);
                        let b = (x >> 24) as u8;
                        if b < 60 { b"\x1b[;019HJKPACDXG@d"[b as usize % 17] } else { b }
                    })
                    .collect();
                l.output(&chunk);
                l.input(&String::from_utf8_lossy(&chunk), false);
                if i % 100 == 0 {
                    l.resize((x % 200) as u16, (x % 60) as u16);
                }
            }
        });
    }

    #[test]
    fn names_are_safe() {
        assert_eq!(safe_name("../../etc/x y"), "etc_x_y");
        assert_eq!(safe_name("///"), "session");
    }
}
