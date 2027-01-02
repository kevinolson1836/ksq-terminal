#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Claude Code starts the app this way for the developer link. No window opens.
    if std::env::args().nth(1).as_deref() == Some("--mcp") {
        return ksq_lib::mcp();
    }
    ksq_lib::run()
}
