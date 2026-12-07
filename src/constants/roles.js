/**
 * Centralized Role Constants & Guardrailed Tenant Overrides for RelayPOS SaaS ERP
 */

export const ROLES = {
  SUPER_ADMIN: 'Super Admin',
  OWNER: 'Owner',
  ADMIN_PUSAT: 'Admin Pusat',
  ADMIN: 'Admin',
  KASIR: 'Kasir',
  STAFF_KANTOR: 'Staff Kantor',
  KARYAWAN_CUCI: 'Karyawan Cuci',
}

export const ROLE_PERMISSIONS = {
  CAN_MANAGE_TENANTS: [ROLES.SUPER_ADMIN],
  CAN_VIEW_CONSOLIDATION: [ROLES.SUPER_ADMIN, ROLES.OWNER],
  CAN_VIEW_EXECUTIVE_DASHBOARD: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT, ROLES.ADMIN],
  CAN_VIEW_FINANCE: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT, ROLES.ADMIN],
  CAN_DELETE_FINANCE: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT],
  CAN_VIEW_REPORTS: [ROLES.OWNER],
  CAN_VIEW_INVENTORY_STOCK: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT, ROLES.ADMIN, ROLES.KASIR, ROLES.STAFF_KANTOR],
  CAN_VIEW_INVENTORY_COST: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT, ROLES.ADMIN, ROLES.STAFF_KANTOR],
  CAN_MANAGE_INVENTORY: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT, ROLES.ADMIN, ROLES.STAFF_KANTOR],
  CAN_OPNAME_INVENTORY: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT, ROLES.ADMIN],
  CAN_MANAGE_CATALOG: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT],
  CAN_MANAGE_STAFF: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT, ROLES.ADMIN],
  CAN_ACCESS_POS: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT, ROLES.ADMIN, ROLES.KASIR],
  CAN_VOID_PAID_TRANSACTION: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT, ROLES.ADMIN],
  CAN_ACCESS_QUEUE: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT, ROLES.ADMIN, ROLES.KASIR, ROLES.KARYAWAN_CUCI],
  CAN_NOTIFY_CUSTOMER_WA: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT, ROLES.ADMIN, ROLES.KASIR],
  CAN_ACCESS_CRM: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT, ROLES.ADMIN],
  CAN_MANAGE_STORE_SETTINGS: [ROLES.SUPER_ADMIN, ROLES.OWNER],
  CAN_MANAGE_BANK_INTEGRATION: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT],
  CAN_MANAGE_API_KEYS: [ROLES.SUPER_ADMIN, ROLES.OWNER, ROLES.ADMIN_PUSAT],
}

/**
 * Guardrailed 10 policy switches across the 4 active login roles configurable by Owner per tenant.
 * Hard-ceiling boundaries (tenant/branch isolation, license, store settings, Owner prive, staff HPP) are never listed here.
 */
export const CONFIGURABLE_ROLE_SWITCHES = [
  {
    role: ROLES.ADMIN_PUSAT,
    displayLabel: 'Admin Pusat',
    roleDescription: 'Mengawasi operasional & keuangan lintas semua cabang dalam 1 perusahaan.',
    hardCeilingNote: 'Tidak bisa mengakses Lisensi Toko, Konsolidasi Multi-Outlet, Tarik Prive Owner, atau Hak Akses Role.',
    switches: [
      {
        key: 'CAN_VIEW_REPORTS',
        label: 'Lihat Laporan Akuntansi (SAK EMKM)',
        description: 'Izinkan Admin Pusat membuka halaman Laporan Laba Rugi, Neraca, & Buku Besar.',
        defaultValue: false,
        impactNote: 'Berguna jika pembukuan/pajak dipegang Admin Pusat.'
      },
      {
        key: 'CAN_MANAGE_CATALOG',
        label: 'Kelola Menu, Paket Cuci & Promo',
        description: 'Izinkan Admin Pusat menambah atau mengubah katalog menu, paket cuci, kategori, & diskon.',
        defaultValue: true,
        impactNote: 'Tetap tidak bisa membuka Lisensi atau Pengaturan Toko sensitif.'
      }
    ]
  },
  {
    role: ROLES.ADMIN,
    displayLabel: 'Admin Cabang',
    roleDescription: 'Supervisor operasional harian yang terisolasi pada 1 cabang penempatannya.',
    hardCeilingNote: 'Terkunci pada 1 cabang saja; tidak pernah bisa melihat cabang lain, Laporan SAK EMKM, atau Inbox Mutasi Bank.',
    switches: [
      {
        key: 'CAN_VIEW_EXECUTIVE_DASHBOARD',
        label: 'Lihat Dashboard Ringkasan Cabang',
        description: 'Izinkan Admin Cabang melihat grafik omzet & ringkasan performa cabangnya sendiri.',
        defaultValue: true,
        impactNote: 'Jika dimatikan, Admin Cabang langsung diarahkan ke POS & operasional harian.'
      },
      {
        key: 'CAN_DELETE_FINANCE',
        label: 'Edit / Hapus Transaksi Buku Kas',
        description: 'Izinkan Admin Cabang menghapus atau mengedit catatan pemasukan & pengeluaran cabangnya.',
        defaultValue: false,
        impactNote: 'Disarankan OFF untuk mencegah penghapusan transaksi tanpa jejak.'
      },
      {
        key: 'CAN_MANAGE_CATALOG',
        label: 'Kelola Katalog Menu & Paket Cabang',
        description: 'Izinkan Admin Cabang mengatur daftar menu, paket cuci, & diskon dari menu Pengaturan Katalog.',
        defaultValue: false,
        impactNote: 'Tetap tidak bisa membuka tab Lisensi, Rekening Kas, atau Pengaturan Struk.'
      },
      {
        key: 'CAN_ACCESS_CRM',
        label: 'Akses Pelanggan & CRM (/crm)',
        description: 'Izinkan Admin Cabang mengelola database pelanggan, histori kendaraan, dan program loyalty/stamp.',
        defaultValue: true,
        impactNote: 'Matikan jika pengelolaan CRM cukup ditangani oleh Kasir atau Admin Pusat.'
      }
    ]
  },
  {
    role: ROLES.KASIR,
    displayLabel: 'Kasir',
    roleDescription: 'Operator meja kasir frontliner untuk transaksi POS dan koordinasi antrean.',
    hardCeilingNote: 'Kirim struk & notifikasi mobil selesai via WhatsApp selalu aktif dan tidak dapat dibatasi; HPP modal, laporan laba rugi, buku kas cabang, dan daftar gaji tetap terkunci.',
    switches: [
      {
        key: 'CAN_VOID_PAID_TRANSACTION',
        label: 'VOID Transaksi yang Sudah Lunas',
        description: 'Izinkan Kasir membatalkan struk yang sudah dibayar lunas (membuka tagihan belum bayar tetap selalu bisa).',
        defaultValue: false,
        impactNote: 'Disarankan OFF; pembatalan struk lunas sebaiknya dilakukan Admin Cabang atau Owner.'
      },
      {
        key: 'CAN_VIEW_INVENTORY_STOCK',
        label: 'Lihat Sisa Stok Gudang (Tanpa HPP)',
        description: 'Izinkan Kasir memantau jumlah sisa stok produk/bahan di POS & halaman Gudang tanpa melihat harga modal.',
        defaultValue: true,
        impactNote: 'Membantu kasir mengecek ketersediaan stok minuman/merchandise.'
      },
      {
        key: 'CAN_ACCESS_CRM',
        label: 'Akses Pelanggan & CRM (/crm)',
        description: 'Izinkan Kasir membuka menu Pelanggan & CRM untuk kelola data pelanggan, follow-up WA, dan klaim reward.',
        defaultValue: false,
        impactNote: 'Aktifkan jika operasional CRM di outlet ini di-handle oleh Kasir.'
      }
    ]
  },
  {
    role: ROLES.STAFF_KANTOR,
    displayLabel: 'Staff Kantor',
    roleDescription: 'Petugas administrasi belakang & pembelian stok gudang cabang.',
    hardCeilingNote: 'Tidak pernah bisa melakukan Tarik Prive Owner, melihat Inbox Mutasi Bank, atau mengatur akun staf.',
    switches: [
      {
        key: 'CAN_VIEW_FINANCE',
        label: 'Akses Buku Kas Operasional (Tanpa Prive/Bank)',
        description: 'Izinkan Staff Kantor membuka Buku Kas Keuangan untuk mencatat operasional & pengeluaran cabang.',
        defaultValue: false,
        impactNote: 'Aktifkan jika Staff Kantor merangkap input pengeluaran/kas operasional.'
      },
      {
        key: 'CAN_OPNAME_INVENTORY',
        label: 'Lakukan Stock Opname Gudang',
        description: 'Izinkan Staff Kantor melakukan penyesuaian selisih stok opname langsung di halaman Gudang.',
        defaultValue: false,
        impactNote: 'Jika OFF, Staff Kantor hanya bisa melihat stok & input pembelian/restock.'
      }
    ]
  }
]

const CONFIGURABLE_SWITCH_LOOKUP = CONFIGURABLE_ROLE_SWITCHES.reduce((acc, group) => {
  acc[group.role] = group.switches.reduce((swAcc, sw) => {
    swAcc[sw.key] = sw
    return swAcc
  }, {})
  return acc
}, {})

export function isConfigurableRoleSwitch(role, permissionKey) {
  if (!role || !permissionKey) return false
  return Boolean(CONFIGURABLE_SWITCH_LOOKUP[role]?.[permissionKey])
}

export function sanitizeRoleOverrides(rawOverrides) {
  if (!rawOverrides || typeof rawOverrides !== 'object' || Array.isArray(rawOverrides)) {
    return {}
  }

  const sanitized = {}
  for (const group of CONFIGURABLE_ROLE_SWITCHES) {
    const rawRoleConfig = rawOverrides[group.role]
    if (!rawRoleConfig || typeof rawRoleConfig !== 'object' || Array.isArray(rawRoleConfig)) {
      continue
    }
    const cleanRoleConfig = {}
    for (const sw of group.switches) {
      if (typeof rawRoleConfig[sw.key] === 'boolean' && rawRoleConfig[sw.key] !== sw.defaultValue) {
        cleanRoleConfig[sw.key] = rawRoleConfig[sw.key]
      }
    }
    if (Object.keys(cleanRoleConfig).length > 0) {
      sanitized[group.role] = cleanRoleConfig
    }
  }
  return sanitized
}

export function hasPermission(role, permissionKey, roleOverrides = null) {
  if (!role || !permissionKey) return false
  const allowed = ROLE_PERMISSIONS[permissionKey]
  const defaultAllowed = Array.isArray(allowed) ? allowed.includes(role) : false

  if (
    roleOverrides &&
    typeof roleOverrides === 'object' &&
    isConfigurableRoleSwitch(role, permissionKey)
  ) {
    const overrideVal = roleOverrides[role]?.[permissionKey]
    if (typeof overrideVal === 'boolean') {
      return overrideVal
    }
  }

  return defaultAllowed
}

export function hasAnyPermission(role, permissionKeys = [], roleOverrides = null) {
  if (!role || !Array.isArray(permissionKeys) || permissionKeys.length === 0) return false
  return permissionKeys.some((key) => hasPermission(role, key, roleOverrides))
}

export function getRoleLandingRoute(role, { tenantCount = 1, hasQueue = true, roleOverrides = null, enableFounderConsole = true, canViewConsolidation = true } = {}) {
  if (role === ROLES.SUPER_ADMIN) return enableFounderConsole ? '/founder' : '/superadmin'
  if (role === ROLES.OWNER) {
    return tenantCount > 1 && canViewConsolidation ? '/konsolidasi' : '/dashboard'
  }
  if (role === ROLES.ADMIN_PUSAT) return '/finance'
  if (role === ROLES.STAFF_KANTOR) {
    return hasPermission(ROLES.STAFF_KANTOR, 'CAN_VIEW_FINANCE', roleOverrides) ? '/finance' : '/gudang'
  }
  if (role === ROLES.KARYAWAN_CUCI) return '/queue'
  if (role === ROLES.ADMIN || role === ROLES.KASIR) return '/pos'
  return '/pos'
}

export function isSuperAdmin(role) {
  return role === ROLES.SUPER_ADMIN
}

export function isOwner(role) {
  return role === ROLES.OWNER
}

export function isAdminPusat(role) {
  return role === ROLES.ADMIN_PUSAT
}

export function isOwnerOrSuperAdmin(role) {
  return role === ROLES.OWNER || role === ROLES.SUPER_ADMIN
}

export function isTenantWideManager(role) {
  return role === ROLES.SUPER_ADMIN || role === ROLES.OWNER || role === ROLES.ADMIN_PUSAT
}

export function isManagement(role) {
  return (
    role === ROLES.SUPER_ADMIN ||
    role === ROLES.OWNER ||
    role === ROLES.ADMIN_PUSAT ||
    role === ROLES.ADMIN
  )
}

export function isCashier(role) {
  return role === ROLES.KASIR
}

export function getRoleDisplayLabel(role) {
  if (role === ROLES.ADMIN) return 'Admin Cabang'
  if (role === ROLES.ADMIN_PUSAT) return 'Admin Pusat'
  return role || '-'
}
