package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testApp(t *testing.T) *app {
	t.Helper()
	h, err := openHistory(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a := newApp(h, "127.0.0.1:8080", "127.0.0.1:7070")
	t.Cleanup(a.transport.(*http.Transport).CloseIdleConnections)
	return a
}

func dashboardCall(t *testing.T, a *app, verb, path string, input any, want int) []byte {
	t.Helper()
	b, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(verb, "http://"+a.uiAddr+path, bytes.NewReader(b))
	req.Header.Set("X-GhostHTTP", "1")
	w := httptest.NewRecorder()
	a.dashboard().ServeHTTP(w, req)
	if w.Code != want {
		t.Fatalf("%s returned %d, expected %d: %s", path, w.Code, want, w.Body)
	}
	return w.Body.Bytes()
}

func TestCaptureReplayExportAndPersistence(t *testing.T) {
	const input = `{"password":"secret-input","count":1234567890123456789,"name":"Alex"}`
	const output = `{"profile":{"email":"secret-email"},"items":[{"api_key":"secret-response"}],"ok":true}`
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		if r.Method != "POST" {
			t.Error("method not preserved")
		}
		switch r.URL.Path {
		case "/base/v1/users":
			if string(b) != input || r.Header.Get("Authorization") != "Bearer secret-auth" || r.URL.Query().Get("token") != "secret-query" || r.Header.Get("Cookie") != "id=secret-cookie" {
				t.Error("traffic was changed before reaching upstream")
			}
		case "/base/v2/users":
			if r.Header.Get("Authorization") != "Bearer secret-replay" || string(b) != "{}" {
				t.Error("replay edits were lost")
			}
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Location", "/next?access_token=secret-redirect")
		w.Header().Add("Set-Cookie", "response=secret-cookie")
		w.WriteHeader(201)
		io.WriteString(w, output)
	}))
	defer upstream.Close()
	a := testApp(t)
	dashboardCall(t, a, "POST", "/api/settings", settings{Target: upstream.URL + "/base", Extra: []string{"email"}}, 204)
	req := httptest.NewRequest("POST", "/v1/users?token=secret-query&x=hi&x=there", strings.NewReader(input))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer secret-auth")
	req.Header.Set("Cookie", "id=secret-cookie")
	w := httptest.NewRecorder()
	a.proxy(w, req)
	if w.Code != 201 || w.Body.String() != output || w.Header().Get("Set-Cookie") != "response=secret-cookie" {
		t.Fatalf("bad proxy response: %d %s", w.Code, w.Body)
	}
	if len(a.history.records) != 1 {
		t.Fatal("capture missing")
	}
	e := a.history.records[0]
	if !strings.Contains(e.URL, "token=%5BREDACTED%5D&x=hi&x=there") || e.Status != 201 || e.Redactions != 8 || !strings.Contains(e.Request.Body, "1234567890123456789") {
		t.Errorf("capture metadata incorrect: %+v", e)
	}
	dashboardCall(t, a, "POST", "/api/bookmark", object{"id": e.ID, "starred": true}, 204)
	data := replayInput{ID: e.ID, URL: e.URL, Method: "POST", Body: e.Request.Body}
	dashboardCall(t, a, "POST", "/api/replay", data, 400)
	data.URL = upstream.URL + "/base/v2/users"
	data.Body = "{}"
	data.Confirmed = true
	data.Headers = http.Header{"Authorization": {"Bearer secret-replay"}}
	replayed := dashboardCall(t, a, "POST", "/api/replay", data, 200)
	var next entry
	if json.Unmarshal(replayed, &next) != nil || next.Parent != e.ID || next.Status != 201 {
		t.Fatal("replay is not linked to original")
	}
	har := dashboardCall(t, a, "POST", "/api/export", object{"ids": []string{e.ID, next.ID}}, 200)
	var parsed struct {
		Log struct {
			Version string
			Entries []struct {
				Request  struct{ URL string }
				Response struct{ Status int }
			}
		}
	}
	if json.Unmarshal(har, &parsed) != nil || parsed.Log.Version != "1.2" || len(parsed.Log.Entries) != 2 || parsed.Log.Entries[0].Response.Status != 201 || parsed.Log.Entries[0].Request.URL != e.URL {
		t.Fatalf("bad HAR %s", har)
	}
	items := [][]byte{har, replayed, dashboardCall(t, a, "GET", "/api/state", nil, 200), dashboardCall(t, a, "GET", "/api/entries/"+e.ID, nil, 200)}
	files, _ := filepath.Glob(filepath.Join(a.history.dir, "*.json"))
	for _, file := range files {
		b, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		items = append(items, b)
	}
	for i, b := range items {
		if bytes.Contains(b, []byte("secret-")) {
			t.Errorf("exposed sensitive data in output %d", i)
		}
	}
	h, err := openHistory(a.history.dir)
	if err != nil || len(h.records) != 2 || !h.lookup(e.ID).Starred || h.cfg.Target != upstream.URL+"/base" {
		t.Fatal("failed to restore history")
	}
	dashboardCall(t, a, "DELETE", "/api/history", nil, 204)
	h, err = openHistory(a.history.dir)
	if err != nil || len(h.listLocked()) != 0 {
		t.Fatal("clear did not survive restart")
	}
}

func TestForwardProxyAndPause(t *testing.T) {
	a := testApp(t)
	server := httptest.NewServer(http.HandlerFunc(a.proxy))
	defer server.Close()
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.EscapedPath() != "/v1/a%2Fb" || r.Header.Get("Accept-Encoding") != "identity" {
			t.Errorf("request changed: %v", r)
		}
		w.WriteHeader(204)
	}))
	defer origin.Close()
	address, _ := url.Parse(server.URL)
	transport := &http.Transport{Proxy: http.ProxyURL(address)}
	defer transport.CloseIdleConnections()
	client := http.Client{Transport: transport}
	for i, paused := range []bool{true, false, true} {
		dashboardCall(t, a, "POST", "/api/recording", object{"paused": paused}, 204)
		req, _ := http.NewRequest("GET", origin.URL+"/v1/a%2Fb", nil)
		req.Header.Set("Accept-Encoding", "identity")
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != 204 {
			t.Fatalf("expected 204, got %d", resp.StatusCode)
		}
		a.history.mu.RLock()
		n := len(a.history.records)
		a.history.mu.RUnlock()
		if n != min(i, 1) {
			t.Errorf("capture count %d on iteration %d", n, i)
		}
	}
}

func TestHTTPSReverseProxyAndBodyLimits(t *testing.T) {
	a := testApp(t)
	large := strings.Repeat("a", maxBody+1)
	origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS == nil {
			t.Error("expected TLS upstream")
		}
		if r.URL.Path == "/large" {
			io.WriteString(w, large)
			return
		}
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Content-Type", "application/json")
		z := gzip.NewWriter(w)
		io.WriteString(z, `{"token":"hidden","result":42}`)
		z.Close()
	}))
	defer origin.Close()
	a.transport = origin.Client().Transport
	a.history.cfg.Target = origin.URL
	for _, path := range []string{"/gzip", "/large"} {
		req := httptest.NewRequest("GET", path, nil)
		req.Header.Set("Accept-Encoding", "gzip")
		w := httptest.NewRecorder()
		a.proxy(w, req)
		e := a.history.records[0]
		if w.Code != 200 {
			t.Errorf("bad status %d", w.Code)
		}
		if path == "/large" {
			if w.Body.String() != large || e.Response.Body != "" || e.Response.Omitted == "" || e.Size != int64(len(large)) {
				t.Error("large body was not forwarded and omitted")
			}
		} else if !strings.Contains(e.Response.Body, masked) || strings.Contains(e.Response.Body, "hidden") || w.Header().Get("Content-Encoding") != "gzip" {
			t.Error("gzip handling failed")
		}
	}
}

func TestBoundariesAndSamples(t *testing.T) {
	a := testApp(t)
	for _, path := range []string{"/api/state", "/api/entries/sample-01"} {
		w := httptest.NewRecorder()
		a.dashboard().ServeHTTP(w, httptest.NewRequest("GET", "http://"+a.uiAddr+path, nil))
		if w.Code != 403 {
			t.Fatal("missing API header accepted")
		}
	}
	for _, url := range []string{"ftp://example.org", "http://user:pass@example.org", "http://example.org?token=123", "http://" + a.uiAddr} {
		dashboardCall(t, a, "POST", "/api/settings", settings{Target: url}, 400)
	}
	w := httptest.NewRecorder()
	a.proxy(w, httptest.NewRequest("CONNECT", "example.org:443", nil))
	if w.Code != 501 {
		t.Error("CONNECT unexpectedly accepted")
	}
	in := replayInput{ID: "sample-01", URL: sampleOrigin + "/v2/users/42", Method: "GET"}
	next, err := a.replay(context.Background(), in)
	if err != nil || !next.Demo || len(a.history.records) > 0 || !strings.Contains(next.Response.Body, "display_name") {
		t.Fatalf("invalid sample replay: %v", err)
	}
	in.URL = "http://outside.test"
	if _, err := a.replay(context.Background(), in); err == nil {
		t.Fatal("sample could contact a real service")
	}
}

func TestRedactBody(t *testing.T) {
	for _, test := range []struct {
		ct, body string
		omit     bool
	}{
		{"application/json", `{"users":[{"accessToken":"sensitive","pass_word":"sensitive","SSN":"sensitive"}]}`, false},
		{"application/x-www-form-urlencoded", "x=42&pass%77ord=sensitive&api_key=sensitive&user%5Btoken%5D=sensitive", false},
		{"text/plain", "token=sensitive and Bearer sensitive", false},
		{"application/json", `{"next":"https://example.org/page?token=sensitive","echo":"{\"password\":\"sensitive\"}"}`, false},
		{"application/json", `{"token":"sensitive"`, true},
		{"multipart/form-data", "sensitive", true},
		{"application/octet-stream", "sensitive", true},
	} {
		clean, reason := newRedactor(nil).body([]byte(test.body), http.Header{"Content-Type": {test.ct}})
		if (reason != "") != test.omit || strings.Contains(clean, "sensitive") {
			t.Errorf("%s: %s %s", test.ct, clean, reason)
		}
	}
}
