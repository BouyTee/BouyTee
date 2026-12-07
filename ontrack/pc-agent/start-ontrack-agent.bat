@echo off
REM Double-click to start the OnTrack PC agent on Windows.
REM 1. Replace PASTE-YOUR-CHANNEL-HERE with the channel shown in the phone app (Settings).
REM 2. To start it automatically: press Win+R, type shell:startup, and put a shortcut to this file there.
cd /d "%~dp0"
python ontrack_agent.py --server https://ntfy.sh --topic PASTE-YOUR-CHANNEL-HERE
pause
