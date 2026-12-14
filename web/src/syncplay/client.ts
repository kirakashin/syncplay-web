// Sync logic, ported from syncplay/client.py (SyncplayClient) with the desktop defaults.
// The desktop client polls the player and infers user actions; here user actions come
// directly from our UI (requestPause/requestSeek), everything else follows the original rules.

import { SyncplayProtocol, type RemoteUser, type SyncFile } from './protocol';
import { md5, sameDuration, sameFilename, sameFilesize, warmHashes } from './util';

export const CONFIG = {
  rewindThreshold: 4, // DEFAULT_REWIND_THRESHOLD
  slowdownThreshold: 1.5, // DEFAULT_SLOWDOWN_KICKIN_THRESHOLD
  slowdownResetThreshold: 0.1, // SLOWDOWN_RESET_THRESHOLD
  slowdownRate: 0.95, // SLOWDOWN_RATE
  syncOnPause: true, // SYNC_ON_PAUSE
  protocolTimeout: 12.5, // PROTOCOL_TIMEOUT
};

export interface PlayerLike {
  readonly hasFile: boolean;
  getPosition(): number;
  isPaused(): boolean;
  setPaused(paused: boolean): Promise<void>;
  seek(position: number): Promise<void>;
  setSpeed(rate: number): void;
}

export type Notice =
  | { kind: 'info' | 'error' | 'motd'; text: string }
  | { kind: 'chat'; user: string; text: string };

export interface ClientEvents {
  connection(state: 'connecting' | 'connected' | 'disconnected', detail?: string): void;
  users(users: RemoteUser[]): void;
  notice(n: Notice, osd?: boolean): void;
  room(name: string): void;
}

const now = () => performance.now() / 1000;

export class SyncClient {
  readonly proto: SyncplayProtocol;
  username = '';
  room = '';
  private wsUrl = '';
  private passwordMd5: string | null = null;
  private wantConnected = false;
  private reconnectTimer: number | null = null;
  private reconnectDelay = 1;
  private watchdog: number | null = null;
  private outageReported = false;
  private previousUsername = '';
  private ghostNames = new Set<string>();

  // global (room) state
  private globalPosition = 0;
  private globalPaused = true;
  private lastGlobalUpdate: number | null = null;
  private speedChanged = false;

  file: SyncFile | null = null;
  users = new Map<string, RemoteUser>();

  constructor(private player: PlayerLike, private ev: Partial<ClientEvents>) {
    this.proto = new SyncplayProtocol({
      open: () => {},
      hello: (username, room, version, motd) => {
        // after a rename the server drops our old connection a few seconds later; hide the old name right away
        if (this.previousUsername && this.previousUsername !== username) {
          const ghost = this.previousUsername;
          this.users.delete(ghost);
          this.ghostNames.add(ghost);
          setTimeout(() => this.ghostNames.delete(ghost), 15000);
        }
        this.previousUsername = username;
        this.username = username;
        this.room = room;
        this.reconnectDelay = 1;
        this.outageReported = false;
        this.ev.connection?.('connected', `Syncplay ${version}`);
        this.ev.room?.(room);
        if (motd) this.ev.notice?.({ kind: 'motd', text: motd });
        this.ev.notice?.({ kind: 'info', text: `Подключено к комнате «${room}» как ${username}` });
        if (this.file) this.proto.setFile(this.file);
        this.proto.setReady(false, false);
        this.proto.requestList();
      },
      state: (position, paused, doSeek, setBy, messageAge) => this.updateGlobalState(position, paused, doSeek, setBy, messageAge),
      localState: () => this.getLocalState(),
      userList: (list) => {
        this.users.clear();
        for (const u of list) if (!this.ghostNames.has(u.username)) this.users.set(u.username, u);
        this.emitUsers();
      },
      userEvent: (username, room, file, event) => this.onUserEvent(username, room, file, event),
      room: (name) => {
        this.room = name;
        this.ev.room?.(name);
      },
      ready: (username, isReady) => {
        const u = this.users.get(username);
        if (u) {
          u.isReady = isReady;
          this.emitUsers();
        }
      },
      chat: (user, text) => this.ev.notice?.({ kind: 'chat', user, text }, true),
      playlistChange: (user, files) => {
        if (user && files.length) this.ev.notice?.({ kind: 'info', text: `${user} изменил плейлист (${files.length} файлов) — плейлисты пока не поддерживаются в веб-версии` });
      },
      error: (msg) => this.ev.notice?.({ kind: 'error', text: msg }, true),
      close: (reason) => {
        this.ev.connection?.('disconnected', reason);
        // don't flood the chat while the server is off: report once per outage
        if (!this.outageReported) {
          this.ev.notice?.({ kind: 'error', text: `Отключено: ${reason}. Переподключусь сам, как только сервер будет доступен.` });
          this.outageReported = true;
        }
        this.scheduleReconnect();
      },
    });
  }

  // ---------- connection ----------

  connect(wsUrl: string, username: string, room: string, password: string) {
    this.wsUrl = wsUrl;
    this.username = username;
    this.room = room;
    this.passwordMd5 = password ? md5(password) : null;
    this.wantConnected = true;
    this.lastGlobalUpdate = null;
    this.open();
    if (this.watchdog === null) {
      this.watchdog = window.setInterval(() => this.checkIfConnected(), 1000);
    }
  }

  private open() {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ev.connection?.('connecting');
    this.proto.connect(this.wsUrl, this.username, this.room, this.passwordMd5);
  }

  disconnect() {
    this.wantConnected = false;
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.proto.close();
    this.ev.connection?.('disconnected', 'отключено пользователем');
  }

  private scheduleReconnect() {
    if (!this.wantConnected || this.reconnectTimer !== null) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 10);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.lastGlobalUpdate = null;
      this.open();
    }, delay * 1000);
  }

  private checkIfConnected() {
    if (!this.proto.logged) return;
    if (Date.now() / 1000 - this.proto.lastServerMessage > CONFIG.protocolTimeout) {
      this.ev.notice?.({ kind: 'error', text: 'Сервер не отвечает, переподключаюсь' });
      this.proto.close();
      this.ev.connection?.('disconnected', 'timeout');
      this.scheduleReconnect();
    }
  }

  changeRoom(room: string) {
    room = room.trim();
    if (!room || room === this.room) return;
    this.room = room;
    this.lastGlobalUpdate = null;
    this.proto.setRoom(room);
    this.proto.requestList();
    // the server doesn't confirm a room change with Set{room}; the desktop client updates its UI itself too
    this.ev.room?.(room);
    this.ev.notice?.({ kind: 'info', text: `Перешли в комнату «${room}»` });
    this.emitUsers();
  }

  // ---------- file ----------

  async setFile(file: SyncFile) {
    this.file = file;
    await warmHashes([file.name, file.size]);
    this.proto.setFile(file);
  }

  /** Global state to start a freshly opened file at. */
  getGlobalStart() {
    return { position: this.getGlobalPosition(), paused: this.lastGlobalUpdate === null ? true : this.globalPaused };
  }

  // ---------- users ----------

  private onUserEvent(username: string, room: string | null, file: SyncFile | null, event: 'joined' | 'left' | null) {
    if (this.ghostNames.has(username)) {
      if (event === 'left') this.ghostNames.delete(username);
      return;
    }
    if (event === 'left') {
      if (this.users.get(username)?.room === this.room && username !== this.username) {
        this.ev.notice?.({ kind: 'info', text: `${username} вышел` }, true);
      }
      this.users.delete(username);
    } else {
      const prev = this.users.get(username);
      const u: RemoteUser = prev ?? { username, room: room ?? '', file: null, isReady: null, controller: false };
      if (room) u.room = room;
      if (file) {
        if (username !== this.username && u.room === this.room && (!prev?.file || prev.file.name !== file.name)) {
          this.ev.notice?.({ kind: 'info', text: `${username} открыл ${file.name}` });
        }
        u.file = file;
      }
      this.users.set(username, u);
      if (event === 'joined' && username !== this.username && u.room === this.room) {
        this.ev.notice?.({ kind: 'info', text: `${username} зашёл в комнату` }, true);
      }
    }
    this.emitUsers();
    this.proto.requestList();
  }

  private async emitUsers() {
    const files = [...this.users.values()].flatMap((u) => (u.file ? [u.file.name, u.file.size] : []));
    await warmHashes(files);
    this.ev.users?.([...this.users.values()]);
  }

  roomUsers() {
    return [...this.users.values()].filter((u) => u.room === this.room);
  }

  /** Difference description vs our file, or null if same / unknown. */
  fileMismatch(u: RemoteUser): string | null {
    if (!this.file || !u.file || u.username === this.username) return null;
    const diffs: string[] = [];
    if (!sameFilename(this.file.name, u.file.name)) diffs.push('имя');
    if (!sameFilesize(this.file.size, u.file.size)) diffs.push('размер');
    if (!sameDuration(this.file.duration, u.file.duration)) diffs.push('длительность');
    return diffs.length ? 'другой файл: ' + diffs.join(', ') : null;
  }

  private isReady(): boolean {
    return !!this.users.get(this.username)?.isReady;
  }

  private areAllOtherUsersInRoomReady() {
    return this.roomUsers()
      .filter((u) => u.username !== this.username && u.file)
      .every((u) => u.isReady);
  }

  private changeReadyState(ready: boolean, manuallyInitiated: boolean) {
    if (!this.proto.serverFeatures.readiness) return;
    if (this.isReady() !== ready) this.proto.setReady(ready, manuallyInitiated);
  }

  toggleReady() {
    this.proto.setReady(!this.isReady(), true);
  }

  // ---------- positions ----------

  getGlobalPosition() {
    if (this.lastGlobalUpdate === null) return 0;
    let p = this.globalPosition;
    if (!this.globalPaused) p += now() - this.lastGlobalUpdate;
    return p;
  }

  private getLocalState() {
    if (this.lastGlobalUpdate === null) return null;
    if (!this.player.hasFile) return { position: this.getGlobalPosition(), paused: this.globalPaused };
    return { position: this.player.getPosition(), paused: this.player.isPaused() };
  }

  // ---------- user intents ----------

  /** User pressed play/pause. Returns false if unpause was turned into "ready" (others not ready). */
  requestPause(paused: boolean): boolean {
    if (!this.player.hasFile) return false;
    if (!paused) {
      // instaplayConditionsMet with unpauseAction = IfOthersReady (desktop default)
      const ok = this.isReady() || this.areAllOtherUsersInRoomReady();
      if (!ok) {
        this.changeReadyState(true, true);
        this.ev.notice?.({ kind: 'info', text: 'Вы готовы. Не все готовы — нажмите ещё раз, чтобы запустить всё равно' }, true);
        return false;
      }
    }
    void this.player.setPaused(paused);
    this.changeReadyState(!paused, false);
    if (this.lastGlobalUpdate !== null) {
      this.proto.sendState(this.player.getPosition(), paused, false, undefined, true);
    }
    return true;
  }

  requestSeek(position: number) {
    if (!this.player.hasFile) return;
    void this.player.seek(position);
    if (this.lastGlobalUpdate !== null) {
      this.proto.sendState(position, this.player.isPaused(), true, undefined, true);
    }
  }

  /** Player reached the end of file: report as a pause like the desktop client does. */
  onEnded() {
    if (this.lastGlobalUpdate !== null) {
      this.proto.sendState(this.player.getPosition(), true, false, undefined, true);
    }
  }

  sendChat(text: string) {
    text = text.trim();
    const max = Number(this.proto.serverFeatures.maxChatMessageLength ?? 150);
    if (text) this.proto.sendChat(text.slice(0, max));
  }

  // ---------- applying the room state ----------

  private updateGlobalState(position: number, paused: boolean, doSeek: boolean, setBy: string | null, messageAge: number) {
    if (!paused) position += messageAge;
    const first = this.lastGlobalUpdate === null;
    if (!this.player.hasFile) {
      this.globalPaused = paused;
      this.globalPosition = position;
      this.lastGlobalUpdate = now();
      return;
    }
    const pauseChanged = paused !== this.globalPaused || paused !== this.player.isPaused();
    const diff = this.player.getPosition() - position;
    this.globalPaused = paused;
    this.globalPosition = position;
    this.lastGlobalUpdate = now();
    const by = setBy ?? 'сервер';
    const notSelf = setBy !== this.username;

    if (first) {
      void this.player.seek(position);
      void this.player.setPaused(paused);
      return;
    }
    if (doSeek) {
      if (notSelf) {
        void this.player.seek(position);
        this.ev.notice?.({ kind: 'info', text: `${by} перемотал на ${fmt(position)}` }, true);
      }
    }
    if (diff > CONFIG.rewindThreshold && !doSeek && notSelf) {
      void this.player.seek(position);
      this.ev.notice?.({ kind: 'info', text: `Отмотано назад из-за рассинхрона с ${by}` }, true);
    }
    if (!doSeek && !paused) {
      // _slowDownToCoverTimeDifference
      if (CONFIG.slowdownThreshold < diff && !this.speedChanged) {
        if (notSelf) {
          this.player.setSpeed(CONFIG.slowdownRate);
          this.speedChanged = true;
          this.ev.notice?.({ kind: 'info', text: `Замедление: опережаем ${by}` });
        }
      } else if (this.speedChanged && diff < CONFIG.slowdownResetThreshold) {
        this.player.setSpeed(1);
        this.speedChanged = false;
      }
    }
    if (!paused && pauseChanged) {
      void this.player.setPaused(false);
      this.ev.notice?.({ kind: 'info', text: `${by} запустил воспроизведение` }, true);
    } else if (paused && pauseChanged) {
      if (CONFIG.syncOnPause && notSelf) void this.player.seek(this.getGlobalPosition());
      void this.player.setPaused(true);
      if (this.speedChanged) {
        this.player.setSpeed(1);
        this.speedChanged = false;
      }
      this.ev.notice?.({ kind: 'info', text: `${by} поставил на паузу (${fmt(position)})` }, true);
    }
  }
}

function fmt(sec: number) {
  const s = Math.floor(sec % 60), m = Math.floor((sec / 60) % 60), h = Math.floor(sec / 3600);
  const p = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
}
