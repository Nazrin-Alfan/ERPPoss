import React from 'react'
import { AlertTriangle, Info } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from './Dialog'
import Button from './Button'

/**
 * Reusable Radix-backed Confirmation & Alert Dialog.
 * Replaces native browser window.confirm() / alert() with WCAG 2.2 focus containment.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title = 'Konfirmasi Tindakan',
  description = '',
  confirmLabel = 'Konfirmasi',
  cancelLabel = 'Batal',
  variant = 'destructive', // 'destructive' | 'primary'
  mode = 'confirm', // 'confirm' | 'alert'
  loading = false,
  onConfirm = null
}) {
  const isDestructive = variant === 'destructive'

  const handleConfirm = async () => {
    if (onConfirm) {
      await onConfirm()
    } else if (onOpenChange) {
      onOpenChange(false)
    }
  }

  return (
    <Dialog open={Boolean(open)} onOpenChange={onOpenChange}>
      <DialogContent showClose={!loading} className="max-w-md">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <div
              className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 border ${
                isDestructive
                  ? 'bg-destructive-bg text-destructive border-destructive/30'
                  : 'bg-primary-soft text-primary-soft-foreground border-primary/30'
              }`}
            >
              {isDestructive ? (
                <AlertTriangle size={18} strokeWidth={1.75} />
              ) : (
                <Info size={18} strokeWidth={1.75} />
              )}
            </div>
            <div className="min-w-0">
              <DialogTitle>{title}</DialogTitle>
              {description && (
                <DialogDescription className="mt-1 text-xs text-muted leading-relaxed">
                  {description}
                </DialogDescription>
              )}
            </div>
          </div>
        </DialogHeader>

        <DialogFooter>
          {mode === 'confirm' && (
            <Button
              type="button"
              variant="secondary"
              size="md"
              disabled={loading}
              autoFocus={isDestructive}
              onClick={() => onOpenChange?.(false)}
            >
              {cancelLabel}
            </Button>
          )}
          <Button
            type="button"
            variant={isDestructive ? 'destructive' : 'primary'}
            size="md"
            loading={loading}
            autoFocus={!isDestructive || mode === 'alert'}
            onClick={handleConfirm}
          >
            {mode === 'alert' ? (confirmLabel || 'Mengerti') : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default ConfirmDialog
