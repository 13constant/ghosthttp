# GhostHTTP

[![Build and test](https://github.com/13constant/ghosthttp/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/13constant/ghosthttp/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/13constant/ghosthttp)](https://github.com/13constant/ghosthttp/releases/latest)

Record HTTP traffic locally, find slow or failing endpoints, and replay a request against another API version. Compare the response contract in the browser or check a pair of HAR archives in CI.

**[Download for Windows, Linux or macOS](https://github.com/13constant/ghosthttp/releases/latest)** · [Incident workflow](#investigate-an-incident) · [CI checks](#compare-har-archives-in-ci) · [Privacy](#storage-and-privacy)

![Traffic log with request timings, filters and a formatted JSON response](docs/traffic.png)

## Start

Extract the release archive for your system. Choose `amd64` for x64 Intel or AMD hardware, and `arm64` for Apple silicon or 64-bit ARM machines. macOS archives use the name `darwin`. Verify the download against `SHA256SUMS` in the release. These binaries are unsigned.

| Platform | Launch | Default history location |
| --- | --- | --- |
| Windows | Double-click `ghosthttp.exe` or run `.\ghosthttp.exe` | `%APPDATA%\GhostHTTP` |
| Linux | `./ghosthttp` | `$XDG_CONFIG_HOME/GhostHTTP` or `~/.config/GhostHTTP` |
| macOS | `./ghosthttp` | `~/Library/Application Support/GhostHTTP` |

The executable contains the dashboard and proxy. Both bind to IPv4 loopback. The dashboard opens at [127.0.0.1:7070](http://127.0.0.1:7070), and the proxy receives traffic on **127.0.0.1:8080**. Keep the process running and press Ctrl+C to stop it.

### Compare two versions offline

1. Open the first sample, `GET /v1/users/42`.
2. Click **Replay**, change `/v1/users/42` to `/v2/users/42` and send the request.
3. Click **Compare**. The candidate removes `name` and changes `id` from a number to a string. The table also shows the added `display_name` and updated `role`.
4. Choose **Breaking only** or swap the responses to check the opposite direction.

Sample data is synthetic and stored in memory. The built-in service runs inside the executable. Setting an upstream or recording a real interaction hides the samples. Click × on the **Sample data** chip to start with an empty log.

## Connect your API

### Reverse proxy for HTTP and HTTPS

Open **Proxy settings** and save your API's base URL, for example `https://staging.example.com` or `http://127.0.0.1:3000`. Point your client at `http://127.0.0.1:8080`. The proxy prepends any configured base path and verifies upstream TLS certificates.

```sh
curl -i "http://127.0.0.1:8080/v1/users/42?token=demo" -H "Authorization: Bearer sample"
```

Use `curl.exe` in Windows PowerShell. If the target is blank, the command calls the built-in service and creates a saved capture. HTTPS APIs use the reverse proxy. CONNECT tunnels and WebSocket upgrades are unsupported.

### Forward proxy for plain HTTP

An absolute HTTP URL takes precedence over the reverse proxy target. If you have an API on port 3000, try the following. The `--noproxy` argument overrides any localhost exclusions in your environment.

```sh
curl --proxy http://127.0.0.1:8080 --noproxy example.invalid http://127.0.0.1:3000/v1/users/42
```

## Investigate an incident

1. Set the time window to **Last 15m**. Open **Endpoints** and sort by P95 or error rate. The sample checkout route demonstrates intermittent failures.
2. Select a route to see the underlying requests. Numeric IDs and UUIDs are grouped. Origin, method and API version remain separate. Latency bars are scaled within each route, with errors in red.
3. Open **Timing** on a slow call. Connection time includes pool wait, DNS, TCP and TLS. The waterfall separates sending the request, waiting for the first response byte and receiving the response. A reused connection is labeled.
4. Use **Find related** to follow a W3C `traceparent` trace ID, `X-Request-ID` or `X-Correlation-ID` within captured traffic. The index uses redacted headers. GhostHTTP does not create traces or query an external collector.
5. Star useful interactions, copy a request as a POSIX-shell cURL command, or export the filtered log as HAR 1.2. Export covers every matching page. The inspector's **History** tab finds related versions and replays.

![Endpoint ranking with p50, p95 and errors](docs/endpoints.png)

<details>
<summary>Request timing and correlation IDs</summary>

![Timing waterfall with trace and request IDs](docs/timing.png)

</details>

### Search

Press `/` to focus search and use ↑ or ↓ outside an input to inspect adjacent requests. Combine terms to narrow the result.

| Search | Matches |
| --- | --- |
| `method:post status:5xx min:500` | POST failures taking at least 500 ms |
| `host:api.example.com path:/orders` | Requests to that host with an orders path |
| `id:req-123` | An exact request, correlation or capture ID |
| `trace:4bf92f3577b34da6a3ce929d0e0e4736` | All recorded calls in a trace |

The top metrics cover the current time window and view. Error rate includes 4xx and 5xx responses. P50 and P95 use nearest-rank percentiles over retained observations. Small samples are sensitive to individual outliers. The log filters affect visible rows and export.

### Replay and compare

Replays create linked interactions. Check the destination and method before sending. The editor removes masked headers. Replace redacted query and body values or provide a missing request body before replaying. A write or change of origin requires confirmation on real captures. Review the body and headers carefully when changing hosts. GhostHTTP records redirects without following them automatically.

The comparison flags changed status and media type, removed bodies or properties, and JSON type changes. Added properties, array lengths and ordinary value changes appear separately. Optional fields and array order can affect the result. Arrays are compared by index. The dashboard shows up to 500 changes with potential breaks first.

## Compare HAR archives in CI

Use Node.js 24 or newer for this optional, offline command. The desktop app runs without Node. Export the same request sequence before and after a deployment.

```sh
node scripts/check.mjs baseline.har candidate.har --ignore-version --ignore-origin --max-p95-ms 500
```

The check matches method, origin, path and query, pairing repeated calls in archive order. Only use the ignore flags when deliberately comparing different hosts or paths like `/v1/` and `/v2/`. The optional latency limit applies to each matching candidate group. The JSON report includes endpoint paths and changed field names. Request headers, query strings and response values stay out of the report.

| Exit code | Meaning |
| --- | --- |
| 0 | Baseline requests covered, no detected breaks or exceeded budgets |
| 1 | Missing coverage, potential breaking change or exceeded latency budget |
| 2 | Invalid input, empty baseline or incomplete response bodies |

Use complete GhostHTTP exports with decoded text. These checks compare observations and cannot prove full schema compatibility.

## Storage and privacy

GhostHTTP is a local engineering tool for trusted workstations and controlled test environments. It has no multi-user authentication. Keep the listeners private. API requests sent to the proxy can change upstream state.

- Configure additional field names **before** capturing sensitive data. Built-in rules mask common credentials, cookies, tokens, keys and financial identifiers in headers, query parameters, nested JSON and URL-encoded forms. Redaction applies to the inspection copy before storage and HAR export. The upstream still receives the original request values.
- Field rules cannot identify every secret in paths, free text or custom formats. History is plain JSON. Review archives and copied commands before sharing. Settings changes apply to future recordings.
- The oldest records expire at 1,000 interactions or 64 MiB, including bookmarks. **Pause capture** keeps forwarding traffic and still saves explicit replays. Recording resumes on restart.
- Each body has a 1 MiB inspection limit. The proxy streams larger bodies through. Binary, unsupported, malformed JSON and oversized bodies are omitted. UTF-8 JSON, URL-encoded forms, plain text and gzip are supported. Archives use total duration as wait time if the transport provided no phase measurements.

For a session that retains no new bodies and permits only same-origin GET, HEAD and OPTIONS replays, run the following. Clients can still send any supported method through the proxy.

```sh
./ghosthttp -no-bodies -safe-replay -no-open
```

Other options include `-ui` and `-proxy` for ports (0 selects a free port), `-data` for an isolated history directory, `-target` to set and save the upstream, and `-version` to print the version and platform.

## Develop

Go 1.23 or newer builds the standard-library backend and embeds the HTML, CSS and plain JavaScript. Run these commands from a source checkout. The browser test needs Firefox and can use the `FIREFOX` environment variable to locate it.

```sh
go build -o ghosthttp.exe .
go test ./...
go vet ./...
node --test
node scripts/smoke.mjs ./ghosthttp.exe
node scripts/browser.mjs ./ghosthttp.exe
```

[GitHub Actions](.github/workflows/ci.yml) runs native tests on Linux, Windows and Intel macOS, the Go race detector on Linux, and the Firefox workflow on Windows. Version tags run the tests before packaging amd64 and arm64 binaries, verifying archive checksums and publishing a GitHub release.

## License

[Apache License 2.0](LICENSE) · [Notice](NOTICE)
