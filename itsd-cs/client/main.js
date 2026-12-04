/* Electron 主进程：管理窗口与本地后端服务生命周期 */
'use strict';
const { app, BrowserWindow, dialog } = require('electron');
const path = require('path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SERVER = path.join(ROOT, 'server', 'server.js');
const PORT = process.env.ITSD_PORT || 8787;
let backend = null;

function ping() {
  return new Promise(resolve => {
    const req = http.get('http://127.0.0.1:' + PORT + '/api/health', res => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(800, () => { req.destroy(); resolve(false); });
  });
}

async function ensureBackend() {
  if (await ping()) return true;
  backend = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  });
  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 200));
    if (await ping()) return true;
  }
  return false;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'IT服务台 · 桌面客户端',
    backgroundColor: '#f5f7fa',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('closed', () => { /* 窗口释放 */ });
}

app.whenReady().then(async () => {
  const ok = await ensureBackend();
  if (!ok) {
    dialog.showErrorBox('服务启动失败', '本地后端服务未能启动。请先运行 npm run server 检查报错。');
    app.quit();
    return;
  }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (backend && !backend.killed) backend.kill();
  if (process.platform !== 'darwin') app.quit();
});
