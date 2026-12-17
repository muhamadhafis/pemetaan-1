import type {
  AdminUser,
  AuditLog,
  AuthResponse,
  Category,
  DashboardSummary,
  GeometryValidationResult,
  MappedAreaDTO,
  MediaFile,
  OverlapWarning,
  RegionItem,
  ReportDTO,
  ReverseGeocodeResponse,
  UnifiedSearchResponse,
} from "./types";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
  });

  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) message = data.error;
    } catch {
      // ignore non-JSON error
    }
    throw new ApiError(res.status, message);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  // Auth
  login: (identifier: string, password: string) =>
    request<AuthResponse>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ identifier, password }),
    }),
  logout: () => request<{ ok: boolean }>("/api/v1/auth/logout", { method: "POST" }),
  me: () => request<AuthResponse>("/api/v1/auth/me"),

  // Categories
  listCategories: (domain?: "report" | "mapped_area", includeInactive = false) => {
    const qs = new URLSearchParams();
    if (domain) qs.set("domain", domain);
    if (includeInactive) qs.set("include_inactive", "true");
    return request<{ items: Category[] }>(`/api/v1/categories?${qs.toString()}`);
  },
  createCategory: (payload: Omit<Category, "id">) =>
    request<Category>("/api/v1/admin/categories", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateCategory: (id: string, payload: Omit<Category, "id">) =>
    request<Category>(`/api/v1/admin/categories/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  // Search & Wilayah
  search: (q: string, opts?: { lat?: number; lng?: number; limit?: number }) => {
    const qs = new URLSearchParams({ q });
    if (opts?.lat !== undefined && opts?.lng !== undefined) {
      qs.set("lat", opts.lat.toFixed(6));
      qs.set("lng", opts.lng.toFixed(6));
    }
    if (opts?.limit) qs.set("limit", String(opts.limit));
    return request<UnifiedSearchResponse>(`/api/v1/search?${qs.toString()}`);
  },
  reverseGeocode: (lat: number, lng: number) =>
    request<ReverseGeocodeResponse>(`/api/v1/geocode/reverse?lat=${lat.toFixed(7)}&lng=${lng.toFixed(7)}`),
  listWilayahChildren: (parent?: string) => {
    const qs = parent ? `?parent=${encodeURIComponent(parent)}` : "";
    return request<{ items: RegionItem[] }>(`/api/v1/wilayah/children${qs}`);
  },
  getWilayah: (code: string) => request<RegionItem>(`/api/v1/wilayah/${encodeURIComponent(code)}`),
  getWilayahGeoJSON: (code: string) =>
    request<GeoJSON.Feature>(`/api/v1/wilayah/${encodeURIComponent(code)}/geojson`),

  // Reports
  listReports: (params?: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams();
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== "") qs.set(k, String(v));
      }
    }
    return request<{ items: ReportDTO[]; total: number; page: number; page_size: number }>(
      `/api/v1/reports?${qs.toString()}`
    );
  },
  getReport: (id: string) =>
    request<{ report: ReportDTO; media: MediaFile[]; audit_logs: AuditLog[] }>(`/api/v1/reports/${id}`),
  createReport: (payload: {
    category_id: string;
    mapped_area_id?: string | null;
    title: string;
    description: string;
    urgency: ReportDTO["urgency"];
    lng: number;
    lat: number;
    accuracy_m?: number | null;
    address_text?: string;
  }) =>
    request<ReportDTO>("/api/v1/reports", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  verifyReport: (id: string, status: ReportDTO["status"], note: string) =>
    request<ReportDTO>(`/api/v1/reports/${id}/verify`, {
      method: "POST",
      body: JSON.stringify({ status, note }),
    }),

  // Mapped Areas
  validateAreaGeometry: (geometry: GeoJSON.Geometry | GeoJSON.Feature, excludeId?: string) =>
    request<GeometryValidationResult>("/api/v1/mapped-areas/validate", {
      method: "POST",
      body: JSON.stringify({ geometry, exclude_id: excludeId ?? null }),
    }),
  listAreas: (params?: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams();
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== "") qs.set(k, String(v));
      }
    }
    return request<{ items: MappedAreaDTO[]; total: number; page: number; page_size: number }>(
      `/api/v1/mapped-areas?${qs.toString()}`
    );
  },
  getArea: (id: string) =>
    request<{
      area: MappedAreaDTO;
      overlaps: OverlapWarning[];
      media: MediaFile[];
      audit_logs: AuditLog[];
    }>(`/api/v1/mapped-areas/${id}`),
  createArea: (payload: {
    category_id: string;
    name: string;
    owner_name?: string;
    description?: string;
    status: "draft" | "diajukan";
    geometry: GeoJSON.Geometry;
    capture_method: MappedAreaDTO["capture_method"];
    gps_meta?: Record<string, unknown>;
    address_text?: string;
  }) =>
    request<{ area: MappedAreaDTO; overlaps: OverlapWarning[] }>("/api/v1/mapped-areas", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateArea: (
    id: string,
    payload: Partial<{
      category_id: string;
      name: string;
      owner_name: string;
      description: string;
      status: MappedAreaDTO["status"];
      geometry: GeoJSON.Geometry;
      capture_method: MappedAreaDTO["capture_method"];
      gps_meta: Record<string, unknown>;
      address_text: string;
    }>
  ) =>
    request<{ area: MappedAreaDTO; overlaps: OverlapWarning[] }>(`/api/v1/mapped-areas/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  verifyArea: (id: string, status: "terverifikasi" | "revisi", note: string) =>
    request<MappedAreaDTO>(`/api/v1/mapped-areas/${id}/verify`, {
      method: "POST",
      body: JSON.stringify({ status, note }),
    }),

  // Media
  uploadMedia: (form: FormData) =>
    request<MediaFile>("/api/v1/media/upload", {
      method: "POST",
      body: form,
    }),
  deleteMedia: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/media/${id}`, { method: "DELETE" }),

  // Dashboard
  dashboardSummary: () => request<DashboardSummary>("/api/v1/dashboard/summary"),

  // Admin Users
  listUsers: () => request<{ items: AdminUser[] }>("/api/v1/admin/users"),
  createUser: (payload: {
    username: string;
    email: string;
    full_name: string;
    password: string;
    role: "verifikator" | "pelapor";
    assigned_region_code?: string | null;
  }) =>
    request<AdminUser>("/api/v1/admin/users", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateUser: (
    id: string,
    payload: {
      full_name: string;
      email: string;
      role: "verifikator" | "pelapor";
      assigned_region_code?: string | null;
      is_active: boolean;
    }
  ) =>
    request<AdminUser>(`/api/v1/admin/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  resetUserPassword: (id: string, password: string) =>
    request<{ ok: boolean }>(`/api/v1/admin/users/${id}/reset-password`, {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
};
