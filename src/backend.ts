import { Channel, invoke } from '@tauri-apps/api/core';

export interface State {
  settings: unknown; incoming: unknown; hosts: unknown; notices: string[]; platform: string;
  shells: [string, string][]; logDir: string; configDir: string; version: string;
}
export interface Port { name: string; label: string }
export type Target =
  | { type: 'claude' }
  | { type: 'local'; shell: string }
  | { type: 'ssh'; host: string; user?: string; port?: number; key?: string; jump?: string; legacy?: boolean; install?: string }
  | { type: 'serial'; port: string; baud: number; framing?: string; flow?: string; enter?: string; echo?: boolean }
  | { type: 'telnet'; host: string; port?: number; enter?: string; echo?: boolean };

/** Devices, as opposed to shells: these can be field panels. */
export const isDevice = (t: Target) => t.type === 'serial' || t.type === 'telnet';

export interface OpenRequest { name: string; target: Target; cols: number; rows: number; log: boolean; logDir: string; logPasswords: boolean }
export interface Opened { id: number; log: string | null; logError: string | null }

export function openSession(req: OpenRequest, data: (b: Uint8Array) => void, ended: (message: string) => void): Promise<Opened> {
  const onData = new Channel<ArrayBuffer | { ended: string }>();
  onData.onmessage = (m) => (m instanceof ArrayBuffer ? data(new Uint8Array(m)) : ended(m.ended));
  return invoke('open_session', { req, onData });
}

/** Sends typing one call at a time, so that keys can't arrive out of order. */
export class Sender {
  private waiting = '';
  private busy = false;
  constructor(private id: number, private logging: (on: boolean) => void) {}

  send(data: string) {
    this.waiting += data;
    if (!this.busy) void this.run();
  }

  private async run() {
    this.busy = true;
    while (this.waiting) {
      const data = this.waiting;
      this.waiting = '';
      try {
        this.logging(await invoke<boolean>('write_session', { id: this.id, data }));
      } catch {
        break;
      }
    }
    this.busy = false;
  }
}

export { invoke };
