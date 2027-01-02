# K-Square Terminal

A terminal for local shells, SSH hosts, telnet and serial devices, with tools for Siemens PXC field panels, on Windows, macOS and Linux. The name is a placeholder.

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
| Ctrl+N | Add a host by typing one line: `nas admin@10.0.0.5 #Home` `boiler COM4 9600 #School` or `AHU panel telnet 10.0.0.9 #School` |
| Ctrl+Shift+P | Find a host or command, or connect to an address without saving it |
| Double-click a host | Connect. One click picks it, and right-click has edit, logs and more |
| Ctrl+Shift+S | Split: show another terminal side by side, up to four, each with its own bar and x. Ctrl+Shift+X takes one out |
| Ctrl+W | Close the tab (twice for a live remote session). The x on the tab closes at once |
| Ctrl+Left, Ctrl+Right | Change tab |
| Ctrl+C, Ctrl+V | Copy a selection (or interrupt), paste |
| Ctrl+Shift+E | Panel tools: overrides, live watch and checkout |
| Ctrl+Shift+U | Find the serial speed |
| Ctrl+Shift+L | Send a real Ctrl+L, which clears the screen in most shells |

All of them can be changed in Settings.

## Passwordless SSH

**Set up passwordless login**, in a host's settings or its right-click menu, makes an ed25519 key in `~/.ssh` if you don't have one (RSA for old devices). It then copies the public half to the host's `authorized_keys`, and checks that it works. ssh asks for the password once in a tab, and the app never stores it. This works on hosts with a Unix shell, so most switches and Windows servers need their own steps.

A new key has no passphrase, so anyone who can use your account on this computer can use it too.

## Logs of one host

Right-click a host and choose **Logs** for its last 10. From there, show all of them or only those between two dates. They are found by the host's name, and by its address for SSH and telnet.

## Field panels

Open them with **Panel tools** at the top right, or Ctrl+Shift+E. They work the same over serial and telnet, with the menus of the APOGEE BACnet firmware (manual 125-3020, checked against what a PXC with 3.2.4 prints).

**The app never types to a panel by itself.** Everything here comes from reading what the panel prints, and only your own keys and pastes are sent. (Telnet itself exchanges a few control bytes when it connects.)

- **Overrides** lists each point that you command, until you release it. Logging off with `B`, closing the tab or quitting asks first. It knows only what was commanded in that tab, and says so when the panel logs you off by itself.
- **Watch** shows the panel's own point monitor with trends. Point at a graph to see the value and time at that spot. Type `P`, `M`, `S` to start it, and `P`, `M`, `A` to add a point to it.
- **Checkout** works down a list of points and records pass or fail with the newest value that the panel printed. Keep the point monitor running, or log each point yourself. It is saved as you go, and opens again when you log on to a panel with the same instance number. Right-click a point to edit, reset or delete it, or to add points below it. Ctrl+click and Shift+click select several. **Save as Excel** makes a file like `Checkout_MOD220-55_13778_2027-01-01.xlsx`.
- **Panel** lists the reports to print, such as `S`, `H`, `F`, `D`, and keeps them as you do. They fill in the name, IP, MAC, firmware and FLN settings, and get their own page in the Excel file. A point definition report (`P`, `D`, `D`, `N`) adds the type and address of each point to the checkout.
- **Notes** keeps short notes in `notes.json`. They show in every session, with those written at this panel first.
- **Pasting** at a menu is held back, since every letter there is a command. At a question it works as usual.
- **Find speed** goes to the next common speed each time you press Enter, and stops once the answer is readable.
- Status and priority codes are colored by their own rules, under Settings > Color rules > Field panels.

`node tests/fakepanel.ts 2323` starts a pretend panel to try it on, at `telnet 127.0.0.1:2323` with the password `panel`.

## Claude Code (for testing)

Off by default, under Settings > Developer. When on, [Claude Code](https://code.claude.com/docs) can use the tabs that you switch on, by right-clicking a tab or in the Claude area under the terminal. It can read any of those, and type in the serial and telnet ones. This is the one exception to the rule that the app never types to a panel.

Each thing it reads or types is listed in the Claude area with its reason, and noted in the session's log. **Stop Claude** takes every tab away, even halfway through a text. Claude Code also asks before each step, unless you tell it not to. What it reads is sent to Anthropic.

The link works as in an editor: Claude Code starts `ksq --mcp`, which reaches the running app over a local socket with a secret that is new at every start.

## Files

| | Windows | macOS | Linux |
|---|---|---|---|
| Settings and hosts | `%APPDATA%\ksq-terminal` | `~/Library/Application Support/ksq-terminal` | `~/.config/ksq-terminal` |
| Logs | `%USERPROFILE%\TerminalLogs` | `~/TerminalLogs` | `~/TerminalLogs` |

`settings.json` holds no addresses and can be public. `hosts.json` lists your networks, so keep it private, along with `notes.json` and the files in `checkouts`. Neither holds passwords: SSH runs through the system's own `ssh`, with your keys and agent.

Logs keep the output and what you type. In local and SSH sessions, typing at a password prompt is left out. That works by recognizing the prompt, so an unusual one can slip through, and passwords typed inside a command are logged. Full-screen programs such as vim are not logged. In serial and telnet sessions passwords are logged, unless you switch that off in Settings.

## Build

Needs Node 22, Rust, and [Tauri's system packages](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci
npx tauri dev      # run it
npx tauri build    # make an installer
npm test && (cd src-tauri && cargo test)
```

To publish, make a release on GitHub with a new tag such as `v0.1.0`, or push the tag. GitHub builds all three systems and adds the files that the install command downloads.

## License

Copyright (C) 2027 Kevin Olson

K-Square Terminal is free software under the [GNU General Public License, version 3](LICENSE). You can use, change and share it. If you distribute it, changed or not, you have to offer the source code under the same license. It comes with no warranty.
