# Syncplay Web

**Совместный просмотр в браузере через обычный сервер [Syncplay](https://syncplay.pl/), без установки чего-либо.**

Syncplay синхронизирует плееры: если один человек ставит паузу, перематывает или запускает видео, у остальных происходит то же самое. Обычно для этого каждому нужны приложение Syncplay и плеер (mpv, VLC, MPC-HC). Syncplay Web позволяет зайти из Chrome: выбираешь **локальный** файл, браузер его играет и держит синхронизацию со всеми.

- 🧩 **Смешанные комнаты.** Браузерные и десктопные пользователи сидят в одних комнатах на обычном, немодифицированном Syncplay-сервере.
- 💾 **Всё локально.** Файл не покидает компьютер. Сервер видит то же, что отправляет приложение: имя, размер, длительность, позицию и паузу.
- 🎞 **Обычные MKV.** Видео H.264/HEVC/AV1/VP9 декодируется через WebCodecs (аппаратно). Звук AC3, E-AC3 (Atmos), DTS/DTS-HD (core), FLAC и Opus — через WebAssembly-декодеры: сам Chrome эти форматы не играет.
- 🔊 **Дорожки.** Озвучку и субтитры выбираешь до старта и переключаешь на лету. Языки запоминаются.
- 💬 **Субтитры.** Встроенные ASS/SSA (со стилями), SRT, WebVTT и PGS. Внешние `.srt` / `.ass` / `.vtt` можно выбрать вместе с видео или перетащить на плеер.
- 🤝 **Поведение как у приложения.** Те же правила и умолчания, что в десктопном клиенте: замедление до 0.95× при опережении, откат при рассинхроне больше 4 с, готовность («старт, когда все готовы»), чат, предупреждение, если у кого-то другой файл.

> Неофициальный проект, с командой Syncplay не связан.

## Как устроено

```
Браузер ──wss──► nginx ──/ws──► мост (WebSocket ↔ TCP) ──► Syncplay-сервер :8999 ◄── десктоп-клиенты
```

Браузер не умеет открывать TCP-сокеты, поэтому маленький **мост** (`bridge/`, около 100 строк на Node) даёт каждой вкладке своё TCP-соединение к Syncplay-серверу. Одно WS-сообщение — одна JSON-строка протокола Syncplay. Протокол мост не разбирает и ходит только на один заданный сервер. Протоколом Syncplay **клиент** (`web/`) говорит сам:

| Файл | Что делает |
|---|---|
| `web/src/syncplay/protocol.ts` | Порт `SyncClientProtocol`: Hello / Set / List / State / Chat, пинг и компенсация задержки, `ignoringOnTheFly` |
| `web/src/syncplay/client.ts` | Порт логики синхронизации из `client.py`: замедление, откат, готовность, синхронизация на паузе |
| `web/src/player/player.ts` | Обёртка над AVPlayer из [libmedia](https://github.com/zhaohappy/libmedia): воспроизведение локального `File`, дорожки, перемотка |

## Требования

- **Зрителям:** свежий **Chrome или Edge** на Windows, macOS или Linux. 4K HEVC требует аппаратного декодирования; на Mac и большинстве современных ПК оно есть.
- **Серверу:** работающий Syncplay-сервер (1.6+/1.7, проверено на 1.7.6), Docker, nginx и домен с HTTPS. HTTPS обязателен: WebCodecs и многопоточный WebAssembly работают только на защищённой странице с cross-origin isolation. Хватит бесплатного имени вида `1-2-3-4.sslip.io` для IP `1.2.3.4` и сертификата Let's Encrypt.

## Разработка

Нужны Node 20+ и git.

```bash
cd web
npm install
npm run libmedia      # скачает готовый плеер libmedia и wasm-декодеры (их нет в npm) в public/libmedia
npm run dev           # http://localhost:5173 (localhost считается защищённым контекстом)

# в соседнем терминале: мост к какому-нибудь Syncplay-серверу
cd bridge && npm install
SYNCPLAY_HOST=your.syncplay.server SYNCPLAY_PORT=8999 node server.js   # слушает 127.0.0.1:8998
```

## Деплой рядом с Syncplay-сервером

`deploy/deploy.sh` рассчитан на Linux-сервер, где Syncplay уже работает в Docker в контейнере `syncplay` (например, образ [`dnomd343/syncplay`](https://hub.docker.com/r/dnomd343/syncplay)) и установлены nginx и certbot.

```bash
cp deploy/local.env.example deploy/local.env   # HOST=user@server, DOMAIN=..., EXTRA_CONTAINERS=...
FIRST_TIME=1 bash deploy/deploy.sh             # первый раз: ещё и выпускает сертификат
bash deploy/deploy.sh                          # обновления
```

На сервер ставится команда `sp`:

```bash
ssh user@server sp start   # включить Syncplay + веб-доступ (+ EXTRA_CONTAINERS, например TeamSpeak)
ssh user@server sp stop    # выключить всё это
ssh user@server sp         # статус
```

Браузерные клиенты сами переподключаются, когда сервис снова включают. Контейнер моста пересоздаётся только при изменении его кода, потому что пересоздание на секунду выкидывает браузерных зрителей.

## Тесты

E2E-тесты гоняют два настоящих Chrome в одной комнате на настоящем Syncplay-сервере:

```bash
cd e2e && npm install
SP_PASSWORD=... node sync-test.cjs /path/to/video.mkv https://your.domain/
SYNCPLAY_HOST=... SP_PASSWORD=... node settings-test.cjs    # нужен запущенный npm run dev
```

## Ограничения

- Общие плейлисты пока не поддерживаются: при смене плейлиста клиент показывает уведомление.
- Звук TrueHD/MLP не поддерживается (в libmedia нет декодера). Такие дорожки серые.
- Управляемые комнаты (`+room:password`) отдельно не обрабатываются.
- Пока только Chrome и Edge. Firefox и Safari не проверялись.

## Лицензия

[Apache License 2.0](LICENSE). Код протокола и синхронизации портирован из [Syncplay](https://github.com/syncplay/syncplay) (Apache-2.0).
Собранный клиент включает [libmedia](https://github.com/zhaohappy/libmedia) без изменений, отдельными файлами, под LGPL-3.0-or-later. Подробнее в [NOTICE](NOTICE).
