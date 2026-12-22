const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("optimizerApp", {
  onDiagnosticIssue: handler => {
    const wrapped = (_event, payload) => handler(payload);
    ipcRenderer.on("diagnostics:issue", wrapped);
    return () => ipcRenderer.removeListener("diagnostics:issue", wrapped);
  },
  getDiagnostics: () => ipcRenderer.invoke("diagnostics:state"),
  exportDiagnostics: () => ipcRenderer.invoke("diagnostics:report"),
  openDiagnostics: () => ipcRenderer.invoke("diagnostics:open"),
  reportIssue: payload => ipcRenderer.invoke("diagnostics:renderer", payload),
  getUpdateState: () => ipcRenderer.invoke("updates:get-state"),
  saveUpdateServer: url => ipcRenderer.invoke("updates:save-server", url),
  saveUpdateAccess: token => ipcRenderer.invoke("updates:save-access", token),
  checkUpdates: () => ipcRenderer.invoke("updates:check"),
  installUpdate: () => ipcRenderer.invoke("updates:install"),
  onUpdateState: handler => {
    const wrapped = (_event, state) => handler(state);
    ipcRenderer.on("updates:state", wrapped);
    return () => ipcRenderer.removeListener("updates:state", wrapped);
  },
  getState: () => ipcRenderer.invoke("runner:get-state"),
  startRunner: (options) => ipcRenderer.invoke("runner:start", options),
  stopRunner: (runId) => ipcRenderer.invoke("runner:stop", runId),
  loadSetup: () => ipcRenderer.invoke("app:load-setup"),
  saveChartUrl: (chartUrl) => ipcRenderer.invoke("app:save-chart-url", chartUrl),
  saveParams: (rows) => ipcRenderer.invoke("app:save-params", rows),
  wipeAdaptiveData: () => ipcRenderer.invoke("app:wipe-adaptive-data"),
  getUiState: () => ipcRenderer.invoke("app:get-ui-state"),
  saveUiState: (state) => ipcRenderer.invoke("app:save-ui-state", state),
  getSetupState: () => ipcRenderer.invoke("setup:get-state"),
  startSetupTask: (taskName) => ipcRenderer.invoke("setup:start-task", taskName),
  stopSetupTask: () => ipcRenderer.invoke("setup:stop-task"),
  sendSetupEnter: () => ipcRenderer.invoke("setup:send-enter"),
  annotate:(name,n,data)=>ipcRenderer.invoke("results:annotate",name,n,data),
  applyTrial:(name,n)=>ipcRenderer.invoke("results:applyTrial",name,n),
  resumeResult:name=>ipcRenderer.invoke("results:resume",name),
  trialFiles:(name,n)=>ipcRenderer.invoke("results:trialFiles",name,n),
  trialPreset:(name,n)=>ipcRenderer.invoke("results:trialPreset",name,n),
  exportResult:name=>ipcRenderer.invoke("results:export",name),
  listResults: () => ipcRenderer.invoke("results:list"),
  deleteResult: (name) => ipcRenderer.invoke("results:delete", name),
  loadStrategyResults: (name, metric, limit) => ipcRenderer.invoke("results:viewer", name, metric, limit),
  openResult: (name) => ipcRenderer.invoke("results:open", name),
  revealResult: (name) => ipcRenderer.invoke("results:reveal", name),
  onRunnerProgress: handler => {
    const wrapped = (_event, payload) => handler(payload);
    ipcRenderer.on("runner-progress", wrapped);
    return () => ipcRenderer.removeListener("runner-progress", wrapped);
  },
  onRunnerLog: (handler) => {
    const wrapped = (_event, payload) => handler(payload);
    ipcRenderer.on("runner-log", wrapped);
    return () => ipcRenderer.removeListener("runner-log", wrapped);
  },
  onRunnerStatus: (handler) => {
    const wrapped = (_event, payload) => handler(payload);
    ipcRenderer.on("runner-status", wrapped);
    return () => ipcRenderer.removeListener("runner-status", wrapped);
  },
  onSetupLog: (handler) => {
    const wrapped = (_event, payload) => handler(payload);
    ipcRenderer.on("setup-log", wrapped);
    return () => ipcRenderer.removeListener("setup-log", wrapped);
  },
  onSetupStatus: (handler) => {
    const wrapped = (_event, payload) => handler(payload);
    ipcRenderer.on("setup-status", wrapped);
    return () => ipcRenderer.removeListener("setup-status", wrapped);
  },
});
