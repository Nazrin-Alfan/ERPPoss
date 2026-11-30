import fs from 'node:fs'
import path from 'node:path'
import React from 'react'
import { describe, it, expect } from 'vitest'
import { renderToString } from 'react-dom/server'
import RelayLogo from '../../brand/RelayLogo'
import {
  Button,
  Badge,
  Card,
  CardHeader,
  CardContent,
  Input,
  SearchInput,
  CurrencyInput,
  FieldGroup,
  Stepper,
  StatCard,
  LoadingState,
  EmptyState,
  ErrorState,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle
} from '../index'

const ROOT = process.cwd()

const WAVE4_1_CLEAN_FILES = [
  'src/pages/Login.jsx',
  'src/pages/ForgotPassword.jsx',
  'src/pages/ResetPassword.jsx',
  'src/pages/LandingPage.jsx',
  'src/pages/UserManualPage.jsx',
  'src/components/auth/ActivateLicenseModal.jsx',
  'src/components/auth/ChangePasswordModal.jsx',
  'src/components/auth/LicenseExpiredLockout.jsx',
  'src/components/ErrorBoundary.jsx'
]

const WAVE4_2A_CLEAN_FILES = [
  'src/pages/Dashboard.jsx',
  'src/pages/CarwashQueue.jsx',
  'src/components/InteractiveCalendar.jsx',
  'src/components/common/CustomCategoryPicker.jsx',
  'src/components/auth/OnboardingWizardModal.jsx',
  'src/components/dashboard/ExpenseDetailModal.jsx',
  'src/components/dashboard/AIPromptBuilderModal.jsx',
  'src/components/dashboard/ExecutivePromptStudio.jsx'
]

const WAVE4_2B_CLEAN_FILES = [
  'src/pages/pos/HybridPOSPage.jsx',
  'src/pages/pos/POSDispatcher.jsx',
  'src/components/pos/CrewDailyCommissionModal.jsx',
  'src/components/pos/CustomerLoyaltyBanner.jsx',
  'src/components/pos/MerchandiseCatalog.jsx',
  'src/components/pos/ShiftClosingModal.jsx',
  'src/components/pos/VoidReasonModal.jsx'
]

const WAVE4_3_CLEAN_FILES = [
  'src/pages/Finance.jsx',
  'src/components/finance/BankMutationInboxTab.jsx',
  'src/components/finance/OwnerWithdrawalModal.jsx',
  'src/pages/Reports.jsx',
  'src/components/reports/GeneralLedgerView.jsx',
  'src/pages/Gudang.jsx',
  'src/pages/Karyawan.jsx',
  'src/components/karyawan/CoOwnerInviteCard.jsx',
  'src/pages/CRM.jsx',
  'src/services/crmService.js',
  'src/components/common/ImageUploadPaste.jsx',
  'src/pages/Admin.jsx',
  'src/components/admin/BankEmailBindingModal.jsx',
  'src/components/admin/CarwashPackageManager.jsx',
  'src/components/admin/MerchandiseManager.jsx',
  'src/components/admin/MenuHppCalculator.jsx',
  'src/components/admin/LicenseManager.jsx',
  'src/pages/Konsolidasi.jsx'
]

const WAVE4_4_CLEAN_FILES = [
  'src/pages/Founder.jsx',
  'src/pages/SuperAdmin.jsx',
  'src/pages/Database.jsx'
]

const PHASE3_CLEAN_FILES = [
  'src/index.css',
  'src/context/ThemeContext.jsx',
  'src/components/brand/RelayLogo.jsx',
  'src/components/ui/Button.jsx',
  'src/components/ui/Badge.jsx',
  'src/components/ui/Card.jsx',
  'src/components/ui/Containers.jsx',
  'src/components/ui/Input.jsx',
  'src/components/ui/Stepper.jsx',
  'src/components/ui/StatCard.jsx',
  'src/components/ui/UIStates.jsx',
  'src/components/ui/Dialog.jsx',
  'src/components/ui/Tabs.jsx',
  'src/components/ui/Table.jsx',
  'src/components/ui/tables/LedgerTable.jsx',
  'src/components/Sidebar.jsx',
  'src/components/TenantSwitcher.jsx',
  'src/components/layout/ExecutiveLayout.jsx',
  'src/components/layout/FounderLayout.jsx',
  'src/components/common/CustomSelect.jsx',
  'src/components/common/FeedbackModal.jsx',
  'src/App.jsx',
  'src/pages/dev/UIKitPreview.jsx',
  'public/favicon.svg',
  'public/relaypos-logo.svg'
]

describe('Phase 3: UI Primitives, Brand Logo B3 & Token Hygiene Gate', () => {
  it('renders official B3 RelayLogo variants (light Ink+Cobalt, dark Carbon D1, thermal 1-bit)', () => {
    const lightLogo = renderToString(<RelayLogo variant="light" showWordmark subtitle="Estafet ERP" />)
    expect(lightLogo).toContain('#0F172A')
    expect(lightLogo).toContain('#3B82F6')
    expect(lightLogo).toContain('RelayPOS')
    expect(lightLogo).toContain('Estafet ERP')

    const darkLogo = renderToString(<RelayLogo variant="dark" />)
    expect(darkLogo).toContain('#1C1C21')
    expect(darkLogo).toContain('#60A5FA')

    const thermalLogo = renderToString(<RelayLogo variant="thermal" size="sm" />)
    expect(thermalLogo).toContain('#FFFFFF')
    expect(thermalLogo).toContain('#000000')
  })

  it('renders Button with WCAG white-on-cobalt primary, touch heights, and shortcut badge', () => {
    const html = renderToString(
      <>
        <Button variant="primary" size="cta" shortcut="F9">Bayar Sekarang</Button>
        <Button variant="ink" shape="pill">Primary Ink</Button>
        <Button variant="destructive">Void Bill</Button>
      </>
    )
    expect(html).toContain('bg-primary')
    expect(html).toContain('text-primary-foreground')
    expect(html).toContain('h-14')
    expect(html).toContain('rounded-lg')
    expect(html).toContain('rounded-full')
    expect(html).toContain('F9')
    expect(html).toContain('bg-ink')
    expect(html).toContain('bg-destructive-solid')
  })

  it('renders 16px touch Inputs, CurrencyInput tabular-nums, Stepper, Badge, Card, StatCard & Tabs cleanly', () => {
    const html = renderToString(
      <Card selected>
        <CardHeader>
          <Badge variant="success" dot>LUNAS</Badge>
        </CardHeader>
        <CardContent>
          <FieldGroup label="Nominal Pembayaran" required>
            <CurrencyInput value="250.000" onChange={() => {}} />
          </FieldGroup>
          <SearchInput value="" onChange={() => {}} placeholder="Cari plat..." shortcut="/" />
          <Input placeholder="Nama pelanggan" />
          <Stepper value={2} onIncrement={() => {}} onDecrement={() => {}} />
          <StatCard variant="hero" label="Total Kas" value="Rp 12.500.000" delta="+8%" />
          <Tabs value="a" onValueChange={() => {}}>
            <TabsList>
              <TabsTrigger value="a">Tab A</TabsTrigger>
            </TabsList>
            <TabsContent value="a">Panel A</TabsContent>
          </Tabs>
          <Dialog open={false} onOpenChange={() => {}}>
            <DialogTrigger asChild><Button>Trigger</Button></DialogTrigger>
            <DialogContent><DialogTitle>Judul</DialogTitle></DialogContent>
          </Dialog>
        </CardContent>
      </Card>
    )

    expect(html).toContain('text-base')
    expect(html).toContain('min-h-[44px]')
    expect(html).toContain('tabular-nums')
    expect(html).toContain('w-11 h-11')
    expect(html).toContain('LUNAS')
    expect(html).toContain('Total Kas')
    expect(html).toContain('Tab A')
  })

  it('renders all 3 UIStates feedback panels (LoadingState, EmptyState, ErrorState)', () => {
    const html = renderToString(
      <>
        <LoadingState rows={3} />
        <EmptyState title="Belum ada mutasi kas" actionLabel="Catat Kas Masuk" onAction={() => {}} />
        <ErrorState title="Gagal sinkronisasi cabang" onRetry={() => {}} />
      </>
    )
    expect(html).toContain('Memuat data...')
    expect(html).toContain('Belum ada mutasi kas')
    expect(html).toContain('Catat Kas Masuk')
    expect(html).toContain('Gagal sinkronisasi cabang')
    expect(html).toContain('Coba Lagi')
  })

  it('enforces Zero-Neon Token Hygiene across all 25 Phase 3 files', () => {
    const forbiddenHexPattern = /#00ffff|#c8f31d|#6366f1|#c084fc/i
    const violations = []

    for (const relPath of PHASE3_CLEAN_FILES) {
      const content = fs.readFileSync(path.join(ROOT, relPath), 'utf-8')
      if (forbiddenHexPattern.test(content)) {
        violations.push(relPath)
      }
    }

    expect(violations).toEqual([])
  })

  it('enforces Zero-Neon & Zero-Legacy-Dark Token Hygiene across all 9 Wave 4.1 files and FeedbackModal', () => {
    const forbiddenWave41Pattern =
      /#00ffff|#00e5e5|#c8f31d|#6366f1|#c084fc|#080C14|#0F172A|#0b101b|#121215|#18181c|#1E293B|#26272d|#bbcbb2|#25D366|\bcyan-\d+|\bbrand-emerald\b|\bbrand-cyan\b|\bbg-slate-9|\bbg-slate-8|\bbg-zinc-9/i
    const violations = []

    for (const relPath of WAVE4_1_CLEAN_FILES) {
      const content = fs.readFileSync(path.join(ROOT, relPath), 'utf-8')
      const match = content.match(forbiddenWave41Pattern)
      if (match) {
        violations.push(`${relPath}: ${match[0]}`)
      }
    }

    const feedbackContent = fs.readFileSync(path.join(ROOT, 'src/components/common/FeedbackModal.jsx'), 'utf-8')
    if (/amber-400/i.test(feedbackContent)) {
      violations.push('src/components/common/FeedbackModal.jsx: amber-400')
    }

    expect(violations).toEqual([])
  })

  it('enforces Zero-Neon & Zero-Legacy-Dark Token Hygiene across all 8 Wave 4.2A files', () => {
    const forbiddenWave42APattern =
      /#00ffff|#00e5e5|#26d6d6|#c8f31d|#6366f1|#c084fc|#ffc71f|#ff5102|#f57733|#bbcbb2|#6b7367|#121215|#141418|#18181c|#1b1b1d|#26272d|#242428|#34353d|#3f414a|#080C14|#090D16|#050810|#0f0f0f|#000000|\bcyan-\d+|\bindigo-\d+|\bpurple-\d+|\bbrand-emerald\b|\bbg-slate-9|\bbg-zinc-9|\bbg-zinc-8/i
    const violations = []

    for (const relPath of WAVE4_2A_CLEAN_FILES) {
      const content = fs.readFileSync(path.join(ROOT, relPath), 'utf-8')
      const match = content.match(forbiddenWave42APattern)
      if (match) {
        violations.push(`${relPath}: ${match[0]}`)
      }
    }

    expect(violations).toEqual([])
  })

  it('enforces Zero-Neon & Zero-Legacy-Dark Token Hygiene across all Wave 4.2B POS files and ThermalReceiptModal shell', () => {
    const forbiddenWave42BPattern =
      /#00ffff|#00e5e5|#26d6d6|#c8f31d|#6366f1|#c084fc|#ffc71f|#ff5102|#f57733|#bbcbb2|#6b7367|#121215|#141418|#18181c|#1b1b1d|#26272d|#242428|#34353d|#3f414a|#080C14|#090D16|#050810|#0f0f0f|#000000|\bcyan-\d+|\bindigo-\d+|\bpurple-\d+|\bbrand-emerald\b|\bbrand-blue\b|\bslate-850\b|\bslate-750\b|\bslate-350\b|\brose-450\b|\bamber-350\b|\bbg-slate-9|\bbg-slate-8|\bbg-zinc-9|\bbg-zinc-8|text-primary-foreground\/|shadow-\[0_0_/i
    const violations = []

    for (const relPath of WAVE4_2B_CLEAN_FILES) {
      const content = fs.readFileSync(path.join(ROOT, relPath), 'utf-8')
      const match = content.match(forbiddenWave42BPattern)
      if (match) {
        violations.push(`${relPath}: ${match[0]}`)
      }
    }

    const thermalContent = fs.readFileSync(path.join(ROOT, 'src/components/pos/ThermalReceiptModal.jsx'), 'utf-8')
    const thermalForbidden = /#00ffff|#ffc71f|#ff5102|#bbcbb2|#121215|#18181c|#26272d|#3f414a|#0f0f0f|#000000|\bcyan-\d+|\bpurple-\d+|\bindigo-\d+/i
    const thermalMatch = thermalContent.match(thermalForbidden)
    if (thermalMatch) {
      violations.push(`src/components/pos/ThermalReceiptModal.jsx: ${thermalMatch[0]}`)
    }
    expect(thermalContent).toContain('thermal-receipt-print-wrapper')

    expect(violations).toEqual([])
  })

  it('enforces Zero-Neon & Zero-Legacy-Dark Token Hygiene across all Wave 4.3 Back-Office files and ReceiptCustomizer shell', () => {
    const forbiddenWave43Pattern =
      /#00ffff|#00e5e5|#26d6d6|#c8f31d|#6366f1|#c084fc|#ffc71f|#ff5102|#f57733|#bbcbb2|#6b7367|#121215|#141418|#18181c|#1b1b1d|#26272d|#242428|#34353d|#3f414a|#080C14|#090D16|#050810|#0f0f0f|#000000|\bcyan-\d+|\bindigo-\d+|\bpurple-\d+|\bbrand-emerald\b|\bbrand-blue\b|\bbrand-rose\b|\bslate-850\b|\bslate-750\b|\bslate-350\b|\brose-450\b|\bamber-350\b|\bbg-slate-9|\bbg-slate-8|\bbg-zinc-9|\bbg-zinc-8|\btext-slate-950\b|text-primary-foreground\/|shadow-\[0_0_/i
    const violations = []

    for (const relPath of WAVE4_3_CLEAN_FILES) {
      const content = fs.readFileSync(path.join(ROOT, relPath), 'utf-8')
      const match = content.match(forbiddenWave43Pattern)
      if (match) {
        violations.push(`${relPath}: ${match[0]}`)
      }
    }

    const receiptCustomizerLines = fs.readFileSync(path.join(ROOT, 'src/components/admin/ReceiptCustomizer.jsx'), 'utf-8').split(/\r?\n/)
    const receiptShell = receiptCustomizerLines.slice(0, 900).join('\n')
    const receiptMatch = receiptShell.match(forbiddenWave43Pattern)
    if (receiptMatch) {
      violations.push(`src/components/admin/ReceiptCustomizer.jsx (shell): ${receiptMatch[0]}`)
    }
    expect(receiptCustomizerLines.join('\n')).toContain('thermal-print-only')

    expect(violations).toEqual([])
  })

  it('enforces Zero-Neon & Zero-Legacy-Dark Token Hygiene across all Wave 4.4 Founder Console files', () => {
    const forbiddenWave44Pattern =
      /#00ffff|#00e5e5|#26d6d6|#c8f31d|#6366f1|#c084fc|#ffc71f|#ff5102|#f57733|#bbcbb2|#6b7367|#121215|#141418|#18181c|#1b1b1d|#26272d|#242428|#34353d|#3f414a|#080C14|#090D16|#050810|#0f0f0f|#000000|\bcyan-\d+|\bindigo-\d+|\bpurple-\d+|\bbrand-emerald\b|\bbrand-blue\b|\bbrand-rose\b|\bslate-850\b|\bslate-750\b|\bslate-350\b|\bbg-slate-9|\bbg-slate-8|\bbg-zinc-9|\bbg-zinc-8|\btext-slate-950\b|text-primary-foreground\/|shadow-\[0_0_/i
    const violations = []

    for (const relPath of WAVE4_4_CLEAN_FILES) {
      const content = fs.readFileSync(path.join(ROOT, relPath), 'utf-8')
      const match = content.match(forbiddenWave44Pattern)
      if (match) {
        violations.push(`${relPath}: ${match[0]}`)
      }
    }

    expect(violations).toEqual([])
  })
})
