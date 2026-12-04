/* Electron 预加载：只暴露必要配置给渲染进程 */
'use strict';
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  apiBase: process.env.ITSD_API_BASE || ('http://127.0.0.1:' + (process.env.ITSD_PORT || 8787) + '/api'),
  platform: process.platform
});
