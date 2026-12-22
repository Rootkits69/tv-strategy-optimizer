const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');
const {readStrategyViewerData} = require('../results');

test('strategy viewer ranks trials and joins fixed and tested settings', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'strategy-viewer-'));
  const file = path.join(directory, 'results_sample.csv');
  try {
    fs.writeFileSync(file, [
      'Run Date,2026-11-11 12:00:00',
      'Chart URL,https://www.tradingview.com/chart/demo/',
      'Optimized Parameters,2',
      'Fixed Parameters,1',
      ',',
      'FIXED SETTINGS,,',
      'Parameter,Value,',
      'Session filter,true (On),',
      ',',
      'RESULTS,,',
      'Take Profit,TP (Ticks),Net Profit ($),Max Drawdown ($),Total Trades,Profitable Trades,Win Rate (%),Profit Factor,Score',
      'false,50,400,-100,10,6,60,1.4,540',
      'true,50,500,-200,10,7,70,1.5,400',
      'false,75,600,-100,10,8,80,2,900',
      '',
    ].join('\n'));

    const byScore = await readStrategyViewerData(file, {metric: 'score', limit: 2});
    assert.equal(byScore.summary.totalTrials, 3);
    assert.equal(byScore.rows.length, 2);
    assert.equal(byScore.rows[0].metrics.netProfit, 600);
    assert.deepEqual(byScore.rows[0].settings.map(setting => setting.value), ['false', '75', 'true (On)']);
    assert.equal(byScore.rows[0].settings[2].kind, 'fixed');

    const byProfit = await readStrategyViewerData(file, {metric: 'netProfit', limit: 1});
    assert.equal(byProfit.rows[0].metrics.netProfit, 600);
    assert.equal(byProfit.rows[0].settings[0].name, 'Take Profit');
  } finally {
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test('strategy viewer renders ranked trial metrics and every setting', async () => {
  const browser = await chromium.launch({headless: true});
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      const viewer = {
        metric: 'score',
        'Run Date': '2026-11-11',
        'Chart URL': 'https://www.tradingview.com/chart/demo/',
        summary: {totalTrials: 42, bestNetProfit: 5200, bestProfitFactor: 2.4, bestWinRate: 68},
        rows: [{
          rank: 1,
          metrics: {netProfit: 5200, maxDrawdown: -900, totalTrades: 100, profitableTrades: 68, winRate: 68, profitFactor: 2.4, score: 7100},
          settings: [{name: 'Take Profit', value: 'true', kind: 'tested'}, {name: 'TP (Ticks)', value: '50', kind: 'fixed'}],
        }],
      };
      window.optimizerApp = {
        getState: async () => ({runs: []}), getSetupState: async () => ({running: false}),
        loadSetup: async () => ({chartUrl: '', hasSession: true, hasExtracted: true, browserBundled: true, templateRows: [], currentMap: {}}),
        getUiState: async () => ({activeSection: 'viewer'}), saveUiState: async () => ({}),
        listResults: async () => [{name: 'results_sample.csv', sizeBytes: 1000, modifiedAt: '2026-11-11T12:00:00Z'}],
        loadStrategyResults: async () => viewer, getUpdateState: async () => ({version: '1.6.0', supported: false}),
        onUpdateState: () => {}, onRunnerLog: () => {}, onRunnerStatus: () => {}, onRunnerProgress: () => {},
        onSetupLog: () => {}, onSetupStatus: () => {}, onDiagnosticIssue: () => {},
        getDiagnostics: async () => ({issueCount: 0, recovered: false, writeError: false, version: '1.6.0', recent: []}),
      };
    });
    await page.goto(pathToFileURL(path.resolve('electron/index.html')).href);
    await page.waitForFunction(() => document.querySelector('#viewerTable tbody tr'));
    assert.equal(await page.locator('#viewerSection').evaluate(el => el.classList.contains('active')), true);
    assert.match(await page.locator('#viewerTable').innerText(), /\+\$5,200\.00/);
    assert.match(await page.locator('#viewerTable').innerText(), /View 2 settings/);
    await page.locator('#viewerTable details summary').click();
    assert.match(await page.locator('#viewerTable details').innerText(), /Take Profit/);
    assert.match(await page.locator('#viewerTable details').innerText(), /On/);
    assert.match(await page.locator('#viewerSummary').innerText(), /Best net P&L/i);
  } finally {
    await browser.close();
  }
});
