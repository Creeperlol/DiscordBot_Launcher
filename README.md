# DiscordBot Launcher

Manage all your Discord bots from one web page: start, stop and restart them with one click, and watch each bot's logs live.
No more opening VS Code and typing `npm start` in a terminal every time.

- Zero dependencies: just [Node.js](https://nodejs.org/) 18+, no `npm install` needed
- Works with bots in any language (Node.js, Python, ...) as long as they start with a single command
- Live logs, uptime and PID for each bot, plus a command line to type into the bot (its standard input)
- Notices bots that are already running outside the launcher (e.g. `npm start` in a VS Code terminal), and can stop or restart them
- Each bot's own Discord avatar and name, filled in automatically (or upload your own image)
- Runs in the system tray on Windows: no console window, crash notifications, start with Windows
- Optional auto-start when the launcher opens, and auto-restart on crash (gives up after more than 5 crashes in 1 minute)
- Closing the launcher stops every bot, including their child processes
- Listens on `127.0.0.1` only and rejects cross-site requests from other websites

## Usage

1. Double-click **`start-tray.vbs`**. The launcher starts in the system tray (bottom-right of the taskbar) and your browser opens <http://localhost:3939>.
   (`start.bat` does the same but in a console window, which is handy for debugging.)
2. Click **Add bot** in the top right, then **Browse** to pick your bot's folder.
   Folders that look like bots are tagged **Node.js** or **Python**, and the name and start command are filled in for you
   (`npm start` / `node <main>` for Node, `python bot.py` or your `.venv` Python for Python). You can still edit them:
   - **Project folder**: full path to the bot's folder, e.g. `E:\Bots\my_bot`
   - **Name & avatar**: filled in from Discord when the folder has a `.env` with the bot token (**From Discord** fetches it again).
     To fetch the avatars of all your existing bots at once, click the picture icon in the top bar.
     You can also click the square (or drop an image on it) to upload your own avatar
   - **Start command**: the command you normally type in the terminal, e.g. `npm start`, `node index.js`, `python bot.py`
3. Click **Start**. That's it 🎉

Your bots are saved to `bots.json` (git-ignored, so it never gets uploaded). You can also edit it by hand; see `bots.example.json`.

### System tray

When started with `start-tray.vbs`, the launcher lives in the notification area:

- **Left-click** the icon to open the dashboard
- **Right-click** for the menu: start/stop each bot, start/stop all, **Start with Windows**, **Restart launcher** (picks up updates and starts the bots that were running again) and **Quit**
- The tooltip shows how many bots are online, and a notification pops up if a bot crashes

Quitting (from the tray menu or **⏻** in the page) stops every bot. Launching again while it's running just opens the dashboard.

### Bots started elsewhere

Every 10 seconds the launcher looks for processes running inside each bot's folder that match its start command
(for `npm start` it checks what the `start` script in `package.json` runs). A bot found this way shows as
**Running outside**: you can stop it, or press **Restart** to run it from the launcher so its logs show up.
Its output can't be shown while it runs elsewhere, and quitting the launcher leaves it running.
Auto-start skips bots that are already running, so you never get two copies logged in.

On Windows this uses a small helper (`lib/procscan.cs`) that is compiled automatically the first time, with the C# compiler built into Windows.

### Start on boot

Right-click the tray icon and tick **Start with Windows**. The launcher will start quietly in the tray when you sign in.
Then tick **Start with the launcher** for the bots you want to come online automatically.

### Change the port

```powershell
$env:PORT = 4000; node server.js
```

Add `--no-open` to skip opening the browser.

## Tips

- **From Discord** reads the bot token from the bot folder's `.env` (or `config.json`) and sends it only to `discord.com` to look up the bot's name and avatar. The token is never saved by the launcher.
- For a Python bot in a virtual environment, use `.venv\Scripts\python bot.py` as the start command.
- The launcher sets `PYTHONUNBUFFERED=1` so Python `print` output shows up in the logs immediately.
- Keep each bot's `.env` in its own folder as usual; the launcher runs the command inside that folder.

<p align="center"><img src="public/mascot.svg" width="120" alt="DiscordBot Launcher mascot"></p>
