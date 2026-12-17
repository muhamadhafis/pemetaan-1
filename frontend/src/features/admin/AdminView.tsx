import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Plus, Tag, UserCheck, UserX, Users } from "lucide-react";
import { api, ApiError } from "@/api/client";
import type { AdminUser, Category, RegionItem } from "@/api/types";

export function AdminView() {
  const [tab, setTab] = useState<"users" | "categories">("users");

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6 pb-24 sm:pb-8">
      <div className="max-w-6xl mx-auto space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-[var(--fg-primary)]">Administrasi Sistem</h1>
            <p className="text-sm text-[var(--fg-secondary)]">
              Kelola akun pelapor tiap daerah, wilayah tugas, dan kategori dinamis.
            </p>
          </div>
          <div className="inline-flex rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-1">
            <button
              type="button"
              onClick={() => setTab("users")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium cursor-pointer ${
                tab === "users" ? "bg-[var(--accent)] text-[var(--accent-fg)]" : "text-[var(--fg-secondary)]"
              }`}
            >
              <Users className="h-4 w-4" />
              Pengguna & Wilayah
            </button>
            <button
              type="button"
              onClick={() => setTab("categories")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium cursor-pointer ${
                tab === "categories" ? "bg-[var(--accent)] text-[var(--accent-fg)]" : "text-[var(--fg-secondary)]"
              }`}
            >
              <Tag className="h-4 w-4" />
              Kategori
            </button>
          </div>
        </div>

        {tab === "users" ? <UsersSection /> : <CategoriesSection />}
      </div>
    </div>
  );
}

function RegionCascadePicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (code: string) => void;
}) {
  const [prov, setProv] = useState("");
  const [reg, setReg] = useState("");
  const [dist, setDist] = useState("");
  const [vill, setVill] = useState("");

  const provQ = useQuery({ queryKey: ["wilayah-children", "root"], queryFn: () => api.listWilayahChildren() });
  const regQ = useQuery({
    queryKey: ["wilayah-children", prov],
    queryFn: () => api.listWilayahChildren(prov),
    enabled: Boolean(prov),
  });
  const distQ = useQuery({
    queryKey: ["wilayah-children", reg],
    queryFn: () => api.listWilayahChildren(reg),
    enabled: Boolean(reg),
  });
  const villQ = useQuery({
    queryKey: ["wilayah-children", dist],
    queryFn: () => api.listWilayahChildren(dist),
    enabled: Boolean(dist),
  });

  const selectClass =
    "w-full h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 text-sm text-[var(--fg-primary)]";

  return (
    <div className="space-y-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)]/50 p-3">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-[var(--fg-primary)]">Pilih Wilayah Tugas Pelapor</span>
        <span className="font-mono-tabular text-[var(--accent)] font-semibold">{value || "Belum dipilih"}</span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <select
          aria-label="Provinsi"
          value={prov}
          onChange={(e) => {
            const v = e.target.value;
            setProv(v);
            setReg("");
            setDist("");
            setVill("");
            onChange(v);
          }}
          className={selectClass}
        >
          <option value="">1. Pilih Provinsi...</option>
          {provQ.data?.items.map((r: RegionItem) => (
            <option key={r.code} value={r.code}>
              {r.name}
            </option>
          ))}
        </select>

        <select
          aria-label="Kabupaten/Kota"
          value={reg}
          disabled={!prov}
          onChange={(e) => {
            const v = e.target.value;
            setReg(v);
            setDist("");
            setVill("");
            onChange(v || prov);
          }}
          className={selectClass}
        >
          <option value="">2. Semua Kab/Kota (opsional)</option>
          {regQ.data?.items.map((r: RegionItem) => (
            <option key={r.code} value={r.code}>
              {r.name}
            </option>
          ))}
        </select>

        <select
          aria-label="Kecamatan"
          value={dist}
          disabled={!reg}
          onChange={(e) => {
            const v = e.target.value;
            setDist(v);
            setVill("");
            onChange(v || reg);
          }}
          className={selectClass}
        >
          <option value="">3. Semua Kecamatan (opsional)</option>
          {distQ.data?.items.map((r: RegionItem) => (
            <option key={r.code} value={r.code}>
              {r.name}
            </option>
          ))}
        </select>

        <select
          aria-label="Desa/Kelurahan"
          value={vill}
          disabled={!dist}
          onChange={(e) => {
            const v = e.target.value;
            setVill(v);
            onChange(v || dist);
          }}
          className={selectClass}
        >
          <option value="">4. Semua Desa/Kel (opsional)</option>
          {villQ.data?.items.map((r: RegionItem) => (
            <option key={r.code} value={r.code}>
              {r.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

function UsersSection() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["admin-users"], queryFn: api.listUsers });

  const [showForm, setShowForm] = useState(false);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"pelapor" | "verifikator">("pelapor");
  const [regionCode, setRegionCode] = useState("");
  const [formErr, setFormErr] = useState("");

  const createMut = useMutation({
    mutationFn: api.createUser,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-users"] });
      setShowForm(false);
      setUsername("");
      setEmail("");
      setFullName("");
      setPassword("");
      setRegionCode("");
      setFormErr("");
    },
    onError: (err) => setFormErr(err instanceof ApiError ? err.message : "Gagal membuat pengguna"),
  });

  const toggleActiveMut = useMutation({
    mutationFn: (u: AdminUser) =>
      api.updateUser(u.id, {
        full_name: u.full_name,
        email: u.email,
        role: u.role,
        assigned_region_code: u.assigned_region_code,
        is_active: !u.is_active,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin-users"] }),
  });

  const resetPwdMut = useMutation({
    mutationFn: ({ id, pwd }: { id: string; pwd: string }) => api.resetUserPassword(id, pwd),
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormErr("");
    if (role === "pelapor" && !regionCode) {
      setFormErr("Pilih minimal Provinsi wilayah tugas untuk Pelapor.");
      return;
    }
    createMut.mutate({
      username,
      email,
      full_name: fullName,
      password,
      role,
      assigned_region_code: role === "pelapor" ? regionCode : null,
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] text-sm font-medium cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          {showForm ? "Tutup Form" : "Tambah Pengguna"}
        </button>
      </div>

      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 sm:p-5 space-y-3.5"
        >
          <h2 className="text-sm font-semibold text-[var(--fg-primary)]">Buat Akun Internal Baru</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              required
              placeholder="Username (mis. pelapor.bandung)"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 text-sm"
            />
            <input
              required
              type="email"
              placeholder="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 text-sm"
            />
            <input
              required
              placeholder="Nama Lengkap"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 text-sm"
            />
            <input
              required
              type="password"
              minLength={8}
              placeholder="Kata sandi awal (min. 8 karakter)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 text-sm"
            />
          </div>

          <div className="flex items-center gap-4 text-sm">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="role"
                checked={role === "pelapor"}
                onChange={() => setRole("pelapor")}
                className="accent-[var(--accent)]"
              />
              <span>Pelapor Daerah</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="role"
                checked={role === "verifikator"}
                onChange={() => setRole("verifikator")}
                className="accent-[var(--accent)]"
              />
              <span>Verifikator Nasional (Admin)</span>
            </label>
          </div>

          {role === "pelapor" && <RegionCascadePicker value={regionCode} onChange={setRegionCode} />}

          {formErr && <p className="text-sm text-[var(--signal-danger)]">{formErr}</p>}

          <button
            type="submit"
            disabled={createMut.isPending}
            className="h-10 px-5 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] text-sm font-medium disabled:opacity-50 cursor-pointer"
          >
            {createMut.isPending ? "Menyimpan..." : "Simpan Pengguna"}
          </button>
        </form>
      )}

      <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-[var(--border-default)] bg-[var(--bg-subtle)]/60 text-xs uppercase text-[var(--fg-muted)]">
            <tr>
              <th className="px-4 py-3">Pengguna</th>
              <th className="px-4 py-3">Role</th>
              <th className="px-4 py-3">Wilayah Tugas</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-default)]">
            {data?.items.map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-3">
                  <div className="font-medium text-[var(--fg-primary)]">{u.full_name}</div>
                  <div className="text-xs text-[var(--fg-muted)]">
                    @{u.username} · {u.email}
                  </div>
                </td>
                <td className="px-4 py-3 capitalize">{u.role}</td>
                <td className="px-4 py-3 text-xs text-[var(--fg-secondary)]">
                  {u.role === "verifikator" ? (
                    <span className="font-medium text-[var(--accent)]">Seluruh Indonesia</span>
                  ) : (
                    <span>
                      {u.assigned_region_name || u.assigned_region_code}{" "}
                      <span className="font-mono-tabular text-[var(--fg-muted)]">({u.assigned_region_code})</span>
                    </span>
                  )}
                </td>
                <td className="px-4 py-3 text-xs">
                  <span className={u.is_active ? "text-[var(--signal-ok)] font-medium" : "text-[var(--signal-danger)] font-medium"}>
                    {u.is_active ? "Aktif" : "Nonaktif"}
                  </span>
                </td>
                <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => {
                      const nextPwd = window.prompt(`Masukkan kata sandi baru untuk @${u.username} (min. 8 karakter):`);
                      if (nextPwd && nextPwd.length >= 8) {
                        resetPwdMut.mutate({ id: u.id, pwd: nextPwd });
                      }
                    }}
                    title="Reset kata sandi"
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] px-2.5 py-1.5 text-xs hover:border-[var(--accent)] cursor-pointer"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleActiveMut.mutate(u)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] px-2.5 py-1.5 text-xs hover:border-[var(--accent)] cursor-pointer"
                  >
                    {u.is_active ? <UserX className="h-3.5 w-3.5" /> : <UserCheck className="h-3.5 w-3.5" />}
                    {u.is_active ? "Nonaktifkan" : "Aktifkan"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CategoriesSection() {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["categories", "all"],
    queryFn: () => api.listCategories(undefined, true),
  });

  const [domain, setDomain] = useState<"report" | "mapped_area">("report");
  const [name, setName] = useState("");
  const [colorHex, setColorHex] = useState("#0f766e");
  const [err, setErr] = useState("");

  const createMut = useMutation({
    mutationFn: api.createCategory,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["categories"] });
      setName("");
      setErr("");
    },
    onError: (e) => setErr(e instanceof ApiError ? e.message : "Gagal menambah kategori"),
  });

  const toggleMut = useMutation({
    mutationFn: (c: Category) =>
      api.updateCategory(c.id, {
        domain: c.domain,
        name: c.name,
        slug: c.slug,
        color_hex: c.color_hex,
        icon: c.icon,
        is_active: !c.is_active,
        sort_order: c.sort_order,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["categories"] }),
  });

  const handleAdd = (e: FormEvent) => {
    e.preventDefault();
    const slug = name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    createMut.mutate({
      domain,
      name: name.trim(),
      slug,
      color_hex: colorHex,
      icon: domain === "report" ? "map-pin" : "layers",
      is_active: true,
      sort_order: 10,
    });
  };

  return (
    <div className="space-y-4">
      <form
        onSubmit={handleAdd}
        className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 flex flex-wrap items-end gap-3"
      >
        <div>
          <label className="block text-xs text-[var(--fg-muted)] mb-1">Domain</label>
          <select
            value={domain}
            onChange={(e) => setDomain(e.target.value as "report" | "mapped_area")}
            className="h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 text-sm"
          >
            <option value="report">Pelaporan</option>
            <option value="mapped_area">Pemetaan Tanah</option>
          </select>
        </div>
        <div className="flex-1 min-w-48">
          <label className="block text-xs text-[var(--fg-muted)] mb-1">Nama Kategori Baru</label>
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Mis. Jembatan Rusak / Lahan Wakaf"
            className="w-full h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 text-sm"
          />
        </div>
        <div>
          <label className="block text-xs text-[var(--fg-muted)] mb-1">Warna</label>
          <input
            type="color"
            value={colorHex}
            onChange={(e) => setColorHex(e.target.value)}
            className="h-10 w-12 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-1 cursor-pointer"
          />
        </div>
        <button
          type="submit"
          disabled={createMut.isPending}
          className="h-10 px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] text-sm font-medium cursor-pointer"
        >
          Tambah
        </button>
        {err && <div className="w-full text-xs text-[var(--signal-danger)]">{err}</div>}
      </form>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {(["report", "mapped_area"] as const).map((dom) => (
          <div key={dom} className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
            <h3 className="text-sm font-semibold mb-3">
              {dom === "report" ? "Kategori Pelaporan" : "Kategori Pemetaan Tanah/Wilayah"}
            </h3>
            <div className="divide-y divide-[var(--border-default)]">
              {data?.items
                .filter((c) => c.domain === dom)
                .map((c) => (
                  <div key={c.id} className="py-2.5 flex items-center justify-between gap-2 text-sm">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="h-3 w-3 rounded-full shrink-0" style={{ backgroundColor: c.color_hex }} />
                      <span className={c.is_active ? "text-[var(--fg-primary)]" : "text-[var(--fg-muted)] line-through"}>
                        {c.name}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleMut.mutate(c)}
                      className="text-xs rounded-lg border border-[var(--border-strong)] px-2.5 py-1 hover:border-[var(--accent)] cursor-pointer"
                    >
                      {c.is_active ? "Nonaktifkan" : "Aktifkan"}
                    </button>
                  </div>
                ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
