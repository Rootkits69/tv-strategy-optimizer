# Windows releases

Run `npm ci` and `npm run build:win` with Node.js 22 or later. The Setup EXE in `dist` includes Chromium. The build also generates a blockmap. A build configured with an update publish provider generates `latest.yml`.

Push a version tag matching `package.json` to build and create a draft GitHub release. Review those files and publish the draft when ready. A manual workflow run builds the installer without publishing it.

Installed Windows builds check the public GitHub release feed at startup and every six hours while open. Updates download in the background. Choose **Restart to update** in **Setup → App updates** when runs are idle. Users on 1.7.6 can install 1.7.7 manually to join the public feed. Keep the EXE, blockmap, and latest.yml together when publishing.

For the optional private feed, see [update-server/README.md](update-server/README.md). Provide the repository, GitHub token, and activation hashes in the host environment. Before deploying this revision to an existing update service, set `GITHUB_RELEASE_REPO` to its release repository.

Unsigned installers may show a Windows publisher warning. To sign CI builds, configure `WINDOWS_CSC_LINK` and `WINDOWS_CSC_KEY_PASSWORD` as GitHub Actions secrets.
