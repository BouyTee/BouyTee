// Pure logic for OnTrack (no DOM access) so it can be unit-tested with node.

export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// How long after the scheduled time an alarm still fires if the app was closed
// (e.g. you open the app 40 minutes late: it still rings).
export const LATE_FIRE_WINDOW_MIN = 6 * 60;

export const PROOF_TYPES = {
  pc: 'PC app is open',
  motion: 'Do reps with your phone',
  photo: 'Take a photo',
  phrase: 'Type a commitment phrase',
};

// Keyword presets matched (case-insensitive, substring) against running process names on the PC.
export const APP_PRESETS = {
  'Video editing': ['premiere', 'resolve', 'capcut', 'final cut', 'vegas', 'filmora', 'kdenlive', 'shotcut', 'imovie', 'afterfx', 'after effects'],
  'Photo / design': ['photoshop', 'lightroom', 'illustrator', 'figma', 'gimp', 'affinity', 'canva'],
  'Coding': ['code', 'idea', 'pycharm', 'webstorm', 'xcode', 'android studio', 'sublime'],
  'Music production': ['fl64', 'fl studio', 'ableton', 'logic pro', 'cubase', 'reaper', 'studio one', 'garageband'],
  'Writing / office': ['winword', 'microsoft word', 'excel', 'powerpnt', 'obsidian', 'notion', 'scrivener'],
};

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function dateKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseTime(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return { h, min };
}

// The Date at which `task` is scheduled on the calendar day of `day`, or null if it
// is not scheduled that day.
export function scheduledOn(task, day) {
  const t = parseTime(task.time);
  if (!t) return null;
  const days = task.days || [];
  if (days.length) {
    if (!days.includes(day.getDay())) return null;
  } else if (task.date !== dateKey(day)) {
    return null;
  }
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), t.h, t.min, 0, 0);
}

// Returns the occurrence that should be ringing right now, or null.
// An occurrence fires once: `task.lastFired` stores the key of the last one that fired.
export function dueOccurrence(task, now) {
  if (!task.enabled) return null;
  for (const offset of [0, -1]) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const at = scheduledOn(task, day);
    if (!at) continue;
    const key = `${task.id}@${dateKey(day)}`;
    const lateMin = (now - at) / 60000;
    if (lateMin >= 0 && lateMin <= LATE_FIRE_WINDOW_MIN && task.lastFired !== key) {
      return { key, at };
    }
  }
  return null;
}

// Next time the task will ring (for display), searching up to 8 days ahead.
export function nextOccurrence(task, now) {
  if (!task.enabled) return null;
  for (let i = 0; i < 8; i++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const at = scheduledOn(task, day);
    if (at && at > now) return at;
  }
  return null;
}

export function describeNext(at, now) {
  if (!at) return 'Not scheduled';
  const mins = Math.round((at - now) / 60000);
  const time = `${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
  if (mins < 60) return `in ${Math.max(mins, 1)} min (${time})`;
  const sameDay = dateKey(at) === dateKey(now);
  const tomorrow = dateKey(at) === dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  if (sameDay) return `today ${time}`;
  if (tomorrow) return `tomorrow ${time}`;
  return `${DAY_NAMES[at.getDay()]} ${time}`;
}

export function describeDays(task) {
  const days = task.days || [];
  if (!days.length) return task.date ? `once on ${task.date}` : 'once';
  if (days.length === 7) return 'every day';
  const sorted = [...days].sort();
  if (sorted.join() === '1,2,3,4,5') return 'weekdays';
  if (sorted.join() === '0,6') return 'weekends';
  return sorted.map((d) => DAY_NAMES[d]).join(', ');
}

export function parseKeywords(text) {
  return String(text || '')
    .split(/[,\n]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

// Which running process names match any of the keywords. Mirrors the PC agent's logic.
export function matchApps(processNames, keywords) {
  const kws = keywords.map((k) => k.toLowerCase());
  return processNames.filter((p) => {
    const name = p.toLowerCase();
    return kws.some((k) => name.includes(k));
  });
}

export function validateTask(t) {
  const errors = [];
  if (!String(t.name || '').trim()) errors.push('Give the task a name.');
  if (!parseTime(t.time)) errors.push('Pick a start time.');
  if (!(t.days || []).length && !/^\d{4}-\d{2}-\d{2}$/.test(t.date || '')) errors.push('Pick repeat days or a date.');
  if (!PROOF_TYPES[t.proof]) errors.push('Pick how you will prove you started.');
  if (t.proof === 'pc' && !(t.apps || []).length) errors.push('List at least one PC app keyword.');
  if (t.proof === 'motion' && !(t.reps >= 1 && t.reps <= 500)) errors.push('Reps must be between 1 and 500.');
  if (t.proof === 'phrase' && !String(t.phrase || '').trim()) errors.push('Write the phrase you will type.');
  if (!(t.duration >= 0 && t.duration <= 600)) errors.push('Duration must be 0–600 minutes.');
  return errors;
}

export function randomId(len = 10) {
  const chars = 'abcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  const buf = new Uint32Array(len);
  globalThis.crypto.getRandomValues(buf);
  for (const n of buf) out += chars[n % chars.length];
  return out;
}

// Rep counter for the "motion" proof: counts a rep each time acceleration magnitude
// rises above `high` after having dropped below `low` (hysteresis avoids double counts).
export class RepCounter {
  constructor({ high = 14, low = 10, minGapMs = 350 } = {}) {
    this.high = high;
    this.low = low;
    this.minGapMs = minGapMs;
    this.count = 0;
    this.armed = true;
    this.lastRepAt = -Infinity;
  }

  // magnitude in m/s^2 including gravity (~9.8 at rest)
  push(magnitude, tMs) {
    if (this.armed && magnitude > this.high && tMs - this.lastRepAt >= this.minGapMs) {
      this.count++;
      this.armed = false;
      this.lastRepAt = tMs;
      return true;
    }
    if (!this.armed && magnitude < this.low) this.armed = true;
    return false;
  }
}

// Parses ntfy's newline-delimited JSON response into our message objects.
export function parseRelayLines(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    try {
      const ev = JSON.parse(line);
      if (ev.event !== 'message' || !ev.message) continue;
      const msg = JSON.parse(ev.message);
      if (msg && typeof msg === 'object') out.push(msg);
    } catch {
      // not one of ours
    }
  }
  return out;
}

// Interprets the PC check result into a user-facing verdict.
export function pcVerdict(reply, keywords) {
  if (!reply) return { ok: false, text: 'No answer from your PC. Turn it on and make sure the OnTrack agent is running.' };
  const running = reply.running || [];
  if (running.length) return { ok: true, text: `Verified on ${reply.host || 'your PC'}: ${running.slice(0, 3).join(', ')}` };
  return {
    ok: false,
    text: `${reply.host || 'Your PC'} is on, but none of these apps is open: ${keywords.join(', ')}`,
  };
}
