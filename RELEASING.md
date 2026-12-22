# Windows releases

Run `npm ci` and `npm run build:win` with Node.js 22 or later. The Setup EXE in `dist` includes Chromium. The build also generates a blockmap. A build configured with an update publish provider generates `latest.yml`.

Push a version tag matching `package.json` to build and create a draft GitHub release. Review those files and publish the draft when ready. A manual workflow run builds the installer without publishing it.

Fresh installs start with a blank chart URL, an empty parameters template, and no update server or activation key. Upgrades keep the existing local app profile. Users can install future releases manually or configure an authorized private update feed under **Setup → App updates**.

For the optional private feed, see [update-server/README.md](update-server/README.md). Provide the repository, GitHub token, and activation hashes in the host environment. Before deploying this revision to an existing update service, set `GITHUB_RELEASE_REPO` to its release repository.

Unsigned installers may show a Windows publisher warning. To sign CI builds, configure `WINDOWS_CSC_LINK` and `WINDOWS_CSC_KEY_PASSWORD` as GitHub Actions secrets.
