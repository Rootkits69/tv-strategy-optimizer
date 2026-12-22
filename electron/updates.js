const fs = require('fs');
const path = require('path');

function createUpdateService({app, safeStorage, dataRoot, canRestart, notify, makeUpdater, publicFeed = null, updateServerUrl = "", platform = process.platform, portable = Boolean(process.env.PORTABLE_EXECUTABLE_DIR)}) {
  const credentialFile = path.join(dataRoot, 'activation-access.bin');
  const supported = app.isPackaged && platform === 'win32' && !portable;
  const serverFile = path.join(dataRoot, 'update-server.json');
  function normalizeServerUrl(value) {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Enter the HTTPS address of the update server.');
    return url.origin;
  }
  let serverUrl = '';
  try {serverUrl = normalizeServerUrl(fs.existsSync(serverFile) ? JSON.parse(fs.readFileSync(serverFile, 'utf8')).url : updateServerUrl);} catch (_) {}
  let updater;
  let checking;
  const githubUpdates = Boolean(publicFeed);
  let state = {status: 'idle', version: app.getVersion(), configured: githubUpdates || fs.existsSync(credentialFile), supported, publicFeed: githubUpdates, serverUrl: githubUpdates ? '' : serverUrl};
  const set = patch => { state = {...state, ...patch}; notify(state); return state; };
  const readToken = () => {
    if (!fs.existsSync(credentialFile)) return null;
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows credential encryption is unavailable.');
    return safeStorage.decryptString(fs.readFileSync(credentialFile));
  };
  const ensureUpdater = () => {
    if (updater) return updater;
    if (githubUpdates) {
      updater = makeUpdater(publicFeed);
    } else {
      const token = readToken();
      if (!token) return null;
      updater = makeUpdater({provider: 'generic', url: serverUrl + '/updates/', useMultipleRangeRequest: false});
      updater.requestHeaders = {Authorization: `Bearer ${token}`};
    }
    updater.disableDifferentialDownload = true;
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = false;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    // The updater may otherwise log HTTP headers containing private credentials.
    updater.logger = null;
    updater.on('checking-for-update', () => set({status: 'checking', message: 'Checking for updates…'}));
    updater.on('update-available', info => set({status: 'downloading', nextVersion: info.version, message: `Downloading ${info.version}…`}));
    updater.on('update-not-available', () => set({status: 'current', message: 'You have the latest published version.'}));
    updater.on('download-progress', progress => set({status: 'downloading', message: `Downloading update: ${Math.round(progress.percent)}%`}));
    updater.on('update-downloaded', info => set({status: 'ready', nextVersion: info.version, message: `Version ${info.version} is ready. Restart when your runs finish.`}));
    const errorMessage = githubUpdates ? 'Update failed. Check your connection and try again.' : 'Update failed. Check your activation key, update server and connection.';
    updater.on('error', () => set({status: 'error', message: errorMessage}));
    return updater;
  };
  return {
    getState: () => ({...state}),
    saveServerUrl(value) {
      if (githubUpdates) throw new Error('This edition receives updates from public GitHub Releases.');
      if (checking || ['downloading', 'ready'].includes(state.status)) throw new Error('Wait for the update to finish.');
      serverUrl = normalizeServerUrl(value);
      fs.writeFileSync(serverFile, JSON.stringify({url: serverUrl}));
      updater = undefined;
      return set({serverUrl, status: 'idle', message: 'Update server saved.'});
    },
    saveAccess(token) {
      if (githubUpdates) throw new Error('This edition does not require an activation key.');
      if (checking || ['downloading', 'ready'].includes(state.status)) throw new Error('Wait for this update to finish before changing access.');
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,128}$/.test(token.trim()) || /^(github_pat_|ghp_)/.test(token.trim())) throw new Error('Enter an activation key from the app owner, not a GitHub token.');
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows credential encryption is unavailable; access was not saved.');
      fs.writeFileSync(credentialFile, safeStorage.encryptString(token.trim()));
      updater = undefined;
      return set({configured: true, status: 'idle', message: 'Private update access saved on this PC.'});
    },
    async check() {
      if (!supported) return set({status: 'unavailable', message: 'Install the Setup EXE to receive automatic updates.'});
      if (checking || ['checking', 'downloading', 'ready'].includes(state.status)) return {...state};
      try {
        if (!githubUpdates && !serverUrl) return set({status: 'server-required', message: 'Enter the update server address below.'});
        const client = ensureUpdater();
        if (!client) return set({status: 'access-required', message: 'Enter your activation key below to enable updates.'});
        checking = client.checkForUpdates();
        await checking;
      } catch (_) {
        set({status: 'error', message: githubUpdates ? 'Update failed. Check your connection and try again.' : 'Update failed. Check your repository access, published release and connection.'});
      } finally { checking = null; }
      return {...state};
    },
    install() {
      if (state.status !== 'ready' || !updater) throw new Error('No downloaded update is ready.');
      if (!canRestart()) throw new Error('Finish or stop all optimization and setup tasks before updating.');
      updater.quitAndInstall(false, true);
      return {ok: true};
    }
  };
}
module.exports = {createUpdateService};
