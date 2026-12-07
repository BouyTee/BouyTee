import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dueOccurrence, nextOccurrence, describeDays, parseKeywords, matchApps,
  validateTask, RepCounter, parseRelayLines, pcVerdict, scheduledOn,
} from '../app/lib.js';

const base = { id: 't1', enabled: true, name: 'Edit video', time: '19:00', days: [1, 2, 3, 4, 5], date: '', proof: 'pc', apps: ['premiere'], duration: 60 };

test('fires at the scheduled time on a selected day', () => {
  const mon = new Date(2026, 11, 7, 19, 0, 5); // Monday
  const occ = dueOccurrence(base, mon);
  assert.equal(occ.key, 't1@2026-12-07');
});

test('does not fire before time, on unselected day, or twice', () => {
  assert.equal(dueOccurrence(base, new Date(2026, 11, 7, 18, 59)), null);
  assert.equal(dueOccurrence(base, new Date(2026, 11, 6, 19, 1)), null); // Sunday
  assert.equal(dueOccurrence({ ...base, lastFired: 't1@2026-12-07' }, new Date(2026, 11, 7, 19, 1)), null);
  assert.equal(dueOccurrence({ ...base, enabled: false }, new Date(2026, 11, 7, 19, 1)), null);
});

test('still fires when the app is opened late, but not after the window', () => {
  assert.ok(dueOccurrence(base, new Date(2026, 11, 7, 23, 30)));
  assert.equal(dueOccurrence(base, new Date(2026, 11, 8, 2, 0)), null);
});

test('late occurrence from yesterday is caught after midnight', () => {
  const late = { ...base, time: '23:30' };
  assert.equal(dueOccurrence(late, new Date(2026, 11, 8, 0, 15)).key, 't1@2026-12-07');
});

test('one-off date tasks', () => {
  const once = { ...base, days: [], date: '2026-12-09' };
  assert.equal(scheduledOn(once, new Date(2026, 11, 8)), null);
  assert.ok(dueOccurrence(once, new Date(2026, 11, 9, 19, 0)));
  assert.equal(nextOccurrence(once, new Date(2026, 11, 10)), null);
});

test('nextOccurrence skips to next selected day', () => {
  const fri = new Date(2026, 11, 11, 20, 0);
  assert.equal(nextOccurrence(base, fri).getDate(), 14); // Monday
});

test('describeDays', () => {
  assert.equal(describeDays(base), 'weekdays');
  assert.equal(describeDays({ days: [0, 1, 2, 3, 4, 5, 6] }), 'every day');
  assert.equal(describeDays({ days: [6, 0] }), 'weekends');
  assert.equal(describeDays({ days: [3, 1] }), 'Mon, Wed');
});

test('keywords and app matching', () => {
  assert.deepEqual(parseKeywords(' Premiere, Resolve\ncapcut,, '), ['premiere', 'resolve', 'capcut']);
  assert.deepEqual(matchApps(['Adobe Premiere Pro.exe', 'chrome.exe', 'Resolve.exe'], ['premiere', 'resolve']), ['Adobe Premiere Pro.exe', 'Resolve.exe']);
  assert.deepEqual(matchApps(['chrome.exe'], ['premiere']), []);
});

test('validateTask', () => {
  assert.deepEqual(validateTask(base), []);
  assert.ok(validateTask({ ...base, apps: [] }).length);
  assert.ok(validateTask({ ...base, days: [], date: '' }).length);
  assert.ok(validateTask({ ...base, proof: 'motion', reps: 0 }).length);
  assert.ok(validateTask({ ...base, name: ' ' }).length);
});

test('RepCounter counts peaks with hysteresis', () => {
  const rc = new RepCounter();
  let t = 0;
  const seq = [9.8, 16, 17, 15, 9, 9.8, 16, 9, 15.5, 15.5, 9];
  for (const m of seq) { rc.push(m, t); t += 200; }
  assert.equal(rc.count, 3);
});

test('RepCounter ignores jitter faster than minGap', () => {
  const rc = new RepCounter({ minGapMs: 500 });
  rc.push(16, 0); rc.push(9, 50); rc.push(16, 100);
  assert.equal(rc.count, 1);
});

test('parseRelayLines keeps only our JSON messages', () => {
  const text = [
    JSON.stringify({ event: 'open' }),
    JSON.stringify({ event: 'message', message: JSON.stringify({ kind: 'status', re: 'a' }) }),
    JSON.stringify({ event: 'message', message: 'hello' }),
    'garbage',
  ].join('\n');
  assert.deepEqual(parseRelayLines(text), [{ kind: 'status', re: 'a' }]);
});

test('pcVerdict', () => {
  assert.equal(pcVerdict(null, ['x']).ok, false);
  assert.equal(pcVerdict({ host: 'PC', running: [] }, ['premiere']).ok, false);
  assert.equal(pcVerdict({ host: 'PC', running: ['Premiere'] }, ['premiere']).ok, true);
});
