import { useCallback, useState } from "react";
import {
  BarChart3,
  Compass,
  FileWarning,
  LandPlot,
  LogOut,
  Map as MapIcon,
  Moon,
  Radio,
  Settings,
  Sun,
} from "lucide-react";
import { useAuth } from "@/auth/AuthContext";
import { useTheme } from "@/theme/ThemeContext";
import { LoginPage } from "@/auth/LoginPage";
import { useMonitoringSSE } from "@/api/useSSE";
import type { SSEMonitoringEvent } from "@/api/types";
import { MonitoringMap } from "@/map/MonitoringMap";
import { DashboardView } from "@/features/dashboard/DashboardView";
import { AdminView } from "@/features/admin/AdminView";
import { ReportsView } from "@/features/reports/ReportsView";
import { AreasView } from "@/features/areas/AreasView";

type TabKey = "map" | "reports" | "areas" | "dashboard" | "admin";

export function App() {
  const { user, loading, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [tab, setTab] = useState<TabKey>("map");
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  // Cross-tab deep links from map inspector / quick actions
  const [deepReportId, setDeepReportId] = useState<string | null>(null);
  const [deepReportCoords, setDeepReportCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [deepAreaId, setDeepAreaId] = useState<string | null>(null);
  const [deepOpenSurvey, setDeepOpenSurvey] = useState(false);

  const handleSSEEvent = useCallback((ev: SSEMonitoringEvent) => {
    setRefreshSignal((n) => n + 1);
    const kindLabel = ev.entity === "report" ? "Laporan" : "Pemetaan";
    setToast(`${kindLabel} ${ev.code} · status ${ev.status}`);
    window.setTimeout(() => setToast(null), 5000);
  }, []);

  const { connected: sseConnected } = useMonitoringSSE(Boolean(user), handleSSEEvent);

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center bg-[var(--bg-canvas)] text-sm text-[var(--fg-secondary)]">
        Memuat sesi...
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  const allNavItems: { key: TabKey; label: string; Icon: typeof MapIcon; adminOnly?: boolean }[] = [
    { key: "map", label: "Peta", Icon: MapIcon },
    { key: "reports", label: "Laporan", Icon: FileWarning },
    { key: "areas", label: "Pemetaan", Icon: LandPlot },
    { key: "dashboard", label: "Dashboard", Icon: BarChart3 },
    { key: "admin", label: "Admin", Icon: Settings, adminOnly: true },
  ];
  const navItems = allNavItems.filter((item) => !item.adminOnly || user.role === "verifikator");

  return (
    <div className="h-full flex flex-col md:flex-row bg-[var(--bg-canvas)] text-[var(--fg-primary)]">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-60 shrink-0 flex-col border-r border-[var(--border-default)] bg-[var(--bg-surface)]">
        <div className="p-4 border-b border-[var(--border-default)] flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent)] text-[var(--accent-fg)]">
            <Compass className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold truncate">PetaPantau ID</div>
            <div className="text-[11px] text-[var(--fg-muted)] flex items-center gap-1">
              <Radio
                className={`h-3 w-3 ${sseConnected ? "text-[var(--signal-ok)]" : "text-[var(--fg-muted)]"}`}
              />
              <span>{sseConnected ? "Live terhubung" : "Menghubungkan..."}</span>
            </div>
          </div>
        </div>

        <nav className="flex-1 p-2.5 space-y-1" aria-label="Navigasi utama">
          {navItems.map(({ key, label, Icon }) => {
            const active = tab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                aria-current={active ? "page" : undefined}
                className={`w-full flex items-center gap-2.5 h-10 px-3 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "text-[var(--fg-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg-primary)]"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[var(--border-default)] space-y-2">
          <div className="text-xs">
            <div className="font-medium text-[var(--fg-primary)] truncate">{user.full_name}</div>
            <div className="text-[var(--fg-muted)] truncate">
              {user.role === "verifikator"
                ? "Verifikator · Nasional"
                : `Pelapor · ${user.assigned_region_name || user.assigned_region_code}`}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Ganti tema terang atau gelap"
              className="h-9 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--fg-secondary)] hover:text-[var(--fg-primary)] cursor-pointer"
            >
              {theme === "light" ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
              {theme === "light" ? "Gelap" : "Terang"}
            </button>
            <button
              type="button"
              onClick={() => logout()}
              className="h-9 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--fg-secondary)] hover:text-[var(--fg-primary)] cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              Keluar
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="relative flex-1 min-w-0 min-h-0 overflow-hidden">
        {tab === "map" && (
          <MonitoringMap
            refreshSignal={refreshSignal}
            onQuickCreateReport={(lat, lng) => {
              setDeepReportCoords({ lat, lng });
              setTab("reports");
            }}
            onQuickCreateArea={() => {
              setDeepOpenSurvey(true);
              setTab("areas");
            }}
            onOpenReport={(id) => {
              setDeepReportId(id);
              setTab("reports");
            }}
            onOpenArea={(id) => {
              setDeepAreaId(id);
              setTab("areas");
            }}
          />
        )}
        {tab === "reports" && (
          <ReportsView
            initialSelectedId={deepReportId}
            initialCreateCoords={deepReportCoords}
            onClearInitial={() => {
              setDeepReportId(null);
              setDeepReportCoords(null);
            }}
          />
        )}
        {tab === "areas" && (
          <AreasView
            initialSelectedId={deepAreaId}
            initialOpenSurvey={deepOpenSurvey}
            onClearInitial={() => {
              setDeepAreaId(null);
              setDeepOpenSurvey(false);
            }}
          />
        )}
        {tab === "dashboard" && <DashboardView />}
        {tab === "admin" && user.role === "verifikator" && <AdminView />}

        {toast && (
          <div
            role="status"
            className="fixed top-4 right-4 z-50 rounded-xl border border-[var(--accent)]/40 bg-[var(--bg-surface)] px-4 py-2.5 text-xs font-medium text-[var(--fg-primary)] shadow-xl"
          >
            Update Live: {toast}
          </div>
        )}
      </main>

      {/* Mobile Bottom Tab Bar (48px+ touch targets) */}
      <nav
        aria-label="Navigasi mobile"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 border-t border-[var(--border-default)] bg-[var(--bg-surface)]/95 backdrop-blur-md flex items-center justify-around px-1 pb-[env(safe-area-inset-bottom)]"
      >
        {navItems.map(({ key, label, Icon }) => {
          const active = tab === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              aria-current={active ? "page" : undefined}
              className={`flex flex-col items-center justify-center min-w-[56px] h-14 px-2 text-[11px] font-medium cursor-pointer ${
                active ? "text-[var(--accent)]" : "text-[var(--fg-muted)]"
              }`}
            >
              <Icon className="h-5 w-5 mb-0.5" aria-hidden="true" />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
