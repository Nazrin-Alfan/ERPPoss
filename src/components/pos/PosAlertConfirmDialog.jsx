import React from 'react'
import { AlertCircle, CheckCircle } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '../ui/Dialog'
import Button from '../ui/Button'

/**
 * Dialog alert & konfirmasi POS berbasis Radix Dialog (top-layer & focus containment).
 */
export default function PosAlertConfirmModal({ customAlert }) {
  if (!customAlert) return null

  const isSuccess = customAlert.title === 'Sukses'
  const isDestructive =
    customAlert.title === 'Error' ||
    customAlert.title === 'Hapus Pengeluaran' ||
    customAlert.title === 'Batalkan Transaksi'

  const handleOpenChange = (open) => {
    if (!open) {
      if (customAlert.type === 'confirm' && customAlert.onCancel) {
        customAlert.onCancel()
      } else if (customAlert.onConfirm) {
        customAlert.onConfirm()
      }
    }
  }

  return (
    <Dialog open={Boolean(customAlert)} onOpenChange={handleOpenChange}>
      <DialogContent showClose={false} className="max-w-sm">
        <DialogHeader className="pr-5">
          <div className="flex flex-col items-center text-center gap-3">
            {isSuccess ? (
              <div className="w-12 h-12 rounded-full bg-success-bg border border-success/30 flex items-center justify-center">
                <CheckCircle className="text-success" size={24} />
              </div>
            ) : isDestructive ? (
              <div className="w-12 h-12 rounded-full bg-destructive-bg border border-destructive/30 flex items-center justify-center">
                <AlertCircle className="text-destructive" size={24} />
              </div>
            ) : (
              <div className="w-12 h-12 rounded-full bg-warning-bg border border-warning/30 flex items-center justify-center">
                <AlertCircle className="text-warning" size={24} />
              </div>
            )}
            <div>
              <DialogTitle className="text-base font-extrabold">{customAlert.title}</DialogTitle>
              <DialogDescription className="text-xs text-muted leading-relaxed mt-1.5">
                {customAlert.message}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <DialogFooter className="justify-center">
          {customAlert.type === 'confirm' && (
            <Button
              type="button"
              variant="secondary"
              size="md"
              autoFocus={isDestructive}
              onClick={customAlert.onCancel}
              className="min-w-24"
            >
              Batal
            </Button>
          )}
          <Button
            type="button"
            variant={isDestructive ? 'destructive' : 'primary'}
            size="md"
            autoFocus={!isDestructive}
            onClick={customAlert.onConfirm}
            className="min-w-24"
          >
            {customAlert.type === 'confirm' ? 'Ya' : 'OK'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
