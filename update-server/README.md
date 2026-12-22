# Private update service

Render: Web Service, Node 22+, root directory update-server, build npm ci, start npm start, health /health.

Environment (enter in Render, never git):
- GITHUB_RELEASE_TOKEN: a fresh GitHub fine-grained token limited to your release repository, Contents read-only. Revoke previously exposed tokens.
- GITHUB_RELEASE_REPO: the GitHub owner and repository name, for example `example/strategy-optimizer`.
- CLIENT_KEY_HASHES: one plain 64-character SHA256 hash, a comma-separated list of hashes, or a JSON array of hashes, e.g. ["64-character-hex-hash"].

Run node create-key.js locally for each user. Give the raw key to that user, add its hash to CLIENT_KEY_HASHES, save/redeploy Render. Remove a hash and redeploy to revoke future update requests. Existing installed applications remain usable. Each key is a revocable update entitlement, not device-bound licensing/DRM.

GET /health is public. GET /updates/latest.yml and installer asset routes require Authorization: Bearer ACTIVATION_KEY. The server reads the latest published stable GitHub release, rewrites download URLs to its own authenticated routes, and streams files without disclosing the GitHub credential. A published release must include latest.yml and its matching installer. Drafts/prereleases are excluded. No customer GitHub account needed.

Activation hashes live in Render environment configuration, so no database or persistent disk is required for this small allowlist. Changing the allowlist requires a redeploy. Server has a short release-metadata cache and supports single byte ranges. The app disables differential downloads to avoid multi-range compatibility issues. Hosting bandwidth is used for every installer download. Upgrade to durable key management/rate limiting for a large customer base.

Desktop Setup > App updates: enter the HTTPS origin of the Render service (without /updates), plus the user's activation key. Old direct-GitHub tokens are ignored by the new app.

Tests: npm test in this directory. No real GitHub credential is needed for local automated tests. Deployment and a real two-version update test remain necessary.
