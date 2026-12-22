// Local beta feedback: bounded activity buffers, live progress and diagnostics.
const betaActivity = [];
let betaPaused = false, betaFrame = false;
function betaToast(message, kind = 'success') {
  const node = document.createElement('div'); node.className = 'toast ' + kind; node.textContent = message;
  const stack = document.getElementById('toastStack'); stack.append(node);
  while (stack.children.length > 3) stack.firstChild.remove();
  setTimeout(() => node.remove(), 5500);
}
function renderActivity() {
  betaFrame = false;
  if (betaPaused) return;
  const search = document.getElementById('logSearch').value.toLowerCase();
  const level = document.getElementById('logFilter').value;
  const entries = betaActivity.filter(e => (level === 'all' || e.level === level) && e.message.toLowerCase().includes(search));
  const follow = logsEl.scrollHeight - logsEl.scrollTop - logsEl.clientHeight < 50;
  const fragment = document.createDocumentFragment();
  for (const entry of entries) {
    const row = document.createElement('div'); row.className = 'log-line ' + entry.level;
    const time = document.createElement('time'); time.textContent = entry.time;
    const badge = document.createElement('span'); badge.className = 'log-level'; badge.textContent = entry.level.toUpperCase();
    const text = document.createElement('span'); text.className = 'log-message'; text.textContent = entry.message;
    row.append(time, badge, text); fragment.append(row);
  }
  logsEl.replaceChildren(fragment);
  if (!entries.length) {const empty = document.createElement('div'); empty.className = 'console-empty'; empty.textContent = betaActivity.length ? 'No matching activity.' : 'Ready when you are. App activity will appear here.'; logsEl.append(empty);}
  document.getElementById('logCount').textContent = betaActivity.length + ' events';
  if (follow) logsEl.scrollTop = logsEl.scrollHeight;
}
window.appendLog = function (text, stream = 'stdout') {
  for (const message of String(text || '').split(/\r?\n/).filter(Boolean)) {
    const level = /\[FAIL\]|Fatal error|\[ERR\]/i.test(message) ? 'error' : /\[WARN\]|\[RETRY\]/i.test(message) || stream === 'stderr' ? 'warning' : /\[OK\]|saved|complete|passed|\[SCORE\]/i.test(message) ? 'success' : 'info';
    betaActivity.push({time: new Date().toLocaleTimeString([], {hour12: false}), level, message});
  }
  if (betaActivity.length > 800) betaActivity.splice(0, betaActivity.length - 800);
  if (!betaFrame && !betaPaused) {betaFrame = true; requestAnimationFrame(renderActivity);}
};
window.appendRunLog = function (payload) {
  appendLog(payload.text, payload.stream);
  if (!payload.runId) return;
  const logs = ((runLogsById.get(payload.runId) || '') + payload.text).slice(-32000);
  runLogsById.set(payload.runId, logs);
  const run = runStateById.get(payload.runId); if (run) run.lastActivityAt = new Date().toISOString();
  const node = document.querySelector('[data-run-id="' + CSS.escape(payload.runId) + '"] .run-log');
  if (node) {node.textContent = logs; node.scrollTop = node.scrollHeight;}
};
function refreshOverview() {
  const runs = [...runStateById.values()];
  document.getElementById('statActive').textContent = runs.filter(r => r.running).length;
  document.getElementById('statCompleted').textContent = runs.filter(r => r.status === 'completed').length;
  const setup = window.betaSetup || {};
  for (const [id, done, label] of [['journeySession', hasSavedSession, 'Saved locally'], ['journeyExtract', setup.hasExtracted, 'Extracted']]) {
    const row = document.getElementById(id); row.classList.toggle('done', Boolean(done)); row.querySelector('.journey-state').textContent = done ? label : 'Not yet';
  }
  document.getElementById('healthSession').textContent = hasSavedSession ? 'Session saved' : 'Not saved';
  document.getElementById('healthBrowser').textContent = setup.browserBundled ? 'Included & ready' : 'Source install';
}
const betaOriginalRenderRuns = renderRunCards;
window.renderRunCards = function () {
  betaOriginalRenderRuns(); refreshOverview();
  for (const run of runStateById.values()) {
    const card = document.querySelector('[data-run-id="' + CSS.escape(run.runId) + '"]'); if (!card) continue;
    const progress = run.progress || {};
    const bar = document.createElement('div'); bar.className = 'run-progress';
    const fill = document.createElement('i'); fill.style.width = progress.total ? Math.min(100, Math.max(0, Number(progress.completed || 0) / progress.total * 100)) + '%' : '0%'; bar.append(fill);
    const label = document.createElement('div'); label.className = 'progress-label';
    const phase = document.createElement('span'); phase.textContent = progress.phase || (run.status === 'interrupted' ? 'Previous session ended before this run completed' : run.running ? 'Preparing your chart…' : 'Run finished');
    const count = document.createElement('span'); count.textContent = progress.total ? Number(progress.completed || 0) + ' / ' + Number(progress.total) + ' trials' : '';
    label.append(phase, count); card.querySelector('.run-log').before(bar, label);
    const last = new Date(run.lastActivityAt || run.startedAt || Date.now()).getTime();
    if (run.running && Date.now() - last > 60000) {const waiting = document.createElement('div'); waiting.className = 'run-stalled'; waiting.textContent = 'No recent activity. TradingView may still be recalculating. Check the chart, or stop the run if needed.'; label.after(waiting);}
  }
};
async function refreshBetaDiagnostics() {
  if (!window.optimizerApp.getDiagnostics) return;
  try {
    const state = await window.optimizerApp.getDiagnostics();
    document.getElementById('issueBadge').textContent = state.issueCount;
    document.getElementById('statIssues').textContent = state.issueCount;
    document.getElementById('buildVersion').textContent = 'v' + state.version + ' · Beta';
    document.getElementById('recoveryBanner').hidden = !state.recovered;
    document.getElementById('healthTitle').textContent = state.writeError ? 'Log storage needs attention' : state.issueCount ? 'Issues recorded — review diagnostics' : 'Ready for your next test';
    document.getElementById('diagnosticSummary').textContent = state.writeError ? 'LOG WRITE ERROR' : state.issueCount + ' ISSUES THIS SESSION';
    const events = state.recent.filter(e => e.level !== 'info').slice(-30).reverse();
    document.getElementById('diagnosticEvents').innerHTML = events.length ? events.map(e => '<article class="diagnostic-event ' + escapeHtml(e.level) + '"><header><span>' + escapeHtml(e.source) + '</span><time>' + escapeHtml(new Date(e.time).toLocaleString()) + '</time></header><p>' + escapeHtml(e.message) + '</p></article>').join('') : '<div class="run-empty">No issues recorded. We’ll keep an eye on the app locally.</div>';
  } catch (_) {document.getElementById('diagnosticSummary').textContent = 'Could not load diagnostics';}
}
document.querySelectorAll('[data-go]').forEach(btn => btn.addEventListener('click', () => setActiveSection(btn.dataset.go)));
for (const id of ['logSearch', 'logFilter']) document.getElementById(id).addEventListener('input', renderActivity);
document.getElementById('pauseLogsBtn').addEventListener('click', event => {betaPaused = !betaPaused; event.target.textContent = betaPaused ? 'Resume view' : 'Pause view'; event.target.setAttribute('aria-pressed', betaPaused); if (!betaPaused) renderActivity();});
document.getElementById('expandLogsBtn').addEventListener('click', event => {const expanded = document.body.classList.toggle('console-expanded'); event.target.textContent = expanded ? 'Collapse' : 'Expand';});
document.getElementById('clearLogsBtn').addEventListener('click', () => {betaActivity.length = 0; renderActivity();});
document.getElementById('refreshDiagnosticsBtn').addEventListener('click', refreshBetaDiagnostics);
document.getElementById('openDiagnosticsBtn').addEventListener('click', () => window.optimizerApp.openDiagnostics().catch(() => betaToast('Could not open the log folder.', 'error')));
document.getElementById('exportDiagnosticsBtn').addEventListener('click', async () => {try {const report = await window.optimizerApp.exportDiagnostics(); document.getElementById('diagnosticActionStatus').textContent = report.name + ' saved locally. Review it before sharing.'; betaToast('Beta report saved on this PC.');} catch (_) {betaToast('Could not save a beta report.', 'error');}});
window.addEventListener('error', event => {window.optimizerApp.reportIssue?.({message: event.message}).catch(() => {}); betaToast('An interface issue was recorded. Open Diagnostics for details.', 'error');});
window.addEventListener('unhandledrejection', event => {window.optimizerApp.reportIssue?.({message: String(event.reason?.message || event.reason)}).catch(() => {}); betaToast('Something did not finish. Check Activity or Diagnostics.', 'error');});
window.optimizerApp.onRunnerProgress?.(payload => {const run = runStateById.get(payload.runId); updateRunState({...payload, running: run?.running ?? true, lastActivityAt: new Date().toISOString()});});
window.optimizerApp.onRunnerStatus(payload => {if (!payload.running) {betaToast(payload.status === 'completed' ? 'Run complete. Your results are ready.' : 'Run ended. Check its activity for details.', ['failed', 'error'].includes(payload.status) ? 'error' : 'success'); refreshBetaDiagnostics();}});
window.optimizerApp.onSetupStatus(payload => {if (!payload.running && payload.code !== 0) {betaToast('Setup did not finish. Check Activity for details.', 'error');refreshBetaDiagnostics();} if (!payload.running && payload.code === 0) {betaToast(payload.taskName === 'save-session' ? 'Login session saved on this PC.' : payload.taskName === 'extract-params' ? 'Settings extracted. Choose what to test in Parameters.' : 'Setup step complete.'); window.optimizerApp.loadSetup().then(setup => {window.betaSetup = setup; refreshOverview();});}});
window.optimizerApp.loadSetup().then(setup => {window.betaSetup = setup; refreshOverview();});
window.optimizerApp.listResults().then(files => {document.getElementById('statResults').textContent = files.length;});
refreshBetaDiagnostics();
setInterval(() => {if (['diagnostics', 'overview'].includes(getActiveSection())) refreshBetaDiagnostics();}, 15000);

setInterval(() => {if ([...runStateById.values()].some(run => run.running)) renderRunCards();}, 15000);

window.optimizerApp.onDiagnosticIssue?.(() => {refreshBetaDiagnostics();});
