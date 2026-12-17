import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  Download,
  LandPlot,
  MapPin,
  Plus,
  Search,
  Send,
  X,
} from "lucide-react";
import { api, ApiError } from "@/api/client";
import type { MappedAreaDTO } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { StatusBadge, formatArea, formatDateTime } from "@/components/ui/Badges";
import { LandSurveyWorkspace } from "./LandSurveyWorkspace";

interface AreasViewProps {
  initialSelectedId?: string | null;
  initialOpenSurvey?: boolean;
  onClearInitial?: () => void;
}

const METHOD_LABELS: Record<MappedAreaDTO["capture_method"], string> = {
  gps_patok: "GPS Patok Averaging",
  gps_walk: "GPS Walk-Around",
  manual_draw: "Gambar Manual Peta",
  hybrid: "GPS + Koreksi Vertex",
  import_file: "Import GPX/KML/GeoJSON",
};

export function AreasView({ initialSelectedId, initialOpenSurvey, onClearInitial }: AreasViewProps) {
  const { user } = useAuth();
  const [statusFilter, setStatusFilter] = useState("");
  const [searchQ, setSearchQ] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? null);
  const [surveyOpen, setSurveyOpen] = useState(Boolean(initialOpenSurvey));

  useEffect(() => {
    if (initialSelectedId) {
      setSelectedId(initialSelectedId);
      onClearInitial?.();
    }
  }, [initialSelectedId, onClearInitial]);

  useEffect(() => {
    if (initialOpenSurvey) {
      setSurveyOpen(true);
      onClearInitial?.();
    }
  }, [initialOpenSurvey, onClearInitial]);

  const listQ = useQuery({
    queryKey: ["areas", statusFilter, searchQ],
    queryFn: () =>
      api.listAreas({
        status: statusFilter || undefined,
        q: searchQ.trim() || undefined,
        page_size: 50,
      }),
  });

  return (
    <div className="h-full flex flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <header className="shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4 sm:px-6 py-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-semibold text-[var(--fg-primary)]">Pemetaan Wilayah & Tanah</h1>
            <p className="text-xs text-[var(--fg-secondary)]">
              {listQ.data ? `${listQ.data.total} bidang terpetakan dalam cakupan Anda` : "Memuat pemetaan..."}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <a
              href="/api/v1/export/areas?format=geojson"
              className="hidden sm:inline-flex items-center gap-1.5 h-10 px-3 rounded-xl border border-[var(--border-strong)] text-xs font-medium text-[var(--fg-primary)] hover:border-[var(--accent)]"
            >
              <Download className="h-3.5 w-3.5" />
              GeoJSON
            </a>
            <button
              type="button"
              onClick={() => setSurveyOpen(true)}
              className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] text-sm font-medium cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              Ukur & Petakan Tanah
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
              placeholder="Cari kode, nama bidang, pemilik..."
              className="w-full h-9 pl-9 pr-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-sm"
            />
          </div>
          <select
            aria-label="Filter status pemetaan"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 text-xs"
          >
            <option value="">Semua Status</option>
            <option value="draft">Draft</option>
            <option value="diajukan">Diajukan</option>
            <option value="terverifikasi">Terverifikasi</option>
            <option value="revisi">Perlu Revisi</option>
          </select>
        </div>
      </header>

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
              <LandPlot className="h-8 w-8 mx-auto text-[var(--fg-muted)]" />
              <div className="text-sm font-semibold">Belum ada bidang tanah terpetakan</div>
              <p className="text-xs text-[var(--fg-secondary)]">
                Mulai pengukuran realtime dengan kalibrasi GPS (Patok / Jalan Keliling), gambar manual di peta, atau import GPX/KML.
              </p>
              <button
                type="button"
                onClick={() => setSurveyOpen(true)}
                className="h-10 px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] text-sm font-medium cursor-pointer"
              >
                + Mulai Pemetaan GPS
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {listQ.data?.items.map((area) => (
                <button
                  key={area.id}
                  type="button"
                  onClick={() => setSelectedId(area.id)}
                  className={`text-left w-full rounded-2xl border p-4 transition-colors cursor-pointer bg-[var(--bg-surface)] ${
                    selectedId === area.id
                      ? "border-[var(--accent)] ring-1 ring-[var(--accent)]"
                      : "border-[var(--border-default)] hover:border-[var(--border-strong)]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2 mb-1.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: area.category_color }}
                      />
                      <span className="font-mono-tabular text-xs text-[var(--fg-muted)]">{area.area_code}</span>
                      <span className="text-xs text-[var(--fg-secondary)] truncate">· {area.category_name}</span>
                    </div>
                    <StatusBadge status={area.status} />
                  </div>
                  <h3 className="text-sm font-semibold text-[var(--fg-primary)] line-clamp-1">{area.name}</h3>
                  <div className="mt-2 flex flex-wrap items-center gap-3 text-xs font-mono-tabular">
                    <span className="font-semibold text-[var(--accent)]">{formatArea(area.area_m2)}</span>
                    <span className="text-[var(--fg-secondary)]">Keliling {area.perimeter_m.toFixed(1)} m</span>
                    <span className="text-[var(--fg-muted)] font-sans">{METHOD_LABELS[area.capture_method]}</span>
                  </div>
                  <div className="mt-2.5 pt-2 border-t border-[var(--border-default)] flex items-center justify-between text-[11px] text-[var(--fg-muted)]">
                    <span className="truncate inline-flex items-center gap-1">
                      <MapPin className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                      {area.region_name}
                    </span>
                    <span className="shrink-0">{area.mapper_name}</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {selectedId && (
          <AreaDetailDrawer
            areaId={selectedId}
            isVerifikator={user?.role === "verifikator"}
            currentUserId={user?.id ?? ""}
            onClose={() => setSelectedId(null)}
          />
        )}
      </div>

      {surveyOpen && (
        <LandSurveyWorkspace
          onClose={() => setSurveyOpen(false)}
          onSaved={(id) => {
            setSurveyOpen(false);
            setSelectedId(id);
          }}
        />
      )}
    </div>
  );
}

function AreaDetailDrawer({
  areaId,
  isVerifikator,
  currentUserId,
  onClose,
}: {
  areaId: string;
  isVerifikator: boolean;
  currentUserId: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const detailQ = useQuery({
    queryKey: ["area-detail", areaId],
    queryFn: () => api.getArea(areaId),
  });

  const [verStatus, setVerStatus] = useState<"terverifikasi" | "revisi">("terverifikasi");
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");

  const verifyMut = useMutation({
    mutationFn: () => api.verifyArea(areaId, verStatus, note),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["area-detail", areaId] });
      qc.invalidateQueries({ queryKey: ["areas"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
      setNote("");
      setErr("");
    },
    onError: (e) => setErr(e instanceof ApiError ? e.message : "Gagal memverifikasi bidang"),
  });

  const submitDraftMut = useMutation({
    mutationFn: () => api.updateArea(areaId, { status: "diajukan" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["area-detail", areaId] });
      qc.invalidateQueries({ queryKey: ["areas"] });
    },
  });

  const area = detailQ.data?.area;
  const gpsMeta = (area?.gps_meta ?? {}) as Record<string, unknown>;

  return (
    <aside className="fixed inset-0 md:static md:w-[440px] shrink-0 z-40 border-l border-[var(--border-default)] bg-[var(--bg-surface)] flex flex-col overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-default)]">
        <div className="min-w-0">
          <div className="font-mono-tabular text-xs text-[var(--fg-muted)]">{area?.area_code ?? "Detail Bidang"}</div>
          <h2 className="text-sm font-semibold truncate">{area?.name ?? "Memuat..."}</h2>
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
        {detailQ.isLoading || !detailQ.data || !area ? (
          <div className="text-xs text-[var(--fg-muted)]">Memuat detail bidang...</div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={area.status} />
              <span className="text-xs text-[var(--fg-secondary)]">{area.category_name}</span>
            </div>

            {/* Area & Perimeter Metrics */}
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)]/50 p-3">
                <div className="text-[11px] text-[var(--fg-muted)]">Luas Geodesik</div>
                <div className="font-mono-tabular text-base font-bold text-[var(--accent)]">
                  {area.area_m2.toLocaleString("id-ID", { maximumFractionDigits: 2 })} m²
                </div>
                <div className="font-mono-tabular text-xs text-[var(--fg-secondary)]">{area.area_ha} ha</div>
              </div>
              <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)]/50 p-3">
                <div className="text-[11px] text-[var(--fg-muted)]">Keliling Bidang</div>
                <div className="font-mono-tabular text-base font-bold">
                  {area.perimeter_m.toLocaleString("id-ID", { maximumFractionDigits: 2 })} m
                </div>
                <div className="text-xs text-[var(--fg-secondary)]">{METHOD_LABELS[area.capture_method]}</div>
              </div>
            </div>

            {/* GPS Calibration Telemetry */}
            <div className="rounded-xl border border-[var(--border-default)] p-3 text-xs space-y-1">
              <div className="font-semibold flex items-center gap-1.5 text-[var(--fg-primary)]">
                <Compass className="h-3.5 w-3.5 text-[var(--accent)]" />
                Metadata Pengukuran & Kalibrasi GPS
              </div>
              <div className="text-[var(--fg-secondary)]">
                Wilayah: <span className="text-[var(--fg-primary)] font-medium">{area.region_name}</span>
              </div>
              {area.owner_name && <div className="text-[var(--fg-secondary)]">Pemilik/Pengelola: {area.owner_name}</div>}
              {gpsMeta.avg_accuracy_m !== undefined && (
                <div className="font-mono-tabular text-[var(--fg-secondary)]">
                  Akurasi rata-rata: ±{String(gpsMeta.avg_accuracy_m)}m · Kalibrasi:{" "}
                  {String(gpsMeta.calibration_duration_s ?? 0)}d · Titik: {String(gpsMeta.vertex_count ?? "-")}
                </div>
              )}
              {typeof gpsMeta.gnss_source_hint === "string" && (
                <div className="text-[var(--fg-muted)]">Sumber GNSS: {gpsMeta.gnss_source_hint}</div>
              )}
              <div className="text-[var(--fg-muted)]">
                Petugas: {area.mapper_name} · {formatDateTime(area.created_at)}
              </div>
            </div>

            {area.description && <p className="text-xs text-[var(--fg-primary)] whitespace-pre-wrap">{area.description}</p>}

            {/* Overlap Warnings */}
            {detailQ.data.overlaps.length > 0 && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-1">
                <div className="font-semibold text-[var(--signal-warn)] flex items-center gap-1">
                  <AlertTriangle className="h-4 w-4" />
                  Tumpang-Tindih Terdeteksi ({detailQ.data.overlaps.length})
                </div>
                {detailQ.data.overlaps.map((ov) => (
                  <div key={ov.id} className="text-[var(--fg-secondary)]">
                    • <span className="font-mono-tabular">{ov.area_code}</span> ({ov.name}) — irisan{" "}
                    <strong>{ov.overlap_m2.toLocaleString("id-ID")} m²</strong>
                  </div>
                ))}
              </div>
            )}

            {/* Photos */}
            {detailQ.data.media.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--fg-muted)] mb-2">
                  Foto Patok / Lahan ({detailQ.data.media.length})
                </h3>
                <div className="grid grid-cols-2 gap-2">
                  {detailQ.data.media.map((m) => (
                    <a
                      key={m.id}
                      href={`/api/v1/media/${m.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="block rounded-xl overflow-hidden border border-[var(--border-default)]"
                    >
                      <img src={`/api/v1/media/${m.id}`} alt="Foto patok" loading="lazy" className="h-28 w-full object-cover" />
                    </a>
                  ))}
                </div>
              </div>
            )}

            {/* Pelapor: submit draft */}
            {!isVerifikator && area.mapper_id === currentUserId && area.status === "draft" && (
              <button
                type="button"
                disabled={submitDraftMut.isPending}
                onClick={() => submitDraftMut.mutate()}
                className="w-full h-10 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Send className="h-3.5 w-3.5" /> Ajukan Draft ke Verifikator
              </button>
            )}

            {/* Verifikator Approval */}
            {isVerifikator && (
              <div className="rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/30 p-3.5 space-y-2.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)]">
                  <CheckCircle2 className="h-4 w-4" />
                  Verifikasi Bidang Tanah
                </div>
                <select
                  aria-label="Keputusan verifikasi bidang"
                  value={verStatus}
                  onChange={(e) => setVerStatus(e.target.value as "terverifikasi" | "revisi")}
                  className="w-full h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-sm"
                >
                  <option value="terverifikasi">Terverifikasi</option>
                  <option value="revisi">Minta Revisi</option>
                </select>
                <textarea
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Catatan verifikator (wajib bila revisi)..."
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] p-2.5 text-xs"
                />
                {err && <div className="text-xs text-[var(--signal-danger)]">{err}</div>}
                <button
                  type="button"
                  disabled={verifyMut.isPending}
                  onClick={() => verifyMut.mutate()}
                  className="w-full h-9 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-medium cursor-pointer"
                >
                  {verifyMut.isPending ? "Menyimpan..." : "Simpan Verifikasi"}
                </button>
              </div>
            )}

            {/* Audit Log */}
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--fg-muted)] mb-2">
                Riwayat Aktivitas
              </h3>
              <ol className="space-y-2 border-l-2 border-[var(--border-default)] pl-3">
                {detailQ.data.audit_logs.map((a) => (
                  <li key={a.id} className="text-xs">
                    <div className="font-medium">
                      {a.actor_name}{" "}
                      <span className="font-normal text-[var(--fg-muted)]">
                        {a.from_status && a.to_status ? `${a.from_status} → ${a.to_status}` : a.action}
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
