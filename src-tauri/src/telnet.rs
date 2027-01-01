//! Just enough telnet (RFC 854) for field panels, switches and serial servers.

const IAC: u8 = 255;
const DONT: u8 = 254;
const DO: u8 = 253;
const WONT: u8 = 252;
const WILL: u8 = 251;
const SB: u8 = 250;
const SE: u8 = 240;
const ECHO: u8 = 1;
const SGA: u8 = 3;
const TTYPE: u8 = 24;
const NAWS: u8 = 31;

#[derive(Default, Clone, Copy)]
enum State {
    #[default]
    Data,
    Cr,
    Iac,
    Option(u8),
    Sub,
    SubIac,
}

/// Separates the other side's text from telnet's own commands, and answers those.
#[derive(Default)]
pub struct Telnet {
    state: State,
    sub: Vec<u8>,
    /// Options switched on here and there. Only a change is answered, or both sides could go on forever.
    ours: Vec<u8>,
    theirs: Vec<u8>,
    size: (u16, u16),
}

impl Telnet {
    pub fn new(cols: u16, rows: u16) -> Self {
        Telnet { size: (cols, rows), ..Default::default() }
    }

    /// Returns the text to show and the bytes to send back.
    pub fn read(&mut self, bytes: &[u8]) -> (Vec<u8>, Vec<u8>) {
        let mut text = Vec::with_capacity(bytes.len());
        let mut reply = Vec::new();
        for &b in bytes {
            self.state = match self.state {
                State::Data | State::Cr if b == IAC => State::Iac,
                State::Cr if b == 0 => State::Data, // CR NUL is a plain CR
                State::Data | State::Cr => {
                    text.push(b);
                    if b == b'\r' { State::Cr } else { State::Data }
                }
                State::Iac => match b {
                    IAC => {
                        text.push(IAC);
                        State::Data
                    }
                    DO | DONT | WILL | WONT => State::Option(b),
                    SB => {
                        self.sub.clear();
                        State::Sub
                    }
                    _ => State::Data,
                },
                State::Option(verb) => {
                    self.option(verb, b, &mut reply);
                    State::Data
                }
                State::Sub if b == IAC => State::SubIac,
                State::Sub => {
                    if self.sub.len() < 256 {
                        self.sub.push(b);
                    }
                    State::Sub
                }
                State::SubIac if b == SE => {
                    if self.sub == [TTYPE, 1] {
                        reply.extend([IAC, SB, TTYPE, 0]);
                        reply.extend(b"XTERM");
                        reply.extend([IAC, SE]);
                    }
                    State::Data
                }
                State::SubIac => State::Sub,
            };
        }
        (text, reply)
    }

    fn option(&mut self, verb: u8, opt: u8, reply: &mut Vec<u8>) {
        let (list, known, yes, no) = match verb {
            WILL | WONT => (&mut self.theirs, matches!(opt, ECHO | SGA), DO, DONT),
            _ => (&mut self.ours, matches!(opt, SGA | TTYPE | NAWS), WILL, WONT),
        };
        let on = list.contains(&opt);
        match verb {
            WILL | DO if !known => reply.extend([IAC, no, opt]),
            WILL | DO if !on => {
                list.push(opt);
                reply.extend([IAC, yes, opt]);
                if verb == DO && opt == NAWS {
                    reply.extend(self.naws());
                }
            }
            WONT | DONT if on => {
                list.retain(|o| *o != opt);
                reply.extend([IAC, no, opt]);
            }
            _ => {}
        }
    }

    fn naws(&self) -> Vec<u8> {
        let mut v = vec![IAC, SB, NAWS];
        for b in [self.size.0.to_be_bytes(), self.size.1.to_be_bytes()].concat() {
            v.push(b);
            if b == IAC {
                v.push(IAC);
            }
        }
        v.extend([IAC, SE]);
        v
    }

    /// What to send after the window changes size, if the other side asked to know.
    pub fn resize(&mut self, cols: u16, rows: u16) -> Option<Vec<u8>> {
        self.size = (cols, rows);
        self.ours.contains(&NAWS).then(|| self.naws())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_once_and_keeps_text_apart() {
        let mut t = Telnet::new(80, 24);
        let (text, reply) = t.read(&[IAC, WILL, ECHO, b'H', b'i', IAC, DO, 39, b'\r', 0, b'x', IAC, IAC]);
        assert_eq!(text, [b'H', b'i', b'\r', b'x', 255]);
        assert_eq!(reply, [IAC, DO, ECHO, IAC, WONT, 39]);
        assert!(t.read(&[IAC, WILL, ECHO]).1.is_empty());
        assert_eq!(t.read(&[IAC, WONT, ECHO]).1, [IAC, DONT, ECHO]);
        assert!(t.read(&[IAC, WONT, ECHO]).1.is_empty());
    }

    #[test]
    fn commands_can_be_split_anywhere() {
        let mut t = Telnet::new(255, 24);
        assert!(t.resize(255, 24).is_none());
        let mut all = (vec![], vec![]);
        for b in [b'a', IAC, DO, TTYPE, IAC, SB, TTYPE, 1, IAC, SE, b'b', IAC, DO, NAWS] {
            let (x, y) = t.read(&[b]);
            all.0.extend(x);
            all.1.extend(y);
        }
        assert_eq!(all.0, b"ab");
        let mut want = vec![IAC, WILL, TTYPE, IAC, SB, TTYPE, 0];
        want.extend(b"XTERM");
        want.extend([IAC, SE, IAC, WILL, NAWS, IAC, SB, NAWS, 0, 255, 255, 0, 24, IAC, SE]);
        assert_eq!(all.1, want);
        assert!(t.resize(100, 30).is_some());
    }
}
