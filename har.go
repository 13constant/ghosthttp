package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"slices"
)

type object = map[string]any

func pairs(values map[string][]string) []object {
	result := []object{}
	var keys []string
	for k := range values {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	for _, k := range keys {
		for _, v := range values[k] {
			result = append(result, object{"name": k, "value": v})
		}
	}
	return result
}

func harEntry(e *entry) object {
	u, _ := url.Parse(e.URL)
	q := e.Request
	r := e.Response
	req := object{
		"method": e.Method, "url": e.URL, "httpVersion": q.Protocol,
		"headers": pairs(q.Headers), "queryString": pairs(u.Query()), "cookies": []object{},
		"headersSize": -1, "bodySize": q.Size,
	}
	if q.Body != "" {
		req["postData"] = object{"mimeType": q.Headers.Get("Content-Type"), "text": q.Body}
	}
	if q.Omitted != "" {
		req["comment"] = q.Omitted
	}
	content := object{"size": len(r.Body), "mimeType": r.Headers.Get("Content-Type"), "text": r.Body}
	if r.Omitted != "" {
		content["comment"] = r.Omitted
		content["size"] = r.Size
	}
	resp := object{
		"status": e.Status, "statusText": http.StatusText(e.Status), "httpVersion": r.Protocol,
		"headers": pairs(r.Headers), "redirectURL": r.Headers.Get("Location"), "cookies": []object{},
		"content": content, "headersSize": -1, "bodySize": r.Size,
	}
	phases := object{"send": 0, "wait": e.Duration, "receive": 0}
	if t := e.Timings; t != nil {
		phases = object{"blocked": t.Acquire, "send": t.Send, "wait": t.Wait, "receive": t.Receive}
	}
	return object{
		"startedDateTime": e.Started, "time": e.Duration, "request": req, "response": resp,
		"cache": object{}, "timings": phases,
		"_ghostId": e.ID, "_replayOf": e.Parent, "_redactions": e.Redactions,
	}
}

func exportHAR(w io.Writer, entries []*entry) {
	v, _ := json.Marshal(version)
	io.WriteString(w, `{"log":{"version":"1.2","creator":{"name":"GhostHTTP","version":`+string(v)+`},"entries":[`)
	enc := json.NewEncoder(w)
	for i := len(entries) - 1; i >= 0; i-- {
		if i < len(entries)-1 {
			io.WriteString(w, ",")
		}
		if err := enc.Encode(harEntry(entries[i])); err != nil {
			return
		}
	}
	io.WriteString(w, `]}}`)
}
