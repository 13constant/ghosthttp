# GhostHTTP

GhostHTTP is a local HTTP recorder for API development. Capture requests, inspect the responses, edit and replay a request, and compare the results across API versions. The Go executable includes the web interface and all its assets.

![GhostHTTP showing sample traffic and the response inspector](docs/traffic.png)

## Start on Windows

Double-click **ghosthttp.exe** or run it in PowerShell.

```powershell
.\ghosthttp.exe
```

The dashboard opens at [http://127.0.0.1:7070](http://127.0.0.1:7070). Send API requests to the **proxy on port 8080**. Both listeners bind to the IPv4 loopback interface. Keep the console open while using the app and press Ctrl+C to stop it.

### Try a comparison offline

1. On an empty first launch, select the sample `GET /v1/users/42`.
2. Click **Replay**, change the path to `/v2/users/42` and click **Send replay**.
3. Click **Compare**. The sample v2 response removes `name` and changes `id` from a number to a string. GhostHTTP flags both changes. It also shows the new `display_name` field and the change to `role`.
4. Use **Breaking only** to focus on potential compatibility problems. Swap the baseline and candidate to compare in the other direction.

The sample API runs inside the executable. Sample rows and their replays stay in memory, disappear from view when you configure an upstream or capture real traffic, and never mix with saved interactions. Clicking the × on **Sample data** hides the examples. Opening the settings lets you turn them back on when the target and history are empty.

## Record an API

### Reverse proxy for HTTP and HTTPS

Open the gear in the dashboard and set **Upstream API** to your API's base URL, such as `http://127.0.0.1:3000` or `https://api.example.com`. Save, then use `http://127.0.0.1:8080` as your client's base URL. A configured base path is prepended to incoming request paths.

```powershell
curl.exe -i "http://127.0.0.1:8080/v1/users/42?token=demo" -H "Authorization: Bearer sample"
```

With no target set, this command exercises the built-in API and creates a saved capture. GhostHTTP establishes TLS to HTTPS upstreams using normal certificate verification. It does not install a root certificate, decrypt CONNECT tunnels or support WebSocket upgrades.

### Forward proxy for plain HTTP

Configure your client's HTTP proxy, or pass it to curl. An absolute HTTP request URL takes precedence over the reverse proxy target. The example assumes an API on port 3000.

```powershell
curl.exe --proxy http://127.0.0.1:8080 --noproxy "nonexistent.invalid" http://127.0.0.1:3000/v1/users/42
```

The `--noproxy` override lets curl proxy localhost even when the environment excludes it.

## Work with traffic

- **Traffic** shows captured interactions and replays. Press `/` to search by URL, method, status or ID. Sort by clicking a column heading. Bookmark important requests with the star and filter by method, status class or starred requests.
- **Pause capture** keeps forwarding traffic. Explicit replays are still saved. Recording resumes on restart.
- **Response** and **Request** offer formatted and raw views of the stored, redacted content. **Headers** shows both directions. **Details** includes IDs and replay ancestry.
- **History** groups matching methods and paths across hosts and numeric API versions, ignoring query strings. It also shows related replays. Choose a baseline there or pick any two interactions under **Compare**.
- **Replay** creates a new interaction. Check the method, destination, headers and body before sending. A replay can modify real data. Redacted headers are left out and masked query or body values must be replaced or removed. Enter fresh credentials only for a destination you trust. Redirect responses are recorded without automatically following them.
- **Compare** checks HTTP status, media type, removed bodies, missing JSON properties and type changes. It reports additions, array lengths and changed values separately. Arrays are compared by index. Optional fields and ordering can cause false positives. The comparison uses observed examples, without inferring a complete API schema. The UI shows up to 500 differences, prioritizing potential breaks.
- **Export HAR** downloads all matching interactions across pages as a HAR 1.2 archive. Clear filters for a full export. HAR timing uses the total observed duration as wait time. Individual transfer phases are unavailable.

## Storage and privacy

History is stored in plain JSON under `%APPDATA%\GhostHTTP` on Windows, or the OS user configuration directory elsewhere. The oldest captures expire at 1,000 interactions or 64 MiB, including bookmarks. The trash button clears saved history after confirmation.

Redaction applies to the inspection copy before persistence, display and HAR export. The upstream service receives the original request values. Default rules cover common credentials, cookies, API keys, tokens, passwords and financial identifiers. Add application-specific field names in settings before recording. Matching is case-insensitive and covers headers, query parameters, nested JSON keys and URL-encoded form fields.

Review captures before sharing. Field rules cannot detect every secret in free text, URL paths, custom encodings or unexpected fields. Settings changes apply to future captures. Local processes can access the loopback services. Use a trusted development machine.

The proxy streams data and retains at most 1 MiB per body for inspection. Supported bodies include UTF-8 JSON, URL-encoded forms and plain text, including gzip. Oversized, binary, unsupported and malformed JSON bodies are omitted from history. An omitted request body must be supplied manually to replay it. The original traffic still passes through.

## Build and test

Go 1.23 or newer builds the app using the standard library. The frontend uses HTML, CSS and plain JavaScript. No package installation or frontend build step is needed. The JavaScript tests use Node.js.

```powershell
go build -o ghosthttp.exe .
go test ./...
go vet ./...
node --test tests/diff.test.mjs
```

To run with different ports and a separate data directory, use the flags below. Port `0` selects an available port. The console prints the actual addresses. The `-target` flag sets and saves the reverse proxy target.

```powershell
.\ghosthttp.exe -ui 7071 -proxy 8081 -data .\var -target http://127.0.0.1:3000 -no-open
```
