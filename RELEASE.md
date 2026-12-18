GhostHTTP is a local HTTP recorder with an embedded browser UI.

- Find failing or slow endpoints by error rate and p95 latency.
- Follow trace IDs across requests and inspect connection, send, wait and download times.
- Replay an interaction and compare HTTP status, JSON fields and response types.
- Omit bodies, restrict replays and export selected traffic as redacted HAR.
- Run offline contract and latency checks with `node scripts/check.mjs baseline.har candidate.har`.

Choose **windows**, **linux** or **darwin** (macOS). Use **amd64** for Intel or AMD x64, or **arm64** for Apple silicon and other 64-bit ARM systems. Verify your download against `SHA256SUMS`.

Extract the archive and start `ghosthttp.exe` on Windows or `./ghosthttp` on Linux and macOS. The dashboard opens on loopback port 7070 and the proxy listens on port 8080. These builds are unsigned.
