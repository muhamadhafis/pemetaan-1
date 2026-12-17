import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import maplibregl from "maplibre-gl";
import {
  Camera,
  CheckCircle2,
  Download,
  FileWarning,
  LocateFixed,
  MapPin,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { api, ApiError } from "@/api/client";
import type { ReportDTO, ReverseGeocodeResponse } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { StatusBadge, UrgencyBadge, formatDateTime } from "@/components/ui/Badges";
import { compressPhotoForUpload, type CompressedPhotoResult } from "@/gps/photoCompress";
import { checkLocalPMTilesAvailable, ensurePMTilesProtocol, resolveBasemapStyle } from "@/map/mapStyles";

interface ReportsViewProps {
  initialSelectedId?: string | null;
  initialCreateCoords?: { lat: number; lng: number } | null;
  onClearInitial?: () => void;
}

export function ReportsView({ initialSelectedId, initialCreateCoords, onClearInitial }: ReportsViewProps) {
  const { user } = useAuth();
  const [statusFilter, setStatusFilter] = useState("");
  const [urgencyFilter, setUrgencyFilter] = useState("");
  const [searchQ, setSearchQ] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? null);
  const [createOpen, setCreateOpen] = useState(Boolean(initialCreateCoords));

  useEffect(() => {
    if (initialSelectedId) {
      setSelectedId(initialSelectedId);
      onClearInitial?.();
    }
  }, [initialSelectedId, onClearInitial]);

  useEffect(() => {
    if (initialCreateCoords) {
      setCreateOpen(true);
    }
  }, [initialCreateCoords]);

  const listQ = useQuery({
    queryKey: ["reports", statusFilter, urgencyFilter, searchQ],
    queryFn: () =>
      api.listReports({
        status: statusFilter || undefined,
        urgency: urgencyFilter || undefined,
        q: searchQ.trim() || undefined,
        page_size: 50,
      }),
  });

  return (
    <div className="h-full flex flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Header & Filter Bar */}
      <header className="shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4 sm:px-6 py-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-semibold text-[var(--fg-primary)]">Pelaporan Lokasi</h1>
            <p className="text-xs text-[var(--fg-secondary)]">
              {listQ.data ? `${listQ.data.total} laporan dalam cakupan Anda` : "Memuat laporan..."}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <a
              href="/api/v1/export/reports?format=csv"
              className="hidden sm:inline-flex items-center gap-1.5 h-10 px-3 rounded-xl border border-[var(--border-strong)] text-xs font-medium text-[var(--fg-primary)] hover:border-[var(--accent)]"
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </a>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] text-sm font-medium cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              Buat Laporan
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-44 max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--fg-muted)]" />
            <input
              type="search"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="Cari kode, judul, alamat..."
              className="w-full h-9 pl-9 pr-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-sm"
            />
          </div>
          <select
            aria-label="Filter status laporan"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 text-xs"
          >
            <option value="">Semua Status</option>
            <option value="baru">Baru</option>
            <option value="diverifikasi">Diverifikasi</option>
            <option value="diproses">Diproses</option>
            <option value="selesai">Selesai</option>
            <option value="ditolak">Ditolak</option>
          </select>
          <select
            aria-label="Filter urgensi laporan"
            value={urgencyFilter}
            onChange={(e) => setUrgencyFilter(e.target.value)}
            className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 text-xs"
          >
            <option value="">Semua Urgensi</option>
            <option value="critical">Kritis</option>
            <option value="high">Tinggi</option>
            <option value="medium">Sedang</option>
            <option value="low">Rendah</option>
          </select>
        </div>
      </header>

      {/* Main Split Area */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 pb-24 sm:pb-8">
          {listQ.isLoading ? (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-24 rounded-2xl bg-[var(--bg-subtle)] animate-pulse" />
              ))}
            </div>
          ) : listQ.data?.items.length === 0 ? (
            <div className="max-w-md mx-auto mt-10 text-center rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-6 space-y-3">
              <FileWarning className="h-8 w-8 mx-auto text-[var(--fg-muted)]" />
              <div className="text-sm font-semibold">Belum ada laporan</div>
              <p className="text-xs text-[var(--fg-secondary)]">
                Buat laporan lokasi baru dari lapangan lengkap dengan titik GPS dan foto bukti.
              </p>
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="h-10 px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] text-sm font-medium cursor-pointer"
              >
                + Buat Laporan Pertama
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {listQ.data?.items.map((rep) => (
                <ReportCard
                  key={rep.id}
                  report={rep}
                  selected={selectedId === rep.id}
                  onSelect={() => setSelectedId(rep.id)}
                />
              ))}
            </div>
          )}
        </div>

        {/* Detail & Verification Drawer */}
        {selectedId && (
          <ReportDetailDrawer
            reportId={selectedId}
            isVerifikator={user?.role === "verifikator"}
            onClose={() => setSelectedId(null)}
          />
        )}
      </div>

      {createOpen && (
        <CreateReportModal
          initialCoords={initialCreateCoords ?? null}
          onClose={() => {
            setCreateOpen(false);
            onClearInitial?.();
          }}
          onCreated={(id) => {
            setCreateOpen(false);
            onClearInitial?.();
            setSelectedId(id);
          }}
        />
      )}
    </div>
  );
}

function ReportCard({
  report,
  selected,
  onSelect,
}: {
  report: ReportDTO;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`text-left w-full rounded-2xl border p-4 transition-colors cursor-pointer bg-[var(--bg-surface)] ${
        selected ? "border-[var(--accent)] ring-1 ring-[var(--accent)]" : "border-[var(--border-default)] hover:border-[var(--border-strong)]"
      }`}
    >
      <div className="flex items-start justify-between gap-2 mb-1.5">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="h-2.5 w-2.5 rounded-full shrink-0"
            style={{ backgroundColor: report.category_color }}
          />
          <span className="font-mono-tabular text-xs text-[var(--fg-muted)]">{report.report_code}</span>
          <span className="text-xs text-[var(--fg-secondary)] truncate">· {report.category_name}</span>
        </div>
        <StatusBadge status={report.status} />
      </div>

      <h3 className="text-sm font-semibold text-[var(--fg-primary)] line-clamp-1">{report.title}</h3>
      <p className="text-xs text-[var(--fg-secondary)] line-clamp-2 mt-1">{report.description}</p>

      <div className="mt-3 pt-2.5 border-t border-[var(--border-default)] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--fg-muted)]">
        <span className="truncate max-w-[65%] inline-flex items-center gap-1">
          <MapPin className="h-3 w-3 shrink-0 text-[var(--accent)]" />
          {report.region_name}
        </span>
        <div className="flex items-center gap-1.5">
          <UrgencyBadge urgency={report.urgency} />
          {report.media_count > 0 && (
            <span className="inline-flex items-center gap-0.5 font-mono-tabular">
              <Camera className="h-3 w-3" /> {report.media_count}
            </span>
          )}
        </div>
      </div>
    </button>
  );
}

function ReportDetailDrawer({
  reportId,
  isVerifikator,
  onClose,
}: {
  reportId: string;
  isVerifikator: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const detailQ = useQuery({
    queryKey: ["report-detail", reportId],
    queryFn: () => api.getReport(reportId),
  });

  const [nextStatus, setNextStatus] = useState<ReportDTO["status"]>("diverifikasi");
  const [note, setNote] = useState("");
  const [verifyErr, setVerifyErr] = useState("");

  const verifyMut = useMutation({
    mutationFn: () => api.verifyReport(reportId, nextStatus, note),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["report-detail", reportId] });
      qc.invalidateQueries({ queryKey: ["reports"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
      setNote("");
      setVerifyErr("");
    },
    onError: (e) => setVerifyErr(e instanceof ApiError ? e.message : "Gagal memverifikasi laporan"),
  });

  const rep = detailQ.data?.report;

  return (
    <aside className="fixed inset-0 md:static md:w-[420px] shrink-0 z-40 border-l border-[var(--border-default)] bg-[var(--bg-surface)] flex flex-col overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-default)]">
        <div className="min-w-0">
          <div className="font-mono-tabular text-xs text-[var(--fg-muted)]">{rep?.report_code ?? "Detail Laporan"}</div>
          <h2 className="text-sm font-semibold truncate">{rep?.title ?? "Memuat..."}</h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Tutup detail"
          className="h-9 w-9 inline-flex items-center justify-center rounded-lg hover:bg-[var(--bg-subtle)] cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 pb-24 md:pb-6 space-y-4 text-sm">
        {detailQ.isLoading || !detailQ.data || !rep ? (
          <div className="text-xs text-[var(--fg-muted)]">Memuat detail...</div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={rep.status} />
              <UrgencyBadge urgency={rep.urgency} />
              <span className="text-xs text-[var(--fg-secondary)]">{rep.category_name}</span>
            </div>

            <p className="text-sm text-[var(--fg-primary)] whitespace-pre-wrap">{rep.description}</p>

            <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)]/50 p-3 space-y-1 text-xs">
              <div className="font-medium text-[var(--fg-primary)]">{rep.region_name}</div>
              {rep.address_text && <div className="text-[var(--fg-secondary)]">{rep.address_text}</div>}
              <div className="font-mono-tabular text-[var(--fg-muted)]">
                Koordinat: {rep.lat.toFixed(6)}, {rep.lng.toFixed(6)}
                {rep.accuracy_m ? ` (±${rep.accuracy_m.toFixed(1)} m)` : ""}
              </div>
              <div className="text-[var(--fg-muted)]">
                Pelapor: {rep.reporter_name} · {formatDateTime(rep.created_at)}
              </div>
            </div>

            {/* Photos from SeaweedFS */}
            {detailQ.data.media.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--fg-muted)] mb-2">
                  Lampiran Foto ({detailQ.data.media.length})
                </h3>
                <div className="grid grid-cols-2 gap-2">
                  {detailQ.data.media.map((m) => (
                    <a
                      key={m.id}
                      href={`/api/v1/media/${m.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="block rounded-xl overflow-hidden border border-[var(--border-default)] bg-[var(--bg-subtle)]"
                    >
                      <img
                        src={`/api/v1/media/${m.id}`}
                        alt={m.caption || "Foto laporan"}
                        loading="lazy"
                        className="h-32 w-full object-cover"
                      />
                    </a>
                  ))}
                </div>
              </div>
            )}

            {/* Verifikator Action Form */}
            {isVerifikator && (
              <div className="rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/30 p-3.5 space-y-2.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)]">
                  <CheckCircle2 className="h-4 w-4" />
                  Tindakan Verifikator
                </div>
                <select
                  aria-label="Ubah status laporan"
                  value={nextStatus}
                  onChange={(e) => setNextStatus(e.target.value as ReportDTO["status"])}
                  className="w-full h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-sm"
                >
                  <option value="diverifikasi">Diverifikasi</option>
                  <option value="diproses">Diproses</option>
                  <option value="selesai">Selesai</option>
                  <option value="ditolak">Ditolak</option>
                </select>
                <textarea
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Catatan verifikasi (wajib bila ditolak)..."
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] p-2.5 text-xs"
                />
                {verifyErr && <div className="text-xs text-[var(--signal-danger)]">{verifyErr}</div>}
                <button
                  type="button"
                  disabled={verifyMut.isPending}
                  onClick={() => verifyMut.mutate()}
                  className="w-full h-9 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  {verifyMut.isPending ? "Menyimpan..." : "Simpan Status Verifikasi"}
                </button>
              </div>
            )}

            {/* Audit Log Timeline */}
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--fg-muted)] mb-2">
                Riwayat Aktivitas
              </h3>
              <ol className="space-y-2 border-l-2 border-[var(--border-default)] pl-3">
                {detailQ.data.audit_logs.map((a) => (
                  <li key={a.id} className="text-xs">
                    <div className="font-medium text-[var(--fg-primary)]">
                      {a.actor_name}{" "}
                      <span className="font-normal text-[var(--fg-muted)]">
                        {a.from_status && a.to_status
                          ? `${a.from_status} → ${a.to_status}`
                          : a.action}
                      </span>
                    </div>
                    {a.note && <div className="text-[var(--fg-secondary)]">{a.note}</div>}
                    <div className="text-[11px] text-[var(--fg-muted)]">{formatDateTime(a.created_at)}</div>
                  </li>
                ))}
              </ol>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}

function CreateReportModal({
  initialCoords,
  onClose,
  onCreated,
}: {
  initialCoords: { lat: number; lng: number } | null;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { user, appConfig } = useAuth();
  const qc = useQueryClient();

  const catsQ = useQuery({
    queryKey: ["categories", "report"],
    queryFn: () => api.listCategories("report"),
  });

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [urgency, setUrgency] = useState<ReportDTO["urgency"]>("medium");
  const [lat, setLat] = useState<number>(initialCoords?.lat ?? -6.175392);
  const [lng, setLng] = useState<number>(initialCoords?.lng ?? 106.827153);
  const [accuracyM, setAccuracyM] = useState<number | null>(null);
  const [addressText, setAddressText] = useState("");
  const [geoInfo, setGeoInfo] = useState<ReverseGeocodeResponse | null>(null);
  const [photos, setPhotos] = useState<(CompressedPhotoResult & { previewUrl: string })[]>([]);
  const [gpsStatus, setGpsStatus] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState("");

  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);

  useEffect(() => {
    if (!categoryId && catsQ.data?.items[0]) {
      setCategoryId(catsQ.data.items[0].id);
    }
  }, [catsQ.data, categoryId]);

  // Reverse geocode whenever pin moves
  useEffect(() => {
    const t = window.setTimeout(() => {
      api
        .reverseGeocode(lat, lng)
        .then((res) => {
          setGeoInfo(res);
          if (res.street_address) setAddressText(res.street_address);
        })
        .catch(() => setGeoInfo(null));
    }, 250);
    return () => window.clearTimeout(t);
  }, [lat, lng]);

  // Mini interactive pin picker map
  useEffect(() => {
    let cancelled = false;
    ensurePMTilesProtocol();
    checkLocalPMTilesAvailable().then(async (pmtilesAvailable) => {
      if (cancelled || !mapContainerRef.current) return;
      const { style, usesAdminFallback } = await resolveBasemapStyle({
        mode: "light",
        pmtilesAvailable,
        onlineFallback: appConfig.basemap_online_fallback,
        satelliteUrl: appConfig.satellite_tile_url,
        satelliteAttribution: appConfig.satellite_attribution,
        basemapVersion: appConfig.basemap_version,
      });
      if (cancelled || !mapContainerRef.current) return;

      const map = new maplibregl.Map({
        container: mapContainerRef.current,
        style,
        center: [lng, lat],
        zoom: 14,
        transformRequest: (url) =>
          url.startsWith(window.location.origin + "/api/") || url.startsWith(window.location.origin + "/basemap/")
            ? { url, credentials: "include" }
            : { url },
      });
      mapRef.current = map;

      map.on("load", () => {
        if (usesAdminFallback) {
          map.addSource("mini-regions", {
            type: "vector",
            tiles: [`${window.location.origin}/api/v1/tiles/regions/{z}/{x}/{y}`],
          });
          map.addLayer({
            id: "mini-regions-fill",
            type: "fill",
            source: "mini-regions",
            "source-layer": "regions",
            paint: { "fill-color": "#e2e8f0", "fill-opacity": 0.8 },
          });
          map.addLayer({
            id: "mini-regions-line",
            type: "line",
            source: "mini-regions",
            "source-layer": "regions",
            paint: { "line-color": "#64748b", "line-width": 1 },
          });
        }
        // Center to pelapor's assigned region if no initial coords were passed
        if (!initialCoords && user?.assigned_region_code) {
          api
            .getWilayah(user.assigned_region_code)
            .then((r) => {
              setLat(r.center_lat);
              setLng(r.center_lng);
              map.jumpTo({ center: [r.center_lng, r.center_lat], zoom: 11 });
              markerRef.current?.setLngLat([r.center_lng, r.center_lat]);
            })
            .catch(() => {});
        }
      });

      const marker = new maplibregl.Marker({ color: "#0f766e", draggable: true })
        .setLngLat([lng, lat])
        .addTo(map);
      markerRef.current = marker;

      marker.on("dragend", () => {
        const pos = marker.getLngLat();
        setLat(pos.lat);
        setLng(pos.lng);
        setAccuracyM(null);
      });

      map.on("click", (e) => {
        marker.setLngLat(e.lngLat);
        setLat(e.lngLat.lat);
        setLng(e.lngLat.lng);
        setAccuracyM(null);
      });
    });

    return () => {
      cancelled = true;
      markerRef.current?.remove();
      mapRef.current?.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleUseGps = () => {
    if (!navigator.geolocation) {
      setGpsStatus("Perangkat tidak mendukung GPS browser.");
      return;
    }
    setGpsStatus("Mengambil sinyal GPS akurat...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const nextLat = pos.coords.latitude;
        const nextLng = pos.coords.longitude;
        setLat(nextLat);
        setLng(nextLng);
        setAccuracyM(Math.round(pos.coords.accuracy * 10) / 10);
        setGpsStatus(`GPS terkunci (±${pos.coords.accuracy.toFixed(1)} m)`);
        markerRef.current?.setLngLat([nextLng, nextLat]);
        mapRef.current?.flyTo({ center: [nextLng, nextLat], zoom: 16 });
      },
      (geoErr) => {
        setGpsStatus(`Gagal mengambil GPS: ${geoErr.message}`);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files) return;
    const remain = Math.max(0, 5 - photos.length);
    const picked = Array.from(files).slice(0, remain);
    for (const f of picked) {
      try {
        const compressed = await compressPhotoForUpload(f);
        const previewUrl = URL.createObjectURL(compressed.file);
        setPhotos((prev) => [...prev, { ...compressed, previewUrl }]);
      } catch {
        setErr("Gagal memproses salah satu foto.");
      }
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErr("");
    if (!categoryId) {
      setErr("Pilih kategori laporan.");
      return;
    }
    if (geoInfo && !geoInfo.in_scope) {
      setErr("Titik lokasi berada di luar wilayah tugas Anda.");
      return;
    }
    setSubmitting(true);
    try {
      const created = await api.createReport({
        category_id: categoryId,
        title: title.trim(),
        description: description.trim(),
        urgency,
        lng,
        lat,
        accuracy_m: accuracyM,
        address_text: addressText.trim(),
      });

      for (const p of photos) {
        const fd = new FormData();
        fd.append("entity_type", "report");
        fd.append("entity_id", created.id);
        fd.append("file", p.file);
        fd.append("width", String(p.width));
        fd.append("height", String(p.height));
        if (p.exifLat !== null && p.exifLng !== null) {
          fd.append("exif_lat", String(p.exifLat));
          fd.append("exif_lng", String(p.exifLng));
        }
        await api.uploadMedia(fd);
      }

      qc.invalidateQueries({ queryKey: ["reports"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
      onCreated(created.id);
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Gagal menyimpan laporan");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-2 sm:p-4">
      <div className="w-full max-w-2xl max-h-[92vh] rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] flex flex-col overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-default)]">
          <h2 className="text-base font-semibold">Buat Laporan Lokasi Baru</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup"
            className="h-9 w-9 inline-flex items-center justify-center rounded-lg hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Interactive Pin Picker + GPS */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--fg-secondary)]">
                Ketuk / geser pin peta atau ambil lokasi GPS perangkat
              </span>
              <button
                type="button"
                onClick={handleUseGps}
                className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] text-xs font-semibold cursor-pointer"
              >
                <LocateFixed className="h-3.5 w-3.5" />
                Ambil Lokasi GPS Saya
              </button>
            </div>
            <div ref={mapContainerRef} className="h-52 w-full rounded-xl overflow-hidden border border-[var(--border-default)]" />
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-mono-tabular text-[var(--fg-muted)]">
                {lat.toFixed(6)}, {lng.toFixed(6)} {accuracyM ? `(±${accuracyM} m)` : ""}
              </span>
              {gpsStatus && <span className="text-[var(--accent)] font-medium">{gpsStatus}</span>}
            </div>
            {geoInfo && (
              <div
                className={`rounded-lg px-3 py-2 text-xs border ${
                  geoInfo.in_scope
                    ? "border-emerald-500/30 bg-emerald-500/10 text-[var(--fg-primary)]"
                    : "border-rose-500/30 bg-rose-500/10 text-[var(--signal-danger)]"
                }`}
              >
                <div className="font-medium">{geoInfo.region.full_name}</div>
                {!geoInfo.in_scope && (
                  <div className="mt-0.5 font-semibold">
                    Peringatan: Titik ini berada di luar wilayah tugas Anda!
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1">Kategori Laporan</label>
              <select
                required
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 text-sm"
              >
                {catsQ.data?.items.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Tingkat Urgensi</label>
              <select
                value={urgency}
                onChange={(e) => setUrgency(e.target.value as ReportDTO["urgency"])}
                className="w-full h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 text-sm"
              >
                <option value="low">Rendah</option>
                <option value="medium">Sedang</option>
                <option value="high">Tinggi</option>
                <option value="critical">Kritis / Darurat</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium mb-1">Judul Laporan</label>
            <input
              required
              minLength={3}
              maxLength={180}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Contoh: Jalan rusak berat di KM 4"
              className="w-full h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium mb-1">Alamat / Patokan Lokasi (Opsional)</label>
            <input
              value={addressText}
              onChange={(e) => setAddressText(e.target.value)}
              placeholder="Nama jalan, RT/RW, atau patokan sekitar"
              className="w-full h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium mb-1">Deskripsi Lengkap</label>
            <textarea
              required
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Jelaskan kondisi lapangan, dampak, dan kebutuhan penanganan..."
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 text-sm"
            />
          </div>

          {/* Photo Upload with WebP compression + EXIF GPS */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium">Foto Bukti (maks. 5 foto, otomatis kompres WebP)</label>
              <label className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-[var(--border-strong)] text-xs font-medium cursor-pointer hover:border-[var(--accent)]">
                <Camera className="h-3.5 w-3.5" />
                Pilih / Ambil Foto
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  capture="environment"
                  onChange={(e) => handleFiles(e.target.files)}
                  className="hidden"
                />
              </label>
            </div>
            {photos.length > 0 && (
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                {photos.map((p, idx) => (
                  <div key={idx} className="relative rounded-lg overflow-hidden border border-[var(--border-default)]">
                    <img src={p.previewUrl} alt="Preview" className="h-20 w-full object-cover" />
                    <button
                      type="button"
                      onClick={() => setPhotos((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label="Hapus foto"
                      className="absolute top-1 right-1 h-6 w-6 rounded-full bg-black/70 text-white inline-flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                    {p.exifLat !== null && p.exifLng !== null && (
                      <button
                        type="button"
                        onClick={() => {
                          setLat(p.exifLat!);
                          setLng(p.exifLng!);
                          markerRef.current?.setLngLat([p.exifLng!, p.exifLat!]);
                          mapRef.current?.flyTo({ center: [p.exifLng!, p.exifLat!], zoom: 16 });
                        }}
                        className="absolute bottom-0 inset-x-0 bg-black/75 text-[10px] text-white py-0.5 cursor-pointer"
                      >
                        Pakai EXIF GPS
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {err && (
            <div role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-[var(--signal-danger)]">
              {err}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border-default)]">
            <button
              type="button"
              onClick={onClose}
              className="h-10 px-4 rounded-xl border border-[var(--border-strong)] text-sm font-medium cursor-pointer"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submitting || (geoInfo !== null && !geoInfo.in_scope)}
              className="h-10 px-5 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] text-sm font-medium disabled:opacity-50 cursor-pointer"
            >
              {submitting ? "Mengirim..." : "Kirim Laporan"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
