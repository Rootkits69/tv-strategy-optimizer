/* ─── DOM REFERENCES ────────────────────────────────────────── */
const logsEl           = document.getElementById("logs");
const startBtn         = document.getElementById("startBtn");
const stopBtn          = document.getElementById("stopBtn");
const wipeAdaptiveBtn  = document.getElementById("wipeAdaptiveNowBtn");
const clearLogsBtn     = document.getElementById("clearLogsBtn");
const sampleSizeInput  = document.getElementById("sampleSize");
const resumeFileInput  = document.getElementById("resumeFile");
const noAdaptiveInput  = document.getElementById("noAdaptive");
const wipeMemoryInput  = document.getElementById("wipeMemory");
const chartUrlInput    = document.getElementById("chartUrl");
const saveChartBtn     = document.getElementById("saveChartBtn");
const saveParamsBtn    = document.getElementById("saveParamsBtn");
const paramSearchInput = document.getElementById("paramSearchInput");
const paramList        = document.getElementById("paramList");
const paramCountBadge  = document.getElementById("paramCount");
const installChromiumBtn = document.getElementById("installChromiumBtn");
const saveSessionBtn   = document.getElementById("saveSessionBtn");
const sendEnterBtn     = document.getElementById("sendEnterBtn");
let hasSavedSession = false;
let activeSetupTask = null;
function updateSetupControls() {
  sendEnterBtn.disabled = activeSetupTask !== "save-session";
  saveSessionBtn.disabled = Boolean(activeSetupTask);
  extractParamsBtn.disabled = Boolean(activeSetupTask) || !hasSavedSession;
}
function setupMessage(text) { document.getElementById("setupStatus").textContent = text; }
async function saveSetupChart() {
  const value = chartUrlInput.value.trim();
  let url;
  try { url = new URL(value); } catch (_) { throw new Error("Paste a full TradingView chart URL at the top of Setup."); }
  if (url.protocol !== "https:" || !(url.hostname === "tradingview.com" || url.hostname.endsWith(".tradingview.com")) || !/^\/chart\/[^/]+\/?$/.test(url.pathname) || url.username || url.password) throw new Error("Use a TradingView chart URL such as https://www.tradingview.com/chart/XXXXXXXX/.");
  await window.optimizerApp.saveChartUrl(value);
  return value;
}
const extractParamsBtn = document.getElementById("extractParamsBtn");
const stopSetupBtn     = document.getElementById("stopSetupBtn");
const refreshResultsBtn = document.getElementById("refreshResultsBtn");
const resultsList      = document.getElementById("resultsList");
const viewerFileSelect = document.getElementById("viewerFileSelect");
const viewerMetricSelect = document.getElementById("viewerMetricSelect");
const viewerLimitSelect = document.getElementById("viewerLimitSelect");
const viewerSearchInput = document.getElementById("viewerSearchInput");
let viewerData = null;
let viewerRequestId = 0;
let viewerSort = {key: "rank", direction: "asc"};
const runCards         = document.getElementById("runCards");
const statusPill       = document.getElementById("statusPill");
const navItems         = document.querySelectorAll(".nav-item[data-nav]");
const sections         = document.querySelectorAll(".section");

/* ─── STATE ─────────────────────────────────────────────────── */
let templateRows   = [];
let currentMap     = {};
let uiState        = {};
let saveUiTimer    = null;
let suppressSave   = false;
const runStateById = new Map();
const runLogsById  = new Map();

/* ─── UTILITIES ─────────────────────────────────────────────── */
function appendLog(text, stream = "stdout") {
  logsEl.textContent += (stream === "stderr" ? "[ERR] " : "") + text;
  logsEl.scrollTop = logsEl.scrollHeight;
}

function escapeHtml(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024)        return `${n} B`;
  if (n < 1048576)     return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

function formatRunPath(p) {
  if (!p) return "";
  const parts = String(p).split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

function csvEscape(v) {
  const s = String(v ?? "");
  return (s.includes(",") || s.includes('"') || s.includes("\n"))
    ? `"${s.replace(/"/g, '""')}"` : s;
}

function parseOptionList(raw) {
  return String(raw || "").split("|").map(v => v.trim()).filter(Boolean);
}

function booleanOptions() { return ["false", "true"]; }

function normalizeBooleanOptions(vals) {
  const set = new Set(vals.map(v => String(v).trim().toLowerCase()).filter(v => v === "false" || v === "true"));
  return booleanOptions().filter(o => set.has(o));
}

function normalizeBooleanValue(v, fallback = "false") {
  const s = String(v ?? "").trim().toLowerCase();
  return (s === "true" || s === "false") ? s : (fallback === "true" ? "true" : "false");
}

function inferNumericMode(current) {
  if (current.options)                                         return "list";
  if (current.start && current.end && current.start !== current.end) return "range";
  return "single";
}

/* ─── NAVIGATION ────────────────────────────────────────────── */
function getActiveSection() {
  return document.querySelector(".nav-item.active")?.dataset.nav || "params";
}

function setActiveSection(name) {
  const valid = document.getElementById(`${name}Section`) ? name : "params";
  navItems.forEach(item  => item.classList.toggle("active", item.dataset.nav === valid));
  sections.forEach(panel => panel.classList.toggle("active", panel.id === `${valid}Section`));
}

navItems.forEach(btn => {
  btn.addEventListener("click", async () => {
    setActiveSection(btn.dataset.nav);
    scheduleUiStateSave();
    if (btn.dataset.nav === "params") {
      const s = await window.optimizerApp.loadSetup();
      templateRows = s.templateRows || [];
      currentMap   = s.currentMap   || {};
      renderParamList();
    } else if (btn.dataset.nav === "results") await refreshResults();
    else if (btn.dataset.nav === "viewer") await refreshStrategyViewer();
  });
});

/* ─── GLOBAL STATUS ─────────────────────────────────────────── */
function updateGlobalRunningState() {
  const active = Array.from(runStateById.values()).filter(r => r.running);
  if (active.length > 0) {
    document.getElementById("statusText").textContent =
      `${active.length} run${active.length !== 1 ? "s" : ""} active`;
    statusPill?.classList.add("running");
    stopBtn.disabled = false;
  } else {
    document.getElementById("statusText").textContent = "Idle";
    statusPill?.classList.remove("running");
    stopBtn.disabled = true;
  }
}

/* ─── PARAM COUNT BADGE ─────────────────────────────────────── */
function updateParamCount() {
  if (!paramCountBadge) return;
  const n = paramList.querySelectorAll('input[data-role="enabled"]:checked').length;
  paramCountBadge.textContent = `${n} enabled`;
  paramCountBadge.classList.toggle("has-selection", n > 0);
}

/* ─── RUN CARDS ─────────────────────────────────────────────── */
function renderRunCards() {
  const runs = Array.from(runStateById.values())
    .sort((a, b) => new Date(b.startedAt || 0) - new Date(a.startedAt || 0));

  if (!runs.length) {
    runCards.innerHTML = `<div class="run-empty">No runs yet — click ▶ Start Run to launch one.</div>`;
    updateGlobalRunningState();
    return;
  }

  runCards.innerHTML = runs.map(run => {
    const logs      = runLogsById.get(run.runId) || "";
    const resultName = formatRunPath(run.resultsPath);
    const status    = run.status || (run.running ? "running" : "idle");
    const cardClass = run.running ? "running" : (run.status || "exited");
    return `
      <article class="run-card ${escapeHtml(cardClass)}" data-run-id="${escapeHtml(run.runId)}">
        <div class="run-card-header">
          <span class="run-card-id">${escapeHtml(run.runId || "run")}</span>
          <div class="run-card-actions">
            <span class="run-status-badge ${escapeHtml(status)}">${escapeHtml(status)}</span>
            <button class="btn btn-danger btn-xs" data-stop-run="${escapeHtml(run.runId)}" ${run.running ? "" : "disabled"}>Pause / stop</button>
          </div>
        </div>
        <div class="run-card-meta">
          ${run.pid        ? `<span>PID ${escapeHtml(run.pid)}</span>` : ""}
          ${resultName     ? `<span>${escapeHtml(resultName)}</span>` : ""}
          ${run.code != null ? `<span>Exit ${escapeHtml(run.code)}</span>` : ""}
        </div>
        <pre class="run-log">${escapeHtml(logs || "Waiting for output…")}</pre>
      </article>`;
  }).join("");

  updateGlobalRunningState();
}

function updateRunState(payload) {
  if (!payload.runId) return;
  runStateById.set(payload.runId, { ...(runStateById.get(payload.runId) || {}), ...payload });
  const finished = [...runStateById.values()].filter(run => !run.running).sort((a,b) => new Date(b.startedAt || 0) - new Date(a.startedAt || 0));
  for (const old of finished.slice(30)) {runStateById.delete(old.runId); runLogsById.delete(old.runId);}
  renderRunCards();
}

function appendRunLog(payload) {
  if (!payload.runId) { appendLog(payload.text, payload.stream); return; }
  const prefix  = payload.stream === "stderr" ? "[ERR] " : "";
  const current = runLogsById.get(payload.runId) || "";
  runLogsById.set(payload.runId, `${current}${prefix}${payload.text}`);
  renderRunCards();
}

/* ─── RESULTS ───────────────────────────────────────────────── */
async function refreshResults() {
  const files = await window.optimizerApp.listResults();
  document.getElementById("statResults").textContent = files.length;
  const previousFile = viewerFileSelect.value;
  listedResults=files;
  viewerFileSelect.innerHTML = files.map(file => `<option value="${escapeHtml(file.name)}">${escapeHtml(file.name)}</option>`).join("");
  viewerFileSelect.value = files.some(file => file.name === previousFile) ? previousFile : (files[0]?.name || "");
  if (!files.length) {
    resultsList.innerHTML = `<div class="no-results">No results files yet.</div>`;
    await refreshStrategyViewer();
    return;
  }
  resultsList.innerHTML = files.map(f => `
    <div class="result-card">
      <div>
        <div class="result-name">${escapeHtml(f.name)}</div>
        <div class="result-meta">${new Date(f.modifiedAt).toLocaleString()} &bull; ${formatBytes(f.sizeBytes)}</div>
      </div>
      <div class="result-actions">
        <button class="btn btn-primary btn-sm" data-export-result="${escapeHtml(f.name)}">Export</button>
        <button class="btn btn-secondary btn-sm" data-view-result="${escapeHtml(f.name)}">Open</button>
        <button class="btn btn-ghost btn-sm"     data-reveal-result="${escapeHtml(f.name)}">Show in Folder</button>
        ${f.recoverable ? `<button class="btn btn-secondary btn-sm" data-resume-result="${escapeHtml(f.name)}">Resume</button>` : ""}
        <button class="btn btn-danger btn-sm" data-delete-result="${escapeHtml(f.name)}">Delete</button>
      </div>
    </div>`).join("");

  resultsList.querySelectorAll("[data-open-result]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const res = await window.optimizerApp.openResult(btn.getAttribute("data-open-result"));
      if (!res.ok) appendLog(`Could not open: ${res.error}\n`, "stderr");
    });
  });
  resultsList.querySelectorAll("[data-reveal-result]").forEach(btn => {
    btn.addEventListener("click", () =>
      window.optimizerApp.revealResult(btn.getAttribute("data-reveal-result"))
    );
  });
  resultsList.querySelectorAll("[data-delete-result]").forEach(btn => btn.addEventListener("click", async () => {
    const name = btn.getAttribute("data-delete-result");
    btn.disabled = true;
    try {
      const result = await window.optimizerApp.deleteResult(name);
      if (result.ok) {
        appendLog(`[INFO] Deleted results file ${name}.\n`);
        await refreshResults();
      } else if (!result.canceled) {
        appendLog(`[ERR] Could not delete ${name}: ${result.error || "Unknown error"}\n`, "stderr");
        btn.disabled = false;
      } else {
        btn.disabled = false;
      }
    } catch (error) {
      appendLog(`[ERR] Could not delete ${name}: ${error.message || error}\n`, "stderr");
      btn.disabled = false;
    }
  }));
  resultsList.querySelectorAll("[data-view-result]").forEach(btn => btn.addEventListener("click", async () => {
    viewerFileSelect.value = btn.getAttribute("data-view-result");
    viewerLimitSelect.value="-1";
    setActiveSection("viewer");
    await refreshStrategyViewer();
  }));
  await refreshStrategyViewer();
}

function metricNumber(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function formatViewerMoney(value) {
  const number = metricNumber(value);
  if (number === null) return "—";
  const amount = Math.abs(number).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
  return number < 0 ? `-$${amount}` : `+$${amount}`;
}

function formatViewerDecimal(value, digits = 2) {
  const number = metricNumber(value);
  return number === null ? "—" : number.toLocaleString(undefined, {minimumFractionDigits: digits, maximumFractionDigits: digits});
}

function displayStrategySetting(value) {
  const text = String(value ?? "").trim();
  if (/^true(?:\s*\(on\))?$/i.test(text)) return {text: "On", toggle: true};
  if (/^false(?:\s*\(off\))?$/i.test(text)) return {text: "Off", toggle: false};
  return {text: text || "—", toggle: null};
}

function renderViewerChart(rows) {
  const container = document.getElementById("viewerChart");
  if (!rows.length) {container.innerHTML = `<div class="viewer-chart-empty">No trials to chart.</div>`;return;}
  const values = rows.map(row => Number(row.metrics.netProfit) || 0);
  const minimum = Math.min(0, ...values), maximum = Math.max(0, ...values);
  const span = maximum - minimum || 1;
  const width = 900, height = 170, padTop = 12, padBottom = 12, plotHeight = height - padTop - padBottom;
  const zeroY = padTop + maximum / span * plotHeight;
  const slot = width / rows.length, barWidth = Math.max(3, slot * .64);
  const bars = rows.map((row, index) => {
    const value = Number(row.metrics.netProfit) || 0;
    const magnitude = Math.max(1, Math.abs(value) / span * plotHeight);
    const y = value >= 0 ? zeroY - magnitude : zeroY;
    const x = index * slot + (slot - barWidth) / 2;
    const title = `#${row.rank} · ${formatViewerMoney(value)} · ${row.metrics.totalTrades ?? "—"} trades`;
    return `<rect class="chart-bar${value < 0 ? " negative" : ""}" x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barWidth.toFixed(2)}" height="${magnitude.toFixed(2)}" rx="2"><title>${escapeHtml(title)}</title></rect>`;
  }).join("");
  container.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Net P and L bars for ranked trials"><line class="chart-grid" x1="0" y1="${padTop}" x2="${width}" y2="${padTop}"/><line class="chart-zero" x1="0" y1="${zeroY.toFixed(2)}" x2="${width}" y2="${zeroY.toFixed(2)}"/><line class="chart-grid" x1="0" y1="${height-padBottom}" x2="${width}" y2="${height-padBottom}"/>${bars}</svg>`;
}

function renderStrategyViewer() {
  const table = document.getElementById("viewerTable");
  const summary = document.getElementById("viewerSummary");
  if (!viewerData) {table.innerHTML = `<div class="viewer-empty"><strong>No results to explore yet</strong>Complete an optimizer run, then choose its CSV here.</div>`;summary.replaceChildren();renderViewerChart([]);return;}
  const query = viewerSearchInput.value.trim().toLowerCase();
  const allRows = viewerData.rows || [];
  const minimum=field("minProfit").value;
  const rows = allRows.filter(r=>minimum==="" || r.metrics.netProfit>=Number(minimum)).filter(row => !query || row.settings.some(setting => `${setting.name} ${setting.value}`.toLowerCase().includes(query)) || Object.values(row.metrics).some(value => String(value ?? "").toLowerCase().includes(query)));
  const sortValue = row => viewerSort.key === "rank" ? row.rank
    : viewerSort.key === "settings" ? row.settings.map(setting => `${setting.name} ${setting.value}`).join(" ")
    : viewerSort.key === "maxDrawdown" ? Math.abs(row.metrics.maxDrawdown ?? 0)
    : row.metrics[viewerSort.key];
  rows.sort((a, b) => {
    const left = sortValue(a), right = sortValue(b);
    if (left === null || left === undefined || left === "") return right === null || right === undefined || right === "" ? 0 : 1;
    if (right === null || right === undefined || right === "") return -1;
    const comparison = typeof left === "number" && typeof right === "number"
      ? left - right
      : String(left).localeCompare(String(right), undefined, {numeric: true, sensitivity: "base"});
    return comparison * (viewerSort.direction === "asc" ? 1 : -1);
  });
  const total = viewerData.summary.totalTrials;
  const metricLabel = {score: "optimizer score", netProfit: "net P&L", profitFactor: "profit factor", winRate: "win rate", maxDrawdown: "lowest drawdown"}[viewerData.metric] || "optimizer score";
  const meta = [viewerData["Timeframe"],viewerData["Testing period"],viewerData["Run Date"], viewerData["Chart URL"]].filter(Boolean).join(" · ");
  document.getElementById("viewerRunMeta").textContent = `${viewerFileSelect.value || "Results"} · ${total.toLocaleString()} valid trials · Showing ${rows.length} of ${allRows.length} ranked by ${metricLabel}${meta ? " · " + meta : ""}`;
  document.getElementById("viewerChartCaption").textContent = `${rows.length} visible trials`;
  const stats = [
    ["Best net P&L", formatViewerMoney(viewerData.summary.bestNetProfit), "positive"],
    ["Best profit factor", formatViewerDecimal(viewerData.summary.bestProfitFactor), "positive"],
    ["Best win rate", viewerData.summary.bestWinRate === null ? "—" : formatViewerDecimal(viewerData.summary.bestWinRate) + "%", ""],
    ["Trials in file", total.toLocaleString(), ""],
  ];
  summary.innerHTML = stats.map(([label, value, cls]) => `<article class="viewer-stat ${cls}"><span>${label}</span><strong>${escapeHtml(value)}</strong></article>`).join("");
  renderViewerChart(rows);
  if (!rows.length) {table.innerHTML = `<div class="viewer-empty"><strong>No matching trials</strong>Try a different setting name or value.</div>`;return;}
  const columns = [
    ["rank", "Rank"], ["netProfit", "Net P&amp;L"], ["profitFactor", "Profit factor"],
    ["winRate", "Win rate"], ["totalTrades", "Trades"], ["maxDrawdown", "Max drawdown"],
    ["score", "Score"], ["settings", "All strategy settings"],
  ];
  const headers = columns.map(([key, label]) => {
    const active = viewerSort.key === key;
    const arrow = active ? (viewerSort.direction === "asc" ? " ↑" : " ↓") : " ↕";
    return `<th aria-sort="${active ? (viewerSort.direction === "asc" ? "ascending" : "descending") : "none"}"><button class="viewer-sort-btn${active ? " active" : ""}" data-sort-key="${key}" type="button">${label}<span aria-hidden="true">${arrow}</span></button></th>`;
  }).join("");
  table.innerHTML = `<table class="viewer-table"><thead><tr>${headers}</tr></thead><tbody>${rows.map(row => {
    const settings = row.settings.map(setting => {
      const shown = displayStrategySetting(setting.value);
      const valueClass = shown.toggle === null ? "" : `viewer-settings-toggle${shown.toggle ? "" : " off"}`;
      return `<div class="viewer-setting"><span>${escapeHtml(setting.name)}<small class="viewer-fixed-tag">${setting.kind}</small></span><strong class="${valueClass}">${escapeHtml(shown.text)}</strong></div>`;
    }).join("");
    const metric = row.metrics;
    return `<tr><td class="viewer-rank">#${row.rank}</td><td class="viewer-money ${(metric.netProfit ?? 0) >= 0 ? "positive" : "negative"}">${formatViewerMoney(metric.netProfit)}</td><td class="viewer-pf">${formatViewerDecimal(metric.profitFactor)}</td><td>${metric.winRate === null ? "—" : formatViewerDecimal(metric.winRate) + "%"}</td><td>${metric.totalTrades === null ? "—" : metric.totalTrades.toLocaleString()} <small class="muted">(${metric.profitableTrades ?? "—"} wins)</small></td><td class="viewer-money negative">${formatViewerMoney(-Math.abs(metric.maxDrawdown))}</td><td>${formatViewerDecimal(metric.score)}</td><td><details class="viewer-settings-details"><summary>View ${row.settings.length} settings</summary><div class="viewer-row-actions"><button class="btn btn-secondary btn-sm" data-trial-action="preset" data-rank="${row.rank}">Save preset</button><button class="btn btn-secondary btn-sm" data-trial-action="copy" data-rank="${row.rank}">Copy settings</button><button class="btn btn-secondary btn-sm" data-trial-action="apply" data-rank="${row.rank}">Apply on TradingView</button><button class="btn btn-secondary btn-sm" data-trial-action="details" data-rank="${row.rank}">Trade details</button></div><div class="viewer-settings-grid">${settings}</div></details></td></tr>`;
  }).join("")}</tbody></table>`;
  table.querySelectorAll("[data-sort-key]").forEach(button => button.addEventListener("click", () => {
    const key = button.dataset.sortKey;
    const defaultDirection = key === "rank" || key === "maxDrawdown" || key === "settings" ? "asc" : "desc";
    viewerSort = viewerSort.key === key
      ? {key, direction: viewerSort.direction === "asc" ? "desc" : "asc"}
      : {key, direction: defaultDirection};
    renderStrategyViewer();
  }));
}

async function refreshStrategyViewer() {
  const requestId = ++viewerRequestId;
  const name = viewerFileSelect.value;
  if (!name) {viewerData = null;renderStrategyViewer();return;}
  document.getElementById("viewerRunMeta").textContent = "Loading trial settings and stats…";
  try {
    const data = await window.optimizerApp.loadStrategyResults(name, viewerMetricSelect.value, Number(viewerLimitSelect.value));
    if (requestId !== viewerRequestId) return;
    viewerData = data;
    renderStrategyViewer();
  } catch (error) {
    if (requestId !== viewerRequestId) return;
    viewerData = null;
    document.getElementById("viewerRunMeta").textContent = error.message || "Could not load this results file.";
    renderStrategyViewer();
  }
}

viewerFileSelect.addEventListener("change", refreshStrategyViewer);
viewerMetricSelect.addEventListener("change", refreshStrategyViewer);
viewerLimitSelect.addEventListener("change", refreshStrategyViewer);
viewerSearchInput.addEventListener("input", renderStrategyViewer);
document.getElementById("refreshViewerBtn").addEventListener("click", refreshStrategyViewer);

/* ─── SETUP STEP STATE ──────────────────────────────────────── */
const SETUP_STEP_MAP = {
  "install-chromium": "browserInstallNotice",
  "save-session":     "stepSession",
  "extract-params":   "stepExtract",
  "complete": "stepComplete",
};

function setSetupStepClass(taskName, cls) {
  const id = SETUP_STEP_MAP[taskName];
  if (!id) return;
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove("is-running", "is-done", "is-error");
  if (cls) el.classList.add(cls);
}

/* ─── PARAM LIST ────────────────────────────────────────────── */
function getSelectedBooleanValue(row, current, draft) {
  if (Array.isArray(draft?.selectedOptions) && draft.selectedOptions.length > 0)
    return normalizeBooleanValue(draft.selectedOptions[0]);
  if (draft && typeof draft.enabled === "boolean") return draft.enabled ? "true" : "false";
  if (current.defaultValue) return normalizeBooleanValue(current.defaultValue);
  const opts = normalizeBooleanOptions(parseOptionList(current.options));
  if (opts.length === 1) return opts[0];
  return normalizeBooleanValue(row.defaultValue);
}

function renderParamList() {
  if (!templateRows.length) {
    paramList.innerHTML = `<div class="param-empty">No parameters loaded yet.<br>Go to <strong>Setup → Extract Parameters</strong> to scan your TradingView strategy.</div>`;
    updateParamCount();
    return;
  }
  paramList.innerHTML = templateRows.map((row, idx) => {
    const current  = currentMap[row.parameter] || {};
    const draft    = uiState.paramState?.[row.parameter] || null;
    const enabled  = draft ? Boolean(draft.enabled) : Boolean(currentMap[row.parameter]);
    const mode     = draft?.mode || inferNumericMode(current);
    const defVal   = row.defaultValue || row.start || "";
    const options  = row.type === "checkbox" ? booleanOptions() : parseOptionList(row.options || current.options);
    const typeClass= { numeric: "badge-numeric", select: "badge-select", checkbox: "badge-checkbox", text: "badge-text" }[row.type] || "badge-text";

    let controls = "";

    if (row.type === "numeric") {
      controls = `
        <div class="control-grid">
          <label><span class="ctrl-lbl">Mode</span>
            <select data-role="mode" data-idx="${idx}">
              <option value="single" ${mode === "single" ? "selected" : ""}>Single</option>
              <option value="range"  ${mode === "range"  ? "selected" : ""}>Range</option>
              <option value="list"   ${mode === "list"   ? "selected" : ""}>List</option>
            </select>
          </label>
          <label><span class="ctrl-lbl">Single</span>
            <input data-role="single" data-idx="${idx}" type="text" value="${escapeHtml(draft?.single ?? (current.start || defVal))}" />
          </label>
          <label><span class="ctrl-lbl">Start</span>
            <input data-role="start" data-idx="${idx}" type="text" value="${escapeHtml(draft?.start ?? (current.start || defVal))}" />
          </label>
          <label><span class="ctrl-lbl">End</span>
            <input data-role="end" data-idx="${idx}" type="text" value="${escapeHtml(draft?.end ?? (current.end || defVal))}" />
          </label>
          <label><span class="ctrl-lbl">Step</span>
            <input data-role="step" data-idx="${idx}" type="text" value="${escapeHtml(draft?.step ?? (current.step || row.step || "1"))}" />
          </label>
          <label><span class="ctrl-lbl">List (|)</span>
            <input data-role="list" data-idx="${idx}" type="text" value="${escapeHtml(draft?.list ?? (current.options || ""))}" placeholder="20|30|40" />
          </label>
        </div>`;
    } else if (row.type === "text") {
      controls = `
        <div class="control-grid">
          <label><span class="ctrl-lbl">Single</span>
            <input data-role="single" data-idx="${idx}" type="text" value="${escapeHtml(draft?.single ?? (current.defaultValue || current.start || defVal))}" />
          </label>
          <label><span class="ctrl-lbl">List (|)</span>
            <input data-role="list" data-idx="${idx}" type="text" value="${escapeHtml(draft?.list ?? (current.options || ""))}" placeholder="val1|val2" />
          </label>
        </div>`;
    } else if (row.type === "checkbox") {
      const selectedFromDraft = Array.isArray(draft?.selectedOptions) ? draft.selectedOptions : null;
      const selectedFromCurrent = parseOptionList(current.options || row.options);
      const selectedList = selectedFromDraft || selectedFromCurrent;
      controls = `<p class="param-hint">Choose whether to test this toggle off, on, or both.</p><div class="options-pills" data-role="options-box" data-idx="${idx}">${booleanOptions().map(opt => `<label><input data-role="opt" data-idx="${idx}" type="checkbox" value="${opt}" ${selectedList.includes(opt) ? "checked" : ""}/>${opt === "true" ? "On" : "Off"}</label>`).join("")}</div>`;
    } else {
      const selectedFromDraft   = Array.isArray(draft?.selectedOptions) ? draft.selectedOptions : null;
      const selectedFromCurrent = parseOptionList(current.options || row.options);
      const selectedList        = selectedFromDraft || selectedFromCurrent;
      controls = options.length
        ? `<div class="options-pills" data-role="options-box" data-idx="${idx}">${
            options.map(opt => `
              <label>
                <input data-role="opt" data-idx="${idx}" type="checkbox" value="${escapeHtml(opt)}" ${selectedList.includes(opt) ? "checked" : ""}/>
                ${escapeHtml(opt)}
              </label>`).join("")
          }</div>`
        : `<div class="options-pills"><input data-role="rawOptions" data-idx="${idx}" type="text" value="${escapeHtml(draft?.rawOptions ?? (current.options || ""))}" placeholder="option1|option2" /></div>`;
    }

    const dependency = row.dependsOn ? templateRows.find(candidate => candidate.parameter === row.dependsOn) : null;
    const dependencyHint = dependency
      ? `<p class="param-hint dependency-hint">Active when <strong>${escapeHtml(dependency.label)}</strong> is ${String(row.requiredValue || "true").toLowerCase() === "true" ? "On" : "Off"}.</p>`
      : "";
    return `
      <article class="param-card${enabled ? " is-enabled" : ""}" data-idx="${idx}" data-search="${escapeHtml(`${row.label} ${row.parameter}`)}">
        <div class="param-top">
          <div class="param-label-row">
            <input data-role="enabled" data-idx="${idx}" type="checkbox" ${enabled ? "checked" : ""} />
            <span class="param-label-text" title="${escapeHtml(row.label)}">${escapeHtml(row.label)}</span>
          </div>
          <span class="type-badge ${typeClass}">${row.type}</span>
        </div>
        ${controls}
        ${dependencyHint}
      </article>`;
  }).join("");

  applyParamFilter();
  updateParamCount();
}

/* ─── PARAM FILTER ──────────────────────────────────────────── */
function applyParamFilter() {
  const q = String(paramSearchInput?.value || "").trim().toLowerCase();
  paramList.querySelectorAll(".param-card").forEach(card => {
    card.classList.toggle("hidden-by-search",
      Boolean(q && !String(card.dataset.search || "").toLowerCase().includes(q)));
  });
}

/* ─── BUILD SELECTED ROWS ───────────────────────────────────── */
function buildSelectedRows() {
  const out = [];
  templateRows.forEach((row, idx) => {
    const enabled = paramList.querySelector(`input[data-role="enabled"][data-idx="${idx}"]`)?.checked;
    const relation = { dependsOn: row.dependsOn || "", requiredValue: row.requiredValue || "" };

    if (row.type === "numeric") {
      if (!enabled) return;
      const mode   = paramList.querySelector(`select[data-role="mode"][data-idx="${idx}"]`)?.value || "single";
      const single = paramList.querySelector(`input[data-role="single"][data-idx="${idx}"]`)?.value?.trim() || "";
      const start  = paramList.querySelector(`input[data-role="start"][data-idx="${idx}"]`)?.value?.trim() || "";
      const end    = paramList.querySelector(`input[data-role="end"][data-idx="${idx}"]`)?.value?.trim() || "";
      const step   = paramList.querySelector(`input[data-role="step"][data-idx="${idx}"]`)?.value?.trim() || "1";
      const list   = paramList.querySelector(`input[data-role="list"][data-idx="${idx}"]`)?.value?.trim() || "";
      if (mode === "single") {
        out.push({ parameter: row.parameter, label: row.label, type: row.type, defaultValue: single, options: "", start: single, end: single, step: "1", occurrence: row.occurrence || "1", ...relation });
      } else if (mode === "range") {
        out.push({ parameter: row.parameter, label: row.label, type: row.type, defaultValue: start, options: "", start, end, step, occurrence: row.occurrence || "1", ...relation });
      } else {
        const first = list.split("|").map(v => v.trim()).filter(Boolean)[0] || single || row.start || "";
        out.push({ parameter: row.parameter, label: row.label, type: row.type, defaultValue: first, options: list, start: first, end: first, step: "1", occurrence: row.occurrence || "1", ...relation });
      }
    } else if (row.type === "text") {
      if (!enabled) return;
      const single = paramList.querySelector(`input[data-role="single"][data-idx="${idx}"]`)?.value?.trim() || "";
      const list   = paramList.querySelector(`input[data-role="list"][data-idx="${idx}"]`)?.value?.trim() || "";
      const first  = list.split("|").map(v => v.trim()).filter(Boolean)[0] || single || row.defaultValue || "";
      out.push({ parameter: row.parameter, label: row.label, type: row.type, defaultValue: first, options: list, start: first, end: first, step: "1", occurrence: row.occurrence || "1", ...relation });
    } else if (row.type === "checkbox") {
      if (!enabled) return;
      const selected = Array.from(paramList.querySelectorAll(`input[data-role="opt"][data-idx="${idx}"]:checked`)).map(el => el.value);
      const options = selected.length ? selected.join("|") : (row.defaultValue || "false");
      const value = options.split("|")[0];
      out.push({ parameter: row.parameter, label: row.label, type: row.type, defaultValue: value, options, start: "", end: "", step: "", occurrence: row.occurrence || "1", ...relation });
    } else {
      if (!enabled) return;
      const selected    = Array.from(paramList.querySelectorAll(`input[data-role="opt"][data-idx="${idx}"]:checked`)).map(el => el.value.trim()).filter(Boolean);
      const rawOptions  = paramList.querySelector(`input[data-role="rawOptions"][data-idx="${idx}"]`)?.value?.trim() || "";
      const options     = selected.length ? selected.join("|") : rawOptions;
      const first       = options.split("|").map(v => v.trim()).filter(Boolean)[0] || "";
      out.push({ parameter: row.parameter, label: row.label, type: row.type, defaultValue: first, options, start: "", end: "", step: "", occurrence: row.occurrence || "1", ...relation });
    }
  });
  return out;
}

/* ─── UI STATE ──────────────────────────────────────────────── */
function collectUiState() {
  const paramState = {};
  templateRows.forEach((row, idx) => {
    const enabled = Boolean(paramList.querySelector(`input[data-role="enabled"][data-idx="${idx}"]`)?.checked);
    if (row.type === "numeric") {
      paramState[row.parameter] = {
        enabled,
        mode:   paramList.querySelector(`select[data-role="mode"][data-idx="${idx}"]`)?.value || "single",
        single: paramList.querySelector(`input[data-role="single"][data-idx="${idx}"]`)?.value || "",
        start:  paramList.querySelector(`input[data-role="start"][data-idx="${idx}"]`)?.value || "",
        end:    paramList.querySelector(`input[data-role="end"][data-idx="${idx}"]`)?.value || "",
        step:   paramList.querySelector(`input[data-role="step"][data-idx="${idx}"]`)?.value || "",
        list:   paramList.querySelector(`input[data-role="list"][data-idx="${idx}"]`)?.value || "",
      };
    } else if (row.type === "text") {
      paramState[row.parameter] = {
        enabled,
        single: paramList.querySelector(`input[data-role="single"][data-idx="${idx}"]`)?.value || "",
        list:   paramList.querySelector(`input[data-role="list"][data-idx="${idx}"]`)?.value || "",
      };
    } else if (row.type === "checkbox") {
      paramState[row.parameter] = {
        enabled,
        selectedOptions: Array.from(paramList.querySelectorAll(`input[data-role="opt"][data-idx="${idx}"]:checked`)).map(el => el.value),
        rawOptions: "",
      };
    } else {
      paramState[row.parameter] = {
        enabled,
        selectedOptions: Array.from(paramList.querySelectorAll(`input[data-role="opt"][data-idx="${idx}"]:checked`)).map(el => el.value),
        rawOptions: paramList.querySelector(`input[data-role="rawOptions"][data-idx="${idx}"]`)?.value || "",
      };
    }
  });
  return {
    workflow:{fixedValues,intervals:field("intervals").value,periods:field("periods").value},
    chartUrlDraft:  chartUrlInput.value || "",
    activeSection:  getActiveSection(),
    runOptions: {
      sampleSize:  sampleSizeInput.value || "",
      resumeFile:  resumeFileInput.value || "",
      noAdaptive:  Boolean(noAdaptiveInput.checked),
      wipeMemory:  Boolean(wipeMemoryInput.checked),
    },
    paramState,
  };
}

function scheduleUiStateSave() {
  if (suppressSave) return;
  clearTimeout(saveUiTimer);
  saveUiTimer = setTimeout(async () => {
    try { await window.optimizerApp.saveUiState(collectUiState()); }
    catch (e) { appendLog(`Could not save UI state: ${e.message}\n`, "stderr"); }
  }, 300);
}

function getStartOptions() {
  return {
    sampleSize:   sampleSizeInput.value.trim() ? Number(sampleSizeInput.value) : null,
    resumeFile:   resumeFileInput.value.trim() || null,
    noAdaptive:   Boolean(noAdaptiveInput.checked),
    wipeMemory:   Boolean(wipeMemoryInput.checked),
    chartUrl:     chartUrlInput.value.trim(),
    ...workflowOptions(),
    selectedRows: buildSelectedRows(),
  };
}

/* ─── INIT ──────────────────────────────────────────────────── */
async function initialize() {
  const runState = await window.optimizerApp.getState();
  (runState.runs || []).forEach(run => runStateById.set(run.runId, run));
  renderRunCards();

  const setupState = await window.optimizerApp.getSetupState();
  if (setupState.running) appendLog(`[INFO] Setup task already running (PID ${setupState.pid})\n`);

  const setup  = await window.optimizerApp.loadSetup();
  if (setup.browserBundled) {
    installChromiumBtn.disabled = true;
    installChromiumBtn.textContent = "Chromium included";
    document.getElementById("browserInstallNotice").hidden = true;
  } else document.getElementById("browserInstallNotice").hidden = false;
  hasSavedSession = Boolean(setup.hasSession);
  activeSetupTask = setupState.running ? setupState.taskName : null;
  updateSetupControls();
  setupMessage(hasSavedSession ? "A login session is saved on this PC. Extract parameters to load your chart settings, or open the window to sign in again." : "Step 1: paste your chart URL above, then click Open Window and log in.");
  uiState      = await window.optimizerApp.getUiState();
  extractionInfo=setup.extraction;
  restoreConditions(uiState.workflow);

  chartUrlInput.value    = uiState.chartUrlDraft || setup.chartUrl || "";
  templateRows           = setup.templateRows || [];
  currentMap             = setup.currentMap   || {};
  sampleSizeInput.value  = uiState.runOptions?.sampleSize || "";
  resumeFileInput.value  = uiState.runOptions?.resumeFile || "";
  noAdaptiveInput.checked = Boolean(uiState.runOptions?.noAdaptive);
  wipeMemoryInput.checked = Boolean(uiState.runOptions?.wipeMemory);

  suppressSave = true;
  renderParamList();
  // backward compat: old UI state used activeWorkspaceTab
  const tabMap = { parameterBuilderTab: "params", setupAssistantTab: "setup" };
  const activeSection = uiState.activeSection
    || tabMap[uiState.activeWorkspaceTab]
    || "overview";
  setActiveSection(hasSavedSession ? activeSection : "setup");
  suppressSave = false;

  await refreshResults();

  /* ── IPC EVENTS ── */
  window.optimizerApp.onRunnerLog(payload   => appendRunLog(payload));
  window.optimizerApp.onRunnerStatus(payload => {
    updateRunState(payload);
    if (!payload.running) {
      appendLog(`\n[INFO] Runner ${payload.runId || ""} finished (code=${payload.code})\n`);
      refreshResults();
    }
  });
  window.optimizerApp.onSetupLog(payload    => appendLog(payload.text, payload.stream));
  window.optimizerApp.onSetupStatus(payload => {
    activeSetupTask = payload.running ? payload.taskName : null;
    if (!payload.running && payload.taskName === "save-session" && payload.code === 0) {
      hasSavedSession = true;
      setupMessage("Login session saved on this PC. Step 2: click Extract Parameters to reopen your chart and read its settings.");
    } else if (payload.running && payload.taskName === "extract-params") {
      setupMessage("Reading strategy settings from your chart. Please wait…");
    } else if (!payload.running && payload.code !== 0) {
      setupMessage("This step did not finish. Check the output below and try again.");
    }
    updateSetupControls();
    if (payload.running) {
      appendLog(`[INFO] Setup "${payload.taskName}" started (PID ${payload.pid})\n`);
      setSetupStepClass(payload.taskName, "is-running");
    } else {
      appendLog(`[INFO] Setup "${payload.taskName}" finished (code=${payload.code})\n`);
      setSetupStepClass(payload.taskName, payload.code === 0 ? "is-done" : "is-error");
      if (payload.taskName === "extract-params") {
        appendLog("[INFO] Refreshing parameter builder…\n");
        window.optimizerApp.loadSetup().then(s => {
          extractionInfo=s.extraction;fixedValues={};
          templateRows = s.templateRows || [];
          currentMap   = s.currentMap   || {};
          renderParamList();
          if (payload.code === 0 && templateRows.length) {
            setupMessage(`Setup complete. ${templateRows.length} settings loaded. Go to Parameters to select what you want to test.`);
            setSetupStepClass("complete", "is-done");
            appendLog(`[INFO] ${templateRows.length} parameters loaded. Go to Parameters to select what to test.\n`);
          }
        });
      }
    }
  });
}

/* ─── EVENT LISTENERS ───────────────────────────────────────── */
startBtn.addEventListener("click", async () => {
  try {
    const options = getStartOptions();
    if (!options.selectedRows.length) {
      setActiveSection("params");
      throw new Error("No parameters selected. Enable a parameter and choose Range or List for multiple trials. Single mode runs one backtest.");
    }
    const result  = await window.optimizerApp.startRunner(options);
    if (result.runId) {
      updateRunState({ runId: result.runId, running: true, status: "starting", pid: result.pid, resultsPath: result.resultsPath, runDir: result.runDir, startedAt: new Date().toISOString() });
    }
    appendLog(`[INFO] Started run ${result.runId || ""} (${options.selectedRows.length} params)\n`);
    setActiveSection("runs");
    scheduleUiStateSave();
  } catch (e) { appendLog(`${e.message}\n`, "stderr"); }
});

stopBtn.addEventListener("click", async () => {
  await window.optimizerApp.stopRunner();
  appendLog("[INFO] Stop requested for all runs.\n");
});

wipeAdaptiveBtn.addEventListener("click", async () => {
  if (!window.confirm("Erase adaptive learning history in learning_state.json?")) return;
  const r = await window.optimizerApp.wipeAdaptiveData();
  appendLog(`[INFO] Adaptive data wiped: ${r.path}\n`);
});

saveChartBtn.addEventListener("click", async () => {
  try { await saveSetupChart(); scheduleUiStateSave(); setupMessage("Chart URL saved. Click Open Window to log in, or extract parameters with your saved session."); }
  catch (e) { setupMessage(e.message); }
});

saveParamsBtn.addEventListener("click", async () => {
  const rows = buildSelectedRows();
  const r    = await window.optimizerApp.saveParams(rows);
  scheduleUiStateSave();
  appendLog(`[INFO] Saved ${r.count} parameters to params.csv\n`);
  if (typeof betaToast === "function") betaToast(r.count + " parameters saved. Ready to start a run.");
});

installChromiumBtn.addEventListener("click", async () => {
  try { await window.optimizerApp.startSetupTask("install-chromium"); }
  catch (e) { appendLog(`${e.message}\n`, "stderr"); }
});

saveSessionBtn.addEventListener("click", async () => {
  try {
    await saveSetupChart();
    await window.optimizerApp.startSetupTask("save-session");
    activeSetupTask = "save-session"; updateSetupControls();
    setupMessage("Log in to TradingView in the browser window. Once signed in, return here and click Confirm — I’m Logged In.");
    appendLog("[INFO] Log in to TradingView in the browser window, then click Confirm.\n");
  } catch (e) { setupMessage(e.message); appendLog(`${e.message}\n`, "stderr"); }
});

sendEnterBtn.addEventListener("click", async () => {
  try {
    sendEnterBtn.disabled = true;
    setupMessage("Saving your login session on this PC…");
    await window.optimizerApp.sendSetupEnter();
  } catch (e) { setupMessage(e.message); updateSetupControls(); }
});

extractParamsBtn.addEventListener("click", async () => {
  try {
    await saveSetupChart();
    if (!hasSavedSession) throw new Error("Complete Step 1: log in and confirm before extracting parameters.");
    await window.optimizerApp.startSetupTask("extract-params");
  } catch (e) { setupMessage(e.message); appendLog(e.message + "\n", "stderr"); }
});
document.getElementById("goToParametersBtn").addEventListener("click", () => setActiveSection("params"));

stopSetupBtn.addEventListener("click", async () => {
  await window.optimizerApp.stopSetupTask();
  appendLog("[INFO] Stop requested for setup task.\n");
});

refreshResultsBtn.addEventListener("click", () => refreshResults());

clearLogsBtn.addEventListener("click", () => { logsEl.textContent = ""; });

runCards.addEventListener("click", async e => {
  const btn = e.target.closest("[data-stop-run]");
  if (!btn) return;
  await window.optimizerApp.stopRunner(btn.getAttribute("data-stop-run"));
  appendLog(`[INFO] Stop requested for ${btn.getAttribute("data-stop-run")}\n`);
});

/* param list: enabled toggle → card class + count badge */
paramList.addEventListener("change", e => {
  if (e.target.dataset.role === "enabled") {
    e.target.closest(".param-card")?.classList.toggle("is-enabled", e.target.checked);
    updateParamCount();
  }
  scheduleUiStateSave();
});
paramList.addEventListener("input", () => scheduleUiStateSave());

paramSearchInput?.addEventListener("input", applyParamFilter);

[sampleSizeInput, resumeFileInput, noAdaptiveInput, wipeMemoryInput, chartUrlInput].forEach(el => {
  el.addEventListener("change", scheduleUiStateSave);
  el.addEventListener("input",  scheduleUiStateSave);
});

/* ─── BOOT ──────────────────────────────────────────────────── */
initialize().catch(e => appendLog(`Failed to initialize: ${e.message}\n`, "stderr"));

function renderUpdateState(state) {
  if (!state) return;
  document.getElementById("privateUpdateControls").hidden = Boolean(state.publicFeed);
  const idleMessage = state.publicFeed ? "Automatic updates are enabled." : state.configured ? "Private update access configured." : "Enter your activation key to enable updates.";
  document.getElementById("updateStatus").textContent = "Version " + state.version + " · " + (state.message || idleMessage);
  const serverInput = document.getElementById("updateServerUrl");
  if (!serverInput.value && state.serverUrl) serverInput.value = state.serverUrl;
  document.getElementById("installUpdateBtn").disabled = state.status !== "ready";
  document.getElementById("checkUpdatesBtn").disabled = !state.supported || ["checking", "downloading", "ready"].includes(state.status);
}
window.optimizerApp.onUpdateState(renderUpdateState);
window.optimizerApp.getUpdateState().then(renderUpdateState).catch(() => {});
document.getElementById("checkUpdatesBtn").addEventListener("click", async () => {
  const button = document.getElementById("checkUpdatesBtn");
  const status = document.getElementById("updateStatus");
  button.disabled = true;
  status.textContent = "Checking for updates…";
  appendLog("[INFO] Checking for a published app update…\n");
  if (typeof betaToast === "function") betaToast("Checking for app updates…");
  try {
    const state = await window.optimizerApp.checkUpdates();
    renderUpdateState(state);
    if (state.status === "current") {
      appendLog("[OK] You have the latest published version.\n");
      if (typeof betaToast === "function") betaToast("You have the latest published version.");
    } else if (["error", "unavailable"].includes(state.status)) {
      appendLog(`[WARN] ${state.message || "Could not check for updates."}\n`, "stderr");
      if (typeof betaToast === "function") betaToast(state.message || "Could not check for updates.", "error");
    } else if (["access-required", "server-required"].includes(state.status)) {
      appendLog(`[WARN] ${state.message}\n`, "stderr");
      if (typeof betaToast === "function") betaToast(state.message, "error");
    }
  } catch (_) {
    status.textContent = "Could not check for updates. See Activity for details.";
    appendLog("[WARN] Could not check for updates.\n", "stderr");
    if (typeof betaToast === "function") betaToast("Could not check for updates.", "error");
    button.disabled = false;
  }
});
document.getElementById("saveUpdateAccessBtn").addEventListener("click", async () => {
  const input = document.getElementById("updateToken");
  const token = input.value; input.value = "";
  try {
    await window.optimizerApp.saveUpdateServer(document.getElementById("updateServerUrl").value.trim());
    renderUpdateState(await window.optimizerApp.saveUpdateAccess(token));
  } catch (_) { appendLog("Could not save update access. Check the server address, activation key and Windows encryption availability.\n", "stderr"); }
});
document.getElementById("installUpdateBtn").addEventListener("click", async () => {
  try { await window.optimizerApp.installUpdate(); } catch (e) { appendLog(e.message + "\n", "stderr"); }
});
