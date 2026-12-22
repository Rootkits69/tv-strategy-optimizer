const fs = require("fs");
const path = require("path");
const os = require("os");

// Resolve where Playwright should find its browsers.
// - Honor an explicitly-set PLAYWRIGHT_BROWSERS_PATH (unless it points at a cursor-sandbox dir).
// - On Windows, default to the per-user LOCALAPPDATA location.
// - On macOS/Linux, leave it unset so Playwright uses its native default (e.g. ~/Library/Caches/ms-playwright).
(() => {
  const existing = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (existing && !existing.includes("cursor-sandbox")) return;
  if (process.platform === "win32") {
    process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
      "ms-playwright"
    );
  } else {
    delete process.env.PLAYWRIGHT_BROWSERS_PATH;
  }
})();

const { chromium } = require("playwright");

const { chartUrl: CHART_URL } = JSON.parse(fs.readFileSync("config.json", "utf8"));

(async () => {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext(fs.existsSync("auth.json") ? { storageState: "auth.json" } : {});
  const page = await context.newPage();

  await page.goto(CHART_URL || "https://www.tradingview.com");

  console.log("Browser open. Log in to TradingView, then click Confirm in the app.");

  // Wait for confirm signal via IPC (from the Confirm button in the app)
  await new Promise((resolve) => {
    process.on("message", (msg) => {
      if (msg && msg.type === "confirm") resolve();
    });
    // Fallback: also accept a plain Enter on stdin if running from CLI
    if (process.stdin.isTTY) {
      process.stdin.once("data", resolve);
    }
  });

  await context.storageState({ path: "auth.json" });
  await browser.close();
  console.log("Login session saved on this PC. You can now extract parameters.");
  process.exit(0);
})().catch(error => { console.error("Could not save the TradingView session:", error.message); process.exit(1); });
