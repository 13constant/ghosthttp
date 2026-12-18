package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestObservationPrivacyAndTiming(t *testing.T) {
	a := testApp(t)
	const trace = "abcd0000000000000000000000000000"
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, err := io.ReadAll(r.Body)
		if err != nil || string(b) != "payload" {
			t.Error("upstream lost the body")
		}
		w.Header().Set("X-Request-ID", "request-43")
		io.WriteString(w, "payload")
	}))
	defer origin.Close()
	a.history.cfg = settings{Target: origin.URL, Extra: []string{"X-Request-ID"}}
	a.noBodies = true
	for i := 0; i < 2; i++ {
		req := httptest.NewRequest("POST", "/events", strings.NewReader("payload"))
		req.Header.Set("Traceparent", "00-"+trace+"-1111111111111111-01")
		w := httptest.NewRecorder()
		a.proxy(w, req)
		if w.Body.String() != "payload" {
			t.Fatal("response lost")
		}
		e := a.history.records[0]
		if e.TraceID != trace || e.RequestID != "" || e.Request.Omitted == "" || e.Response.Omitted == "" || e.Size != 7 {
			t.Fatalf("unexpected capture: %+v", e)
		}
		phases := e.Timings
		if phases == nil || math.Abs(phases.Acquire+phases.Send+phases.Wait+phases.Receive-e.Duration) > 0.001 {
			t.Fatalf("inconsistent timings %+v", phases)
		}
		if i == 1 && !phases.Reused {
			t.Error("expected pooled connection")
		}
		data, _ := json.Marshal(harEntry(e))
		if bytes.Contains(data, []byte("payload")) || bytes.Contains(data, []byte("request-43")) {
			t.Fatal("omitted content leaked into HAR")
		}
	}
}

func TestReplayRestrictions(t *testing.T) {
	a := testApp(t)
	a.proxy(httptest.NewRecorder(), httptest.NewRequest("GET", "/v1/users/42", nil))
	e := a.history.records[0]
	in := replayInput{ID: e.ID, URL: e.URL, Method: "POST"}
	for _, tc := range []struct {
		method, url         string
		confirmed, safe, ok bool
	}{
		{"POST", e.URL, false, false, false},
		{"POST", e.URL, true, false, true},
		{"POST", e.URL, true, true, false},
		{"GET", "https://other.invalid/", false, false, false},
		{"GET", "https://other.invalid/", true, true, false},
		{"GET", e.URL, false, true, true},
	} {
		in.Method, in.URL, in.Confirmed, a.safeReplay = tc.method, tc.url, tc.confirmed, tc.safe
		_, err := a.replay(context.Background(), in)
		if (err == nil) != tc.ok {
			t.Errorf("unexpected replay result for %+v: %v", tc, err)
		}
	}
}

func TestConcurrentSnapshots(t *testing.T) {
	a := testApp(t)
	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			a.proxy(httptest.NewRecorder(), httptest.NewRequest("GET", "/v1/users/42", nil))
			a.state(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/state", nil))
		}()
	}
	wg.Wait()
	if len(a.history.records) != 12 {
		t.Fatalf("got %d records", len(a.history.records))
	}
}
