const path = require("path");
const fs = require("fs");
const { app, BrowserWindow, ipcMain, shell, safeStorage, dialog } = require("electron");
const { fork, spawn } = require("child_process");
const { requireOptimizationRows } = require("../run-validation");
const { readStrategyViewerData } = require("../results");

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
if (process.platform === "win32") app.setAppUserModelId("com.rootkits.tvoptimizer");
let mainWindow = null;
app.on("second-instance", () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});
let updates = null;
const runners = new Map();
let nextRunNumber = 1;
let setupProcess = null;
const projectRoot = path.resolve(__dirname, "..");
const bundledBrowserPath = path.join(process.resourcesPath, "browsers");
const browserBundled = app.isPackaged && fs.existsSync(bundledBrowserPath);
if (browserBundled) process.env.PLAYWRIGHT_BROWSERS_PATH = bundledBrowserPath;
// Packaged applications must keep mutable files outside the application bundle.
const dataRoot = app.isPackaged ? app.getPath("userData") : path.join(app.getPath("userData"), "development");
fs.mkdirSync(dataRoot, { recursive: true });
const configPath = path.join(dataRoot, "config.json");
const templatePath = path.join(dataRoot, "params_template.csv");
if (!fs.existsSync(configPath)) fs.copyFileSync(path.join(projectRoot, "config.json"), configPath);
if (!fs.existsSync(templatePath)) fs.copyFileSync(path.join(projectRoot, "params_template.csv"), templatePath);
const paramsPath = path.join(dataRoot, "params.csv");
const learningStatePath = path.join(dataRoot, "learning_state.json");
const uiStatePath = path.join(dataRoot, "app_ui_state.json");
const runsPath = path.join(dataRoot, "runs");
const {createDiagnostics, taskEventLevel} = require("./diagnostics");
const diagnostics = createDiagnostics({directory: path.join(dataRoot, "diagnostics"), version: app.getVersion()});
const historyFile = path.join(dataRoot, "run-history.json");
let previousRuns = [];
try {previousRuns = JSON.parse(fs.readFileSync(historyFile, "utf8")).slice(-30).map(run => ({...run, running: false, status: run.running ? "interrupted" : run.status}));} catch (_) {}
function persistRunHistory() {
  try {fs.writeFileSync(historyFile + ".tmp", JSON.stringify(getRunnerStates().slice(-30)));fs.renameSync(historyFile + ".tmp", historyFile);} catch (_) {diagnostics.write("warning", "storage", "Could not save run history. Results files remain separate.");}
}
process.on("uncaughtException", error => {
  diagnostics.write("fatal", "main", error.stack || error.message);
  dialog.showErrorBox("Strategy Optimizer needs to restart", "An unexpected issue occurred. Your saved results remain on this PC. Restart the app and check Diagnostics for a report.");
  stopRunner(); stopSetupTask();
  app.exit(1);
});
process.on("unhandledRejection", error => {const entry = diagnostics.write("error", "main-promise", error?.stack || String(error));sendToRenderer("diagnostics:issue", entry);});
app.on("child-process-gone", (_event, details) => diagnostics.write("error", "child-process", JSON.stringify({type: details.type, reason: details.reason, exitCode: details.exitCode})));


function sendToRenderer(channel, payload) {
  if (channel === "runner-log" || channel === "setup-log") {
    const text = String(payload.text || "");
    diagnostics.write(/\[FAIL\]|Fatal error/.test(text) ? "error" : payload.stream === "stderr" || /\[WARN\]|\[RETRY\]/.test(text) ? "warning" : "info", payload.runId || channel, text);
  }
  if (channel === "runner-status" || channel === "setup-status") {
    diagnostics.write(taskEventLevel(payload), channel, JSON.stringify({runId: payload.runId, task: payload.taskName, status: payload.status, running: payload.running, code: payload.code, signal: payload.signal}));
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(channel, payload);
}

function getTimestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return [
    d.getFullYear(),
    pad(d.getMonth() + 1),
    pad(d.getDate()),
  ].join("-") + "_" + [
    pad(d.getHours()),
    pad(d.getMinutes()),
    pad(d.getSeconds()),
  ].join("-");
}

function createRunId() {
  return `run-${getTimestamp()}-${process.pid}-${String(nextRunNumber++).padStart(3, "0")}`;
}

function buildRunnerArgs(options = {}, runFiles = {}) {
  const args = [
    "--run-id", runFiles.runId,
    "--config", runFiles.configPath,
    "--params", runFiles.paramsPath,
    "--template", runFiles.templatePath,
    "--learning-state", runFiles.learningStatePath,
    "--results", runFiles.resultsPath,
    "--failure-prefix", runFiles.failurePrefix,
  ];
  if (runFiles.authPath) {
    args.push("--auth", runFiles.authPath);
  }
  if (options.sampleSize && Number(options.sampleSize) > 0) {
    args.push("--sample", String(Number(options.sampleSize)));
  }
  if (options.resumeFile && String(options.resumeFile).trim()) {
    args.push("--resume", String(options.resumeFile).trim());
  }
  if (options.noAdaptive) {
    args.push("--no-adaptive");
  }
  if (options.wipeMemory) {
    args.push("--wipe-memory");
  }
  return args;
}

function killProcess(child) {
  if (!child) return;
  const pid = child.pid;
  const isWin = process.platform === "win32";
  if (isWin && pid) {
    spawn("taskkill", ["/pid", String(pid), "/t", "/f"]);
  } else {
    child.kill("SIGTERM");
  }
}

function stopRunner(runId) {
  for (const run of runners.values()) {
    if (!run.running || (runId && run.runId !== runId)) continue;
    run.stopRequested = true;
    run.status = "stopping";
    killProcess(run.process);
  }
}

function getRunnerStates() {
  return Array.from(runners.values()).map((run) => ({
    runId: run.runId,
    pid: run.process?.pid || null,
    running: run.running,
    status: run.status,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    code: run.code,
    signal: run.signal,
    args: run.args,
    resultsPath: run.resultsPath,
    runDir: run.runDir,
    progress: run.progress || null,
  })).concat(previousRuns.filter(run => !runners.has(run.runId))).sort((a, b) => new Date(a.startedAt || 0) - new Date(b.startedAt || 0));
}

function pruneRunnerMemory() {
  previousRuns = getRunnerStates().filter(run => !run.running).slice(-30);
  const finished = [...runners.values()].filter(run => !run.running).sort((a,b) => new Date(b.startedAt) - new Date(a.startedAt));
  for (const old of finished.slice(30)) runners.delete(old.runId);
}

function normalizeRunnerRows(rows) {
  const header = ["parameter", "label", "type", "defaultValue", "options", "start", "end", "step", "occurrence", "dependsOn", "requiredValue"];
  return (rows || []).map((r) => ({
    parameter: String(r.parameter || "").trim(),
    label: String(r.label || "").trim(),
    type: String(r.type || "").trim(),
    defaultValue: String(r.defaultValue ?? "").trim(),
    options: String(r.options ?? "").trim(),
    start: String(r.start ?? "").trim(),
    end: String(r.end ?? "").trim(),
    step: String(r.step ?? "").trim(),
    occurrence: String(r.occurrence ?? "1").trim() || "1",
    dependsOn: String(r.dependsOn ?? "").trim(),
    requiredValue: String(r.requiredValue ?? "").trim(),
  })).filter((r) => r.parameter && r.label && r.type).map((r) => {
    if (r.type === "checkbox") {
      const selected = String(r.options || "")
        .split("|")
        .map((v) => v.trim().toLowerCase())
        .filter((v) => v === "false" || v === "true");
      const options = selected.length ? Array.from(new Set(selected)).join("|") : (r.defaultValue === "true" ? "true" : "false");
      r.defaultValue = options.split("|")[0] || "false";
      r.options = options;
      r.start = "";
      r.end = "";
      r.step = "";
    }
    const out = {};
    header.forEach((h) => { out[h] = r[h] ?? ""; });
    return out;
  });
}

function createRunSnapshot(options = {}) {
  if (Array.isArray(options.selectedRows)) requireOptimizationRows(normalizeRunnerRows(options.selectedRows));
  const runId = createRunId();
  const runDir = path.join(runsPath, runId);
  fs.mkdirSync(runDir, { recursive: true });

  const runConfigPath = path.join(runDir, "config.json");
  const runParamsPath = path.join(runDir, "params.csv");
  const runTemplatePath = path.join(runDir, "params_template.csv");
  const runLearningStatePath = path.join(runDir, "learning_state.json");
  const resultsPath = options.resumeFile && String(options.resumeFile).trim()
    ? path.resolve(dataRoot, String(options.resumeFile).trim())
    : path.join(dataRoot, `results_${runId}.csv`);
  const failurePrefix = path.join(runDir, `debug-failed-${runId}`);
  const authPath = path.join(dataRoot, "auth.json");

  const cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
  if (options.chartUrl && String(options.chartUrl).trim()) {
    cfg.chartUrl = String(options.chartUrl).trim();
  }
  fs.writeFileSync(runConfigPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");

  const selectedRows = Array.isArray(options.selectedRows) ? normalizeRunnerRows(options.selectedRows) : null;
  if (selectedRows && selectedRows.length > 0) {
    writeCsv(runParamsPath, ["parameter", "label", "type", "defaultValue", "options", "start", "end", "step", "occurrence", "dependsOn", "requiredValue"], selectedRows);
  } else {
    if (!fs.existsSync(paramsPath)) {
      throw new Error(
        "params.csv not found. Go to Parameters, enable at least one parameter, and click 'Save to params.csv' before starting a run."
      );
    }
    fs.copyFileSync(paramsPath, runParamsPath);
  }
  fs.copyFileSync(templatePath, runTemplatePath);
  fs.writeFileSync(runLearningStatePath, JSON.stringify(createEmptyLearningState(), null, 2) + "\n", "utf8");

  return {
    runId,
    runDir,
    configPath: runConfigPath,
    paramsPath: runParamsPath,
    templatePath: runTemplatePath,
    learningStatePath: runLearningStatePath,
    resultsPath,
    failurePrefix,
    authPath: fs.existsSync(authPath) ? authPath : null,
  };
}

function ensureResumeFileAvailable(resumeFile) {
  if (!resumeFile || !String(resumeFile).trim()) return;
  const target = path.resolve(dataRoot, String(resumeFile).trim());
  for (const run of runners.values()) {
    if (run.running && run.resultsPath && path.resolve(run.resultsPath) === target) {
      throw new Error(`Resume file is already being used by ${run.runId}.`);
    }
  }
}

function prepareRunFiles(options){
    const runFiles=createRunSnapshot(options);
    const template = readCsv(runFiles.templatePath);
    for (const row of template) if (Object.hasOwn(options.fixedValues || {},row.parameter)) row.defaultValue = options.fixedValues[row.parameter];
    if (template.length) writeCsv(runFiles.templatePath,Object.keys(template[0]),template);
    const cfg=JSON.parse(fs.readFileSync(runFiles.configPath));
    cfg.interval=options.interval || "current";cfg.period=options.period || "30";
    fs.writeFileSync(runFiles.configPath,JSON.stringify(cfg,null,2));
    return runFiles;
}
function startRunner(options) {
  ensureResumeFileAvailable(options?.resumeFile);
  const runnerPath=path.join(projectRoot,"runner.js"),runFiles=options.restore || prepareRunFiles(options);
  if(runners.get(runFiles.runId)?.running)throw Error("Run is already active.");
  const planPath=path.join(runFiles.runDir,"plan.json");
  function checkpoint(status) {
    const plan={status,sampleSize:options.sampleSize,noAdaptive:options.noAdaptive,remaining:options.remaining||[],files:runFiles};
    fs.writeFileSync(planPath+".tmp",JSON.stringify(plan,null,2));fs.renameSync(planPath+".tmp",planPath);
  }
  checkpoint("running");
  const args = buildRunnerArgs(options, runFiles);

  const child = fork(runnerPath, args, {
    cwd: dataRoot,
    silent: true,
    env: (() => {
      const e = { ...process.env };
      // On Windows, pin Playwright to the per-user LOCALAPPDATA location.
      // On macOS/Linux, leave it unset so Playwright uses its native default cache.
      if (process.platform === "win32") {
        e.PLAYWRIGHT_BROWSERS_PATH = e.PLAYWRIGHT_BROWSERS_PATH && !e.PLAYWRIGHT_BROWSERS_PATH.includes("cursor-sandbox") ? e.PLAYWRIGHT_BROWSERS_PATH : path.join(
          process.env.LOCALAPPDATA || path.join(require("os").homedir(), "AppData", "Local"),
          "ms-playwright"
        );
      } else {
        if (e.PLAYWRIGHT_BROWSERS_PATH?.includes("cursor-sandbox")) delete e.PLAYWRIGHT_BROWSERS_PATH;
      }
      delete e.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD;
      return e;
    })(),
  });

  const run = {
    ...runFiles,
    process: child,
    args,
    running: true,
    status: "running",
    startedAt: new Date().toISOString(),
    endedAt: null,
    code: null,
    signal: null,
  };
  runners.set(run.runId, run);
  persistRunHistory();
  child.on("message", message => {
    if (message?.type !== "progress") return;
    const {type, ...progress} = message;
    run.progress = {...run.progress, ...progress};
    run.lastActivityAt = new Date().toISOString();
    persistRunHistory();
    sendToRenderer("runner-progress", {runId: run.runId, progress: run.progress});
  });

  sendToRenderer("runner-status", {
    runId: run.runId,
    running: true,
    status: "running",
    pid: child.pid,
    args,
    startedAt: run.startedAt,
    resultsPath: run.resultsPath,
    runDir: run.runDir,
  });

  child.stdout.on("data", (chunk) => {
    sendToRenderer("runner-log", {
      runId: run.runId,
      stream: "stdout",
      text: String(chunk),
    });
  });

  child.stderr.on("data", (chunk) => {
    sendToRenderer("runner-log", {
      runId: run.runId,
      stream: "stderr",
      text: String(chunk),
    });
  });

  child.on("exit", (code, signal) => {
    run.running = false;
    run.status = run.stopRequested ? "stopped" : code === 0 ? "completed" : "failed";
    checkpoint(run.status==="completed" && options.remaining?.length ? "continuing" : run.status);
    if (run.status === "completed" && options.remaining?.length) {
      const [next,...remaining]=options.remaining;
      try { if(!fs.existsSync(path.join(next.restore.runDir,"plan.json")))startRunner({...next,remaining}); checkpoint("completed"); } catch(error){sendToRenderer("runner-log",{runId:run.runId,stream:"stderr",text:error.message})}
    }
    run.endedAt = new Date().toISOString();
    run.code = code;
    run.signal = signal;
    persistRunHistory();
    pruneRunnerMemory();
    sendToRenderer("runner-status", {
      runId: run.runId,
      running: false,
      status: run.status,
      code,
      signal,
      endedAt: run.endedAt,
      resultsPath: run.resultsPath,
    });
  });

  child.on("error", (error) => {
    run.running = false;
    run.status = "error";
    persistRunHistory();
    run.endedAt = new Date().toISOString();
    sendToRenderer("runner-log", {
      runId: run.runId,
      stream: "stderr",
      text: `[electron] Runner error: ${error.message}\n`,
    });
    sendToRenderer("runner-status", {
      runId: run.runId,
      running: false,
      status: "error",
      error: error.message,
      endedAt: run.endedAt,
    });
  });

  return { runId: run.runId, pid: child.pid, resultsPath: run.resultsPath, runDir: run.runDir };
}

function isWindows() {
  return process.platform === "win32";
}

function startSetupTask(taskName) {
  if (setupProcess) {
    throw new Error("A setup task is already running.");
  }

  let child = null;
  if (taskName === "install-chromium" && browserBundled) {
    sendToRenderer("setup-log", { stream: "stdout", text: "Chromium is included. It updates with the application.\n" });
    return;
  }

  // On Windows, point Playwright explicitly to the standard user-level browser install location.
  // Deleting the var there causes playwright-core to fall back to .local-browsers (wrong),
  // and setting it to "" causes EINVAL on Windows spawn.
  // On macOS/Linux, leave it unset so Playwright uses its native default cache.
  const cleanEnv = { ...process.env };
  if (process.platform === "win32") {
    cleanEnv.PLAYWRIGHT_BROWSERS_PATH = cleanEnv.PLAYWRIGHT_BROWSERS_PATH && !cleanEnv.PLAYWRIGHT_BROWSERS_PATH.includes("cursor-sandbox") ? cleanEnv.PLAYWRIGHT_BROWSERS_PATH : path.join(
      process.env.LOCALAPPDATA || path.join(require("os").homedir(), "AppData", "Local"),
      "ms-playwright"
    );
  } else {
    if (cleanEnv.PLAYWRIGHT_BROWSERS_PATH?.includes("cursor-sandbox")) delete cleanEnv.PLAYWRIGHT_BROWSERS_PATH;
  }
  delete cleanEnv.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD;
  cleanEnv.ELECTRON_RUN_AS_NODE = "1";

  if (taskName === "install-chromium") {
    const playwrightCli = path.join(projectRoot, "node_modules", "playwright", "cli.js");
    child = spawn(process.execPath, [playwrightCli, "install", "chromium"], {
      cwd: dataRoot,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: cleanEnv,
    });
  } else if (taskName === "save-session") {
    child = fork(path.join(projectRoot, "save-session.js"), [], {
      cwd: dataRoot,
      stdio: ["pipe", "pipe", "pipe", "ipc"],
      windowsHide: true,
      env: cleanEnv,
    });
  } else if (taskName === "extract-params") {
    child = spawn(process.execPath, [path.join(projectRoot, "extract-params.js")], {
      cwd: dataRoot,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: cleanEnv,
    });
  } else {
    throw new Error(`Unknown setup task: ${taskName}`);
  }

  child.setupTaskName = taskName;
  setupProcess = child;
  sendToRenderer("setup-status", { running: true, taskName, pid: child.pid });

  child.stdout.on("data", (chunk) => {
    const text = String(chunk);
    sendToRenderer("setup-log", { stream: "stdout", text });
  });
  child.stderr.on("data", (chunk) => {
    const text = String(chunk);
    sendToRenderer("setup-log", { stream: "stderr", text });
  });
  child.on("exit", (code, signal) => {
    sendToRenderer("setup-status", { running: false, taskName, code, signal, stopped: Boolean(child.stopRequested) });
    if (taskName === "extract-params" && code === 0) {
      try {fs.writeFileSync(path.join(dataRoot, "setup-progress.json"), JSON.stringify({extracted: true}));} catch (_) {diagnostics.write("warning", "setup", "Could not persist extraction completion marker.");}
    }
    setupProcess = null;
  });
  child.on("error", (error) => {
    sendToRenderer("setup-log", { stream: "stderr", text: `${error.message}\n` });
    sendToRenderer("setup-status", { running: false, taskName, code: -1, signal: null });
    setupProcess = null;
  });
}

function stopSetupTask() {
  if (!setupProcess) return;
  setupProcess.stopRequested = true;
  const pid = setupProcess.pid;
  if (isWindows() && pid) {
    spawn("taskkill", ["/pid", String(pid), "/t", "/f"]);
  } else {
    setupProcess.kill("SIGTERM");
  }
}

function sendSetupEnter() {
  if (!setupProcess || setupProcess.setupTaskName !== "save-session" || !setupProcess.connected) throw new Error("Open the TradingView login window first.");
  if (typeof setupProcess.send === "function") {
    setupProcess.send({ type: "confirm" });
  } else if (setupProcess.stdin) {
    setupProcess.stdin.write("\n");
  }
}

function splitCsvLine(line) {
  const out = [];
  let curr = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        curr += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === "," && !inQuotes) {
      out.push(curr);
      curr = "";
      continue;
    }
    curr += ch;
  }
  out.push(curr);
  return out;
}

function csvEscape(value) {
  const s = String(value ?? "");
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function firstNonBlank(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      return String(value).trim();
    }
  }
  return "";
}

function readCsv(filePath) {
  const raw = fs.readFileSync(filePath, "utf8").replace(/\r/g, "");
  const lines = raw.split("\n").filter((line) => line.trim() !== "");
  if (!lines.length) return [];
  const header = splitCsvLine(lines[0]).map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const cols = splitCsvLine(line);
    const row = {};
    header.forEach((h, idx) => {
      row[h] = String(cols[idx] ?? "").trim();
    });
    return row;
  });
}

function writeCsv(filePath, header, rows) {
  const head = header.join(",");
  const body = rows
    .map((row) => header.map((h) => csvEscape(row[h] ?? "")).join(","))
    .join("\n");
  const text = `${head}\n${body}${body ? "\n" : ""}`;
  fs.writeFileSync(filePath, text, "utf8");
}

function normalizeTemplateRows(rows) {
  return rows.map((r) => ({
    parameter: r.parameter || "",
    label: r.label || "",
    type: (r.type || "").toLowerCase(),
    defaultValue: firstNonBlank(r.defaultValue, r.start),
    options: r.options || "",
    start: r.start || "",
    end: r.end || "",
    step: r.step || "",
    occurrence: firstNonBlank(r.occurrence, "1"),
    dependsOn: r.dependsOn || "",
    requiredValue: r.requiredValue || "",
  })).filter((r) => r.parameter && r.label && r.type);
}

function loadTemplateAndCurrentParams() {
  const templateRows = normalizeTemplateRows(readCsv(templatePath));
  const currentRows = fs.existsSync(paramsPath) ? readCsv(paramsPath) : [];
  const currentMap = {};
  for (const row of currentRows) {
    if (row.parameter) currentMap[row.parameter] = row;
  }
  let extraction=null;try{extraction=JSON.parse(fs.readFileSync(path.join(dataRoot,"extraction.json")))}catch{}
  return { templateRows, currentMap, extraction };
}

function createEmptyLearningState() {
  return {
    runCount: 0,
    bestScore: null,
    bestCombo: null,
    valueStats: {},
    seenComboKeys: [],
    lastCombo: null,
    lastComboKey: null,
    updatedAt: new Date().toISOString(),
  };
}

function loadUiState() {
  if (!fs.existsSync(uiStatePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(uiStatePath, "utf8"));
  } catch {
    return {};
  }
}

function saveUiState(state) {
  const payload = {
    ...(state || {}),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(uiStatePath, JSON.stringify(payload, null, 2) + "\n", "utf8");
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 920,
    minWidth: 980,
    minHeight: 700,
    icon: path.join(__dirname, "assets", "app.ico"),
    backgroundColor: "#0b1020",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    diagnostics.write("error", "renderer-crash", JSON.stringify(details));
    dialog.showMessageBox(mainWindow, {type: "error", title: "The interface stopped responding", message: "Your saved results are safe. Reload the interface to reconnect to any running tasks.", buttons: ["Reload interface", "Close"], defaultId: 0}).then(result => {if (!mainWindow.isDestroyed()) {if (result.response === 0) mainWindow.reload(); else mainWindow.close();}});
  });
  mainWindow.on("unresponsive", () => diagnostics.write("warning", "window", "Interface became unresponsive."));
  mainWindow.on("responsive", () => diagnostics.write("info", "window", "Interface is responding again."));
  mainWindow.webContents.on("did-fail-load", (_event, code, description) => diagnostics.write("error", "page-load", code + " " + description));
  mainWindow.loadFile(path.join(__dirname, "index.html"));
}

ipcMain.handle("runner:get-state", () => {
  return {
    running: getRunnerStates().some((run) => run.running),
    runs: getRunnerStates(),
  };
});

ipcMain.handle("runner:start", async (_event, options) => {
  const {intervals=["current"], periods=["30"],restore,remaining:ignored,...base}=options||{};
  const jobs=intervals.flatMap(interval=>periods.map(period=>({...base,interval,period})));
  if(!jobs.length || jobs.some(j=>!["7","30","90","365"].includes(String(j.period)) || !/^(current|30s|[1-9]\d{0,3})$/.test(j.interval)))throw Error("Invalid timeframes or periods.");
  if(jobs.length>1 && base.resumeFile)throw Error("Use Resume on the original results file.");
  const [first,...remaining]=jobs.map(job=>({...job,restore:prepareRunFiles(job)}));
  return {ok:true,...startRunner({...first,remaining})};
});

ipcMain.handle("runner:stop", async (_event, runId) => {
  stopRunner(runId || null);
  return { ok: true };
});

ipcMain.handle("setup:get-state", async () => ({
  running: Boolean(setupProcess),
  pid: setupProcess?.pid || null,
  taskName: setupProcess?.setupTaskName || null,
}));

ipcMain.handle("setup:start-task", async (_event, taskName) => {
  startSetupTask(String(taskName || ""));
  return { ok: true };
});

ipcMain.handle("setup:stop-task", async () => {
  stopSetupTask();
  return { ok: true };
});

ipcMain.handle("setup:send-enter", async () => {
  sendSetupEnter();
  return { ok: true };
});

ipcMain.handle("app:load-setup", async () => {
  const cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const { templateRows, currentMap, extraction } = loadTemplateAndCurrentParams();
  return {
    chartUrl: cfg.chartUrl || "",
    browserBundled,
    hasSession: fs.existsSync(path.join(dataRoot, "auth.json")),
    extraction,
    hasExtracted: fs.existsSync(path.join(dataRoot, "setup-progress.json")),
    templateRows,
    currentMap,
  };
});

ipcMain.handle("app:save-chart-url", async (_event, chartUrl) => {
  const cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
  cfg.chartUrl = String(chartUrl || "").trim();
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  return { ok: true };
});

ipcMain.handle("app:save-params", async (_event, selectedRows) => {
  const header = ["parameter", "label", "type", "defaultValue", "options", "start", "end", "step", "occurrence", "dependsOn", "requiredValue"];
  const rows = (selectedRows || []).map((r) => ({
    parameter: String(r.parameter || "").trim(),
    label: String(r.label || "").trim(),
    type: String(r.type || "").trim(),
    defaultValue: String(r.defaultValue ?? "").trim(),
    options: String(r.options ?? "").trim(),
    start: String(r.start ?? "").trim(),
    end: String(r.end ?? "").trim(),
    step: String(r.step ?? "").trim(),
    occurrence: String(r.occurrence ?? "1").trim() || "1",
    dependsOn: String(r.dependsOn ?? "").trim(),
    requiredValue: String(r.requiredValue ?? "").trim(),
  })).filter((r) => r.parameter && r.label && r.type).map((r) => {
    if (r.type === "checkbox") {
      const selected = String(r.options || "")
        .split("|")
        .map((v) => v.trim().toLowerCase())
        .filter((v) => v === "false" || v === "true");
      const options = selected.length ? Array.from(new Set(selected)).join("|") : (r.defaultValue === "true" ? "true" : "false");
      r.defaultValue = options.split("|")[0] || "false";
      r.options = options;
      r.start = "";
      r.end = "";
      r.step = "";
    }
    return r;
  });

  writeCsv(paramsPath, header, rows);
  return { ok: true, count: rows.length };
});

ipcMain.handle("app:wipe-adaptive-data", async () => {
  const empty = createEmptyLearningState();
  fs.writeFileSync(learningStatePath, JSON.stringify(empty, null, 2) + "\n", "utf8");
  return { ok: true, path: learningStatePath };
});

ipcMain.handle("app:get-ui-state", async () => {
  return loadUiState();
});

ipcMain.handle("app:save-ui-state", async (_event, state) => {
  saveUiState(state);
  return { ok: true, path: uiStatePath };
});

function packageDir(name){
  if(typeof name!=="string" || !/^results_run-[\w-]+\.csv$/.test(name))throw Error("This result has no saved run snapshot.");
  return path.join(runsPath,name.slice(8,-4));
}
function readPlan(name){
 const dir=packageDir(name),file=path.join(dir,"plan.json");
 if(fs.existsSync(file))return JSON.parse(fs.readFileSync(file));
 const previous=getRunnerStates().find(r=>r.runId===path.basename(dir));
 if(!previous || !fs.existsSync(path.join(dir,"params_template.csv")))throw Error("Original run snapshot unavailable.");
 const args=previous.args||[],i=args.indexOf("--sample");
 return {status:previous.status,sampleSize:i>=0?Number(args[i+1]):null,noAdaptive:args.includes("--no-adaptive"),remaining:[]};
}
function canResume(name){
  try {return !["completed","deleted"].includes(readPlan(name).status) && !runners.get(name.slice(8,-4))?.running}catch{return false}
}
ipcMain.handle("results:resume",(_,name)=>{
  const dir=packageDir(name), id=path.basename(dir), result=path.join(dataRoot,name);
  ensureResumeFileAvailable(result);
  const plan=readPlan(name);
  const files={runId:id,runDir:dir,configPath:path.join(dir,"config.json"),paramsPath:path.join(dir,"params.csv"),templatePath:path.join(dir,"params_template.csv"),learningStatePath:path.join(dir,"learning_state.json"),resultsPath:result,failurePrefix:path.join(dir,"debug-failed"),authPath:path.join(dataRoot,"auth.json")};
  return startRunner({restore:files,resumeFile:fs.existsSync(result)?result:null,sampleSize:plan.sampleSize,noAdaptive:plan.noAdaptive,remaining:plan.remaining});
});
function trialDir(name,n){
 if(!Number.isSafeInteger(n)||n<1)throw Error("Invalid trial.");
 return path.join(packageDir(name),"Tests","Test_"+String(n).padStart(5,"0"));
}
ipcMain.handle("results:trialFiles",async(_,name,n)=>{
 let dir;try{dir=trialDir(name,n)}catch{return {available:false,message:"This result predates trial packages. Its metrics and settings are still available, but trade details and screenshots were not saved."}}
 if(!fs.existsSync(dir))return {available:false,message:"This result predates trial packages. Its metrics and settings are still available, but trade details and screenshots were not saved."};
 const read=(f,fallback)=>fs.existsSync(path.join(dir,f))?JSON.parse(fs.readFileSync(path.join(dir,f))):fallback;
 return {preset:read("parameters.json",{}),report:read("report.json",[]),metrics:read("metrics.json",{}),trades:read("trades.json",{headers:[],rows:[]}),annotation:read("annotation.json",{}),
 image:fs.existsSync(path.join(dir,"equity_curve.png"))?"data:image/png;base64,"+fs.readFileSync(path.join(dir,"equity_curve.png")).toString("base64"):null};
});
ipcMain.handle("results:annotate",(_,name,n,annotation)=>{const dir=trialDir(name,n);if(!fs.existsSync(dir))throw Error("Trial unavailable");const file=path.join(dir,"annotation.json");fs.writeFileSync(file+".tmp",JSON.stringify(annotation,null,2));fs.renameSync(file+".tmp",file)});
ipcMain.handle("results:applyTrial",(_,name,n)=>{
 let dir,presetPath;try{dir=packageDir(name);presetPath=path.join(trialDir(name,n),"parameters.json")}catch{return {ok:false,message:"This older result has no saved TradingView session snapshot. Save it as a preset and run it again to apply those settings."}}
 if(!fs.existsSync(presetPath))return {ok:false,message:"This older result has no saved TradingView session snapshot. Save it as a preset and run it again to apply those settings."};
 if(!fs.existsSync(presetPath))throw Error("Trial package unavailable.");
 const child=fork(path.join(projectRoot,"runner.js"),["--config",path.join(dir,"config.json"),"--apply-trial",presetPath,"--auth",path.join(dataRoot,"auth.json")],{cwd:dataRoot,silent:true});
 child.stderr.on("data",b=>sendToRenderer("runner-log",{stream:"stderr",text:String(b)}));
 child.stdout.on("data",b=>sendToRenderer("runner-log",{stream:"stdout",text:String(b)}));return {ok:true};
});
ipcMain.handle("results:trialPreset",async(_,name,n)=>{
 try{return JSON.parse(fs.readFileSync(path.join(trialDir(name,n),"parameters.json")))}catch{}
 const data=await readStrategyViewerData(path.join(dataRoot,name),{metric:"score",limit:-1}),row=data.rows.find(item=>item.testNumber===n);
 if(!row)throw Error("Could not find this trial in the results file.");
 const {templateRows}=loadTemplateAndCurrentParams();
 return {schemaVersion:1,name:`${name} trial ${n}`,createdAt:new Date().toISOString(),chart:data["Chart URL"]||"",strategy:null,symbol:null,timeframe:null,extractedAt:null,conditions:{intervals:["current"],periods:["30"]},parameters:row.settings.map(setting=>{
  const source=templateRows.find(item=>item.label===setting.name)||{};
  const value=String(setting.value??"");
  const tested=setting.kind==="tested";
  return {...source,id:source.parameter||setting.name,label:setting.name,type:source.type||"text",value,options:source.options?source.options.split("|"):[],group:null,bounds:{min:null,max:null},search:{enabled:tested,mode:"single",single:value,list:value,start:value,end:value,step:"1",selectedOptions:[value]}};
 })};
});
ipcMain.handle("results:export",async(_,name)=>{
 if(typeof name!=="string" || path.basename(name)!==name || !/^results_.*\.csv$/i.test(name))throw Error("Invalid results file.");
 const csvFile=path.join(dataRoot,name);
 const {filePath}=await dialog.showSaveDialog(mainWindow,{defaultPath:name.replace(/\.csv$/i,".zip"),filters:[{name:"Run package",extensions:["zip"]},{name:"CSV",extensions:["csv"]},{name:"JSON",extensions:["json"]}]});
 if(!filePath)return;
 if(path.resolve(filePath)===path.resolve(csvFile))throw Error("Choose another destination.");
 if(/\.csv$/i.test(filePath))return fs.copyFileSync(csvFile,filePath);
 if(/\.json$/i.test(filePath)){const table=await require("../results").readResultsTable(csvFile);return fs.writeFileSync(filePath,JSON.stringify(table,null,2))}
 const zip=new (require("adm-zip"))();zip.addLocalFile(csvFile,"","summary.csv");
 try{const dir=packageDir(name);for(const item of ["Tests","params.csv","params_template.csv","config.json","results.db","progress.json","failures.jsonl"]){const file=path.join(dir,item);if(fs.existsSync(file)){if(item==="Tests")zip.addLocalFolder(file,item);else zip.addLocalFile(file)}}}catch(e){if(!e.message.includes("no saved run snapshot"))throw e}
 zip.writeZip(filePath);
});
ipcMain.handle("results:list", async () => {
  const files = fs.readdirSync(dataRoot)
    .filter((f) => /^results_.*\.csv$/i.test(f))
    .map((name) => {
      const fullPath = path.join(dataRoot, name);
      const stat = fs.statSync(fullPath);
      return {
        name,
        fullPath,
        context:(()=>{try{const p=JSON.parse(fs.readFileSync(path.join(packageDir(name),"Tests","Test_00001","parameters.json")));return [p.strategy,p.symbol,p.timeframe,p.dateRange,...p.conditions.periods].join(" ")}catch{return ""}})(),
        recoverable: canResume(name),
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => new Date(b.modifiedAt) - new Date(a.modifiedAt));
  for(const entry of fs.existsSync(runsPath)?fs.readdirSync(runsPath,{withFileTypes:true}):[]){
    if(!entry.isDirectory())continue;
    const name="results_"+entry.name+".csv";
    if(fs.existsSync(path.join(runsPath,entry.name,"plan.json"))&&!files.some(f=>f.name===name)&&canResume(name))files.unshift({name,sizeBytes:0,modifiedAt:fs.statSync(path.join(runsPath,entry.name)).mtime.toISOString(),recoverable:true});
  }
  return files;
});

ipcMain.handle("results:delete", async (_event, name) => {
  const fileName = String(name || "");
  if (path.basename(fileName) !== fileName || !/^results_.*\.csv$/i.test(fileName)) {
    throw new Error("Choose a saved optimizer results file.");
  }
  const fullPath = path.join(dataRoot, fileName);
  if (!fs.existsSync(fullPath)) throw new Error("That results file is no longer available.");
  const target = path.resolve(fullPath);
  const activeRun = Array.from(runners.values()).find(run => run.running && run.resultsPath && path.resolve(run.resultsPath) === target);
  if (activeRun) throw new Error("This results file belongs to a run that is still active. Stop or wait for the run before deleting it.");

  const prompt = {
    type: "warning",
    title: "Delete results file?",
    message: `Delete ${fileName}?`,
    detail: "This permanently deletes the results CSV from this PC. This cannot be undone.",
    buttons: ["Cancel", "Delete file"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const answer = mainWindow && !mainWindow.isDestroyed()
    ? await dialog.showMessageBox(mainWindow, prompt)
    : await dialog.showMessageBox(prompt);
  if (answer.response !== 1) return {ok: false, canceled: true};

  try {
    try{const plan=path.join(packageDir(fileName),"plan.json");if(fs.existsSync(plan)){const state=JSON.parse(fs.readFileSync(plan));state.status="deleted";fs.writeFileSync(plan,JSON.stringify(state))}}catch{}
    fs.unlinkSync(fullPath);
    diagnostics.write("info", "results", `Deleted results file ${fileName}`);
    return {ok: true};
  } catch (_) {
    throw new Error("Could not delete this results file. It may be open in another application.");
  }
});

ipcMain.handle("results:viewer", async (_event, name, metric, limit) => {
  const fileName = String(name || "");
  if (path.basename(fileName) !== fileName || !/^results_.*\.csv$/i.test(fileName)) {
    throw new Error("Choose a saved optimizer results file.");
  }
  const fullPath = path.join(dataRoot, fileName);
  if (!fs.existsSync(fullPath)) throw new Error("That results file is no longer available.");
  const data=await readStrategyViewerData(fullPath,{metric:String(metric||"score"),limit:Number(limit||10)});
  for(const row of data.rows){
    try{const p=JSON.parse(fs.readFileSync(path.join(trialDir(fileName,row.testNumber),"parameters.json")));row.settings=p.parameters.map(v=>({name:v.label,value:v.value,kind:v.search.enabled?"tested":"fixed"}))}catch{}
  }
  return data;
});

ipcMain.handle("results:open", async (_event, name) => {
  const fullPath = path.join(dataRoot, String(name || ""));
  const err = await shell.openPath(fullPath);
  return { ok: !err, error: err || null };
});

ipcMain.handle("results:reveal", async (_event, name) => {
  const fullPath = path.join(dataRoot, String(name || ""));
  shell.showItemInFolder(fullPath);
  return { ok: true };
});

ipcMain.handle("diagnostics:state", () => diagnostics.status());
ipcMain.handle("diagnostics:report", () => {
  try {const file = diagnostics.exportReport();shell.showItemInFolder(file);return {name: path.basename(file)};}
  catch (error) {diagnostics.write("error", "report-export", error.message);throw new Error("Could not save the beta report.");}
});
ipcMain.handle("diagnostics:open", () => shell.openPath(path.join(dataRoot, "diagnostics")));
ipcMain.handle("diagnostics:renderer", (_event, payload) => {
  const entry = diagnostics.write("error", "renderer", String(payload?.message || "Unknown interface error"));
  sendToRenderer("diagnostics:issue", entry);
  return {ok: true};
});
ipcMain.handle("updates:get-state", () => updates?.getState());
ipcMain.handle("updates:save-server", (_event, url) => updates.saveServerUrl(url));
ipcMain.handle("updates:save-access", (_event, token) => updates.saveAccess(token));
ipcMain.handle("updates:check", () => updates.check());
ipcMain.handle("updates:install", () => updates.install());

app.whenReady().then(() => {
  const { createUpdateService } = require("./updates");
  const packageConfig = require("../package.json");
  updates = createUpdateService({app, safeStorage, dataRoot,
    canRestart: () => !setupProcess && !Array.from(runners.values()).some(run => run.running),
    notify: state => {
      sendToRenderer("updates:state", state);
      if (state.status === "error") diagnostics.write("error", "updater", state.message);
    },
    publicFeed: packageConfig.publicUpdateFeed,
    updateServerUrl: packageConfig.updateServerUrl || "",
    makeUpdater: options => new (require("electron-updater").NsisUpdater)(options)
  });
  createWindow();
  setTimeout(() => updates.check(), 10000).unref();
  setInterval(() => updates.check(), 6 * 60 * 60 * 1000).unref();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("before-quit", () => {
  diagnostics.write("info", "app", "Application closing; stopping remaining child tasks.");
  diagnostics.markClean();
  stopRunner();
  stopSetupTask();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
