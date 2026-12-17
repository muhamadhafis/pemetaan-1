export type UserRole = "verifikator" | "pelapor";

export interface Principal {
  id: string;
  username: string;
  email: string;
  full_name: string;
  role: UserRole;
  assigned_region_code: string | null;
  assigned_region_level: number | null;
  assigned_region_name: string | null;
}

export interface AppPublicConfig {
  satellite_tile_url: string;
  satellite_attribution: string;
  basemap_online_fallback: boolean;
  basemap_version?: string;
}

export interface AuthResponse {
  user: Principal;
  app_config: AppPublicConfig;
}

export interface Category {
  id: string;
  domain: "report" | "mapped_area";
  name: string;
  slug: string;
  color_hex: string;
  icon: string;
  is_active: boolean;
  sort_order: number;
}

export interface RegionItem {
  code: string;
  code_compact: string;
  parent_code: string | null;
  level: number;
  admin_type: string;
  name: string;
  full_name: string;
  province_code: string;
  regency_code: string | null;
  district_code: string | null;
  center_lng: number;
  center_lat: number;
  bbox_min_lng: number;
  bbox_min_lat: number;
  bbox_max_lng: number;
  bbox_max_lat: number;
  area_km2: number;
}

export interface RegionSearchResult {
  code: string;
  code_compact: string;
  level: number;
  admin_type: string;
  name: string;
  full_name: string;
  province_code: string;
  regency_code: string | null;
  district_code: string | null;
  center_lng: number;
  center_lat: number;
  bbox: [number, number, number, number];
  score: number;
}

export interface PlaceSearchResult {
  display_name: string;
  name: string;
  street?: string;
  locality?: string;
  city?: string;
  state?: string;
  osm_key?: string;
  osm_value?: string;
  category_label?: string;
  source?: string;
  lng: number;
  lat: number;
  extent?: number[];
}

export interface UnifiedSearchResponse {
  query: string;
  regions: RegionSearchResult[];
  places: PlaceSearchResult[];
  photon_available: boolean;
}

export interface ReverseGeocodeResponse {
  region: {
    is_defined: boolean;
    match_level: number;
    distance_meters: number;
    region_code: string | null;
    province_code: string;
    province_name: string;
    regency_code: string | null;
    regency_name: string | null;
    district_code: string | null;
    district_name: string | null;
    village_code: string | null;
    village_name: string | null;
    admin_type: string | null;
    full_name: string;
  };
  street_address: string;
  in_scope: boolean;
}

export interface ReportDTO {
  id: string;
  report_code: string;
  reporter_id: string;
  reporter_name: string;
  category_id: string;
  category_name: string;
  category_color: string;
  mapped_area_id: string | null;
  title: string;
  description: string;
  urgency: "low" | "medium" | "high" | "critical";
  status: "baru" | "diverifikasi" | "diproses" | "selesai" | "ditolak";
  lng: number;
  lat: number;
  accuracy_m: number | null;
  province_code: string;
  regency_code: string | null;
  district_code: string | null;
  village_code: string | null;
  region_name: string;
  address_text: string;
  verifier_id: string | null;
  verifier_name: string | null;
  verifier_note: string;
  verified_at: string | null;
  media_count: number;
  created_at: string;
  updated_at: string;
}

export interface OverlapWarning {
  id: string;
  area_code: string;
  name: string;
  status: string;
  overlap_m2: number;
}

export interface GeometryValidationResult {
  valid: boolean;
  reason?: string;
  area_m2: number;
  area_ha: number;
  perimeter_m: number;
  centroid_lng: number;
  centroid_lat: number;
  normalized_geojson?: GeoJSON.MultiPolygon;
  region?: ReverseGeocodeResponse["region"];
  in_scope: boolean;
  overlaps: OverlapWarning[];
}

export interface MappedAreaDTO {
  id: string;
  area_code: string;
  mapper_id: string;
  mapper_name: string;
  category_id: string;
  category_name: string;
  category_color: string;
  name: string;
  owner_name: string;
  description: string;
  status: "draft" | "diajukan" | "terverifikasi" | "revisi";
  geometry?: GeoJSON.MultiPolygon;
  centroid_lng: number;
  centroid_lat: number;
  area_m2: number;
  area_ha: number;
  perimeter_m: number;
  capture_method: "gps_walk" | "gps_patok" | "manual_draw" | "hybrid" | "import_file";
  gps_meta: Record<string, unknown>;
  province_code: string;
  regency_code: string | null;
  district_code: string | null;
  village_code: string | null;
  region_name: string;
  address_text: string;
  verifier_id: string | null;
  verifier_name: string | null;
  verifier_note: string;
  verified_at: string | null;
  media_count: number;
  report_count: number;
  created_at: string;
  updated_at: string;
}

export interface MediaFile {
  id: string;
  entity_type: "report" | "mapped_area";
  entity_id: string;
  mime_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  exif_lat: number | null;
  exif_lng: number | null;
  caption: string;
  uploaded_by: string;
  created_at: string;
}

export interface AuditLog {
  id: number;
  entity_type: string;
  entity_id: string;
  actor_id: string | null;
  actor_name: string;
  actor_role: string;
  action: string;
  from_status: string | null;
  to_status: string | null;
  note: string;
  created_at: string;
}

export interface AdminUser {
  id: string;
  username: string;
  email: string;
  full_name: string;
  role: UserRole;
  assigned_region_code: string | null;
  assigned_region_level: number | null;
  assigned_region_name: string | null;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
}

export interface DashboardSummary {
  kpi: {
    total_reports: number;
    pending_reports: number;
    total_areas: number;
    pending_areas: number;
    total_area_ha: number;
  };
  reports_by_status: { key: string; count: number }[];
  reports_by_urgency: { key: string; count: number }[];
  areas_by_status: { key: string; count: number }[];
  trend_30d: { date: string; reports_count: number; areas_count: number }[];
  top_regions: {
    code: string;
    name: string;
    reports: number;
    areas: number;
    total_area_ha: number;
  }[];
  categories: {
    id: string;
    domain: string;
    name: string;
    color_hex: string;
    count: number;
  }[];
  data_freshness?: DataFreshness;
}

export interface DataFreshness {
  wilayah: {
    version: string;
    release_date: string;
    source: string;
  };
  basemap: {
    mode: "self_hosted" | "online_live" | "admin_only" | "disabled";
    label: string;
    date: string;
    updated_at: string;
    stale: boolean;
    note: string;
  };
  geocoder: {
    mode: "self_hosted" | "online_live" | "admin_only" | "disabled";
    label: string;
    date: string;
    updated_at: string;
    stale: boolean;
    note: string;
  };
  overture?: {
    enabled: boolean;
    release_tag: string;
    release_date: string;
    row_count: number;
    stale: boolean;
    note: string;
  };
  satellite: {
    enabled: boolean;
    provider: string;
    note: string;
  };
}

export interface SSEMonitoringEvent {
  entity: "report" | "mapped_area";
  action: string;
  id: string;
  code: string;
  status: string;
  province_code: string;
  regency_code: string | null;
  district_code: string | null;
  village_code: string | null;
  at: string;
}
