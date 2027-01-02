import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BadgePercent, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PageSpinner } from '@/components/ui/spinner'
import { useToast } from '@/components/ui/toast'
import {
  getPayoutDeductionSettings,
  savePayoutDeductionSettings,
  type PayoutDeduction,
} from '@/lib/api/admin'
import { ApiError } from '@/lib/api/types'
import { useAdminStore } from '@/lib/stores/admin-store'

const LABELS: Record<PayoutDeduction['id'], string> = {
  vat: 'VAT',
  transfer_fee: 'Transfer fee',
  app_fee: 'App fee',
  other: 'Other charge',
}

export function AdminPayoutDeductionsPage() {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const session = useAdminStore((state) => state.session)
  const [charges, setCharges] = useState<PayoutDeduction[]>([])
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const canManage = session?.role === 'super_admin' || session?.permissions.includes('finance_manage')

  const settingsQuery = useQuery({
    queryKey: ['admin-payout-deductions'],
    queryFn: getPayoutDeductionSettings,
    enabled: Boolean(canManage),
  })

  useEffect(() => {
    if (settingsQuery.data) setCharges(settingsQuery.data.charges)
  }, [settingsQuery.data])

  function updateCharge(id: PayoutDeduction['id'], update: Partial<PayoutDeduction>) {
    setCharges((current) => current.map((charge) => (
      charge.id === id ? { ...charge, ...update } : charge
    )))
  }

  async function handleSave() {
    if (!canManage) return
    const invalid = charges.some((charge) => (
      !Number.isFinite(charge.value)
      || charge.value < 0
      || (charge.mode === 'percentage' && charge.value > 100)
    ))
    if (invalid) {
      setSaveError('Enter a non-negative amount. Percentage charges cannot exceed 100%.')
      return
    }
    const totalPercentage = charges.reduce(
      (total, charge) => total + (charge.enabled && charge.mode === 'percentage' ? charge.value : 0),
      0,
    )
    if (totalPercentage > 100) {
      setSaveError('Enabled percentage charges cannot add up to more than 100%.')
      return
    }

    setSaving(true)
    setSaveError(null)
    try {
      await savePayoutDeductionSettings({ charges })
      await queryClient.invalidateQueries({ queryKey: ['admin-payout-deductions'] })
      showToast({ title: 'Payout deductions updated', variant: 'success' })
    } catch (error) {
      setSaveError(error instanceof ApiError ? error.message : 'Could not save payout deductions. Try again.')
    } finally {
      setSaving(false)
    }
  }

  if (!canManage) {
    return (
      <section>
        <h1 className="mb-2 text-3xl font-bold">Payout deductions</h1>
        <p role="alert" className="text-sm text-danger">You need finance management access to change payout deductions.</p>
      </section>
    )
  }

  if (settingsQuery.isPending) return <PageSpinner label="Loading payout deductions" />

  return (
    <section>
      <h1 className="mb-2 text-3xl font-bold">Payout deductions</h1>
      <p className="mb-6 max-w-2xl text-sm text-ink-500">
        Configure payout deductions. Each charge is disabled until enabled. Percentages apply to the gross payout;
        fixed amounts are in naira. These settings are for administrators and are not shown on member screens.
      </p>

      {settingsQuery.isError ? (
        <Card className="flex items-center justify-between gap-4">
          <p role="alert" className="text-sm text-danger">
            {settingsQuery.error instanceof ApiError
              ? settingsQuery.error.message
              : 'Could not load payout deductions.'}
          </p>
          <Button variant="outline" size="sm" onClick={() => void settingsQuery.refetch()}>
            <RefreshCw className="size-4" aria-hidden="true" />
            Retry
          </Button>
        </Card>
      ) : (
        <>
          <div className="grid gap-3 md:grid-cols-2">
            {charges.map((charge) => (
              <Card key={charge.id}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="font-semibold text-ink-900">{LABELS[charge.id]}</h2>
                    <p className="mt-1 text-xs text-ink-500">
                      {charge.mode === 'percentage' ? 'Calculated as a percentage of the gross payout.' : 'Deducted as a fixed naira amount.'}
                    </p>
                  </div>
                  <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium text-ink-700">
                    <input
                      type="checkbox"
                      checked={charge.enabled}
                      onChange={(event) => updateCharge(charge.id, { enabled: event.target.checked })}
                      className="size-4 accent-primary-600"
                    />
                    Enabled
                  </label>
                </div>
                <div className="mt-4 grid grid-cols-2 gap-3">
                  <Field id={`deduction-mode-${charge.id}`} label="Type">
                    <select
                      id={`deduction-mode-${charge.id}`}
                      value={charge.mode}
                      onChange={(event) => updateCharge(charge.id, {
                        mode: event.target.value === 'fixed' ? 'fixed' : 'percentage',
                      })}
                      disabled={!charge.enabled}
                      className="h-11 w-full rounded-xl border border-ink-200 bg-white px-3 text-sm text-ink-900 disabled:bg-ink-50 disabled:text-ink-400"
                    >
                      <option value="percentage">Percentage</option>
                      <option value="fixed">Fixed amount</option>
                    </select>
                  </Field>
                  <Field
                    id={`deduction-value-${charge.id}`}
                    label={charge.mode === 'percentage' ? 'Rate (%)' : 'Amount (₦)'}
                  >
                    <Input
                      id={`deduction-value-${charge.id}`}
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={charge.mode === 'percentage' ? 100 : 10_000_000}
                      step="0.01"
                      value={charge.value}
                      disabled={!charge.enabled}
                      onChange={(event) => updateCharge(charge.id, { value: Number(event.target.value) })}
                    />
                  </Field>
                </div>
              </Card>
            ))}
          </div>

          {saveError && <p role="alert" className="mt-4 text-sm font-medium text-danger">{saveError}</p>}
          <Button
            className="mt-5"
            loading={saving}
            disabled={saving || charges.length !== 4}
            onClick={() => void handleSave()}
          >
            <BadgePercent className="size-4" aria-hidden="true" />
            Save deduction settings
          </Button>
        </>
      )}
    </section>
  )
}
