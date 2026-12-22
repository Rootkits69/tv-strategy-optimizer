const fs = require("fs");
const csv = require("csv-parser");
const os = require("os");
// Resolve where Playwright should find its browsers.
// - Honor an explicitly-set PLAYWRIGHT_BROWSERS_PATH (unless it points at a cursor-sandbox dir).
// - On Windows, default to the per-user LOCALAPPDATA location.
// - On macOS/Linux, leave it unset so Playwright uses its native default (e.g. ~/Library/Caches/ms-playwright).
(() => {
  const existing = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (existing && !existing.includes("cursor-sandbox")) return;
  if (process.platform === "win32") {
    process.env.PLAYWRIGHT_BROWSERS_PATH = require("path").join(
      process.env.LOCALAPPDATA || require("path").join(os.homedir(), "AppData", "Local"),
      "ms-playwright"
    );
  } else {
    delete process.env.PLAYWRIGHT_BROWSERS_PATH;
  }
})();
const { chromium } = require("playwright");
const { readResumeResults } = require("./results");
const { requireOptimizationRows } = require("./run-validation");
const { captureTrial, metricsTab, selectReportTab } = require("./trial-package");

function getArgValue(name, fallback = null) {
  const idx = process.argv.indexOf(name);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const CONFIG_FILE = getArgValue("--config", "config.json");
const PARAMS_FILE = getArgValue("--params", "params.csv");
const TEMPLATE_FILE = getArgValue("--template", "params_template.csv");
const AUTH_FILE = getArgValue("--auth", "auth.json");
const RUN_ID = getArgValue("--run-id", null);
const FAILURE_PREFIX = getArgValue("--failure-prefix", RUN_ID ? `debug-failed-${RUN_ID}` : "debug-failed-run");

const config = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
const CHART_URL = config.chartUrl;
const SELECTORS = config.selectors;
let CONDITIONS = config.conditions || {};

const SAMPLE_SIZE = (() => {
  const value = getArgValue("--sample");
  if (value) {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1) throw new Error("--sample must be a positive integer");
    return n;
  }
  return null;
})();

const RESUME_FILE = getArgValue("--resume");

const ADAPTIVE_MODE = !process.argv.includes("--no-adaptive");
const WIPE_MEMORY = process.argv.includes("--wipe-memory");
const LEARNING_STATE_FILE = getArgValue("--learning-state", "learning_state.json");

const DEBUG = true;

function getTimestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");

  return [
    d.getFullYear(),
    pad(d.getMonth() + 1),
    pad(d.getDate())
  ].join("-") + "_" +
  [pad(d.getHours()), pad(d.getMinutes()), pad(d.getSeconds())].join("-");
}

let RESULTS_FILE = getArgValue("--results", `results_${RUN_ID ? `${RUN_ID}_` : ""}${getTimestamp()}.csv`);
let INCLUDE_WIN_RATE_COLUMN = true;

function formatDuration(seconds) {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function debugLog(...args) {
  if (DEBUG) console.log("[DEBUG]", ...args);
}

function csvEscape(value) {
  const s = String(value ?? "");
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function normalizeBool(value) {
  return String(value).trim().toLowerCase() === "true";
}

function hasValue(v) {
  return v !== undefined && v !== null && String(v).trim() !== "";
}

function getCsvDefault(row) {
  return hasValue(row.defaultValue) ? row.defaultValue : row.start;
}

function normalizeOccurrence(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
}

function normalizeSettingText(value) {
  return String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeComparableValue(type, value) {
  const text = normalizeSettingText(value);
  if (type === "checkbox") return normalizeBool(text) ? "true" : "false";
  if (type === "numeric") {
    const n = Number(text);
    return Number.isFinite(n) ? String(n) : text;
  }
  return text;
}

function settingValuesMatch(type, expected, actual) {
  const lhs = normalizeComparableValue(type, expected);
  const rhs = normalizeComparableValue(type, actual);
  if (type === "numeric") {
    const a = Number(lhs);
    const b = Number(rhs);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      return Math.abs(a - b) < 1e-9;
    }
  }
  return lhs === rhs;
}

function keyStatsSignature(metrics) {
  return [
    normalizeSettingText(metrics.netProfit),
    normalizeSettingText(metrics.maxDrawdown),
    normalizeSettingText(metrics.profitFactor),
    normalizeSettingText(metrics.totalTrades),
    normalizeSettingText(metrics.profitableTrades),
    normalizeSettingText(metrics.winRate),
  ].join("|");
}

async function updateReportIfNeeded(page) {
  debugLog("Checking for Update report button");

  const btn = page.locator(SELECTORS.updateReportButton);

  if (await btn.count() > 0 && await btn.first().isVisible().catch(() => false)) {
    debugLog("Update report button found, clicking");
    await btn.first().click();
    await sleep(3000);
  } else {
    debugLog("No Update report button");
  }
}

async function setChartToLast30Days(page) {
  const selectorsToTry = [
    SELECTORS.chartRangeButton,
    '[data-name="chart-range"]',
    '[data-name="timeframe-toolbar"] button',
    'button[class*="range"]',
    '[class*="rangeButton"]',
    'div[class*="time-range"] button',
  ];
  let rangeButtonClicked = false;
  const rangeWaitUntil = Date.now() + 20000;
  while (!rangeButtonClicked && Date.now() < rangeWaitUntil) {
    for (const sel of selectorsToTry) {
      try {
        const matches = page.locator(sel);
        for (let i = 0, count = await matches.count(); i < count; i++) {
          const loc = matches.nth(i);
          if (await loc.isVisible().catch(() => false)) {
            debugLog("Opening chart range menu with selector:", sel);
            await loc.click({ timeout: 5000 });
            rangeButtonClicked = true;
            break;
          }
        }
      } catch (_) {
        continue;
      }
      if (rangeButtonClicked) break;
    }
    if (!rangeButtonClicked) await page.waitForTimeout(250);
  }
  if (!rangeButtonClicked) {
    throw Error("Testing period menu unavailable");
  }
  await sleep(500);

  try {
    debugLog("Selecting Last 30 days");
    const rangeOptionSelectors = config.period ? ["text="+JSON.stringify("Last "+config.period+" days")] : [
      SELECTORS.last30DaysOption,
      'text="Last 30 days"',
      "text=Last 30 days",
      "text=30D",
    ];
    let clicked = false;
    for (const sel of rangeOptionSelectors) {
      if (!sel) continue;
      try {
        const loc = page.locator(sel).first();
        if ((await loc.count()) > 0 && (await loc.isVisible().catch(() => false))) {
          await loc.click({ timeout: 5000 });
          clicked = true;
          break;
        }
      } catch (_) {
        continue;
      }
    }
    if (!clicked) {
      // Close whatever menu the range button opened so it can't block later clicks.
      await page.keyboard.press("Escape").catch(() => {});
      throw new Error("Could not find a Last 30 days option");
    }
    await sleep(3000);
  } catch (e) {
    throw Error("Could not select requested testing period: "+e.message);
  }
}

async function readParamRanges() {
  if (!fs.existsSync(PARAMS_FILE)) {
    throw new Error(
      `params.csv not found at: ${PARAMS_FILE}\n\n` +
      `To create it:\n` +
      `  1. Open the app (START-OPTIMIZER.bat)\n` +
      `  2. Go to Setup → Extract Parameters\n` +
      `  3. Go to Parameters, enable what you want to test\n` +
      `  4. Click "Save to params.csv"\n\n` +
      `Or copy params_template.csv to params.csv as a starting point.`
    );
  }
  return new Promise((resolve, reject) => {
    const rows = [];
    fs.createReadStream(PARAMS_FILE)
      .pipe(csv())
      .on("data", (row) => {
        rows.push({
          parameter: String(row.parameter || "").trim(),
          label: String(row.label || "").trim(),
          type: String(row.type || "").trim().toLowerCase(),
          defaultValue: String(row.defaultValue || "").trim(),
          options: String(row.options || "").trim(),
          start: String(row.start || "").trim(),
          end: String(row.end || "").trim(),
          step: String(row.step || "").trim(),
          occurrence: normalizeOccurrence(row.occurrence),
          dependsOn: String(row.dependsOn || "").trim(),
          requiredValue: String(row.requiredValue || "").trim(),
        });
      })
      .on("end", () => resolve(rows.filter(r => r.parameter && r.label && r.type)))
      .on("error", reject);
  });
}

function buildValues(start, end, step) {
  if (![start,end,step].every(Number.isFinite) || step <= 0 || (start < end && start + step === start) || end < start || (end-start)/step > 1000000) throw new Error("Invalid or excessive numeric range");
  const values = [];
  for (let v = start; v <= end + 1e-9; v += step) {
    values.push(Number(v.toFixed(10)));
  }
  debugLog(`Built values from ${start} to ${end} step ${step}:`, values);
  return values;
}

function getValuesForParam(p) {
  if (p.type === "numeric") {
    if (hasValue(p.options)) {
      const nums = p.options
        .split("|")
        .map((v) => Number(String(v).trim()))
        .filter((n) => Number.isFinite(n));
      if (nums.length > 0) return nums;
    }
    if (hasValue(p.start) && hasValue(p.end) && hasValue(p.step)) {
      return buildValues(Number(p.start), Number(p.end), Number(p.step));
    }
    if (hasValue(p.defaultValue)) {
      return [p.defaultValue];
    }
    return [];
  }

  if (p.type === "checkbox") {
    if (hasValue(p.options)) {
      return p.options.split("|").map(v => v.trim()).filter(Boolean);
    }
    if (hasValue(p.start) && hasValue(p.end)) {
      const s = String(p.start).trim().toLowerCase();
      const e = String(p.end).trim().toLowerCase();
      if (s !== e) return ["false", "true"];
      return [s === "true" ? "true" : "false"];
    }
    if (hasValue(p.defaultValue)) {
      return [p.defaultValue];
    }
    return ["false"];
  }

  if (p.type === "select") {
    if (hasValue(p.options)) {
      return p.options.split("|").map(v => v.trim()).filter(Boolean);
    }
    if (hasValue(p.defaultValue)) {
      return [p.defaultValue];
    }
    return [];
  }

  if (p.type === "text") {
    if (hasValue(p.options)) {
      return p.options.split("|").map(v => v.trim()).filter(Boolean);
    }
    if (hasValue(p.defaultValue)) {
      return [p.defaultValue];
    }
    if (hasValue(p.start)) {
      return [p.start];
    }
    return [];
  }

  return [];
}

function prepareRanges(paramRows) {
  const allRanges = paramRows.map((p) => ({
    parameter: p.parameter,
    label: p.label,
    type: p.type,
    defaultValue: p.defaultValue,
    occurrence: p.occurrence,
    values: getValuesForParam(p),
  })).filter(r => r.values.length > 0);

  const ordered = [];
  const remaining = [...allRanges];
  const placed = new Set();

  while (remaining.length > 0) {
    const prevLen = remaining.length;
    for (let i = remaining.length - 1; i >= 0; i--) {
      const cond = CONDITIONS[remaining[i].parameter];
      if (!cond || placed.has(cond.dependsOn)) {
        ordered.push(remaining[i]);
        placed.add(remaining[i].parameter);
        remaining.splice(i, 1);
      }
    }
    if (remaining.length === prevLen) {
      ordered.push(...remaining);
      break;
    }
  }

  return ordered;
}

function getDefaults(paramRows) {
  const defaults = {};
  for (const p of paramRows) defaults[p.parameter] = p.defaultValue;
  return defaults;
}

function resolveDepValue(depParam, vals, currentState, fullDefaults) {
  if (vals[depParam] !== undefined) return vals[depParam];
  if (currentState && currentState[depParam] !== undefined) return currentState[depParam];
  return fullDefaults ? fullDefaults[depParam] : undefined;
}

function rawConditionMet(param, vals, currentState, fullDefaults) {
  const cond = CONDITIONS[param];
  if (!cond) return true;
  const depVal = resolveDepValue(cond.dependsOn, vals, currentState, fullDefaults);
  return depVal !== undefined &&
    String(depVal).trim().toLowerCase() === String(cond.requiredValue).trim().toLowerCase();
}

function countFilteredCombos(ordered, defaults, currentState, fullDefaults) {
  const merged = { ...fullDefaults, ...defaults };
  const memo = new Map();
  const parentsNeededAt = ordered.map((_, idx) => {
    const parents = new Set();
    for (let i = idx; i < ordered.length; i++) {
      const cond = CONDITIONS[ordered[i].parameter];
      if (cond) parents.add(cond.dependsOn);
    }
    return [...parents].sort();
  });
  function count(idx, vals) {
    if (idx === ordered.length) return 1;
    const key = JSON.stringify([
      idx,
      parentsNeededAt[idx]
        .filter((name) => Object.hasOwn(vals, name))
        .map((name) => [name, vals[name]]),
    ]);
    if (memo.has(key)) return memo.get(key);
    const r = ordered[idx];
    if (!rawConditionMet(r.parameter, vals, currentState, merged)) {
      vals[r.parameter] = merged[r.parameter] ?? r.values[0];
      const n = count(idx + 1, vals);
      delete vals[r.parameter];
      memo.set(key, n);
      return n;
    }
    let total = 0;
    for (const v of r.values) {
      vals[r.parameter] = v;
      total += count(idx + 1, vals);
    }
    delete vals[r.parameter];
    memo.set(key, total);
    return total;
  }
  return count(0, {});
}

function* generateFilteredCombos(ordered, defaults, currentState, fullDefaults) {
  const merged = { ...fullDefaults, ...defaults };
  function* recurse(idx, vals) {
    if (idx === ordered.length) {
      const combo = {};
      for (const r of ordered) {
        combo[r.parameter] = { label: r.label, type: r.type, value: vals[r.parameter], occurrence: r.occurrence };
      }
      yield combo;
      return;
    }
    const r = ordered[idx];
    if (!rawConditionMet(r.parameter, vals, currentState, merged)) {
      vals[r.parameter] = merged[r.parameter] ?? r.values[0];
      yield* recurse(idx + 1, vals);
      delete vals[r.parameter];
      return;
    }
    for (const v of r.values) {
      vals[r.parameter] = v;
      yield* recurse(idx + 1, vals);
    }
    delete vals[r.parameter];
  }
  yield* recurse(0, {});
}

function parseMetricNumber(raw) {
  const s = String(raw ?? "")
    .replace(/[−–—]/g, "-")
    .replace(/,/g, "");
  const m = s.match(/-?\d+(\.\d+)?/);
  if (!m) throw new Error(`Missing or invalid metric: ${raw}`);
  return Number(m[0]);
}

function computeRunScore(metrics) {
  const netProfit = parseMetricNumber(metrics.netProfit);
  const maxDrawdown = Math.abs(parseMetricNumber(metrics.maxDrawdown));
  if(metrics.profitFactor===null)return null;
  const profitFactor = parseMetricNumber(metrics.profitFactor);
  return netProfit - (maxDrawdown * 2) + (profitFactor * 100);
}

function randomPick(values) {
  return values[Math.floor(Math.random() * values.length)];
}

function buildComboKey(ordered, combo) {
  return ordered
    .map((r) => `${r.parameter}=${String(combo[r.parameter]?.value ?? "")}`)
    .join("|");
}

function pickBestKnownValue(parameter, allowedValues, valueStats) {
  const statsForParam = valueStats[parameter] || {};
  let bestVal = null;
  let bestScore = -Infinity;

  for (const v of allowedValues) {
    const key = String(v).trim().toLowerCase();
    const stat = statsForParam[key];
    if (!stat || stat.count <= 0) continue;
    const avgScore = stat.scoreSum / stat.count;
    const blended = (avgScore * 0.8) + (stat.bestScore * 0.2);
    if (blended > bestScore) {
      bestScore = blended;
      bestVal = v;
    }
  }

  return bestVal;
}

function buildAdaptiveCombo(ordered, defaults, currentState, fullDefaults, learningState) {
  const merged = { ...fullDefaults, ...defaults };
  const combo = {};
  const vals = {};
  const bestCombo = learningState.bestCombo;
  const exploitRate = learningState.runCount < 20 ? 0.6 : 0.82;

  for (const r of ordered) {
    const conditionMet = rawConditionMet(r.parameter, vals, currentState, merged);
    const allowed = conditionMet ? r.values : [merged[r.parameter] ?? r.values[0]];
    let chosen = allowed[0];

    if (allowed.length > 1) {
      const bestComboValue = bestCombo?.[r.parameter]?.value;
      const canUseBestComboValue = bestComboValue !== undefined &&
        allowed.some((v) => String(v) === String(bestComboValue));

      if (canUseBestComboValue && Math.random() < 0.65) {
        chosen = allowed.find((v) => String(v) === String(bestComboValue));
      } else if (Math.random() < exploitRate) {
        chosen = pickBestKnownValue(r.parameter, allowed, learningState.valueStats) ?? randomPick(allowed);
      } else {
        chosen = randomPick(allowed);
      }
    }

    vals[r.parameter] = chosen;
    combo[r.parameter] = { label: r.label, type: r.type, value: chosen, occurrence: r.occurrence };
  }

  return combo;
}

function nextUnseenCombo(iterator, ordered, seen) {
  let next;
  while (!(next = iterator.next()).done) {
    if (!seen.has(buildComboKey(ordered, next.value))) return next.value;
  }
  return null;
}

function buildUniqueAdaptiveCombo(ordered, defaults, currentState, fullDefaults, learningState, seenComboKeys) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const combo = buildAdaptiveCombo(ordered, defaults, currentState, fullDefaults, learningState);
    const key = buildComboKey(ordered, combo);
    if (!seenComboKeys.has(key)) return combo;
  }
  for (const combo of generateFilteredCombos(ordered, defaults, currentState, fullDefaults)) {
    if (!seenComboKeys.has(buildComboKey(ordered, combo))) return combo;
  }
  return null;
}

function updateLearningState(learningState, combo, score) {
  learningState.runCount += 1;
  if (score > learningState.bestScore) {
    learningState.bestScore = score;
    learningState.bestCombo = JSON.parse(JSON.stringify(combo));
  }

  for (const [paramName, paramData] of Object.entries(combo)) {
    const valueKey = String(paramData.value).trim().toLowerCase();
    learningState.valueStats[paramName] ||= {};
    learningState.valueStats[paramName][valueKey] ||= { count: 0, scoreSum: 0, bestScore: -Infinity };

    const stat = learningState.valueStats[paramName][valueKey];
    stat.count += 1;
    stat.scoreSum += score;
    stat.bestScore = Math.max(stat.bestScore, score);
  }
}

function createEmptyLearningState() {
  return {
    runCount: 0,
    bestScore: -Infinity,
    bestCombo: null,
    valueStats: {},
    seenComboKeys: [],
    lastCombo: null,
    lastComboKey: null,
  };
}

function loadLearningState(filePath) {
  if (!fs.existsSync(filePath)) {
    return createEmptyLearningState();
  }

  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return {
      runCount: Number(raw.runCount) || 0,
      bestScore: Number.isFinite(raw.bestScore) ? raw.bestScore : -Infinity,
      bestCombo: raw.bestCombo || null,
      valueStats: raw.valueStats || {},
      seenComboKeys: Array.isArray(raw.seenComboKeys) ? raw.seenComboKeys : [],
      lastCombo: raw.lastCombo || null,
      lastComboKey: raw.lastComboKey || null,
    };
  } catch (err) {
    console.warn(`[WARN] Could not parse ${filePath}. Starting fresh learning state.`, err.message);
    return createEmptyLearningState();
  }
}

function saveLearningState(filePath, learningState, seenComboKeys, lastCombo, ordered) {
  const payload = {
    runCount: learningState.runCount,
    bestScore: learningState.bestScore,
    bestCombo: learningState.bestCombo,
    valueStats: learningState.valueStats,
    seenComboKeys: Array.from(seenComboKeys),
    lastCombo: lastCombo || null,
    lastComboKey: lastCombo ? buildComboKey(ordered, lastCombo) : null,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2) + "\n", "utf8");
}

async function readFullTemplate() {
  return new Promise((resolve, reject) => {
    const rows = [];
    fs.createReadStream(TEMPLATE_FILE)
      .pipe(csv())
      .on("data", (row) => {
        const name = String(row.parameter || "").trim();
        if (!name) return;
        rows.push({
          parameter: name,
          label: String(row.label || "").trim(),
          type: String(row.type || "").trim().toLowerCase(),
          defaultValue: String(getCsvDefault(row) || "").trim(),
          occurrence: normalizeOccurrence(row.occurrence),
          dependsOn: String(row.dependsOn || "").trim(),
          requiredValue: String(row.requiredValue || "").trim(),
        });
      })
      .on("end", () => resolve(rows))
      .on("error", reject);
  });
}

async function readStaticParams(sweptParamNames) {
  return new Promise((resolve, reject) => {
    const rows = [];
    fs.createReadStream(TEMPLATE_FILE)
      .pipe(csv())
      .on("data", (row) => {
        const name = String(row.parameter || "").trim();
        if (name && !sweptParamNames.has(name)) {
          rows.push({
            parameter: name,
            label: String(row.label || "").trim(),
            type: String(row.type || "").trim().toLowerCase(),
            defaultValue: String(getCsvDefault(row) || "").trim(),
          });
        }
      })
      .on("end", () => resolve(rows))
      .on("error", reject);
  });
}

/** Returns static param defs with label and type so we can apply them to the chart. */
async function readStaticParamDefs(sweptParamNames) {
  return new Promise((resolve, reject) => {
    const rows = [];
    fs.createReadStream(TEMPLATE_FILE)
      .pipe(csv())
      .on("data", (row) => {
        const name = String(row.parameter || "").trim();
        if (name && !sweptParamNames.has(name)) {
          rows.push({
            parameter: name,
            label: String(row.label || "").trim(),
            type: String(row.type || "").trim().toLowerCase(),
            defaultValue: String(getCsvDefault(row) || "").trim(),
            occurrence: normalizeOccurrence(row.occurrence),
          });
        }
      })
      .on("end", () => resolve(rows))
      .on("error", reject);
  });
}

/** Apply static (non-swept) params from params_template to the chart so backtest matches results CSV. */
async function applyStaticParams(page, staticParamDefs, strict=false) {
  if (staticParamDefs.length === 0) return;
  debugLog("Applying static params to chart so backtest matches results CSV");
  await openStrategyInputs(page);
  for (const def of staticParamDefs) {
    if (!def.label || def.defaultValue === undefined || String(def.defaultValue).trim() === "") continue;
    try {
      if (def.type === "numeric") {
        await setInputByLabel(page, def.label, def.defaultValue, def.occurrence);
      } else if (def.type === "text") {
        await setInputByLabel(page, def.label, def.defaultValue, def.occurrence);
      } else if (def.type === "checkbox") {
        await setCheckboxByLabel(page, def.label, def.defaultValue, def.occurrence);
      } else if (def.type === "select") {
        await setSelectByLabel(page, def.label, def.defaultValue, def.occurrence);
      }
      await sleep(100);
    } catch (e) {
      if(strict)throw e;
      debugLog(`Static param "${def.parameter}" (${def.label}): ${e.message}`);
    }
  }
  debugLog("Clicking OK after applying static params");
  await page.locator(SELECTORS.okButton).click();
  await sleep(1000);
  await updateReportIfNeeded(page);
  await sleep(1500);
}

function ensureResultsHeader(paramRows, staticParams) {
  const lines = [];

  // Metadata block
  lines.push(`Run Date,${new Date().toLocaleString("en-US", { hour12: false })}`);
  lines.push(`Chart URL,${csvEscape(CHART_URL)}`);
  lines.push("Timeframe,"+csvEscape(config.interval || "current"));
  lines.push("Testing period,Last "+(config.period || "30")+" days");
  lines.push(`Optimized Parameters,${paramRows.length}`);
  lines.push(`Fixed Parameters,${staticParams.length}`);
  lines.push("Checkbox values,true = On; false = Off");
  lines.push(",");

  // Fixed parameters — one per row so they're readable in a spreadsheet
  lines.push("FIXED SETTINGS,,");
  lines.push("Parameter,Value,");
  for (const p of staticParams) {
    const label = p.label || p.parameter;
    const value = p.type === "checkbox"
      ? `${p.defaultValue} (${String(p.defaultValue).toLowerCase() === "true" ? "On" : "Off"})`
      : p.defaultValue;
    lines.push(`${csvEscape(label)},${csvEscape(value)},`);
  }
  lines.push(",");

  // Column headers for the results table
  const header = [
    ...paramRows.map((p) => csvEscape(p.label || p.parameter)),
    "Net Profit ($)",
    "Max Drawdown ($)",
    "Total Trades",
    "Profitable Trades",
    ...(INCLUDE_WIN_RATE_COLUMN ? ["Win Rate (%)"] : []),
    "Profit Factor",
    "Score",
  ].join(",");
  lines.push("RESULTS,,");
  lines.push(header);

  fs.writeFileSync(RESULTS_FILE, lines.join("\n") + "\n");
  debugLog(`Created results file: ${RESULTS_FILE}`);
}

function isClosedError(err) {
  const msg = (err && err.message) ? String(err.message) : "";
  return /target page, context or browser has been closed/i.test(msg) || /Target closed/i.test(msg);
}

async function waitForVisible(page, selector, name, timeout = 10000) {
  debugLog(`Waiting for: ${name}`);
  await page.locator(selector).first().waitFor({ state: "visible", timeout });
  debugLog(`Visible: ${name}`);
}

async function clickFirstVisible(page, selectors, debugLabel) {
  for (const sel of selectors) {
    if (!sel) continue;
    try {
      // TradingView renders duplicate copies of some controls (one hidden), so
      // scan every match for the first visible one instead of only the first.
      const matches = page.locator(sel);
      const count = await matches.count();
      for (let i = 0; i < count; i++) {
        const loc = matches.nth(i);
        if (await loc.isVisible().catch(() => false)) {
          await loc.click({ timeout: 3000 });
          if (debugLabel) debugLog(`Clicked ${debugLabel} with selector:`, sel);
          return true;
        }
      }
    } catch (_) {
      continue;
    }
  }
  return false;
}

async function openStrategyInputs(page) {
  debugLog("Opening strategy report panel if closed");
  // The strategy report header button ([data-qa-id="backtesting"]) toggles the
  // panel, so only click it when the panel is closed (data-active="false").
  const strategySelectors = [
    SELECTORS.strategyButton,
    '[data-qa-id="backtesting"][data-active="false"]',
    '[data-name="backtesting"][data-active="false"]',
    'div[role="tab"]:has-text("Strategy Tester")',
    'button:has-text("Strategy Tester")',
  ];
  await clickFirstVisible(page, strategySelectors, "strategy");
  await sleep(1000);

  const settingsSelectors = [
    SELECTORS.settingsMenuItem,
    "text=Settings…",
    "text=Settings",
    "text=Properties…",
    "text=Properties",
    "[aria-label*='Settings']",
    "[aria-label*='Properties']",
    "[data-qa-id*='settings']",
    "[data-qa-id*='properties']",
    "button:has-text('Settings')",
    "button:has-text('Properties')",
    "div[role='menuitem']:has-text('Settings')",
    "div[role='menuitem']:has-text('Properties')",
    "a:has-text('Settings')",
    "a:has-text('Properties')",
    "[class*='menu']:has-text('Settings')",
  ];
  const contextMenuSelectors = [
    // Stable qa id for the caret next to the strategy name. The title
    // attribute below is stripped by TradingView's tooltip system after first
    // use, so it only works on a fresh page load — keep it as fallback only.
    '[data-qa-id="tab-menu-trigger"]',
    "button[title='Open context menu']",
    "button[title*='context menu']",
  ];
  const overflowSelectors = [
    'button[aria-label*="More"]',
    'button[aria-label*="more"]',
    'button[title*="More"]',
    '[data-name*="overflow"]',
    '[data-name*="more"]',
  ];

  debugLog("Clicking Settings menu item");
  // TradingView moved strategy actions behind a dedicated context-menu button in the report tab.
  await clickFirstVisible(page, contextMenuSelectors, "strategy context menu");
  await sleep(300);

  let settingsClicked = await clickFirstVisible(page, settingsSelectors, "settings");
  if (!settingsClicked) {
    const openedOverflow = await clickFirstVisible(page, overflowSelectors, "overflow menu");
    if (openedOverflow) {
      await sleep(500);
      settingsClicked = await clickFirstVisible(page, settingsSelectors, "settings");
    }
  }
  if (!settingsClicked) {
    throw new Error("Could not find Strategy Settings/Properties menu. TradingView UI likely changed again.");
  }
  await sleep(600);

  debugLog("Clicking Inputs tab");
  const inputsSelectors = [
    SELECTORS.inputsTab,
    "text=Inputs",
    'div[role="tab"]:has-text("Inputs")',
    "button:has-text('Inputs')",
  ];
  const inputsClicked = await clickFirstVisible(page, inputsSelectors, "inputs tab");
  if (!inputsClicked) {
    throw new Error("Could not find Inputs tab after opening Strategy Settings.");
  }
  await sleep(800);
}

async function closeDropdown(page) {
  debugLog("Closing dropdown by clicking Inputs tab");
  await page.locator(SELECTORS.inputsTab).first().click();
  await sleep(300);
}

function getStandardValueCell(page, label, occurrence = 1) {
  const idx = normalizeOccurrence(occurrence) - 1;
  const exactLegacy = page.locator(
    `div.cell-RLntasnw.first-RLntasnw >> div.inner-RLntasnw:text-is("${label}")`
  );
  const fuzzyLegacy = page.locator(
    `div.cell-RLntasnw.first-RLntasnw >> div.inner-RLntasnw:text("${label}")`
  );
  const exactGeneric = page.locator(`div[class*='cell'][class*='first'] div[class*='inner']:text-is("${label}")`);
  const fuzzyGeneric = page.locator(`div[class*='cell'] div[class*='inner']:text("${label}")`);
  const exactText = page.getByText(label, { exact: true });
  const labelCell = exactLegacy.or(fuzzyLegacy).or(exactGeneric).or(fuzzyGeneric).or(exactText).nth(idx);

  return {
    labelCell,
    valueCell: labelCell.locator(
      "xpath=ancestor::div[contains(@class,'cell-RLntasnw')][1]/following-sibling::div[contains(@class,'cell-RLntasnw')][1]"
    ).or(
      labelCell.locator("xpath=ancestor::div[contains(@class,'cell')][1]/following-sibling::div[contains(@class,'cell')][1]")
    ).or(
      labelCell.locator("xpath=ancestor::div[contains(@class,'row')][1]")
    )
  };
}

function getEmbeddedCheckboxRow(page, label, occurrence = 1) {
  const idx = normalizeOccurrence(occurrence) - 1;
  const exact = page.locator(`label.checkbox-Lah5SRBd:has(.label-Lah5SRBd:text-is("${label}"))`);
  const fuzzy = page.locator(`label.checkbox-Lah5SRBd:has(.label-Lah5SRBd:text("${label}"))`);
  const exactGeneric = page.locator(`label[class*='checkbox']:has([class*='label']:text-is("${label}"))`);
  const fuzzyGeneric = page.locator(`label[class*='checkbox']:has([class*='label']:text("${label}"))`);
  return exact.or(fuzzy).or(exactGeneric).or(fuzzyGeneric).nth(idx);
}

async function scrollLabelIntoView(page, labelCell, label, occurrence = 1) {
  try {
    await labelCell.scrollIntoViewIfNeeded({ timeout: 6000 });
  } catch (e) {
    throw new Error(`Parameter "${label}" occurrence ${normalizeOccurrence(occurrence)} not found in strategy Inputs. Remove it from params.csv or check the exact label in TradingView.`);
  }
}

async function getInputValueByLabel(page, label, occurrence = 1) {
  try {
    const { labelCell, valueCell } = getStandardValueCell(page, label, occurrence);
    await scrollLabelIntoView(page, labelCell, label, occurrence);
    const input = valueCell.locator('input[data-qa-id="ui-lib-Input-input"]').first();
    if ((await input.count()) === 0) return null;
    return (await input.inputValue()).trim();
  } catch {
    return null;
  }
}

async function findCheckboxControlByLabel(page, label, occurrence = 1) {
  const wanted = String(label || "").replace(/\s+/g, " ").trim().toLowerCase();
  const candidates = page.locator('input[type="checkbox"], [role="checkbox"], [aria-checked]');
  const matches = [];
  for (let i = 0; i < await candidates.count(); i++) {
    const control = candidates.nth(i);
    if (!(await control.isVisible().catch(() => false))) continue;
    const candidateLabel = await control.evaluate((el) => {
      const labelElement = el.closest("label");
      const ids = (el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
      const labelledBy = ids.map((id) => document.getElementById(id)?.innerText || "").join(" ");
      let text = labelElement?.innerText || el.getAttribute("aria-label") || labelledBy || "";
      let parent = el.parentElement;
      while (!text.trim() && parent && parent !== document.body) {
        const value = (parent.innerText || "").trim();
        if (value && value.length <= 120) text = value;
        parent = parent.parentElement;
      }
      return text.replace(/\s+/g, " ").trim().toLowerCase();
    }).catch(() => "");
    if (candidateLabel === wanted || candidateLabel.startsWith(`${wanted} `)) matches.push(control);
  }
  return matches[normalizeOccurrence(occurrence) - 1] || null;
}

async function getCheckboxValueByLabel(page, label, occurrence = 1) {
  try {
    const generic = await findCheckboxControlByLabel(page, label, occurrence);
    if (generic) {
      const checked = await generic.evaluate((el) => el.getAttribute("aria-checked") ?? String(Boolean(el.checked)));
      return normalizeBool(checked) ? "true" : "false";
    }
    const embeddedRow = getEmbeddedCheckboxRow(page, label, occurrence);
    if ((await embeddedRow.count()) > 0) {
      const checked = await embeddedRow.locator('input[type="checkbox"]').first().getAttribute("aria-checked");
      return normalizeBool(checked) ? "true" : "false";
    }
    const { labelCell, valueCell } = getStandardValueCell(page, label, occurrence);
    await scrollLabelIntoView(page, labelCell, label, occurrence);
    const checkbox = valueCell.locator('[aria-checked], input[type="checkbox"], [role="checkbox"]').first();
    if ((await checkbox.count()) === 0) return null;
    const checked = await checkbox.getAttribute("aria-checked");
    return normalizeBool(checked) ? "true" : "false";
  } catch {
    return null;
  }
}

async function getSelectValueByLabel(page, label, occurrence = 1) {
  try {
    const { labelCell, valueCell } = getStandardValueCell(page, label, occurrence);
    await scrollLabelIntoView(page, labelCell, label, occurrence);
    const trigger = valueCell.locator('[role="button"], [aria-haspopup="listbox"], button').first();
    const swatch=valueCell.locator('[data-name="color-select"] [style*="background-color"]').first();
    if(await swatch.count())return swatch.evaluate(el=>el.style.backgroundColor);
    if ((await trigger.count()) === 0) return null;
    const text = await trigger.innerText();
    return normalizeSettingText(text);
  } catch {
    return null;
  }
}

async function readCurrentSettings(page, paramDefs) {
  const current = {};
  for (const def of paramDefs) {
    if (!def.label) continue;
    let value = null;
    if (def.type === "numeric") {
      value = await getInputValueByLabel(page, def.label, def.occurrence);
    } else if (def.type === "text") {
      value = await getInputValueByLabel(page, def.label, def.occurrence);
    } else if (def.type === "checkbox") {
      value = await getCheckboxValueByLabel(page, def.label, def.occurrence);
    } else if (def.type === "select") {
      value = await getSelectValueByLabel(page, def.label, def.occurrence);
    }
    if (value != null && value !== "") {
      current[def.parameter] = value;
    }
    await sleep(50);
  }
  return current;
}

async function setInputByLabel(page, label, value, occurrence = 1) {
  debugLog(`Trying to set input: "${label}" = ${value}`);

  const { labelCell, valueCell } = getStandardValueCell(page, label, occurrence);
  await scrollLabelIntoView(page, labelCell, label, occurrence);
  await labelCell.waitFor({ state: "visible", timeout: 10000 });

  const input = valueCell.locator('input[data-qa-id="ui-lib-Input-input"]').first();
  const count = await input.count();

  if (count === 0) {
    throw new Error(`No numeric input found for label: ${label}`);
  }

  await input.click();
  await sleep(100);
  // fill() replaces the entire value on all platforms.
  await sleep(50);
  await input.fill(String(value));
  await sleep(100);

  const finalValue = await input.inputValue();
  debugLog(`Final input value for "${label}": ${finalValue}`);
}

async function setCheckboxByLabel(page, label, value, occurrence = 1) {
  debugLog(`Trying to set checkbox: "${label}" = ${value}`);

  const shouldCheck = normalizeBool(value);
  const generic = await findCheckboxControlByLabel(page, label, occurrence);
  if (generic) {
    const checked = await generic.evaluate((el) => el.getAttribute("aria-checked") ?? String(Boolean(el.checked)));
    if (normalizeBool(checked) !== shouldCheck) {
      await generic.click();
      await sleep(150);
    }
    return;
  }

  const embeddedRow = getEmbeddedCheckboxRow(page, label, occurrence);
  if (await embeddedRow.count() > 0) {
    const embeddedInput = embeddedRow.locator('input[type="checkbox"]').first();
    const checked = normalizeBool(await embeddedInput.getAttribute("aria-checked"));

    if (checked !== shouldCheck) {
      await embeddedRow.click();
      await sleep(150);
    }
    return;
  }

  const { labelCell, valueCell } = getStandardValueCell(page, label, occurrence);
  await scrollLabelIntoView(page, labelCell, label, occurrence);
  await labelCell.waitFor({ state: "visible", timeout: 10000 });

  const checkbox = valueCell.locator('[aria-checked], input[type="checkbox"], [role="checkbox"]').first();
  const checked = normalizeBool(await checkbox.getAttribute("aria-checked"));

  if (checked !== shouldCheck) {
    await valueCell.click();
    await sleep(150);
  }
}

async function setSelectByLabel(page, label, value, occurrence = 1) {
  debugLog(`Trying to set select: "${label}" = ${value}`);

  const { labelCell, valueCell } = getStandardValueCell(page, label, occurrence);
  await scrollLabelIntoView(page, labelCell, label, occurrence);
  await labelCell.waitFor({ state: "visible", timeout: 10000 });

  const trigger = valueCell.locator('[role="button"], [aria-haspopup="listbox"], button').first();

  const color=valueCell.locator('[data-name="color-select"]').first();
  if(await color.count()){
    if(await getSelectValueByLabel(page,label,occurrence)===value)return;
    await color.click();const palette=page.locator('[data-role="swatch"]:visible');
    const index=await palette.evaluateAll((es,v)=>es.findIndex(e=>e.style.color===v),value);
    if(index<0)throw Error("Color unavailable: "+value);
    await palette.nth(index).click();await closeDropdown(page);return;
  }
  if (await trigger.count() === 0) {
    throw new Error(`No select trigger found for label: ${label}`);
  }

  await trigger.click();
  await sleep(300);

  await page.getByText(String(value), { exact: true }).last().click();
  await sleep(300);

  try {
    await closeDropdown(page);
  } catch {}
}

async function readParamValueByType(page, def) {
  if (def.type === "numeric" || def.type === "text") {
    return getInputValueByLabel(page, def.label, def.occurrence);
  }
  if (def.type === "checkbox") {
    return getCheckboxValueByLabel(page, def.label, def.occurrence);
  }
  if (def.type === "select") {
    return getSelectValueByLabel(page, def.label, def.occurrence);
  }
  return null;
}

async function applySingleParamValue(page, def) {
  if (def.type === "numeric" || def.type === "text") {
    await setInputByLabel(page, def.label, def.expected, def.occurrence);
    return;
  }
  if (def.type === "checkbox") {
    await setCheckboxByLabel(page, def.label, def.expected, def.occurrence);
    return;
  }
  if (def.type === "select") {
    await setSelectByLabel(page, def.label, def.expected, def.occurrence);
  }
}

async function verifyAppliedSettings(page, expectedParams, template=[]) {
  if (!expectedParams.length) return;
  const maxPasses = 2;

  for (let pass = 1; pass <= maxPasses; pass++) {
    await openStrategyInputs(page);
    const mismatches = [];
    for (const def of expectedParams) {
      const actual = await readParamValueByType(page, def);
      if (!settingValuesMatch(def.type, def.expected, actual)) {
        mismatches.push({ ...def, actual });
      }
    }

    if (mismatches.length === 0) {
      const observed=await readCurrentSettings(page,template);
      debugLog(`Settings verification passed (${expectedParams.length} fields)`);
      await page.locator(SELECTORS.okButton).click();
      await sleep(800);
      await updateReportIfNeeded(page);
      await sleep(1500);
      return observed;
    }

    debugLog(
      `Settings verification pass ${pass}/${maxPasses} mismatches:`,
      mismatches.map((m) => ({
        parameter: m.parameter,
        expected: m.expected,
        actual: m.actual,
      }))
    );

    for (const mismatch of mismatches) {
      await applySingleParamValue(page, mismatch);
      await sleep(120);
    }

    await page.locator(SELECTORS.okButton).click();
    await sleep(1000);
    await updateReportIfNeeded(page);
    await sleep(2200);

    if (pass === maxPasses) {
      const summary = mismatches
        .slice(0, 5)
        .map((m) => `${m.parameter}: expected "${m.expected}" got "${m.actual}"`)
        .join("; ");
      throw new Error(`Settings did not settle after apply/verify: ${summary}`);
    }
  }
}

async function applyCombo(page, combo, currentState, fullDefaults, previousCombo = null, fullTemplate = null) {
  debugLog("Applying parameter combination");
  await openStrategyInputs(page);
  const runtimeVals = {};
  const expectedParams = [];
  const templateRows = fullTemplate || await readFullTemplate();
  const groupedParameters = new Set();
  const allValues = { ...fullDefaults, ...Object.fromEntries(Object.entries(combo).map(([name, item]) => [name, item.value])) };

  // Apply a toggle's dependent value while the field is enabled, then restore
  // the requested toggle state. This keeps hidden values exact across trials.
  const dependencyParents = [...new Set(templateRows.filter((row) => row.dependsOn).map((row) => row.dependsOn))];
  for (const parentName of dependencyParents) {
    const parent = templateRows.find((row) => row.parameter === parentName);
    const children = templateRows.filter((row) => row.dependsOn === parentName);
    if (!parent || parent.type !== "checkbox") continue;
    const parentValue = String(allValues[parentName] ?? parent.defaultValue).toLowerCase();
    await setCheckboxByLabel(page, parent.label, "true", parent.occurrence);
    expectedParams.push({ parameter: parentName, label: parent.label, type: "checkbox", occurrence: parent.occurrence, expected: parentValue });
    groupedParameters.add(parentName);
    for (const child of children) {
      const value = allValues[child.parameter];
      if (value === undefined || value === "") continue;
      if (child.type === "select") await setSelectByLabel(page, child.label, value, child.occurrence);
      else await setInputByLabel(page, child.label, value, child.occurrence);
      expectedParams.push({ parameter: child.parameter, label: child.label, type: child.type, occurrence: child.occurrence, expected: String(value) });
      groupedParameters.add(child.parameter);
    }
    if (parentValue !== "true") await setCheckboxByLabel(page, parent.label, parentValue, parent.occurrence);
    runtimeVals[parentName] = parentValue;
    for (const child of children) runtimeVals[child.parameter] = allValues[child.parameter];
  }

  for (const [paramName, param] of Object.entries(combo)) {
    if (groupedParameters.has(paramName)) continue;
    const cond = CONDITIONS[paramName];
    if (cond) {
      const depRaw = resolveDepValue(cond.dependsOn, runtimeVals, currentState, fullDefaults);
      const depVal = depRaw !== undefined ? String(depRaw).trim().toLowerCase() : undefined;
      const reqVal = String(cond.requiredValue).trim().toLowerCase();
      if (depVal !== reqVal) {
        debugLog(`Skipping "${paramName}" — "${cond.dependsOn}" is "${depVal}", needs "${reqVal}"`);
        continue;
      }
    }

    expectedParams.push({
      parameter: paramName,
      label: param.label,
      type: param.type,
      occurrence: param.occurrence,
      expected: String(param.value),
    });

    const prevVal = previousCombo?.[paramName]?.value;
    if (prevVal !== undefined && String(prevVal) === String(param.value)) {
      debugLog(`Skipping "${paramName}" — unchanged from previous run (${param.value})`);
      runtimeVals[paramName] = param.value;
      continue;
    }

    debugLog(`Applying ${paramName}:`, param);

    if (param.type === "numeric") {
      await setInputByLabel(page, param.label, param.value, param.occurrence);
    } else if (param.type === "text") {
      await setInputByLabel(page, param.label, param.value, param.occurrence);
    } else if (param.type === "checkbox") {
      await setCheckboxByLabel(page, param.label, param.value, param.occurrence);
    } else if (param.type === "select") {
      await setSelectByLabel(page, param.label, param.value, param.occurrence);
    }

    runtimeVals[paramName] = param.value;
    await sleep(150);
  }

  debugLog("Clicking OK button");
  await page.locator(SELECTORS.okButton).click();
  await sleep(1000);
  await updateReportIfNeeded(page);
  await sleep(1500);
  return verifyAppliedSettings(page, expectedParams,templateRows);
}

async function readKeyStatsMetrics(page) {
  const extractFromFrame = async (frame) =>
    frame.evaluate(() => {
      const clean = (s) =>
        String(s || "")
          .replace(/\u00a0/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      const normalizeMinus = (s) => String(s || "").replace(/[−–—]/g, "-");
      const numberMatches = (txt) =>
        normalizeMinus(txt).replace(/(\d)[\s\u00a0\u202f](?=\d{3}(?:\D|$))/g, "$1").match(/[-+]?\d[\d,]*(?:\.\d+)?/g) || [];
      const firstNumber = (txt) => {
        const nums = numberMatches(txt);
        return nums.length > 0 ? nums[0] : null;
      };

      const cardNodes = Array.from(
        document.querySelectorAll("div.containerCell-tT6DSV6p, div.containerCell-zres18Ue, div[class*='containerCell-']")
      );

      const cards = cardNodes
        .filter(card => card.getClientRects().length > 0)
        .map((card) => {
          const titleEl =
            card.querySelector(".title-zDosnhC8") ||
            card.querySelector("[class*='title-']") ||
            card.querySelector("div, span");
          return {
            title: clean(titleEl?.textContent || ""),
            text: clean(card.textContent || ""),
          };
        })
        .filter((c) => c.title && c.text);

      // Resolve exact visible metric labels as well as legacy CSS cards.
      const labels = ["total pnl", "total p&l", "net profit", "max drawdown", "max equity drawdown", "profit factor", "profitable trades", "winning trades", "percent profitable"];
      for (const node of document.querySelectorAll("div, span")) {
        const title = clean(node.textContent);
        if (!labels.includes(title.toLowerCase()) || !node.getClientRects().length) continue;
        let parent = node.parentElement;
        for (let depth = 0; parent && depth < 3; depth++, parent = parent.parentElement) {
          const text = clean(parent.textContent);
          const otherLabels = labels.filter(label => label !== title.toLowerCase() && text.toLowerCase().includes(label));
          if (otherLabels.length) break;
          if (/\d/.test(text) && text.length < 180) { cards.push({title, text}); break; }
        }
      }
      const findCard = (aliases) => {
        const lows = aliases.map((a) => a.toLowerCase());
        return cards.find((c) =>
          lows.some((a) => c.title.toLowerCase() === a || c.title.toLowerCase().includes(a))
        ) || null;
      };

      const netCard = findCard(["total pnl", "total p&l", "net profit"]);
      const ddCard = findCard(["max drawdown", "max equity drawdown", "drawdown"]);
      const pfCard = findCard(["profit factor", "pf"]);
      const profCard = findCard(["profitable trades", "winning trades", "percent profitable"]);

      const hasKeyStats = Boolean(netCard && ddCard && pfCard && profCard);
      if (!hasKeyStats) {
        return {
          hasKeyStats: false,
          netProfit: null,
          maxDrawdown: null,
          profitFactor: null,
          profitableTrades: null,
          totalTrades: null,
          winRate: null,
        };
      }

      const fraction = String(profCard.text).match(/(\d+)\s*\/\s*(\d+)/);
      const percent = String(profCard.text).match(/(\d+(?:\.\d+)?)\s*%/);
      let profitableTrades = null;
      let totalTrades = null;
      let winRate = null;

      if (percent) {
        winRate = percent[1];
      }

      if (fraction) {
        profitableTrades = fraction[1];
        totalTrades = fraction[2];
      }

      return {
        hasKeyStats: true,
        netProfit: firstNumber(netCard.text),
        maxDrawdown: firstNumber(ddCard.text),
        profitFactor: firstNumber(pfCard.text),
        profitableTrades,
        totalTrades,
        winRate,
      };
    });

  const score = (m) =>
    [m.netProfit, m.maxDrawdown, m.profitFactor, m.profitableTrades, m.totalTrades, m.winRate]
      .filter((v) => v != null && String(v).trim() !== "").length;

  let best = {
    hasKeyStats: false,
    netProfit: null,
    maxDrawdown: null,
    profitFactor: null,
    profitableTrades: null,
    totalTrades: null,
    winRate: null,
  };

  for (const frame of page.frames()) {
    try {
      const metrics = await extractFromFrame(frame);
      if (score(metrics) > score(best)) best = metrics;
    } catch (_) {
      continue;
    }
  }

  return best;
}

async function getMetricValue(page, title) {
  const aliases = Array.isArray(title) ? title.filter(Boolean) : [title];
  const primary = aliases[0];
  debugLog(`Reading metric: ${primary}`);
  const quotedTextSelectors = aliases.map((t) => `text="${t}"`);
  const normalizeMetricValue = (raw) => {
    const s = String(raw ?? "").replace(/\s+/g, " ").trim();
    if (!s) return "";
    // Reject page/section dumps; metric values should be short tokens.
    if (s.length > 80) return "";
    return s;
  };

  try {
    let card = page.locator(".containerCell-zres18Ue").filter({
      has: page.locator(`.title-nEWm7_ye:text-is("${primary}")`)
    }).first();
    if ((await card.count()) === 0) {
      card = page.locator(".containerCell-zres18Ue, .containerCell-tT6DSV6p").filter({
        has: page.locator(quotedTextSelectors.join(", "))
      }).first();
    }
    await card.waitFor({ state: "visible", timeout: 5000 });
    const value = await card
      .locator(".value-DiHajR6I, [class*='value'], [class*='price'], [class*='stat']")
      .first()
      .innerText();
    const trimmed = normalizeMetricValue(value);
    if (!trimmed) throw new Error(`Metric "${primary}" candidate was invalid/too long`);
    debugLog(`Metric ${primary} = ${trimmed}`);
    return trimmed;
  } catch (_) {
    const fallbackValue = await page.evaluate((metricTitles) => {
      const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
      const normalizedTitles = metricTitles.map((t) => clean(t).toLowerCase());
      const matchesTitle = (text) => {
        const t = clean(text).toLowerCase();
        return normalizedTitles.some((title) => t === title || t.includes(title));
      };
      const isLikelyValue = (s) => /[-+]?\d/.test(s) && !matchesTitle(s);
      const scoreCandidate = (s) => {
        const t = clean(s);
        const digits = (t.match(/\d/g) || []).length;
        let score = 0;
        if (/[,$]/.test(t)) score += 4;
        if (/\d+\.\d+/.test(t)) score += 3;
        if (/%/.test(t)) score += 2;
        if (/\d+\s*\/\s*\d+/.test(t)) score += 3;
        if (digits >= 3) score += 3;
        if (digits >= 1) score += 1;
        if (/^[-+]?\d$/.test(t)) score -= 8; // avoid selecting useless "1"
        return score;
      };
      const all = Array.from(document.querySelectorAll("div, span, td, th"));
      const titleNodes = all.filter((el) => matchesTitle(el.textContent));

      for (const node of titleNodes) {
        let container = node;
        for (let i = 0; i < 6 && container; i++) {
          const texts = Array.from(container.querySelectorAll("div, span, td"))
            .map((el) => clean(el.textContent))
            .filter(Boolean);
          const candidate = texts
            .filter((t) => isLikelyValue(t))
            .sort((a, b) => scoreCandidate(b) - scoreCandidate(a))[0];
          if (candidate) return candidate;
          container = container.parentElement;
        }
      }
      return null;
    }, aliases);

    if (!fallbackValue) {
      throw new Error(`Metric "${primary}" not found in Performance Summary`);
    }

    const trimmed = normalizeMetricValue(fallbackValue);
    if (!trimmed) {
      throw new Error(`Metric "${primary}" resolved to invalid/too-long text`);
    }
    debugLog(`Metric ${primary} (fallback) = ${trimmed}`);
    return trimmed;
  }
}

async function readPerformanceSummary(page) {
  debugLog("Reading performance summary from page");
  if (await page.locator(metricsTab).count()) await selectReportTab(page, metricsTab);

  const waitForKeyStats = async (timeoutMs) => {
    const keyStatsLocators = [
      "text=Key stats",
      "text=Profit factor",
      ".overviewTitle-D7wgyEvf",
      ".items-VfuW0jXu",
    ];
    for (const sel of keyStatsLocators) {
      try {
        await page.locator(sel).first().waitFor({ state: "visible", timeout: timeoutMs });
        return true;
      } catch (_) {
        continue;
      }
    }
    return false;
  };

  let ready = await waitForKeyStats(8000);
  if (!ready) {
    // Re-focus strategy report tab in case panel focus drifted.
    await clickFirstVisible(page, [
      'div[class*="tab"]:has-text("Strategy")',
      'button:has-text("Strategy")',
      'div[role="tab"]:has-text("Strategy")',
    ], "strategy report tab");
    await sleep(1000);
    ready = await waitForKeyStats(8000);
  }
  if (!ready) {
    throw new Error("Performance Summary panel not detected");
  }
  await sleep(800);

  let keyStats = await readKeyStatsMetrics(page);
  const filled = (m) =>
    [m.netProfit, m.maxDrawdown, m.profitFactor, m.profitableTrades, m.totalTrades, m.winRate]
      .filter((v) => v != null && String(v).trim() !== "").length;
  if (filled(keyStats) < 4) {
    await sleep(1500);
    keyStats = await readKeyStatsMetrics(page);
  }
  debugLog("Key stats read:", keyStats);

  if (filled(keyStats) < 4) {
    throw new Error("Key stats metrics not available in current report view");
  }

  let stable = false;
  let previousSig = keyStatsSignature(keyStats);
  for (let i = 0; i < 4; i++) {
    await sleep(900);
    const next = await readKeyStatsMetrics(page);
    if (filled(next) < 4) continue;
    const nextSig = keyStatsSignature(next);
    if (nextSig === previousSig) {
      keyStats = next;
      stable = true;
      break;
    }
    keyStats = next;
    previousSig = nextSig;
  }
  if (!stable) {
    throw new Error("Report metrics did not stabilize before capture");
  }

  const metrics = {
    netProfit: String(keyStats.netProfit).replace(/^\+/, ""),
    maxDrawdown: String(keyStats.maxDrawdown),
    totalTrades: String(keyStats.totalTrades),
    profitableTrades: String(keyStats.profitableTrades),
    winRate: String(
      keyStats.winRate ??
      (
        Number(keyStats.totalTrades) > 0
          ? ((Number(keyStats.profitableTrades) / Number(keyStats.totalTrades)) * 100).toFixed(2)
          : ""
      )
    ),
    profitFactor: keyStats.profitFactor==null ? null : String(keyStats.profitFactor),
  };

  const strictParse = (value) => {
    const m = String(value ?? "")
      .replace(/[−–—]/g, "-")
      .replace(/,/g, "")
      .match(/-?\d+(\.\d+)?/);
    return m ? Number(m[0]) : NaN;
  };

  const net = strictParse(metrics.netProfit);
  const dd = strictParse(metrics.maxDrawdown);
  const total = strictParse(metrics.totalTrades);
  const profitable = strictParse(metrics.profitableTrades);
  const winRate = strictParse(metrics.winRate);
  const pf = strictParse(metrics.profitFactor);


  const impossibleCounts =
    Number.isFinite(total) && Number.isFinite(profitable) && profitable > total;
  const invalidPF = Number.isFinite(pf) && (pf < 0);
  const invalidWinRate = Number.isFinite(winRate) && (winRate < 0 || winRate > 100);

  const invalidNumbers = ![net,dd,total,profitable,winRate].every(Number.isFinite) || (!Number.isFinite(pf) && !(metrics.profitFactor===null && total>0 && profitable===total));
  const invalidCounts = !Number.isInteger(total) || !Number.isInteger(profitable) || total < 0 || profitable < 0;
  if (invalidNumbers || invalidCounts || impossibleCounts || invalidPF || invalidWinRate) {
    throw new Error(
      `Parsed metrics look invalid: ${JSON.stringify(metrics)}`
    );
  }

  return metrics;
}

function appendResult(combo, metrics, paramRows) {
  const score = computeRunScore(metrics);

  const row = [
    ...paramRows.map((p) => csvEscape(combo[p.parameter]?.value ?? "")),
    parseMetricNumber(metrics.netProfit),
    parseMetricNumber(metrics.maxDrawdown),
    parseMetricNumber(metrics.totalTrades),
    parseMetricNumber(metrics.profitableTrades),
    ...(INCLUDE_WIN_RATE_COLUMN ? [parseMetricNumber(metrics.winRate)] : []),
    metrics.profitFactor===null?"":parseMetricNumber(metrics.profitFactor),
    score?.toFixed(2)??"",
  ];

  fs.appendFileSync(RESULTS_FILE, row.join(",") + "\n",{flush:true});
  debugLog("Appended result row to results file");
}

async function saveFailureArtifacts(page, runId) {
  try {
    const shotPath = `${FAILURE_PREFIX}-${runId}.png`;
    await page.screenshot({ path: shotPath, fullPage: true });
    debugLog(`Saved failure screenshot: ${shotPath}`);
  } catch (e) {
    console.error("Could not save screenshot:", e.message);
  }
}

function reportProgress(progress) {
  if(RUN_ID){const file=require("path").join(require("path").dirname(CONFIG_FILE),"progress.json");
    fs.writeFileSync(file+".tmp",JSON.stringify({runId:RUN_ID,at:new Date().toISOString(),...progress},null,2));fs.renameSync(file+".tmp",file)}
  if(process.connected && process.send)process.send({type:"progress",...progress});
}
async function main() {
  debugLog("Starting runner");
  const applyFile=getArgValue("--apply-trial");
  if(applyFile){
    const p=JSON.parse(fs.readFileSync(applyFile)), browser=await chromium.launch({headless:false});
    try {
      const page=await browser.newPage({storageState:AUTH_FILE});
      await page.goto(p.chart);await sleep(3000);
      const rows=p.parameters.filter(row=>row.value!=="");
      const combo=Object.fromEntries(rows.map(row=>[row.id,{...row,parameter:row.id}]));
      await applyCombo(page,combo,{},Object.fromEntries(rows.map(r=>[r.id,r.value])),null,rows);
      console.log("Settings applied. Use TradingView’s Copy command on this strategy, then paste it on the destination chart.");
      await page.waitForEvent("close",{timeout:0});
    }finally{await browser.close()}
    return;
  }

  const fullTemplate = await readFullTemplate();
  const extractedConditions = Object.fromEntries(fullTemplate
    .filter((row) => row.parameter && row.dependsOn)
    .map((row) => [row.parameter, { dependsOn: row.dependsOn, requiredValue: row.requiredValue || "true" }]));
  CONDITIONS = { ...CONDITIONS, ...extractedConditions };
  const paramRows = requireOptimizationRows(await readParamRanges());
  const sweptNames = new Set(paramRows.map((p) => p.parameter));
  const staticParams = await readStaticParams(sweptNames);
  const staticParamDefs = await readStaticParamDefs(sweptNames);

  const ordered = prepareRanges(paramRows);
  requireOptimizationRows(ordered);
  const defaults = getDefaults(paramRows);
  const fullDefaults = {};
  for (const row of fullTemplate) {
    const p = paramRows.find((r) => r.parameter === row.parameter);
    fullDefaults[row.parameter] = hasValue(p?.defaultValue) ? p.defaultValue : row.defaultValue;
  }

  let startIndex = 0;

  if (RESUME_FILE) {
    if (!fs.existsSync(RESUME_FILE)) {
      console.error(`Resume file not found: ${RESUME_FILE}`);
      process.exit(1);
    }
    RESULTS_FILE = RESUME_FILE;
    const resume = await readResumeResults(RESUME_FILE, paramRows);
    INCLUDE_WIN_RATE_COLUMN = resume.hasWinRate;
    startIndex = resume.combos.length;
    console.log(`Resuming from run ${startIndex + 1} (${startIndex} already completed in ${RESUME_FILE})`);
    if (!INCLUDE_WIN_RATE_COLUMN) {
      console.log("Resumed file uses legacy columns (no winRate); continuing in legacy format.");
    }
  } else {
    INCLUDE_WIN_RATE_COLUMN = true;
    ensureResultsHeader(paramRows, staticParams);
  }

  reportProgress({phase: "Opening your chart", completed: 0, total: 0});
  debugLog("Launching browser. Headless = false");
  const browser = await chromium.launch({ headless: false });

  const hasAuth = fs.existsSync(AUTH_FILE);
  if (hasAuth) {
    debugLog(`Creating browser context with auth file: ${AUTH_FILE}`);
  } else {
    console.log(`No ${AUTH_FILE} found. Running without saved session (you may need to log in in the browser).`);
    console.log(`To save a session for next time, run: node save-session.js`);
  }
  const context = await browser.newContext({
    ...(hasAuth && { storageState: AUTH_FILE }),
    acceptDownloads: true,
  });

  const page = await context.newPage();

  debugLog(`Navigating to chart: ${CHART_URL}`);
  await page.goto(CHART_URL, { waitUntil: "domcontentloaded" });
  await sleep(3000);
  if(config.interval && config.interval!=="current"){
    const interval=config.interval.toUpperCase();
    const button=page.locator('button[role="radio"][data-value="'+interval+'"]:visible').first();
    await button.click({timeout:6000});
    await page.waitForFunction(v=>Array.from(document.querySelectorAll('button[role="radio"][aria-checked="true"]')).some(b=>b.dataset.value===v && b.getBoundingClientRect().width),interval);
  }
  if(!await page.locator('[data-qa-id="date-range-menu"]:visible').count()) {
    await clickFirstVisible(page,[SELECTORS.strategyButton,'[data-name="backtesting"][data-active="false"]'],"strategy report");
    // Opening Strategy Tester replaces the chart toolbar with the report toolbar.
    // TradingView renders that toolbar asynchronously, so wait for its testing-period
    // control before attempting to open the menu.
    await page.locator(SELECTORS.chartRangeButton).first().waitFor({state:"visible",timeout:20000});
  }
  await setChartToLast30Days(page);
  await sleep(3000);
  await updateReportIfNeeded(page);

  reportProgress({phase: "Applying chart settings"});
  await applyStaticParams(page, staticParamDefs);

  debugLog("Reading current strategy settings from chart (for swept params only)...");
  await openStrategyInputs(page);
  const currentState = await readCurrentSettings(page, paramRows);
  debugLog("Current settings (enable/disable state):", Object.keys(currentState).length, "params read");
  reportProgress({phase: "Finalizing chart settings"});
  debugLog("Closing strategy inputs after reading current settings");
  await page.locator(SELECTORS.okButton).first().click({timeout: 20000});
  await sleep(500);

  reportProgress({phase: "Counting parameter combinations"});
  debugLog("Counting valid parameter combinations");
  const countStartedAt = Date.now();
  const totalCount = countFilteredCombos(ordered, defaults, currentState, fullDefaults);
  debugLog(`Combination count completed in ${formatDuration((Date.now() - countStartedAt) / 1000)}`);
  console.log(`Total unique combinations (based on current chart settings): ${totalCount.toLocaleString()}`);

  if (totalCount === 1) console.log("Only one combination configured. Choose Range or List with multiple values to run more trials; the browser closes when the run completes.");
  let comboCount = totalCount;
  if (SAMPLE_SIZE && SAMPLE_SIZE < totalCount) {
    comboCount = SAMPLE_SIZE;
    console.log(`Sample mode: running ${comboCount} adaptive trials`);
  }
  if (ADAPTIVE_MODE) {
    console.log("Adaptive mode enabled: favoring settings that produce better score over time");
  }

  const remaining = comboCount - startIndex;
  if (remaining <= 0) {
    console.log("All combinations already completed. Nothing to do.");
    try { await browser.close(); } catch (_) {}
    return;
  }

  const estSeconds = remaining * 8;
  console.log(`Runs remaining: ${remaining} | Estimated time: ~${formatDuration(estSeconds)}`);
  console.log(`\nStarting ${remaining} runs...\n`);

  reportProgress({phase: "Preparing trials", total: comboCount, completed: startIndex, failed: 0});
  const runStart = Date.now();
  let successCount = 0;
  let failCount = 0;
  if (WIPE_MEMORY) {
    const fresh = createEmptyLearningState();
    saveLearningState(LEARNING_STATE_FILE, fresh, new Set(), null, ordered);
    console.log(`Memory wiped: ${LEARNING_STATE_FILE}`);
  }
  // Start from an empty chart state; persisted settings may no longer match the browser.
  const persisted = RESUME_FILE ? loadLearningState(LEARNING_STATE_FILE) : createEmptyLearningState();
  const learningState = {
    runCount: persisted.runCount,
    bestScore: persisted.bestScore,
    bestCombo: persisted.bestCombo,
    valueStats: persisted.valueStats,
  };
  const seenComboKeys = new Set();
  if (RESUME_FILE) {
    const resume = await readResumeResults(RESUME_FILE, paramRows);
    for (const combo of resume.combos) seenComboKeys.add(buildComboKey(ordered, combo));
  }
  let lastAppliedCombo = null;

  const bestScoreText = Number.isFinite(learningState.bestScore) ? learningState.bestScore.toFixed(2) : "N/A";
  console.log(`Learning state: ${seenComboKeys.size} seen combos, best score ${bestScoreText}`);

  const exhaustive = generateFilteredCombos(ordered, defaults, currentState, fullDefaults);
  const nextExhaustive = () => {
    return nextUnseenCombo(exhaustive, ordered, seenComboKeys);
  };
  for (let i = startIndex; i < comboCount; i++) {
    const runId = i + 1;
    const runNum = i - startIndex + 1;
    const combo = ADAPTIVE_MODE
      ? buildUniqueAdaptiveCombo(ordered, defaults, currentState, fullDefaults, learningState, seenComboKeys)
      : nextExhaustive();
    if (!combo) break;

    let committed=false;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        if (attempt === 1) {
          console.log(`Run ${runId}/${comboCount} (${runNum}/${remaining})`);
        } else {
          console.log(`Run ${runId}/${comboCount} (retry)`);
        }
        debugLog("Current combo:", combo);

        reportProgress({phase: "Testing trial " + runId + " of " + comboCount, trial: runId});
        const observed=await applyCombo(page, combo, currentState, fullDefaults, lastAppliedCombo, fullTemplate);

        const metrics = await readPerformanceSummary(page);
        if (RUN_ID) {
          const parameters=fullTemplate.map(r=>{
            const value=String(observed?.[r.parameter] ?? "");
            return {...r,id:r.parameter,value,verified:Object.hasOwn(observed||{},r.parameter),search:{enabled:!!combo[r.parameter],mode:"single",single:value,list:value,start:value,end:value,step:"1",selectedOptions:[value]}};
          });
          const preset={schemaVersion:1,name:RUN_ID+" trial "+(startIndex+successCount+1),createdAt:new Date().toISOString(),chart:CHART_URL,
            symbol:await page.locator('#header-toolbar-symbol-search:visible').first().innerText({timeout:2000}).catch(()=>null),
            timeframe:await page.locator('button[role="radio"][aria-checked="true"][data-value]:visible').first().getAttribute("aria-label").catch(()=>null),
            strategy:await page.locator('[data-qa-id="tab-menu-trigger"]:visible').first().evaluate(el=>el.parentElement.parentElement.innerText.trim()).catch(()=>null),
            dateRange:await page.locator('[data-qa-id="date-range-menu"]:visible').first().innerText({timeout:3000}),
            conditions:{intervals:[config.interval||"current"],periods:[config.period||"30"]},parameters};
          const warnings=await captureTrial(page,require("path").dirname(CONFIG_FILE),startIndex+successCount+1,preset,metrics);
          warnings.forEach(w=>console.warn("[WARN] "+w));
        }
        appendResult(combo, metrics, paramRows);
        committed=true;
        seenComboKeys.add(buildComboKey(ordered, combo));
        const score = computeRunScore(metrics);
        if(score!==null)updateLearningState(learningState, combo, score);
        lastAppliedCombo = combo;
        saveLearningState(LEARNING_STATE_FILE, learningState, seenComboKeys, lastAppliedCombo, ordered);

        successCount++;
        reportProgress({phase: "Trial captured", completed: startIndex + successCount + failCount, total: comboCount, succeeded: successCount, failed: failCount});
        console.log(`  [SCORE] ${score?.toFixed(2) ?? "Unavailable (undefined profit factor)"} | Best ${learningState.bestScore?.toFixed(2) ?? "—"}`);

        const elapsed = (Date.now() - runStart) / 1000;
        const rate = runNum / elapsed;
        const left = Math.max(0, (remaining - runNum) / rate);
        console.log(`  [OK] ${formatDuration(elapsed)} elapsed | ETA ${formatDuration(left)}`);

        await sleep(500);
        break;
      } catch (err) {
        if(committed)throw err;
        if (isClosedError(err)) {
          console.error("\nBrowser or tab was closed. Results so far are in: " + RESULTS_FILE);
          console.error(`Resume later with: node runner.js --resume ${RESULTS_FILE}`);
          try { await browser.close(); } catch (_) {}
          process.exit(1);
        }

        if (attempt === 1) {
          console.warn(`  [RETRY] Attempt 1 failed: ${err.message}`);
          debugLog(err.stack);
          await sleep(2000);
          continue;
        }

        console.error(`  [FAIL] Run ${runId} failed after retry: ${err.message}`);
        debugLog(err.stack);
        if(RUN_ID)fs.appendFileSync(require("path").join(require("path").dirname(CONFIG_FILE),"failures.jsonl"),JSON.stringify({at:new Date().toISOString(),combo})+"\n");
        failCount++;
        reportProgress({phase: "Trial failed — see activity", completed: startIndex + successCount + failCount, total: comboCount, succeeded: successCount, failed: failCount});
        try {
          if (!page.isClosed()) await saveFailureArtifacts(page, runId);
        } catch (_) {}
      }
    }
  }

  reportProgress({phase: failCount ? "Finished with errors" : "Complete", completed: startIndex + successCount + failCount, total: comboCount, succeeded: successCount, failed: failCount});
  if (failCount) process.exitCode = 1;
  console.log(`\nFinished. ${successCount} succeeded, ${failCount} failed.`);
  console.log(`Results saved to: ${RESULTS_FILE}`);
  console.log("Run complete. Closing the automation browser.");
  saveLearningState(LEARNING_STATE_FILE, learningState, seenComboKeys, lastAppliedCombo, ordered);

  try { await browser.close(); } catch (_) {}
  debugLog("Runner finished");
}

if (require.main === module) main().catch((err) => {
  console.error("Fatal error:", err.message);
  console.error(err.stack);
  process.exit(1);
});

module.exports = {buildValues,parseMetricNumber,generateFilteredCombos,buildUniqueAdaptiveCombo,buildComboKey,readKeyStatsMetrics,clickFirstVisible,nextUnseenCombo};
