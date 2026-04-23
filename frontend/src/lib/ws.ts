import type { WsEnvelope } from '../types/index';

type Handler = (envelope: WsEnvelope) => void;

export class WsClient {
  private socket: WebSocket | null = null;

  private handlers = new Set<Handler>();
  private pending: string[] = [];

  connect(sessionToken: string): void {
    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const host = window.location.host;
    const encodedToken = encodeURIComponent(sessionToken);
    this.socket = new WebSocket(`${protocol}://${host}/ws?token=${encodedToken}`);
    this.pending = [];

    this.socket.onopen = () => {
      if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
        return;
      }
      for (const msg of this.pending) {
        this.socket.send(msg);
      }
      this.pending = [];
    };

    this.socket.onmessage = (event) => {
      let envelope: WsEnvelope;
      try {
        envelope = JSON.parse(event.data as string) as WsEnvelope;
      } catch {
        return;
      }
      for (const handler of this.handlers) {
        handler(envelope);
      }
    };

    this.socket.onerror = () => {
      console.error('ws error');
    };

    this.socket.onclose = () => {
      this.socket = null;
    };
  }

  send(type: string, payload: unknown, requestId?: string): void {
    const data = JSON.stringify({ type, payload, requestId });
    if (!this.socket) {
      return;
    }
    if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(data);
      return;
    }
    if (this.socket.readyState === WebSocket.CONNECTING) {
      this.pending.push(data);
    }
  }

  onMessage(handler: Handler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  close(): void {
    this.socket?.close();
  }
}
