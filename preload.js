/**
 * Rikkei LMS AI Desktop Companion (by 27NETTEAMxBI) — Preload Bridge
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('RikkeiDesktopAPI', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  setAlwaysOnTop: (flag) => ipcRenderer.invoke('window:set-top', flag),
  refreshSystem: (opts) => ipcRenderer.invoke('system:refresh', opts),
  launchChrome: (url) => ipcRenderer.invoke('chrome:launch', url),
  listChromeTabs: (opts) => ipcRenderer.invoke('chrome:tabs', opts),
  scanBrowserProcesses: () => ipcRenderer.invoke('chrome:scan-processes'),
  evalInChromeTab: (wsUrl, expression) =>
    ipcRenderer.invoke('chrome:eval', { wsUrl, expression }),
  sendBridgeTabCmd: (tabId, cmd, data = {}) =>
    ipcRenderer.invoke('chrome:bridge-cmd', { tabId, cmd, data }),
  setupBridgeExtension: (opts = {}) => ipcRenderer.invoke('bridge:setup', opts),
  lmsFetch: (payload) => ipcRenderer.invoke('lms:fetch', payload),
  getAppVersion: () => ipcRenderer.invoke('app:version'),
  authGetConfig: () => ipcRenderer.invoke('auth:get-config'),
  authSaveConfig: (cfg) => ipcRenderer.invoke('auth:save-config', cfg),
  authTestDb: (cfg) => ipcRenderer.invoke('auth:test-db', cfg),
  authSession: () => ipcRenderer.invoke('auth:session'),
  authRegister: (payload) => ipcRenderer.invoke('auth:register', payload),
  authLogin: (payload) => ipcRenderer.invoke('auth:login', payload),
  authSyncNotes: (notesText) => ipcRenderer.invoke('auth:sync-notes', notesText),
  authLogout: () => ipcRenderer.invoke('auth:logout'),
  checkForUpdate: (overrideUrl) => ipcRenderer.invoke('update:check', overrideUrl),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateAvailable: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('update:available', handler);
    return () => ipcRenderer.removeListener('update:available', handler);
  },
  onUpdateProgress: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('update:progress', handler);
    return () => ipcRenderer.removeListener('update:progress', handler);
  },
  listGeminiModels: (apiKey, forceRefresh = false) =>
    ipcRenderer.invoke('gemini:list-models', { apiKey, forceRefresh }),
  generateGemini: (payload) => ipcRenderer.invoke('gemini:generate', payload),
  saveAiCache: (payload) => ipcRenderer.invoke('ai:save-cache', payload),
  invalidateAiCache: (cacheKey) => ipcRenderer.invoke('ai:invalidate-cache', cacheKey),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url)
});
