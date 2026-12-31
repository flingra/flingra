import { type ChangeEvent, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BadgeCheck, Clock, ExternalLink, FileText, ShieldAlert, ShieldCheck } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { MediaUploadOverlay } from '@/components/ui/media-upload-overlay'
import { Select } from '@/components/ui/select'
import { PageSpinner } from '@/components/ui/spinner'
import { useToast } from '@/components/ui/toast'
import {
  getDojahVerificationStatus,
  getOwnProfile,
  startDojahVerification,
  uploadIdentityDocument,
} from '@/lib/api/profiles'
import type { VerificationDocumentType, VerificationStatus } from '@/lib/api/types'

const STATUS_COPY: Record<VerificationStatus, { label: string; className: string; icon: typeof ShieldCheck }> = {
  unverified: { label: 'Not started', className: 'bg-ink-100 text-ink-600', icon: ShieldAlert },
  pending: { label: 'Under review', className: 'bg-warning/10 text-warning', icon: Clock },
  verified: { label: 'Verified', className: 'bg-success/10 text-success', icon: ShieldCheck },
  rejected: { label: 'Rejected — resubmit', className: 'bg-danger/10 text-danger', icon: ShieldAlert },
}

function StatusBadge({ status }: { status: VerificationStatus }) {
  const { label, className, icon: Icon } = STATUS_COPY[status]
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${className}`}>
      <Icon className="size-3.5" aria-hidden="true" /> {label}
    </span>
  )
}

const DOCUMENT_LABELS: Record<VerificationDocumentType, string> = {
  NIN: 'National Identification Number (NIN) slip',
  BVN: 'Bank Verification Number (BVN) slip',
  'voters-card': "Voter's card",
}

export function VerificationPage() {
  const { showToast } = useToast()
  const queryClient = useQueryClient()
  const { data: profile, isLoading } = useQuery({ queryKey: ['own-profile'], queryFn: getOwnProfile })
  const { data: dojahStatus } = useQuery({
    queryKey: ['dojah-verification-status'],
    queryFn: getDojahVerificationStatus,
    refetchInterval: (query) => {
      const status = query.state.data?.verification?.status
      return status === 'starting' || status === 'ongoing' || status === 'pending' ? 15_000 : false
    },
  })

  const [documentType, setDocumentType] = useState<VerificationDocumentType>('NIN')
  const [uploading, setUploading] = useState(false)
  const [documentPreview, setDocumentPreview] = useState<string | null>(null)
  const [documentUploadFailed, setDocumentUploadFailed] = useState(false)
  const localDocumentUrls = useRef(new Set<string>())
  const [startingDojah, setStartingDojah] = useState(false)
  const [dojahConsent, setDojahConsent] = useState(false)

  useEffect(() => () => {
    localDocumentUrls.current.forEach((url) => URL.revokeObjectURL(url))
    localDocumentUrls.current.clear()
  }, [])

  useEffect(() => {
    if (profile?.documentType) setDocumentType(profile.documentType)
  }, [profile?.documentType])

  useEffect(() => {
    const verification = dojahStatus?.verification
    if (verification && ['starting', 'ongoing', 'pending'].includes(verification.status)) {
      setDocumentType(verification.documentType)
    }
  }, [dojahStatus?.verification?.status, dojahStatus?.verification?.documentType])

  useEffect(() => {
    const status = dojahStatus?.verification?.status
    if (status === 'pending' || status === 'verified' || status === 'rejected' || status === 'failed') {
      void queryClient.invalidateQueries({ queryKey: ['own-profile'] })
    }
  }, [dojahStatus?.verification?.status, queryClient])

  async function handleDocumentUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    if (documentPreview) {
      URL.revokeObjectURL(documentPreview)
      localDocumentUrls.current.delete(documentPreview)
    }
    const previewUrl = URL.createObjectURL(file)
    localDocumentUrls.current.add(previewUrl)
    setDocumentPreview(previewUrl)
    setDocumentUploadFailed(false)
    setUploading(true)
    try {
      await uploadIdentityDocument(file, documentType)
      setDocumentPreview(null)
      URL.revokeObjectURL(previewUrl)
      localDocumentUrls.current.delete(previewUrl)
      await queryClient.invalidateQueries({ queryKey: ['own-profile'] })
      await queryClient.invalidateQueries({ queryKey: ['dojah-verification-status'] })
      showToast({
        title: 'Document submitted',
        description: 'Our safety team typically reviews documents within 24 hours.',
        variant: 'success',
      })
    } catch (error) {
      setDocumentUploadFailed(true)
      showToast({
        title: 'Could not submit document',
        description: error instanceof Error ? error.message : 'Check your connection and try again.',
        variant: 'error',
      })
    } finally {
      setUploading(false)
      event.target.value = ''
    }
  }

  async function handleDojahStart() {
    if (!dojahConsent || (documentType !== 'NIN' && documentType !== 'BVN')) return
    setStartingDojah(true)
    try {
      const result = await startDojahVerification(documentType)
      window.location.assign(result.verificationUrl)
    } catch (error) {
      showToast({
        title: 'Could not start verification',
        description: error instanceof Error ? error.message : 'Check your connection and try again.',
        variant: 'error',
      })
      setStartingDojah(false)
    }
  }

  if (isLoading || !profile) return <PageSpinner label="Loading verification status" />
  const activeDojah = dojahStatus?.verification
  const dojahInProgress = Boolean(
    activeDojah && ['starting', 'ongoing', 'pending'].includes(activeDojah.status),
  )
  const dojahStatusCopy: Record<string, string> = {
    starting: 'Setting up your secure verification session.',
    ongoing: 'Your verification is in progress. Return here if you leave the secure Dojah page.',
    pending: 'Dojah is reviewing your submitted identity details.',
    verified: 'Your identity was verified by Dojah.',
    rejected: 'Dojah could not verify your identity. You can use the manual document review below.',
    failed: 'The Dojah verification session failed. You can try again or use manual review below.',
    abandoned: 'The Dojah session was not completed. Start a new session or use manual review below.',
  }

  return (
    <div className="mx-auto max-w-xl px-4 py-10">
      <h1 className="text-2xl font-bold text-ink-900">Verification</h1>
      <p className="mt-1 text-sm text-ink-500">
        Verification keeps Flingra safe by confirming members are who they say they are.
      </p>

      <Card className="mt-6">
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-50 text-primary-600">
            <BadgeCheck className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-bold text-ink-900">Government ID verification</h2>
            <p className="text-sm text-ink-500">Required for all accounts. Messaging, livestreaming, and payments unlock after approval.</p>
          </div>
          <StatusBadge status={profile.documentVerification ?? 'unverified'} />
        </div>

        <div className="mt-5 flex flex-col gap-4">
          <Select
            id="documentType"
            value={documentType}
            disabled={dojahInProgress}
            onChange={(event) => {
              setDocumentType(event.target.value as VerificationDocumentType)
              setDojahConsent(false)
            }}
          >
            <option value="NIN">NIN</option>
            <option value="BVN">BVN</option>
            <option value="voters-card">Voter's card</option>
          </Select>
          <p className="text-xs text-ink-400">
            Upload a clear photo of your {DOCUMENT_LABELS[documentType].toLowerCase()}. We
            only use this to confirm your identity and age — it's never shown on your profile.
          </p>
          {dojahStatus?.configured && (documentType === 'NIN' || documentType === 'BVN') && (
            <div className="rounded-xl border border-primary-100 bg-primary-50/50 p-4">
              <h3 className="font-semibold text-ink-900">Verify securely with Dojah</h3>
              <p className="mt-1 text-sm text-ink-600">
                Dojah will collect and check your {documentType} and selfie. Flingra also stores any ID and selfie
                images Dojah returns in private storage for verification; they are not profile media. Dojah&apos;s
                own handling and retention are governed by its privacy terms.
              </p>
              {activeDojah && (
                <p className="mt-3 text-sm text-ink-700" role="status">
                  {dojahStatusCopy[activeDojah.status] ?? 'Verification status is being updated.'}
                </p>
              )}
              {dojahInProgress && activeDojah ? (
                activeDojah.verificationUrl ? (
                  <a
                    className="mt-3 inline-flex items-center gap-2 rounded-full bg-primary-600 px-4 py-2 text-sm font-semibold text-white hover:bg-primary-700"
                    href={activeDojah.verificationUrl}
                  >
                    Continue verification <ExternalLink className="size-4" aria-hidden="true" />
                  </a>
                ) : null
              ) : (
                <>
                  <label className="mt-3 flex items-start gap-2 text-sm text-ink-700">
                    <input
                      type="checkbox"
                      checked={dojahConsent}
                      onChange={(event) => setDojahConsent(event.target.checked)}
                      className="mt-1"
                    />
                    <span>
                      I agree to share my identity details and selfie with Dojah to verify my {documentType}.
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleDojahStart()}
                    disabled={!dojahConsent || startingDojah}
                    className="mt-3 rounded-full bg-primary-600 px-4 py-2 text-sm font-semibold text-white hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {startingDojah ? 'Starting secure verification…' : 'Continue with Dojah'}
                  </button>
                </>
              )}
            </div>
          )}
          {dojahStatus?.configured && documentType === 'voters-card' && (
            <p className="rounded-lg bg-ink-50 p-3 text-sm text-ink-600">
              Dojah verification is available for NIN and BVN. Use manual review for a voter&apos;s card.
            </p>
          )}
          {documentPreview && (
            <MediaUploadOverlay
              state={uploading ? 'uploading' : documentUploadFailed ? 'failed' : null}
              label="identity document"
              className="mt-3 overflow-hidden rounded-xl border border-ink-100"
            >
              <img src={documentPreview} alt="Selected identity document" className="max-h-64 w-full object-contain" />
            </MediaUploadOverlay>
          )}
          <label className="flex cursor-pointer items-center justify-center gap-2 rounded-full border-2 border-dashed border-ink-200 px-4 py-6 text-sm font-semibold text-ink-500 hover:border-ink-300">
            <FileText className="size-4" aria-hidden="true" />
            {profile.documentVerification && profile.documentVerification !== 'unverified' ? 'Resubmit document' : 'Upload document'}
            <input type="file" accept="image/*" className="sr-only" onChange={handleDocumentUpload} disabled={uploading} />
          </label>
        </div>
      </Card>
    </div>
  )
}
