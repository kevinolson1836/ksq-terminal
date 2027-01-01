//! Logging in with a key instead of a password: finds or makes a key, and puts its public half on a host.
//! The system's own ssh asks for the password in a tab, so the app never sees it.

use crate::session::{clean_env, expand, on_path, ssh_args, Target};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

#[derive(Serialize, Debug)]
pub struct Key {
    /// The private half, which stays on this computer.
    pub path: PathBuf,
    pub made: bool,
    /// Has a passphrase, so ssh asks for that unless an agent holds the key.
    pub locked: bool,
}

fn tool(name: &str) -> Result<Command, String> {
    let exe = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
    if !on_path(&exe) {
        return Err(format!("The {name} command isn't installed on this computer. It comes with the OpenSSH client."));
    }
    let mut c = Command::new(exe);
    clean_env(|v| { c.env_remove(v); });
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // no console window
    }
    c.stdin(Stdio::null());
    Ok(c)
}

fn run(mut c: Command) -> Result<Output, String> {
    c.output().map_err(|e| e.to_string())
}

fn public_path(key: &Path) -> PathBuf {
    let mut p = key.as_os_str().to_owned();
    p.push(".pub");
    p.into()
}

/// The key to use for a host: its own, or else the usual one in `dir`. Makes it if there is none.
pub fn prepare(key: &str, legacy: bool, dir: &Path) -> Result<Key, String> {
    let path = if !key.is_empty() {
        expand(key)
    } else {
        // Old devices know only RSA.
        let names: &[&str] = if legacy { &["id_rsa"] } else { &["id_ed25519", "id_ecdsa", "id_rsa"] };
        names.iter().map(|n| dir.join(n)).find(|p| p.is_file()).unwrap_or_else(|| dir.join(names[0]))
    };
    let made = !path.exists();
    if made {
        if let Some(d) = path.parent() {
            std::fs::create_dir_all(d).map_err(|e| format!("Could not make {}: {e}", d.display()))?;
            #[cfg(unix)]
            if d == dir {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(d, std::fs::Permissions::from_mode(0o700));
            }
        }
        let mut c = tool("ssh-keygen")?;
        c.args(if legacy { &["-q", "-t", "rsa", "-b", "4096"][..] } else { &["-q", "-t", "ed25519"][..] }).args(["-N", "", "-f"]).arg(&path);
        let out = run(c)?;
        if !out.status.success() {
            return Err(format!("Could not make a key: {}", String::from_utf8_lossy(&out.stderr).trim()));
        }
    }
    let mut c = tool("ssh-keygen")?;
    c.args(["-y", "-P", "", "-f"]).arg(&path);
    let locked = !run(c)?.status.success();
    public(&path)?;
    Ok(Key { path, made, locked })
}

/// The public half as "type base64", checked, since it becomes part of a command on the host.
fn public(key: &Path) -> Result<String, String> {
    let text = match std::fs::read_to_string(public_path(key)) {
        Ok(t) => t,
        Err(_) => {
            let mut c = tool("ssh-keygen")?;
            c.args(["-y", "-P", "", "-f"]).arg(key);
            let out = run(c)?;
            if !out.status.success() {
                return Err(format!("{} isn't a key that can be read, or its .pub file is missing.", key.display()));
            }
            String::from_utf8_lossy(&out.stdout).into_owned()
        }
    };
    let mut w = text.split_whitespace();
    match (w.next(), w.next()) {
        (Some(kind), Some(data))
            if kind.chars().all(|c| c.is_ascii_alphanumeric() || "-@.".contains(c)) && data.chars().all(|c| c.is_ascii_alphanumeric() || "+/=".contains(c)) =>
        {
            Ok(format!("{kind} {data}"))
        }
        _ => Err(format!("{} isn't a public key.", public_path(key).display())),
    }
}

/// What the host runs: adds the key once, and sets the permissions that sshd insists on.
pub fn install_command(key: &Path) -> Result<String, String> {
    let key = public(key)?;
    let data = key.split(' ').nth(1).unwrap_or_default();
    // Inside sh, since the login shell may be fish or csh. So there can be no single quotes in here.
    Ok(format!(
        "exec sh -c 'umask 077; cd && mkdir -p .ssh && touch .ssh/authorized_keys || exit 1; f=.ssh/authorized_keys; \
         if grep -qF \"{data}\" $f; then echo \"The key was already there.\"; else \
         if [ -n \"$(tail -c 1 $f)\" ]; then echo >> $f; fi; echo \"{key} ksq-terminal\" >> $f || exit 1; echo \"Key added.\"; fi; \
         chmod 700 .ssh && chmod 600 $f || exit 1; \
         if command -v restorecon >/dev/null 2>&1; then restorecon -F .ssh $f >/dev/null 2>&1; fi; exit 0'"
    ))
}

/// Whether the host lets this computer in without asking anything.
pub fn works(t: &Target) -> Result<bool, String> {
    let mut c = tool("ssh")?;
    // A connection that is already open would let anyone in, so it isn't shared here.
    for o in ["BatchMode=yes", "PreferredAuthentications=publickey", "ConnectTimeout=10", "ControlPath=none"] {
        c.args(["-o", o]);
    }
    c.args(ssh_args(t)?).arg("exit 0").stdout(Stdio::null()).stderr(Stdio::null());
    let mut child = c.spawn().map_err(|e| e.to_string())?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(s)) => return Ok(s.code().is_some_and(|c| c != 255)),
            Ok(None) if start.elapsed() < Duration::from_secs(20) => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Ok(false);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_a_key_once_and_finds_it_again() {
        let d = tempfile::tempdir().unwrap();
        let ssh = d.path().join(".ssh");
        let k = prepare("", false, &ssh).unwrap();
        assert!(k.made && !k.locked && k.path.ends_with("id_ed25519"), "{k:?}");
        let before = std::fs::read(&k.path).unwrap();
        assert!(!prepare("", false, &ssh).unwrap().made);
        assert_eq!(before, std::fs::read(&k.path).unwrap());
        // Without the .pub file it is worked out from the private half.
        let with = public(&k.path).unwrap();
        std::fs::remove_file(public_path(&k.path)).unwrap();
        assert_eq!(public(&k.path).unwrap(), with);
        std::fs::write(public_path(&k.path), "ssh-ed25519 AAAA'$(reboot)'").unwrap();
        assert!(install_command(&k.path).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn adds_the_key_once_and_keeps_others() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let k = prepare("", false, &d.path().join("mine")).unwrap();
        let home = d.path().join("home");
        std::fs::create_dir_all(home.join(".ssh")).unwrap();
        let file = home.join(".ssh/authorized_keys");
        std::fs::write(&file, "ssh-rsa OTHER someone").unwrap(); // no line break at the end
        for _ in 0..2 {
            let s = Command::new("sh").arg("-c").arg(install_command(&k.path).unwrap()).env("HOME", &home).status().unwrap();
            assert!(s.success());
        }
        let text = std::fs::read_to_string(&file).unwrap();
        assert_eq!(text, format!("ssh-rsa OTHER someone\n{} ksq-terminal\n", public(&k.path).unwrap()));
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    }
}
