const {spawnSync} = require('child_process');
const path = require('path');
const result = spawnSync(process.execPath, [path.join(path.dirname(require.resolve('playwright/package.json')), 'cli.js'), 'install', 'chromium', '--no-shell'], {
  stdio: 'inherit', env: {...process.env, PLAYWRIGHT_BROWSERS_PATH: path.resolve('.build-browsers')}
});
process.exit(result.status ?? 1);
