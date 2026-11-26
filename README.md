# Desktop Notification MCP

An MCP server that lets an AI agent get your attention on a Linux desktop: notification bubbles, system sounds, and GTK windows. It runs as a **systemd user service** and is designed here for an LXDE session on a Precision T1700, but it should work on most X11 desktops with `libnotify`, `zenity`, `ffplay`, and a notification daemon.

## Disclaimer — read before using

This is a small personal utility, provided **"as is"**, without warranty of any kind. It opens windows, plays sounds, and shows notifications on your desktop when an agent calls it. That means an agent can interrupt you, display text you did not write, or make noise at any hour. A misconfigured agent, a bad tool call, or a compromised client could spam you or put misleading text on your screen.

Use it only on machines you control, with agents you trust, and keep the service bound to `127.0.0.1`. The author is **not responsible** for missed messages, annoying popups, disturbed meetings, sleep loss, or any other consequence of running this software. You assume all risk.

## Tools

| Tool | What it does |
| --- | --- |
| `notify_types` | List urgencies, sounds, and dialog kinds |
| `notify` | Desktop bubble (libnotify), urgency low/normal/critical |
| `play_sound` | Play a freedesktop system sound via `ffplay` |
| `show_gtk_dialog` | `zenity` info/warning/error/question window |
| `alert` | Bubble + sound + GTK window together — use when a task finishes |
| `ask` | Modal Yes/No GTK question, returns the answer |

## Requirements

- `notify-send` (libnotify-bin)
- `zenity` (GTK dialogs)
- `ffplay` (ffmpeg) for sound
- A freedesktop notification daemon (LXDE does not start one by default; a unit is included)
- Node.js 20+

## Install

```sh
cd /home/gs/notify-mcp
npm install
npm run build
```

Copy the two units in `systemd/` to `~/.config/systemd/user/`, then:

```sh
systemctl --user daemon-reload
systemctl --user enable --now notification-daemon.service notify-mcp.service
systemctl --user status notify-mcp.service
curl http://127.0.0.1:8791/healthz
```

The service listens on `0.0.0.0:8791` by default, so it is reachable from other machines on the LAN (this box is `192.168.1.123`). Override with `PORT` and `BIND` if you want to lock it down. Because it is network-reachable and has no authentication, only expose it on a network you trust.

## Connect OpenCode

```sh
opencode mcp add notify --global --url http://127.0.0.1:8791/mcp
opencode mcp list
```

Config changes hot-reload. The tools appear as `notify_*` (e.g. `notify.alert`).

## Example agent usage

- Quiet heads-up: `notify({ title: 'Build done', message: 'All tests passed.' })`
- Needs attention: `alert({ title: 'Deploy failed', message: 'Rollback needed.', sound: 'warning', dialogKind: 'error' })`
- Decision: `ask({ title: 'Continue?', question: 'Shall I merge the PR?', timeoutMs: 60000 })`
