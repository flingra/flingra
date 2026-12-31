import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate } from 'react-router-dom'
import { BadgeCheck, Clock3, FileText, ShieldAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { getOwnProfile } from '@/lib/api/profiles'
import { IDENTITY_VERIFICATION_REQUIRED_EVENT } from '@/lib/api/client'
import type { VerificationStatus } from '@/lib/api/types'

const VERIFICATION_COUNTDOWN_SECONDS = 120
const PREPARATION_DURATION_SECONDS = 20
const PREPARATION_MESSAGES = [
  'Submission received.',
  'Preparing your verification status check.',
  'Your 120-second status check is about to begin.',
]

const STATUS_CONTENT: Record<VerificationStatus, { title: string; description: string; icon: typeof ShieldAlert }> = {
  unverified: {
    title: 'Verify your identity to continue',
    description: 'Your identity document has not been submitted yet.',
    icon: FileText,
  },
  pending: {
    title: 'Your verification is under review',
    description: 'You can use this feature once our safety team approves your document. No further action is needed while it is being reviewed.',
    icon: Clock3,
  },
  verified: {
    title: 'Refresh your verification status',
    description: 'Your profile appears verified, but this request was blocked. Refresh the page and try again. Contact support if it continues.',
    icon: BadgeCheck,
  },
  rejected: {
    title: 'Please resubmit your identity document',
    description: 'Your last submission was not approved. Upload a clear, readable image of an accepted identity document.',
    icon: ShieldAlert,
  },
}

export function IdentityVerificationPrompt() {
  const [open, setOpen] = useState(false)
  const [preparingSubmission, setPreparingSubmission] = useState(false)
  const [preparationMessageIndex, setPreparationMessageIndex] = useState(0)
  const [countdownStarted, setCountdownStarted] = useState(false)
  const [secondsRemaining, setSecondsRemaining] = useState(VERIFICATION_COUNTDOWN_SECONDS)
  const lockedPath = useRef<string | null>(null)
  const submissionReceivedAt = useRef<number | null>(null)
  const countdownDeadline = useRef<number | null>(null)
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const isVerificationPage = pathname === '/settings/verification'
  const shouldCheckStatus = open || (isVerificationPage && lockedPath.current !== null)
  const { data: profile, isError, isLoading } = useQuery({
    queryKey: ['own-profile'],
    queryFn: getOwnProfile,
    enabled: shouldCheckStatus,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchInterval: shouldCheckStatus ? 3_000 : false,
  })
  const verified = profile?.documentVerification === 'verified'

  useEffect(() => {
    const showPrompt = () => {
      if (!lockedPath.current) {
        lockedPath.current = pathname
      }
      setOpen(true)
    }
    window.addEventListener(IDENTITY_VERIFICATION_REQUIRED_EVENT, showPrompt)
    return () => window.removeEventListener(IDENTITY_VERIFICATION_REQUIRED_EVENT, showPrompt)
  }, [pathname])

  useEffect(() => {
    if (!lockedPath.current || verified) return
    if (isVerificationPage) {
      setOpen(profile?.documentVerification === 'pending' && (preparingSubmission || countdownStarted))
      return
    }
    const pathToKeep = lockedPath.current
    if (pathname !== pathToKeep) {
      navigate(pathToKeep, { replace: true })
      return
    }
    setOpen(true)
  }, [
    pathname,
    isVerificationPage,
    navigate,
    verified,
    profile?.documentVerification,
    preparingSubmission,
    countdownStarted,
  ])

  useEffect(() => {
    if (!verified) return
    setOpen(false)
    lockedPath.current = null
    submissionReceivedAt.current = null
    countdownDeadline.current = null
    setPreparingSubmission(false)
    setCountdownStarted(false)
  }, [verified])

  useEffect(() => {
    if (!lockedPath.current) return
    if (profile?.documentVerification === 'pending') {
      if (submissionReceivedAt.current === null && countdownDeadline.current === null) {
        submissionReceivedAt.current = Date.now()
        setPreparationMessageIndex(0)
        setPreparingSubmission(true)
      }
      return
    }
    submissionReceivedAt.current = null
    countdownDeadline.current = null
    setPreparingSubmission(false)
    setCountdownStarted(false)
  }, [profile?.documentVerification, open, isVerificationPage])

  useEffect(() => {
    const receivedAt = submissionReceivedAt.current
    if (!open || verified || !preparingSubmission || receivedAt === null) return

    const updatePreparation = () => {
      const elapsedSeconds = (Date.now() - receivedAt) / 1_000
      if (elapsedSeconds >= PREPARATION_DURATION_SECONDS) {
        countdownDeadline.current = receivedAt + PREPARATION_DURATION_SECONDS * 1_000
        setSecondsRemaining(VERIFICATION_COUNTDOWN_SECONDS)
        setPreparingSubmission(false)
        setCountdownStarted(true)
        return
      }
      setPreparationMessageIndex(
        Math.min(
          PREPARATION_MESSAGES.length - 1,
          Math.floor(elapsedSeconds / (PREPARATION_DURATION_SECONDS / PREPARATION_MESSAGES.length)),
        ),
      )
    }

    updatePreparation()
    const interval = window.setInterval(updatePreparation, 500)
    return () => window.clearInterval(interval)
  }, [open, verified, preparingSubmission])

  useEffect(() => {
    const deadline = countdownDeadline.current
    if (!open || verified || !countdownStarted || deadline === null) return

    const updateCountdown = () => {
      setSecondsRemaining(Math.max(0, Math.ceil((deadline - Date.now()) / 1_000)))
    }
    updateCountdown()
    const interval = window.setInterval(updateCountdown, 1_000)
    return () => window.clearInterval(interval)
  }, [open, verified, countdownStarted])

  const status = profile?.documentVerification ?? (isLoading || isError ? null : 'unverified')
  const content = status ? STATUS_CONTENT[status] : null
  const StatusIcon = content?.icon ?? ShieldAlert

  return (
    <Dialog
      open={open && !verified}
      title="Identity verification required"
      description="This feature is available after your identity has been approved."
      dismissible={false}
      blurBackdrop
    >
      <div className="flex items-start gap-3 rounded-2xl bg-primary-50 p-4">
        <StatusIcon className="mt-0.5 size-5 shrink-0 text-primary-700" aria-hidden="true" />
        <div>
          <h3 className="font-semibold text-ink-900">
            {content?.title ?? (isLoading ? 'Checking your verification status' : 'Verification status unavailable')}
          </h3>
          <p className="mt-1 text-sm text-ink-600">
            {content?.description ?? 'We could not load your status. Open Verification to check it.'}
          </p>
        </div>
      </div>

      <div className="mt-4 flex items-center gap-3 rounded-2xl border border-ink-100 p-4" role="status" aria-live="polite">
        <Clock3 className="size-5 shrink-0 text-primary-700" aria-hidden="true" />
        <p className="text-sm text-ink-700">
          {preparingSubmission
            ? PREPARATION_MESSAGES[preparationMessageIndex]
            : !countdownStarted
            ? 'Please submit your identity document on the Verification page. The 120-second countdown starts after submission.'
            : secondsRemaining > 0
            ? <>Please hold on while we check your verification. Estimated time remaining: <strong>{secondsRemaining} {secondsRemaining === 1 ? 'second' : 'seconds'}</strong>.</>
            : 'Verification is taking longer than expected. Please keep this page open while we continue checking.'}
        </p>
      </div>

      {!isVerificationPage && (
        <Button
          className="mt-5 w-full"
          onClick={() => {
            setOpen(false)
            navigate('/settings/verification')
          }}
        >
          {status === 'pending' ? 'View verification status' : 'Go to verification'}
        </Button>
      )}
    </Dialog>
  )
}
