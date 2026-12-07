# OnTrack: alarms you can't ignore

OnTrack keeps you on the tasks you set for yourself. At the time you pick, your phone **keeps ringing until you prove you've started**:

| Task example | Proof that stops the alarm |
|---|---|
| Edit a video | Your **PC is on and an editing app is open** (Premiere, DaVinci Resolve, CapCut, Final Cut, Vegas, Filmora…). The PC agent confirms it. |
| Workout | Do **N reps** (squats or jumping jacks) holding your phone. The motion sensor counts them. |
| Anything | Take a **live photo** (shoes on, gym bag, desk), or **type a commitment phrase** (pasting is blocked). |

Other features:
- **Stays on you during the session.** For PC tasks, the phone checks every minute. If you close the editing app (or turn off the PC), it rings again: *"YOU LEFT YOUR TASK"*.
- Refreshing or reopening the app doesn't silence an alarm.
- Repeats on chosen weekdays or once on a date. If the phone was closed at the set time, the alarm still rings when you open the app (up to 6 hours late).
- History of tasks you started, finished or skipped, with photo proofs.
- Emergency exit: **hold** the skip button for 10 seconds. It's logged as *skipped*.

## How it works

```
 Phone (OnTrack web app)  ──"is Premiere open?"──▶  relay (ntfy.sh)  ──▶  PC (ontrack_agent.py)
        ▲                                                                     │ looks at running programs
        └──────────────────"yes: Adobe Premiere Pro.exe"──────────────────────┘
```

If the PC is off, nobody answers, so the alarm keeps ringing. The phone and PC talk through a free [ntfy](https://ntfy.sh) relay on a **private random channel** the app generates for you. Treat that channel name like a password. The messages contain only app keywords and the names of matching programs. You can also [self-host ntfy](https://docs.ntfy.sh/install/) and enter your own server in Settings.

## Setup

### 1. Put the phone app online (once)

Browsers only allow sound, notifications and offline use on **https** pages, so host the `ontrack/app` folder:

- **GitHub Pages:** repo **Settings → Pages →** deploy from this branch (root). The app will be at
  `https://<your-username>.github.io/<repo>/ontrack/app/`
- Any static host works (Netlify, Cloudflare Pages…).

On the phone, open that link and **Add to Home Screen** (Chrome: ⋮ → *Add to Home screen*; Safari: Share → *Add to Home Screen*). Tap **Enable alarms** and allow notifications.

### 2. Run the agent on your PC

You need [Python 3](https://www.python.org/downloads/) (on Windows, tick *"Add python to PATH"*). No other installs.

1. Copy `pc-agent/ontrack_agent.py` (and `start-ontrack-agent.bat` on Windows) to the PC.
2. In the phone app open **PC connection & settings** and copy the command, e.g.
   ```
   python ontrack_agent.py --server https://ntfy.sh --topic ontrack-abc123...
   ```
3. Run it on the PC. On Windows, paste your channel into `start-ontrack-agent.bat` and double-click it.
   To start it with the PC: press `Win+R`, enter `shell:startup`, and put a shortcut to the .bat there. On macOS, add it to Login Items. On Linux, use a systemd user service or autostart.
4. Tap **Test PC connection** on the phone. You should see ✓ Connected.

Check that your editor is detected: open it, then run
```
python ontrack_agent.py --check premiere,resolve,capcut
python ontrack_agent.py --list      # every running program name, to find the right keyword
```

### 3. Add a task

**+ Add task** → name, time, days, duration → proof **"PC app is open"** → tap the **Video editing** preset (or type your own keywords) → Save. Use **Start now** to try it right away.

## Limits (read this)

- **Keep OnTrack open.** It's a web app, so it can only ring while it's open (on screen or in the background, not swiped away). Recommended: leave it on the home screen and keep *"Keep screen awake"* on, or leave the phone on its charger with OnTrack open. Android Chrome is the most reliable. iOS pauses web apps in the background more aggressively and does not support vibration.
- Phone volume: web apps can't override silent mode. Keep the media volume up.
- Photo and phrase proofs rely on honesty more than the PC and reps checks do.

## Development

```sh
cd ontrack
npm start                       # serves the app on http://localhost:8080
python3 test/mock_relay.py 8090 # offline relay stand-in (use http://localhost:8090 in Settings)
python3 pc-agent/ontrack_agent.py --server http://localhost:8090 --topic test
npm test                        # JS + Python unit tests
```

```
app/index.html, app.js   UI, alarm, proofs, sessions
app/lib.js               scheduling, rep counting, relay parsing (unit-tested)
app/sw.js                offline cache + notification taps
pc-agent/ontrack_agent.py  PC agent (stdlib only)
test/                    unit tests + mock relay
```
