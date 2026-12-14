// Syncplay client protocol over a WebSocket bridge.
// Port of syncplay/protocols.py (SyncClientProtocol + PingService), protocol version 1.7.x.
// Each WS text message is exactly one JSON line of the original TCP protocol.

export const CLIENT_VERSION = '1.7.6';

export interface SyncFile {
  name: string;
  duration: number;
  size: number | string;
}

export interface RemoteUser {
  username: string;
  room: string;
  file: SyncFile | null;
  isReady: boolean | null;
  controller: boolean;
  features?: Record<string, unknown>;
}

export interface ProtocolEvents {
  open(): void;
  hello(username: string, room: string, serverVersion: string, motd: string, features: Record<string, unknown>): void;
  /** Called with a global playstate that should be applied. messageAge is in seconds. */
  state(position: number, paused: boolean, doSeek: boolean, setBy: string | null, messageAge: number): void;
  /** Called right after a server State is processed to get our state for the reply. null = don't send playstate. */
  localState(): { position: number; paused: boolean } | null;
  userList(users: RemoteUser[]): void;
  userEvent(username: string, room: string | null, file: SyncFile | null, event: 'joined' | 'left' | null): void;
  room(name: string): void;
  ready(username: string, isReady: boolean | null, manuallyInitiated: boolean, setBy: string | null): void;
  chat(username: string, message: string): void;
  playlistChange(user: string | null, files: string[]): void;
  playlistIndex(user: string | null, index: number | null): void;
  error(message: string): void;
  close(reason: string): void;
}

const PING_MOVING_AVERAGE_WEIGHT = 0.85;
const now = () => Date.now() / 1000;

class PingService {
  private rtt = 0;
  private fd = 0;
  private avrRtt = 0;

  newTimestamp() {
    return now();
  }

  receiveMessage(timestamp: number | undefined, senderRtt: number) {
    if (!timestamp) return;
    this.rtt = now() - timestamp;
    if (this.rtt < 0 || senderRtt < 0) return;
    if (!this.avrRtt) this.avrRtt = this.rtt;
    this.avrRtt = this.avrRtt * PING_MOVING_AVERAGE_WEIGHT + this.rtt * (1 - PING_MOVING_AVERAGE_WEIGHT);
    if (senderRtt < this.rtt) this.fd = this.avrRtt / 2 + (this.rtt - senderRtt);
    else this.fd = this.avrRtt / 2;
  }

  getLastForwardDelay() {
    return this.fd;
  }

  getRtt() {
    return this.rtt;
  }
}

type Handlers = Partial<ProtocolEvents>;

export class SyncplayProtocol {
  private ws: WebSocket | null = null;
  private ping = new PingService();
  private clientIgnoringOnTheFly = 0;
  private serverIgnoringOnTheFly = 0;
  logged = false;
  serverFeatures: Record<string, unknown> = {};
  lastServerMessage = 0;

  constructor(private handlers: Handlers) {}

  get rtt() {
    return this.ping.getRtt();
  }

  connect(url: string, username: string, room: string, passwordMd5: string | null) {
    this.close();
    this.logged = false;
    this.clientIgnoringOnTheFly = 0;
    this.serverIgnoringOnTheFly = 0;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.handlers.open?.();
      // TLS is between the bridge and nobody: browser<->bridge is already wss. We never send startTLS.
      const hello: Record<string, unknown> = {
        username,
        room: { name: room },
        version: '1.2.255', // so newer clients work on 1.2.X server (same as the desktop client)
        realversion: CLIENT_VERSION,
        features: {
          sharedPlaylists: false,
          chat: true,
          uiMode: 'GUI',
          featureList: true,
          readiness: true,
          managedRooms: true,
          persistentRooms: true,
          setOthersReadiness: false,
        },
      };
      if (passwordMd5) hello.password = passwordMd5;
      this.send({ Hello: hello });
    };
    ws.onmessage = (ev) => {
      this.lastServerMessage = now();
      let msg: Record<string, any>;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        this.handlers.error?.('Сервер прислал не-JSON: ' + String(ev.data).slice(0, 200));
        return;
      }
      for (const [cmd, body] of Object.entries(msg)) {
        try {
          this.dispatch(cmd, body);
        } catch (e) {
          console.error('protocol handler error', cmd, body, e);
        }
      }
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      const wasLogged = this.logged;
      this.ws = null;
      this.logged = false;
      let reason = ev.reason || `соединение закрыто (${ev.code})`;
      if (/ECONNREFUSED|tcp closed|tcp error/.test(reason) && !wasLogged) reason = 'Syncplay-сервер выключен';
      else if (ev.code === 1006) reason = wasLogged ? 'связь с сервером потеряна' : 'веб-доступ выключен или сервер недоступен';
      this.handlers.close?.(reason);
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  close() {
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {}
    }
    this.logged = false;
  }

  get connected() {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  private send(obj: unknown) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  private dispatch(cmd: string, body: any) {
    switch (cmd) {
      case 'Hello':
        return this.handleHello(body);
      case 'Set':
        return this.handleSet(body);
      case 'List':
        return this.handleList(body);
      case 'State':
        return this.handleState(body);
      case 'Chat':
        return this.handlers.chat?.(body.username, body.message);
      case 'Error':
        this.handlers.error?.(body?.message ?? String(body));
        return;
      case 'TLS':
        return; // we never ask for TLS
      default:
        console.warn('unknown syncplay command', cmd, body);
    }
  }

  private handleHello(hello: any) {
    const username = hello.username;
    const room = hello.room?.name;
    const version = hello.realversion ?? hello.version;
    if (!username || !room || !version) {
      this.handlers.error?.('Неверный Hello от сервера');
      this.close();
      return;
    }
    this.logged = true;
    this.serverFeatures = hello.features ?? {};
    this.handlers.hello?.(username, room, version, hello.motd ?? '', this.serverFeatures);
  }

  private handleSet(settings: Record<string, any>) {
    for (const [command, values] of Object.entries(settings)) {
      switch (command) {
        case 'room':
          if (values?.name) this.handlers.room?.(values.name);
          break;
        case 'user':
          for (const [username, s] of Object.entries<any>(values)) {
            const room = s.room?.name ?? null;
            const file = s.file && Object.keys(s.file).length ? (s.file as SyncFile) : null;
            let event: 'joined' | 'left' | null = null;
            if (s.event) {
              if ('joined' in s.event) event = 'joined';
              else if ('left' in s.event) event = 'left';
            }
            this.handlers.userEvent?.(username, room, file, event);
          }
          break;
        case 'ready':
          this.handlers.ready?.(values.username, values.isReady ?? null, values.manuallyInitiated ?? true, values.setBy ?? null);
          break;
        case 'playlistChange':
          this.handlers.playlistChange?.(values.user ?? null, values.files ?? []);
          break;
        case 'playlistIndex':
          this.handlers.playlistIndex?.(values.user ?? null, values.index ?? null);
          break;
        case 'controllerAuth':
        case 'newControlledRoom':
        case 'features':
          break;
      }
    }
  }

  private handleList(list: Record<string, Record<string, any>>) {
    const users: RemoteUser[] = [];
    for (const [room, members] of Object.entries(list)) {
      for (const [username, u] of Object.entries(members)) {
        if (!username.trim()) continue; // dummy users for empty persistent rooms
        users.push({
          username,
          room,
          file: u.file && Object.keys(u.file).length ? u.file : null,
          isReady: u.isReady ?? null,
          controller: !!u.controller,
          features: u.features,
        });
      }
    }
    this.handlers.userList?.(users);
  }

  private handleState(state: any) {
    let position: number | null = null;
    let paused: boolean | null = null;
    let doSeek = false;
    let setBy: string | null = null;
    let messageAge = 0;
    let latencyCalculation: number | undefined;

    if (state.ignoringOnTheFly) {
      const ignore = state.ignoringOnTheFly;
      if ('server' in ignore) {
        this.serverIgnoringOnTheFly = ignore.server;
        this.clientIgnoringOnTheFly = 0;
      } else if ('client' in ignore) {
        if (ignore.client === this.clientIgnoringOnTheFly) this.clientIgnoringOnTheFly = 0;
      }
    }
    if (state.playstate) {
      position = state.playstate.position ?? 0;
      paused = state.playstate.paused ?? null;
      doSeek = !!state.playstate.doSeek;
      setBy = state.playstate.setBy ?? null;
    }
    if (state.ping) {
      latencyCalculation = state.ping.latencyCalculation;
      if ('clientLatencyCalculation' in state.ping) {
        this.ping.receiveMessage(state.ping.clientLatencyCalculation, state.ping.serverRtt ?? 0);
      }
      messageAge = this.ping.getLastForwardDelay();
    }
    if (position !== null && paused !== null && !this.clientIgnoringOnTheFly) {
      this.handlers.state?.(position, paused, doSeek, setBy, messageAge);
    }
    const local = this.handlers.localState?.() ?? null;
    this.sendState(local?.position ?? null, local?.paused ?? null, false, latencyCalculation, false);
  }

  /** stateChange=true for changes initiated by the local user (pause/unpause/seek). */
  sendState(position: number | null, paused: boolean | null, doSeek: boolean, latencyCalculation?: number, stateChange = false) {
    if (!this.logged) return;
    const state: Record<string, any> = {};
    const positionAndPausedIsSet = position !== null && paused !== null;
    const clientIgnoreIsNotSet = this.clientIgnoringOnTheFly === 0 || this.serverIgnoringOnTheFly !== 0;
    if (clientIgnoreIsNotSet && positionAndPausedIsSet) {
      state.playstate = { position, paused };
      if (doSeek) state.playstate.doSeek = doSeek;
    }
    state.ping = {} as Record<string, number>;
    if (latencyCalculation) state.ping.latencyCalculation = latencyCalculation;
    state.ping.clientLatencyCalculation = this.ping.newTimestamp();
    state.ping.clientRtt = this.ping.getRtt();
    if (stateChange) this.clientIgnoringOnTheFly += 1;
    if (this.serverIgnoringOnTheFly || this.clientIgnoringOnTheFly) {
      state.ignoringOnTheFly = {};
      if (this.serverIgnoringOnTheFly) {
        state.ignoringOnTheFly.server = this.serverIgnoringOnTheFly;
        this.serverIgnoringOnTheFly = 0;
      }
      if (this.clientIgnoringOnTheFly) state.ignoringOnTheFly.client = this.clientIgnoringOnTheFly;
    }
    this.send({ State: state });
  }

  setFile(file: SyncFile) {
    this.send({ Set: { file } });
    this.requestList();
  }

  requestList() {
    this.send({ List: null });
  }

  setRoom(name: string) {
    this.send({ Set: { room: { name } } });
  }

  setReady(isReady: boolean, manuallyInitiated = true) {
    this.send({ Set: { ready: { isReady, manuallyInitiated } } });
  }

  sendChat(message: string) {
    this.send({ Chat: message });
  }
}
