package main

import (
	"context"
	"embed"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"
)

//go:embed web/*
var web embed.FS

var version = "dev"

func respond(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(value)
}

func readInput(w http.ResponseWriter, r *http.Request, value any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<20))
	d.DisallowUnknownFields()
	if d.Decode(value) != nil || d.Decode(new(any)) != io.EOF {
		http.Error(w, "Invalid or oversized input", 400)
		return false
	}
	return true
}

func (a *app) state(w http.ResponseWriter, r *http.Request) {
	h := a.history
	h.mu.RLock()
	if r.URL.Query().Get("revision") == strconv.FormatUint(h.revision, 10) {
		h.mu.RUnlock()
		w.WriteHeader(http.StatusNoContent)
		return
	}
	list := h.listLocked()
	records := make([]metadata, len(list))
	for i, e := range list {
		records[i] = e.metadata
	}
	info := object{"revision": h.revision, "entries": records, "settings": h.cfg, "paused": h.paused, "proxy": a.proxyAddr, "warning": h.warning, "defaults": defaults, "hasReal": len(h.records) > 0,
		"version": version, "noBodies": a.noBodies, "safeReplay": a.safeReplay}
	h.mu.RUnlock()
	respond(w, info)
}

func (a *app) dashboard() http.Handler {
	mux := http.NewServeMux()
	files, _ := fs.Sub(web, "web")
	// Windows can associate .js with text/plain in the registry. The browser
	// requires a JavaScript MIME type for every module, including .mjs files.
	assets := http.FileServerFS(files)
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		switch path.Ext(r.URL.Path) {
		case ".js", ".mjs":
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		case ".css":
			w.Header().Set("Content-Type", "text/css; charset=utf-8")
		case ".svg":
			w.Header().Set("Content-Type", "image/svg+xml")
		case ".html", "":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
		}
		assets.ServeHTTP(w, r)
	})
	mux.HandleFunc("GET /api/state", a.state)
	mux.HandleFunc("GET /api/entries/{id}", func(w http.ResponseWriter, r *http.Request) {
		e := a.history.lookup(r.PathValue("id"))
		if e == nil {
			http.Error(w, "Interaction not found", 404)
			return
		}
		respond(w, e)
	})
	mux.HandleFunc("POST /api/settings", func(w http.ResponseWriter, r *http.Request) {
		var cfg settings
		if !readInput(w, r, &cfg) {
			return
		}
		cfg.Target = strings.TrimSpace(cfg.Target)
		cfg.Extra = normalizeFields(cfg.Extra)
		if len(cfg.Extra) > 100 || len(cfg.Target) > 4096 {
			http.Error(w, "Too many fields or URL too long", 400)
			return
		}
		if cfg.Target != "" {
			u, err := validateURL(cfg.Target)
			if err != nil || u.RawQuery != "" || u.ForceQuery || u.Host == a.proxyAddr || u.Host == a.uiAddr {
				http.Error(w, "Use an upstream HTTP(S) URL without credentials, query or fragment", 400)
				return
			}
		}
		if err := a.history.saveSettings(cfg); err != nil {
			http.Error(w, "Could not save settings", 500)
			return
		}
		w.WriteHeader(204)
	})
	mux.HandleFunc("POST /api/recording", func(w http.ResponseWriter, r *http.Request) {
		var data struct {
			Paused bool `json:"paused"`
		}
		if !readInput(w, r, &data) {
			return
		}
		h := a.history
		h.mu.Lock()
		h.paused = data.Paused
		h.revision++
		h.mu.Unlock()
		w.WriteHeader(204)
	})
	mux.HandleFunc("POST /api/bookmark", func(w http.ResponseWriter, r *http.Request) {
		var data struct {
			ID      string `json:"id"`
			Starred bool   `json:"starred"`
		}
		if !readInput(w, r, &data) {
			return
		}
		if !a.history.bookmark(data.ID, data.Starred) {
			http.Error(w, "Interaction not found", 404)
			return
		}
		w.WriteHeader(204)
	})
	mux.HandleFunc("POST /api/replay", func(w http.ResponseWriter, r *http.Request) {
		var data replayInput
		if !readInput(w, r, &data) {
			return
		}
		e, err := a.replay(r.Context(), data)
		if err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		respond(w, e)
	})
	mux.HandleFunc("POST /api/export", func(w http.ResponseWriter, r *http.Request) {
		var data struct {
			IDs []string `json:"ids"`
		}
		if !readInput(w, r, &data) {
			return
		}
		ids := map[string]bool{}
		for _, id := range data.IDs {
			ids[id] = true
		}
		h := a.history
		h.mu.RLock()
		entries := slices.Clone(h.listLocked())
		h.mu.RUnlock()
		entries = slices.DeleteFunc(entries, func(e *entry) bool { return !ids[e.ID] })
		if len(entries) == 0 {
			http.Error(w, "No matching traffic to export", 400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Disposition", `attachment; filename="ghosthttp.har"`)
		exportHAR(w, entries)
	})
	mux.HandleFunc("DELETE /api/history", func(w http.ResponseWriter, r *http.Request) {
		if err := a.history.clear(); err != nil {
			http.Error(w, "Could not clear all saved history", 500)
			return
		}
		w.WriteHeader(204)
	})
	_, port, _ := net.SplitHostPort(a.uiAddr)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		origin := r.Header.Get("Origin")
		if (r.Host != a.uiAddr && r.Host != "localhost:"+port) || (origin != "" && origin != "http://"+r.Host) || (strings.HasPrefix(r.URL.Path, "/api/") && r.Header.Get("X-GhostHTTP") != "1") {
			http.Error(w, "Local dashboard only", 403)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func openBrowser(address string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", address)
	case "darwin":
		cmd = exec.Command("open", address)
	default:
		cmd = exec.Command("xdg-open", address)
	}
	if err := cmd.Start(); err == nil {
		go cmd.Wait()
	}
}

func listen(port int) net.Listener {
	l, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		log.Fatal(err, ". Choose a different port with -ui or -proxy.")
	}
	return l
}

func main() {
	config, err := os.UserConfigDir()
	if err != nil {
		log.Fatal(err)
	}
	dir := flag.String("data", filepath.Join(config, "GhostHTTP"), "local history directory")
	ui := flag.Int("ui", 7070, "dashboard port (0 for a free port)")
	proxy := flag.Int("proxy", 8080, "HTTP proxy port (0 for a free port)")
	target := flag.String("target", "", "set and save an HTTP(S) reverse proxy target")
	noOpen := flag.Bool("no-open", false, "do not launch a browser")
	noBodies := flag.Bool("no-bodies", false, "never retain captured request or response bodies")
	safeReplay := flag.Bool("safe-replay", false, "allow replays only for GET, HEAD, and OPTIONS on the original origin")
	showVersion := flag.Bool("version", false, "print build version and platform")
	flag.Parse()
	if *showVersion {
		fmt.Printf("GhostHTTP %s %s/%s\n", version, runtime.GOOS, runtime.GOARCH)
		return
	}
	dashboardListener, proxyListener := listen(*ui), listen(*proxy)
	h, err := openHistory(*dir)
	if err != nil {
		log.Fatal(err)
	}
	if *target != "" {
		u, err := validateURL(*target)
		if err != nil || u.RawQuery != "" || u.ForceQuery {
			log.Fatal("Invalid target URL")
		}
		cfg := h.cfg
		cfg.Target = *target
		if err := h.saveSettings(cfg); err != nil {
			log.Fatal(err)
		}
	}
	a := newApp(h, proxyListener.Addr().String(), dashboardListener.Addr().String())
	a.noBodies, a.safeReplay = *noBodies, *safeReplay
	fmt.Printf("GhostHTTP\nDashboard  http://%s\nProxy      http://%s\nHistory    %s\nPress Ctrl+C to stop.\n", a.uiAddr, a.proxyAddr, *dir)
	uiServer := &http.Server{Handler: a.dashboard(), ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 90 * time.Second}
	proxyServer := &http.Server{Handler: http.HandlerFunc(a.proxy), ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 90 * time.Second}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()
	serve := func(s *http.Server, l net.Listener) {
		if err := s.Serve(l); err != nil && err != http.ErrServerClosed {
			log.Println(err)
			cancel()
		}
	}
	go serve(uiServer, dashboardListener)
	go serve(proxyServer, proxyListener)
	if !*noOpen {
		openBrowser("http://" + a.uiAddr)
	}
	<-ctx.Done()
	stop, done := context.WithTimeout(context.Background(), 5*time.Second)
	defer done()
	proxyServer.Shutdown(stop)
	uiServer.Shutdown(stop)
}
