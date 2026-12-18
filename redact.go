package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"
)

const maxBody = 1 << 20
const masked = "[REDACTED]"

var defaults = []string{
	"authorization", "proxy-authorization", "cookie", "set-cookie", "password", "passwd", "passphrase", "pwd",
	"api-key", "auth", "token", "secret", "session", "session-id", "jwt", "private-key", "client-key", "signature", "credential",
	"access-key", "access-key-id", "key", "csrf", "xsrf", "ssn", "card-number", "credit-card", "cvv", "cvc", "pin", "otp",
	"authentication-info", "proxy-authentication-info", "refresh-token", "id-token", "security-code",
}

type redactor struct {
	fields map[string]bool
	count  int
	nested int
}

func canonical(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, s)
}

func newRedactor(extra []string) *redactor {
	r := &redactor{fields: map[string]bool{}}
	for _, list := range [][]string{defaults, extra} {
		for _, key := range list {
			r.fields[canonical(key)] = true
		}
	}
	return r
}

func (r *redactor) sensitive(name string) bool {
	key := canonical(name)
	if r.fields[key] {
		return true
	}
	for _, suffix := range []string{"token", "apikey", "authorization", "password", "secret", "signature", "sessionid", "privatekey", "accesskey", "credential", "cookie"} {
		if strings.HasSuffix(key, suffix) {
			return true
		}
	}
	for _, part := range strings.FieldsFunc(name, func(c rune) bool { return !unicode.IsLetter(c) && !unicode.IsDigit(c) }) {
		if len(part) > 2 && r.fields[strings.ToLower(part)] {
			return true
		}
	}
	return false
}

func (r *redactor) mask() string { r.count++; return masked }

var bearer = regexp.MustCompile(`(?i)\b(bearer|basic)\s+[^\s"',;]+`)
var assignment = regexp.MustCompile(`(?i)([a-z0-9_\-\.]+)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s&,;]+)`)

func (r *redactor) text(s string) string {
	// APIs often echo a request URL or a JSON document inside a string.
	// Bound nested decoding, and omit the value if the limit is reached.
	trim := strings.TrimSpace(s)
	if strings.HasPrefix(trim, "{") || strings.HasPrefix(trim, "[") {
		if trim == masked {
			return s
		}
		if r.nested >= 4 {
			return r.mask()
		}
		r.nested++
		clean, omitted := r.body([]byte(s), http.Header{"Content-Type": {"application/json"}})
		r.nested--
		if omitted != "" {
			return r.mask()
		}
		return clean
	}
	if strings.HasPrefix(trim, "https://") || strings.HasPrefix(trim, "http://") {
		if r.nested >= 4 {
			return r.mask()
		}
		u, err := url.Parse(trim)
		if err != nil {
			return r.mask()
		}
		r.nested++
		before := r.count
		clean := r.address(u)
		r.nested--
		if before != r.count {
			return clean
		}
	}
	s = bearer.ReplaceAllStringFunc(s, func(string) string { return r.mask() })
	return assignment.ReplaceAllStringFunc(s, func(pair string) string {
		name := strings.TrimSpace(pair[:strings.IndexAny(pair, ":=")])
		if r.sensitive(name) {
			return name + "=" + r.mask()
		}
		return pair
	})
}

// Preserve the original ordering, escaping and duplicate keys of query strings.
func (r *redactor) form(raw string) string {
	if raw == "" {
		return ""
	}
	parts := strings.Split(raw, "&")
	for i, p := range parts {
		key, value, has := strings.Cut(p, "=")
		k, ke := url.QueryUnescape(key)
		v, ve := url.QueryUnescape(value)
		if ke != nil || ve != nil || strings.Contains(p, ";") {
			parts[i] = url.QueryEscape(r.mask())
			continue
		}
		if !has {
			continue
		}
		if r.sensitive(k) {
			parts[i] = key + "=" + url.QueryEscape(r.mask())
		} else if clean := r.text(v); clean != v {
			parts[i] = key + "=" + url.QueryEscape(clean)
		}
	}
	return strings.Join(parts, "&")
}

func (r *redactor) address(u *url.URL) string {
	safe := *u
	if safe.User != nil || safe.Fragment != "" {
		r.count++
	}
	safe.User = nil
	safe.Fragment = ""
	safe.RawQuery = r.form(safe.RawQuery)
	return safe.String()
}

func (r *redactor) headers(h http.Header) http.Header {
	safe := make(http.Header, len(h))
	for k, values := range h {
		for _, v := range values {
			switch {
			case r.sensitive(k):
				v = r.mask()
			case strings.EqualFold(k, "Location") || strings.EqualFold(k, "Referer") || strings.EqualFold(k, "Content-Location"):
				if u, err := url.Parse(v); err == nil {
					v = r.address(u)
				} else {
					v = r.mask()
				}
			default:
				v = r.text(v)
			}
			safe.Add(k, v)
		}
	}
	return safe
}

func (r *redactor) jsonValue(v any) any {
	switch x := v.(type) {
	case map[string]any:
		for k, y := range x {
			if r.sensitive(k) {
				x[k] = r.mask()
			} else {
				x[k] = r.jsonValue(y)
			}
		}
	case []any:
		for i, y := range x {
			x[i] = r.jsonValue(y)
		}
	case string:
		return r.text(x)
	}
	return v
}

func (r *redactor) body(data []byte, h http.Header) (string, string) {
	if len(data) == 0 {
		return "", ""
	}
	if len(data) > maxBody {
		return "", "Body exceeds 1 MiB"
	}
	switch strings.ToLower(strings.TrimSpace(h.Get("Content-Encoding"))) {
	case "", "identity":
	case "gzip":
		z, err := gzip.NewReader(bytes.NewReader(data))
		if err != nil {
			return "", "Invalid gzip data"
		}
		defer z.Close()
		data, err = io.ReadAll(io.LimitReader(z, maxBody+1))
		if err != nil || len(data) > maxBody {
			return "", "Invalid or oversized gzip data"
		}
	default:
		return "", "Unsupported content encoding"
	}
	ct, _, _ := mime.ParseMediaType(h.Get("Content-Type"))
	trim := bytes.TrimSpace(data)
	if len(trim) == 0 {
		return "", ""
	}
	if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return "", "Binary content"
	}
	if strings.Contains(ct, "json") || trim[0] == '{' || trim[0] == '[' {
		if !json.Valid(data) {
			return "", "Invalid JSON"
		}
		d := json.NewDecoder(bytes.NewReader(data))
		d.UseNumber()
		var v any
		if d.Decode(&v) != nil {
			return "", "Invalid JSON"
		}
		before := r.count
		v = r.jsonValue(v)
		if before == r.count {
			return string(data), ""
		}
		clean, err := json.Marshal(v)
		if err != nil {
			return "", "Could not redact JSON"
		}
		return string(clean), ""
	}
	switch ct {
	case "application/x-www-form-urlencoded":
		return r.form(string(data)), ""
	case "text/plain", "":
		return r.text(string(data)), ""
	default:
		return "", "Unsupported media type"
	}
}

// The stream always passes through. Only a bounded inspection copy is kept.
type tap struct {
	io.ReadCloser
	mu     sync.Mutex
	data   []byte
	n      int64
	failed bool
	omit   bool
}

func (t *tap) Read(p []byte) (int, error) {
	n, err := t.ReadCloser.Read(p)
	t.mu.Lock()
	defer t.mu.Unlock()
	t.n += int64(n)
	if !t.omit && t.n <= maxBody {
		t.data = append(t.data, p[:n]...)
	} else {
		t.data = nil
	}
	if err != nil && err != io.EOF {
		t.failed = true
	}
	return n, err
}

func (r *redactor) message(h http.Header, proto string, t *tap) message {
	m := message{Headers: r.headers(h), Protocol: proto}
	if t == nil {
		return m
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	m.Size = t.n
	switch {
	case t.omit && t.n > 0:
		m.Omitted = "Body recording disabled"
	case t.failed:
		m.Omitted = "Incomplete body"
	case t.n > maxBody:
		m.Omitted = "Body exceeds 1 MiB"
	default:
		m.Body, m.Omitted = r.body(t.data, h)
	}
	return m
}
