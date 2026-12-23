# rtsp-tele

Camera ONVIF motion events to Telegram snapshots and video clips.

Standalone TypeScript/Node service for IP cameras with RTSP and ONVIF; other camera brands work as long as they expose RTSP and ONVIF (tested on EZVIZ models). It targets Raspberry Pi. Motion detection uses camera ONVIF `CellMotionDetector/Motion` events or local RTSP frame-diff; on motion the service captures a JPEG snapshot and a fixed-duration RTSP clip and sends both to Telegram.

## Features

- Multiple cameras (1-32) with independent ONVIF event connections and auto-reconnect.
- Snapshot JPEG over RTSP on motion start.
- Fixed-duration video clip recorded with `ffmpeg -c:v copy` (no video re-encode on capture), including camera audio as AAC when the RTSP stream provides it.
- MP4 written with `-tag:v hvc1` for HEVC streams (detected by RTSP probe at startup) so QuickTime plays EZVIZ HEVC clips. H.264 streams are kept as `avc1`.
- Telegram photo/video delivery with sequential queue and retries. HEVC or oversized clips are transcoded to H.264 720p before upload.
- Optional local media retention and cleanup.
- Password-protected web UI with tabs: Cameras, Media, Settings, and Logs. Manage cameras live, browse snapshots and clips, set retention days and storage limit, configure Telegram (enable/disable, bot token, chat ID, photo/video, monthly topics, send test message), and view/toggle runtime logs.
- Secret masking: camera passwords, RTSP URL passwords, and the Telegram bot token are only shown as `****` plus the last 4 characters; the raw values are never sent to the browser.
- Per-camera Telegram notification pause: quick Pause/Resume button, optional send-only schedule by days of week and time range (Asia/Ho_Chi_Minh), and choice to keep recording locally while notifications are off.
- Optional monthly Telegram topics for forum supergroups: when enabled in the Telegram settings, a topic named `yyyy-MM` (Asia/Ho_Chi_Minh) is created on the first message of each month, all photos and videos for that month are sent to it, and topics older than the retention setting (months, default 2, 0 keeps all) are deleted. If topic creation fails (not a forum supergroup or bot lacks topic rights), messages fall back to the main chat. The test message also goes to the current month topic. Topic IDs are stored in `data/telegram-topics.json`.
- Motion detection supports two sources per camera: ONVIF events (default) and RTSP frame-diff for cameras without usable ONVIF events. Frame-diff is tested with EZVIZ TY2; ONVIF events are tested with EZVIZ H6c.
- No continuous recording, no persistent delivery queue.

## Requirements

- Node.js 20+ (tested on 20.19 and 22)
- `ffmpeg` and `ffprobe` in `PATH`
- Camera with RTSP and ONVIF enabled (EZVIZ app: LAN Live View / Local Service, create verification code; enable ONVIF if available)
- Telegram bot token and chat ID

## Setup

```sh
npm install
cp .env.example .env
```

Cameras, Telegram, retention, and storage are configured in the web UI. `.env` only needs the bootstrap values for the web server:

```dotenv
WEB_PASSWORD=change_me
WEB_PORT=8080
CAMERA_COUNT=0
TELEGRAM_ENABLED=false
```

- `WEB_PASSWORD` is required while the web UI is enabled. Set `WEB_PORT` if 8080 is already used; set `WEB_SESSION_SECRET` to keep login sessions across restarts (otherwise a random secret is generated each startup).
- `CAMERA_COUNT=0` skips env camera seeding and starts with no cameras; add cameras in the Cameras tab.
- `TELEGRAM_ENABLED=false` disables env Telegram seeding; configure Telegram in the Settings tab.

The web UI is served on `http://<host>:<WEB_PORT>` (default `8080`).

### Optional env seeding

`.env` can seed initial cameras, Telegram, retention, and video duration when `data/settings.json` does not exist yet:

```dotenv
CAMERA_COUNT=1
CAMERA_1_HOST=192.168.1.15
CAMERA_1_PORT=80
CAMERA_1_USERNAME=admin
CAMERA_1_PASSWORD=YOUR_VERIFICATION_CODE
CAMERA_1_RTSP_URL=rtsp://admin:YOUR_VERIFICATION_CODE@192.168.1.15:554/h264/ch1/main/av_stream
CAMERA_1_NAME=Lobby

TELEGRAM_ENABLED=true
TELEGRAM_BOT_TOKEN=123456:ABC...
TELEGRAM_CHAT_ID=123456789
```

Create a bot with @BotFather, send it a message, then read `chat.id` from `https://api.telegram.org/bot<TOKEN>/getUpdates`. `CAMERA_N_*` vars are required for each index up to `CAMERA_COUNT`; `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are required when Telegram is enabled.

### Web UI

- Cameras tab: add/edit/delete cameras, live status, quick Pause/Resume for Telegram notifications. The camera dialog sets notification pause, whether to keep recording locally while notifications are off, and an optional schedule (days of week plus start/end time, active window semantics in `Asia/Ho_Chi_Minh`).
- Media tab: browse snapshots and clips, filter by camera, date, and type.
- Settings tab: retention days, max storage GB, video duration, Telegram settings (including monthly topics), and test message button.
- Logs tab: stream runtime logs and toggle web log capture.
- Cameras, Telegram, retention, and video duration are saved to `data/settings.json`; `CAMERA_*`, `TELEGRAM_*`, `LOCAL_RETENTION_DAYS`, `MAX_STORAGE_GB`, and `VIDEO_DURATION_SECONDS` in `.env` only seed initial values when that file does not exist. Saved settings apply live without a restart. Leave password/token fields blank when editing to keep the saved values.

Telegram monthly topics need a forum supergroup (Topics enabled) where the bot can manage topics. Topic names are `yyyy-MM`; `topicRetentionMonths=0` keeps all topics. If topic creation fails, sending falls back to the main chat.

Build and run:

```sh
npm run build
npm start
```

For local capture-only testing without Telegram, disable Telegram in the Settings tab (or set `TELEGRAM_ENABLED=false` in `.env` when not using saved settings).

Run tests:

```sh
npm test
```

## Configuration

Runtime settings (web server, data dir, timeouts, capture flags) are read from `.env` on every start. Camera, Telegram, retention, storage, and video-duration vars are seeds used only when `data/settings.json` is missing.

| Variable | Default | Description |
|---|---|---|
| `CAMERA_COUNT` | `1` | Number of env-seeded cameras, 0-32; 0 skips env seeding and manages cameras in the web UI |
| `CAMERA_N_HOST` | required | Camera IP for ONVIF and RTSP |
| `CAMERA_N_PORT` | `80` | ONVIF HTTP port |
| `CAMERA_N_USERNAME` | required | ONVIF username (EZVIZ usually `admin`) |
| `CAMERA_N_PASSWORD` | required | ONVIF password / verification code |
| `CAMERA_N_RTSP_URL` | required | Full RTSP URL, hostname must match `CAMERA_N_HOST` |
| `CAMERA_N_NAME` | `Camera N` | Label used in captions and logs |
| `TELEGRAM_ENABLED` | `true` | Set `false` to disable all Telegram sending |
| `TELEGRAM_BOT_TOKEN` | required when enabled | Bot token |
| `TELEGRAM_CHAT_ID` | required when enabled | Target chat ID |
| `TELEGRAM_PHOTO_ENABLED` | `true` | Send snapshot on motion start |
| `TELEGRAM_VIDEO_ENABLED` | `true` | Send recorded clip after motion |
| `TELEGRAM_MONTHLY_TOPICS` | `false` | Use one forum topic per month (supergroup with Topics enabled) |
| `TELEGRAM_TOPIC_RETENTION_MONTHS` | `2` | Delete month topics older than this (0 keeps all) |
| `TELEGRAM_VIDEO_MAX_BYTES` | `52428800` | Max upload size (Telegram limit 50 MB) |
| `TELEGRAM_VIDEO_MAX_SECONDS` | `60` | Trim/transcode max duration |
| `TELEGRAM_UPLOAD_TIMEOUT_SECONDS` | `180` | Per-upload timeout |
| `VIDEO_ENABLED` | `true` | Record clips on motion |
| `VIDEO_DURATION_SECONDS` | `10` | Initial clip duration (editable in web UI) |
| `WEB_ENABLED` | `true` | Enable the web UI |
| `WEB_HOST` | `0.0.0.0` | Bind address |
| `WEB_PORT` | `8080` | HTTP port |
| `WEB_PASSWORD` | required when web enabled | Login password |
| `WEB_SESSION_SECRET` | empty | Cookie signing secret; if empty a random one is generated per startup (sessions reset on restart) |
| `KEEP_LOCAL_FILES` | `true` | Keep snapshots/clips under `DATA_DIR` |
| `LOCAL_RETENTION_DAYS` | `3` | Initial delete-old-files age, `0` = never (editable in web UI) |
| `MAX_STORAGE_GB` | `0` | Initial storage cap for recordings + snapshots + prepared, `0` = unlimited (editable in web UI) |
| `CLEANUP_INTERVAL_MINUTES` | `60` | Cleanup timer interval |
| `DATA_DIR` | `./data` | Root for recordings, snapshots, prepared videos |
| `RECONNECT_SECONDS` | `10` | ONVIF reconnect delay |
| `SNAPSHOT_TIMEOUT_SECONDS` | `20` | Snapshot ffmpeg timeout |

## Deployment

The service runs directly on Node (no Docker required). Install `ffmpeg` and `ffprobe`, copy the project, then install production dependencies:

```sh
npm ci --omit=dev
```

Local builds produce `dist/` (`npm run build`); `tests/` uses the local build too.

### System service (Raspberry Pi)

```sh
sudo apt install ffmpeg
# install Node 20+ (22 recommended), then
npm run build
sudo cp deploy/rtsp-tele.service /etc/systemd/system/rtsp-tele.service
sudo systemctl daemon-reload
sudo systemctl enable --now rtsp-tele
sudo journalctl -u rtsp-tele -f
```

Edit the unit file paths and `ExecStart` Node path before installing.

### User systemd service

`deploy/rtsp-tele-user.service` runs the service as the current user without root and expects the project in `~/rtsp-tele`. Enable lingering once so it starts at boot without a login session:

```sh
mkdir -p ~/.config/systemd/user
cp deploy/rtsp-tele-user.service ~/.config/systemd/user/rtsp-tele.service
systemctl --user daemon-reload
systemctl --user enable --now rtsp-tele
loginctl enable-linger "$USER"
systemctl --user status rtsp-tele
journalctl --user -u rtsp-tele -f
```

The web UI port comes from `WEB_PORT` in `.env` (default `8080`); change it if another service already uses that port. Settings persisted in `data/settings.json` override the seed values from `.env`. Keep only one instance running against the cameras to avoid duplicate Telegram notifications.

EZVIZ main streams are HEVC 2304x1296; recording uses stream copy so CPU cost is low, transcoding only happens for Telegram upload.

## Motion detection

Each camera uses one motion source, configurable in the camera dialog:

- `ONVIF events` (default): subscribe to `CellMotionDetector/Motion` from the camera. Tested with EZVIZ H6c.
- `RTSP frame-diff`: sample the RTSP stream with `ffmpeg` (default 3 fps, 160x90 grayscale) and compare consecutive frames. Choose it for cameras that do not expose reliable ONVIF motion events. Tested with EZVIZ TY2. A separate substream RTSP URL is optional; leaving it blank uses the main RTSP URL. Tunables: FPS 1-10, changed-pixel ratio threshold 0.1-100% (default 3%), pixel delta 5-120 (default 25), debounce 500-10000 ms (default 1500).

## Notes

- Notification schedule is an active window: Telegram is sent only on selected weekdays within the start/end time. An end time earlier than start time spans midnight. Times use `Asia/Ho_Chi_Minh`. When paused, notifications are skipped; recording locally still happens if `KEEP_LOCAL_FILES=true` and `recordWhilePaused` is enabled (default).
- `Keep recording locally while notifications are off` still requires `KEEP_LOCAL_FILES=true` to save files; with local saving disabled, capturing is skipped while notifications are paused.
- EZVIZ RTSP path observed on H6c: `rtsp://admin:CODE@IP:554/h264/ch1/main/av_stream` (substream: `/h264/ch1/sub/av_stream`). `/Streaming/Channels/101` also works.
- ONVIF events work on HTTP port 80 even when WS-Discovery port 3702 is closed.
- A clip recording is ignored while another clip for the same camera is still recording.
- ONVIF and RTSP credentials can differ on some devices; the `.env` uses one password for both.
