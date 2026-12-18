package main

import (
	"context"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"
)

const sampleOrigin = "http://api.ghost.test"

type app struct {
	history              *history
	transport            http.RoundTripper
	proxyAddr, uiAddr    string
	noBodies, safeReplay bool
}

func newApp(h *history, proxy, ui string) *app {
	dialer := net.Dialer{Timeout: 12 * time.Second, KeepAlive: 30 * time.Second}
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.Proxy = nil
	t.DisableCompression = true
	t.ResponseHeaderTimeout = 45 * time.Second
	t.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := dialer.DialContext(ctx, network, addr)
		if err != nil {
			return nil, err
		}
		remote := conn.RemoteAddr().String()
		if remote == proxy || remote == ui {
			conn.Close()
			return nil, errors.New("cannot proxy to GhostHTTP")
		}
		return conn, nil
	}
	return &app{history: h, transport: t, proxyAddr: proxy, uiAddr: ui}
}

func validateURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.Fragment != "" || strings.ContainsAny(raw, "\r\n\t ") {
		return nil, errors.New("enter an absolute HTTP or HTTPS URL without credentials, spaces or a fragment")
	}
	return u, nil
}

func (a *app) proxy(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodConnect {
		http.Error(w, "HTTPS tunnels are opaque. Configure your HTTPS API as the reverse proxy target in GhostHTTP.", http.StatusNotImplemented)
		return
	}
	cfg, paused := a.history.config()
	dest := r.URL
	if !dest.IsAbs() {
		target := cfg.Target
		if target == "" {
			target = sampleOrigin
		}
		base, err := validateURL(target)
		if err != nil {
			http.Error(w, "Invalid upstream target", 502)
			return
		}
		// SetURL joins a configured base path without letting a path change the origin.
		destRequest := &httputil.ProxyRequest{Out: r.Clone(r.Context())}
		destRequest.SetURL(base)
		dest = destRequest.Out.URL
	}
	if _, err := validateURL(dest.String()); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	a.forward(w, r, dest, cfg, !paused, nil)
}

func (a *app) forward(w http.ResponseWriter, req *http.Request, dest *url.URL, cfg settings, record bool, parent *entry) *entry {
	start := time.Now()
	trace := observation{start: start}
	ctx := req.Context()
	if record {
		ctx = trace.context(ctx)
	}
	req = req.Clone(ctx)
	omit := cfg.OmitBodies || a.noBodies
	failure := ""
	var incoming, outgoing *tap
	var responseHeaders http.Header
	proto := "HTTP/1.1"
	status := http.StatusBadGateway
	if record && req.Body != nil && req.Body != http.NoBody {
		incoming = &tap{ReadCloser: req.Body, omit: omit}
		req.Body = incoming
	}
	transport := a.transport
	if dest.Scheme+"://"+dest.Host == sampleOrigin {
		transport = sampleTransport{}
	}
	rp := httputil.ReverseProxy{
		Transport: transport,
		ErrorLog:  log.New(io.Discard, "", 0),
		Rewrite: func(p *httputil.ProxyRequest) {
			u := *dest
			p.Out.URL = &u
			p.Out.Host = u.Host
			p.Out.Header.Del("Proxy-Authorization")
		},
		ModifyResponse: func(resp *http.Response) error {
			if resp.StatusCode == http.StatusSwitchingProtocols {
				return errors.New("upgrades are unsupported")
			}
			if record {
				status = resp.StatusCode
				proto = resp.Proto
				responseHeaders = resp.Header.Clone()
				outgoing = &tap{ReadCloser: resp.Body, omit: omit}
				resp.Body = outgoing
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			// Upstream errors can include URLs, credentials and DNS details.
			failure = failureReason(err)
			msg := "GhostHTTP: " + failure + ".\n"
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.WriteHeader(502)
			io.WriteString(w, msg)
			responseHeaders = w.Header().Clone()
			outgoing = &tap{data: []byte(msg), n: int64(len(msg)), omit: omit}
		},
	}
	rp.ServeHTTP(w, req)
	if !record {
		return nil
	}
	end := time.Now()
	elapsed := float64(end.Sub(start).Microseconds()) / 1000
	red := newRedactor(cfg.Extra)
	e := &entry{metadata: metadata{
		ID: newID(), Started: start.UTC(), Method: req.Method, URL: red.address(dest), Status: status, Duration: elapsed,
	}}
	if parent != nil {
		e.Parent = parent.ID
		e.Demo = parent.Demo
	}
	e.Request = red.message(req.Header, req.Proto, incoming)
	if req.ContentLength > 0 && e.Request.Size < req.ContentLength {
		e.Request.Body = ""
		e.Request.Omitted = "Incomplete request"
	}
	e.Response = red.message(responseHeaders, proto, outgoing)
	e.Size = e.Response.Size
	e.Redactions = red.count
	e.Failure = failure
	e.Timings = trace.phases(end)
	e.correlate()
	a.history.add(e)
	return e
}

type sink struct{ header http.Header }

func (s sink) Header() http.Header         { return s.header }
func (s sink) WriteHeader(int)             {}
func (s sink) Write(b []byte) (int, error) { return len(b), nil }

type replayInput struct {
	ID        string      `json:"id"`
	URL       string      `json:"url"`
	Method    string      `json:"method"`
	Headers   http.Header `json:"headers"`
	Body      string      `json:"body"`
	Confirmed bool        `json:"confirmed"`
}

func (a *app) replay(ctx context.Context, in replayInput) (*entry, error) {
	parent := a.history.lookup(in.ID)
	if parent == nil {
		return nil, errors.New("original interaction is no longer available")
	}
	dest, err := validateURL(in.URL)
	if err != nil {
		return nil, err
	}
	if parent.Demo && dest.Scheme+"://"+dest.Host != sampleOrigin {
		return nil, errors.New("sample replays use api.ghost.test only. Set a proxy target to capture your API")
	}
	if hasRedaction(in.URL) || hasRedaction(in.Body) {
		return nil, errors.New("replace or remove the redacted values before replaying")
	}
	if len(in.Body) > maxBody {
		return nil, errors.New("replay body exceeds 1 MiB")
	}
	if in.Method == "" || strings.EqualFold(in.Method, "CONNECT") {
		return nil, errors.New("invalid replay method")
	}
	original, err := validateURL(parent.URL)
	if err != nil {
		return nil, err
	}
	crossOrigin := dest.Scheme != original.Scheme || !strings.EqualFold(dest.Host, original.Host)
	mutation := in.Method != "GET" && in.Method != "HEAD" && in.Method != "OPTIONS"
	if mutation || crossOrigin {
		if a.safeReplay {
			return nil, errors.New("safe replay only allows GET, HEAD or OPTIONS on the original origin")
		}
		if !parent.Demo && !in.Confirmed {
			return nil, errors.New("confirm the method and destination before sending")
		}
	}
	if parent.Request.Omitted != "" && in.Body == "" {
		return nil, errors.New("supply the omitted request body before replaying")
	}
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, in.Method, in.URL, strings.NewReader(in.Body))
	if err != nil {
		return nil, errors.New("invalid method or URL")
	}
	for name, values := range in.Headers {
		switch strings.ToLower(name) {
		case "host", "content-length", "content-encoding", "connection", "transfer-encoding", "proxy-authorization", "upgrade", "trailer", "expect":
			continue
		}
		for _, value := range values {
			if strings.ContainsAny(value, "\r\n") || hasRedaction(value) {
				return nil, errors.New("remove or replace redacted headers and check header values")
			}
			req.Header.Add(name, value)
		}
	}
	cfg, _ := a.history.config()
	return a.forward(sink{make(http.Header)}, req, dest, cfg, true, parent), nil
}

func hasRedaction(value string) bool {
	if strings.Contains(value, masked) {
		return true
	}
	decoded, _ := url.QueryUnescape(value)
	return strings.Contains(decoded, masked)
}
