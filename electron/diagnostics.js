const fs = require('fs');
const path = require('path');
const os = require('os');

function redact(value) {
  return String(value ?? '')
    .split(os.homedir()).join('[USER]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[URL]')
    .replace(/(?:github_pat_|gh[pousr]_)[A-Za-z0-9_]+/g, '[REDACTED]')
    .replace(/(authorization|cookie|password|token|activation[ -]?key)\s*[:=]\s*[^\r\n]+/gi, '$1: [REDACTED]')
    .replace(/("(?:authorization|cookie|password|token|activation[ -]?key)"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[REDACTED]')
    .slice(0, 12000);
}

function createDiagnostics({directory, version, maxBytes = 1024 * 1024, rotations = 4}) {
  fs.mkdirSync(directory, {recursive: true});
  const logFile = path.join(directory, 'events.jsonl');
  const sessionFile = path.join(directory, 'session.json');
  let prior = null;
  try {prior = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));} catch (_) {}
  const recovered = prior?.cleanExit === false;
  let issueCount = 0;
  let writeError = false;
  const recent = [];
  try {
    const lines = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).slice(-199);
    for (const line of lines) {
      try {
        const event = JSON.parse(line);
        recent.push({time: event.time, level: ['info', 'warning', 'error', 'fatal'].includes(event.level) ? event.level : 'info', source: redact(event.source), message: redact(event.message)});
      } catch (_) {}
    }
  } catch (_) {}
  const session = {version, startedAt: new Date().toISOString(), cleanExit: false};
  function saveSession() {
    try {fs.writeFileSync(sessionFile + '.tmp', JSON.stringify(session));fs.renameSync(sessionFile + '.tmp', sessionFile);} catch (_) {writeError = true;}
  }
  saveSession();
  function write(level, source, message) {
    const entry = {time: new Date().toISOString(), level, source: redact(source), message: redact(message)};
    if (level === 'error' || level === 'fatal') issueCount++;
    recent.push(entry); if (recent.length > 200) recent.shift();
    try {
      if (fs.existsSync(logFile) && fs.statSync(logFile).size >= maxBytes) {
        for (let i = rotations; i >= 1; i--) {
          const dest = logFile + '.' + i;
          const src = i === 1 ? logFile : logFile + '.' + (i - 1);
          if (fs.existsSync(dest)) fs.unlinkSync(dest);
          if (fs.existsSync(src)) fs.renameSync(src, dest);
        }
      }
      fs.appendFileSync(logFile, JSON.stringify(entry) + '\n');
    } catch (_) {writeError = true;}
    return entry;
  }
  write(recovered ? 'warning' : 'info', 'app', recovered ? 'Previous session ended unexpectedly. Existing results are preserved; review Runs and Results before resuming.' : 'Application started.');
  return {
    write,
    status: () => ({version, recovered, issueCount, writeError, startedAt: session.startedAt, localOnly: true, recent: [...recent]}),
    markClean() {session.cleanExit = true; session.endedAt = new Date().toISOString();saveSession();},
    exportReport() {
      const file = path.join(directory, 'beta-report-' + Date.now() + '.json');
      const files = [logFile, ...Array.from({length: rotations}, (_, i) => logFile + '.' + (i + 1))];
      const lines = files.reverse().filter(file => fs.existsSync(file)).map(file => fs.readFileSync(file, 'utf8')).join('\n');
      const report = {version, platform: process.platform, architecture: process.arch, osRelease: os.release(), electron: process.versions.electron || null, exportedAt: new Date().toISOString(), recovered, entries: lines.split('\n').filter(Boolean).slice(-2000).map(line => {try {return JSON.parse(line);} catch (_) {return {message: redact(line)};}})};
      fs.writeFileSync(file, JSON.stringify(report, null, 2));
      const reports = fs.readdirSync(directory).filter(name => /^beta-report-\d+\.json$/.test(name)).sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]));
      for (const old of reports.slice(5)) fs.unlinkSync(path.join(directory, old));
      return file;
    }
  };
}
function taskEventLevel(payload) {
  if (payload.running || payload.stopped || payload.status === 'stopped') return 'info';
  return payload.code && !payload.signal ? 'error' : 'info';
}
module.exports = {createDiagnostics, redact, taskEventLevel};
