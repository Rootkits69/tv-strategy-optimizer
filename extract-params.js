const fs = require("fs");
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

const config = JSON.parse(fs.readFileSync("config.json", "utf8"));
const CHART_URL = config.chartUrl;
const SKIP_LABELS = config.skipLabels || [];
const SELECTORS = config.selectors || {};
const AUTH_FILE = "auth.json";
const OUTPUT_FILE = "params_template.csv";

const DEBUG = true;

function debugLog(...args) {
  if (DEBUG) console.log("[DEBUG]", ...args);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function labelToParameter(label) {
  return label
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .map((word, idx) =>
      idx === 0
        ? word.charAt(0).toLowerCase() + word.slice(1)
        : word.charAt(0).toUpperCase() + word.slice(1)
    )
    .join("");
}

function makeUniqueParameter(base, counts) {
  counts[base] = (counts[base] || 0) + 1;
  return counts[base] === 1 ? base : `${base}${counts[base]}`;
}

function inferInputType(value) {
  return /^-?\d+(\.\d+)?$/.test(String(value).trim()) ? "numeric" : "text";
}

async function pickLocatorWithMatches(page, selectors) {
  for (const sel of selectors) {
    try {
      const loc = page.locator(sel);
      if ((await loc.count()) > 0) return loc;
    } catch (_) {
      continue;
    }
  }
  return page.locator(selectors[0]);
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

  debugLog("Clicking Settings");
  const contextMenuSelectors = [
    // Stable qa id for the caret next to the strategy name. The title
    // attribute below is stripped by TradingView's tooltip system after first
    // use, so it only works on a fresh page load — keep it as fallback only.
    '[data-qa-id="tab-menu-trigger"]',
    "button[title='Open context menu']",
    "button[title*='context menu']",
  ];
  const settingsSelectors = [
    SELECTORS.settingsMenuItem,
    "text=Settings…",
    "text=Settings",
    "text=Properties…",
    "text=Properties",
    "div[role='menuitem']:has-text('Settings')",
    "div[role='menuitem']:has-text('Properties')",
    "button:has-text('Settings')",
    "button:has-text('Properties')",
    '[aria-label*="Settings"]',
    '[aria-label*="Properties"]',
  ];
  const overflowSelectors = [
    'button[aria-label*="More"]',
    'button[aria-label*="more"]',
    'button[title*="More"]',
    '[data-name*="overflow"]',
    '[data-name*="more"]',
  ];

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
  await sleep(1200);

  debugLog("Clicking Inputs");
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
  await sleep(1500);
}

async function closeDropdown(page) {
  debugLog("Closing dropdown by clicking Inputs tab");
  const sel = SELECTORS.inputsTab || "text=Inputs";
  await page.locator(sel).first().click();
  await sleep(500);
}

async function readSelectOptions(page, trigger) {
  const nativeOptions = await trigger.evaluate((el) =>
    el.tagName === "SELECT" ? [...el.options].map((option) => option.textContent.trim()).filter(Boolean) : []
  ).catch(() => []);
  if (nativeOptions.length) return [...new Set(nativeOptions)];

  // The strategy dialog has its own scroll pane. Scroll first so the menu search
  // is anchored to the trigger's final viewport position.
  await trigger.scrollIntoViewIfNeeded().catch(() => {});
  const anchor = await trigger.boundingBox().catch(() => null);
  await trigger.click();
  await sleep(500);

  const selectors = [
    '[role="option"]', '[role="menuitem"]', '[role="menuitemradio"]',
    '[data-value]', '[data-qa-id*="option"]', '[data-qa-id*="menu-item"]',
  ];
  const values = [];
  for (const selector of selectors) {
    const matches = page.locator(selector);
    const count = await matches.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
      const item = matches.nth(i);
      if (!(await item.isVisible().catch(() => false))) continue;
      const box = await item.boundingBox().catch(() => null);
      if (!anchor || !box) continue;
      const horizontalGap = box.x > anchor.x + anchor.width
        ? box.x - (anchor.x + anchor.width)
        : anchor.x > box.x + box.width ? anchor.x - (box.x + box.width) : 0;
      const verticalGap = box.y > anchor.y + anchor.height
        ? box.y - (anchor.y + anchor.height)
        : anchor.y > box.y + box.height ? anchor.y - (box.y + box.height) : 0;
      // Other TradingView menus stay mounted under the chart. Keep only items
      // in the nearby popup belonging to this settings control.
      if (horizontalGap > 120 || verticalGap > 280) continue;
      const text = (await item.innerText().catch(() => "")).trim();
      if (text && !text.includes("\n")) values.push(text);
    }
  }
  if (values.length) return [...new Set(values)];

  // Do not scrape arbitrary nearby chart text when TradingView omits option
  // semantics (for example, its color picker). That can silently turn report
  // labels into parameter values. Empty is safer than corrupt choices.
  return [];
}

async function getDomPosition(locator) {
  return locator.evaluate((el) => {
    const headings=Array.from(el.closest('[role="dialog"]')?.querySelectorAll('[class*="titleText-"]') || []);
    const group=headings.filter(h=>h.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING).at(-1)?.innerText || "";
    const path = [];
    let flowY = 0;
    for (let current = el; current; current = current.offsetParent) flowY += current.offsetTop || 0;
    while (el?.parentElement) {
      path.unshift(Array.prototype.indexOf.call(el.parentElement.children, el));
      el = el.parentElement;
    }
    return { path, flowY, group };
  }).catch(() => ({ path: [], flowY: 0 }));
}

function compareDomOrder(a = [], b = []) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

async function extractParams(page) {
  debugLog("Extracting parameters");

  const results = [];
  const seenLabels = new Set();
  const occurrenceByLabel = {};
  const parameterCounts = {};

  const labelNodes = await pickLocatorWithMatches(page, [
    "div.cell-RLntasnw.first-RLntasnw div.inner-RLntasnw",
    "div[class*='cell'][class*='first'] div[class*='inner']",
    "div[class*='cell'] div[class*='inner']",
    "div[class*='row'] div[class*='label']",
    "[role='dialog'] div[class*='label']",
  ]);
  const labelCount = await labelNodes.count();

  debugLog(`Found standard label rows: ${labelCount}`);

  for (let i = 0; i < labelCount; i++) {
    let label = "(unknown)";
    try {
      const labelCell = labelNodes.nth(i);
      label = (await labelCell.innerText()).trim();
      if (!label) continue;
      if (SKIP_LABELS.includes(label)) {
        debugLog(`Skipping configured label: ${label}`);
        continue;
      }

      occurrenceByLabel[label] = (occurrenceByLabel[label] || 0) + 1;
      const occurrence = occurrenceByLabel[label];

      await labelCell.waitFor({ state: "visible", timeout: 10000 });

      const valueCell = labelCell.locator(
        "xpath=ancestor::div[contains(@class,'cell-RLntasnw')][1]/following-sibling::div[contains(@class,'cell-RLntasnw')][1]"
      ).or(
        labelCell.locator("xpath=ancestor::div[contains(@class,'cell')][1]/following-sibling::div[contains(@class,'cell')][1]")
      ).or(
        labelCell.locator("xpath=ancestor::div[contains(@class,'row')][1]")
      );

      const numericInput = valueCell.locator('input[data-qa-id="ui-lib-Input-input"]').first();
      const checkbox = valueCell.locator(
        '[aria-checked], input[type="checkbox"], [role="checkbox"]'
      ).first();
      const selectTrigger = valueCell.locator(
        '[role="button"], [aria-haspopup="listbox"], button'
      ).first();

      let value = "";
      let type = "unknown";
      let options = "";

      const color=valueCell.locator('[data-name="color-select"]').first();
      if(await color.count()){
        type="select";value=await color.locator('[style*="background-color"]').first().evaluate(el=>el.style.backgroundColor);
        await color.click();
        const palette=await page.locator('[data-role="swatch"]:visible').evaluateAll(es=>es.map(el=>el.style.color).filter(Boolean));
        options=[...new Set([value,...palette])].join("|");
        await closeDropdown(page);
      } else if (await numericInput.count() > 0) {
        value = await numericInput.inputValue();
        type = inferInputType(value);
        debugLog(`Input extracted for "${label}": ${value} (${type})`);
      } else if (await checkbox.count() > 0) {
        const ariaChecked = await checkbox.getAttribute("aria-checked");
        let checked = ariaChecked;

        if (checked == null) {
          try {
            checked = (await checkbox.isChecked()).toString();
          } catch {
            checked = "false";
          }
        }

        value = checked === "true" ? "true" : "false";
        type = "checkbox";
        options = "false|true";
        debugLog(`Checkbox extracted for "${label}": ${value}`);
      } else if (await selectTrigger.count() > 0) {
        value = (await selectTrigger.innerText()).trim();
        type = "select";
        debugLog(`Current select value for "${label}": ${value}`);

        try {
          options = (await readSelectOptions(page, selectTrigger)).join("|");
          debugLog(`Options for "${label}": ${options}`);
        } catch (e) {
          debugLog(`Could not extract options for "${label}": ${e.message}`);
        } finally {
          await closeDropdown(page);
        }
        if (!options) debugLog(`No dropdown choices found for "${label}"; it can be entered manually in Parameters.`);
      } else {
        debugLog(`Skipping unsupported row: ${label}`);
        continue;
      }

      const parameter = makeUniqueParameter(labelToParameter(label), parameterCounts);
      const position = await getDomPosition(labelCell);

      results.push({
        parameter,
        label,
        type,
        defaultValue: value,
        options,
        occurrence,
        domOrder: position.path,
        flowY: position.flowY, group:position.group,
        min:await numericInput.count()?await numericInput.getAttribute("min"):null,
        max:await numericInput.count()?await numericInput.getAttribute("max"):null,
      });

      seenLabels.add(`${label}#${occurrence}`);
      debugLog(`Captured: ${label} -> ${value} (${type})`);
    } catch (err) {
      debugLog(`Skipping row due to error: ${label} -> ${err.message}`);
      try {
        await closeDropdown(page);
      } catch {}
    }
  }

  const checkboxControls = page.locator('input[type="checkbox"], [role="checkbox"]');
  const checkboxCount = await checkboxControls.count();
  debugLog(`Found checkbox controls: ${checkboxCount}`);

  for (let i = 0; i < checkboxCount; i++) {
    try {
      const control = checkboxControls.nth(i);
      if (!(await control.isVisible().catch(() => false))) continue;
      const info = await control.evaluate((el) => {
        const label = el.closest("label");
        const labelledBy = (el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)
          .map((id) => document.getElementById(id)?.innerText || "").join(" ");
        let text = label?.innerText || el.getAttribute("aria-label") || labelledBy || "";
        let parent = el.parentElement;
        while (!text.trim() && parent && parent !== document.body) {
          const candidate = (parent.innerText || "").trim();
          if (candidate && candidate.length <= 120) text = candidate;
          parent = parent.parentElement;
        }
        const rect = el.getBoundingClientRect();
        const path = [];
        let current = el;
        let flowY = 0;
        for (let node = el; node; node = node.offsetParent) flowY += node.offsetTop || 0;
        while (current?.parentElement) {
          path.unshift(Array.prototype.indexOf.call(current.parentElement.children, current));
          current = current.parentElement;
        }
        const titles=Array.from(el.closest('[role="dialog"]')?.querySelectorAll('[class*="titleText-"]')||[]);
        return { text:text.trim(),group:titles.filter(h=>h.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING).at(-1)?.innerText||"",domOrder:path,flowY,y:rect.y };
      });
      const label = info.text.replace(/\s+/g, " ").trim();
      if (!label) continue;
      if (SKIP_LABELS.includes(label)) {
        debugLog(`Skipping configured checkbox label: ${label}`);
        continue;
      }
      const existing = results.find((entry) => entry.label === label && entry.type === "checkbox");
      if (existing) continue;
      const occurrence = (occurrenceByLabel[label] || 0) + 1;
      occurrenceByLabel[label] = occurrence;
      if (seenLabels.has(`${label}#${occurrence}`)) {
        debugLog(`Skipping duplicate checkbox label: ${label}`);
        continue;
      }

      const ariaChecked = await control.getAttribute("aria-checked");
      const checked = ariaChecked == null
        ? await control.evaluate((el) => Boolean(el.checked)).catch(() => false)
        : ariaChecked === "true";
      const value = checked ? "true" : "false";

      const parameter = makeUniqueParameter(labelToParameter(label), parameterCounts);

      results.push({
        parameter,
        label,
        type: "checkbox",
        defaultValue: value,
        options: "false|true",
        occurrence,
        domOrder: info.domOrder,
        flowY: info.flowY, group:info.group,
      });

      seenLabels.add(`${label}#${occurrence}`);
      debugLog(`Captured embedded checkbox: ${label} -> ${value}`);
    } catch (err) {
      debugLog(`Skipping embedded checkbox due to error: ${err.message}`);
    }
  }

  // TradingView places a toggle's dependent input rows immediately below it.
  // Record that relationship so disabled values are applied and reported accurately.
  results.sort((a, b) => compareDomOrder(a.domOrder, b.domOrder));
  let activeToggle = null;
  for (const row of results) {
    if (row.type === "checkbox") {
      activeToggle = row;
    } else if (activeToggle && row.flowY - activeToggle.flowY <= 120) {
      row.dependsOn = activeToggle.parameter;
      row.requiredValue = "true";
    } else if (activeToggle) {
      activeToggle = null;
    }
  }

  return results;
}

function writeCsv(rows) {
  const lines = ["parameter,label,type,defaultValue,options,start,end,step,occurrence,dependsOn,requiredValue"];

  for (const row of rows) {
    lines.push(
      [
        csvEscape(row.parameter),
        csvEscape(row.label),
        csvEscape(row.type),
        csvEscape(row.defaultValue),
        csvEscape(row.options || ""),
        csvEscape(row.defaultValue),
        csvEscape(row.defaultValue),
        csvEscape("1"),
        csvEscape(row.occurrence || "1"),
        csvEscape(row.dependsOn || ""),
        csvEscape(row.requiredValue || "")
      ].join(",")
    );
  }

  fs.writeFileSync(OUTPUT_FILE, lines.join("\n"));
  console.log(`Saved ${OUTPUT_FILE} (${rows.length} parameters)`);
}

function csvEscape(value) {
  const s = String(value ?? "");
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

(async () => {
  const browser = await chromium.launch({ headless: false });
  const hasAuth = fs.existsSync(AUTH_FILE);
  if (!hasAuth) {
    console.log(`No ${AUTH_FILE} found. You may need to log in in the browser. Run 'node save-session.js' to save a session for next time.`);
  }
  const context = await browser.newContext({
    ...(hasAuth && { storageState: AUTH_FILE }),
  });

  const page = await context.newPage();
  await page.goto(CHART_URL, { waitUntil: "domcontentloaded" });
  await sleep(5000);

  await openStrategyInputs(page);
  const params = await extractParams(page);
  writeCsv(params);
  const textOf=async sel=>page.locator(sel).first().innerText({timeout:1500}).catch(()=>null);
  fs.writeFileSync("extraction.json",JSON.stringify({schemaVersion:1,extractedAt:new Date().toISOString(),chart:CHART_URL,
    strategy:await textOf('[role="dialog"] [class*="title-"]'),symbol:await textOf('#header-toolbar-symbol-search:visible'),timeframe:await textOf('button[role="radio"][aria-checked="true"][data-value]:visible'),parameters:params},null,2));

  await browser.close();
  process.exit(0);
})();
