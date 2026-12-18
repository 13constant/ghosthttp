package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// The sample origin never uses DNS or a network connection.
type sampleTransport struct{}

type example struct {
	method, path string
	code, ms     int
}

var examples = []example{
	{"GET", "/v1/users/42", 200, 124},
	{"POST", "/v1/orders", 201, 238},
	{"GET", "/v1/products", 200, 86},
	{"PATCH", "/v1/users/42", 200, 152},
	{"GET", "/v1/orders/1089", 404, 43},
	{"DELETE", "/v1/cart/items/3", 204, 67},
	{"GET", "/v1/analytics/summary", 200, 312},
	{"POST", "/v1/auth/login", 401, 94},
	{"PUT", "/v1/settings", 200, 178},
	{"GET", "/v1/notifications", 200, 108},
	{"GET", "/v2/users/42", 200, 103},
	{"POST", "/v1/cart/items", 201, 247},
	{"GET", "/v1/users", 200, 189},
	{"POST", "/v1/auth/refresh", 200, 164},
	{"GET", "/v1/orders", 200, 264},
	{"GET", "/v1/products/31", 200, 82},
	{"POST", "/v1/checkout", 500, 426},
	{"GET", "/v1/categories", 200, 35},
	{"GET", "/v1/cart", 200, 147},
	{"PUT", "/v1/users/42/avatar", 200, 131},
	{"GET", "/v1/products/18", 200, 91},
	{"GET", "/v1/reviews", 200, 179},
	{"GET", "/v1/settings", 200, 64},
	{"POST", "/v1/auth/login", 200, 128},
}

func sampleBody(path string, status int) string {
	const user = `{"id":42,"name":"Alex Morgan","email":"alex@example.com","role":"admin","active":true,"profile":{"avatar_url":"/avatars/42.png","timezone":"America/New_York","language":"en-US"},"teams":["engineering","design"],"created_at":"2025-03-12T09:24:00Z","last_login":"2026-05-18T14:32:08Z"}`
	switch status {
	case 204:
		return ""
	case 401:
		return `{"error":"Unauthorized","message":"Invalid email or password"}`
	case 404:
		return `{"error":"Not found","message":"Order 1089 does not exist"}`
	case 500:
		return `{"error":"Checkout unavailable","retry":true}`
	}
	switch path {
	case "/v1/users/42":
		return user
	case "/v2/users/42":
		return `{"id":"42","display_name":"Alex Morgan","email":"alex@example.com","role":"owner","active":true,"profile":{"avatar_url":"/avatars/42.png","timezone":"America/New_York","language":"en-US"},"teams":["engineering","design"],"created_at":"2025-03-12T09:24:00Z","last_login":"2026-05-18T14:32:08Z"}`
	case "/v1/users":
		return `{"data":[` + user + `],"total":1}`
	case "/v1/settings":
		return `{"theme":"dark","notifications":true,"locale":"en-US"}`
	case "/v1/analytics/summary":
		return `{"views":14820,"orders":384,"unique_visitors":2245,"daily":[324,518,683,471,356,261,421]}`
	case "/v1/orders":
		return `{"id":1090,"customer_id":42,"status":"pending","currency":"USD","total":129.99,"items":[{"product_id":31,"quantity":1}]}`
	case "/v1/auth/refresh", "/v1/auth/login":
		return `{"access_token":"[REDACTED]","expires_in":3600}`
	case "/v1/notifications":
		return `{"data":[{"id":27,"message":"Your order has shipped","read":false},{"id":23,"message":"Welcome, Alex!","read":true}]}`
	case "/v1/categories":
		return `{"data":["Audio","Keyboards","Displays","Accessories"]}`
	case "/v1/reviews":
		return `{"data":[{"product_id":31,"rating":5,"review":"Great sound!"}]}`
	case "/v1/cart", "/v1/cart/items":
		return `{"items":[{"product_id":31,"quantity":1}],"total":129.99}`
	case "/v1/products":
		var products []map[string]any
		for i, title := range []string{"Headphones", "Mechanical keyboard", "Studio monitor", "USB hub", "Desk lamp", "Webcam", "Mouse", "Laptop stand", "Speakers", "Microphone", "Audio interface", "Trackpad"} {
			products = append(products, map[string]any{"id": 31 + i, "name": title, "price": float64(12999-i*451) / 100, "available": i%4 != 1, "currency": "USD"})
		}
		b, _ := json.Marshal(products)
		return string(b)
	}
	if strings.HasPrefix(path, "/v1/products/") {
		return fmt.Sprintf(`{"id":%q,"available":true,"currency":"USD","price":129.99}`, strings.TrimPrefix(path, "/v1/products/"))
	}
	b, _ := json.Marshal(map[string]any{"ok": true, "path": path, "service": "GhostHTTP sample API"})
	return string(b)
}

func sampleResponse(path string, status int) (http.Header, string) {
	body := sampleBody(path, status)
	headers := http.Header{"Server": {"GhostHTTP Sample"}, "Cache-Control": {"no-store"}}
	if body != "" {
		headers.Set("Content-Type", "application/json; charset=utf-8")
	}
	return headers, body
}

func (sampleTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.Body != nil {
		_, _ = io.Copy(io.Discard, req.Body)
		req.Body.Close()
	}
	code := 200
	for _, ex := range examples {
		if ex.path == req.URL.Path && ex.method == req.Method {
			code = ex.code
			break
		}
	}
	h, b := sampleResponse(req.URL.Path, code)
	if req.Method == "HEAD" {
		b = ""
	}
	return &http.Response{StatusCode: code, Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1, Header: h, Body: io.NopCloser(strings.NewReader(b)), ContentLength: int64(len(b)), Request: req}, nil
}

func sampleEntries() []*entry {
	now := time.Now().UTC()
	ages := []int{2, 4, 6, 13, 22, 28, 42, 51, 84, 88, 91, 93, 96, 108, 120, 157, 176, 184, 185, 189, 203, 215, 246, 255}
	var result []*entry
	// Give the endpoint view enough history to demonstrate a tail latency
	// spike, recovery, and a few intermittent checkout failures.
	for i := 0; i < len(examples)*10; i++ {
		round, index := i/len(examples), i%len(examples)
		ex := examples[index]
		age := ages[index] + round*270
		if round > 0 {
			ex.ms = 30 + (ex.ms*(i*17%95+41))/100
			if ex.path == "/v1/checkout" {
				if round < 3 {
					ex.ms += 850
				} else {
					ex.code = 200
				}
			}
			if ex.code == 401 && round != 4 {
				ex.code = 200
			}
		}
		id := fmt.Sprintf("sample-%02d", i+1)
		h, b := sampleResponse(ex.path, ex.code)
		rh := http.Header{"Accept": {"application/json"}, "Authorization": {masked}, "User-Agent": {"GhostHTTP/1.0"}}
		rh.Set("Traceparent", fmt.Sprintf("00-482dc8fd616339c5%016x-%016x-01", 0x82ffd254e+uint64(i/3), 0x28190ae0+i))
		h.Set("X-Request-Id", fmt.Sprintf("req-%08x", 0xa41232+i))
		body := ""
		redacted := 1
		switch ex.method {
		case "POST", "PUT", "PATCH":
			rh.Set("Content-Type", "application/json")
			body = `{"user_id":42}`
			switch ex.path {
			case "/v1/orders", "/v1/cart/items":
				body = `{"product_id":31,"quantity":1}`
			case "/v1/auth/login":
				body = `{"email":"alex@example.com","password":"[REDACTED]"}`
				redacted++
			case "/v1/users/42":
				body = `{"name":"Alex Morgan"}`
			case "/v1/settings":
				body = sampleBody(ex.path, 200)
			}
		}
		if strings.Contains(b, masked) {
			redacted++
		}
		result = append(result, &entry{
			metadata: metadata{ID: id, Started: now.Add(-time.Duration(age) * time.Second), Method: ex.method, URL: sampleOrigin + ex.path, Status: ex.code, Duration: float64(ex.ms), Size: int64(len(b)), Redactions: redacted, Starred: i == 1 || i == 6, Demo: true},
			Request:  message{Headers: rh, Body: body, Size: int64(len(body)), Protocol: "HTTP/1.1"},
			Response: message{Headers: h, Body: b, Size: int64(len(b)), Protocol: "HTTP/1.1"},
			Timings:  &timings{Acquire: 12, Send: 3, Wait: float64(ex.ms - 23), Receive: 8},
		})
		result[len(result)-1].correlate()
	}
	return result
}
