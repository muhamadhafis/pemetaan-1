import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import * as echarts from "echarts/core";
import { BarChart, LineChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  FileSpreadsheet,
  LandPlot,
  MapPin,
  ShieldCheck,
  Timer,
} from "lucide-react";
import { api } from "@/api/client";
import { useAuth } from "@/auth/AuthContext";
import { StatusBadge } from "@/components/ui/Badges";

echarts.use([LineChart, BarChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

function EChartBox({ option, height = 260 }: { option: echarts.EChartsCoreOption; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ref.current) return;
    const chart = echarts.init(ref.current);
    chart.setOption(option);
    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      chart.dispose();
    };
  }, [option]);

  return <div ref={ref} style={{ height }} className="w-full" />;
}

export function DashboardView() {
  const { user } = useAuth();
  const { data, isLoading, error } = useQuery({
    queryKey: ["dashboard-summary"],
    queryFn: api.dashboardSummary,
  });

  if (isLoading) {
    return (
      <div className="p-6 max-w-7xl mx-auto space-y-4">
        <div className="h-8 w-64 rounded-lg bg-[var(--bg-subtle)] animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-2xl bg-[var(--bg-subtle)] animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="p-6 max-w-3xl mx-auto">
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-[var(--signal-danger)]">
          Gagal memuat ringkasan monitoring. Periksa koneksi ke backend API.
        </div>
      </div>
    );
  }

  const trendOption: echarts.EChartsCoreOption = {
    tooltip: { trigger: "axis", renderMode: "richText" },
    legend: { bottom: 0, textStyle: { color: "#64748b" } },
    grid: { top: 16, right: 16, bottom: 38, left: 36 },
    xAxis: {
      type: "category",
      data: data.trend_30d.map((d) => d.date.slice(5)),
      axisLabel: { color: "#64748b", fontSize: 11 },
    },
    yAxis: {
      type: "value",
      minInterval: 1,
      axisLabel: { color: "#64748b", fontSize: 11 },
      splitLine: { lineStyle: { color: "rgba(148,163,184,0.2)" } },
    },
    series: [
      {
        name: "Laporan",
        type: "line",
        smooth: true,
        data: data.trend_30d.map((d) => d.reports_count),
        itemStyle: { color: "#ea580c" },
        areaStyle: { color: "rgba(234,88,12,0.12)" },
      },
      {
        name: "Pemetaan Tanah",
        type: "line",
        smooth: true,
        data: data.trend_30d.map((d) => d.areas_count),
        itemStyle: { color: "#0f766e" },
        areaStyle: { color: "rgba(15,118,110,0.14)" },
      },
    ],
  };

  const topRegionsOption: echarts.EChartsCoreOption = {
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, renderMode: "richText" },
    legend: { bottom: 0, textStyle: { color: "#64748b" } },
    grid: { top: 12, right: 20, bottom: 36, left: 120 },
    xAxis: {
      type: "value",
      minInterval: 1,
      axisLabel: { color: "#64748b", fontSize: 11 },
      splitLine: { lineStyle: { color: "rgba(148,163,184,0.2)" } },
    },
    yAxis: {
      type: "category",
      data: [...data.top_regions].reverse().map((r) => r.name),
      axisLabel: { color: "#64748b", fontSize: 11, width: 110, overflow: "truncate" },
    },
    series: [
      {
        name: "Laporan",
        type: "bar",
        stack: "total",
        data: [...data.top_regions].reverse().map((r) => r.reports),
        itemStyle: { color: "#ea580c" },
      },
      {
        name: "Bidang Tanah",
        type: "bar",
        stack: "total",
        data: [...data.top_regions].reverse().map((r) => r.areas),
        itemStyle: { color: "#0f766e" },
      },
    ],
  };

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6 pb-24 sm:pb-8">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-[var(--fg-primary)]">Dashboard Monitoring</h1>
            <p className="text-sm text-[var(--fg-secondary)]">
              Cakupan:{" "}
              <span className="font-medium text-[var(--fg-primary)]">
                {user?.role === "verifikator"
                  ? "Nasional (Seluruh Indonesia)"
                  : user?.assigned_region_name || user?.assigned_region_code}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href="/api/v1/export/reports?format=csv"
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-medium text-[var(--fg-primary)] hover:border-[var(--accent)]"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--accent)]" />
              Export Laporan CSV
            </a>
            <a
              href="/api/v1/export/reports?format=geojson"
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-medium text-[var(--fg-primary)] hover:border-[var(--accent)]"
            >
              <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
              Laporan GeoJSON
            </a>
            <a
              href="/api/v1/export/areas?format=geojson"
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-medium hover:bg-[var(--accent-hover)]"
            >
              <Download className="h-3.5 w-3.5" />
              Bidang Tanah GeoJSON
            </a>
          </div>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <KpiCard
            label="Total Laporan"
            value={data.kpi.total_reports.toLocaleString("id-ID")}
            sub={`${data.kpi.pending_reports} menunggu verifikasi`}
            Icon={MapPin}
          />
          <KpiCard
            label="Antrean Verifikasi"
            value={(data.kpi.pending_reports + data.kpi.pending_areas).toLocaleString("id-ID")}
            sub={`${data.kpi.pending_reports} laporan · ${data.kpi.pending_areas} bidang`}
            Icon={Timer}
          />
          <KpiCard
            label="Bidang Tanah Terpetakan"
            value={data.kpi.total_areas.toLocaleString("id-ID")}
            sub="Poligon valid PostGIS"
            Icon={LandPlot}
          />
          <KpiCard
            label="Total Luas Terpetakan"
            value={`${data.kpi.total_area_ha.toLocaleString("id-ID", { maximumFractionDigits: 2 })} ha`}
            sub="Perhitungan geodesik WGS84"
            Icon={ShieldCheck}
          />
        </div>

        {/* Charts */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
            <h2 className="text-sm font-semibold text-[var(--fg-primary)] mb-2">
              Tren Aktivitas 30 Hari Terakhir
            </h2>
            <EChartBox option={trendOption} />
          </section>

          <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
            <h2 className="text-sm font-semibold text-[var(--fg-primary)] mb-2">
              Sebaran Wilayah Teraktif
            </h2>
            {data.top_regions.length === 0 ? (
              <div className="h-[260px] flex items-center justify-center text-sm text-[var(--fg-muted)]">
                Belum ada data laporan atau pemetaan wilayah.
              </div>
            ) : (
              <EChartBox option={topRegionsOption} />
            )}
          </section>
        </div>

        {/* Status & Category Breakdown */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
            <h2 className="text-sm font-semibold text-[var(--fg-primary)] mb-3">Status Laporan</h2>
            <div className="space-y-2">
              {data.reports_by_status.length === 0 ? (
                <p className="text-xs text-[var(--fg-muted)]">Belum ada laporan.</p>
              ) : (
                data.reports_by_status.map((item) => (
                  <div key={item.key} className="flex items-center justify-between text-sm">
                    <StatusBadge status={item.key} />
                    <span className="font-mono-tabular font-semibold">{item.count}</span>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
            <h2 className="text-sm font-semibold text-[var(--fg-primary)] mb-3">Status Pemetaan Tanah</h2>
            <div className="space-y-2">
              {data.areas_by_status.length === 0 ? (
                <p className="text-xs text-[var(--fg-muted)]">Belum ada pemetaan tanah.</p>
              ) : (
                data.areas_by_status.map((item) => (
                  <div key={item.key} className="flex items-center justify-between text-sm">
                    <StatusBadge status={item.key} />
                    <span className="font-mono-tabular font-semibold">{item.count}</span>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
            <h2 className="text-sm font-semibold text-[var(--fg-primary)] mb-3">Distribusi Kategori</h2>
            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
              {data.categories.map((cat) => (
                <div key={cat.id} className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: cat.color_hex }}
                    />
                    <span className="truncate text-[var(--fg-primary)]">{cat.name}</span>
                  </div>
                  <span className="font-mono-tabular font-semibold text-[var(--fg-secondary)]">
                    {cat.count}
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Data Freshness */}
        {data.data_freshness && (
          <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-[var(--fg-primary)]">
                  Kesegaran Sumber Data Peta & Wilayah
                </h2>
              </div>
              <a
                href="https://www.openstreetmap.org/edit"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
              >
                Tambah / Perbarui Jalan & POI di OpenStreetMap
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <FreshnessTile
                title="Batas Wilayah Resmi"
                label={data.data_freshness.wilayah.source || "BIG / Kemendagri"}
                badge={data.data_freshness.wilayah.release_date || "Lokal"}
                tone="ok"
                note={
                  data.data_freshness.wilayah.version
                    ? `Versi ${data.data_freshness.wilayah.version} · 91.363 wilayah PostGIS`
                    : "38 Provinsi · 514 Kab/Kota · 7.282 Kec · 83.529 Desa"
                }
              />
              <FreshnessTile
                title="Peta Vektor & Jalan"
                label={data.data_freshness.basemap.label}
                badge={
                  data.data_freshness.basemap.stale
                    ? "Perlu Update (> 45 hari)"
                    : data.data_freshness.basemap.mode === "self_hosted"
                      ? `Build ${data.data_freshness.basemap.date}`
                      : "Live Mingguan"
                }
                tone={data.data_freshness.basemap.stale ? "warn" : "ok"}
                note={data.data_freshness.basemap.note}
              />
              <FreshnessTile
                title="Search Jalan & Alamat"
                label={data.data_freshness.geocoder.label}
                badge={
                  data.data_freshness.geocoder.stale
                    ? "Perlu Update (> 45 hari)"
                    : data.data_freshness.geocoder.mode === "self_hosted"
                      ? `Dump ${data.data_freshness.geocoder.date}`
                      : "Live Real-time"
                }
                tone={data.data_freshness.geocoder.stale ? "warn" : "ok"}
                note={data.data_freshness.geocoder.note}
              />
              {data.data_freshness.overture && (
                <FreshnessTile
                  title="POI Overture Maps"
                  label={
                    data.data_freshness.overture.enabled
                      ? `${data.data_freshness.overture.row_count.toLocaleString("id-ID")} POI Indonesia`
                      : "Belum Diimpor"
                  }
                  badge={
                    !data.data_freshness.overture.enabled
                      ? "Opsional"
                      : data.data_freshness.overture.stale
                        ? "Perlu Update (> 45 hari)"
                        : data.data_freshness.overture.release_date
                  }
                  tone={
                    !data.data_freshness.overture.enabled || data.data_freshness.overture.stale ? "warn" : "ok"
                  }
                  note={data.data_freshness.overture.note}
                />
              )}
              <FreshnessTile
                title="Citra Satelit Hybrid"
                label={data.data_freshness.satellite.provider}
                badge={data.data_freshness.satellite.enabled ? "Aktif" : "Nonaktif"}
                tone={data.data_freshness.satellite.enabled ? "ok" : "warn"}
                note={data.data_freshness.satellite.note}
              />
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function FreshnessTile({
  title,
  label,
  badge,
  tone,
  note,
}: {
  title: string;
  label: string;
  badge: string;
  tone: "ok" | "warn";
  note: string;
}) {
  return (
    <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)]/60 p-3 flex flex-col justify-between gap-2">
      <div>
        <div className="flex items-center justify-between gap-2 mb-1">
          <span className="text-[11px] font-medium text-[var(--fg-secondary)]">{title}</span>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold whitespace-nowrap shrink-0 ${
              tone === "warn"
                ? "bg-amber-500/15 text-[var(--signal-warn)]"
                : "bg-emerald-500/15 text-[var(--signal-ok)]"
            }`}
          >
            {tone === "warn" ? (
              <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
            )}
            {badge}
          </span>
        </div>
        <div className="text-xs font-semibold text-[var(--fg-primary)] truncate" title={label}>
          {label}
        </div>
      </div>
      <p className="text-[11px] text-[var(--fg-muted)] leading-snug">{note}</p>
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  Icon,
}: {
  label: string;
  value: string;
  sub: string;
  Icon: typeof MapPin;
}) {
  return (
    <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
      <div className="flex items-center justify-between text-xs text-[var(--fg-secondary)] mb-2">
        <span>{label}</span>
        <Icon className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
      </div>
      <div className="text-2xl font-semibold font-mono-tabular text-[var(--fg-primary)]">{value}</div>
      <div className="text-xs text-[var(--fg-muted)] mt-1">{sub}</div>
    </div>
  );
}
