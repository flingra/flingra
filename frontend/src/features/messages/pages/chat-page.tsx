import { type ChangeEvent, type FormEvent, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, CalendarDays, Check, CheckCheck, CircleAlert, FileText, HeartHandshake, HeartPulse, Loader2, LockKeyhole, MapPin, Paperclip, Send, Siren } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { ProfileAvatarLink } from '@/components/ui/profile-avatar-link'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PageSpinner } from '@/components/ui/spinner'
import { ErrorState } from '@/components/ui/state-message'
import { useToast } from '@/components/ui/toast'
import { listMessages, listThreads, proposePaymentInChat, sendMessage, uploadChatAttachment } from '@/lib/api/chat'
import { getOwnProfile, getProfile } from '@/lib/api/profiles'
import {
  acceptMeetupPayment,
  acceptMeetupSchedule,
  cancelMeetupSchedule,
  cancelMeetupPayment,
  declineMeetupPayment,
  listMeetupPayments,
  proposeMeetupSchedule,
} from '@/lib/api/wallet'
import { getCurrentLocationLink, listEmergencyContacts, notifyMeetupArrival } from '@/lib/api/safety'
import { useSessionStore } from '@/lib/stores/session-store'
import { ApiError, type DirectMessage, type MeetupPayment } from '@/lib/api/types'
import { cn, formatNaira } from '@/lib/utils'
import { useRealtimeFallbackRefetchInterval } from '@/lib/api/realtime'
import { Textarea } from '@/components/ui/textarea'

function defaultMeetupDateTime() {
  const date = new Date(Date.now() + 24 * 60 * 60 * 1000)
  date.setMinutes(0, 0, 0)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

type LocalMessageStatus = 'pending' | 'failed'
type ChatMessage = DirectMessage & { localStatus?: LocalMessageStatus }

function formatMessageTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

export function ChatPage() {
  const { threadId = '' } = useParams()
  const navigate = useNavigate()
  const { showToast } = useToast()
  const queryClient = useQueryClient()
  const accountId = useSessionStore((state) => state.session?.accountId)
  const [text, setText] = useState('')
  const [optimisticMessages, setOptimisticMessages] = useState<ChatMessage[]>([])
  const [paymentDialogOpen, setPaymentDialogOpen] = useState(false)
  const [paymentAmount, setPaymentAmount] = useState('')
  const [proposingPayment, setProposingPayment] = useState(false)
  const [healthDialogOpen, setHealthDialogOpen] = useState(false)
  const [hivStatus, setHivStatus] = useState('')
  const [stiScreening, setStiScreening] = useState('')
  const [saferSexPreference, setSaferSexPreference] = useState('')
  const [healthNotes, setHealthNotes] = useState('')
  const [healthShareConsent, setHealthShareConsent] = useState(false)
  const [sharingHealthInfo, setSharingHealthInfo] = useState(false)
  const [scheduleFormPaymentId, setScheduleFormPaymentId] = useState<string | null>(null)
  const [scheduleDateTime, setScheduleDateTime] = useState(defaultMeetupDateTime)
  const [scheduleVenue, setScheduleVenue] = useState('')
  const [publicVenueConfirmed, setPublicVenueConfirmed] = useState(false)
  const [savingSchedule, setSavingSchedule] = useState(false)
  const [acceptingScheduleId, setAcceptingScheduleId] = useState<string | null>(null)
  const acceptingScheduleRef = useRef(false)
  const [cancellingScheduleId, setCancellingScheduleId] = useState<string | null>(null)
  const [checkingInPaymentId, setCheckingInPaymentId] = useState<string | null>(null)
  const [checkedInPaymentIds, setCheckedInPaymentIds] = useState<Set<string>>(() => new Set())
  const [responding, setResponding] = useState<{
    id: string
    action: 'accept' | 'decline' | 'cancel'
  } | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const localAttachmentUrls = useRef(new Set<string>())
  const realtimePollingInterval = useRealtimeFallbackRefetchInterval(60_000)

  const { data: threads, isLoading: threadsLoading } = useQuery({ queryKey: ['chat-threads'], queryFn: listThreads })
  const thread = threads?.find((item) => item.id === threadId)

  const { data: ownProfile } = useQuery({ queryKey: ['own-profile'], queryFn: getOwnProfile, retry: false })
  const { data: otherProfile } = useQuery({
    queryKey: ['profile', thread?.otherId],
    queryFn: () => getProfile(thread!.otherId),
    enabled: !!thread,
  })
  const canProposePayment = ownProfile?.identity === 'man' && otherProfile?.identity === 'woman'

  const { data: messages = [] } = useQuery({
    queryKey: ['chat-messages', threadId],
    queryFn: () => listMessages(threadId),
    enabled: !!thread,
    refetchInterval: realtimePollingInterval,
    refetchIntervalInBackground: false,
  })
  const { data: meetupPayments = [] } = useQuery({
    queryKey: ['meetup-payments'],
    queryFn: listMeetupPayments,
  })
  const hasConfirmedMeetup = meetupPayments.some(
    (payment) => payment.status === 'held' && payment.schedule?.status === 'confirmed',
  )
  const emergencyContactsQuery = useQuery({
    queryKey: ['emergency-contacts'],
    queryFn: listEmergencyContacts,
    enabled: ownProfile?.gender === 'woman' && hasConfirmedMeetup,
  })
  const emergencyContacts = emergencyContactsQuery.data ?? []
  const visibleMessages: ChatMessage[] = [
    ...messages,
    ...optimisticMessages.filter((pending) => (
      pending.threadId === threadId && !messages.some((message) => message.id === pending.id)
    )),
  ].sort((first, second) => first.createdAt.localeCompare(second.createdAt))

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' })
  }, [visibleMessages.length])

  useEffect(() => () => {
    localAttachmentUrls.current.forEach((url) => URL.revokeObjectURL(url))
    localAttachmentUrls.current.clear()
  }, [])

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ['chat-messages', threadId] })
    await queryClient.invalidateQueries({ queryKey: ['chat-threads'] })
  }

  async function refreshPayments() {
    await queryClient.invalidateQueries({ queryKey: ['meetup-payments'] })
    await queryClient.invalidateQueries({ queryKey: ['wallet-balance'] })
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const messageText = text.trim()
    if (!messageText || !thread) return
    const id = `local-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const optimisticMessage: ChatMessage = {
      id,
      threadId,
      authorId: accountId ?? '',
      text: messageText,
      createdAt: new Date().toISOString(),
      localStatus: 'pending',
    }
    setOptimisticMessages((current) => [...current, optimisticMessage])
    setText('')
    try {
      const sentMessage = await sendMessage(threadId, messageText)
      setOptimisticMessages((current) => current.map((message) => (
        message.id === id ? { ...sentMessage } : message
      )))
      void refresh()
    } catch (error) {
      setOptimisticMessages((current) => current.map((message) => (
        message.id === id ? { ...message, localStatus: 'failed' } : message
      )))
      showToast({
        title: "Couldn't send message",
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    }
  }

  async function handleAttachment(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file || !thread) return
    const messageText = text.trim()
    const id = `local-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const previewUrl = URL.createObjectURL(file)
    localAttachmentUrls.current.add(previewUrl)
    const attachmentType = file.type.startsWith('image/')
      ? 'image'
      : file.type.startsWith('video/')
        ? 'video'
        : 'file'
    const optimisticMessage: ChatMessage = {
      id,
      threadId,
      authorId: accountId ?? '',
      text: messageText,
      attachment: { url: previewUrl, type: attachmentType, name: file.name },
      createdAt: new Date().toISOString(),
      localStatus: 'pending',
    }
    setOptimisticMessages((current) => [...current, optimisticMessage])
    setText('')
    event.target.value = ''
    try {
      const attachment = await uploadChatAttachment(file)
      const sentMessage = await sendMessage(threadId, messageText, attachment)
      setOptimisticMessages((current) => current.map((message) => (
        message.id === id ? { ...sentMessage } : message
      )))
      URL.revokeObjectURL(previewUrl)
      localAttachmentUrls.current.delete(previewUrl)
      void refresh()
    } catch (error) {
      setOptimisticMessages((current) => current.map((message) => (
        message.id === id ? { ...message, localStatus: 'failed' } : message
      )))
      showToast({
        title: "Couldn't send attachment",
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    }
  }

  async function handleProposePayment() {
    if (!thread) return
    setProposingPayment(true)
    try {
      await proposePaymentInChat(threadId, thread.otherId, thread.otherName, Number(paymentAmount))
      setPaymentDialogOpen(false)
      setPaymentAmount('')
      await refresh()
      await refreshPayments()
      showToast({ title: 'Proposal sent', description: `Waiting for ${thread.otherName} to respond.`, variant: 'success' })

    } catch (error) {
      showToast({
        title: 'Could not send proposal',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setProposingPayment(false)
    }
  }

  function closeHealthDialog() {
    setHealthDialogOpen(false)
    setHivStatus('')
    setStiScreening('')
    setSaferSexPreference('')
    setHealthNotes('')
    setHealthShareConsent(false)
  }

  async function handleShareHealthInfo() {
    if (!healthShareConsent) return
    const answers = [
      hivStatus && `HIV status (self-reported): ${hivStatus}`,
      stiScreening && `Most recent STI screening: ${stiScreening}`,
      saferSexPreference && `Safer-sex preference: ${saferSexPreference}`,
      healthNotes.trim() && `Health considerations: ${healthNotes.trim()}`,
    ].filter((answer): answer is string => Boolean(answer))
    if (!answers.length) return

    setSharingHealthInfo(true)
    try {
      await sendMessage(threadId, `Health and boundaries I chose to share:\n${answers.join('\n')}`)
      await refresh()
      closeHealthDialog()
      showToast({ title: 'Health details shared in this chat', variant: 'success' })
    } catch (error) {
      showToast({
        title: 'Could not share health details',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setSharingHealthInfo(false)
    }
  }

  async function handleProposeSchedule(paymentId: string) {
    const date = new Date(scheduleDateTime)
    if (Number.isNaN(date.getTime()) || date.getTime() <= Date.now()) {
      showToast({ title: 'Choose a future date and time', variant: 'error' })
      return
    }
    if (!scheduleVenue.trim()) {
      showToast({ title: 'Add a public meeting place', variant: 'error' })
      return
    }

    setSavingSchedule(true)
    try {
      await proposeMeetupSchedule(paymentId, date.toISOString(), scheduleVenue.trim(), publicVenueConfirmed)
      setScheduleFormPaymentId(null)
      setScheduleVenue('')
      setPublicVenueConfirmed(false)
      await refreshPayments()
      showToast({ title: 'Time and place proposed', description: 'The other person must agree before it is confirmed.', variant: 'success' })
    } catch (error) {
      showToast({
        title: 'Could not propose a meetup time',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setSavingSchedule(false)
    }
  }

  async function handleAcceptSchedule(paymentId: string, scheduleId: string) {
    if (acceptingScheduleRef.current) return
    acceptingScheduleRef.current = true
    setAcceptingScheduleId(scheduleId)
    try {
      const acceptedPayment = await acceptMeetupSchedule(paymentId, scheduleId)
      queryClient.setQueryData<MeetupPayment[]>(['meetup-payments'], (current) =>
        current?.map((payment) => payment.id === acceptedPayment.id ? acceptedPayment : payment),
      )
      showToast({ title: 'Meetup time confirmed', variant: 'success' })
    } catch (error) {
      showToast({
        title: 'Could not confirm this time',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      acceptingScheduleRef.current = false
      setAcceptingScheduleId(null)
    }
  }

  async function handleCancelSchedule(paymentId: string, scheduleId: string) {
    setCancellingScheduleId(scheduleId)
    try {
      await cancelMeetupSchedule(paymentId, scheduleId)
      await refreshPayments()
      showToast({ title: 'Meetup time cancelled', description: 'You can propose another public time and place.', variant: 'info' })
    } catch (error) {
      showToast({
        title: 'Could not cancel this time',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setCancellingScheduleId(null)
    }
  }

  async function handleMeetupCheckIn(payment: (typeof meetupPayments)[number]) {
    if (!payment.schedule || payment.schedule.status !== 'confirmed') return
    setCheckingInPaymentId(payment.id)
    try {
      const locationLink = await getCurrentLocationLink()
      const checkIn = await notifyMeetupArrival(payment.id, locationLink ?? undefined)
      setCheckedInPaymentIds((current) => new Set(current).add(payment.id))
      showToast({
        title: checkIn.status === 'partially_sent'
          ? 'Some emergency contacts were notified'
          : 'Emergency contacts notified',
        description: checkIn.status === 'partially_sent'
          ? 'Some deliveries failed. This check-in will not be sent again to avoid duplicate alerts.'
          : locationLink
            ? 'The agreed venue and your current location were shared.'
            : 'The agreed venue was shared. Your current location was unavailable.',
        variant: checkIn.status === 'partially_sent' ? 'info' : 'success',
      })
    } catch (error) {
      showToast({
        title: 'Could not notify emergency contacts',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setCheckingInPaymentId(null)
    }
  }

  async function handleAccept(paymentId: string) {
    setResponding({ id: paymentId, action: 'accept' })
    try {
      await acceptMeetupPayment(paymentId)
      await refreshPayments()
      showToast({ title: 'Proposal accepted', description: "It's now held until the meetup is confirmed.", variant: 'success' })
    } catch (error) {
      showToast({
        title: 'Could not accept proposal',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setResponding(null)
    }
  }

  async function handleDecline(paymentId: string) {
    setResponding({ id: paymentId, action: 'decline' })
    try {
      await declineMeetupPayment(paymentId)
      await refreshPayments()
      showToast({ title: 'Proposal declined', variant: 'info' })
    } finally {
      setResponding(null)
    }
  }

  async function handleCancelProposal(paymentId: string) {
    setResponding({ id: paymentId, action: 'cancel' })
    try {
      await cancelMeetupPayment(paymentId)
      await refreshPayments()
      showToast({ title: 'Proposal cancelled', description: 'The reserved funds were returned to your wallet.', variant: 'info' })
    } catch (error) {
      showToast({
        title: 'Could not cancel proposal',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setResponding(null)
    }
  }

  if (threadsLoading) return <PageSpinner label="Loading chat" />
  if (!thread) {
    return (
      <div className="mx-auto flex h-full max-w-lg items-center px-4 py-12">
        <ErrorState title="Conversation unavailable" description="This chat may have ended or doesn't exist." />
      </div>
    )
  }

  return (
    <div className="mx-auto flex h-full w-full max-w-[1440px] flex-col overflow-hidden bg-white md:px-4 md:py-4">
      <div className="flex min-h-0 flex-1 overflow-hidden md:rounded-[2rem] md:border md:border-ink-100 md:shadow-soft">
        <aside className="hidden w-80 shrink-0 flex-col border-r border-ink-100 bg-white lg:flex lg:w-[360px]">
          <div className="border-b border-ink-100 px-5 py-5">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-600">Your space</p>
            <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-ink-900">Messages</h1>
            <p className="mt-1 text-sm text-ink-500">Pick up where you left off.</p>
          </div>
          <nav aria-label="Your conversations" className="min-h-0 flex-1 overflow-y-auto p-2">
            {threads?.map((item) => {
              const selected = item.id === thread.id
              return (
                <div
                  key={item.id}
                  className={cn(
                    'mb-1 flex items-center gap-3 rounded-2xl px-3 py-3 transition-colors',
                    selected ? 'bg-primary-50' : 'hover:bg-ink-50',
                  )}
                >
                  <ProfileAvatarLink id={item.otherId} name={item.otherName}>
                    <Avatar name={item.otherName} src={item.otherPhoto} size="md" />
                  </ProfileAvatarLink>
                  <Link
                    to={`/messages/${encodeURIComponent(item.id)}`}
                    aria-current={selected ? 'page' : undefined}
                    className="min-w-0 flex-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2"
                  >
                    <span className="block truncate text-sm font-bold text-ink-900">{item.otherName}</span>
                    <span className="mt-0.5 block truncate text-xs text-ink-500">
                      {item.lastMessage || 'Conversation started'}
                    </span>
                  </Link>
                </div>
              )
            })}
            {!threads?.length && (
              <p className="px-3 py-6 text-center text-sm text-ink-500">Your conversations will appear here.</p>
            )}
          </nav>
          <div className="border-t border-ink-100 p-4">
            <div className="flex gap-2 rounded-2xl bg-ink-50 p-3">
              <LockKeyhole className="mt-0.5 size-4 shrink-0 text-ink-400" aria-hidden="true" />
              <p className="text-xs leading-5 text-ink-500">Share at your own pace. Your comfort comes first.</p>
            </div>
          </div>
        </aside>

        <section className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-[4.5rem] shrink-0 items-center gap-3 border-b border-ink-100 bg-white px-3 sm:px-5 lg:px-7">
            <button
              type="button"
              onClick={() => navigate('/messages')}
              aria-label="Back to messages"
              className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-600 transition-colors hover:bg-ink-100"
            >
              <ArrowLeft className="size-5" aria-hidden="true" />
            </button>
            <ProfileAvatarLink id={thread.otherId} name={thread.otherName}>
              <Avatar name={thread.otherName} src={thread.otherPhoto} size="md" />
            </ProfileAvatarLink>
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-sm font-bold text-ink-900 sm:text-base">{thread.otherName}</h2>
              <p className="mt-0.5 flex items-center gap-1.5 text-xs text-ink-500">
                <LockKeyhole className="size-3" aria-hidden="true" />
                Private conversation
              </p>
            </div>
          </header>

          <div
            ref={listRef}
            role="log"
            aria-label={`Conversation with ${thread.otherName}`}
            aria-live="polite"
            className="min-h-0 flex-1 overflow-y-auto bg-ink-50/60 px-3 py-5 sm:px-6 sm:py-7 lg:px-8"
          >
            <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-3">
        {visibleMessages.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 py-8 text-center">
            <ProfileAvatarLink id={thread.otherId} name={thread.otherName}>
              <Avatar name={thread.otherName} src={thread.otherPhoto} size="lg" />
            </ProfileAvatarLink>
            <div>
              <p className="font-bold text-ink-900">You’re at the start of something.</p>
              <p className="mt-1 text-sm text-ink-500">Say hi to {thread.otherName} and get the conversation going.</p>
            </div>
          </div>
        ) : (
          visibleMessages.map((message) => {
            const fromOther = message.authorId === thread.otherId
            const payment = message.paymentId ? meetupPayments.find((item) => item.id === message.paymentId) : undefined
            const isRespondingToPayment = payment && responding?.id === payment.id

            if (payment) {
              const canRespond = payment.status === 'proposed' && payment.toId === accountId
              const canCancel = payment.status === 'proposed' && payment.fromId === accountId
              return (
                <div key={message.id} className={cn('flex w-full flex-col gap-1', fromOther ? 'items-start' : 'items-end')}>
                  <div className="flex max-w-[94%] items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-3.5 shadow-sm sm:max-w-[80%]">
                    <HeartHandshake className="size-5 shrink-0 text-amber-600" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-ink-900">Meetup payment · {formatNaira(payment.amountNaira)}</p>
                      <p className="mt-0.5 text-xs font-medium capitalize text-amber-700">{payment.status}</p>
                      {payment.status === 'proposed' && (
                        <p className="mt-1 text-xs text-ink-500">Funds are reserved until you respond.</p>
                      )}
                      {payment.status === 'held' && (
                        <div className="mt-3 border-t border-amber-200 pt-3">
                          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-ink-900">
                            <CalendarDays className="size-4 text-amber-700" aria-hidden="true" />
                            Agree on a meetup
                          </h3>
                          {payment.schedule && (
                            <div className="mt-2 rounded-xl bg-white/80 p-3 text-sm text-ink-700">
                              <p className="font-semibold">
                                {new Date(payment.schedule.scheduledAt).toLocaleString()}
                              </p>
                              <p className="mt-1 flex items-start gap-1.5">
                                <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                                <span>{payment.schedule.venue}</span>
                              </p>
                              {payment.schedule.status === 'proposed' && payment.schedule.proposedById !== accountId ? (
                                <Button
                                  size="sm"
                                  className="mt-3"
                                  loading={acceptingScheduleId === payment.schedule.id}
                                  disabled={acceptingScheduleId !== null || savingSchedule}
                                  onClick={() => handleAcceptSchedule(payment.id, payment.schedule!.id)}
                                >
                                  Agree to this time
                                </Button>
                              ) : payment.schedule.status === 'proposed' ? (
                                <p className="mt-2 text-xs text-amber-800">Waiting for the other person to agree.</p>
                              ) : (
                                <p className="mt-2 text-xs font-medium text-success">Both of you agreed to this meetup.</p>
                              )}
                              <Button
                                size="sm"
                                variant="outline"
                                className="mt-3"
                                loading={cancellingScheduleId === payment.schedule.id}
                                disabled={cancellingScheduleId !== null || acceptingScheduleId !== null || savingSchedule}
                                onClick={() => handleCancelSchedule(payment.id, payment.schedule!.id)}
                              >
                                Cancel this time
                              </Button>
                            </div>
                          )}
                          {scheduleFormPaymentId === payment.id ? (
                            <div className="mt-3 flex flex-col gap-3">
                              <Field id={`meetup-date-${payment.id}`} label="Date and time">
                                <Input
                                  id={`meetup-date-${payment.id}`}
                                  type="datetime-local"
                                  min={defaultMeetupDateTime()}
                                  value={scheduleDateTime}
                                  onChange={(event) => setScheduleDateTime(event.target.value)}
                                />
                              </Field>
                              <Field
                                id={`meetup-venue-${payment.id}`}
                                label="Public meeting place"
                                hint="Choose a busy, public place. Don't use a home address."
                              >
                                <Input
                                  id={`meetup-venue-${payment.id}`}
                                  value={scheduleVenue}
                                  maxLength={240}
                                  onChange={(event) => setScheduleVenue(event.target.value)}
                                  placeholder="e.g. A café in Victoria Island"
                                />
                              </Field>
                              <label className="flex items-start gap-2 text-xs leading-relaxed text-ink-600">
                                <input
                                  type="checkbox"
                                  checked={publicVenueConfirmed}
                                  onChange={(event) => setPublicVenueConfirmed(event.target.checked)}
                                  className="mt-0.5 size-4 shrink-0 accent-primary-600"
                                />
                                I confirm this is a public meeting place, not a private residence.
                              </label>
                              <div className="flex gap-2">
                                <Button
                                  size="sm"
                                  loading={savingSchedule}
                                  disabled={!scheduleVenue.trim() || !publicVenueConfirmed || acceptingScheduleId !== null}
                                  onClick={() => void handleProposeSchedule(payment.id)}
                                >
                                  Propose time
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={savingSchedule}
                                  onClick={() => {
                                    setScheduleFormPaymentId(null)
                                    setPublicVenueConfirmed(false)
                                  }}
                                >
                                  Cancel
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              className="mt-3"
                              disabled={savingSchedule || acceptingScheduleId !== null}
                              onClick={() => {
                                setScheduleDateTime(defaultMeetupDateTime())
                                setScheduleVenue('')
                                setPublicVenueConfirmed(false)
                                setScheduleFormPaymentId(payment.id)
                              }}
                            >
                              {payment.schedule?.status === 'confirmed' ? 'Suggest a different time' : 'Propose a date and time'}
                            </Button>
                          )}
                          {ownProfile?.gender === 'woman' && payment.schedule?.status === 'confirmed' && (
                            <div className="mt-3 rounded-xl border border-danger/15 bg-danger/5 p-3">
                              {checkedInPaymentIds.has(payment.id) ? (
                                <p role="status" className="text-sm font-semibold text-ink-800">
                                  Your emergency contacts were notified for this meetup.
                                </p>
                              ) : (
                                <>
                                  <p className="text-xs leading-relaxed text-ink-600">
                                    When you arrive, this sends {payment.fromName}’s profile name, the agreed venue,
                                    and—if you allow it—your one-time current location to your emergency contacts.
                                    Flingra will not share his live device location.
                                  </p>
                                  {emergencyContactsQuery.isPending ? (
                                    <p role="status" className="mt-2 text-xs text-ink-500">Checking your emergency contacts…</p>
                                  ) : emergencyContactsQuery.isError ? (
                                    <div className="mt-2 flex items-center justify-between gap-3">
                                      <p role="alert" className="text-xs text-danger">Could not load your emergency contacts.</p>
                                      <Button size="sm" variant="outline" onClick={() => void emergencyContactsQuery.refetch()}>
                                        Retry
                                      </Button>
                                    </div>
                                  ) : emergencyContacts.length === 0 ? (
                                    <Link
                                      to="/safety/emergency-contacts"
                                      className="mt-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-primary-700 hover:underline"
                                    >
                                      <Siren className="size-4" aria-hidden="true" />
                                      Add emergency contacts first
                                    </Link>
                                  ) : (
                                    <Button
                                      variant="destructive"
                                      size="sm"
                                      className="mt-3"
                                      loading={checkingInPaymentId === payment.id}
                                      disabled={checkingInPaymentId !== null}
                                      onClick={() => void handleMeetupCheckIn(payment)}
                                    >
                                      <Siren className="size-4" aria-hidden="true" />
                                      I’ve arrived — alert my contacts
                                    </Button>
                                  )}
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                      {canRespond && (
                        <div className="mt-2 flex gap-2">
                          <Button
                            size="sm"
                            loading={isRespondingToPayment && responding?.action === 'accept'}
                            disabled={isRespondingToPayment}
                            onClick={() => handleAccept(payment.id)}
                          >
                            Accept
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            loading={isRespondingToPayment && responding?.action === 'decline'}
                            disabled={isRespondingToPayment}
                            onClick={() => handleDecline(payment.id)}
                          >
                            Decline
                          </Button>
                        </div>
                      )}
                      {canCancel && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="mt-2"
                          loading={isRespondingToPayment && responding?.action === 'cancel'}
                          disabled={isRespondingToPayment}
                          onClick={() => handleCancelProposal(payment.id)}
                        >
                          Cancel proposal
                        </Button>
                      )}
                    </div>
                  </div>
                  <time className="px-1 text-[11px] text-ink-400" dateTime={message.createdAt}>
                    {formatMessageTime(message.createdAt)}
                  </time>
                </div>
              )
            }

            return (
              <div
                key={message.id}
                className={cn('flex w-full flex-col gap-1', fromOther ? 'items-start' : 'items-end')}
              >
                {message.attachment &&
                  (message.attachment.type === 'image' ? (
                    <div className="relative max-w-[88%] overflow-hidden rounded-2xl border border-ink-100 shadow-sm">
                      <img
                        src={message.attachment.url}
                        alt={message.attachment.name}
                        className="max-h-[min(60vh,28rem)] object-cover"
                      />
                      {message.localStatus === 'pending' && (
                        <div className="absolute inset-0 flex items-center justify-center bg-ink-900/25">
                          <Loader2 className="size-9 animate-spin text-white drop-shadow" aria-label="Sending image" />
                        </div>
                      )}
                      {message.localStatus === 'failed' && (
                        <div className="absolute inset-0 flex items-center justify-center bg-ink-900/35">
                          <CircleAlert className="size-9 text-white drop-shadow" aria-label="Image failed to send" />
                        </div>
                      )}
                    </div>
                  ) : message.attachment.type === 'video' ? (
                    <div className="relative max-w-[88%] overflow-hidden rounded-2xl border border-ink-100 shadow-sm">
                      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                      <video src={message.attachment.url} controls className="max-h-[min(60vh,28rem)]" />
                      {message.localStatus === 'pending' && (
                        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-ink-900/25">
                          <Loader2 className="size-9 animate-spin text-white drop-shadow" aria-label="Sending video" />
                        </div>
                      )}
                      {message.localStatus === 'failed' && (
                        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-ink-900/35">
                          <CircleAlert className="size-9 text-white drop-shadow" aria-label="Video failed to send" />
                        </div>
                      )}
                    </div>
                  ) : (
                    <a
                      href={message.attachment.url}
                      download={message.attachment.name}
                      className="relative flex max-w-[88%] items-center gap-2 rounded-2xl border border-ink-200 bg-white px-3.5 py-2.5 text-sm font-medium text-ink-700 shadow-sm hover:bg-ink-50"
                    >
                      <FileText className="size-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{message.attachment.name}</span>
                      {message.localStatus === 'pending' && (
                        <span className="absolute inset-0 flex items-center justify-center rounded-2xl bg-white/80">
                          <Loader2 className="size-6 animate-spin text-primary-600" aria-label="Sending document" />
                        </span>
                      )}
                      {message.localStatus === 'failed' && (
                        <span className="absolute inset-0 flex items-center justify-center rounded-2xl bg-white/80">
                          <CircleAlert className="size-6 text-danger" aria-label="Document failed to send" />
                        </span>
                      )}
                    </a>
                  ))}
                {message.text && (
                  <div
                    className={cn(
                      'max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-4 py-2.5 text-sm leading-6 shadow-sm sm:max-w-[75%]',
                      fromOther
                        ? 'rounded-bl-md border border-ink-100 bg-white text-ink-800'
                        : 'rounded-br-md bg-primary-500 text-white',
                    )}
                  >
                    {message.text}
                  </div>
                )}
                <time
                  className={cn('px-1 text-[11px] text-ink-400', !message.text && !message.attachment && 'sr-only')}
                  dateTime={message.createdAt}
                >
                  {formatMessageTime(message.createdAt)}
                </time>
                {!fromOther && (
                  <span
                    className={cn(
                      'flex items-center gap-1 px-1 text-[11px]',
                      message.localStatus === 'failed'
                        ? 'text-danger'
                        : message.readAt
                          ? 'text-primary-600'
                          : 'text-ink-400',
                    )}
                    aria-label={
                      message.localStatus === 'pending'
                        ? 'Sending'
                        : message.localStatus === 'failed'
                          ? 'Failed to send'
                          : message.readAt
                            ? 'Read'
                            : 'Sent'
                    }
                    title={
                      message.localStatus === 'pending'
                        ? 'Sending'
                        : message.localStatus === 'failed'
                          ? 'Failed to send'
                          : message.readAt
                            ? 'Read'
                            : 'Sent'
                    }
                  >
                    {message.localStatus === 'pending' ? (
                      <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                    ) : message.localStatus === 'failed' ? (
                      <CircleAlert className="size-3" aria-hidden="true" />
                    ) : message.readAt ? (
                      <CheckCheck className="size-3.5" aria-hidden="true" />
                    ) : (
                      <Check className="size-3.5" aria-hidden="true" />
                    )}
                  </span>
                )}
              </div>
            )
          })
        )}
            </div>
          </div>

          <div className="shrink-0 border-t border-ink-100 bg-white px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-5 lg:px-8">
            {canProposePayment ? (
              <div className="mx-auto mb-2 max-w-3xl">
                <div
                  id="meetup-payment-hint"
                  role="note"
                  className="relative ml-12 w-64 max-w-[calc(100vw-6rem)] rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm leading-5 text-ink-700 shadow-soft"
                >
                  Propose a meetup payment here. Accepted funds stay in Flingra until you both confirm; an admin releases them.
                  <span
                    className="absolute -bottom-1 left-4 size-2 rotate-45 border-b border-r border-amber-200 bg-amber-50"
                    aria-hidden="true"
                  />
                </div>
              </div>
            ) : ownProfile?.gender === 'woman' ? (
              <p className="mx-auto mb-2 flex max-w-3xl items-center justify-center gap-1.5 text-center text-sm leading-5 text-ink-600">
                <LockKeyhole className="size-4 shrink-0 text-primary-600" aria-hidden="true" />
                For your safety, keep meetup payments in Flingra. Off-app payments aren’t held in escrow or covered by in-app dispute review.
              </p>
            ) : (
              <p className="mx-auto mb-2 flex max-w-3xl items-center justify-center gap-1.5 text-center text-[11px] leading-4 text-ink-400">
                <LockKeyhole className="size-3 shrink-0" aria-hidden="true" />
                Keep it comfortable. Avoid sharing personal contact details.
              </p>
            )}
            <form onSubmit={handleSubmit} className="mx-auto flex max-w-3xl items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,video/*,.pdf"
            className="sr-only"
            onChange={handleAttachment}
          />
              <div className="flex min-h-12 min-w-0 flex-1 items-center gap-1 rounded-2xl border border-ink-100 bg-ink-50 p-1.5 transition focus-within:border-primary-300 focus-within:bg-white focus-within:ring-4 focus-within:ring-primary-100">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  aria-label="Attach a file"
                  className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-xl text-ink-500 transition-colors hover:bg-ink-100 hover:text-ink-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Paperclip className="size-4" aria-hidden="true" />
                </button>
                {canProposePayment && (
                  <button
                    type="button"
                    onClick={() => setPaymentDialogOpen(true)}
                    aria-label="Propose a meetup payment"
                    aria-describedby="meetup-payment-hint"
                    className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-xl text-amber-700 transition-colors hover:bg-amber-100"
                  >
                    <HeartHandshake className="size-4" aria-hidden="true" />
                  </button>
                )}
                {ownProfile?.gender === 'woman' && (
                  <button
                    type="button"
                    onClick={() => setHealthDialogOpen(true)}
                    aria-label="Share health and boundaries"
                    title="Share health and boundaries"
                    className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-xl text-primary-700 transition-colors hover:bg-primary-50"
                  >
                    <HeartPulse className="size-4" aria-hidden="true" />
                  </button>
                )}
                <input
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  placeholder="Write a message..."
                  aria-label="Write a message"
                  enterKeyHint="send"
                  className="h-10 min-w-0 flex-1 bg-transparent px-1 text-base text-ink-900 placeholder:text-ink-400 outline-none"
                />
                <button
                  type="submit"
                  disabled={!text.trim()}
                  aria-label="Send message"
                  className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-primary-500 text-white transition-colors hover:bg-primary-600 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Send className="size-4" aria-hidden="true" />
                </button>
              </div>
            </form>
          </div>
        </section>
      </div>

      <Dialog
        open={paymentDialogOpen}
        onClose={() => setPaymentDialogOpen(false)}
        title={`Propose a payment to ${thread.otherName}`}
        description="Funds are reserved from your wallet while she considers the proposal. If she declines, you cancel, or it expires in 7 days, they return to your wallet."
      >
        <div className="flex flex-col gap-4">
          <Field id="chat-payment-amount" label="Amount (₦)">
            <Input
              id="chat-payment-amount"
              type="number"
              min={100}
              value={paymentAmount}
              onChange={(event) => setPaymentAmount(event.target.value)}
            />
          </Field>
          <Button
            loading={proposingPayment}
            disabled={!paymentAmount || Number(paymentAmount) <= 0}
            onClick={handleProposePayment}
          >
            Send proposal
          </Button>
        </div>
      </Dialog>
      <Dialog
        open={healthDialogOpen}
        onClose={() => !sharingHealthInfo && closeHealthDialog()}
        title="Health & boundaries"
        description={`Choose what, if anything, you want to share with ${thread.otherName}. Nothing is sent unless you confirm below.`}
      >
        <div className="flex flex-col gap-4">
          <p className="rounded-xl bg-amber-50 p-3 text-xs leading-relaxed text-ink-700">
            These answers are optional and self-reported. Flingra does not verify them. Anything you send becomes a
            message in this chat and can be seen by {thread.otherName}; this is not medical advice.
          </p>
          <Field id="health-hiv-status" label="HIV status" optional>
            <select
              id="health-hiv-status"
              value={hivStatus}
              onChange={(event) => setHivStatus(event.target.value)}
              className="h-11 w-full rounded-xl border border-ink-200 bg-white px-3 text-sm text-ink-900"
            >
              <option value="">Don’t include this</option>
              <option value="Positive">Positive</option>
              <option value="Negative">Negative</option>
              <option value="Unknown">Unknown</option>
              <option value="Prefer not to say">Prefer not to say</option>
            </select>
          </Field>
          <Field id="health-sti-screening" label="Most recent STI screening" optional>
            <select
              id="health-sti-screening"
              value={stiScreening}
              onChange={(event) => setStiScreening(event.target.value)}
              className="h-11 w-full rounded-xl border border-ink-200 bg-white px-3 text-sm text-ink-900"
            >
              <option value="">Don’t include this</option>
              <option value="Within the past 3 months">Within the past 3 months</option>
              <option value="3–12 months ago">3–12 months ago</option>
              <option value="More than 12 months ago">More than 12 months ago</option>
              <option value="Never or unsure">Never or unsure</option>
              <option value="Prefer not to say">Prefer not to say</option>
            </select>
          </Field>
          <Field id="health-safer-sex" label="Safer-sex preference" optional>
            <select
              id="health-safer-sex"
              value={saferSexPreference}
              onChange={(event) => setSaferSexPreference(event.target.value)}
              className="h-11 w-full rounded-xl border border-ink-200 bg-white px-3 text-sm text-ink-900"
            >
              <option value="">Don’t include this</option>
              <option value="Condoms">Condoms</option>
              <option value="Discuss together first">Discuss together first</option>
              <option value="Prefer not to say">Prefer not to say</option>
            </select>
          </Field>
          <Field id="health-notes" label="Other health considerations" optional hint="Only include what you're comfortable sharing.">
            <Textarea
              id="health-notes"
              value={healthNotes}
              onChange={(event) => setHealthNotes(event.target.value)}
              maxLength={240}
              placeholder="Optional"
            />
          </Field>
          <label className="flex cursor-pointer items-start gap-2.5 text-sm leading-relaxed text-ink-700">
            <input
              type="checkbox"
              checked={healthShareConsent}
              onChange={(event) => setHealthShareConsent(event.target.checked)}
              className="mt-0.5 size-4 accent-primary-600"
            />
            <span>
              I understand these details will be sent to {thread.otherName} in this chat and may remain in chat history.
            </span>
          </label>
          <div className="flex gap-3">
            <Button
              variant="secondary"
              className="flex-1"
              disabled={sharingHealthInfo}
              onClick={closeHealthDialog}
            >
              Cancel
            </Button>
            <Button
              className="flex-1"
              loading={sharingHealthInfo}
              disabled={!healthShareConsent || (!hivStatus && !stiScreening && !saferSexPreference && !healthNotes.trim())}
              onClick={() => void handleShareHealthInfo()}
            >
              Share selected details
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  )
}
