import {
  APP_PRESETS, DAY_NAMES, PROOF_TYPES, RepCounter,
  dateKey, describeDays, describeNext, dueOccurrence, nextOccurrence,
  parseKeywords, parseRelayLines, pcVerdict, randomId, validateTask, pad2,
} from './lib.js';

const STORE_KEY = 'ontrack.v1';
const DEFAULT_SERVER = 'https://ntfy.sh';
const PC_CHECK_EVERY_MS = 6000;       // while ringing
const PC_MONITOR_EVERY_MS = 60000;    // during a session
const PC_MISSES_BEFORE_RERING = 2;
const GIVE_UP_HOLD_MS = 10000;

const $ = (s) => document.querySelector(s);

// ---------- state ----------
function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && Array.isArray(s.tasks)) return s;
  } catch { /* fall through */ }
  return {
    tasks: [],
    history: [],
    settings: { server: DEFAULT_SERVER, topic: `ontrack-${randomId(16)}`, keepAwake: true },
    active: null,
  };
}
const state = loadState();
const save = () => localStorage.setItem(STORE_KEY, JSON.stringify(state));
save();

const taskById = (id) => state.tasks.find((t) => t.id === id);

function logHistory(entry) {
  state.history.unshift({ at: Date.now(), ...entry });
  state.history = state.history.slice(0, 50);
  save();
  renderHistory();
}

// ---------- relay (phone <-> PC agent via ntfy) ----------
const relayUrl = () => `${state.settings.server.replace(/\/+$/, '')}/${encodeURIComponent(state.settings.topic)}`;

async function checkPc(keywords, timeoutMs = 9000) {
  const id = randomId(8);
  const sentAt = Date.now();
  try {
    await fetch(relayUrl(), {
      method: 'POST',
      body: JSON.stringify({ kind: 'check', id, apps: keywords, ts: sentAt }),
    });
  } catch {
    return { error: 'Phone is offline or the relay server is unreachable.' };
  }
  const since = Math.floor(sentAt / 1000) - 5;
  while (Date.now() - sentAt < timeoutMs) {
    await new Promise((r) => setTimeout(r, 1500));
    try {
      const res = await fetch(`${relayUrl()}/json?poll=1&since=${since}`);
      const reply = parseRelayLines(await res.text()).find((m) => m.kind === 'status' && m.re === id);
      if (reply) {
        setPcPill(true, reply.host);
        return { reply };
      }
    } catch { /* keep trying until timeout */ }
  }
  setPcPill(false);
  return { reply: null };
}

function setPcPill(online, host) {
  const pill = $('#pcStatus');
  pill.classList.toggle('ok', online);
  pill.classList.toggle('bad', !online);
  pill.textContent = online ? `PC: online${host ? ` (${host})` : ''}` : 'PC: no answer';
}

// ---------- alarm sound ----------
function makeAlarmWav() {
  const rate = 22050;
  const pattern = [[880, 0.16], [0, 0.08], [880, 0.16], [0, 0.08], [1175, 0.22], [0, 0.6]];
  const total = pattern.reduce((s, [, d]) => s + d, 0);
  const n = Math.floor(rate * total);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  let i = 0;
  for (const [freq, dur] of pattern) {
    const len = Math.floor(rate * dur);
    for (let k = 0; k < len && i < n; k++, i++) {
      const env = Math.min(1, k / 200, (len - k) / 200);
      const sample = freq ? Math.sign(Math.sin((2 * Math.PI * freq * k) / rate)) * 0.6 * env : 0;
      v.setInt16(44 + i * 2, sample * 32767, true);
    }
  }
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

const audio = $('#alarmAudio');
audio.src = makeAlarmWav();
let audioUnlocked = false;

async function unlockAudio() {
  if (audioUnlocked) return;
  try {
    audio.muted = true;
    await audio.play();
    audio.pause();
    audio.currentTime = 0;
    audio.muted = false;
    audioUnlocked = true;
    $('#armBanner').hidden = true;
  } catch {
    $('#armBanner').hidden = false;
  }
}

let vibrateTimer = null;
let notifyTimer = null;

function startRinging(title) {
  audio.volume = 1;
  audio.play().catch(() => { $('#armBanner').hidden = false; });
  if (navigator.vibrate) {
    navigator.vibrate([800, 400, 800, 400, 800]);
    clearInterval(vibrateTimer);
    vibrateTimer = setInterval(() => navigator.vibrate([800, 400, 800, 400, 800]), 4000);
  }
  clearInterval(notifyTimer);
  notify(title);
  notifyTimer = setInterval(() => notify(title), 30000);
  document.title = `⏰ ${title}`;
}

function stopRinging() {
  audio.pause();
  audio.currentTime = 0;
  clearInterval(vibrateTimer);
  clearInterval(notifyTimer);
  if (navigator.vibrate) navigator.vibrate(0);
  document.title = 'OnTrack';
}

async function notify(title) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const opts = {
    body: 'Prove you started to stop the alarm.',
    tag: 'ontrack-alarm',
    renotify: true,
    requireInteraction: true,
    vibrate: [800, 400, 800],
    icon: 'icon.svg',
  };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(`⏰ ${title}`, opts);
    else new Notification(`⏰ ${title}`, opts);
  } catch { /* notifications are best effort */ }
}

// ---------- wake lock ----------
let wakeLock = null;
async function updateWakeLock() {
  const want = state.settings.keepAwake || state.active;
  if (want && document.visibilityState === 'visible' && 'wakeLock' in navigator && !wakeLock) {
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch { /* not allowed right now */ }
  } else if (!want && wakeLock) {
    wakeLock.release();
    wakeLock = null;
  }
}

// ---------- alarm / session flow ----------
let motionHandler = null;
let pcLoopBusy = false;
let lastPcCheck = 0;

function fireAlarm(task, occ) {
  task.lastFired = occ.key;
  state.active = {
    taskId: task.id, key: occ.key, firedAt: Date.now(),
    phase: 'ringing', reason: 'start', misses: 0,
  };
  save();
  renderTasks();
  showAlarm();
}

function showAlarm() {
  const a = state.active;
  const task = taskById(a?.taskId);
  if (!a || !task) { state.active = null; save(); return hideAlarm(); }
  const el = $('#alarm');
  el.hidden = false;
  el.classList.toggle('ringing', a.phase === 'ringing');
  el.classList.toggle('session', a.phase === 'session');
  $('#alarmTitle').textContent = task.name;

  if (a.phase === 'ringing') {
    $('#alarmKicker').textContent = a.reason === 'relapse' ? 'YOU LEFT YOUR TASK' : 'IT’S TIME';
    $('#alarmSub').textContent = proofInstruction(task);
    $('#sessionArea').hidden = true;
    $('#proofArea').hidden = false;
    renderProof(task);
    startRinging(task.name);
  } else {
    stopRinging();
    stopMotion();
    $('#alarmKicker').textContent = 'IN PROGRESS';
    $('#alarmSub').textContent = task.proof === 'pc' && task.monitor
      ? 'Your PC is being checked every minute. Close the app and the alarm comes back.'
      : 'Stay with it.';
    $('#proofArea').hidden = true;
    $('#proofArea').innerHTML = '';
    $('#proofStatus').textContent = '';
    $('#sessionArea').hidden = false;
    tickSession();
  }
  updateWakeLock();
}

function hideAlarm() {
  stopRinging();
  stopMotion();
  $('#alarm').hidden = true;
  $('#proofArea').innerHTML = '';
  updateWakeLock();
}

function proofInstruction(task) {
  switch (task.proof) {
    case 'pc': return 'Turn on your PC and open your app. The alarm stops when your PC confirms it.';
    case 'motion': return `Grab your phone and do ${task.reps} reps to stop the alarm.`;
    case 'photo': return 'Take a live photo showing you’re starting.';
    case 'phrase': return 'Type your commitment exactly to stop the alarm.';
    default: return '';
  }
}

function setProofStatus(text, ok) {
  const p = $('#proofStatus');
  p.textContent = text;
  p.className = `proof-status ${ok === true ? 'ok' : ok === false ? 'bad' : ''}`;
}

function renderProof(task) {
  const area = $('#proofArea');
  area.innerHTML = '';
  setProofStatus('');

  if (task.proof === 'pc') {
    const btn = document.createElement('button');
    btn.className = 'primary big';
    btn.textContent = 'Check my PC now';
    btn.onclick = () => runPcCheck(true);
    area.append(btn);
    setProofStatus('Checking your PC automatically…');
    runPcCheck(true);
  }

  if (task.proof === 'motion') {
    const counter = document.createElement('div');
    counter.className = 'counter';
    counter.textContent = `0 / ${task.reps}`;
    const btn = document.createElement('button');
    btn.className = 'primary big';
    btn.textContent = 'Start counting reps';
    btn.onclick = async () => {
      if (typeof DeviceMotionEvent?.requestPermission === 'function') {
        try {
          if (await DeviceMotionEvent.requestPermission() !== 'granted') {
            return setProofStatus('Motion access was denied. Allow it in Settings.', false);
          }
        } catch { /* older iOS */ }
      }
      btn.hidden = true;
      startMotion(task, counter);
    };
    area.append(counter, btn);
  }

  if (task.proof === 'photo') {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.capture = 'environment';
    input.hidden = true;
    const btn = document.createElement('button');
    btn.className = 'primary big';
    btn.textContent = '📷 Take photo';
    btn.onclick = () => input.click();
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      const ageMin = (Date.now() - file.lastModified) / 60000;
      if (ageMin > 5) return setProofStatus('That photo is old. Take a new one with the camera.', false);
      const thumb = await makeThumb(file);
      proofPassed(`photo proof`, thumb);
    };
    area.append(btn, input);
  }

  if (task.proof === 'phrase') {
    const target = document.createElement('p');
    target.innerHTML = `<strong></strong>`;
    target.firstChild.textContent = `“${task.phrase}”`;
    const input = document.createElement('input');
    input.autocomplete = 'off';
    input.setAttribute('autocapitalize', 'off');
    input.placeholder = 'Type it here';
    input.onpaste = (e) => e.preventDefault();
    input.oninput = () => {
      if (input.value.trim().toLowerCase() === task.phrase.trim().toLowerCase()) proofPassed('typed commitment');
    };
    area.append(target, input);
  }
}

async function runPcCheck(manual) {
  const a = state.active;
  const task = taskById(a?.taskId);
  if (!task || task.proof !== 'pc' || pcLoopBusy) return;
  pcLoopBusy = true;
  lastPcCheck = Date.now();
  if (manual && a.phase === 'ringing') setProofStatus('Asking your PC…');
  const { reply, error } = await checkPc(task.apps);
  pcLoopBusy = false;
  if (state.active !== a) return; // alarm ended meanwhile

  const verdict = error ? { ok: false, text: error } : pcVerdict(reply, task.apps);
  if (a.phase === 'ringing') {
    if (verdict.ok) proofPassed(verdict.text);
    else setProofStatus(verdict.text, false);
  } else if (a.phase === 'session') {
    if (verdict.ok) {
      a.misses = 0;
      $('#sessionNote').textContent = `Last check ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}: ✓ ${verdict.text}`;
    } else {
      a.misses++;
      $('#sessionNote').textContent = `Last check failed (${a.misses}/${PC_MISSES_BEFORE_RERING}): ${verdict.text}`;
      if (a.misses >= PC_MISSES_BEFORE_RERING) {
        a.phase = 'ringing';
        a.reason = 'relapse';
        logHistory({ taskId: task.id, name: task.name, outcome: 'skipped', note: 'left the app during session' });
        save();
        showAlarm();
        return;
      }
    }
    save();
  }
}

function startMotion(task, counterEl) {
  const rc = new RepCounter();
  setProofStatus('Move! Each squat / jumping jack counts as one rep.');
  let sawData = false;
  motionHandler = (e) => {
    const g = e.accelerationIncludingGravity;
    if (!g || g.x == null) return;
    sawData = true;
    const mag = Math.hypot(g.x, g.y, g.z);
    if (rc.push(mag, e.timeStamp || performance.now())) {
      counterEl.textContent = `${rc.count} / ${task.reps}`;
      if (rc.count >= task.reps) proofPassed(`${rc.count} reps`);
    }
  };
  window.addEventListener('devicemotion', motionHandler);
  setTimeout(() => {
    if (!sawData && motionHandler) setProofStatus('No motion sensor data. This proof needs a phone with a motion sensor.', false);
  }, 3000);
}

function stopMotion() {
  if (motionHandler) window.removeEventListener('devicemotion', motionHandler);
  motionHandler = null;
}

function proofPassed(note, photo) {
  const a = state.active;
  const task = taskById(a?.taskId);
  if (!a || !task || a.phase !== 'ringing') return;
  stopMotion();
  const wasRelapse = a.reason === 'relapse';
  if (!wasRelapse) logHistory({ taskId: task.id, name: task.name, outcome: 'started', note, photo, lateMin: Math.round((Date.now() - a.firedAt) / 60000) });
  setProofStatus(`✓ ${note}`, true);

  if (task.duration > 0) {
    a.phase = 'session';
    a.misses = 0;
    if (!a.sessionEnd) {
      a.sessionStart = Date.now();
      a.sessionEnd = Date.now() + task.duration * 60000;
    }
    save();
    showAlarm();
  } else {
    state.active = null;
    save();
    stopRinging();
    setTimeout(hideAlarm, 1200);
  }
}

function tickSession() {
  const a = state.active;
  if (!a || a.phase !== 'session') return;
  const left = Math.max(0, a.sessionEnd - Date.now());
  const m = Math.floor(left / 60000);
  const s = Math.floor((left % 60000) / 1000);
  $('#sessionClock').textContent = m >= 60 ? `${Math.floor(m / 60)}:${pad2(m % 60)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
  if (left === 0) finishSession(true);
}

function finishSession(complete) {
  const a = state.active;
  const task = taskById(a?.taskId);
  if (!a) return;
  if (task) {
    const mins = Math.round((Date.now() - (a.sessionStart || a.firedAt)) / 60000);
    logHistory({ taskId: task.id, name: task.name, outcome: 'done', note: complete ? `full ${task.duration} min` : `${mins} of ${task.duration} min` });
  }
  state.active = null;
  save();
  hideAlarm();
}

function setupGiveUp() {
  const btn = $('#giveUpBtn');
  btn.innerHTML = '<div class="fill"></div><span>Hold 10 s to skip today</span>';
  const fill = btn.querySelector('.fill');
  let start = 0;
  let raf = 0;
  const reset = () => { cancelAnimationFrame(raf); start = 0; fill.style.width = '0'; };
  const step = () => {
    const p = Math.min(1, (Date.now() - start) / GIVE_UP_HOLD_MS);
    fill.style.width = `${p * 100}%`;
    if (p >= 1) {
      reset();
      const a = state.active;
      const task = taskById(a?.taskId);
      if (task) logHistory({ taskId: task.id, name: task.name, outcome: 'skipped', note: a.phase === 'session' ? 'stopped session early' : 'skipped' });
      state.active = null;
      save();
      hideAlarm();
      return;
    }
    raf = requestAnimationFrame(step);
  };
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    // Capture so layout shifts (status text changing) don't cancel the hold.
    btn.setPointerCapture?.(e.pointerId);
    start = Date.now();
    raf = requestAnimationFrame(step);
  });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) => btn.addEventListener(ev, reset));
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}

async function makeThumb(file) {
  try {
    const bmp = await createImageBitmap(file);
    const scale = 160 / Math.max(bmp.width, bmp.height);
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.7);
  } catch {
    return null;
  }
}

// ---------- main loop ----------
function tick() {
  const now = new Date();
  const a = state.active;
  if (a) {
    if ($('#alarm').hidden) showAlarm();
    if (a.phase === 'session') {
      tickSession();
      const task = taskById(a.taskId);
      if (task?.proof === 'pc' && task.monitor && Date.now() - lastPcCheck >= PC_MONITOR_EVERY_MS) runPcCheck(false);
    } else if (a.phase === 'ringing') {
      const task = taskById(a.taskId);
      if (audio.paused && audioUnlocked) audio.play().catch(() => {});
      if (task?.proof === 'pc' && Date.now() - lastPcCheck >= PC_CHECK_EVERY_MS) runPcCheck(false);
    }
    return;
  }
  for (const task of state.tasks) {
    const occ = dueOccurrence(task, now);
    if (occ) return fireAlarm(task, occ);
  }
  if (now.getSeconds() === 0) renderTasks();
}

// ---------- rendering ----------
function renderTasks() {
  const list = $('#taskList');
  list.innerHTML = '';
  $('#emptyTasks').hidden = state.tasks.length > 0;
  const now = new Date();
  const sorted = [...state.tasks].sort((a, b) => (nextOccurrence(a, now) || Infinity) - (nextOccurrence(b, now) || Infinity));
  for (const task of sorted) {
    const li = document.createElement('li');
    li.className = `task${task.enabled ? '' : ' off'}`;
    const sw = document.createElement('input');
    sw.type = 'checkbox';
    sw.className = 'switch';
    sw.checked = task.enabled;
    sw.title = task.enabled ? 'Turn off' : 'Turn on';
    sw.onchange = () => { task.enabled = sw.checked; save(); renderTasks(); };
    const info = document.createElement('div');
    info.className = 'info';
    info.innerHTML = '<div class="name"></div><div class="meta"></div><div class="meta"></div>';
    info.children[0].textContent = task.name;
    info.children[1].textContent = `${task.time} · ${describeDays(task)}${task.duration ? ` · ${task.duration} min` : ''}`;
    info.children[2].textContent = `Proof: ${PROOF_TYPES[task.proof]} · next: ${describeNext(nextOccurrence(task, now), now)}`;
    info.onclick = () => openTaskDialog(task);
    const go = document.createElement('button');
    go.className = 'go';
    go.textContent = 'Start now';
    go.title = 'Ring this alarm right now';
    go.onclick = () => fireAlarm(task, { key: `${task.id}@manual-${Date.now()}` });
    li.append(sw, info, go);
    list.append(li);
  }
}

function renderHistory() {
  const ul = $('#history');
  ul.innerHTML = '';
  $('#emptyHistory').hidden = state.history.length > 0;
  for (const h of state.history.slice(0, 20)) {
    const li = document.createElement('li');
    const tag = document.createElement('span');
    tag.className = `tag ${h.outcome}`;
    tag.textContent = h.outcome;
    const text = document.createElement('span');
    text.textContent = `${h.name}${h.note ? ` — ${h.note}` : ''}${h.lateMin ? ` (${h.lateMin} min late)` : ''}`;
    li.append(tag);
    if (h.photo) {
      const img = document.createElement('img');
      img.src = h.photo;
      img.alt = '';
      li.append(img);
    }
    const when = document.createElement('span');
    when.className = 'when';
    const d = new Date(h.at);
    when.textContent = `${dateKey(d) === dateKey(new Date()) ? 'today' : dateKey(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    li.append(text, when);
    ul.append(li);
  }
}

function renderSettings() {
  $('#relayServer').value = state.settings.server;
  $('#relayTopic').value = state.settings.topic;
  $('#keepAwake').checked = !!state.settings.keepAwake;
  $('#agentCmd').textContent = `python ontrack_agent.py --server ${state.settings.server} --topic ${state.settings.topic}`;
}

// ---------- task dialog ----------
const dialog = $('#taskDialog');
const form = $('#taskForm');
let editingId = null;
let pickedDays = new Set();

function buildForm() {
  const sel = form.elements.proof;
  for (const [k, label] of Object.entries(PROOF_TYPES)) sel.add(new Option(label, k));
  sel.onchange = showProofOpts;

  const picker = $('#dayPicker');
  DAY_NAMES.forEach((name, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = name;
    b.dataset.day = i;
    b.onclick = () => {
      pickedDays.has(i) ? pickedDays.delete(i) : pickedDays.add(i);
      b.classList.toggle('on', pickedDays.has(i));
      if (pickedDays.size) form.elements.date.value = '';
    };
    picker.append(b);
  });
  form.elements.date.oninput = () => {
    if (form.elements.date.value) { pickedDays.clear(); syncDayButtons(); }
  };

  const presets = $('#presetBtns');
  for (const [label, kws] of Object.entries(APP_PRESETS)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.onclick = () => {
      const cur = parseKeywords(form.elements.apps.value);
      form.elements.apps.value = [...new Set([...cur, ...kws])].join(', ');
    };
    presets.append(b);
  }

  $('#cancelTask').onclick = () => dialog.close();
  $('#deleteTask').onclick = () => {
    if (!confirm('Delete this task?')) return;
    state.tasks = state.tasks.filter((t) => t.id !== editingId);
    save();
    dialog.close();
    renderTasks();
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const f = form.elements;
    const task = {
      ...(taskById(editingId) || { id: randomId(), enabled: true }),
      name: f.name.value.trim(),
      time: f.time.value,
      days: [...pickedDays].sort(),
      date: pickedDays.size ? '' : f.date.value,
      duration: Number(f.duration.value || 0),
      proof: f.proof.value,
      apps: parseKeywords(f.apps.value),
      monitor: f.monitor.checked,
      reps: Number(f.reps.value),
      phrase: f.phrase.value.trim(),
    };
    const errors = validateTask(task);
    if (errors.length) { $('#formErrors').textContent = errors.join(' '); return; }
    const existing = taskById(task.id);
    if (existing) {
      // Editing the time should allow today's (new) occurrence to fire.
      if (existing.time !== task.time) task.lastFired = '';
      Object.assign(existing, task);
    } else {
      state.tasks.push(task);
    }
    save();
    dialog.close();
    renderTasks();
    unlockAudio();
    askNotificationPermission();
  };
}

function syncDayButtons() {
  $('#dayPicker').querySelectorAll('button').forEach((b) => b.classList.toggle('on', pickedDays.has(Number(b.dataset.day))));
}

function showProofOpts() {
  const v = form.elements.proof.value;
  form.querySelectorAll('.proof-opts').forEach((el) => el.classList.toggle('show', el.dataset.proof === v));
}

function openTaskDialog(task) {
  editingId = task?.id || null;
  const f = form.elements;
  $('#taskDialogTitle').textContent = task ? 'Edit task' : 'New task';
  $('#deleteTask').hidden = !task;
  $('#formErrors').textContent = '';
  f.name.value = task?.name || '';
  const soon = new Date(Date.now() + 5 * 60000);
  f.time.value = task?.time || `${pad2(soon.getHours())}:${pad2(soon.getMinutes())}`;
  pickedDays = new Set(task ? task.days : [0, 1, 2, 3, 4, 5, 6]);
  syncDayButtons();
  f.date.value = task?.date || '';
  f.duration.value = task?.duration ?? 60;
  f.proof.value = task?.proof || 'pc';
  f.apps.value = (task?.apps || APP_PRESETS['Video editing']).join(', ');
  f.monitor.checked = task?.monitor ?? true;
  f.reps.value = task?.reps || 20;
  f.phrase.value = task?.phrase || 'I am starting my task right now';
  showProofOpts();
  dialog.showModal();
}

// ---------- settings ----------
function askNotificationPermission() {
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
}

function setupSettings() {
  $('#relayServer').onchange = (e) => { state.settings.server = e.target.value.trim() || DEFAULT_SERVER; save(); renderSettings(); };
  $('#relayTopic').onchange = (e) => {
    state.settings.topic = e.target.value.trim().replace(/[^A-Za-z0-9_-]/g, '') || `ontrack-${randomId(16)}`;
    save();
    renderSettings();
  };
  $('#newTopic').onclick = () => {
    if (!confirm('Make a new channel? You will have to restart the PC agent with the new command.')) return;
    state.settings.topic = `ontrack-${randomId(16)}`;
    save();
    renderSettings();
  };
  $('#keepAwake').onchange = (e) => { state.settings.keepAwake = e.target.checked; save(); updateWakeLock(); };
  $('#copyCmd').onclick = () => navigator.clipboard?.writeText($('#agentCmd').textContent);
  const testPc = async () => {
    $('#testResult').textContent = 'Asking your PC…';
    const { reply, error } = await checkPc([]);
    $('#testResult').textContent = error || (reply
      ? `✓ Connected to ${reply.host}. Agent sees ${reply.process_count ?? '?'} running programs.`
      : '✗ No answer. Is the agent running on your PC with this exact channel?');
  };
  $('#testPc').onclick = testPc;
  $('#pcStatus').onclick = () => { $('#settings').open = true; testPc(); };
  $('#testAlarm').onclick = async () => {
    await unlockAudio();
    audio.play();
    navigator.vibrate?.([500, 200, 500]);
    setTimeout(() => { if (!state.active) { audio.pause(); audio.currentTime = 0; } }, 5000);
  };
  $('#exportData').onclick = () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ontrack-${dateKey(new Date())}.json`;
    a.click();
  };
}

// ---------- boot ----------
buildForm();
setupSettings();
setupGiveUp();
renderSettings();
renderTasks();
renderHistory();

$('#finishBtn').onclick = () => {
  const a = state.active;
  if (!a) return;
  const left = a.sessionEnd - Date.now();
  if (left > 60000 && !confirm(`${Math.ceil(left / 60000)} minutes left. End the session early?`)) return;
  finishSession(left <= 0);
};
$('#addBtn').onclick = () => { unlockAudio(); openTaskDialog(null); };
$('#armBtn').onclick = () => { unlockAudio(); askNotificationPermission(); };
document.addEventListener('pointerdown', unlockAudio, { once: false, passive: true });
document.addEventListener('visibilitychange', () => { updateWakeLock(); tick(); });

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// Browsers block sound until the first tap.
$('#armBanner').hidden = false;
if (state.active) showAlarm();
updateWakeLock();
setInterval(tick, 1000);
tick();
