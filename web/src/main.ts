import './style.css';
import { MediaPlayer, type Track } from './player/player';
import { SyncClient, type Notice } from './syncplay/client';
import type { RemoteUser } from './syncplay/protocol';
import { formatSize, formatTime } from './syncplay/util';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const els = {
  wrap: $<HTMLDivElement>('player-wrap'),
  video: $<HTMLDivElement>('video'),
  dropzone: $('dropzone'),
  openBtn: $<HTMLButtonElement>('open-btn'),
  changeFile: $<HTMLButtonElement>('change-file'),
  fileInput: $<HTMLInputElement>('file-input'),
  subInput: $<HTMLInputElement>('sub-input'),
  osd: $('osd'),
  audioUnlock: $<HTMLButtonElement>('audio-unlock'),
  busy: $('busy'),
  seek: $<HTMLInputElement>('seek'),
  play: $<HTMLButtonElement>('play-btn'),
  cur: $('cur'),
  dur: $('dur'),
  audioSel: $<HTMLSelectElement>('audio-sel'),
  subSel: $<HTMLSelectElement>('sub-sel'),
  subAdd: $<HTMLButtonElement>('sub-add'),
  vol: $<HTMLInputElement>('vol'),
  fs: $<HTMLButtonElement>('fs-btn'),
  fileInfo: $('file-info'),
  roomBtn: $<HTMLButtonElement>('room-btn'),
  roomName: $('room-name'),
  conn: $('conn'),
  me: $<HTMLButtonElement>('me'),
  meName: $('me-name'),
  users: $<HTMLUListElement>('users'),
  readyBtn: $<HTMLButtonElement>('ready-btn'),
  messages: $('messages'),
  chatForm: $<HTMLFormElement>('chat-form'),
  chatInput: $<HTMLInputElement>('chat-input'),
  joinDlg: $<HTMLDialogElement>('join-dlg'),
  jName: $<HTMLInputElement>('j-name'),
  jRoom: $<HTMLInputElement>('j-room'),
  jPass: $<HTMLInputElement>('j-pass'),
  tracksDlg: $<HTMLDialogElement>('tracks-dlg'),
  tFile: $('t-file'),
  tAudio: $('t-audio'),
  tSubs: $('t-subs'),
  tSubAdd: $<HTMLButtonElement>('t-sub-add'),
  tRemember: $<HTMLInputElement>('t-remember'),
  tWarn: $('t-warn'),
};

// ---------- storage ----------
const store = {
  get(k: string, d = '') {
    try { return localStorage.getItem('spw.' + k) ?? d; } catch { return d; }
  },
  set(k: string, v: string) {
    try { localStorage.setItem('spw.' + k, v); } catch {}
  },
};

const WS_URL = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

// ---------- player + client ----------
const player = new MediaPlayer(els.video, {
  ended: () => client.onEnded(),
  error: (m) => notice({ kind: 'error', text: 'Плеер: ' + m }, true),
  audioSuspended: () => (els.audioUnlock.hidden = false),
  tracksChanged: () => renderTrackSelects(),
});

const client = new SyncClient(player, {
  connection: (state, detail) => {
    els.conn.className = 'conn conn-' + state;
    els.conn.querySelector('span')!.textContent =
      state === 'connected' ? 'подключено' : state === 'connecting' ? 'подключение…' : 'нет связи';
    els.conn.title = detail ?? '';
    // the server may adjust the name (e.g. "alice_" if "alice" is taken)
    if (state === 'connected' && client.username) els.meName.textContent = client.username;
  },
  users: () => renderUsers(),
  notice: (n, osd) => notice(n, osd),
  room: (name) => {
    els.roomName.textContent = name;
    rememberRoom(name);
    const u = new URL(location.href);
    u.searchParams.set('room', name);
    history.replaceState(null, '', u);
  },
});

// ---------- notices / chat ----------
function notice(n: Notice, osd = false) {
  const row = document.createElement('div');
  const ts = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  row.className = 'm-' + n.kind;
  const t = document.createElement('span');
  t.className = 'ts';
  t.textContent = ts;
  row.append(t);
  if (n.kind === 'chat') {
    const b = document.createElement('b');
    b.textContent = n.user + ': ';
    row.append(b, document.createTextNode(n.text));
  } else row.append(document.createTextNode(n.text));
  const atBottom = els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 40;
  els.messages.append(row);
  while (els.messages.childElementCount > 500) els.messages.firstElementChild!.remove();
  if (atBottom) els.messages.scrollTop = els.messages.scrollHeight;
  if (osd && player.hasFile) {
    const d = document.createElement('div');
    d.textContent = n.kind === 'chat' ? `${n.user}: ${n.text}` : n.text;
    els.osd.append(d);
    setTimeout(() => d.remove(), 4000);
    while (els.osd.childElementCount > 4) els.osd.firstElementChild!.remove();
  }
}

els.chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  client.sendChat(els.chatInput.value);
  els.chatInput.value = '';
});

// ---------- users ----------
function renderUsers() {
  const list = [...client.users.values()].sort((a, b) => {
    const ar = a.room === client.room ? 0 : 1, br = b.room === client.room ? 0 : 1;
    return ar - br || a.username.localeCompare(b.username);
  });
  els.users.innerHTML = '';
  for (const u of list) els.users.append(userRow(u));
  const meReady = !!client.users.get(client.username)?.isReady;
  els.readyBtn.classList.toggle('on', meReady);
  els.readyBtn.textContent = meReady ? '✓ Готов' : 'Я готов';
}

function userRow(u: RemoteUser) {
  const li = document.createElement('li');
  if (u.room !== client.room) li.classList.add('other-room');
  const st = document.createElement('span');
  st.className = 'st';
  st.textContent = u.isReady ? '✅' : u.isReady === false ? '⏸' : '·';
  st.title = u.isReady ? 'готов' : 'не готов';
  const nm = document.createElement('span');
  nm.className = 'nm';
  nm.textContent = u.username;
  if (u.username === client.username) {
    const y = document.createElement('span');
    y.className = 'you';
    y.textContent = ' (вы)';
    nm.append(y);
  }
  if (u.room !== client.room) nm.append(document.createTextNode(` · ${u.room}`));
  const fl = document.createElement('span');
  fl.className = 'fl';
  if (u.file) {
    const mm = u.room === client.room ? client.fileMismatch(u) : null;
    fl.textContent = (mm ? '⚠ ' : '') + u.file.name;
    fl.title = `${u.file.name}\n${formatTime(u.file.duration)} · ${typeof u.file.size === 'number' ? formatSize(u.file.size) : u.file.size}${mm ? '\n' + mm : ''}`;
    if (mm) fl.classList.add('bad');
  } else fl.textContent = 'файл не открыт';
  li.append(st, nm, fl);
  return li;
}

els.readyBtn.addEventListener('click', () => client.toggleReady());

// ---------- join / settings ----------
let joined = false;

/** First visit: ask everything (room is NOT prefilled unless it comes from an invite link). */
function askJoin() {
  const params = new URLSearchParams(location.search);
  const urlRoom = params.get('room')?.trim();
  const name = store.get('name');
  const room = urlRoom || store.get('room');
  if (name && room && store.get('autojoin') === '1') {
    els.jName.value = name;
    els.jRoom.value = room;
    els.jPass.value = store.get('pass');
    join();
    return;
  }
  openSettings('join', urlRoom ? 'name' : name ? 'room' : 'name');
}

/** Same dialog for first join and later changes of name / room / password. */
function openSettings(mode: 'join' | 'edit', focus: 'name' | 'room' = 'name') {
  els.jName.value = mode === 'edit' ? client.username || store.get('name') : store.get('name');
  els.jRoom.value = mode === 'edit' ? client.room : new URLSearchParams(location.search).get('room') ?? '';
  els.jPass.value = store.get('pass');
  $('j-title').textContent = mode === 'edit' ? 'Имя и комната' : 'Вход в Syncplay';
  $('j-ok').textContent = mode === 'edit' ? 'Сохранить' : 'Войти';
  $('j-cancel').hidden = mode !== 'edit';
  // suggestions: rooms where people are right now + recently used
  const rooms = [...new Set([...[...client.users.values()].map((u) => u.room), ...store.get('recentRooms').split('\n')])]
    .filter((r) => r && r !== client.room)
    .slice(0, 8);
  $('j-rooms').innerHTML = '';
  const chips = $('j-room-chips');
  chips.innerHTML = '';
  for (const r of rooms) {
    $('j-rooms').append(new Option(r));
    const b = document.createElement('button');
    b.type = 'button';
    const count = [...client.users.values()].filter((u) => u.room === r).length;
    b.textContent = count ? `${r} · ${count}` : r;
    b.onclick = () => (els.jRoom.value = r);
    chips.append(b);
  }
  els.joinDlg.returnValue = '';
  els.joinDlg.showModal();
  (focus === 'room' ? els.jRoom : els.jName).focus();
}

function rememberRoom(room: string) {
  store.set('room', room);
  const recent = [room, ...store.get('recentRooms').split('\n').filter((r) => r && r !== room)].slice(0, 10);
  store.set('recentRooms', recent.join('\n'));
}

function join() {
  const name = els.jName.value.trim();
  const room = els.jRoom.value.trim();
  const pass = els.jPass.value;
  if (!name || !room) return openSettings('join');
  const nameChanged = joined && name !== client.username;
  const passChanged = joined && pass !== store.get('pass');
  store.set('name', name);
  store.set('pass', pass);
  store.set('autojoin', '1');
  rememberRoom(room);
  els.meName.textContent = name;
  if (!joined || nameChanged || passChanged || !client.proto.connected) {
    // Syncplay has no rename command: reconnect with a new Hello (the opened file stays)
    joined = true;
    client.connect(WS_URL, name, room, pass);
  } else if (room !== client.room) {
    client.changeRoom(room);
  }
}

els.joinDlg.addEventListener('close', () => {
  if (els.joinDlg.returnValue === 'ok') join();
  else if (!joined) openSettings('join');
});

els.roomBtn.addEventListener('click', () => openSettings(joined ? 'edit' : 'join', 'room'));
els.me.addEventListener('click', () => openSettings(joined ? 'edit' : 'join', 'name'));

// ---------- file opening ----------
const VIDEO_RE = /\.(mkv|mka|mp4|m4v|webm|avi|ts|m2ts|mov|flv|mpg|mpeg|wmv|ogv|mp3|flac|m4a|opus|ogg|wav)$/i;
const SUB_RE = /\.(srt|ass|ssa|vtt)$/i;
let pendingExternalSubs: File[] = [];

els.openBtn.addEventListener('click', () => els.fileInput.click());
els.changeFile.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', () => {
  const files = [...(els.fileInput.files ?? [])];
  els.fileInput.value = '';
  handleFiles(files);
});

for (const t of [els.dropzone, els.wrap]) {
  t.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.dropzone.classList.add('drag');
  });
  t.addEventListener('dragleave', () => els.dropzone.classList.remove('drag'));
  t.addEventListener('drop', (e) => {
    e.preventDefault();
    els.dropzone.classList.remove('drag');
    handleFiles([...(e.dataTransfer?.files ?? [])]);
  });
}

async function handleFiles(files: File[]) {
  const video = files.find((f) => VIDEO_RE.test(f.name) || f.type.startsWith('video/'));
  const subs = files.filter((f) => SUB_RE.test(f.name));
  if (!video) {
    if (subs.length && player.hasFile) for (const s of subs) await addSub(s);
    else if (subs.length) notice({ kind: 'error', text: 'Сначала откройте видео' });
    return;
  }
  pendingExternalSubs = subs;
  await openVideo(video);
}

async function openVideo(file: File) {
  els.busy.hidden = false;
  try {
    const tracks = await player.open(file);
    for (const s of pendingExternalSubs) await player.addExternalSubtitle(s);
    els.busy.hidden = true;
    const ok = await chooseTracks(file, player.tracks.length ? player.tracks : tracks);
    if (!ok) {
      await player.destroy();
      showNoFile();
      return;
    }
    els.busy.hidden = false;
    // Start where the room is right now
    const g = client.getGlobalStart();
    await player.start(g.position, g.paused);
    els.wrap.classList.remove('no-file');
    $('change-file-label').textContent = 'Сменить файл';
    await client.setFile({ name: file.name, duration: Math.round(player.duration * 1000) / 1000, size: file.size });
    renderTrackSelects();
    const st = player.stats();
    els.fileInfo.textContent = `${file.name} · ${formatTime(player.duration)} · ${formatSize(file.size)}${st?.mse ? ' · MSE' : ' · WebCodecs/WASM'}`;
    player.resize();
  } catch (e: any) {
    console.error(e);
    notice({ kind: 'error', text: 'Не удалось открыть файл: ' + (e?.message ?? e) }, true);
    showNoFile();
  } finally {
    els.busy.hidden = true;
    pendingExternalSubs = [];
  }
}

function showNoFile() {
  els.wrap.classList.add('no-file');
  $('change-file-label').textContent = 'Открыть файл';
  els.fileInfo.textContent = 'Файл не открыт';
}

// ---------- track chooser ----------
function langPick(tracks: Track[], lang: string) {
  if (!lang) return undefined;
  return tracks.find((t) => t.language === lang && t.supported);
}

function chooseTracks(file: File, tracks: Track[]): Promise<boolean> {
  const audio = tracks.filter((t) => t.kind === 'audio');
  const subs = tracks.filter((t) => t.kind === 'subtitle');
  const prefAudio = store.get('audioLang');
  const prefSub = store.get('subLang'); // language code, or 'off'

  const aSel =
    langPick(audio, prefAudio) ?? audio.find((t) => t.isDefault && t.supported) ?? audio.find((t) => t.supported) ?? audio[0];
  let sSel: number;
  const ext = subs.find((t) => t.external);
  if (ext) sSel = ext.id;
  else if (prefSub === 'off') sSel = -2;
  else sSel = (langPick(subs, prefSub) ?? subs.find((t) => t.isForced) ?? subs.find((t) => t.isDefault))?.id ?? -2;

  const renderList = (box: HTMLElement, list: Track[], name: string, selected: number, withOff: boolean) => {
    box.innerHTML = '';
    if (withOff) list = [{ id: -2, label: 'Без субтитров', supported: true } as Track, ...list];
    if (!list.length) box.innerHTML = '<span class="muted">нет</span>';
    for (const t of list) {
      const l = document.createElement('label');
      if (!t.supported) l.classList.add('unsupported');
      const r = document.createElement('input');
      r.type = 'radio';
      r.name = name;
      r.value = String(t.id);
      r.checked = t.id === selected;
      r.disabled = !t.supported;
      l.append(r, document.createTextNode(t.label + (t.isDefault ? ' ★' : '') + (t.isForced ? ' [forced]' : '')));
      box.append(l);
    }
  };

  const render = () => {
    const all = player.tracks;
    renderList(els.tAudio, all.filter((t) => t.kind === 'audio'), 'ta', aSel?.id ?? -1, false);
    renderList(els.tSubs, all.filter((t) => t.kind === 'subtitle'), 'ts', sSel, true);
  };
  els.tFile.textContent = `${file.name} · ${formatTime(player.duration)} · ${formatSize(file.size)}`;
  const video = tracks.find((t) => t.kind === 'video');
  const warn: string[] = [];
  if (!audio.some((t) => t.supported) && audio.length) warn.push('Ни одна аудиодорожка не поддерживается (TrueHD) — будет без звука.');
  if (video && video.codec === 'HEVC') warn.push('HEVC: нужна аппаратная поддержка (на Mac и современных ПК обычно есть). Если будет тормозить — значит её нет.');
  els.tWarn.textContent = warn.join(' ');
  els.tWarn.hidden = !warn.length;
  render();

  els.tSubAdd.onclick = () => {
    els.subInput.onchange = async () => {
      const f = els.subInput.files?.[0];
      els.subInput.value = '';
      if (!f) return;
      sSel = await player.addExternalSubtitle(f);
      render();
    };
    els.subInput.click();
  };

  return new Promise((resolve) => {
    els.tracksDlg.onclose = () => {
      if (els.tracksDlg.returnValue !== 'ok') return resolve(false);
      const a = Number((els.tAudio.querySelector('input:checked') as HTMLInputElement | null)?.value ?? -1);
      const s = Number((els.tSubs.querySelector('input:checked') as HTMLInputElement | null)?.value ?? -2);
      player.preferredAudio = a;
      player.preferredSubtitle = s;
      player.subtitlesOn = s !== -2;
      if (els.tRemember.checked) {
        const at = player.tracks.find((t) => t.id === a);
        if (at?.language) store.set('audioLang', at.language);
        const stt = player.tracks.find((t) => t.id === s);
        store.set('subLang', s === -2 ? 'off' : stt?.language && !stt.external ? stt.language : store.get('subLang'));
      }
      resolve(true);
    };
    els.tracksDlg.returnValue = '';
    els.tracksDlg.showModal();
  });
}

// ---------- in-player track selects (on the fly) ----------
function renderTrackSelects() {
  const fill = (sel: HTMLSelectElement, list: Track[], current: number, withOff: boolean) => {
    sel.innerHTML = '';
    if (withOff) sel.append(new Option('выкл', '-2'));
    for (const t of list) {
      const o = new Option(t.label, String(t.id));
      o.disabled = !t.supported;
      sel.append(o);
    }
    sel.value = String(current);
  };
  fill(els.audioSel, player.tracks.filter((t) => t.kind === 'audio'), player.selectedAudio(), false);
  fill(els.subSel, player.tracks.filter((t) => t.kind === 'subtitle'), player.selectedSubtitle(), true);
}

els.audioSel.addEventListener('change', async () => {
  const id = Number(els.audioSel.value);
  try {
    await player.selectAudio(id);
    notice({ kind: 'info', text: 'Озвучка: ' + (player.tracks.find((t) => t.id === id)?.label ?? id) }, true);
  } catch (e: any) {
    notice({ kind: 'error', text: 'Не удалось переключить озвучку: ' + (e?.message ?? e) }, true);
  }
});
els.subSel.addEventListener('change', async () => {
  const id = Number(els.subSel.value);
  await player.selectSubtitle(id);
  notice({ kind: 'info', text: 'Субтитры: ' + (id === -2 ? 'выкл' : player.tracks.find((t) => t.id === id)?.label ?? id) }, true);
});

async function addSub(f: File) {
  try {
    await player.addExternalSubtitle(f);
    renderTrackSelects();
    notice({ kind: 'info', text: 'Загружены субтитры: ' + f.name }, true);
  } catch (e: any) {
    notice({ kind: 'error', text: 'Не удалось загрузить субтитры: ' + (e?.message ?? e) }, true);
  }
}
els.subAdd.addEventListener('click', () => {
  els.subInput.onchange = () => {
    const f = els.subInput.files?.[0];
    els.subInput.value = '';
    if (f) addSub(f);
  };
  els.subInput.click();
});

// ---------- transport controls ----------
function togglePlay() {
  if (!player.hasFile) return;
  client.requestPause(!player.isPaused());
  updatePlayButton();
}
function updatePlayButton() {
  els.play.textContent = player.isPaused() ? '▶' : '⏸';
}
els.play.addEventListener('click', togglePlay);
els.video.addEventListener('click', togglePlay);
els.video.addEventListener('dblclick', toggleFullscreen);

let seeking = false;
els.seek.addEventListener('input', () => {
  seeking = true;
  els.cur.textContent = formatTime(Number(els.seek.value));
});
els.seek.addEventListener('change', () => {
  seeking = false;
  client.requestSeek(Number(els.seek.value));
});

els.vol.value = store.get('vol', '1');
player.setVolume(Number(els.vol.value));
els.vol.addEventListener('input', () => {
  player.setVolume(Number(els.vol.value));
  store.set('vol', els.vol.value);
});

els.audioUnlock.addEventListener('click', async () => {
  await player.resumeAudio();
  els.audioUnlock.hidden = true;
});

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else els.wrap.requestFullscreen().catch(() => {});
}
els.fs.addEventListener('click', toggleFullscreen);
new ResizeObserver(() => player.resize()).observe(els.video);

// hide controls (and the cursor) while playing and the mouse is still, so they don't cover subtitles
let lastMove = performance.now();
const wake = () => {
  lastMove = performance.now();
  els.wrap.classList.remove('idle');
};
els.wrap.addEventListener('mousemove', wake);
els.wrap.addEventListener('mouseleave', () => (lastMove = 0));
setInterval(() => {
  const overControls = els.wrap.querySelector('.controls:hover, .controls :focus');
  const idle = player.hasFile && !player.isPaused() && !overControls && performance.now() - lastMove > 2500;
  els.wrap.classList.toggle('idle', idle);
}, 300);

document.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement)?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || els.tracksDlg.open || els.joinDlg.open) return;
  if (e.code === 'Space' || e.code === 'KeyK') {
    e.preventDefault();
    togglePlay();
  } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
    if (!player.hasFile) return;
    e.preventDefault();
    const step = e.shiftKey ? 30 : 5;
    client.requestSeek(player.getPosition() + (e.code === 'ArrowLeft' ? -step : step));
  } else if (e.code === 'KeyF') {
    toggleFullscreen();
  } else if (e.code === 'KeyM') {
    const v = player.getVolume() > 0 ? 0 : Number(store.get('vol', '1')) || 1;
    player.setVolume(v);
    els.vol.value = String(v);
  } else if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
    e.preventDefault();
    const v = Math.max(0, Math.min(1, player.getVolume() + (e.code === 'ArrowUp' ? 0.05 : -0.05)));
    player.setVolume(v);
    els.vol.value = String(v);
    store.set('vol', String(v));
  }
});

// UI tick
setInterval(() => {
  if (!player.hasFile) return;
  const pos = player.getPosition();
  els.seek.max = String(player.duration || 1);
  if (!seeking) {
    els.seek.value = String(pos);
    els.cur.textContent = formatTime(pos);
  }
  els.dur.textContent = formatTime(player.duration);
  updatePlayButton();
}, 250);

// ---------- boot ----------
(async () => {
  const problems: string[] = [];
  if (!window.isSecureContext) problems.push('страница открыта не по HTTPS — WebCodecs и многопоточность недоступны');
  if (!window.crossOriginIsolated) problems.push('нет cross-origin isolation — декодирование будет в один поток');
  if (!('VideoDecoder' in window)) problems.push('браузер без WebCodecs — используйте свежий Chrome');
  for (const p of problems) notice({ kind: 'error', text: '⚠ ' + p });
  try {
    await MediaPlayer.init();
  } catch (e: any) {
    notice({ kind: 'error', text: 'Не загрузился плеер: ' + (e?.message ?? e) });
  }
  askJoin();
})();

window.addEventListener('beforeunload', () => client.disconnect());
// debug handle
(window as any).spw = { player, client };
