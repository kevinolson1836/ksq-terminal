import type { Host } from './config';

/**
 * Reads one line into a host:  name  user@address:port  #group
 * or for serial:               name  COM4  9600  8N1  #group
 * or for telnet:               name  telnet 10.0.0.5  #group
 * Only the address or port is needed.
 */
export function parseQuick(text: string): Partial<Host> | null {
  let line = text.trim();
  let group = '';
  const hash = line.match(/(?:^|\s)#\s*(.*)$/);
  if (hash) {
    group = hash[1].trim();
    line = line.slice(0, hash.index).trim();
  }
  const words = line.split(/\s+/).filter(Boolean);
  // `ssh user@host` pasted from somewhere else
  if (words[0]?.toLowerCase() === 'ssh' && words.length > 1) words.shift();
  if (!words.length) return null;

  const telnet = words.findIndex((w) => /^telnet(:\/\/|$)/i.test(w));
  if (telnet >= 0 && (/:\/\//.test(words[telnet]) || telnet < words.length - 1)) {
    const word = words[telnet].replace(/^telnet(:\/\/)?/i, '').replace(/\/$/, '');
    const rest = [...(word ? [word] : []), ...words.slice(telnet + 1)];
    // `telnet 10.0.0.5 2001` is how the command itself takes a port
    const port = rest.length > 1 && /^\d{1,5}$/.test(rest[1]) ? rest[1] : '';
    const to = parseQuick(port ? `${rest[0]}:${port}` : rest[0]);
    if (!to?.host) return null;
    return { type: 'telnet', name: words.slice(0, telnet).join(' ') || to.host, group, host: to.host, ...(to.port && { port: to.port }) };
  }

  const serial = words.findIndex((w) => /^(com\d+|\/dev\/\S+)$/i.test(w));
  if (serial >= 0) {
    const rest = words.slice(serial + 1);
    const baud = rest.find((w) => /^\d{3,7}$/.test(w));
    const framing = rest.find((w) => /^[5-8][neo][12]$/i.test(w));
    const device = /^com/i.test(words[serial]) ? words[serial].toUpperCase() : words[serial];
    const name = words.slice(0, serial).join(' ') || device;
    return { type: 'serial', name, group, device, ...(baud && { baud: Number(baud) }), ...(framing && { framing: framing.toUpperCase() }) };
  }

  let at = words.findIndex((w) => w.includes('@'));
  if (at < 0) at = words.findIndex((w) => /^\[?[0-9a-f:]*:[0-9a-f:]+\]?(:\d+)?$/i.test(w) || /^[\w-]+(\.[\w-]+)+(:\d+)?$/.test(w) || /^[\w-]+:\d+$/.test(w));
  if (at < 0) at = words.length - 1;
  const cut = words[at].lastIndexOf('@');
  const user = cut >= 0 ? words[at].slice(0, cut) : '';
  let host = words[at].slice(cut + 1);
  let port: number | undefined;
  const v6 = host.match(/^\[(.+)\](?::(\d+))?$/);
  if (v6) {
    host = v6[1];
    if (v6[2]) port = Number(v6[2]);
  } else if (host.split(':').length === 2) {
    const [h, p] = host.split(':');
    host = h;
    if (/^\d+$/.test(p)) port = Number(p);
  }
  // `-p 2222` after the address
  const flag = words.indexOf('-p', at);
  if (flag > 0 && /^\d+$/.test(words[flag + 1] ?? '')) port = Number(words[flag + 1]);
  if (!host || (port !== undefined && (port < 1 || port > 65535))) return null;
  const name = words.slice(0, at).join(' ') || host;
  return { type: 'ssh', name, group, host, user, ...(port && { port }) };
}
