const fs = require('fs');
const { Readable } = require('stream');
const csv = require('csv-parser');

function parseCsvLines(lines) {
  return new Promise((resolve, reject) => {
    const rows = [];
    Readable.from([lines.join('\n')]).pipe(csv({ headers: false, strict: false }))
      .on('data', row => rows.push(Object.values(row)))
      .on('end', () => resolve(rows))
      .on('error', reject);
  });
}

async function readResultsTable(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  const marker = lines.findIndex(line => line.trim() === 'RESULTS,,');
  if (marker < 0) throw new Error('Unsupported results file: missing RESULTS section');
  const records = [];
  await new Promise((resolve, reject) => {
    Readable.from([lines.slice(marker + 1).join('\n')]).pipe(csv({ headers: false, strict: false }))
      .on('data', row => records.push(Object.values(row))).on('end', resolve).on('error', reject);
  });
  const header = records.shift() || [];
  return {header, records};
}

function numberFromCell(value) {
  const text = String(value ?? '').trim().replace(/[,$%\s]/g, '').replace(/[−–—]/g, '-');
  if (!text || text === '—' || text === '-') return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

async function readStrategyViewerData(file, {metric = 'Score', limit = 10} = {}) {
  if (!Number.isInteger(limit) || (limit !== -1 && (limit < 1 || limit > 500))) throw new Error('Viewer row limit must be between 1 and 500.');
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  const {header, records} = await readResultsTable(file);
  const findColumn = (...names) => {
    const wanted = new Set(names.map(name => name.toLowerCase()));
    return header.findIndex(name => wanted.has(String(name).trim().toLowerCase()));
  };
  const metricColumns = {
    netProfit: findColumn('Net Profit ($)', 'Net Profit', 'Net P&L ($)'),
    maxDrawdown: findColumn('Max Drawdown ($)', 'Max Drawdown', 'Max DD ($)'),
    totalTrades: findColumn('Total Trades', 'Trades'),
    profitableTrades: findColumn('Profitable Trades', 'Winning Trades'),
    winRate: findColumn('Win Rate (%)', 'Win Rate', 'Win %'),
    profitFactor: findColumn('Profit Factor', 'PF'),
    score: findColumn('Score'),
  };
  if (metricColumns.netProfit < 0 || metricColumns.maxDrawdown < 0) throw new Error('This results file does not contain the expected P&L and drawdown columns.');
  const metricStart = metricColumns.netProfit;

  const fixedMarker = lines.findIndex(line => line.trim() === 'FIXED SETTINGS,,');
  const fixedHeader = fixedMarker < 0 ? -1 : lines.findIndex((line, index) => index > fixedMarker && /^Parameter,Value,?$/i.test(line.trim()));
  let fixedSettings = [];
  if (fixedHeader >= 0) {
    let end = fixedHeader + 1;
    while (end < lines.length && lines[end].trim() && lines[end].trim() !== ',' && lines[end].trim() !== 'RESULTS,,') end++;
    const rows = await parseCsvLines(lines.slice(fixedHeader, end));
    fixedSettings = rows.slice(1).filter(row => row[0] && row[1] !== undefined).map(row => ({
      name: String(row[0]), value: String(row[1]), kind: 'fixed',
    }));
  }

  const metadata = {};
  const metadataEnd = fixedMarker < 0 ? lines.length : fixedMarker;
  for (const line of lines.slice(0, metadataEnd)) {
    const comma = line.indexOf(',');
    if (comma <= 0) continue;
    const key = line.slice(0, comma).trim();
    if (['Run Date', 'Chart URL','Timeframe','Testing period'].includes(key)) metadata[key] = line.slice(comma + 1).trim();
  }

  const valid = records.filter(row => row.length === header.length).map((row,index) => {
    const metrics = Object.fromEntries(Object.entries(metricColumns).map(([name, column]) => [name, column < 0 ? null : numberFromCell(row[column])]));
    if (metrics.netProfit === null || metrics.maxDrawdown === null) return null;
    const testedSettings = header.slice(0, metricStart).map((name, index) => ({
      name, value: String(row[index] ?? ''), kind: 'tested',
    }));
    return {testNumber:index+1, metrics, settings: [...testedSettings, ...fixedSettings]};
  }).filter(Boolean);

  const metricAliases = {
    'Net Profit ($)': 'netProfit', 'Max Drawdown ($)': 'maxDrawdown',
    'Total Trades': 'totalTrades', 'Profitable Trades': 'profitableTrades',
    'Win Rate (%)': 'winRate', 'Profit Factor': 'profitFactor', 'Score': 'score',
  };
  const metricKey = Object.hasOwn(metricColumns, metric) ? metric : metricAliases[metric] || 'score';
  const descending = metricKey !== 'maxDrawdown';
  valid.sort((a, b) => {
    const av = a.metrics[metricKey]; const bv = b.metrics[metricKey];
    if (av === null) return bv === null ? 0 : 1;
    if (bv === null) return -1;
    const aRank = metricKey === 'maxDrawdown' ? Math.abs(av) : av;
    const bRank = metricKey === 'maxDrawdown' ? Math.abs(bv) : bv;
    return (descending ? -1 : 1) * (aRank - bRank) || (b.metrics.score ?? -Infinity) - (a.metrics.score ?? -Infinity);
  });

  const summary = valid.reduce((acc, row) => {
    acc.bestNetProfit = Math.max(acc.bestNetProfit, row.metrics.netProfit);
    if (row.metrics.profitFactor !== null) acc.bestProfitFactor = Math.max(acc.bestProfitFactor, row.metrics.profitFactor);
    if (row.metrics.winRate !== null) acc.bestWinRate = Math.max(acc.bestWinRate, row.metrics.winRate);
    return acc;
  }, {totalTrials: valid.length, bestNetProfit: -Infinity, bestProfitFactor: -Infinity, bestWinRate: -Infinity});
  for (const key of ['bestNetProfit', 'bestProfitFactor', 'bestWinRate']) if (!Number.isFinite(summary[key])) summary[key] = null;

  return {
    ...metadata,
    metric: metricKey,
    summary,
    rows: (limit === -1 ? valid : valid.slice(0,limit)).map((row, index) => ({rank: index + 1, ...row})),
  };
}

async function readResumeResults(file, params) {
  const {header, records} = await readResultsTable(file);
  const hasWinRate = header.includes('Win Rate (%)');
  const expected = [...params.map(p => p.label || p.parameter), 'Net Profit ($)', 'Max Drawdown ($)', 'Total Trades', 'Profitable Trades', ...(hasWinRate ? ['Win Rate (%)'] : []), 'Profit Factor', 'Score'];
  if (JSON.stringify(header) !== JSON.stringify(expected)) throw new Error('Resume columns do not match the selected parameters');
  const combos = records.map(row => {
    if (row.length !== header.length || row.slice(params.length).some((v,i) => {const col=params.length+i; if(col>=header.length-2 && v==="" && row.at(-1)==="" && row.at(-2)==="" && Number(row[params.length+2])>0 && row[params.length+2]===row[params.length+3])return false;return !String(v).trim() || !Number.isFinite(Number(v))})) throw new Error('Invalid or incomplete result row; repair the CSV before resuming');
    return Object.fromEntries(params.map((p,i) => [p.parameter, { ...p, value: row[i] }]));
  });
  return { hasWinRate, combos };
}
module.exports = { readResumeResults, readResultsTable, readStrategyViewerData };
