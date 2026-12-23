const loginView = document.getElementById("login-view");
const appView = document.getElementById("app-view");
const loginForm = document.getElementById("login-form");
const loginPassword = document.getElementById("login-password");
const loginError = document.getElementById("login-error");
const logoutButton = document.getElementById("logout-button");
const storageText = document.getElementById("storage-text");
const storageBar = document.getElementById("storage-bar");
const camerasBody = document.getElementById("cameras-body");
const camerasError = document.getElementById("cameras-error");
const mediaGrid = document.getElementById("media-grid");
const mediaEmpty = document.getElementById("media-empty");
const mediaError = document.getElementById("media-error");
const filterCamera = document.getElementById("filter-camera");
const filterDate = document.getElementById("filter-date");
const filterType = document.getElementById("filter-type");
const settingsForm = document.getElementById("settings-form");
const settingsStatus = document.getElementById("settings-status");
const telegramForm = document.getElementById("telegram-form");
const telegramStatus = document.getElementById("telegram-status");
const tgEnabled = document.getElementById("tg-enabled");
const tgPhoto = document.getElementById("tg-photo");
const tgVideo = document.getElementById("tg-video");
const tgToken = document.getElementById("tg-token");
const tgChatId = document.getElementById("tg-chat-id");
const tgTestButton = document.getElementById("tg-test-button");
const tgMonthlyTopics = document.getElementById("tg-monthly-topics");
const tgTopicRetentionLabel = document.getElementById("tg-topic-retention-label");
const tgTopicRetention = document.getElementById("tg-topic-retention");
const cameraDialog = document.getElementById("camera-dialog");
const cameraForm = document.getElementById("camera-form");
const cameraError = document.getElementById("camera-error");
const cameraMotionSource = document.getElementById("camera-motion-source");
const rtspMotionFields = document.getElementById("rtsp-motion-fields");
const cameraNotifyPaused = document.getElementById("camera-notify-paused");
const cameraRecordPaused = document.getElementById("camera-record-paused");
const cameraNotifyScheduleEnabled = document.getElementById("camera-notify-schedule-enabled");
const cameraNotifyScheduleFields = document.getElementById("camera-notify-schedule-fields");
const cameraNotifyStart = document.getElementById("camera-notify-start");
const cameraNotifyEnd = document.getElementById("camera-notify-end");
const cameraNotifyDays = document.getElementById("camera-notify-days");
const logsEnabledToggle = document.getElementById("logs-enabled-toggle");
const logsAutoToggle = document.getElementById("logs-auto-toggle");
const logsConsole = document.getElementById("logs-console");
const logsError = document.getElementById("logs-error");
const logsStatus = document.getElementById("logs-status");
const logsFilterCamera = document.getElementById("logs-filter-camera");
const logsFilterLevel = document.getElementById("logs-filter-level");
const loadMoreMediaButton = document.getElementById("load-more-media-button");
const snapshotDialog = document.getElementById("snapshot-dialog");
const snapshotTitle = document.getElementById("snapshot-title");
const snapshotStatus = document.getElementById("snapshot-status");
const snapshotError = document.getElementById("snapshot-error");
const snapshotPreview = document.getElementById("snapshot-preview");

const MEDIA_PAGE_SIZE = 24;

let state = null;
let editedCamera = null;
let refreshTimer = null;
let logsTimer = null;
let settingsDirty = false;
let telegramDirty = false;
let mediaItems = [];
let mediaShown = MEDIA_PAGE_SIZE;
let cachedLogs = [];
let snapshotObjectUrl = null;

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: options.body ? { "Content-Type": "application/json" } : {},
    ...options,
  });
  if (!response.ok) {
    let message = `${response.status}`;
    try {
      const body = await response.json();
      if (body.error) message = body.error;
    } catch {}
    if (response.status === 401 && path !== "/api/login") {
      showLogin();
      throw new Error("Unauthorized");
    }
    throw new Error(message);
  }
  if (response.status === 204) return null;
  return response.json();
}

function showLogin() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
  if (logsTimer) clearInterval(logsTimer);
  logsTimer = null;
  appView.hidden = true;
  loginView.hidden = false;
  loginPassword.value = "";
  loginPassword.focus();
}

function showApp() {
  loginView.hidden = true;
  appView.hidden = false;
  if (!refreshTimer) refreshTimer = setInterval(() => void refreshState(), 5000);
}

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}

function formatTime(value) {
  if (!value) return "-";
  return new Date(value).toLocaleString();
}

function setError(element, message) {
  if (!message) {
    element.hidden = true;
    element.textContent = "";
    return;
  }
  element.hidden = false;
  element.textContent = message;
}

async function refreshState() {
  try {
    state = await api("/api/state");
    renderState();
  } catch (error) {
    if (error.message !== "Unauthorized") setError(camerasError, error.message);
  }
}

function renderState() {
  renderStorage();
  renderCameras();
  renderSettings();
  renderTelegram();
}

function renderStorage() {
  const { usedBytes, maxBytes, files } = state.storage;
  const limit = formatBytes(maxBytes);
  storageText.textContent = maxBytes ? `${formatBytes(usedBytes)} / ${limit} (${files} files)` : `${formatBytes(usedBytes)} (${files} files)`;
  const ratio = maxBytes ? Math.min(1, usedBytes / maxBytes) : 0;
  storageBar.style.width = `${ratio * 100}%`;
  storageBar.classList.toggle("over", Boolean(maxBytes) && usedBytes >= maxBytes);
}

function renderCameras() {
  camerasBody.innerHTML = "";
  if (!state.cameras.length) {
    const row = document.createElement("tr");
    row.innerHTML = '<td colspan="8" class="muted">No cameras configured.</td>';
    camerasBody.append(row);
    return;
  }
  for (const camera of state.cameras) {
    const row = document.createElement("tr");
    const cells = [
      camera.name,
      `${camera.host}:${camera.port}`,
      camera.status,
      camera.motionSource || "onvif",
      camera.codec || "unknown",
      "",
      formatTime(camera.lastMotionAt),
    ];
    for (const text of cells) {
      const cell = document.createElement("td");
      cell.textContent = text;
      row.append(cell);
    }
    const statusBadge = document.createElement("span");
    statusBadge.className = `status ${camera.status}`;
    statusBadge.textContent = camera.status;
    row.children[2].textContent = "";
    row.children[2].append(statusBadge);
    if (camera.recording) {
      const rec = document.createElement("span");
      rec.className = "badge rec";
      rec.textContent = "REC";
      row.children[2].append(rec);
    }

    const sourceBadge = document.createElement("span");
    const src = camera.motionSource === "rtsp" ? "rtsp" : "onvif";
    sourceBadge.className = `badge ${src}`;
    sourceBadge.textContent = src;
    row.children[3].textContent = "";
    row.children[3].append(sourceBadge);

    const notifyCell = row.children[5];
    const pausedNow = Boolean(camera.notificationsPausedNow ?? camera.notificationsPaused);
    const notifyBadge = document.createElement("span");
    notifyBadge.className = `badge ${pausedNow ? "paused" : camera.notifySchedule?.enabled ? "scheduled" : "on"}`;
    notifyBadge.textContent = pausedNow ? "Paused" : camera.notifySchedule?.enabled ? "Scheduled" : "On";
    notifyBadge.title = pausedNow
      ? camera.notificationsPaused
        ? "Paused manually"
        : "Outside notification schedule"
      : camera.notifySchedule?.enabled
        ? "Inside notification schedule"
        : "Notifications on";
    notifyCell.append(notifyBadge);

    const actions = document.createElement("td");
    actions.className = "actions";
    const snap = document.createElement("button");
    snap.type = "button";
    snap.className = "ghost";
    snap.textContent = "Snapshot";
    snap.addEventListener("click", () => void openSnapshotPreview(camera));
    const pause = document.createElement("button");
    pause.type = "button";
    pause.className = "ghost";
    pause.textContent = camera.notificationsPaused ? "Resume" : "Pause";
    pause.title = "Pause or resume Telegram notifications for this camera";
    pause.addEventListener("click", () => void toggleCameraPause(camera));
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "ghost";
    edit.textContent = "Edit";
    edit.addEventListener("click", () => openCameraDialog(camera));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger";
    remove.textContent = "Delete";
    remove.addEventListener("click", () => void removeCamera(camera));
    actions.append(snap, pause, edit, remove);
    row.append(actions);
    camerasBody.append(row);
  }
  syncCameraFilter();
}

async function toggleCameraPause(camera) {
  setError(camerasError, "");
  try {
    await api(`/api/cameras/${encodeURIComponent(camera.id)}/pause`, {
      method: "POST",
      body: JSON.stringify({ paused: !camera.notificationsPaused }),
    });
    await refreshState();
  } catch (error) {
    if (error.message !== "Unauthorized") setError(camerasError, error.message);
  }
}

function cameraMeta(cameraId) {
  const list = state?.cameras || [];
  const idx = list.findIndex((cam) => cam.id === cameraId);
  if (idx >= 0) {
    return { name: list[idx].name, colorClass: `cam-${idx % 4}` };
  }
  return { name: cameraId, colorClass: "" };
}

function syncCameraFilter() {
  const selectedMedia = filterCamera.value;
  filterCamera.innerHTML = '<option value="">All cameras</option>';
  const selectedLogs = logsFilterCamera.value;
  logsFilterCamera.innerHTML = '<option value="">All cameras</option>';
  for (const camera of state.cameras) {
    const option = document.createElement("option");
    option.value = camera.id;
    option.textContent = camera.name;
    filterCamera.append(option);

    const logOption = document.createElement("option");
    logOption.value = camera.name;
    logOption.textContent = camera.name;
    logsFilterCamera.append(logOption);
  }
  if ([...filterCamera.options].some((option) => option.value === selectedMedia)) filterCamera.value = selectedMedia;
  if ([...logsFilterCamera.options].some((option) => option.value === selectedLogs)) logsFilterCamera.value = selectedLogs;
}

async function openSnapshotPreview(camera) {
  if (snapshotObjectUrl) {
    URL.revokeObjectURL(snapshotObjectUrl);
    snapshotObjectUrl = null;
  }
  snapshotTitle.textContent = `Snapshot — ${camera.name}`;
  snapshotStatus.textContent = "Capturing from RTSP main stream...";
  setError(snapshotError, "");
  snapshotPreview.hidden = true;
  snapshotPreview.removeAttribute("src");
  snapshotDialog.showModal();
  try {
    const response = await fetch(`/api/cameras/${encodeURIComponent(camera.id)}/snapshot`, { cache: "no-store" });
    if (response.status === 401) {
      snapshotDialog.close();
      showLogin();
      return;
    }
    if (!response.ok) {
      let message = `${response.status}`;
      try {
        const body = await response.json();
        if (body.error) message = body.error;
      } catch {}
      throw new Error(message);
    }
    const blob = await response.blob();
    snapshotObjectUrl = URL.createObjectURL(blob);
    snapshotPreview.src = snapshotObjectUrl;
    snapshotPreview.hidden = false;
    snapshotStatus.textContent = `Captured at ${new Date().toLocaleTimeString()} (${formatBytes(blob.size)})`;
  } catch (error) {
    snapshotStatus.textContent = "";
    setError(snapshotError, error.message);
  }
}

function renderSettings(force = false) {
  if (settingsDirty && !force) return;
  const { retentionDays, maxStorageGb, videoDurationSeconds } = state.settings;
  document.getElementById("retention-days").value = retentionDays;
  document.getElementById("max-storage-gb").value = maxStorageGb;
  document.getElementById("video-duration").value = videoDurationSeconds;
}

function renderTelegram(force = false) {
  if (!state.telegram || (telegramDirty && !force)) return;
  tgEnabled.checked = Boolean(state.telegram.enabled);
  tgPhoto.checked = Boolean(state.telegram.photo);
  tgVideo.checked = Boolean(state.telegram.video);
  tgMonthlyTopics.checked = Boolean(state.telegram.monthlyTopics);
  tgTopicRetention.value = String(state.telegram.topicRetentionMonths ?? 2);
  syncTopicFields();
  tgChatId.value = state.telegram.chatId || "";
  tgToken.value = "";
  tgToken.placeholder = state.telegram.hasToken
    ? `Current: ${state.telegram.tokenHint || "****"} (leave blank to keep current)`
    : "123456:ABC...";
}

async function saveTelegram(event) {
  event.preventDefault();
  telegramStatus.textContent = "";
  const payload = {
    enabled: tgEnabled.checked,
    photo: tgPhoto.checked,
    video: tgVideo.checked,
    monthlyTopics: tgMonthlyTopics.checked,
    topicRetentionMonths: Number(tgTopicRetention.value),
    chatId: tgChatId.value.trim(),
  };
  const token = tgToken.value.trim();
  if (token) payload.token = token;
  try {
    await api("/api/telegram", { method: "PUT", body: JSON.stringify(payload) });
    telegramDirty = false;
    telegramStatus.textContent = "Telegram settings saved and applied live.";
    await refreshState();
    renderTelegram(true);
  } catch (error) {
    telegramStatus.textContent = `Save failed: ${error.message}`;
  }
}

async function testTelegram() {
  telegramStatus.textContent = "Sending test message...";
  tgTestButton.disabled = true;
  const payload = { chatId: tgChatId.value.trim() };
  const token = tgToken.value.trim();
  if (token) payload.token = token;
  try {
    await api("/api/telegram/test", { method: "POST", body: JSON.stringify(payload) });
    telegramStatus.textContent = "Test message sent!";
  } catch (error) {
    telegramStatus.textContent = `Test failed: ${error.message}`;
  } finally {
    tgTestButton.disabled = false;
  }
}

function syncTopicFields() {
  tgTopicRetentionLabel.hidden = !tgMonthlyTopics.checked;
}

function syncMotionFields() {
  rtspMotionFields.hidden = cameraMotionSource.value !== "rtsp";
}

function syncNotifyFields() {
  cameraNotifyScheduleFields.hidden = !cameraNotifyScheduleEnabled.checked;
}

function selectedNotifyDays() {
  return [...cameraNotifyDays.querySelectorAll("input[type=checkbox]:checked")].map((input) => Number(input.value));
}

function openCameraDialog(camera) {
  editedCamera = camera || null;
  document.getElementById("camera-dialog-title").textContent = camera ? "Edit camera" : "Add camera";
  document.getElementById("camera-id").value = camera?.id || "";
  document.getElementById("camera-name").value = camera?.name || "";
  document.getElementById("camera-host").value = camera?.host || "";
  document.getElementById("camera-port").value = camera?.port ?? 80;
  document.getElementById("camera-username").value = camera?.username || "admin";
  document.getElementById("camera-password").value = "";
  document.getElementById("camera-password").placeholder = camera?.passwordHint
    ? `Current: ${camera.passwordHint} (leave blank to keep current)`
    : "";
  document.getElementById("camera-rtsp").value = "";
  document.getElementById("camera-rtsp").placeholder = camera
    ? `Leave blank to keep current (${camera.rtspUrl || "rtsp://..."})`
    : "rtsp://admin:code@192.168.1.15:554/h264/ch1/main/av_stream";
  cameraMotionSource.value = camera?.motionSource || "onvif";
  document.getElementById("camera-motion-rtsp").value = "";
  document.getElementById("camera-motion-rtsp").placeholder = camera?.motionRtspUrl
    ? `Leave blank to keep current (${camera.motionRtspUrl})`
    : "Leave blank to use main RTSP URL";
  document.getElementById("camera-motion-fps").value = camera?.motionFps ?? 3;
  document.getElementById("camera-motion-threshold").value = ((camera?.motionThreshold ?? 0.03) * 100).toFixed(1).replace(/\.0$/, "");
  document.getElementById("camera-motion-delta").value = camera?.motionPixelDelta ?? 25;
  document.getElementById("camera-motion-debounce").value = camera?.motionDebounceMs ?? 1500;
  const schedule = camera?.notifySchedule || { enabled: false, days: [1, 2, 3, 4, 5, 6, 7], start: "08:00", end: "22:00" };
  cameraNotifyPaused.checked = Boolean(camera?.notificationsPaused);
  cameraRecordPaused.checked = camera?.recordWhilePaused ?? true;
  cameraNotifyScheduleEnabled.checked = Boolean(schedule.enabled);
  cameraNotifyStart.value = schedule.start || "08:00";
  cameraNotifyEnd.value = schedule.end || "22:00";
  for (const input of cameraNotifyDays.querySelectorAll("input[type=checkbox]")) {
    input.checked = (schedule.days || [1, 2, 3, 4, 5, 6, 7]).includes(Number(input.value));
  }
  syncMotionFields();
  syncNotifyFields();
  setError(cameraError, "");
  cameraDialog.showModal();
}

async function saveCamera(event) {
  event.preventDefault();
  setError(cameraError, "");
  const motionRtspInput = document.getElementById("camera-motion-rtsp").value.trim();
  const payload = {
    name: document.getElementById("camera-name").value.trim(),
    host: document.getElementById("camera-host").value.trim(),
    port: Number(document.getElementById("camera-port").value),
    username: document.getElementById("camera-username").value.trim(),
    password: document.getElementById("camera-password").value,
    rtspUrl: document.getElementById("camera-rtsp").value.trim(),
    motionSource: cameraMotionSource.value,
    motionFps: Number(document.getElementById("camera-motion-fps").value),
    motionThreshold: Number(document.getElementById("camera-motion-threshold").value) / 100,
    motionPixelDelta: Number(document.getElementById("camera-motion-delta").value),
    motionDebounceMs: Number(document.getElementById("camera-motion-debounce").value),
    notificationsPaused: cameraNotifyPaused.checked,
    recordWhilePaused: cameraRecordPaused.checked,
    notifySchedule: {
      enabled: cameraNotifyScheduleEnabled.checked,
      days: selectedNotifyDays(),
      start: cameraNotifyStart.value || "08:00",
      end: cameraNotifyEnd.value || "22:00",
    },
  };
  if (motionRtspInput || !editedCamera?.motionRtspUrl) {
    payload.motionRtspUrl = motionRtspInput;
  }
  try {
    if (editedCamera) {
      await api(`/api/cameras/${encodeURIComponent(editedCamera.id)}`, { method: "PUT", body: JSON.stringify(payload) });
    } else {
      await api("/api/cameras", { method: "POST", body: JSON.stringify(payload) });
    }
    cameraDialog.close();
    await refreshState();
  } catch (error) {
    setError(cameraError, error.message);
  }
}

async function removeCamera(camera) {
  if (!confirm(`Delete camera "${camera.name}"?`)) return;
  try {
    await api(`/api/cameras/${encodeURIComponent(camera.id)}`, { method: "DELETE" });
    await refreshState();
  } catch (error) {
    setError(camerasError, error.message);
  }
}

async function saveSettings(event) {
  event.preventDefault();
  settingsStatus.textContent = "";
  try {
    await api("/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        retentionDays: Number(document.getElementById("retention-days").value),
        maxStorageGb: Number(document.getElementById("max-storage-gb").value),
        videoDurationSeconds: Number(document.getElementById("video-duration").value),
      }),
    });
    settingsDirty = false;
    settingsStatus.textContent = "Settings saved and cleanup ran.";
    await refreshState();
    renderSettings(true);
  } catch (error) {
    settingsStatus.textContent = `Save failed: ${error.message}`;
  }
}

function mediaItemUrl(item) {
  return `/media/${item.relativePath.split("/").map(encodeURIComponent).join("/")}`;
}

async function loadMedia() {
  setError(mediaError, "");
  const params = new URLSearchParams();
  if (filterCamera.value) params.set("camera", filterCamera.value);
  if (filterDate.value) params.set("date", filterDate.value);
  if (filterType.value) params.set("type", filterType.value);
  try {
    mediaItems = await api(`/api/media?${params.toString()}`);
    mediaShown = MEDIA_PAGE_SIZE;
    renderMedia();
  } catch (error) {
    if (error.message !== "Unauthorized") setError(mediaError, error.message);
  }
}

function renderMedia() {
  mediaGrid.innerHTML = "";
  mediaEmpty.hidden = mediaItems.length > 0;
  const visible = mediaItems.slice(0, mediaShown);
  for (const item of visible) {
    const card = document.createElement("div");
    card.className = "media-card";
    const url = mediaItemUrl(item);
    const cam = cameraMeta(item.cameraId);

    const thumb = document.createElement("div");
    thumb.className = "media-thumb";

    if (item.type === "snapshots") {
      const image = document.createElement("img");
      image.loading = "lazy";
      image.src = url;
      image.alt = `${cam.name} ${item.name}`;
      image.addEventListener("error", () => {
        image.replaceWith(Object.assign(document.createElement("div"), {
          className: "muted",
          textContent: "Image unavailable",
          style: "padding: 16px; text-align: center;",
        }));
      });
      thumb.append(image);
    } else {
      const video = document.createElement("video");
      video.controls = true;
      video.preload = "metadata";
      video.src = url;
      thumb.append(video);
    }

    const camBadge = document.createElement("span");
    camBadge.className = `badge cam-tag ${cam.colorClass}`;
    camBadge.textContent = cam.name;
    card.append(thumb);

    const meta = document.createElement("div");
    meta.className = "meta";

    const topRow = document.createElement("div");
    topRow.className = "media-row";
    const leftGroup = document.createElement("div");
    leftGroup.className = "media-tags";
    const kindTag = document.createElement("span");
    kindTag.className = "media-kind";
    kindTag.textContent = item.type === "snapshots" ? "Photo" : "Video";
    leftGroup.append(camBadge, kindTag);

    const rightGroup = document.createElement("div");
    rightGroup.className = "media-actions";
    if (item.type !== "snapshots") {
      const transcode = document.createElement("button");
      transcode.type = "button";
      transcode.className = "ghost link-btn";
      transcode.textContent = "H.264";
      transcode.title = "Transcode this clip to H.264 720p for browsers without HEVC support";
      transcode.addEventListener("click", () => {
        const video = thumb.querySelector("video");
        if (!video) return;
        video.src = `${url}?transcode=1`;
        video.play().catch(() => {});
      });
      rightGroup.append(transcode);
    }
    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "Open";
    link.title = item.name;
    rightGroup.append(link);
    topRow.append(leftGroup, rightGroup);

    const details = document.createElement("div");
    details.className = "muted media-sub";
    details.title = item.name;
    details.textContent = `${formatTime(item.mtimeMs)} • ${formatBytes(item.size)}`;

    meta.append(topRow, details);
    card.append(meta);
    mediaGrid.append(card);
  }
  const remaining = mediaItems.length - visible.length;
  loadMoreMediaButton.hidden = remaining <= 0;
  if (remaining > 0) {
    loadMoreMediaButton.textContent = `Load more (${remaining} remaining)`;
  }
}

const VALID_TABS = new Set(["cameras", "media", "settings", "logs"]);

function tabFromLocation() {
  const hash = window.location.hash.replace(/^#/, "");
  return VALID_TABS.has(hash) ? hash : "cameras";
}

function stopLogsPolling() {
  if (logsTimer) {
    clearInterval(logsTimer);
    logsTimer = null;
  }
}

function startLogsPolling() {
  stopLogsPolling();
  if (!logsAutoToggle.checked) return;
  if (tabFromLocation() !== "logs") return;
  logsTimer = setInterval(() => void loadLogs(), 2000);
}

function renderLogs() {
  const camFilter = logsFilterCamera.value.toLowerCase();
  const levelFilter = logsFilterLevel.value;
  const filtered = cachedLogs.filter((entry) => {
    if (levelFilter === "error" && entry.level !== "error") return false;
    if (camFilter && !entry.message.toLowerCase().includes(camFilter)) return false;
    return true;
  });
  const atBottom = logsConsole.scrollHeight - logsConsole.scrollTop - logsConsole.clientHeight < 40;
  logsConsole.innerHTML = "";
  if (!filtered.length) {
    const empty = document.createElement("div");
    empty.className = "log-line muted";
    empty.textContent = logsEnabledToggle.checked ? "No matching logs." : "Logs are disabled.";
    logsConsole.append(empty);
    return;
  }
  for (const entry of filtered) {
    const line = document.createElement("div");
    line.className = `log-line ${entry.level}`;
    const ts = document.createElement("span");
    ts.className = "ts";
    ts.textContent = entry.ts.replace("T", " ").slice(0, 19);
    line.append(ts, document.createTextNode(entry.message));
    logsConsole.append(line);
  }
  if (atBottom) logsConsole.scrollTop = logsConsole.scrollHeight;
}

async function loadLogs() {
  setError(logsError, "");
  try {
    const data = await api("/api/logs");
    cachedLogs = data.logs;
    logsEnabledToggle.checked = Boolean(data.enabled);
    logsStatus.textContent = data.enabled
      ? `Showing ${data.logs.length} recent entries.`
      : "Web log capture is paused.";
    renderLogs();
  } catch (error) {
    if (error.message !== "Unauthorized") setError(logsError, error.message);
  }
}

function switchTab(name, { updateUrl = true } = {}) {
  const target = VALID_TABS.has(name) ? name : "cameras";
  for (const tab of document.querySelectorAll(".tab")) tab.classList.toggle("active", tab.dataset.tab === target);
  document.getElementById("tab-cameras").hidden = target !== "cameras";
  document.getElementById("tab-media").hidden = target !== "media";
  document.getElementById("tab-settings").hidden = target !== "settings";
  document.getElementById("tab-logs").hidden = target !== "logs";
  if (updateUrl && window.location.hash !== `#${target}`) {
    history.pushState(null, "", `#${target}`);
  }
  stopLogsPolling();
  if (target === "media") void loadMedia();
  if (target === "logs") {
    void loadLogs();
    startLogsPolling();
  }
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  setError(loginError, "");
  try {
    await api("/api/login", { method: "POST", body: JSON.stringify({ password: loginPassword.value }) });
    showApp();
    await refreshState();
    switchTab(tabFromLocation(), { updateUrl: false });
  } catch (error) {
    setError(loginError, error.message);
  }
});

logoutButton.addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST" });
  } catch {}
  showLogin();
});

document.getElementById("add-camera-button").addEventListener("click", () => openCameraDialog(null));
document.getElementById("camera-cancel").addEventListener("click", () => cameraDialog.close());
cameraMotionSource.addEventListener("change", syncMotionFields);
cameraNotifyScheduleEnabled.addEventListener("change", syncNotifyFields);
cameraForm.addEventListener("submit", (event) => void saveCamera(event));
settingsForm.addEventListener("input", () => { settingsDirty = true; });
settingsForm.addEventListener("submit", (event) => void saveSettings(event));
telegramForm.addEventListener("input", () => { telegramDirty = true; });
telegramForm.addEventListener("change", () => { telegramDirty = true; syncTopicFields(); });
telegramForm.addEventListener("submit", (event) => void saveTelegram(event));
tgTestButton.addEventListener("click", () => void testTelegram());
for (const tab of document.querySelectorAll(".tab")) tab.addEventListener("click", () => switchTab(tab.dataset.tab));
window.addEventListener("hashchange", () => switchTab(tabFromLocation(), { updateUrl: false }));
filterCamera.addEventListener("change", () => void loadMedia());
filterDate.addEventListener("change", () => void loadMedia());
filterType.addEventListener("change", () => void loadMedia());
document.getElementById("refresh-media-button").addEventListener("click", () => void loadMedia());
loadMoreMediaButton.addEventListener("click", () => {
  mediaShown += MEDIA_PAGE_SIZE;
  renderMedia();
});
document.getElementById("snapshot-close").addEventListener("click", () => snapshotDialog.close());
snapshotDialog.addEventListener("close", () => {
  if (snapshotObjectUrl) {
    URL.revokeObjectURL(snapshotObjectUrl);
    snapshotObjectUrl = null;
  }
});
document.getElementById("refresh-logs-button").addEventListener("click", () => void loadLogs());
logsFilterCamera.addEventListener("change", () => renderLogs());
logsFilterLevel.addEventListener("change", () => renderLogs());
document.getElementById("clear-logs-button").addEventListener("click", async () => {
  try {
    await api("/api/logs", { method: "DELETE" });
    await loadLogs();
  } catch (error) {
    if (error.message !== "Unauthorized") setError(logsError, error.message);
  }
});
logsEnabledToggle.addEventListener("change", async () => {
  try {
    await api("/api/logs", { method: "PUT", body: JSON.stringify({ enabled: logsEnabledToggle.checked }) });
    await loadLogs();
  } catch (error) {
    if (error.message !== "Unauthorized") setError(logsError, error.message);
  }
});
logsAutoToggle.addEventListener("change", () => startLogsPolling());

void (async () => {
  try {
    state = await api("/api/state");
    renderState();
    showApp();
    switchTab(tabFromLocation(), { updateUrl: false });
  } catch {
    showLogin();
  }
})();
