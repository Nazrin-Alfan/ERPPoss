import React, { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { 
  Printer, 
  Save, 
  RotateCcw, 
  CheckCircle2, 
  Eye, 
  FileText, 
  Store, 
  ShieldCheck, 
  Receipt, 
  Smartphone, 
  MapPin, 
  Phone, 
  AtSign, 
  Info, 
  MessageSquare,
  Layers,
  ChevronRight,
  Lock,
  Bluetooth,
  Zap,
  Loader2,
  AlertCircle,
  Send,
  Copy,
  Check
} from 'lucide-react'
import { 
  DEFAULT_RECEIPT_CONFIG, 
  DEFAULT_WA_ORDER_TEMPLATE,
  DEFAULT_WA_PAYMENT_TEMPLATE,
  DEFAULT_WA_CARWASH_READY_TEMPLATE,
  WA_TEMPLATE_VARIABLES,
  WA_TEMPLATE_PRESETS,
  PERMANENT_RELAYPOS_FOOTER,
  getReceiptConfig, 
  saveReceiptConfig,
  formatRupiahReceipt,
  generateWhatsAppReceiptMessage,
  generateCarwashReadyWhatsAppMessage,
  parseWhatsAppInlineFormatting
} from '../../utils/receiptHelpers'
import { 
  isWebBluetoothSupported, 
  getBluetoothDiagnosticInfo,
  printReceiptViaBluetooth,
  testPrintViaBluetooth,
  getConnectedPrinterName 
} from '../../utils/bluetoothPrinter'
import { supabase } from '../../supabaseClient'
import { useAuth } from '../../context/AuthContext'
import { ConfirmDialog } from '../ui/ConfirmDialog'

export default function ReceiptCustomizer() {
  const { activeTenant } = useAuth()
  const [config, setConfig] = useState(DEFAULT_RECEIPT_CONFIG)
  const [activeSubSection, setActiveSubSection] = useState('hardware') // Default fokus langsung ke Hardware & Bluetooth!
  const [previewType, setPreviewType] = useState('PAYMENT') // 'ORDER' | 'PAYMENT'
  const [previewChannel, setPreviewChannel] = useState('THERMAL') // 'THERMAL' | 'WHATSAPP'
  const [waEditorMode, setWaEditorMode] = useState('ORDER') // 'ORDER' | 'PAYMENT'
  const waTextareaRef = useRef(null)
  const [waTestPhone, setWaTestPhone] = useState('')
  const [waCopied, setWaCopied] = useState(false)
  const [saveSuccess, setSaveSuccess] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [isTestPrinting, setIsTestPrinting] = useState(false)
  const [isBtTesting, setIsBtTesting] = useState(false)
  const [btTestStatus, setBtTestStatus] = useState(null) // { type: 'success' | 'error', text: string }
  const [showResetConfirm, setShowResetConfirm] = useState(false)

  const btDiag = getBluetoothDiagnosticInfo()
  const hasBtSupport = btDiag.isSupported

  useEffect(() => {
    const cloudCfg = activeTenant?.receipt_config && typeof activeTenant.receipt_config === 'object'
      ? activeTenant.receipt_config
      : null
    const loaded = cloudCfg && Object.keys(cloudCfg).length > 0
      ? saveReceiptConfig(cloudCfg, activeTenant?.id)
      : getReceiptConfig(activeTenant?.id)
    setConfig(loaded)
  }, [activeTenant?.id, activeTenant?.receipt_config])

  const handleChange = (field, value) => {
    setConfig(prev => {
      const updated = {
        ...prev,
        [field]: value
      }
      saveReceiptConfig(updated, activeTenant?.id)
      return updated
    })
  }

  const persistToCloudTenant = async (cfg) => {
    if (!activeTenant?.id || typeof supabase.rpc !== 'function') return { ok: true }
    const { error } = await supabase.rpc('fn_update_tenant_receipt_config', {
      p_tenant_id: activeTenant.id,
      p_config: cfg
    })
    if (error) return { ok: false, error }
    return { ok: true }
  }

  const handleSave = async () => {
    setSaveError('')
    saveReceiptConfig(config, activeTenant?.id)
    const cloudRes = await persistToCloudTenant(config)
    if (!cloudRes.ok) {
      setSaveSuccess(false)
      setSaveError(cloudRes.error?.message || 'Gagal menyinkronkan pengaturan struk ke server.')
      return
    }
    setSaveSuccess(true)
    setTimeout(() => {
      setSaveSuccess(false)
    }, 3000)
  }

  const handleReset = () => {
    setShowResetConfirm(true)
  }

  const executeReset = async () => {
    setSaveError('')
    setConfig(DEFAULT_RECEIPT_CONFIG)
    saveReceiptConfig(DEFAULT_RECEIPT_CONFIG, activeTenant?.id)
    const cloudRes = await persistToCloudTenant(DEFAULT_RECEIPT_CONFIG)
    setShowResetConfirm(false)
    if (!cloudRes.ok) {
      setSaveSuccess(false)
      setSaveError(cloudRes.error?.message || 'Gagal mereset pengaturan struk di server.')
      return
    }
    setSaveSuccess(true)
    setTimeout(() => setSaveSuccess(false), 3000)
  }

  // Quick Preset Helper for Kalimat Penutup
  const applyPaymentClosingPreset = (text) => {
    handleChange('paymentDisclaimer', text)
  }

  const applyOrderClosingPreset = (text) => {
    handleChange('orderDisclaimer', text)
  }

  const activeWaField = waEditorMode === 'ORDER'
    ? 'waOrderTemplate'
    : (waEditorMode === 'READY' ? 'waCarwashReadyTemplate' : 'waPaymentTemplate')
  const activeWaTemplateValue =
    config[activeWaField] !== undefined
      ? config[activeWaField]
      : (waEditorMode === 'ORDER'
          ? DEFAULT_WA_ORDER_TEMPLATE
          : (waEditorMode === 'READY' ? DEFAULT_WA_CARWASH_READY_TEMPLATE : DEFAULT_WA_PAYMENT_TEMPLATE))

  const handleInsertWaVariable = (token) => {
    const el = waTextareaRef.current
    const currentText = String(activeWaTemplateValue || '')
    if (!el || typeof el.selectionStart !== 'number') {
      const next = currentText ? `${currentText}${currentText.endsWith('\n') ? '' : ' '}${token}` : token
      handleChange(activeWaField, next)
      return
    }
    const start = el.selectionStart
    const end = el.selectionEnd
    const next = currentText.slice(0, start) + token + currentText.slice(end)
    handleChange(activeWaField, next)
    setTimeout(() => {
      if (waTextareaRef.current) {
        waTextareaRef.current.focus()
        const cursorPos = start + token.length
        waTextareaRef.current.setSelectionRange(cursorPos, cursorPos)
      }
    }, 0)
  }

  const handleApplyWaPreset = (preset) => {
    const tpl = waEditorMode === 'ORDER'
      ? preset.orderTemplate
      : (waEditorMode === 'READY' ? (preset.readyTemplate || DEFAULT_WA_CARWASH_READY_TEMPLATE) : preset.paymentTemplate)
    handleChange(activeWaField, tpl)
  }

  const handleResetActiveWaTemplate = () => {
    handleChange(
      activeWaField,
      waEditorMode === 'ORDER'
        ? DEFAULT_WA_ORDER_TEMPLATE
        : (waEditorMode === 'READY' ? DEFAULT_WA_CARWASH_READY_TEMPLATE : DEFAULT_WA_PAYMENT_TEMPLATE)
    )
  }

  const handleTestPrint = () => {
    setIsTestPrinting(true)
    document.body.classList.add('has-thermal-receipt')
    setTimeout(() => {
      window.print()
      document.body.classList.remove('has-thermal-receipt')
      setIsTestPrinting(false)
    }, 150)
  }

  // Sample data for realistic preview & 1:1 test print
  const sampleItems = [
    { type: 'CARWASH', name: 'PAKET CUCI BESAR (SUV/MPV)', qty: 1, price: 65000, subtotal: 65000 },
    { type: 'CAFE', name: 'Signature Kopi Aren Cold', qty: 2, price: 22000, subtotal: 44000 }
  ]
  const sampleSubtotal = 109000
  const sampleTotal = 109000
  const sampleCash = 150000
  const sampleKembalian = 41000

  // Derived preview data
  const isDropOff = previewType === 'ORDER'
  const previewTitle = isDropOff 
    ? (config.orderReceiptTitle || 'BUKTI PENERIMAAN KENDARAAN')
    : (config.paymentReceiptTitle || 'STRUK BUKTI PEMBAYARAN')
  const previewSubtitle = isDropOff
    ? (config.orderReceiptSubtitle || 'Tanda Terima Drop-Off / Penitipan')
    : (config.paymentReceiptSubtitle || 'Struk Resmi Transaksi Lunas')
  const previewClosingNote = isDropOff 
    ? config.orderDisclaimer 
    : config.paymentDisclaimer

  const sampleReceiptForWa = {
    type: isDropOff ? 'ORDER_DROP_OFF' : 'PAYMENT_RECEIPT',
    hasCarwash: true,
    title: previewTitle,
    storeName: config.storeName || DEFAULT_RECEIPT_CONFIG.storeName,
    storeTagline: config.storeTagline || '',
    storeAddress: config.storeAddress || '',
    storePhone: config.storePhone || '',
    storeSocial: config.storeSocial || '',
    orderNumber: 'ORD-B8F231A9',
    tanggal: '20/09/2026, 14:30 WIB',
    kasir: 'KASIR UTAMA',
    plat: 'B 1234 ABC',
    model: 'Fortuner GR (Hitam)',
    kehadiran: isDropOff ? 'DITINGGAL' : 'DITUNGGU',
    items: sampleItems,
    subtotal: sampleSubtotal,
    diskonCarwash: 0,
    diskonCafe: 0,
    totalTagihan: sampleTotal,
    total: sampleTotal,
    isPaid: !isDropOff,
    statusBayar: isDropOff ? 'PENDING (BELUM LUNAS)' : 'LUNAS',
    metodeBayar: 'CASH',
    uangDiterima: sampleCash,
    kembalian: sampleKembalian,
    footerText: PERMANENT_RELAYPOS_FOOTER
  }
  const waPreviewInfo = waEditorMode === 'READY'
    ? generateCarwashReadyWhatsAppMessage(
        {
          noTelepon: waTestPhone,
          model: 'Fortuner GR (Hitam)',
          platNomor: 'B 1234 ABC',
          paket: 'PAKET CUCI BESAR (SUV/MPV)',
          strukId: 'ORD-B8F231A9',
          tanggal: '20/09/2026',
          kasir: 'KASIR UTAMA',
          kehadiran: 'DITINGGAL'
        },
        config,
        activeTenant?.nama || activeTenant?.name || ''
      )
    : generateWhatsAppReceiptMessage(sampleReceiptForWa, waTestPhone, config)

  const handleCopyWaPreview = () => {
    if (navigator?.clipboard) {
      navigator.clipboard.writeText(waPreviewInfo.message)
      setWaCopied(true)
      setTimeout(() => setWaCopied(false), 2000)
    }
  }

  const handleTestSendWa = () => {
    window.open(waPreviewInfo.url, '_blank', 'noopener,noreferrer')
  }

  const handleBluetoothTestPrint = async () => {
    setIsBtTesting(true)
    setBtTestStatus(null)
    try {
      const previewReceiptData = {
        storeName: config.storeName || 'RELAYPOS CARWASH & CAFE',
        storeTagline: config.storeTagline || '',
        storeAddress: config.storeAddress || '',
        storePhone: config.storePhone || '',
        showStoreAddress: config.showStoreAddress !== false,
        showStorePhone: config.showStorePhone !== false,
        title: previewTitle,
        orderNumber: 'ORD-B8F231A9',
        tanggal: '20/09/2026, 14:30 WIB',
        kasir: 'KASIR UTAMA',
        plat: 'B 1234 ABC',
        model: 'Fortuner GR (Hitam)',
        kehadiran: isDropOff ? 'DITINGGAL' : 'DITUNGGU',
        items: sampleItems,
        subtotal: sampleSubtotal,
        total: sampleTotal,
        metodeBayar: 'CASH (TUNAI)',
        bayarNominal: sampleCash,
        kembalianNominal: sampleKembalian,
        type: isDropOff ? 'ORDER_DROP_OFF' : 'PAYMENT_RECEIPT',
        disclaimer: previewClosingNote,
        footerText: config.footerText || PERMANENT_RELAYPOS_FOOTER
      }

      const res = await printReceiptViaBluetooth(previewReceiptData, config.paperWidth || '58mm')
      setBtTestStatus({
        type: 'success',
        text: `Sukses cetak ke ${res.printerName || 'Printer Bluetooth'}! Format 1:1 persis preview layar.`
      })
      setTimeout(() => setBtTestStatus(null), 5000)
    } catch (err) {
      console.warn('BT Test print error:', err)
      let msg = err.message || 'Gagal tes cetak Bluetooth'
      if (err.name === 'NotFoundError' || err.message?.includes('User cancelled')) {
        msg = 'Pemilihan printer Bluetooth dibatalkan'
      }
      setBtTestStatus({
        type: 'error',
        text: msg
      })
      setTimeout(() => setBtTestStatus(null), 5000)
    } finally {
      setIsBtTesting(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Top Banner Header */}
      <div className="bg-surface border border-border shadow-sm p-5 sm:p-6 rounded-2xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-primary-soft text-primary-soft-foreground border border-primary/30">
              PRINTER THERMAL & WHATSAPP
            </span>
            <span className="text-xs text-muted-dark">•</span>
            <span className="text-xs text-muted">POS Customizer Engine</span>
          </div>
          <h3 className="text-xl font-black text-foreground tracking-tight flex items-center gap-2.5">
            <Printer className="text-primary" size={22} />
            Kustomisasi Format & Teks Struk Kasir
          </h3>
          <p className="text-xs text-muted mt-1 max-w-2xl leading-relaxed">
            Atur nama toko, nomor kontak, judul tanda terima, kalimat penutup/ucapan terima kasih, dan teks footer agar sesuai identitas usaha Anda.
          </p>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleReset}
            className="px-3 py-2 rounded-xl border border-border hover:bg-surface-hover text-muted hover:text-foreground text-xs font-semibold flex items-center gap-1.5 transition-all"
            title="Reset ke Template Default"
          >
            <RotateCcw size={14} />
            <span>Reset</span>
          </button>
          
          {/* Direct Web Bluetooth Test Button - Always rendered */}
          <button
            type="button"
            onClick={handleBluetoothTestPrint}
            disabled={isBtTesting}
            className="bg-primary px-3.5 py-2 rounded-xl text-primary-foreground text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all disabled:opacity-50 active:scale-95"
            title="Tes cetak instan langsung ke printer thermal Bluetooth (Bebas Watermark & Tanpa RawBT)"
          >
            {isBtTesting ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Bluetooth size={14} className="text-primary" />
            )}
            <span>{isBtTesting ? 'Mencetak...' : '⚡ Tes Bluetooth Direct'}</span>
          </button>

          <button
            type="button"
            onClick={handleTestPrint}
            className="px-3.5 py-2 rounded-xl bg-subsurface hover:bg-surface-hover active:bg-surface-hover text-foreground text-xs font-bold flex items-center gap-1.5 border border-border shadow-sm transition-all"
            title="Uji Cetak Hasil ke Printer Fisik via Browser Dialog"
          >
            <Printer size={14} className="text-primary" />
            <span>Tes Cetak Browser</span>
          </button>

          <button
            type="button"
            onClick={handleSave}
            className="px-4 py-2 rounded-xl bg-primary hover:bg-primary-hover active:bg-primary-hover text-primary-foreground text-xs font-black flex items-center gap-2 shadow-lg shadow-sm transition-all uppercase tracking-wider"
          >
            <Save size={15} />
            <span>Simpan</span>
          </button>
        </div>
      </div>

      {/* Bluetooth Test Status Banner */}
      {btTestStatus && (
        <div className={`p-3.5 rounded-xl text-xs font-semibold flex items-center justify-between animate-fade-in shadow-sm ${
          btTestStatus.type === 'success' 
            ? 'bg-primary-soft border border-primary/30 text-primary-soft-foreground' 
            : 'bg-destructive-bg border border-destructive/30 text-destructive'
        }`}>
          <div className="flex items-center gap-2">
            {btTestStatus.type === 'success' ? (
              <CheckCircle2 size={16} className="text-primary shrink-0" />
            ) : (
              <AlertCircle size={16} className="text-destructive shrink-0" />
            )}
            <span>{btTestStatus.text}</span>
          </div>
          <span className={`text-[10px] px-2 py-0.5 rounded font-bold ${
            btTestStatus.type === 'success' ? 'bg-primary-soft text-primary-soft-foreground' : 'bg-destructive-bg text-destructive'
          }`}>
            {btTestStatus.type === 'success' ? 'Bluetooth Ready' : 'Gagal'}
          </span>
        </div>
      )}

      {/* Save Error / Success Notification Alert */}
      {saveError && (
        <div className="p-3.5 rounded-xl bg-destructive-bg border border-destructive/30 text-destructive text-xs font-semibold flex items-center gap-2 animate-fade-in shadow-sm">
          <AlertCircle size={16} className="text-destructive shrink-0" />
          <span>{saveError}</span>
        </div>
      )}
      {saveSuccess && (
        <div className="p-3.5 rounded-xl bg-success-bg border border-success/30 text-success text-xs font-semibold flex items-center justify-between animate-fade-in shadow-sm">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={16} className="text-success shrink-0" />
            <span>Pengaturan dan teks kustomisasi struk kasir berhasil disimpan secara permanen!</span>
          </div>
          <span className="text-[10px] bg-success-bg px-2 py-0.5 rounded text-success">Tersimpan</span>
        </div>
      )}

      {/* Main Grid: Form Customizer (Left) vs Real-Time Interactive Thermal Preview (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN: Configuration Form */}
        <div className="lg:col-span-7 space-y-4">
          {/* Sub-Section Navigation Tabs */}
          <div className="flex flex-wrap gap-1.5 p-1 bg-surface border border-border rounded-xl">
            <button
              type="button"
              onClick={() => {
                setActiveSubSection('hardware')
                setPreviewChannel('THERMAL')
              }}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer active:scale-[0.98] ${
                activeSubSection === 'hardware'
                  ? 'bg-primary text-primary-foreground shadow-md'
                  : 'text-primary hover:text-primary hover:bg-surface-hover'
              }`}
            >
              <Bluetooth size={13} />
              <span>⚡ Printer Bluetooth &amp; Tes</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveSubSection('whatsapp')
                setPreviewChannel('WHATSAPP')
                setPreviewType(waEditorMode)
              }}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer active:scale-[0.98] ${
                activeSubSection === 'whatsapp'
                  ? 'bg-success text-white shadow-md'
                  : 'text-success hover:bg-surface-hover'
              }`}
            >
              <Send size={13} />
              <span>Struk WhatsApp &amp; Tes</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveSubSection('closing')
                setPreviewChannel('THERMAL')
              }}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer active:scale-[0.98] ${
                activeSubSection === 'closing'
                  ? 'bg-warning text-ink-foreground shadow-md'
                  : 'text-warning hover:text-warning hover:bg-surface-hover'
              }`}
            >
              <MessageSquare size={13} />
              <span>1. Kalimat Penutup &amp; Footer</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveSubSection('store')
                setPreviewChannel('THERMAL')
              }}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer active:scale-[0.98] ${
                activeSubSection === 'store'
                  ? 'bg-primary text-primary-foreground shadow-md'
                  : 'text-muted hover:text-foreground hover:bg-surface-hover'
              }`}
            >
              <Store size={13} />
              <span>2. Identitas Toko</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveSubSection('titles')
                setPreviewChannel('THERMAL')
              }}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer active:scale-[0.98] ${
                activeSubSection === 'titles'
                  ? 'bg-primary text-primary-foreground shadow-md'
                  : 'text-muted hover:text-foreground hover:bg-surface-hover'
              }`}
            >
              <FileText size={13} />
              <span>3. Judul &amp; Header Struk</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveSubSection('paper')
                setPreviewChannel('THERMAL')
              }}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer active:scale-[0.98] ${
                activeSubSection === 'paper'
                  ? 'bg-primary text-primary-foreground shadow-md'
                  : 'text-muted hover:text-foreground hover:bg-surface-hover'
              }`}
            >
              <Printer size={13} />
              <span>4. Ukuran Kertas</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSubSection('all')}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer active:scale-[0.98] ${
                activeSubSection === 'all'
                  ? 'bg-primary text-primary-foreground shadow-md'
                  : 'text-primary hover:text-primary hover:bg-surface-hover'
              }`}
            >
              <Layers size={13} />
              <span>Tampilkan Semua Seksi</span>
            </button>
          </div>

          {/* ============================================================== */}
          {/* SEKSI 0: HARDWARE PRINTER BLUETOOTH & TES CETAK DIRECT */}
          {/* ============================================================== */}
          {(activeSubSection === 'hardware' || activeSubSection === 'all') && (
            <div className="bg-surface border border-border shadow-sm p-5 rounded-2xl border-primary/30 space-y-4 to-transparent animate-fade-in">
              <div className="flex items-center justify-between border-b border-border pb-3">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-xl bg-primary-soft text-primary-soft-foreground border border-primary/30">
                    <Bluetooth size={18} />
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
                      Pengaturan Hardware & Koneksi Printer Bluetooth
                    </h4>
                    <p className="text-[11px] text-muted">
                      Cetak langsung dari browser via Web Bluetooth ESC/POS (100% Bebas Watermark RawBT).
                    </p>
                  </div>
                </div>
                <span className={`text-[10px] font-bold px-2.5 py-1 rounded-full border ${
                  hasBtSupport 
                    ? 'bg-success-bg text-success border-success/30' 
                    : 'bg-warning-bg text-warning border-warning/30'
                }`}>
                  {hasBtSupport ? 'Web Bluetooth Siap' : 'Perlu Chrome / HTTPS'}
                </span>
              </div>

              {/* Diagnostic Box if Not Supported */}
              {!hasBtSupport && (
                <div className="p-4 rounded-xl bg-warning-bg border border-warning/30 text-warning space-y-2 text-xs">
                  <div className="flex items-center gap-2 font-bold text-warning">
                    <AlertCircle size={16} />
                    <span>Perhatian: Web Bluetooth Belum Aktif di Browser Ini</span>
                  </div>
                  {btDiag.reason && <p className="leading-relaxed">{btDiag.reason}</p>}
                  {btDiag.fixSuggestion && (
                    <div className="p-2.5 rounded-lg bg-subsurface border border-warning/30 text-muted font-mono text-[11px] leading-relaxed">
                      💡 <strong>Solusi Cepat:</strong> {btDiag.fixSuggestion}
                    </div>
                  )}
                </div>
              )}

              {/* Status Box */}
              <div className="p-4 rounded-xl bg-subsurface border border-border space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-bold text-foreground flex items-center gap-1.5">
                      <Zap size={14} className="text-primary" />
                      <span>Metode Direct ESC/POS Web Bluetooth</span>
                    </div>
                    <p className="text-[11px] text-muted mt-0.5 leading-relaxed">
                      Mengirim sinyal biner langsung ke printer tanpa melalui Android Print Spooler atau aplikasi pihak ketiga seperti RawBT.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleBluetoothTestPrint}
                    disabled={isBtTesting}
                    className="bg-primary shrink-0 px-4 py-2.5 rounded-xl text-primary-foreground text-xs font-extrabold flex items-center justify-center gap-2 shadow-lg shadow-sm transition-all disabled:opacity-50 active:scale-95"
                  >
                    {isBtTesting ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Bluetooth size={14} className="text-primary-foreground" />
                    )}
                    <span>{isBtTesting ? 'Sedang Mencetak...' : '⚡ Sambungkan & Tes Cetak'}</span>
                  </button>
                </div>

                <div className="pt-2 border-t border-border text-[11px] text-muted space-y-1">
                  <div className="flex items-center gap-1.5 text-muted font-semibold">
                    <Info size={12} className="text-primary" />
                    <span>Petunjuk Penggunaan:</span>
                  </div>
                  <ul className="list-disc list-inside space-y-0.5 text-muted pl-1 text-[10.5px]">
                    <li>Nyalakan printer thermal Bluetooth Anda sebelum menekan tombol tes di atas.</li>
                    <li>Saat dialog browser muncul, pilih nama printer (misal: <em>POS-58, RPP02N, PT-210</em>), lalu klik <strong>Pair</strong>.</li>
                    <li>Setelah terhubung, kasir dapat mencetak langsung dari modal transaksi tanpa watermark pihak ketiga.</li>
                  </ul>
                </div>
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* SEKSI WA: PENGATURAN FORMAT & TEMPLATE STRUK WHATSAPP */}
          {/* ============================================================== */}
          {(activeSubSection === 'whatsapp' || activeSubSection === 'all') && (
            <div
              data-testid="wa-receipt-settings-section"
              className="bg-surface border border-success/30 shadow-sm p-5 rounded-2xl space-y-4 animate-fade-in"
            >
              <div className="flex items-center justify-between border-b border-border pb-3 gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="p-2 rounded-xl bg-success-bg text-success border border-success/30 shrink-0">
                    <Send size={18} />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-sm font-bold text-foreground">
                      Pengaturan Template &amp; Format Struk WhatsApp
                    </h4>
                    <p className="text-[11px] text-muted">
                      Tulis dan atur sendiri isi pesan WhatsApp kasir secara terpisah dari struk kertas thermal.
                    </p>
                  </div>
                </div>
                <span className="text-[10px] font-bold px-2.5 py-1 rounded-full border bg-success-bg text-success border-success/30 whitespace-nowrap shrink-0">
                  WhatsApp Ready
                </span>
              </div>

              {/* Action Box: Uji Kirim & Salin Pesan WA */}
              <div className="p-4 rounded-xl bg-subsurface border border-border space-y-3">
                <div>
                  <div className="text-xs font-bold text-foreground flex items-center gap-1.5">
                    <Smartphone size={14} className="text-success" />
                    <span>Uji Kirim &amp; Salin Pesan WhatsApp Langsung</span>
                  </div>
                  <p className="text-[11px] text-muted mt-0.5 leading-relaxed">
                    Setiap perubahan template di bawah langsung terlihat di panel pratinjau WA tanpa memengaruhi transaksi kasir aktif.
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={waTestPhone}
                    onChange={(e) => setWaTestPhone(e.target.value)}
                    placeholder="No. WA tujuan tes (opsional, misal 0812...)"
                    className="flex-1 min-h-[40px] bg-surface border border-border rounded-xl px-3 py-2 text-xs text-foreground font-mono placeholder:text-muted-dark focus:outline-none focus:border-ring"
                  />
                  <button
                    type="button"
                    onClick={handleCopyWaPreview}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-surface hover:bg-surface-hover border border-border text-foreground text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer active:scale-[0.98] shrink-0"
                  >
                    {waCopied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
                    <span>{waCopied ? 'Tersalin' : 'Salin Pesan WA'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleTestSendWa}
                    className="min-h-[40px] px-4 py-2 rounded-xl bg-success hover:opacity-90 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer active:scale-[0.98] shrink-0"
                  >
                    <Send size={14} />
                    <span>Tes Kirim WA</span>
                  </button>
                </div>
              </div>

              {/* Switcher Template: Order (Pending) vs Bayar (Lunas) */}
              <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-subsurface border border-border">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setWaEditorMode('ORDER')
                      setPreviewType('ORDER')
                      setPreviewChannel('WHATSAPP')
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      waEditorMode === 'ORDER'
                        ? 'bg-warning text-ink-foreground shadow-xs'
                        : 'text-muted hover:text-foreground hover:bg-surface'
                    }`}
                  >
                    Template Order / Pending
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setWaEditorMode('PAYMENT')
                      setPreviewType('PAYMENT')
                      setPreviewChannel('WHATSAPP')
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      waEditorMode === 'PAYMENT'
                        ? 'bg-success text-white shadow-xs'
                        : 'text-muted hover:text-foreground hover:bg-surface'
                    }`}
                  >
                    Template Bayar / Lunas
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setWaEditorMode('READY')
                      setPreviewChannel('WHATSAPP')
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      waEditorMode === 'READY'
                        ? 'bg-primary text-primary-foreground shadow-xs'
                        : 'text-muted hover:text-foreground hover:bg-surface'
                    }`}
                  >
                    Template Notif Mobil Selesai
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleResetActiveWaTemplate}
                  className="px-2.5 py-1.5 rounded-lg bg-surface hover:bg-surface-hover border border-border text-[11px] font-semibold text-muted hover:text-foreground flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <RotateCcw size={12} />
                  <span>Reset Template Ini</span>
                </button>
              </div>

              {/* 1-Click Presets */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-muted mr-1">Gaya Preset Cepat:</span>
                {WA_TEMPLATE_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleApplyWaPreset(preset)}
                    className="text-[11px] px-2.5 py-1 rounded-full bg-subsurface hover:bg-surface-hover text-foreground border border-border font-semibold transition-all cursor-pointer active:scale-[0.98]"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              {/* Full Freeform Template Editor */}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-bold text-foreground uppercase tracking-wider">
                    {waEditorMode === 'ORDER'
                      ? 'Isi Pesan WA: Bukti Order / Pending'
                      : (waEditorMode === 'READY'
                          ? 'Isi Pesan WA: Notifikasi Mobil Selesai Dicuci'
                          : 'Isi Pesan WA: Bukti Pembayaran Lunas')}
                  </label>
                  <span className="text-[10px] text-muted font-mono">
                    Format WA: *tebal* • _miring_
                  </span>
                </div>
                <textarea
                  ref={waTextareaRef}
                  data-testid="wa-template-editor"
                  rows={11}
                  maxLength={1000}
                  value={activeWaTemplateValue}
                  onChange={(e) => handleChange(activeWaField, e.target.value)}
                  placeholder="Tulis template pesan WhatsApp di sini..."
                  className="w-full bg-subsurface border border-border rounded-xl px-3.5 py-3 text-xs text-foreground font-mono leading-relaxed focus:outline-none focus:border-ring resize-y"
                />
              </div>

              {/* Clickable Dynamic Variables */}
              <div className="p-3.5 rounded-xl bg-subsurface border border-border space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-muted uppercase tracking-wider">
                    Sisipkan Variabel Data Otomatis (Klik untuk tambah)
                  </span>
                </div>
                <div className="space-y-2">
                  {['Toko', 'Transaksi', 'Item & Bayar'].map((groupName) => (
                    <div key={groupName} className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] font-bold text-muted-dark uppercase w-20 shrink-0">
                        {groupName}:
                      </span>
                      {WA_TEMPLATE_VARIABLES.filter((v) => v.group === groupName).map((v) => (
                        <button
                          key={v.token}
                          type="button"
                          onClick={() => handleInsertWaVariable(v.token)}
                          title={`Sisipkan ${v.token} (${v.label})`}
                          className="text-[10px] px-2 py-1 rounded-lg bg-surface hover:bg-primary-soft hover:text-primary-soft-foreground border border-border hover:border-primary/30 text-foreground font-mono transition-colors cursor-pointer active:scale-[0.98]"
                        >
                          {v.token} <span className="font-sans text-muted">({v.label})</span>
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              </div>

              {/* Watermark Permanen RelayPOS */}
              <div className="space-y-2 p-4 rounded-xl bg-subsurface border border-border">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-muted uppercase tracking-wider flex items-center gap-1.5">
                    <Lock size={13} className="text-warning" />
                    <span>Watermark Permanen RelayPOS di Pesan WA</span>
                  </span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-primary-soft text-primary-soft-foreground border border-primary/30 whitespace-nowrap">
                    Terkunci Sistem
                  </span>
                </div>
                <p className="text-[11px] text-muted leading-relaxed">
                  Anda bebas menulis dan menyusun template pesan WA di atas sesuai gaya outlet, namun watermark RelayPOS tetap ditambahkan otomatis di paling bawah.
                </p>
                <div className="flex items-center gap-2 p-2.5 rounded-xl bg-surface border border-border text-xs font-mono text-primary">
                  <Receipt size={14} className="text-primary shrink-0" />
                  <span className="font-semibold">{PERMANENT_RELAYPOS_FOOTER}</span>
                </div>
              </div>

              <div className="pt-2 border-t border-border text-[11px] text-muted space-y-1">
                <div className="flex items-center gap-1.5 font-semibold">
                  <Info size={12} className="text-success" />
                  <span>Petunjuk Penggunaan Template WhatsApp:</span>
                </div>
                <ul className="list-disc list-inside space-y-0.5 pl-1 text-[10.5px]">
                  <li>Atur template berbeda untuk <strong>Order / Pending</strong> dan <strong>Bayar / Lunas</strong> memakai tombol switcher di atas.</li>
                  <li>Baris yang hanya berisi variabel kosong (misalnya <code>{'{diskon}'}</code> saat tidak ada diskon) otomatis dirapikan agar tidak menyisakan baris kosong.</li>
                  <li>Klik <strong>Simpan</strong> di kanan atas agar template tersimpan ke perangkat kasir dan database cabang.</li>
                </ul>
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* SEKSI 1: KALIMAT PENUTUP & FOOTER (FOKUS UTAMA USER) */}
          {/* ============================================================== */}
          {(activeSubSection === 'closing' || activeSubSection === 'all') && (
            <div className="bg-surface border border-border shadow-sm p-5 rounded-2xl border-warning/30 space-y-5 to-transparent animate-fade-in">
              <div className="flex items-center justify-between border-b border-border pb-3">
                <div className="flex items-center gap-2">
                  <div className="p-1.5 rounded-lg bg-warning-bg text-warning">
                    <MessageSquare size={17} />
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
                      Field Kustomisasi Kalimat Penutup & Catatan Kaki
                    </h4>
                    <p className="text-[11px] text-muted">
                      Teks yang dicetak di baris paling bawah sebelum akhir struk dipotong printer.
                    </p>
                  </div>
                </div>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-warning-bg text-warning font-bold">
                  Bebas Edit
                </span>
              </div>

              {/* 1A. Kalimat Penutup Struk Bukti Pembayaran (LUNAS) */}
              <div className="space-y-2 p-4 rounded-xl bg-subsurface border border-success/30">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold text-success uppercase tracking-wider flex items-center gap-1.5">
                    <Receipt size={14} />
                    <span>Kalimat Penutup: Struk Bukti Pembayaran (Lunas)</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setPreviewType('PAYMENT')}
                    className="text-[10px] text-success hover:underline flex items-center gap-1"
                  >
                    <Eye size={11} />
                    Lihat di Preview
                  </button>
                </div>
                <p className="text-[11px] text-muted">
                  Dicetak saat kasir menerima pembayaran lunas. Cocok untuk ucapan terima kasih, doa perjalanan, atau info garansi.
                </p>
                <textarea
                  rows={3}
                  maxLength={1000}
                  value={config.paymentDisclaimer || ''}
                  onChange={(e) => handleChange('paymentDisclaimer', e.target.value)}
                  placeholder="Contoh: Terima kasih atas kepercayaan Anda..."
                  className="w-full bg-surface border border-border rounded-xl px-3.5 py-2.5 text-xs text-foreground placeholder:text-muted-dark focus:outline-none focus:border-ring leading-relaxed resize-none"
                />
                
                {/* Preset Chips */}
                <div className="pt-1 flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] text-muted-dark font-medium">Contoh Preset Cepat:</span>
                  <button
                    type="button"
                    onClick={() => applyPaymentClosingPreset('Terima kasih atas kepercayaan Anda. Harap periksa kembali kendaraan dan barang bawaan Anda sebelum meninggalkan area RelayPOS.')}
                    className="text-[10px] px-2 py-0.5 rounded-full bg-subsurface hover:bg-surface-hover text-muted border border-border transition-colors"
                  >
                    Default
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPaymentClosingPreset('Terima kasih banyak atas kunjungan Anda! Hati-hati di jalan dan semoga selamat sampai tujuan.')}
                    className="text-[10px] px-2 py-0.5 rounded-full bg-subsurface hover:bg-surface-hover text-muted border border-border transition-colors"
                  >
                    Doa Perjalanan
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPaymentClosingPreset('Garansi cuci 1x24 Jam bila terkena hujan! Cukup tunjukkan lembar struk ini ke kasir kami.')}
                    className="text-[10px] px-2 py-0.5 rounded-full bg-subsurface hover:bg-surface-hover text-muted border border-border transition-colors"
                  >
                    Garansi Hujan 24 Jam
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPaymentClosingPreset('Kepuasan Anda kebanggaan kami. Kritik & saran hubungi WhatsApp kami.')}
                    className="text-[10px] px-2 py-0.5 rounded-full bg-subsurface hover:bg-surface-hover text-muted border border-border transition-colors"
                  >
                    Kritik & Saran
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPaymentClosingPreset('')}
                    className="text-[10px] px-2 py-0.5 rounded-full bg-destructive-bg hover:bg-destructive-bg text-destructive border border-destructive/30 transition-colors"
                  >
                    Hapus / Kosongkan
                  </button>
                </div>
              </div>

              {/* 1B. Kalimat Penutup Struk Bukti Order (DITINGGAL / PENDING) */}
              <div className="space-y-2 p-4 rounded-xl bg-subsurface border border-warning/30">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold text-warning uppercase tracking-wider flex items-center gap-1.5">
                    <ShieldCheck size={14} />
                    <span>Kalimat Penutup: Struk Bukti Order (Drop-Off Ditinggal)</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setPreviewType('ORDER')}
                    className="text-[10px] text-warning hover:underline flex items-center gap-1"
                  >
                    <Eye size={11} />
                    Lihat di Preview
                  </button>
                </div>
                <p className="text-[11px] text-muted">
                  Dicetak saat mobil ditinggal oleh pelanggan. Cocok untuk peringatan barang berharga dan syarat klaim unit.
                </p>
                <textarea
                  rows={3}
                  maxLength={1000}
                  value={config.orderDisclaimer || ''}
                  onChange={(e) => handleChange('orderDisclaimer', e.target.value)}
                  placeholder="Contoh: Simpan bukti ini sebagai tanda terima sah..."
                  className="w-full bg-surface border border-border rounded-xl px-3.5 py-2.5 text-xs text-foreground placeholder:text-muted-dark focus:outline-none focus:border-ring leading-relaxed resize-none"
                />

                {/* Preset Chips */}
                <div className="pt-1 flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] text-muted-dark font-medium">Contoh Preset Cepat:</span>
                  <button
                    type="button"
                    onClick={() => applyOrderClosingPreset('Simpan bukti ini sebagai tanda terima sah saat pengambilan kendaraan. Mohon tidak meninggalkan barang berharga di dalam kendaraan.')}
                    className="text-[10px] px-2 py-0.5 rounded-full bg-subsurface hover:bg-surface-hover text-muted border border-border transition-colors"
                  >
                    Default
                  </button>
                  <button
                    type="button"
                    onClick={() => applyOrderClosingPreset('Wajib membawa lembar bukti order fisik ini saat mengambil kunci kendaraan di kasir.')}
                    className="text-[10px] px-2 py-0.5 rounded-full bg-subsurface hover:bg-surface-hover text-muted border border-border transition-colors"
                  >
                    Wajib Bukti Fisik
                  </button>
                  <button
                    type="button"
                    onClick={() => applyOrderClosingPreset('Status pengerjaan unit mobil Anda akan diinfokan otomatis melalui notifikasi WhatsApp.')}
                    className="text-[10px] px-2 py-0.5 rounded-full bg-subsurface hover:bg-surface-hover text-muted border border-border transition-colors"
                  >
                    Notifikasi WhatsApp
                  </button>
                  <button
                    type="button"
                    onClick={() => applyOrderClosingPreset('')}
                    className="text-[10px] px-2 py-0.5 rounded-full bg-destructive-bg hover:bg-destructive-bg text-destructive border border-destructive/30 transition-colors"
                  >
                    Hapus / Kosongkan
                  </button>
                </div>
              </div>

              {/* 1C. Teks Catatan Kaki Paling Bawah (Footer Note) - TERKUNCI BRANDING RELAYPOS */}
              <div className="space-y-2.5 p-4 rounded-xl bg-subsurface border border-border">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold text-muted uppercase tracking-wider flex items-center gap-1.5">
                    <Lock size={13} className="text-warning" />
                    <span>Catatan Kaki Bawah: Media Promosi & Lisensi RelayPOS</span>
                  </label>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-primary-soft text-primary-soft-foreground border border-primary/30">
                    Otomatis Sistem
                  </span>
                </div>
                <p className="text-[11px] text-muted leading-relaxed">
                  Bagian ini dicetak permanen di paling bawah struk fisik dan bukti WhatsApp sebagai media verifikasi sistem cloud resmi dan pengiklan layanan RelayPOS.
                </p>
                <div className="flex items-center gap-2 p-2.5 rounded-xl bg-surface border border-border text-xs font-mono text-primary">
                  <Receipt size={14} className="text-primary shrink-0" />
                  <span className="font-semibold">{PERMANENT_RELAYPOS_FOOTER}</span>
                </div>
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* SEKSI 2: IDENTITAS TOKO & HEADER */}
          {/* ============================================================== */}
          {(activeSubSection === 'store' || activeSubSection === 'all') && (
            <div className="bg-surface border border-border shadow-sm p-5 rounded-2xl space-y-4 animate-fade-in">
              <div className="flex items-center gap-2 border-b border-border pb-3">
                <Store size={18} className="text-primary" />
                <h4 className="text-sm font-bold text-foreground">Identitas Usaha & Header Struk</h4>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1">
                    Nama Usaha / Outlet (Huruf Kapital Tebal)
                  </label>
                  <input
                    type="text"
                    value={config.storeName}
                    onChange={(e) => handleChange('storeName', e.target.value)}
                    placeholder="Contoh: RELAYPOS CARWASH & CAFE"
                    className="w-full bg-surface border border-border rounded-xl px-3.5 py-2 text-sm text-foreground font-bold focus:outline-none focus:border-ring uppercase tracking-wide"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1">
                    Slogan / Sub-Header Usaha
                  </label>
                  <input
                    type="text"
                    value={config.storeTagline}
                    onChange={(e) => handleChange('storeTagline', e.target.value)}
                    placeholder="Contoh: Professional Car Wash, Detailing & Cafe"
                    className="w-full bg-surface border border-border rounded-xl px-3.5 py-2 text-xs text-muted focus:outline-none focus:border-ring"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs font-semibold text-muted uppercase tracking-wider">
                        No. Kontak / WhatsApp
                      </label>
                      <label className="flex items-center gap-1.5 text-[10px] text-muted cursor-pointer">
                        <input
                          type="checkbox"
                          checked={config.showStorePhone}
                          onChange={(e) => handleChange('showStorePhone', e.target.checked)}
                          className="rounded border-border bg-surface text-primary focus:ring-0"
                        />
                        <span>Cetak di Struk</span>
                      </label>
                    </div>
                    <div className="relative">
                      <Phone size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-dark" />
                      <input
                        type="text"
                        value={config.storePhone}
                        onChange={(e) => handleChange('storePhone', e.target.value)}
                        placeholder="Contoh: 0812-3456-7890"
                        className="w-full bg-surface border border-border rounded-xl pl-9 pr-3.5 py-2 text-xs text-foreground focus:outline-none focus:border-ring font-mono"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1">
                      Instagram / Media Sosial
                    </label>
                    <div className="relative">
                      <AtSign size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-dark" />
                      <input
                        type="text"
                        value={config.storeSocial}
                        onChange={(e) => handleChange('storeSocial', e.target.value)}
                        placeholder="Contoh: @relaypos.id"
                        className="w-full bg-surface border border-border rounded-xl pl-9 pr-3.5 py-2 text-xs text-foreground focus:outline-none focus:border-ring"
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-semibold text-muted uppercase tracking-wider">
                      Alamat Fisik Outlet
                    </label>
                    <label className="flex items-center gap-1.5 text-[10px] text-muted cursor-pointer">
                      <input
                        type="checkbox"
                        checked={config.showStoreAddress}
                        onChange={(e) => handleChange('showStoreAddress', e.target.checked)}
                        className="rounded border-border bg-surface text-primary focus:ring-0"
                      />
                      <span>Cetak di Struk</span>
                    </label>
                  </div>
                  <div className="relative">
                    <MapPin size={14} className="absolute left-3 top-3 text-muted-dark" />
                    <textarea
                      rows={2}
                      maxLength={1000}
                      value={config.storeAddress}
                      onChange={(e) => handleChange('storeAddress', e.target.value)}
                      placeholder="Contoh: Jl. Boulevard Raya Blok A No. 12, Jakarta"
                      className="w-full bg-surface border border-border rounded-xl pl-9 pr-3.5 py-2 text-xs text-foreground focus:outline-none focus:border-ring resize-none leading-relaxed"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* SEKSI 3: JUDUL & FORMAT HEADER STRUK */}
          {/* ============================================================== */}
          {(activeSubSection === 'titles' || activeSubSection === 'all') && (
            <div className="bg-surface border border-border shadow-sm p-5 rounded-2xl space-y-4 animate-fade-in">
              <div className="flex items-center gap-2 border-b border-border pb-3">
                <FileText size={18} className="text-primary" />
                <h4 className="text-sm font-bold text-foreground">Format Judul Struk Order & Pembayaran</h4>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Format Struk Order */}
                <div className="p-3.5 rounded-xl bg-surface border border-border space-y-2.5">
                  <span className="text-[10px] font-bold text-warning px-2 py-0.5 rounded bg-warning-bg uppercase">
                    Struk Bukti Order
                  </span>
                  <div>
                    <label className="block text-[11px] font-semibold text-muted mb-1">Judul Utama</label>
                    <input
                      type="text"
                      value={config.orderReceiptTitle}
                      onChange={(e) => handleChange('orderReceiptTitle', e.target.value)}
                      className="w-full bg-surface border border-border rounded-lg px-3 py-1.5 text-xs text-foreground uppercase font-bold"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-muted mb-1">Subjudul</label>
                    <input
                      type="text"
                      value={config.orderReceiptSubtitle}
                      onChange={(e) => handleChange('orderReceiptSubtitle', e.target.value)}
                      className="w-full bg-surface border border-border rounded-lg px-3 py-1.5 text-xs text-muted"
                    />
                  </div>
                </div>

                {/* Format Struk Pembayaran */}
                <div className="p-3.5 rounded-xl bg-surface border border-border space-y-2.5">
                  <span className="text-[10px] font-bold text-success px-2 py-0.5 rounded bg-success-bg uppercase">
                    Struk Bukti Pembayaran
                  </span>
                  <div>
                    <label className="block text-[11px] font-semibold text-muted mb-1">Judul Utama</label>
                    <input
                      type="text"
                      value={config.paymentReceiptTitle}
                      onChange={(e) => handleChange('paymentReceiptTitle', e.target.value)}
                      className="w-full bg-surface border border-border rounded-lg px-3 py-1.5 text-xs text-foreground uppercase font-bold"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-muted mb-1">Subjudul</label>
                    <input
                      type="text"
                      value={config.paymentReceiptSubtitle}
                      onChange={(e) => handleChange('paymentReceiptSubtitle', e.target.value)}
                      className="w-full bg-surface border border-border rounded-lg px-3 py-1.5 text-xs text-muted"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* SEKSI 4: UKURAN KERTAS PRINTER */}
          {/* ============================================================== */}
          {(activeSubSection === 'paper' || activeSubSection === 'all') && (
            <div className="bg-surface border border-border shadow-sm p-5 rounded-2xl space-y-4 animate-fade-in">
              <div className="flex items-center gap-2 border-b border-border pb-3">
                <Printer size={18} className="text-primary" />
                <h4 className="text-sm font-bold text-foreground">Preferensi Lebar Kertas Printer Kasir</h4>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => handleChange('paperWidth', '58mm')}
                  className={`p-3.5 rounded-xl border text-left transition-all ${
                    config.paperWidth === '58mm'
                      ? 'bg-primary-soft border-primary/30 text-primary-soft-foreground ring-1 ring-ring/30'
                      : 'bg-surface border-border text-muted hover:border-border-hover'
                  }`}
                >
                  <div className="font-bold text-xs">58 mm (Kompak)</div>
                  <div className="text-[10px] text-muted-dark mt-1">Printer Bluetooth mini kasir portable</div>
                </button>

                <button
                  type="button"
                  onClick={() => handleChange('paperWidth', '72mm')}
                  className={`p-3.5 rounded-xl border text-left transition-all ${
                    config.paperWidth === '72mm' || config.paperWidth === '80mm'
                      ? 'bg-primary-soft border-primary/30 text-primary-soft-foreground ring-1 ring-ring/30'
                      : 'bg-surface border-border text-muted hover:border-border-hover'
                  }`}
                >
                  <div className="font-bold text-xs">72 mm / 80 mm (Standar POS)</div>
                  <div className="text-[10px] text-muted-dark mt-1">Printer thermal USB desktop kasir umum</div>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* RIGHT COLUMN: Real-Time Interactive Thermal & WhatsApp Preview */}
        <div className="lg:col-span-5 sticky top-6 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Eye size={15} className="text-primary" />
              <span className="text-xs font-bold text-foreground uppercase tracking-wider">
                {previewChannel === 'WHATSAPP' ? 'Live WhatsApp Preview' : 'Live Struk Preview'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {/* Channel Switcher: Thermal Paper vs WhatsApp */}
              <div className="flex items-center gap-1 p-0.5 bg-surface border border-border rounded-lg">
                <button
                  type="button"
                  onClick={() => setPreviewChannel('THERMAL')}
                  className={`px-2 py-1 rounded text-[11px] font-bold transition-all cursor-pointer ${
                    previewChannel === 'THERMAL'
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'text-muted hover:text-foreground'
                  }`}
                >
                  Kertas Thermal
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewChannel('WHATSAPP')}
                  className={`px-2 py-1 rounded text-[11px] font-bold transition-all cursor-pointer ${
                    previewChannel === 'WHATSAPP'
                      ? 'bg-success text-white shadow-sm'
                      : 'text-muted hover:text-foreground'
                  }`}
                >
                  Pesan WA
                </button>
              </div>

              {/* Mode Switcher */}
              <div className="flex items-center gap-1 p-0.5 bg-surface border border-border rounded-lg">
                <button
                  type="button"
                  onClick={() => setPreviewType('PAYMENT')}
                  className={`px-2.5 py-1 rounded text-[11px] font-bold transition-all cursor-pointer ${
                    previewType === 'PAYMENT'
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'text-muted hover:text-foreground'
                  }`}
                >
                  Bukti Bayar
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewType('ORDER')}
                  className={`px-2.5 py-1 rounded text-[11px] font-bold transition-all cursor-pointer ${
                    previewType === 'ORDER'
                      ? 'bg-warning text-ink-foreground shadow-sm'
                      : 'text-muted hover:text-foreground'
                  }`}
                >
                  Bukti Order
                </button>
              </div>
            </div>
          </div>

          {previewChannel === 'WHATSAPP' ? (
            <div
              data-testid="wa-receipt-live-preview"
              className="p-4 rounded-2xl bg-subsurface border border-border space-y-3 shadow-inner"
            >
              <div className="flex items-center justify-between border-b border-border pb-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-8 h-8 rounded-full bg-success-bg text-success border border-success/30 flex items-center justify-center shrink-0">
                    <Send size={14} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-foreground truncate">
                      {config.storeName || 'RELAYPOS CARWASH & CAFE'}
                    </p>
                    <p className="text-[10px] text-success font-semibold">WhatsApp E-Receipt Preview</p>
                  </div>
                </div>
                <span className="text-[10px] font-mono text-muted shrink-0">14:30</span>
              </div>

              <div className="bg-surface border border-border rounded-2xl rounded-tl-sm p-3.5 shadow-sm">
                <div className="space-y-0.5 font-sans text-xs leading-relaxed text-foreground break-words">
                  {String(waPreviewInfo.message || '').split(/\r?\n/).map((line, lineIdx) => {
                    if (!line.trim()) {
                      return <div key={lineIdx} className="h-2.5" aria-hidden="true" />
                    }
                    const tokens = parseWhatsAppInlineFormatting(line)
                    return (
                      <p key={lineIdx} className="leading-relaxed">
                        {tokens.map((tok, tokIdx) => {
                          if (tok.type === 'bold') {
                            return <strong key={tokIdx} className="font-bold text-foreground">{tok.text}</strong>
                          }
                          if (tok.type === 'italic') {
                            return <em key={tokIdx} className="italic text-muted">{tok.text}</em>
                          }
                          if (tok.type === 'strike') {
                            return <del key={tokIdx} className="line-through text-muted">{tok.text}</del>
                          }
                          if (tok.type === 'mono') {
                            return <code key={tokIdx} className="font-mono text-[11px] px-1 py-0.5 rounded bg-subsurface">{tok.text}</code>
                          }
                          return <React.Fragment key={tokIdx}>{tok.text}</React.Fragment>
                        })}
                      </p>
                    )
                  })}
                </div>
                <div className="mt-2.5 pt-2 border-t border-border/60 flex items-center justify-between text-[10px] text-muted">
                  <span className="inline-flex items-center gap-1 text-primary font-semibold">
                    <Lock size={10} />
                    <span>Watermark RelayPOS aktif</span>
                  </span>
                  <span className="font-mono">✓✓</span>
                </div>
              </div>
            </div>
          ) : (
            /* The Physical Simulated Thermal Receipt Paper */
            <div className="p-4 rounded-2xl bg-surface border border-border flex justify-center shadow-inner">
              <div 
                style={{ width: config.paperWidth === '58mm' ? '250px' : '310px' }}
                className="bg-white text-black p-4 font-mono shadow-2xl rounded text-[11px] leading-snug border border-dashed border-slate-300 transition-all select-none"
              >
                {/* Header Branding */}
                <div className="text-center pb-2 border-b border-dashed border-slate-400">
                  <h4 className="font-black text-xs uppercase tracking-wider leading-tight">
                    {config.storeName || 'NAMA OUTLET'}
                  </h4>
                  {config.storeTagline && (
                    <p className="text-[9px] text-slate-600 font-sans mt-0.5">{config.storeTagline}</p>
                  )}
                  {config.showStoreAddress && config.storeAddress && (
                    <p className="text-[8.5px] text-slate-500 font-sans mt-0.5 leading-snug">{config.storeAddress}</p>
                  )}
                  {config.showStorePhone && config.storePhone && (
                    <p className="text-[8.5px] text-slate-500 font-sans">Telp/WA: {config.storePhone}</p>
                  )}
                  
                  <div className="mt-1.5 inline-block px-2 py-0.5 border border-slate-800 font-bold text-[9px] uppercase tracking-wider rounded">
                    {previewTitle}
                  </div>
                </div>

                {/* Metadata */}
                <div className="py-2 border-b border-dashed border-slate-400 space-y-0.5 text-[10px]">
                  <div className="flex justify-between">
                    <span className="text-slate-500">No. Order:</span>
                    <span className="font-bold">ORD-B8F231A9</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Waktu:</span>
                    <span>20/09/2026, 14:30 WIB</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Kasir:</span>
                    <span className="font-bold">KASIR UTAMA</span>
                  </div>
                  <div className="flex justify-between items-center pt-1 border-t border-dotted border-slate-300 font-bold text-[11px]">
                    <span>No. Polisi:</span>
                    <span className="bg-slate-100 px-1 rounded border border-slate-300">B 1234 ABC</span>
                  </div>
                  <div className="flex justify-between text-[10px]">
                    <span className="text-slate-500">Kendaraan:</span>
                    <span>Fortuner GR (Hitam)</span>
                  </div>
                  <div className="flex justify-between text-[10px]">
                    <span className="text-slate-500">Kehadiran:</span>
                    <span className={`font-black ${isDropOff ? 'text-amber-700' : 'text-slate-900'}`}>
                      {isDropOff ? 'DITINGGAL' : 'DITUNGGU'}
                    </span>
                  </div>
                </div>

                {/* Item Breakdown */}
                <div className="py-2 border-b border-dashed border-slate-400 space-y-1.5">
                  <div className="font-bold text-[10px] text-slate-500 uppercase tracking-wider">
                    Rincian Pesanan:
                  </div>
                  {sampleItems.map((item, idx) => (
                    <div key={idx} className="space-y-0.5">
                      <div className="font-bold text-[10px]">{item.name}</div>
                      <div className="flex justify-between text-[10px] text-slate-700">
                        <span>{item.qty} x {formatRupiahReceipt(item.price)}</span>
                        <span className="font-mono text-right font-bold">{formatRupiahReceipt(item.subtotal)}</span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Financial Totals */}
                <div className="py-2 border-b border-dashed border-slate-400 space-y-1 text-[10px]">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal:</span>
                    <span className="font-mono">{formatRupiahReceipt(sampleSubtotal)}</span>
                  </div>
                  <div className="flex justify-between font-black text-[12px] pt-1 border-t border-dotted border-slate-300">
                    <span>{isDropOff ? 'ESTIMASI TOTAL:' : 'TOTAL AKHIR:'}</span>
                    <span className="font-mono">{formatRupiahReceipt(sampleTotal)}</span>
                  </div>

                  {!isDropOff && (
                    <>
                      <div className="flex justify-between pt-1 text-slate-700 text-[10px]">
                        <span>Metode Bayar:</span>
                        <span className="font-bold uppercase">CASH (TUNAI)</span>
                      </div>
                      <div className="flex justify-between text-slate-700 text-[10px]">
                        <span>Uang Diterima:</span>
                        <span className="font-mono">{formatRupiahReceipt(sampleCash)}</span>
                      </div>
                      <div className="flex justify-between font-bold text-slate-900 text-[10px]">
                        <span>Kembalian:</span>
                        <span className="font-mono">{formatRupiahReceipt(sampleKembalian)}</span>
                      </div>
                      <div className="mt-1.5 py-0.5 bg-emerald-100 text-emerald-800 text-center font-bold text-[9px] rounded border border-emerald-300">
                        STATUS: LUNAS
                      </div>
                    </>
                  )}

                  {isDropOff && (
                    <div className="mt-1.5 py-0.5 bg-amber-100 text-amber-800 text-center font-bold text-[9px] rounded border border-amber-300">
                      STATUS: BELUM DIBAYAR (PENDING)
                    </div>
                  )}
                </div>

                {/* Closing Sentence & Permanent RelayPOS Branding Footer */}
                <div className="pt-2 text-center space-y-1 text-[9px] text-slate-600">
                  {previewClosingNote && (
                    <p className="leading-snug italic font-sans font-medium text-slate-700">
                      "{previewClosingNote}"
                    </p>
                  )}
                  <div className="pt-1.5 border-t border-dotted border-slate-300 font-sans text-[8px] text-slate-400">
                    {PERMANENT_RELAYPOS_FOOTER}
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="p-3 rounded-xl bg-subsurface border border-border text-[11px] text-muted flex items-start gap-2">
            <Info size={14} className="text-primary shrink-0 mt-0.5" />
            <span>
              {previewChannel === 'WHATSAPP'
                ? 'Pratinjau pesan WhatsApp diperbarui langsung sesuai isian Anda dengan watermark RelayPOS tetap tersemat.'
                : 'Tampilan kertas struk di atas merespons langsung setiap ketikan Anda dan dicetak tepat 1 halaman tanpa kertas terbuang.'}
            </span>
          </div>
        </div>
      </div>

      {/* Hidden container for Test Print */}
      {isTestPrinting && typeof document !== 'undefined' && createPortal(
        <div className="thermal-print-only">
          <div 
            style={{ width: config.paperWidth === '58mm' ? '54mm' : '72mm', margin: '0 auto' }}
            className="bg-white text-black font-mono text-[11px] leading-snug select-none"
          >
            {/* Header Branding */}
            <div className="text-center pb-2 border-b border-dashed border-slate-400">
              <h4 className="font-black text-xs uppercase tracking-wider leading-tight">
                {config.storeName || 'NAMA OUTLET'}
              </h4>
              {config.storeTagline && (
                <p className="text-[9px] text-slate-600 font-sans mt-0.5">{config.storeTagline}</p>
              )}
              {config.showStoreAddress && config.storeAddress && (
                <p className="text-[8.5px] text-slate-500 font-sans mt-0.5 leading-snug">{config.storeAddress}</p>
              )}
              {config.showStorePhone && config.storePhone && (
                <p className="text-[8.5px] text-slate-500 font-sans">Telp/WA: {config.storePhone}</p>
              )}
              
              <div className="mt-1.5 inline-block px-2 py-0.5 border border-slate-800 font-bold text-[9px] uppercase tracking-wider rounded">
                {previewTitle}
              </div>
            </div>

            {/* Metadata */}
            <div className="py-2 border-b border-dashed border-slate-400 space-y-0.5 text-[10px]">
              <div className="flex justify-between">
                <span className="text-slate-500">No. Order:</span>
                <span className="font-bold">ORD-B8F231A9</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Waktu:</span>
                <span>20/09/2026, 14:30 WIB</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Kasir:</span>
                <span className="font-bold">KASIR UTAMA</span>
              </div>
              <div className="flex justify-between items-center pt-1 border-t border-dotted border-slate-300 font-bold text-[11px]">
                <span>No. Polisi:</span>
                <span className="bg-slate-100 px-1 rounded border border-slate-300">B 1234 ABC</span>
              </div>
              <div className="flex justify-between text-[10px]">
                <span className="text-slate-500">Kendaraan:</span>
                <span>Fortuner GR (Hitam)</span>
              </div>
              <div className="flex justify-between text-[10px]">
                <span className="text-slate-500">Kehadiran:</span>
                <span className={`font-black ${isDropOff ? 'text-amber-700' : 'text-slate-900'}`}>
                  {isDropOff ? 'DITINGGAL' : 'DITUNGGU'}
                </span>
              </div>
            </div>

            {/* Item Breakdown */}
            <div className="py-2 border-b border-dashed border-slate-400 space-y-1.5">
              <div className="font-bold text-[10px] text-slate-500 uppercase tracking-wider">
                Rincian Pesanan:
              </div>
              {sampleItems.map((item, idx) => (
                <div key={idx} className="space-y-0.5">
                  <div className="font-bold text-[10px]">{item.name}</div>
                  <div className="flex justify-between text-[10px] text-slate-700">
                    <span>{item.qty} x {formatRupiahReceipt(item.price)}</span>
                    <span className="font-mono text-right font-bold">{formatRupiahReceipt(item.subtotal)}</span>
                  </div>
                </div>
              ))}
            </div>

            {/* Financial Totals */}
            <div className="py-2 border-b border-dashed border-slate-400 space-y-1 text-[10px]">
              <div className="flex justify-between text-slate-600">
                <span>Subtotal:</span>
                <span className="font-mono">{formatRupiahReceipt(sampleSubtotal)}</span>
              </div>
              <div className="flex justify-between font-black text-[12px] pt-1 border-t border-dotted border-slate-300">
                <span>{isDropOff ? 'ESTIMASI TOTAL:' : 'TOTAL AKHIR:'}</span>
                <span className="font-mono">{formatRupiahReceipt(sampleTotal)}</span>
              </div>

              {!isDropOff && (
                <>
                  <div className="flex justify-between pt-1 text-slate-700 text-[10px]">
                    <span>Metode Bayar:</span>
                    <span className="font-bold uppercase">CASH (TUNAI)</span>
                  </div>
                  <div className="flex justify-between text-slate-700 text-[10px]">
                    <span>Uang Diterima:</span>
                    <span className="font-mono">{formatRupiahReceipt(sampleCash)}</span>
                  </div>
                  <div className="flex justify-between font-bold text-slate-900 text-[10px]">
                    <span>Kembalian:</span>
                    <span className="font-mono">{formatRupiahReceipt(sampleKembalian)}</span>
                  </div>
                  <div className="mt-1.5 py-0.5 bg-emerald-100 text-emerald-800 text-center font-bold text-[9px] rounded border border-emerald-300">
                    STATUS: LUNAS
                  </div>
                </>
              )}

              {isDropOff && (
                <div className="mt-1.5 py-0.5 bg-amber-100 text-amber-800 text-center font-bold text-[9px] rounded border border-amber-300">
                  STATUS: BELUM DIBAYAR (PENDING)
                </div>
              )}
            </div>

            {/* Closing Sentence & Permanent RelayPOS Branding Footer */}
            <div className="pt-2 text-center space-y-1 text-[9px] text-slate-600">
              {previewClosingNote && (
                <p className="leading-snug italic font-sans font-medium text-slate-700">
                  "{previewClosingNote}"
                </p>
              )}
              <div className="pt-1.5 border-t border-dotted border-slate-300 font-sans text-[8px] text-slate-400">
                {PERMANENT_RELAYPOS_FOOTER}
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
      <ConfirmDialog
        open={showResetConfirm}
        onOpenChange={setShowResetConfirm}
        title="Reset Template Struk?"
        description="Kembalikan seluruh template struk thermal & WhatsApp ke pengaturan awal standar sistem?"
        confirmLabel="Ya, Reset Template"
        variant="destructive"
        onConfirm={executeReset}
      />
    </div>
  )
}
