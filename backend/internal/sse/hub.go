package sse

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"

	"monitoring/backend/internal/auth"
)

type EventPayload struct {
	Entity       string  `json:"entity"`
	Action       string  `json:"action"`
	ID           string  `json:"id"`
	Code         string  `json:"code"`
	Status       string  `json:"status"`
	ProvinceCode string  `json:"province_code"`
	RegencyCode  *string `json:"regency_code"`
	DistrictCode *string `json:"district_code"`
	VillageCode  *string `json:"village_code"`
	At           string  `json:"at"`
}

type subscriber struct {
	principal auth.Principal
	ch        chan []byte
}

type Hub struct {
	dbURL string
	mu    sync.RWMutex
	subs  map[*subscriber]struct{}
}

func NewHub(dbURL string) *Hub {
	return &Hub{
		dbURL: dbURL,
		subs:  make(map[*subscriber]struct{}),
	}
}

// Run maintains a dedicated PostgreSQL LISTEN connection with automatic reconnect.
func (h *Hub) Run(ctx context.Context) {
	backoff := time.Second
	for {
		if ctx.Err() != nil {
			return
		}
		err := h.listenOnce(ctx)
		if ctx.Err() != nil {
			return
		}
		slog.Warn("sse postgres listener disconnected, retrying", "err", err, "backoff", backoff)
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		if backoff < 15*time.Second {
			backoff *= 2
		}
	}
}

func (h *Hub) listenOnce(ctx context.Context) error {
	conn, err := pgx.Connect(ctx, h.dbURL)
	if err != nil {
		return err
	}
	defer conn.Close(context.Background())

	if _, err := conn.Exec(ctx, "LISTEN monitoring_events"); err != nil {
		return err
	}
	slog.Info("sse listening on postgresql channel monitoring_events")

	for {
		notification, err := conn.WaitForNotification(ctx)
		if err != nil {
			return err
		}
		var ev EventPayload
		if err := json.Unmarshal([]byte(notification.Payload), &ev); err != nil {
			continue
		}
		h.broadcast(ev, []byte(notification.Payload))
	}
}

func (h *Hub) broadcast(ev EventPayload, raw []byte) {
	h.mu.RLock()
	defer h.mu.RUnlock()

	for sub := range h.subs {
		if !sub.principal.AllowsRegion(ev.ProvinceCode, ev.RegencyCode, ev.DistrictCode, ev.VillageCode) {
			continue
		}
		select {
		case sub.ch <- raw:
		default:
			// Slow consumer: drop event rather than blocking other listeners
		}
	}
}

func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	p, ok := auth.FromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	sub := &subscriber{
		principal: p,
		ch:        make(chan []byte, 32),
	}
	h.mu.Lock()
	h.subs[sub] = struct{}{}
	h.mu.Unlock()

	defer func() {
		h.mu.Lock()
		delete(h.subs, sub)
		h.mu.Unlock()
	}()

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	_, _ = fmt.Fprint(w, "retry: 3000\n: connected\n\n")
	flusher.Flush()

	ticker := time.NewTicker(25 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case payload := <-sub.ch:
			_, _ = fmt.Fprintf(w, "event: monitoring\ndata: %s\n\n", payload)
			flusher.Flush()
		case <-ticker.C:
			_, _ = fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}
