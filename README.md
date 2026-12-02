<p align="center"><img src="public/mascot.svg" width="220" alt="DiscordBot Launcher mascot"></p>

# DiscordBot Launcher

Manage all your Discord bots from one web page: start, stop and restart them with one click, and watch each bot's logs live.
No more opening VS Code and typing `npm start` in a terminal every time.

- Zero dependencies: just [Node.js](https://nodejs.org/) 18+, no `npm install` needed
- Works with bots in any language (Node.js, Python, ...) as long as they start with a single command
- Live logs, uptime and PID for each bot
- Optional auto-start when the launcher opens, and auto-restart on crash (gives up after more than 5 crashes in 1 minute)
- Closing the launcher stops every bot, including their child processes
- Listens on `127.0.0.1` only and rejects cross-site requests from other websites

## Usage

1. Double-click **`start.bat`**. Your browser opens <http://localhost:3939>.
2. Click **Add bot** in the top right, then **Browse** to pick your bot's folder.
   Folders that look like bots are tagged **Node.js** or **Python**, and the name and start command are filled in for you
   (`npm start` / `node <main>` for Node, `python bot.py` or your `.venv` Python for Python). You can still edit them:
   - **Project folder**: full path to the bot's folder, e.g. `E:\Bots\my_bot`
   - **Name**: anything you like
   - **Start command**: the command you normally type in the terminal, e.g. `npm start`, `node index.js`, `python bot.py`
3. Click **Start**. That's it 🎉

Your bots are saved to `bots.json` (git-ignored, so it never gets uploaded). You can also edit it by hand; see `bots.example.json`.

### Run without a console window

Double-click **`start-hidden.vbs`** to run the launcher in the background. Use **⏻ Quit** in the top right of the page to close it.
If the launcher is already running, `start.bat` / `start-hidden.vbs` just opens the page.

### Start on boot

Press `Win + R`, type `shell:startup`, and put a **shortcut** to `start-hidden.vbs` in that folder.
Then tick **Start automatically when the launcher opens** for the bots you want.

### Change the port

```powershell
$env:PORT = 4000; node server.js
```

Add `--no-open` to skip opening the browser.

## Tips

- For a Python bot in a virtual environment, use `.venv\Scripts\python bot.py` as the start command.
- The launcher sets `PYTHONUNBUFFERED=1` so Python `print` output shows up in the logs immediately.
- Keep each bot's `.env` in its own folder as usual; the launcher runs the command inside that folder.
