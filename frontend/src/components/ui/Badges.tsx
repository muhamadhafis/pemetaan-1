import { AlertTriangle, CheckCircle2, Clock, FileEdit, Loader2, XCircle } from "lucide-react";

const STATUS_META: Record<string, { label: string; tone: string; Icon: typeof Clock }> = {
  baru: { label: "Baru", tone: "bg-amber-500/15 text-[var(--signal-warn)] border-amber-500/30", Icon: Clock },
  diverifikasi: { label: "Diverifikasi", tone: "bg-emerald-500/15 text-[var(--signal-ok)] border-emerald-500/30", Icon: CheckCircle2 },
  diproses: { label: "Diproses", tone: "bg-sky-500/15 text-[var(--signal-info)] border-sky-500/30", Icon: Loader2 },
  selesai: { label: "Selesai", tone: "bg-emerald-500/15 text-[var(--signal-ok)] border-emerald-500/30", Icon: CheckCircle2 },
  ditolak: { label: "Ditolak", tone: "bg-rose-500/15 text-[var(--signal-danger)] border-rose-500/30", Icon: XCircle },
  draft: { label: "Draft", tone: "bg-slate-500/15 text-[var(--fg-secondary)] border-slate-500/30", Icon: FileEdit },
  diajukan: { label: "Diajukan", tone: "bg-amber-500/15 text-[var(--signal-warn)] border-amber-500/30", Icon: Clock },
  terverifikasi: { label: "Terverifikasi", tone: "bg-emerald-500/15 text-[var(--signal-ok)] border-emerald-500/30", Icon: CheckCircle2 },
  revisi: { label: "Perlu Revisi", tone: "bg-rose-500/15 text-[var(--signal-danger)] border-rose-500/30", Icon: AlertTriangle },
};

const URGENCY_META: Record<string, { label: string; tone: string }> = {
  low: { label: "Rendah", tone: "bg-slate-500/15 text-[var(--fg-secondary)] border-slate-500/30" },
  medium: { label: "Sedang", tone: "bg-sky-500/15 text-[var(--signal-info)] border-sky-500/30" },
  high: { label: "Tinggi", tone: "bg-amber-500/15 text-[var(--signal-warn)] border-amber-500/30" },
  critical: { label: "Kritis", tone: "bg-rose-500/15 text-[var(--signal-danger)] border-rose-500/30" },
};

export function StatusBadge({ status }: { status: string }) {
  const meta = STATUS_META[status] ?? {
    label: status,
    tone: "bg-slate-500/15 text-[var(--fg-secondary)] border-slate-500/30",
    Icon: Clock,
  };
  const Icon = meta.Icon;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${meta.tone}`}>
      <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{meta.label}</span>
    </span>
  );
}

export function UrgencyBadge({ urgency }: { urgency: string }) {
  const meta = URGENCY_META[urgency] ?? {
    label: urgency,
    tone: "bg-slate-500/15 text-[var(--fg-secondary)] border-slate-500/30",
  };
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${meta.tone}`}>
      {meta.label}
    </span>
  );
}

export function formatArea(areaM2: number): string {
  if (areaM2 >= 10000) {
    return `${(areaM2 / 10000).toLocaleString("id-ID", { maximumFractionDigits: 3 })} ha`;
  }
  return `${areaM2.toLocaleString("id-ID", { maximumFractionDigits: 1 })} m²`;
}

export function formatDateTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat("id-ID", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}
