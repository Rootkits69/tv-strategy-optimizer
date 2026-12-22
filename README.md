# Strategy Optimizer

A Windows desktop app that tests input combinations on a strategy you have added to a TradingView chart. It records backtest metrics and can save the trade list and equity chart for each trial.

## Install on Windows

Download the Setup EXE from the repository’s Releases page when an installer is available. It includes Chromium. A TradingView account and an internet connection are required. TradingView plan limits apply to backtest periods and chart intervals.

## Set up your chart

1. Add your strategy to a TradingView chart and paste its URL into **Setup**.
2. Select **Open Window**, sign in to TradingView, then select **Confirm — I’m Logged In** in the optimizer.
3. Select **Extract Parameters** to populate **Parameters** with the inputs from your chart.

A fresh profile starts with a blank URL and an empty parameter list. The app stores your TradingView session and run data locally. Review diagnostic reports and result bundles before sharing them, since they can contain chart or strategy details.

## Run from source

Install Node.js 22 or later, then run:

```sh
npm ci
npx playwright install chromium
npm start
```

Installed Windows builds check GitHub Releases automatically. When an update is ready, restart from **Setup → App updates**. See [Releasing](RELEASING.md) for build and publishing instructions.

## Running Your First Optimization

### 1. Configure the Parameter Builder
Go to **Parameters** in the sidebar. You'll see all the inputs from your strategy listed as cards.

For each parameter you want to test different values for:
- **Enable it** by checking the box on the card
- Set the **mode**:
  - **Single** — test one specific value (e.g. keep Stop Loss fixed at 50)
  - **Range** — test from Start to End in steps (e.g. TP from 100 to 500, step 50 → tests 100, 150, 200 ... 500)
  - **List** — test specific values (e.g. `100|200|300`)
- Parameters left **disabled** are kept at their default value and not varied

When done, click **Save Parameters**.

### 2. Start a Run
Click **▶ Start Run** at the top right. You can select multiple settings in one run. To test another setup, change your selections or values, click **Save Parameters**, and start another run; each run keeps its own settings and results.

The tool will:
- Open your TradingView chart
- Apply each parameter combination one by one
- Record the results automatically

Watch the **Activity console** at the bottom to see what's happening.

### 3. View Results
When the run finishes, open **Strategy Viewer** in the sidebar. Choose the results run, rank by Score, Net P&L, Profit Factor, Win Rate, or drawdown, then show the top 10, 20, or 50 trials. Expand a trial to see every tested and fixed strategy input alongside its stats. Use **Results** to open the raw CSV in Excel or reveal it in its folder.

The viewer also charts Net P&L across the ranked trials and shows the run's best profit, profit factor, win rate, and number of valid trials. Checkbox values are shown as **On** or **Off**; linked values and fixed settings are included with each trial so the performance can be traced to its complete configuration.

The results file contains one row per combination tested, with columns for every parameter plus:
- **Net Profit ($)** — total profit over the test period
- **Max Drawdown ($)** — largest peak-to-trough loss
- **Win Rate (%)** — percentage of winning trades
- **Profit Factor** — gross profit ÷ gross loss (>1 is profitable)
- **Score** — a combined ranking score (higher = better overall)

Sort by **Score** or **Net Profit** to find the best settings.

---

## Tips & Options

### Sample Size
In the **Runs** section, you can set a **Sample Size** to only test that many random combinations instead of all of them. Useful if you have thousands of combinations and want a quick preview.

### Adaptive Learning
By default, the tool uses adaptive learning — it favors combinations with values that have historically performed well. This means each run progressively focuses on better regions. To disable it and test purely randomly, check **Disable adaptive learning** in Runs.

### Resuming a Stopped Run
If a run gets interrupted, you can continue where it left off. In the **Resume File** field in Runs, enter the name of the results file from the interrupted run (e.g. `results_2026-06-20_23-52-17.csv`).

### Re-extracting Parameters
If you update your TradingView strategy (add/remove/rename inputs), go to **Setup → Extract Parameters** to refresh the parameter list.

### Wiping Adaptive Memory
If you want to start fresh without the optimizer being biased by previous runs, click **🗑 Wipe Adaptive Data** in the Runs section.

---

## File Reference

| File | Purpose |
|---|---|
| `START-OPTIMIZER.bat` | Launch the app (double-click this) |
| `install.ps1` | One-time setup script |
| `config.json` | App configuration (chart URL, selectors) |
| `params_template.csv` | All parameters extracted from your strategy |
| `params.csv` | Your active test configuration (created by the app) |
| `results_*.csv` | Optimization results (open in Excel) |
| `auth.json` | Your TradingView session (auto-generated, never share this) |

---

## Troubleshooting

**"npm is not recognized"** — Node.js is not installed or not in your PATH. Reinstall from [nodejs.org](https://nodejs.org/) and make sure to check "Add to PATH" during installation.

**"Cannot be loaded, running scripts is disabled"** — See the note in the Installation section above about execution policy.

**Login window doesn't open / automation fails** — Make sure Chromium was installed (Setup Step 1). Try running Extract Parameters again.

**Parameters not showing up** — Check that your Chart URL is correct (no trailing spaces, correct chart ID). The URL must be the chart with your strategy applied, not just a symbol page.

**"params.csv not found" error when running from CLI** — Open the app, configure your parameters in the Parameter Builder, and click Save Parameters first.

**Session expired (TradingView asks to log in again)** — Go to Setup → Open Login Window, log in again, and click Confirm.

---

## Running from Command Line (Advanced)

If you prefer the terminal over the app:

```bash
# Extract parameters from your chart
node extract-params.js

# Run the optimizer
node runner.js

# Run with a sample of 200 random combinations
node runner.js --sample 200

# Resume a previous run
node runner.js --resume results_2026-06-20_23-52-17.csv

# Disable adaptive learning
node runner.js --no-adaptive
```

---

## License

MIT — free to use and modify.

## Windows update 1.1.0

Uses the current Strategy Report controls and Metrics tab, with legacy card fallbacks. Shared charts can open in View Only Mode without a working strategy report; log in to the chart owner account before optimizing.

After updating, run `npm install` and `npx playwright install chromium`. Start with `npm start`. Packaged Windows builds store configuration, authentication and results in Electron's user data folder; source launches continue using the project folder. Existing files are not automatically migrated.

Run `npm test` for regression tests (requires installed Chromium), `npm run check` for syntax validation, and `npm run build:win` for the portable Windows executable. Tests cover browser metric extraction, hidden controls, range validation, combination exhaustion, and CSV resume. Live strategy recalculation must still be checked against a signed-in chart.

Resume supports results with a RESULTS section and matching parameter columns. Older incompatible CSV formats are rejected instead of appended with mismatched columns. Non-adaptive mode now visits combinations exhaustively; adaptive mode falls back to unseen combinations rather than silently returning duplicates.

Analyze a results file with `node analyze-results.js <results.csv>` or `node analyze-results-top.js <results.csv> 10`. The analyzers now use the actual CSV column names instead of a hardcoded historical filename.
