# Windows update 1.1.0

Local branch: codex/windows-tradingview-update. Based on main, with browser-path and TradingView selector fixes ported from mac-support. The mac-support branch is unchanged.

Changes: updated Electron/Playwright and Windows builder dependencies; fixed Electron setup subprocesses; writable packaged application data directory; visible-control scanning; Strategy Report toggle and Metrics navigation; semantic metric label fallback; strict missing-value/count validation; rejection of unstable metric captures; exhaustive non-adaptive mode; adaptive duplicate exhaustion fallback; numeric range validation; metadata-aware CSV resume; parameter column validation; repaired results analyzers.

Validation: six regression tests pass, including real Windows Chromium against controlled HTML fixtures. Syntax checks pass. Packaged Windows application launch, preload bridge, parameter-template loading and Chromium installation passed a smoke test. Production dependency audit has zero findings. Six moderate findings remain in transitive build tooling; npm's suggested forced fix downgrades the builder and was not applied.

Validate on a TradingView chart you own, with a strategy already added. Sign in through Setup and run a short optimization before starting a large sweep.

To validate: launch the Windows application, use Setup to log in and confirm the session, extract parameters, select one numeric input with two distinct values, run two trials, and compare the recorded values and metrics with the chart. Test resume on that small result file before a longer run.

Packaged files are stored in Electron's userData directory. Previous source-run files stay in their original folder; migrate them explicitly if needed. The portable executable is unsigned.

## 1.1.1 follow-up

An empty parameter selection previously ran one baseline backtest and closed normally, which looked like a failure. Empty selections now report an actionable error in the UI and runner before opening a browser. Single-combination runs explain that they finish after one trial. Fixed exhaustive iteration closing its generator after the first result; added a regression test that consumes successive combinations and skips resumed values.

Signed-in follow-up validation passed: two live exhaustive trials applied and verified different Fast Line Length inputs, refreshed the report, captured different metric snapshots, and completed with 2 successes and 0 failures. All eight regression tests and syntax checks pass. The earlier anonymous-session limitation above describes the initial test only; it is superseded by this signed-in result. Larger searches and mid-run resume still merit further live testing.
