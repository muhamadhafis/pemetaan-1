package sse

import (
	"testing"
	"time"

	"monitoring/backend/internal/auth"
)

func TestBroadcastRespectsRegionalRBAC(t *testing.T) {
	hub := NewHub("")

	jabar := "32"
	lvl1 := int16(1)
	subVer := &subscriber{
		principal: auth.Principal{Role: "verifikator"},
		ch:        make(chan []byte, 4),
	}
	subJabar := &subscriber{
		principal: auth.Principal{
			Role:                "pelapor",
			AssignedRegionCode:  &jabar,
			AssignedRegionLevel: &lvl1,
		},
		ch: make(chan []byte, 4),
	}

	hub.mu.Lock()
	hub.subs[subVer] = struct{}{}
	hub.subs[subJabar] = struct{}{}
	hub.mu.Unlock()

	// Event di Jawa Timur (35) — hanya Verifikator yang boleh menerima
	jatimEvent := EventPayload{
		Entity:       "report",
		Action:       "insert",
		Code:         "LAP-2026-000001",
		Status:       "baru",
		ProvinceCode: "35",
	}
	hub.broadcast(jatimEvent, []byte(`{"province_code":"35"}`))

	select {
	case <-subVer.ch:
	case <-time.After(100 * time.Millisecond):
		t.Fatal("verifikator should receive Jawa Timur event")
	}

	select {
	case <-subJabar.ch:
		t.Fatal("pelapor Jawa Barat must NOT receive Jawa Timur SSE event")
	case <-time.After(30 * time.Millisecond):
	}

	// Event di Jawa Barat (32) — keduanya menerima
	jabarEvent := EventPayload{
		Entity:       "mapped_area",
		Action:       "insert",
		Code:         "MAP-2026-000001",
		Status:       "diajukan",
		ProvinceCode: "32",
	}
	hub.broadcast(jabarEvent, []byte(`{"province_code":"32"}`))

	for name, ch := range map[string]chan []byte{"verifikator": subVer.ch, "pelapor_jabar": subJabar.ch} {
		select {
		case <-ch:
		case <-time.After(100 * time.Millisecond):
			t.Fatalf("%s should receive Jawa Barat event", name)
		}
	}
}
