/**
 * ptyClient.ts — one websocket per terminal pane.
 *
 * The server owns the pty; this is a viewport onto it. That inversion is what
 * makes reconnect trivial: the client never holds state worth preserving, so a
 * dropped socket is a reconnect-and-replay, not a lost session. On reattach the
 * server replays its ring buffer and the pane redraws exactly where it was.
 *
 * Reconnection backs off 400ms → 5s. It never gives up while the pane is mounted,
 * because the process on the other end has not gone anywhere.
 */

import type { PaneSummary, ProfileStatus } from './api';

export type PaneKind = string;

export interface AttachRequest {
  pane: string;
  project: string;
  kind: PaneKind;
  cols: number;
  rows: number;
  /** false = attach-only; the socket will report NO_PANE rather than start one. */
  spawn: boolean;
}

export interface PtyEvents {
  onHello?: (msg: {
    cap: number;
    live: number;
    ok: boolean;
    error: string | null;
    panes: PaneSummary[];
    profiles?: ProfileStatus[];
  }) => void;
  onPanes?: (panes: PaneSummary[], cap: number, live: number) => void;
  onAttached?: (pane: PaneSummary, replay: boolean) => void;
  onData?: (data: string) => void;
  onExit?: (code: number | null, signal: number | null) => void;
  onError?: (message: string, code?: string) => void;
  onStatus?: (status: 'connecting' | 'open' | 'closed') => void;
}

function socketUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/api/pty`;
}

export class PtySocket {
  private ws: WebSocket | null = null;
  private queue: string[] = [];
  private retry = 0;
  private timer: number | null = null;
  private closedByUs = false;
  private pending: AttachRequest | null = null;

  constructor(private readonly events: PtyEvents) {}

  connect() {
    this.closedByUs = false;
    this.open();
  }

  private open() {
    this.events.onStatus?.('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(socketUrl());
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      this.retry = 0;
      this.events.onStatus?.('open');
      // Re-issue the attach first so replayed scrollback precedes queued input.
      if (this.pending) ws.send(JSON.stringify({ t: 'attach', ...this.pending }));
      for (const frame of this.queue.splice(0)) ws.send(frame);
    };

    ws.onmessage = (event) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      switch (msg.t) {
        case 'hello':
          this.events.onHello?.(msg as never);
          this.events.onPanes?.((msg.panes as PaneSummary[]) ?? [], Number(msg.cap ?? 4), Number(msg.live ?? 0));
          break;
        case 'panes':
          this.events.onPanes?.((msg.panes as PaneSummary[]) ?? [], Number(msg.cap ?? 4), Number(msg.live ?? 0));
          break;
        case 'attached':
          this.events.onAttached?.(msg.pane as PaneSummary, msg.replay === true);
          break;
        case 'd':
          this.events.onData?.(String(msg.d ?? ''));
          break;
        case 'exit':
          this.events.onExit?.(
            typeof msg.code === 'number' ? msg.code : null,
            typeof msg.signal === 'number' ? msg.signal : null,
          );
          break;
        case 'err':
          this.events.onError?.(String(msg.m ?? 'error'), msg.code as string | undefined);
          break;
        default:
          break;
      }
    };

    ws.onclose = () => {
      this.events.onStatus?.('closed');
      this.ws = null;
      if (!this.closedByUs) this.scheduleReconnect();
    };

    ws.onerror = () => {
      /* onclose always follows; reconnect is handled there */
    };
  }

  private scheduleReconnect() {
    if (this.closedByUs || this.timer !== null) return;
    const delay = Math.min(5000, 400 * 2 ** this.retry);
    this.retry += 1;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.open();
    }, delay);
  }

  private send(frame: object) {
    const text = JSON.stringify(frame);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(text);
    else if (this.queue.length < 200) this.queue.push(text);
  }

  /** Remembered across reconnects — that is the whole point of reattachment. */
  attach(req: AttachRequest) {
    this.pending = req;
    this.send({ t: 'attach', ...req });
  }

  /** Attach without spawning: the reattach path after a reload. */
  reattach(pane: string, cols: number, rows: number) {
    if (this.pending) this.pending = { ...this.pending, spawn: false, cols, rows };
    this.send({ t: 'attach', pane, cols, rows, spawn: false });
  }

  input(data: string) {
    this.send({ t: 'input', d: data });
  }

  resize(cols: number, rows: number) {
    if (this.pending) this.pending = { ...this.pending, cols, rows };
    this.send({ t: 'resize', cols, rows });
  }

  kill(pane?: string) {
    this.send({ t: 'kill', pane });
  }

  dispose(pane?: string) {
    this.send({ t: 'dispose', pane });
    this.pending = null;
  }

  list() {
    this.send({ t: 'list' });
  }

  close() {
    this.closedByUs = true;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    // Closing the socket detaches on the server. The pty keeps running.
    this.ws?.close();
    this.ws = null;
  }
}
