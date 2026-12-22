import { useState } from 'react'
import { Dialog } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PasswordInput } from '@/components/ui/password-input'
import { Button } from '@/components/ui/button'
import { requestTwoFactorCode } from '@/lib/api/auth'

export interface StepUpCredentials {
  currentPassword?: string
  mfaCode?: string
}

interface StepUpDialogProps {
  open: boolean
  onClose: () => void
  title: string
  description: string
  confirmLabel?: string
  confirmVariant?: 'primary' | 'destructive'
  twoFactorEnabled?: boolean
  twoFactorMethod?: 'email' | 'authenticator'
  onConfirm: (credentials: StepUpCredentials) => Promise<void>
}

export function StepUpDialog({
  open,
  onClose,
  title,
  description,
  confirmLabel = 'Confirm',
  confirmVariant = 'primary',
  twoFactorEnabled = false,
  twoFactorMethod,
  onConfirm,
}: StepUpDialogProps) {
  const [password, setPassword] = useState('')
  const [mfaCode, setMfaCode] = useState('')
  const [sendingCode, setSendingCode] = useState(false)
  const [codeSent, setCodeSent] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function handleClose() {
    setPassword('')
    setMfaCode('')
    setCodeSent(false)
    setError(null)
    onClose()
  }

  async function handleSendEmailCode() {
    setError(null)
    setSendingCode(true)
    try {
      await requestTwoFactorCode()
      setCodeSent(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send two-factor code.')
    } finally {
      setSendingCode(false)
    }
  }

  async function handleSubmit() {
    setError(null)
    setSubmitting(true)
    try {
      await onConfirm({
        currentPassword: password || undefined,
        mfaCode: twoFactorEnabled && mfaCode ? mfaCode.replace(/\D/g, '') : undefined,
      })
      handleClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed. Check your details and try again.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onClose={handleClose} title={title} description={description}>
      <div className="flex flex-col gap-4">
        <Field id="step-up-password" label="Current password">
          <PasswordInput
            id="step-up-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            placeholder="Enter your password"
          />
        </Field>
        {twoFactorEnabled && (
          <div className="flex flex-col gap-2">
            <Field
              id="step-up-mfa"
              label={twoFactorMethod === 'email' ? '6-digit email code' : '6-digit authenticator code'}
            >
              <Input
                id="step-up-mfa"
                value={mfaCode}
                onChange={(event) => setMfaCode(event.target.value)}
                inputMode="numeric"
                maxLength={6}
                placeholder="123456"
              />
            </Field>
            {twoFactorMethod === 'email' && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                loading={sendingCode}
                onClick={handleSendEmailCode}
              >
                {codeSent ? 'Resend email code' : 'Send email code'}
              </Button>
            )}
          </div>
        )}
        {error && <p role="alert" className="text-sm font-medium text-danger">{error}</p>}
        <div className="mt-2 flex gap-3">
          <Button variant="secondary" className="flex-1" onClick={handleClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            variant={confirmVariant}
            className="flex-1"
            loading={submitting}
            disabled={!password || (twoFactorEnabled && mfaCode.replace(/\D/g, '').length !== 6)}
            onClick={handleSubmit}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
