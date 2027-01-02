import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Image, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PageSpinner } from '@/components/ui/spinner'
import { useToast } from '@/components/ui/toast'
import { getAdminPhotoPostPricing, saveAdminPhotoPostPricing } from '@/lib/api/admin'
import { ApiError, type PhotoPostPricing } from '@/lib/api/types'
import { useAdminStore } from '@/lib/stores/admin-store'

const MAX_PRICE_NAIRA = 1_000_000

export function AdminPhotoPricingPage() {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const session = useAdminStore((state) => state.session)
  const [minPriceNaira, setMinPriceNaira] = useState('')
  const [maxPriceNaira, setMaxPriceNaira] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const canManage = session?.role === 'super_admin' || session?.permissions.includes('finance_manage')

  const pricingQuery = useQuery({
    queryKey: ['admin-photo-post-pricing'],
    queryFn: getAdminPhotoPostPricing,
    enabled: Boolean(canManage),
  })

  useEffect(() => {
    if (!pricingQuery.data) return
    setMinPriceNaira(String(pricingQuery.data.minPriceNaira))
    setMaxPriceNaira(String(pricingQuery.data.maxPriceNaira))
  }, [pricingQuery.data])

  const min = Number(minPriceNaira)
  const max = Number(maxPriceNaira)
  const validRange = Number.isSafeInteger(min)
    && Number.isSafeInteger(max)
    && min > 0
    && max >= min
    && max <= MAX_PRICE_NAIRA

  async function handleSave() {
    if (!canManage || !validRange) {
      setSaveError(`Enter whole-naira amounts from ₦1 to ₦${MAX_PRICE_NAIRA.toLocaleString()}, with the maximum at least the minimum.`)
      return
    }

    setSaving(true)
    setSaveError(null)
    try {
      const saved: PhotoPostPricing = await saveAdminPhotoPostPricing({
        minPriceNaira: min,
        maxPriceNaira: max,
      })
      await queryClient.invalidateQueries({ queryKey: ['admin-photo-post-pricing'] })
      await queryClient.invalidateQueries({ queryKey: ['photo-post-pricing'] })
      setMinPriceNaira(String(saved.minPriceNaira))
      setMaxPriceNaira(String(saved.maxPriceNaira))
      showToast({ title: 'Photo-post price range updated', variant: 'success' })
    } catch (error) {
      setSaveError(error instanceof ApiError ? error.message : 'Could not save photo pricing. Try again.')
    } finally {
      setSaving(false)
    }
  }

  if (!canManage) {
    return (
      <section>
        <h1 className="mb-2 text-3xl font-bold">Photo-post pricing</h1>
        <p role="alert" className="text-sm text-danger">You need finance management access to change photo pricing.</p>
      </section>
    )
  }

  if (pricingQuery.isPending) return <PageSpinner label="Loading photo-post pricing" />

  return (
    <section>
      <h1 className="mb-2 text-3xl font-bold">Photo-post pricing</h1>
      <p className="mb-6 max-w-2xl text-sm text-ink-500">
        Set the allowed price range for paid photo posts. Women can choose a price within this range when creating
        a post; one purchase permanently unlocks every photo in that post.
      </p>

      {pricingQuery.isError ? (
        <Card className="flex items-center justify-between gap-4">
          <p role="alert" className="text-sm text-danger">
            {pricingQuery.error instanceof ApiError
              ? pricingQuery.error.message
              : 'Could not load photo-post pricing.'}
          </p>
          <Button variant="outline" size="sm" onClick={() => void pricingQuery.refetch()}>
            <RefreshCw className="size-4" aria-hidden="true" />
            Retry
          </Button>
        </Card>
      ) : (
        <Card className="max-w-xl">
          <div className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-full bg-primary-50 text-primary-600">
              <Image className="size-5" aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-semibold text-ink-900">Creator price limits</h2>
              <p className="text-xs text-ink-500">Applied to the total photo post, not each image.</p>
            </div>
          </div>

          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <Field id="photo-post-min-price" label="Minimum price (₦)">
              <Input
                id="photo-post-min-price"
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_PRICE_NAIRA}
                step={1}
                value={minPriceNaira}
                onChange={(event) => setMinPriceNaira(event.target.value)}
              />
            </Field>
            <Field id="photo-post-max-price" label="Maximum price (₦)">
              <Input
                id="photo-post-max-price"
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_PRICE_NAIRA}
                step={1}
                value={maxPriceNaira}
                onChange={(event) => setMaxPriceNaira(event.target.value)}
              />
            </Field>
          </div>

          {saveError && <p role="alert" className="mt-4 text-sm font-medium text-danger">{saveError}</p>}
          <Button className="mt-5" loading={saving} disabled={saving || !validRange} onClick={() => void handleSave()}>
            Save price range
          </Button>
        </Card>
      )}
    </section>
  )
}
