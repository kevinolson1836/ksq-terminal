mod book;
mod dev;
mod keys;
mod logger;
mod session;
mod store;
mod telnet;

use serde::Serialize;
use serde_json::{json, Value};
use session::{Request, Session, Sink, Target};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, State};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

#[derive(Default)]
struct App {
    sessions: Mutex<HashMap<u32, Arc<Mutex<Session>>>>,
    next: AtomicU32,
    link: Mutex<Option<dev::Link>>,
}

impl App {
    fn get(&self, id: u32) -> Option<Arc<Mutex<Session>>> {
        self.sessions.lock().unwrap().get(&id).cloned()
    }
}

struct Window(Channel<InvokeResponseBody>);

impl Sink for Window {
    fn data(&self, bytes: &[u8]) {
        let _ = self.0.send(InvokeResponseBody::Raw(bytes.to_vec()));
    }
    fn ended(&self, message: &str) {
        let _ = self.0.send(InvokeResponseBody::Json(json!({ "ended": message }).to_string()));
    }
}

#[tauri::command]
fn get_state() -> Value {
    let dir = store::config_dir();
    let mut notices = vec![];
    let settings = store::load(&dir, "settings.json", &mut notices);
    let hosts = store::load(&dir, "hosts.json", &mut notices);
    // Left by the installer. It is renamed once read, so it applies only once.
    let incoming = store::load(&dir, "shared.json", &mut notices);
    if !incoming.is_null() {
        let _ = std::fs::rename(dir.join("shared.json"), dir.join("shared-applied.json"));
    }
    json!({
        "settings": settings,
        "incoming": incoming,
        "hosts": hosts,
        "notices": notices,
        "platform": std::env::consts::OS,
        "shells": session::shells(),
        "logDir": store::default_log_dir(),
        "configDir": dir,
        "version": env!("CARGO_PKG_VERSION"),
    })
}

fn save(name: &str, value: &Value) -> Result<(), String> {
    store::save(&store::config_dir().join(name), value).map_err(|e| format!("Could not save {name}: {e}"))
}

#[tauri::command]
fn save_settings(value: Value) -> Result<(), String> {
    save("settings.json", &value)
}

#[tauri::command]
fn save_hosts(value: Value) -> Result<(), String> {
    save("hosts.json", &value)
}

#[derive(Serialize)]
struct Port {
    name: String,
    label: String,
}

#[tauri::command(async)]
fn serial_ports() -> Vec<Port> {
    use serialport::SerialPortType::*;
    let mut v: Vec<Port> = serialport::available_ports()
        .unwrap_or_default()
        .into_iter()
        // macOS lists every port twice, and the tty ones wait for a signal most adapters never send.
        .filter(|p| !p.port_name.starts_with("/dev/tty."))
        // Linux lists built-in ports that aren't wired to anything.
        .filter(|p| !(p.port_name.starts_with("/dev/ttyS") && matches!(p.port_type, Unknown)))
        .map(|p| Port {
            label: match p.port_type {
                UsbPort(u) => u.product.or(u.manufacturer).unwrap_or_else(|| "USB".into()),
                BluetoothPort => "Bluetooth".into(),
                PciPort => "Built in".into(),
                Unknown => String::new(),
            },
            name: p.port_name,
        })
        .collect();
    if let Some(extra) = std::env::var_os("KSQ_EXTRA_PORT") {
        v.push(Port { name: extra.to_string_lossy().into(), label: "Extra port".into() });
    }
    v.sort_by(|a, b| (a.name.len(), &a.name).cmp(&(b.name.len(), &b.name)));
    v
}

#[tauri::command(async)]
fn open_session(app: State<App>, req: Request, on_data: Channel<InvokeResponseBody>) -> Result<Value, String> {
    let s = Session::open(&req, &store::default_log_dir(), Box::new(Window(on_data)))?;
    let id = app.next.fetch_add(1, Ordering::SeqCst) + 1;
    let out = json!({ "id": id, "log": s.log_path, "logError": s.log_error });
    app.sessions.lock().unwrap().insert(id, Arc::new(Mutex::new(s)));
    Ok(out)
}

#[tauri::command(async)]
fn write_session(app: State<App>, id: u32, data: String) -> bool {
    app.get(id).is_some_and(|s| {
        let s = s.lock().unwrap();
        s.write(&data);
        s.logging()
    })
}

#[tauri::command]
fn ack_session(app: State<App>, id: u32, bytes: usize) {
    if let Some(s) = app.get(id) {
        s.lock().unwrap().ack(bytes);
    }
}

#[tauri::command]
fn resize_session(app: State<App>, id: u32, cols: u16, rows: u16) {
    if let Some(s) = app.get(id) {
        s.lock().unwrap().resize(cols, rows);
    }
}

#[tauri::command(async)]
fn set_baud(app: State<App>, id: u32, baud: u32) -> Result<(), String> {
    app.get(id).ok_or("That session has ended")?.lock().unwrap().set_baud(baud)
}

#[tauri::command(async)]
fn quiet_session(app: State<App>, id: u32, on: bool) {
    if let Some(s) = app.get(id) {
        s.lock().unwrap().set_quiet(on);
    }
}

#[tauri::command(async)]
fn note_session(app: State<App>, id: u32, text: String) {
    if let Some(s) = app.get(id) {
        s.lock().unwrap().note(&text);
    }
}

struct Calls(Channel<Value>);
impl dev::Window for Calls {
    fn call(&self, id: u64, tool: &str, args: &Value) {
        let _ = self.0.send(json!({ "id": id, "tool": tool, "args": args }));
    }
}

/// Switches the developer link on, and returns the file that tells Claude Code how to reach it.
#[tauri::command(async)]
fn dev_start(app: State<App>, on_call: Channel<Value>) -> Result<PathBuf, String> {
    let dir = store::config_dir();
    let mut link = app.link.lock().unwrap();
    *link = None; // the old one removes its file, so it has to go before the new one writes its own
    *link = Some(dev::Link::start(&dir, Box::new(Calls(on_call)))?);
    dev::config(&dir)
}

#[tauri::command(async)]
fn dev_stop(app: State<App>) {
    *app.link.lock().unwrap() = None;
}

#[tauri::command(async)]
fn dev_reply(app: State<App>, id: u64, value: Value) {
    if let Some(l) = app.link.lock().unwrap().as_ref() {
        l.reply(id, value);
    }
}

#[tauri::command(async)]
fn close_session(app: State<App>, id: u32) {
    let s = app.sessions.lock().unwrap().remove(&id);
    drop(s);
}

#[tauri::command(async)]
fn save_file(app: AppHandle, name: String, value: Value) -> Result<Option<PathBuf>, String> {
    let Some(p) = app.dialog().file().set_file_name(name).add_filter("JSON", &["json"]).blocking_save_file() else { return Ok(None) };
    let p = p.into_path().map_err(|e| e.to_string())?;
    store::save(&p, &value).map_err(|e| format!("Could not save: {e}"))?;
    Ok(Some(p))
}

#[tauri::command(async)]
fn save_book(app: AppHandle, name: String, book: book::Book) -> Result<Option<PathBuf>, String> {
    let bytes = book::build(&book).map_err(|e| format!("Could not make the Excel file: {e}"))?;
    let p = match std::env::var_os("KSQ_SAVE_TO") {
        Some(dir) => PathBuf::from(dir).join(name), // for the tests, which can't use the system's dialog
        None => {
            let Some(p) = app.dialog().file().set_file_name(name).add_filter("Excel", &["xlsx"]).blocking_save_file() else { return Ok(None) };
            p.into_path().map_err(|e| e.to_string())?
        }
    };
    std::fs::write(&p, bytes).map_err(|e| format!("Could not save: {e}. If the file is open in Excel, close it there first."))?;
    Ok(Some(p))
}

/// Every saved checkout, each in a file of its own.
#[tauri::command(async)]
fn load_checkouts() -> Value {
    let mut notices = vec![];
    let all = store::load_all(&store::config_dir().join("checkouts"), &mut notices);
    json!({ "checkouts": all, "notices": notices })
}

#[tauri::command(async)]
fn save_checkout(id: String, value: Value) -> Result<(), String> {
    store::save(&checkout_path(&id)?, &value).map_err(|e| format!("Could not save the checkout: {e}"))
}

#[tauri::command(async)]
fn delete_checkout(id: String) -> Result<(), String> {
    std::fs::remove_file(checkout_path(&id)?).map_err(|e| format!("Could not delete the checkout: {e}"))
}

#[tauri::command(async)]
fn load_notes() -> Value {
    let mut notices = vec![];
    let notes = store::load(&store::config_dir(), "notes.json", &mut notices);
    json!({ "notes": notes, "notices": notices })
}

#[tauri::command(async)]
fn save_notes(value: Value) -> Result<(), String> {
    save("notes.json", &value)
}

fn checkout_path(id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Not a checkout".into());
    }
    Ok(store::config_dir().join("checkouts").join(format!("{id}.json")))
}

#[tauri::command(async)]
fn open_file(app: AppHandle) -> Result<Option<Value>, String> {
    let Some(p) = app.dialog().file().add_filter("JSON", &["json"]).blocking_pick_file() else { return Ok(None) };
    let text = std::fs::read_to_string(p.into_path().map_err(|e| e.to_string())?).map_err(|e| format!("Could not read it: {e}"))?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).map(Some).map_err(|e| format!("That file isn't valid JSON: {e}"))
}

#[tauri::command(async)]
fn pick_folder(app: AppHandle) -> Option<PathBuf> {
    app.dialog().file().blocking_pick_folder().and_then(|p| p.into_path().ok())
}

#[tauri::command(async)]
fn fetch_settings(url: String) -> Result<Value, String> {
    if !url.starts_with("https://") {
        return Err("The address must start with https://".into());
    }
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(15))).https_only(true).build().into();
    let mut res = agent.get(&url).call().map_err(|e| format!("Could not download the settings: {e}"))?;
    let text = res.body_mut().with_config().limit(1 << 20).read_to_string().map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|_| "That address didn't return a settings file.".into())
}

#[tauri::command(async)]
fn host_logs(log_dir: String, name: String, address: String) -> Vec<logger::Found> {
    let dir = if log_dir.is_empty() { store::default_log_dir() } else { session::expand(&log_dir) };
    logger::find(&dir, &name, &address)
}

#[tauri::command(async)]
fn prepare_key(target: Target) -> Result<keys::Key, String> {
    let Target::Ssh { key, legacy, .. } = &target else { return Err("Only SSH hosts use keys".into()) };
    let home = dirs::home_dir().ok_or("Your home folder wasn't found")?;
    keys::prepare(key, *legacy, &home.join(".ssh"))
}

#[tauri::command(async)]
fn key_works(target: Target) -> Result<bool, String> {
    keys::works(&target)
}

#[tauri::command(async)]
fn show_path(app: AppHandle, path: PathBuf) -> Result<(), String> {
    let ok = path.is_dir() || path.extension().is_some_and(|e| e == "log" || e == "json" || e == "xlsx");
    if !ok {
        return Err(format!("{} doesn't exist yet", path.display()));
    }
    app.opener().open_path(path.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn open_link(app: AppHandle, url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("Only web links can be opened".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn clip_read(app: AppHandle) -> String {
    app.clipboard().read_text().unwrap_or_default()
}

#[tauri::command(async)]
fn clip_write(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}

pub fn mcp() {
    dev::mcp();
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(App::default())
        .invoke_handler(tauri::generate_handler![
            get_state, save_settings, save_hosts, serial_ports, open_session, write_session, ack_session,
            resize_session, set_baud, quiet_session, note_session, dev_start, dev_stop, dev_reply, close_session, save_file, save_book, load_checkouts, save_checkout, delete_checkout, load_notes, save_notes, open_file, pick_folder, fetch_settings,
            host_logs, prepare_key, key_works, show_path, open_link, clip_read, clip_write
        ])
        .build(tauri::generate_context!())
        .expect("could not start the window")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // Ends every session, so that each log gets its last lines.
                use tauri::Manager;
                app.state::<App>().sessions.lock().unwrap().clear();
                *app.state::<App>().link.lock().unwrap() = None;
            }
        });
}
