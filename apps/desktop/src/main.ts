import { app, BrowserWindow, shell } from 'electron';
import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import fs from 'fs';
import net from 'net';

let mainWindow: BrowserWindow | null = null;
let serverProcess: ChildProcess | null = null;

function findFreePort(preferred = 3080): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', () => {
      const fallback = net.createServer();
      fallback.unref();
      fallback.listen(0, '127.0.0.1', () => {
        const addr = fallback.address() as net.AddressInfo;
        fallback.close(() => resolve(addr.port));
      });
    });
    srv.listen(preferred, '127.0.0.1', () => {
      srv.close(() => resolve(preferred));
    });
  });
}

async function waitForServer(port: number, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/workspace`);
      if (res.ok || res.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('TerraMind backend failed to start within timeout');
}

function getBundledPaths() {
  if (app.isPackaged) {
    return {
      serverEntry: path.join(process.resourcesPath, 'server', 'server.js'),
      webDist: path.join(process.resourcesPath, 'web')
    };
  }
  return {
    serverEntry: path.resolve(__dirname, '../../server/dist/server.js'),
    webDist: path.resolve(__dirname, '../../web/dist')
  };
}

async function startBackendAndOpenWindow() {
  const port = await findFreePort(3080);
  const { serverEntry, webDist } = getBundledPaths();

  if (!fs.existsSync(serverEntry)) {
    throw new Error(`Missing compiled server bundle at ${serverEntry}. Run "npm run build" first.`);
  }

  const userDataDir = path.join(app.getPath('userData'), 'data');
  const workspaceDir = path.join(app.getPath('documents'), 'TerraMind', 'Workspace');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });

  // Run bundled server.js using Electron's embedded Node 22+ runtime (no external Node required)
  serverProcess = spawn(process.execPath, [serverEntry], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      PORT: String(port),
      DATA_DIR: userDataDir,
      WORKSPACE_DIR: workspaceDir,
      WEB_DIST_DIR: webDist
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  serverProcess.stdout?.on('data', (d) => console.log(`[Server] ${d.toString().trim()}`));
  serverProcess.stderr?.on('data', (d) => console.error(`[Server] ${d.toString().trim()}`));

  await waitForServer(port);

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'TerraMind — AI Cloud & Infrastructure Architect',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  await mainWindow.loadURL(`http://127.0.0.1:${port}`);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  try {
    await startBackendAndOpenWindow();
  } catch (err) {
    console.error('[Desktop] Startup failed:', err);
    app.quit();
  }
});

app.on('will-quit', () => {
  if (serverProcess && !serverProcess.killed) {
    serverProcess.kill();
    serverProcess = null;
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
