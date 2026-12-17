import { useEffect, useRef, useState } from "react";
import { Loader2, MapPin, Navigation, Search, X } from "lucide-react";
import { api } from "@/api/client";
import type { PlaceSearchResult, RegionSearchResult, UnifiedSearchResponse } from "@/api/types";

interface UnifiedSearchBarProps {
  mapCenter?: { lat: number; lng: number };
  onSelectRegion: (region: RegionSearchResult) => void;
  onSelectPlace: (place: PlaceSearchResult) => void;
}

const LEVEL_LABELS: Record<number, string> = {
  1: "Provinsi",
  2: "Kab/Kota",
  3: "Kecamatan",
  4: "Desa/Kel",
};

export function UnifiedSearchBar({ mapCenter, onSelectRegion, onSelectPlace }: UnifiedSearchBarProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<UnifiedSearchResponse | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapCenterRef = useRef(mapCenter);
  mapCenterRef.current = mapCenter;

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResult(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await api.search(trimmed, {
          lat: mapCenterRef.current?.lat,
          lng: mapCenterRef.current?.lng,
          limit: 8,
        });
        if (!controller.signal.aborted) {
          setResult(res);
          setOpen(true);
        }
      } catch {
        // ignore aborted or transient errors
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 220);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const hasResults = Boolean(result && (result.regions.length > 0 || result.places.length > 0));

  return (
    <div ref={containerRef} className="relative w-full max-w-md">
      <div className="glass-panel flex items-center gap-2 rounded-xl border border-[var(--border-default)] px-3 h-11 shadow-md">
        <Search className="h-4 w-4 shrink-0 text-[var(--fg-muted)]" aria-hidden="true" />
        <input
          type="text"
          role="searchbox"
          value={query}
          onFocus={() => result && setOpen(true)}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Cari wilayah, jalan, tol, minimarket, sekolah..."
          aria-label="Cari wilayah atau jalan di Indonesia"
          className="w-full bg-transparent text-sm text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:outline-none"
        />
        {loading && <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)] shrink-0" />}
        {query && !loading && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setResult(null);
              setOpen(false);
            }}
            aria-label="Hapus pencarian"
            className="p-1 rounded-md text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {open && result && (
        <div className="mt-1.5 max-h-[60vh] overflow-y-auto rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-xl divide-y divide-[var(--border-default)]">
          {!hasResults ? (
            <div className="p-4 text-sm text-[var(--fg-secondary)]">
              Tidak ditemukan wilayah atau lokasi untuk &ldquo;{result.query}&rdquo;.
            </div>
          ) : (
            <>
              {result.regions.length > 0 && (
                <div className="p-1.5">
                  <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--fg-muted)]">
                    Wilayah Administratif (Resmi BIG/Kemendagri)
                  </div>
                  {result.regions.map((reg) => (
                    <button
                      key={reg.code}
                      type="button"
                      onClick={() => {
                        onSelectRegion(reg);
                        setOpen(false);
                      }}
                      className="w-full text-left flex items-start gap-2.5 rounded-lg px-2.5 py-2 hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
                    >
                      <Navigation className="h-4 w-4 mt-0.5 shrink-0 text-[var(--accent)]" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-[var(--fg-primary)] truncate">
                            {reg.name}
                          </span>
                          <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--fg-secondary)]">
                            {LEVEL_LABELS[reg.level] ?? reg.admin_type}
                          </span>
                        </div>
                        <div className="text-xs text-[var(--fg-muted)] truncate">{reg.full_name}</div>
                      </div>
                      <span className="font-mono-tabular text-[11px] text-[var(--fg-muted)] shrink-0 mt-0.5">
                        {reg.code}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {result.places.length > 0 && (
                <div className="p-1.5">
                  <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--fg-muted)]">
                    Jalan, Tol, & Patokan Lokasi (OSM · Overture)
                  </div>
                  {result.places.map((pl, idx) => (
                    <button
                      key={`${pl.lng}-${pl.lat}-${idx}`}
                      type="button"
                      onClick={() => {
                        onSelectPlace(pl);
                        setOpen(false);
                      }}
                      className="w-full text-left flex items-start gap-2.5 rounded-lg px-2.5 py-2 hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
                    >
                      <MapPin className="h-4 w-4 mt-0.5 shrink-0 text-[var(--signal-warn)]" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-[var(--fg-primary)] truncate">
                            {pl.name || pl.display_name}
                          </span>
                          {pl.category_label && (
                            <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-[var(--signal-warn)]">
                              {pl.category_label}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[var(--fg-muted)] truncate">{pl.display_name}</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}

          {!result.photon_available && (
            <div className="px-3 py-2 text-[11px] text-[var(--fg-muted)] bg-[var(--bg-subtle)]/60">
              Pencarian nama jalan (Photon) sedang offline — pencarian wilayah resmi tetap aktif.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
