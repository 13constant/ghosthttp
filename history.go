package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

const maxEntries = 1000
const historyBytes = 64 << 20

type metadata struct {
	ID         string    `json:"id"`
	Started    time.Time `json:"started"`
	Method     string    `json:"method"`
	URL        string    `json:"url"`
	Status     int       `json:"status"`
	Duration   float64   `json:"duration"`
	Size       int64     `json:"size"`
	Redactions int       `json:"redactions"`
	Starred    bool      `json:"starred"`
	Parent     string    `json:"parent,omitempty"`
	Demo       bool      `json:"demo,omitempty"`
	TraceID    string    `json:"traceId,omitempty"`
	RequestID  string    `json:"requestId,omitempty"`
	Failure    string    `json:"failure,omitempty"`
}

type message struct {
	Headers  http.Header `json:"headers"`
	Body     string      `json:"body"`
	Omitted  string      `json:"omitted,omitempty"`
	Size     int64       `json:"size"`
	Protocol string      `json:"protocol"`
}

type entry struct {
	metadata
	Request  message  `json:"request"`
	Response message  `json:"response"`
	Timings  *timings `json:"timings,omitempty"`
	bytes    int
}

type settings struct {
	Target      string   `json:"target"`
	Extra       []string `json:"extra"`
	HideSamples bool     `json:"hideSamples"`
	OmitBodies  bool     `json:"omitBodies"`
}

type history struct {
	mu       sync.RWMutex
	dir      string
	cfg      settings
	paused   bool
	revision uint64
	warning  string
	records  []*entry
	samples  []*entry
	total    int
}

func newID() string {
	var buf [12]byte
	if _, err := rand.Read(buf[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(buf[:])
}

func openHistory(dir string) (*history, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	h := &history{dir: dir, revision: uint64(time.Now().UnixMilli()), samples: sampleEntries()}
	if b, err := os.ReadFile(filepath.Join(dir, "settings.json")); err == nil {
		if err := json.Unmarshal(b, &h.cfg); err != nil {
			return nil, fmt.Errorf("settings: %w", err)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	files, err := filepath.Glob(filepath.Join(dir, "capture-*.json"))
	if err != nil {
		return nil, err
	}
	for _, f := range files {
		b, err := os.ReadFile(f)
		var e entry
		if err != nil || json.Unmarshal(b, &e) != nil || !validRecord(&e) || filepath.Base(f) != "capture-"+e.ID+".json" {
			h.warning = "Some history files could not be loaded."
			continue
		}
		e.bytes = len(b)
		h.total += len(b)
		h.records = append(h.records, &e)
	}
	slices.SortFunc(h.records, func(a, b *entry) int { return b.Started.Compare(a.Started) })
	h.trim()
	return h, nil
}

func validRecord(e *entry) bool {
	if e.Demo || len(e.ID) != 24 {
		return false
	}
	_, err := hex.DecodeString(e.ID)
	_, urlErr := validateURL(e.URL)
	return err == nil && urlErr == nil
}

func (h *history) persist(name string, value any) (int, error) {
	data, err := json.Marshal(value)
	if err != nil {
		return 0, err
	}
	temp, err := os.CreateTemp(h.dir, ".pending-")
	if err != nil {
		return 0, err
	}
	defer os.Remove(temp.Name())
	_, err = temp.Write(data)
	if closeErr := temp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return 0, err
	}
	return len(data), os.Rename(temp.Name(), filepath.Join(h.dir, name))
}

func (h *history) saveSettings(cfg settings) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, err := h.persist("settings.json", cfg); err != nil {
		return err
	}
	h.cfg = cfg
	h.revision++
	return nil
}

func (h *history) config() (settings, bool) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.cfg, h.paused
}

func (h *history) saveEntry(e *entry) {
	n, err := h.persist("capture-"+e.ID+".json", e)
	if err != nil {
		h.warning = "Could not save history to disk. New captures may only be available in memory."
		n = len(e.Request.Body) + len(e.Response.Body) + len(e.URL) + 1024
	}
	h.total += n - e.bytes
	e.bytes = n
}

func (h *history) remove(e *entry) error {
	err := os.Remove(filepath.Join(h.dir, "capture-"+e.ID+".json"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func (h *history) trim() {
	for len(h.records) > maxEntries || h.total > historyBytes {
		i := len(h.records) - 1
		e := h.records[i]
		if err := h.remove(e); err != nil {
			h.warning = "Could not remove expired history files."
		}
		h.total -= e.bytes
		h.records[i] = nil
		h.records = h.records[:i]
	}
}

// Entries are immutable after publication. Readers can safely encode snapshots
// while a new capture arrives or a bookmark is changed.
func (h *history) add(e *entry) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if e.Demo {
		h.samples = append([]*entry{e}, h.samples...)
		if len(h.samples) > 300 {
			h.samples = h.samples[:300]
		}
	} else {
		h.saveEntry(e)
		h.records = append([]*entry{e}, h.records...)
		h.trim()
	}
	h.revision++
}

func (h *history) listLocked() []*entry {
	if len(h.records) == 0 && !h.cfg.HideSamples && h.cfg.Target == "" {
		return h.samples
	}
	return h.records
}

func (h *history) lookup(id string) *entry {
	h.mu.RLock()
	defer h.mu.RUnlock()
	for _, e := range h.listLocked() {
		if e.ID == id {
			return e
		}
	}
	return nil
}

func (h *history) bookmark(id string, starred bool) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	list := h.listLocked()
	for i, e := range list {
		if e.ID == id {
			next := *e
			next.Starred = starred
			if !next.Demo {
				h.saveEntry(&next)
			}
			list[i] = &next
			h.revision++
			return true
		}
	}
	return false
}

func (h *history) clear() error {
	h.mu.Lock()
	defer h.mu.Unlock()
	cfg := h.cfg
	cfg.HideSamples = true
	if _, err := h.persist("settings.json", cfg); err != nil {
		return err
	}
	h.cfg = cfg
	h.revision++
	h.warning = ""
	var failed []*entry
	for _, e := range h.records {
		if err := h.remove(e); err != nil {
			failed = append(failed, e)
		} else {
			h.total -= e.bytes
		}
	}
	h.records = failed
	h.samples = sampleEntries()
	if len(failed) > 0 {
		return errors.New("some history files could not be removed")
	}
	return nil
}

func normalizeFields(keys []string) []string {
	var out []string
	for _, key := range keys {
		if key = strings.TrimSpace(key); key != "" && !slices.Contains(out, key) {
			out = append(out, key)
		}
	}
	return out
}
