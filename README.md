# K-Square Terminal

A terminal for local shells, SSH hosts and serial devices, on Windows, macOS and Linux. The name is a placeholder.

## Install or update

Windows, in PowerShell:

```powershell
irm https://www.kevinolson.org/install | iex
```

macOS and Linux:

```sh
curl -fsSL https://www.kevinolson.org/install | sh
```

Running it again updates the app and fetches the newest shared settings. Your hosts, logs, shell and log folder stay as they are.

## Shortcuts

| Keys | Action |
|---|---|
| Ctrl+L | Local terminal |
| Ctrl+S | Serial: connects right away if one port is plugged in, at 115200 unless you change it |
| Ctrl+N | Add a host by typing one line: `nas admin@10.0.0.5 #Home` or `boiler COM4 9600 #School` |
| Ctrl+Shift+P | Find a host or command, or connect to an address without saving it |
| Ctrl+W | Close the tab (twice for a live SSH or serial session) |
| Ctrl+Left, Ctrl+Right | Change tab |
| Ctrl+C, Ctrl+V | Copy a selection (or interrupt), paste |
| Ctrl+Shift+L | Send a real Ctrl+L, which clears the screen in most shells |

All of them can be changed in Settings.

## Files

| | Windows | macOS | Linux |
|---|---|---|---|
| Settings and hosts | `%APPDATA%\ksq-terminal` | `~/Library/Application Support/ksq-terminal` | `~/.config/ksq-terminal` |
| Logs | `%USERPROFILE%\TerminalLogs` | `~/TerminalLogs` | `~/TerminalLogs` |

`settings.json` holds no addresses and can be public. `hosts.json` lists your networks, so keep it private. Neither holds passwords: SSH runs through the system's own `ssh`, with your keys and agent.

Logs keep the output and what you type. Typing at a password prompt is left out. That works by recognizing the prompt, so an unusual one can slip through, and passwords typed inside a command are logged. Full-screen programs such as vim are not logged.

## Build

Needs Node 22, Rust, and [Tauri's system packages](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci
npx tauri dev      # run it
npx tauri build    # make an installer
npm test && (cd src-tauri && cargo test)
```

To publish, make a release on GitHub with a new tag such as `v0.1.0`, or push the tag. GitHub builds all three systems and adds the files that the install command downloads.
