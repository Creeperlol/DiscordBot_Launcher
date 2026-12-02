// DiscordBot Launcher - a zero-dependency local manager for Discord bots
// Usage: node server.js  (or double-click start.bat)

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, exec } = require('child_process');

const PORT = Number(process.env.PORT) || 3939;
const HOST = '127.0.0.1';
const ROOT = __dirname;
const CONFIG_PATH = path.join(ROOT, 'bots.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const MAX_LOG_LINES = 1000;
const IS_WIN = process.platform === 'win32';

// ---------- Config ----------

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return Array.isArray(data) ? data : data.bots || [];
  } catch (e) {
    console.error(`Failed to read bots.json: ${e.message}`);
    process.exit(1);
  }
}

function saveConfig() {
  const list = [...bots.values()].map((b) => b.config);
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(list, null, 2) + '\n', 'utf8');
}

function sanitizeConfig(input, existingId) {
  const name = String(input.name || '').trim();
  const cwd = String(input.cwd || '').trim();
  const command = String(input.command || '').trim();
  if (!name) throw new Error('Name is required');
  if (!cwd) throw new Error('Folder is required');
  if (!command) throw new Error('Start command is required');
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    throw new Error(`Folder not found: ${cwd}`);
  }
  return {
    id: existingId || makeId(name),
    name,
    cwd,
    command,
    autoStart: !!input.autoStart,
    autoRestart: !!input.autoRestart,
  };
}

function makeId(name) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'bot';
  let id = base;
  let i = 2;
  while (bots.has(id)) id = `${base}-${i++}`;
  return id;
}

// ---------- Bot process management ----------

/** @type {Map<string, Bot>} */
const bots = new Map();
const sseClients = new Set();

class Bot {
  constructor(config) {
    this.config = config;
    this.proc = null;
    this.status = 'stopped'; // stopped | running | stopping | crashed
    this.startedAt = null;
    this.exitCode = null;
    this.logs = [];
    this.userStopped = false;
    this.recentCrashes = [];
    this.restartTimer = null;
  }

  info() {
    return {
      ...this.config,
      status: this.status,
      pid: this.proc ? this.proc.pid : null,
      startedAt: this.startedAt,
      exitCode: this.exitCode,
    };
  }

  log(text, stream = 'out') {
    const lines = stripAnsi(String(text)).replace(/\r\n/g, '\n').split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    for (const line of lines) {
      const entry = { t: Date.now(), s: stream, m: line };
      this.logs.push(entry);
      broadcast('log', { id: this.config.id, ...entry });
    }
    if (this.logs.length > MAX_LOG_LINES) this.logs.splice(0, this.logs.length - MAX_LOG_LINES);
  }

  setStatus(status) {
    this.status = status;
    broadcast('bot', this.info());
  }

  start() {
    if (this.proc) return;
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.userStopped = false;
    this.exitCode = null;
    const { cwd, command } = this.config;
    if (!fs.existsSync(cwd)) {
      this.log(`[launcher] Folder not found: ${cwd}`, 'sys');
      this.setStatus('crashed');
      return;
    }
    this.log(`[launcher] Starting: ${command}  (in ${cwd})`, 'sys');

    const env = {
      ...process.env,
      PYTHONUNBUFFERED: '1',
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
      FORCE_COLOR: '0',
      NO_COLOR: '1',
    };
    // Windows: switch the console to the UTF-8 code page so non-ASCII output isn't garbled
    const fullCmd = IS_WIN ? `chcp 65001>nul && ${command}` : command;
    const proc = spawn(fullCmd, {
      cwd,
      env,
      shell: true,
      windowsHide: true,
      detached: !IS_WIN, // on non-Windows, use a process group so the whole tree can be killed
    });
    this.proc = proc;
    this.startedAt = Date.now();
    this.setStatus('running');

    proc.stdout.on('data', (d) => this.log(d.toString('utf8'), 'out'));
    proc.stderr.on('data', (d) => this.log(d.toString('utf8'), 'err'));
    proc.on('error', (err) => this.log(`[launcher] Failed to start: ${err.message}`, 'sys'));
    proc.on('exit', (code, signal) => this.onExit(code, signal));
  }

  onExit(code, signal) {
    this.proc = null;
    this.exitCode = code;
    const stoppedByUser = this.userStopped;
    this.log(`[launcher] Process exited (code=${code}${signal ? `, signal=${signal}` : ''})`, 'sys');
    this.startedAt = null;

    if (stoppedByUser || code === 0) {
      this.setStatus('stopped');
      return;
    }
    this.setStatus('crashed');

    if (this.config.autoRestart) {
      const now = Date.now();
      this.recentCrashes = this.recentCrashes.filter((t) => now - t < 60_000);
      this.recentCrashes.push(now);
      if (this.recentCrashes.length > 5) {
        this.log('[launcher] Crashed more than 5 times in 1 minute, giving up on auto-restart', 'sys');
        return;
      }
      this.log('[launcher] Restarting in 5 seconds...', 'sys');
      this.restartTimer = setTimeout(() => this.start(), 5000);
    }
  }

  stop() {
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    if (!this.proc) {
      if (this.status === 'crashed') this.setStatus('stopped');
      return Promise.resolve();
    }
    this.userStopped = true;
    this.setStatus('stopping');
    this.log('[launcher] Stopping...', 'sys');
    const proc = this.proc;
    return new Promise((resolve) => {
      proc.once('exit', () => resolve());
      killTree(proc.pid);
      // Safety net: kill again if it's still alive after 10 seconds
      setTimeout(() => {
        if (this.proc === proc) killTree(proc.pid, true);
      }, 10_000).unref();
    });
  }

  async restart() {
    await this.stop();
    this.start();
  }
}

function killTree(pid, force = true) {
  if (IS_WIN) {
    exec(`taskkill /pid ${pid} /T ${force ? '/F' : ''}`, () => {});
  } else {
    try {
      process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM');
    } catch {
      /* already gone */
    }
  }
}

function stripAnsi(s) {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

// ---------- Folder browsing (for the folder picker) ----------

const HIDDEN_DIRS = new Set(['node_modules', '__pycache__', '$recycle.bin', 'system volume information', 'venv']);

function projectKind(dir) {
  const has = (f) => fs.existsSync(path.join(dir, f));
  if (has('package.json')) return 'node';
  if (['requirements.txt', 'pyproject.toml', 'bot.py', 'main.py'].some(has)) return 'python';
  return null;
}

function listPlaces() {
  const places = [{ label: 'Near the launcher', path: path.dirname(ROOT), icon: 'star' }];
  places.push({ label: 'Home', path: require('os').homedir(), icon: 'home' });
  if (IS_WIN) {
    for (const l of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      const p = `${l}:\\`;
      if (fs.existsSync(p)) places.push({ label: `${l}:`, path: p, icon: 'drive' });
    }
  } else {
    places.push({ label: '/', path: '/', icon: 'drive' });
  }
  return places;
}

async function listDir(dir) {
  const abs = path.resolve(dir);
  const entries = await fs.promises.readdir(abs, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !HIDDEN_DIRS.has(e.name.toLowerCase()))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }))
    .slice(0, 500)
    .map((name) => {
      const p = path.join(abs, name);
      let kind = null;
      try {
        kind = projectKind(p);
      } catch {
        /* unreadable */
      }
      return { name, path: p, kind };
    });
  const parent = path.dirname(abs);
  return { path: abs, parent: parent === abs ? null : parent, kind: projectKind(abs), dirs };
}

// Guess a name and start command for a bot folder
function detectProject(dir) {
  const abs = path.resolve(dir);
  const name = path.basename(abs);
  const has = (f) => fs.existsSync(path.join(abs, f));
  if (has('package.json')) {
    let pkg = {};
    try {
      pkg = JSON.parse(fs.readFileSync(path.join(abs, 'package.json'), 'utf8'));
    } catch {
      /* ignore */
    }
    let command = 'npm start';
    if (!(pkg.scripts && pkg.scripts.start)) {
      const main = pkg.main || ['index.js', 'bot.js', 'main.js', 'src/index.js'].find(has);
      command = main ? `node ${main}` : 'npm start';
    }
    return { kind: 'node', name, command };
  }
  const files = fs.readdirSync(abs);
  const py = ['bot.py', 'main.py', 'app.py', 'run.py'].find(has) || files.find((f) => f.endsWith('.py'));
  if (py) {
    const venv = ['.venv', 'venv', 'env'].find((v) =>
      has(IS_WIN ? path.join(v, 'Scripts', 'python.exe') : path.join(v, 'bin', 'python')),
    );
    const python = venv ? (IS_WIN ? `${venv}\\Scripts\\python` : `${venv}/bin/python`) : IS_WIN ? 'python' : 'python3';
    return { kind: 'python', name, command: `${python} ${py}` };
  }
  return { kind: null, name, command: null };
}

// ---------- Native Windows folder dialog ----------
// Shows the real Explorer-style "Select Folder" dialog (IFileOpenDialog with FOS_PICKFOLDERS) through
// PowerShell, and returns the chosen path (or null if the user cancelled).

const PICKER_PS = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class LauncherFolderPicker {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialogRCW {}
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(); void GetParent();
    void GetDisplayName(uint sigdn, out IntPtr name);
    void GetAttributes(); void Compare();
  }
  [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileOpenDialog {
    [PreserveSig] int Show(IntPtr owner);
    void SetFileTypes(); void SetFileTypeIndex(); void GetFileTypeIndex(); void Advise(); void Unadvise();
    void SetOptions(uint fos); void GetOptions(out uint fos);
    void SetDefaultFolder(IShellItem item); void SetFolder(IShellItem item);
    void GetFolder(); void GetCurrentSelection(); void SetFileName(); void GetFileName();
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
    void SetFileNameLabel();
    void GetResult(out IShellItem item);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
  static extern int SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItem item);

  public static string Pick(string start, IntPtr owner) {
    var dlg = (IFileOpenDialog)new FileOpenDialogRCW();
    dlg.SetOptions(0x20 | 0x40 | 0x8); // PICKFOLDERS | FORCEFILESYSTEM | NOCHANGEDIR
    dlg.SetTitle("Choose your bot's folder");
    dlg.SetOkButtonLabel("Select folder");
    if (!string.IsNullOrEmpty(start) && System.IO.Directory.Exists(start)) {
      Guid iid = typeof(IShellItem).GUID; IShellItem folder;
      if (SHCreateItemFromParsingName(start, IntPtr.Zero, ref iid, out folder) == 0) dlg.SetFolder(folder);
    }
    if (dlg.Show(owner) != 0) return null;
    IShellItem result; dlg.GetResult(out result);
    IntPtr p; result.GetDisplayName(0x80058000, out p); // SIGDN_FILESYSPATH
    string path = Marshal.PtrToStringUni(p); Marshal.FreeCoTaskMem(p);
    return path;
  }
}
'@
Add-Type -AssemblyName System.Windows.Forms
# An invisible topmost window in the middle of the screen, so the dialog opens in front of the browser
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true; $owner.ShowInTaskbar = $false; $owner.Opacity = 0
$owner.FormBorderStyle = 'None'; $owner.StartPosition = 'CenterScreen'; $owner.Size = New-Object System.Drawing.Size(1, 1)
$owner.Show(); $owner.Activate()
$path = [LauncherFolderPicker]::Pick($env:LAUNCHER_START_DIR, $owner.Handle)
$owner.Close()
if ($path) { [Console]::Out.Write($path) }
`;

let pickerOpen = false;
function nativePickFolder(startDir) {
  return new Promise((resolve, reject) => {
    if (!IS_WIN) return reject(new Error('The native folder dialog is only available on Windows'));
    if (pickerOpen) return reject(new Error('A folder dialog is already open'));
    pickerOpen = true;
    const encoded = Buffer.from(PICKER_PS, 'utf16le').toString('base64');
    const ps = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      env: { ...process.env, LAUNCHER_START_DIR: startDir || '' },
      windowsHide: true,
    });
    let out = '';
    let err = '';
    ps.stdout.on('data', (d) => (out += d.toString('utf8')));
    ps.stderr.on('data', (d) => (err += d.toString('utf8')));
    ps.on('error', (e) => {
      pickerOpen = false;
      reject(e);
    });
    ps.on('exit', (code) => {
      pickerOpen = false;
      if (code !== 0) return reject(new Error(`Folder dialog failed: ${err.trim().split('\n')[0] || `exit ${code}`}`));
      resolve(out.trim() || null);
    });
  });
}

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) res.write(payload);
}

// ---------- HTTP ----------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  // Security: only accept local Host headers (blocks DNS rebinding); for writes, check Origin and
  // require JSON so other websites can't silently call the API
  if (!ALLOWED_HOSTS.has(req.headers.host)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  if (req.method !== 'GET') {
    const origin = req.headers.origin;
    if (origin && !ALLOWED_HOSTS.has(origin.replace(/^https?:\/\//, ''))) {
      return send(res, 403, { error: 'Forbidden origin' });
    }
    if (!(req.headers['content-type'] || '').startsWith('application/json')) {
      return send(res, 415, { error: 'Content-Type must be application/json' });
    }
  }

  try {
    // Server-sent events for live updates
    if (p === '/api/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`event: init\ndata: ${JSON.stringify([...bots.values()].map((b) => b.info()))}\n\n`);
      sseClients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
      req.on('close', () => {
        clearInterval(ping);
        sseClients.delete(res);
      });
      return;
    }

    if (p === '/api/fs' && req.method === 'GET') {
      const dir = url.searchParams.get('path');
      const places = listPlaces();
      if (!dir) return send(res, 200, { places, nativePicker: IS_WIN });
      try {
        return send(res, 200, { places, ...(await listDir(dir)) });
      } catch (e) {
        return send(res, 400, { error: `Can't open folder: ${e.code || e.message}` });
      }
    }
    if (p === '/api/pick-folder' && req.method === 'POST') {
      const { start } = await readJson(req);
      return send(res, 200, { path: await nativePickFolder(start) });
    }
    if (p === '/api/detect' && req.method === 'GET') {
      return send(res, 200, detectProject(url.searchParams.get('path') || ''));
    }

    if (p === '/api/bots' && req.method === 'GET') {
      return send(res, 200, [...bots.values()].map((b) => b.info()));
    }

    if (p === '/api/bots' && req.method === 'POST') {
      const cfg = sanitizeConfig(await readJson(req));
      const bot = new Bot(cfg);
      bots.set(cfg.id, bot);
      saveConfig();
      broadcast('bot', bot.info());
      return send(res, 201, bot.info());
    }

    if (p === '/api/start-all' && req.method === 'POST') {
      for (const b of bots.values()) b.start();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/shutdown' && req.method === 'POST') {
      send(res, 200, { ok: true });
      broadcast('shutdown', {});
      return shutdown();
    }
    if (p === '/api/stop-all' && req.method === 'POST') {
      await Promise.all([...bots.values()].map((b) => b.stop()));
      return send(res, 200, { ok: true });
    }

    const m = p.match(/^\/api\/bots\/([^/]+)(?:\/(start|stop|restart|logs|clear-logs))?$/);
    if (m) {
      const bot = bots.get(decodeURIComponent(m[1]));
      if (!bot) return send(res, 404, { error: 'Bot not found' });
      const action = m[2];

      if (!action && req.method === 'PUT') {
        const cfg = sanitizeConfig(await readJson(req), bot.config.id);
        bot.config = cfg;
        saveConfig();
        broadcast('bot', bot.info());
        return send(res, 200, bot.info());
      }
      if (!action && req.method === 'DELETE') {
        await bot.stop();
        bots.delete(bot.config.id);
        saveConfig();
        broadcast('removed', { id: bot.config.id });
        return send(res, 200, { ok: true });
      }
      if (action === 'logs' && req.method === 'GET') return send(res, 200, bot.logs);
      if (req.method === 'POST') {
        if (action === 'start') bot.start();
        else if (action === 'stop') await bot.stop();
        else if (action === 'restart') await bot.restart();
        else if (action === 'clear-logs') {
          bot.logs = [];
          broadcast('cleared', { id: bot.config.id });
        }
        return send(res, 200, bot.info());
      }
    }

    // Static files
    if (req.method === 'GET') {
      const rel = p === '/' ? 'index.html' : p.slice(1);
      const file = path.normalize(path.join(PUBLIC_DIR, rel));
      if (file.startsWith(PUBLIC_DIR) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
        return fs.createReadStream(file).pipe(res);
      }
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    send(res, 400, { error: e.message });
  }
});

// ---------- Startup / shutdown ----------

for (const raw of loadConfig()) {
  const cfg = { ...raw, autoStart: !!raw.autoStart, autoRestart: !!raw.autoRestart };
  if (!cfg.id) cfg.id = makeId(cfg.name || 'bot');
  bots.set(cfg.id, new Bot(cfg));
}

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.log(`Port ${PORT} is already in use - the launcher is probably already running.`);
    openBrowser();
    setTimeout(() => process.exit(0), 500);
  } else {
    throw e;
  }
});

server.listen(PORT, HOST, () => {
  const url = `http://localhost:${PORT}`;
  console.log(`DiscordBot Launcher running at ${url}`);
  console.log('Closing this window (or pressing Ctrl+C) stops all bots.');
  for (const b of bots.values()) if (b.config.autoStart) b.start();
  if (!process.argv.includes('--no-open')) openBrowser();
});

function openBrowser() {
  const url = `http://localhost:${PORT}`;
  const cmd = IS_WIN ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\nStopping all bots...');
  await Promise.race([
    Promise.all([...bots.values()].map((b) => b.stop())),
    new Promise((r) => setTimeout(r, 8000)),
  ]);
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown); // sent on Windows when the console window is closed
