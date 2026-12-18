package main

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"net/http/httptrace"
	"regexp"
	"strings"
	"sync"
	"time"
)

// All four intervals are disjoint. Acquiring a connection includes pool wait,
// DNS, TCP and TLS when necessary. Wait starts after the request is written.
type timings struct {
	Acquire float64 `json:"acquire"`
	Send    float64 `json:"send"`
	Wait    float64 `json:"wait"`
	Receive float64 `json:"receive"`
	Reused  bool    `json:"reused"`
}

type observation struct {
	mu                            sync.Mutex
	start, connected, sent, first time.Time
	reused                        bool
}

func (o *observation) context(ctx context.Context) context.Context {
	return httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{
		GotConn: func(info httptrace.GotConnInfo) {
			o.mu.Lock()
			defer o.mu.Unlock()
			o.connected = time.Now()
			o.reused = info.Reused
			o.sent, o.first = time.Time{}, time.Time{}
		},
		WroteRequest: func(info httptrace.WroteRequestInfo) {
			if info.Err == nil {
				o.mu.Lock()
				o.sent = time.Now()
				o.mu.Unlock()
			}
		},
		GotFirstResponseByte: func() {
			o.mu.Lock()
			o.first = time.Now()
			o.mu.Unlock()
		},
	})
}

func (o *observation) phases(end time.Time) *timings {
	o.mu.Lock()
	defer o.mu.Unlock()
	// A transport error or a custom RoundTripper may have no complete trace.
	if o.connected.IsZero() || o.sent.IsZero() || o.first.IsZero() {
		return nil
	}
	stamp := func(t time.Time) int64 { return t.Sub(o.start).Microseconds() }
	total := stamp(end)
	first := min(stamp(o.first), total)
	send := min(stamp(o.sent), first)
	connected := min(stamp(o.connected), send)
	ms := func(d int64) float64 { return float64(d) / 1000 }
	return &timings{ms(connected), ms(send - connected), ms(first - send), ms(total - first), o.reused}
}

var parentPattern = regexp.MustCompile(`(?i)^[0-9a-f]{2}-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$`)
var idPattern = regexp.MustCompile(`^[a-zA-Z0-9._:/-]{1,128}$`)

// Only index values from sanitized headers. Never restore a redacted value
// from the original request, including when a custom redaction rule is set.
func (e *entry) correlate() {
	for _, h := range []http.Header{e.Request.Headers, e.Response.Headers} {
		if m := parentPattern.FindStringSubmatch(h.Get("Traceparent")); e.TraceID == "" && len(m) > 0 && m[1] != strings.Repeat("0", 32) {
			e.TraceID = strings.ToLower(m[1])
		}
		for _, key := range []string{"X-Request-Id", "X-Correlation-Id"} {
			if id := h.Get(key); e.RequestID == "" && idPattern.MatchString(id) {
				e.RequestID = id
			}
		}
	}
}

func failureReason(err error) string {
	var dns *net.DNSError
	var cert *tls.CertificateVerificationError
	var netErr net.Error
	switch {
	case errors.As(err, &dns):
		return "DNS resolution failed"
	case errors.As(err, &cert):
		return "TLS certificate verification failed"
	case errors.As(err, &netErr) && netErr.Timeout():
		return "Upstream timed out"
	case errors.Is(err, context.Canceled):
		return "Request canceled"
	default:
		return "Upstream connection failed"
	}
}
