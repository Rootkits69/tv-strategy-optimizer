# Strategy Optimizer — Setup Guide

## Prerequisites

- **Windows 10/11**
- **Node.js v22 or later** — download from [nodejs.org](https://nodejs.org/) (choose LTS)
- A **TradingView account** with a strategy loaded on a chart

---

## Installation (one time only)

### Option A — Automatic installer (recommended)
1. Double-click **`INSTALL.bat`**
2. If Windows SmartScreen shows a warning, click **More info → Run anyway**
3. The script will automatically:
   - Verify Node.js is installed
   - Install npm packages
   - Download the Chromium browser for automation
4. When it finishes, type **Y** to launch the app, or double-click **`START-OPTIMIZER.bat`** any time

> **Alternative:** Right-click **`install.ps1`** → **Run with PowerShell** works too.

### Option B — Using VS Code terminal
If you have [Visual Studio Code](https://code.visualstudio.com/) installed:

1. Open VS Code → **File → Open Folder** → select this project folder
2. Open the terminal: **Terminal → New Terminal** (or press `` Ctrl+` ``)
3. Run these two commands one at a time:

```
npm install
```
```
node node_modules\playwright\cli.js install chromium
```

4. Wait for both to finish (the second downloads ~170 MB — takes 1–3 min)
5. Double-click **`START-OPTIMIZER.bat`** to launch the app

---

## First-Time App Setup

Open the app and click **Setup** in the left sidebar. Complete the 3 steps in order:

### Step 1 — Install Browser
Click **Install Chromium**. Watch the Live Output at the bottom — it will say "Done" when complete. (Skip if already done.)

### Step 2 — Log In to TradingView
1. Click **Open Login Window** — a browser opens
2. Log in to your TradingView account in that browser
3. Once logged in, come back to the app and click **✓ Confirm — I'm Logged In**

### Step 3 — Extract Parameters
1. Make sure your TradingView chart URL is in the **Chart URL** field on the Parameters page
2. Click **Extract Parameters** — the app scans your strategy and loads all inputs
3. When complete, switch to the **Parameters** tab to see them

---

## Running an Optimization

1. Go to **Parameters** in the sidebar
2. **Enable** the parameters you want to test (click the checkbox on each card)
3. Set the **range** for each enabled parameter:
   - **Single** — test one specific value
   - **Range** — test from Start to End in steps (e.g. 10 → 100, step 10)
   - **List** — test specific values separated by `|` (e.g. `20|40|60`)
4. Click **Save to params.csv**
5. Click **▶ Start Run** in the top bar
6. Watch live output in the bottom log panel
7. When done, go to **Results** and click **Open** to view in Excel

---

## Tips

| Goal | How |
|---|---|
| Test fewer combinations quickly | Set a **Sample Size** in the Runs section |
| Continue a stopped run | Enter the previous results file in **Resume File** |
| Reset the AI learning | Click **🗑 Wipe Adaptive Data** in Runs |
| Re-scan after updating your strategy | Setup → **Extract Parameters** |
| Open the app | Double-click `START-OPTIMIZER.bat` |

---

## Troubleshooting

**"npm is not recognized"** — Node.js is not installed. Download from [nodejs.org](https://nodejs.org/).

**"Cannot be loaded, running scripts is disabled"** — Right-click `install.ps1` → Properties → Unblock → OK, then try again. Or open PowerShell as Admin and run: `Set-ExecutionPolicy RemoteSigned -Scope CurrentUser`

**Login window doesn't open** — Make sure Chromium was installed (Step 1 in Setup).

**Parameters not showing** — Check that your Chart URL is correct, then re-run Extract Parameters.
