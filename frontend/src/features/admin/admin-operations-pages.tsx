import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import type { IAgoraRTCClient, IRemoteAudioTrack, IRemoteVideoTrack } from 'agora-rtc-sdk-ng'
import {
  ClipboardCheck, CreditCard, Eye, Gift, HeartHandshake, KeyRound, LockKeyhole, Newspaper, Phone, Radio, ScrollText,
  Search, ShieldAlert, UserRound, Users, Wallet, type LucideIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { formatNaira } from '@/lib/utils'
import { adminApi, type AdminAuditEvent, type AdminDashboardSummary, type AdminMonitoredAccount, type AdminMonitoredAction, type AdminPayout, type AdminPayoutProcessingControl, type AdminPrivacyRequest, type AdminReviewedMessage, type AdminSafetyReport, type AdminUser, type AdminUserConversation, type AdminUserDetails, type AdminUserMedia, type AdminUserWallet, type AdminWalletLedgerEntry, type AdminWalletTopUpAudit, type AdminWalletTopUpIssue } from '@/lib/api/admin'
import { useAdminStore } from '@/lib/stores/admin-store'
import {
  Async, Badge, CopyButton, EmptyState, Field, PageHeader, Panel, Segmented, Select, StatusBadge, Table, Td,
  auditEventLabel, auditMetadataEntries, formatDate, humanize, useConfirm, useFeedback,
} from './admin-ui'

/* ------------------------------------------------------------------ Members */

const USER_STATUS_REASONS = {
  active: 'Reactivated by administrator',
  suspended: 'Suspended by administrator',
  banned: 'Permanently banned by administrator',
} as const

export function AdminUsersPage() {
  const role = useAdminStore((state) => state.session?.role)
  const permissions = useAdminStore((state) => state.session?.permissions ?? [])
  const [users, setUsers] = useState<AdminUser[]>([])
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [selectedUser, setSelectedUser] = useState<AdminUser | null>(null)
  const [memberDetails, setMemberDetails] = useState<AdminUserDetails | null>(null)
  const [wallet, setWallet] = useState<AdminUserWallet | null>(null)
  const [media, setMedia] = useState<AdminUserMedia[]>([])
  const [detailsLoading, setDetailsLoading] = useState(false)
  const [detailsError, setDetailsError] = useState<string | null>(null)
  const [mediaErrors, setMediaErrors] = useState<Record<string, string>>({})
  const [mediaReasons, setMediaReasons] = useState<Record<string, string>>({})
  const [pendingMediaRemoval, setPendingMediaRemoval] = useState<string | null>(null)
  const [supportWorkspaceOpen, setSupportWorkspaceOpen] = useState(false)
  const [supportAmount, setSupportAmount] = useState('')
  const [supportReason, setSupportReason] = useState('')
  const [supportBusy, setSupportBusy] = useState(false)
  const [messageReviewReason, setMessageReviewReason] = useState('')
  const [messageReviewBusy, setMessageReviewBusy] = useState(false)
  const [messageReviewError, setMessageReviewError] = useState<string | null>(null)
  const [messageReviewConversations, setMessageReviewConversations] = useState<AdminUserConversation[]>([])
  const [messageReviewNextOffset, setMessageReviewNextOffset] = useState<number | null>(null)
  const [selectedMessageThread, setSelectedMessageThread] = useState<string | null>(null)
  const [reviewedMessages, setReviewedMessages] = useState<AdminReviewedMessage[]>([])
  const [reviewedMessagesNextOffset, setReviewedMessagesNextOffset] = useState<number | null>(null)
  const supportActionInProgress = useRef(false)
  const detailsRequest = useRef(0)
  const messageReviewRequest = useRef(0)
  const { error, clear, notify, fail, banner } = useFeedback()
  const { confirm, dialog } = useConfirm()

  async function load(value = query) {
    try {
      clear()
      setUsers((await adminApi.users(value)).items)
    } catch (e) {
      fail(e, 'Unable to load members.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [])

  async function viewDetails(user: AdminUser) {
    const requestId = ++detailsRequest.current
    messageReviewRequest.current += 1
    setSelectedUser(user)
    setMemberDetails(null)
    setWallet(null)
    setMedia([])
    setDetailsError(null)
    setMediaErrors({})
    setMediaReasons({})
    setPendingMediaRemoval(null)
    setSupportWorkspaceOpen(false)
    setSupportAmount('')
    setSupportReason('')
    setMessageReviewReason('')
    setMessageReviewBusy(false)
    setMessageReviewError(null)
    setMessageReviewConversations([])
    setMessageReviewNextOffset(null)
    setSelectedMessageThread(null)
    setReviewedMessages([])
    setReviewedMessagesNextOffset(null)
    setDetailsLoading(true)
    try {
      const [details, walletResult, mediaResult] = await Promise.all([
        adminApi.userDetails(user.accountId),
        adminApi.userWallet(user.accountId),
        role === 'super_admin' ? adminApi.userMedia(user.accountId) : Promise.resolve({ items: [] }),
      ])
      if (requestId !== detailsRequest.current) return
      setMemberDetails(details)
      setWallet(walletResult)
      setMedia(mediaResult.items)
    } catch (e) {
      if (requestId === detailsRequest.current) {
        setDetailsError(e instanceof Error ? e.message : 'Unable to load member details.')
      }
    } finally {
      if (requestId === detailsRequest.current) setDetailsLoading(false)
    }
  }

  function closeDetails() {
    detailsRequest.current += 1
    messageReviewRequest.current += 1
    setSelectedUser(null)
    setDetailsLoading(false)
    setSupportWorkspaceOpen(false)
  }

  async function submitSupportCredit(event: FormEvent) {
    event.preventDefault()
    if (!memberDetails || supportActionInProgress.current) return
    const amountNaira = Number(supportAmount)
    const reason = supportReason.trim()
    if (!Number.isFinite(amountNaira) || amountNaira <= 0 || reason.length < 10) {
      setDetailsError('Enter a positive amount and a support reason of at least 10 characters.')
      return
    }
    supportActionInProgress.current = true
    setSupportBusy(true)
    try {
      const result = await adminApi.adjustWallet(memberDetails.accountId, supportAmount.trim(), reason)
      setWallet((current) => current ? { ...current, walletBalanceKobo: result.balanceKobo } : current)
      setSupportAmount('')
      setSupportReason('')
      setDetailsError(null)
      notify(`Wallet credited. New balance: ${formatNaira(result.balanceKobo / 100)}.`)
    } catch (e) {
      setDetailsError(e instanceof Error ? e.message : 'Unable to credit this member wallet.')
    } finally {
      setSupportBusy(false)
      supportActionInProgress.current = false
    }
  }

  async function revokeMemberSessions() {
    if (!memberDetails || supportActionInProgress.current) return
    const approved = await confirm({
      title: 'Revoke all member sessions?',
      description: 'The member will be signed out on every device. This action is recorded under your admin identity.',
      confirmLabel: 'Revoke sessions',
      tone: 'danger',
    })
    if (!approved) return
    supportActionInProgress.current = true
    setSupportBusy(true)
    try {
      const result = await adminApi.revokeUserSessions(memberDetails.accountId)
      notify(`Revoked ${result.revokedCount} member session${result.revokedCount === 1 ? '' : 's'}.`)
    } catch (e) {
      setDetailsError(e instanceof Error ? e.message : 'Unable to revoke member sessions.')
    } finally {
      setSupportBusy(false)
      supportActionInProgress.current = false
    }
  }

  async function loadMessageReviewConversations(offset = 0, append = false) {
    if (!memberDetails || role !== 'super_admin') return
    const reason = messageReviewReason.trim()
    if (reason.length < 10) {
      setMessageReviewError('Enter a fraud or dispute review reason of at least 10 characters.')
      return
    }
    const requestId = ++messageReviewRequest.current
    setMessageReviewBusy(true)
    setMessageReviewError(null)
    if (!append) {
      setSelectedMessageThread(null)
      setReviewedMessages([])
      setReviewedMessagesNextOffset(null)
    }
    try {
      const result = await adminApi.reviewUserConversations(memberDetails.accountId, reason, offset)
      if (requestId !== messageReviewRequest.current) return
      setMessageReviewConversations((current) => append ? [...current, ...result.items] : result.items)
      setMessageReviewNextOffset(result.nextOffset)
    } catch (e) {
      if (requestId === messageReviewRequest.current) {
        setMessageReviewError(e instanceof Error ? e.message : 'Unable to load private conversations.')
      }
    } finally {
      if (requestId === messageReviewRequest.current) setMessageReviewBusy(false)
    }
  }

  function submitMessageReview(event: FormEvent) {
    event.preventDefault()
    void loadMessageReviewConversations()
  }

  async function loadReviewedMessages(threadId: string, offset = 0, append = false) {
    if (!memberDetails || role !== 'super_admin') return
    const reason = messageReviewReason.trim()
    if (reason.length < 10) {
      setMessageReviewError('Enter a fraud or dispute review reason of at least 10 characters.')
      return
    }
    const requestId = ++messageReviewRequest.current
    setMessageReviewBusy(true)
    setMessageReviewError(null)
    if (!append) {
      setSelectedMessageThread(threadId)
      setReviewedMessages([])
      setReviewedMessagesNextOffset(null)
    }
    try {
      const result = await adminApi.reviewUserConversationMessages(memberDetails.accountId, threadId, reason, offset)
      if (requestId !== messageReviewRequest.current) return
      setSelectedMessageThread(threadId)
      setReviewedMessages((current) => append ? [...current, ...result.items] : result.items)
      setReviewedMessagesNextOffset(result.nextOffset)
    } catch (e) {
      if (requestId === messageReviewRequest.current) {
        setMessageReviewError(e instanceof Error ? e.message : 'Unable to load private messages.')
      }
    } finally {
      if (requestId === messageReviewRequest.current) setMessageReviewBusy(false)
    }
  }

  async function removeUpload(item: AdminUserMedia) {
    if (!memberDetails) return
    const reason = mediaReasons[item.mediaId]?.trim()
    if (!reason) {
      setDetailsError('Enter why this upload should be removed.')
      return
    }
    if (pendingMediaRemoval !== item.mediaId) {
      setPendingMediaRemoval(item.mediaId)
      return
    }
    try {
      await adminApi.removeUserMedia(memberDetails.accountId, item.mediaId, reason)
      setMedia((current) => current.filter((upload) => upload.mediaId !== item.mediaId))
      setPendingMediaRemoval(null)
      setMediaReasons((current) => ({ ...current, [item.mediaId]: '' }))
      setDetailsError(null)
    } catch (e) {
      setDetailsError(e instanceof Error ? e.message : 'Unable to remove this upload.')
    }
  }

  async function changeStatus(user: AdminUser, status: keyof typeof USER_STATUS_REASONS) {
    const name = user.displayName || user.email || user.accountId
    if (status !== 'active') {
      const banning = status === 'banned'
      const ok = await confirm({
        title: `${banning ? 'Ban' : 'Suspend'} ${name}?`,
        description: banning ? 'The member permanently loses access to Flingra.' : 'The member can’t use Flingra until you reactivate the account.',
        confirmLabel: banning ? 'Ban member' : 'Suspend member',
        tone: 'danger',
      })
      if (!ok) return
    }
    try {
      await adminApi.setUserStatus(user.accountId, status, USER_STATUS_REASONS[status])
      await load()
      notify(`${name} is now ${status}.`)
    } catch (e) {
      fail(e, 'Unable to update member status.')
    }
  }

  async function revokeSessions(user: AdminUser) {
    const name = user.displayName || user.email || user.accountId
    const ok = await confirm({ title: 'Revoke all sessions?', description: `${name} will be signed out on every device.`, confirmLabel: 'Revoke sessions', tone: 'danger' })
    if (!ok) return
    try {
      const { revokedCount } = await adminApi.revokeUserSessions(user.accountId)
      notify(`Revoked ${revokedCount} session${revokedCount === 1 ? '' : 's'} for ${name}.`)
    } catch (e) {
      fail(e, 'Unable to revoke member sessions.')
    }

  }

  async function toggleMonitoring(user: AdminUser) {
    const enabled = !user.monitoringEnabled
    const approved = await confirm({
      title: `${enabled ? 'Monitor' : 'Stop monitoring'} ${user.displayName || user.email || user.accountId}?`,
      description: enabled
        ? 'The system will record API action metadata (method, route, result, and time) for review. Request bodies, messages, and uploaded content are not recorded.'
        : 'New action metadata will no longer be recorded for this account.',
      confirmLabel: enabled ? 'Start monitoring' : 'Stop monitoring',
      tone: enabled ? 'danger' : 'default',
    })
    if (!approved) return
    try {
      await adminApi.setAccountMonitoring(
        user.accountId,
        enabled,
        enabled ? 'Administrator started monitored account review' : 'Administrator ended monitored account review',
      )
      notify(enabled ? 'Account monitoring started.' : 'Account monitoring stopped.')
      await load()
    } catch (e) {
      fail(e, 'Unable to update account monitoring.')
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    setQuery(search.trim())
    void load(search.trim())
  }

  return (
    <section className="space-y-6">
      <PageHeader title="Members" description="Search member accounts, check their review status, and manage access." />
      <form className="flex gap-3" onSubmit={submit}>
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-400" />
          <Input aria-label="Search members" className="pl-9" placeholder="Email, display name or account ID" value={search} onChange={(event) => setSearch(event.target.value)} />
        </div>
        <Button type="submit">Search</Button>
      </form>
      {banner}
      <Async loading={loading} count={users.length} failed={!!error} empty={<EmptyState icon={Users} title="No members found" description="Try a different email, name or account ID." />}>
        <Panel flush title={`${users.length} ${users.length === 1 ? 'member' : 'members'}`}>
          <Table head={['Member', 'Account', 'Profile review', 'ID check', 'Actions']} actions>
            {users.map((user) => {
              const active = user.accountStatus === 'active'
              const manageable = active || user.accountStatus === 'suspended' || user.accountStatus === 'banned'
              return (
                <tr key={user.accountId} className="hover:bg-ink-50">
                  <Td>
                    <p className="font-medium text-ink-900">{user.displayName || user.email || user.accountId}</p>
                    {user.displayName && <p className="text-ink-500">{user.email || 'No email'}</p>}
                    <p className="font-mono text-xs text-ink-400">{user.accountId}</p>
                  </Td>
                  <Td><StatusBadge status={user.accountStatus} /></Td>
                  <Td><StatusBadge status={user.moderationStatus} /></Td>
                  <Td><StatusBadge status={user.documentVerification} /></Td>
                  <Td right>
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="outline" onClick={() => void viewDetails(user)}>View details</Button>
                      <Button size="sm" variant="outline" onClick={() => void revokeSessions(user)}>Revoke sessions</Button>
                      {manageable && (active
                        ? <Button size="sm" variant="outline" onClick={() => void changeStatus(user, 'suspended')}>Suspend</Button>
                        : <Button size="sm" variant="accent" onClick={() => void changeStatus(user, 'active')}>Reactivate</Button>)}
                      <Button size="sm" variant={user.monitoringEnabled ? 'destructive' : 'outline'} onClick={() => void toggleMonitoring(user)}>
                        {user.monitoringEnabled ? 'Stop monitoring' : 'Monitor'}
                      </Button>
                      {active && <Button size="sm" variant="destructive" onClick={() => void changeStatus(user, 'banned')}>Ban</Button>}
                    </div>
                  </Td>
                </tr>
              )
            })}
          </Table>
        </Panel>
      </Async>
      <Dialog
        open={selectedUser !== null}
        onClose={closeDetails}
        title={supportWorkspaceOpen ? 'Member support workspace' : memberDetails?.displayName || selectedUser?.displayName || 'Member details'}
        description={supportWorkspaceOpen
          ? 'Use audited admin actions to assist this member. This does not sign in as the member.'
          : 'Account, profile, wallet history, and moderation context.'}
        className="max-w-6xl"
      >
        {supportWorkspaceOpen && memberDetails && (
          <div className="space-y-5">
            <div className="rounded-lg bg-ink-50 p-3 text-sm">
              <p className="font-medium text-ink-900">{memberDetails.displayName || memberDetails.email || memberDetails.accountId}</p>
              <p className="mt-1 break-all font-mono text-xs text-ink-500">{memberDetails.accountId}</p>
            </div>
            {permissions.includes('finance_manage') && (
              <form className="space-y-3 rounded-xl border border-ink-100 p-4" onSubmit={(event) => void submitSupportCredit(event)}>
                <h3 className="font-semibold text-ink-900">Wallet credit</h3>
                <Field label="Amount (₦)"><Input type="number" min="0.01" step="0.01" value={supportAmount} onChange={(event) => setSupportAmount(event.target.value)} required /></Field>
                <Field label="Support reason" hint="Saved with the wallet ledger and admin audit event."><Input value={supportReason} onChange={(event) => setSupportReason(event.target.value)} minLength={10} maxLength={500} required /></Field>
                <Button type="submit" loading={supportBusy} disabled={supportBusy}>Credit wallet</Button>
              </form>
            )}
            {permissions.includes('members') && (
              <div className="rounded-xl border border-ink-100 p-4">
                <h3 className="font-semibold text-ink-900">Account sessions</h3>
                <p className="mt-1 text-sm text-ink-500">Sign the member out of every device if you need them to re-authenticate.</p>
                <Button className="mt-3" variant="outline" loading={supportBusy} disabled={supportBusy} onClick={() => void revokeMemberSessions()}>Revoke all sessions</Button>
              </div>
            )}
            {role === 'super_admin' && (
              <section className="space-y-4 rounded-xl border border-ink-100 p-4">
                <div>
                  <h3 className="font-semibold text-ink-900">Private message review</h3>
                  <p className="mt-1 text-sm text-ink-500">Read-only access for fraud detection and dispute escalation. Each conversation or message view is audit logged with your reason and does not change read receipts.</p>
                </div>
                <form className="space-y-3" onSubmit={submitMessageReview}>
                  <Field label="Fraud or dispute review reason" hint="At least 10 characters; saved in the admin audit event.">
                    <Input value={messageReviewReason} onChange={(event) => setMessageReviewReason(event.target.value)} minLength={10} maxLength={500} required />
                  </Field>
                  <Button type="submit" variant="outline" loading={messageReviewBusy} disabled={messageReviewBusy}>Load conversations</Button>
                </form>
                {messageReviewError && <p role="alert" className="text-sm text-danger">{messageReviewError}</p>}
                {messageReviewConversations.length > 0 && (
                  <div className="space-y-3">
                    <h4 className="text-sm font-medium text-ink-800">Conversations</h4>
                    <ul className="divide-y divide-ink-100 rounded-lg border border-ink-100">
                      {messageReviewConversations.map((conversation) => (
                        <li key={conversation.threadId}>
                          <button
                            type="button"
                            className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-ink-50 disabled:opacity-50"
                            disabled={messageReviewBusy}
                            aria-pressed={selectedMessageThread === conversation.threadId}
                            onClick={() => void loadReviewedMessages(conversation.threadId)}
                          >
                            <span className="min-w-0">
                              <span className="block truncate font-medium text-ink-900">{conversation.otherDisplayName}</span>
                              <span className="block text-xs text-ink-500">{conversation.messageCount} messages · {formatDate(conversation.lastMessageAt)}</span>
                            </span>
                            <span className="shrink-0 text-xs text-primary-700">{selectedMessageThread === conversation.threadId ? 'Selected' : 'Review'}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                    {messageReviewNextOffset !== null && (
                      <Button size="sm" variant="outline" loading={messageReviewBusy} disabled={messageReviewBusy} onClick={() => void loadMessageReviewConversations(messageReviewNextOffset, true)}>Load more conversations</Button>
                    )}
                  </div>
                )}
                {selectedMessageThread && (
                  <div className="space-y-3">
                    <h4 className="text-sm font-medium text-ink-800">Messages</h4>
                    {reviewedMessages.length > 0 ? (
                      <ol className="max-h-96 space-y-3 overflow-y-auto rounded-lg border border-ink-100 p-3">
                        {reviewedMessages.map((message) => (
                          <li key={message.id} className="rounded-lg bg-ink-50 p-3">
                            <p className="text-xs text-ink-500">
                              {message.authorDisplayName} · {message.authorId === memberDetails.accountId ? 'member account' : 'conversation partner'} · {formatDate(message.createdAt)}
                            </p>
                            {message.text && <p className="mt-2 whitespace-pre-wrap break-words text-sm text-ink-900">{message.text}</p>}
                            {message.attachment && (
                              <div className="mt-2 text-xs text-ink-700">
                                <p>Attachment: {message.attachment.name} ({message.attachment.type})</p>
                                {message.attachment.mediaId ? (
                                  <a
                                    className="mt-1 inline-block font-medium text-primary-700 underline"
                                    href={adminApi.userMediaUrl(message.attachment.ownerAccountId, message.attachment.mediaId)}
                                    target="_blank"
                                    rel="noreferrer"
                                  >
                                    Open attachment
                                  </a>
                                ) : <p className="mt-1 text-ink-500">Attachment content is unavailable.</p>}
                              </div>
                            )}
                            {message.paymentId && <p className="mt-2 text-xs text-ink-500">Related payment: {message.paymentId}</p>}
                          </li>
                        ))}
                      </ol>
                    ) : !messageReviewBusy && <p className="text-sm text-ink-500">No messages in this conversation.</p>}
                    {reviewedMessagesNextOffset !== null && (
                      <Button size="sm" variant="outline" loading={messageReviewBusy} disabled={messageReviewBusy} onClick={() => void loadReviewedMessages(selectedMessageThread, reviewedMessagesNextOffset, true)}>Load more messages</Button>
                    )}
                  </div>
                )}
              </section>
            )}
            {!permissions.includes('finance_manage') && !permissions.includes('members') && (
              <p className="text-sm text-ink-500">Your permissions do not include support actions for this member.</p>
            )}
            <Button variant="outline" onClick={() => { setSupportWorkspaceOpen(false); setDetailsError(null) }}>Back to member details</Button>
          </div>
        )}
        {detailsLoading && <p className="text-sm text-ink-500">Loading member details…</p>}
        {detailsError && <p role="alert" className="text-sm text-danger">{detailsError}</p>}
        {memberDetails && (
          <div className="space-y-6">
            {!supportWorkspaceOpen && (
              <div className="flex justify-end">
                <Button variant="accent" onClick={() => setSupportWorkspaceOpen(true)}>Open support workspace</Button>
              </div>
            )}
            <section>
              <h3 className="mb-3 text-sm font-semibold text-ink-900">Account and profile</h3>
              <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
                {[
                  ['Email', memberDetails.email],
                  ['Contact', memberDetails.contact],
                  ['Username', memberDetails.username],
                  ['Account status', memberDetails.accountStatus],
                  ['Email verified', memberDetails.emailVerified ? 'Yes' : 'No'],
                  ['Date of birth', memberDetails.dateOfBirth],
                  ['Gender', memberDetails.gender],
                  ['Identity', memberDetails.identity],
                  ['Age range', memberDetails.ageRange],
                  ['Location', memberDetails.area],
                  ['Interests', memberDetails.interests?.join(', ')],
                  ['Profile review', memberDetails.moderationStatus],
                  ['Identity check', memberDetails.documentVerification],
                  ['Document type', memberDetails.documentType],
                  ['Subscription', memberDetails.subscriptionTier],
                  ['VIP expires', formatDate(memberDetails.vipExpiresAt)],
                  ['Profile complete', memberDetails.onboardingComplete === null ? null : memberDetails.onboardingComplete ? 'Yes' : 'No'],
                  ['Discoverable by', memberDetails.discoverableBy],
                  ['Interested in', memberDetails.wantsToDiscover],
                  ['Identity visible', memberDetails.showIdentity === null ? null : memberDetails.showIdentity ? 'Yes' : 'No'],
                  ['Joined', formatDate(memberDetails.createdAt)],
                  ['Last account update', formatDate(memberDetails.updatedAt)],
                  ['Terms accepted', memberDetails.termsVersion],
                  ['Privacy policy', memberDetails.privacyVersion],
                  ['Emergency contact', memberDetails.emergencyContactName],
                  ['Emergency phone', memberDetails.emergencyContactPhone],
                ].filter((field): field is [string, string] => typeof field[1] === 'string' && field[1].length > 0).map(([label, value]) => (
                  <div key={label} className="min-w-0">
                    <dt className="text-ink-500">{label}</dt>
                    <dd className="break-words font-medium text-ink-900">{label === 'Account status' || label.endsWith('check') || label === 'Subscription' ? humanize(value) : value}</dd>
                  </div>
                ))}
              </dl>
              {memberDetails.bio && (
                <div className="mt-4">
                  <p className="text-sm text-ink-500">About</p>
                  <p className="mt-1 whitespace-pre-wrap text-sm text-ink-900">{memberDetails.bio}</p>
                </div>
              )}
            </section>

            {wallet && (
              <section>
                <h3 className="mb-3 text-sm font-semibold text-ink-900">Wallet and spending</h3>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {[
                    ['Wallet balance', formatNaira(wallet.walletBalanceKobo / 100)],
                    ['Wallet spent', formatNaira(wallet.walletSpentKobo / 100)],
                    ['Call-credit balance', `${wallet.callCreditBalance.toLocaleString()} coins`],
                    ['Call credits spent', `${wallet.callCreditsSpent.toLocaleString()} coins`],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded-lg bg-ink-50 p-3">
                      <p className="text-xs text-ink-500">{label}</p>
                      <p className="mt-1 text-lg font-semibold tabular-nums text-ink-900">{value}</p>
                    </div>
                  ))}
                </div>
                <h4 className="mb-2 mt-4 text-sm font-medium text-ink-800">Recent transactions</h4>
                {wallet.transactions.length ? (
                  <ul className="max-h-64 divide-y divide-ink-100 overflow-y-auto rounded-lg border border-ink-100">
                    {wallet.transactions.map((transaction, index) => {
                      const spent = transaction.amount < 0
                      const amount = transaction.ledger === 'wallet'
                        ? formatNaira(Math.abs(transaction.amount) / 100)
                        : `${Math.abs(transaction.amount).toLocaleString()} coins`
                      return (
                        <li key={`${transaction.createdAt}-${transaction.transactionType}-${index}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
                          <div>
                            <p className="font-medium text-ink-900">{transaction.description}</p>
                            <p className="text-xs text-ink-500">{humanize(transaction.ledger)} · {humanize(transaction.transactionType)} · {formatDate(transaction.createdAt)}</p>
                          </div>
                          <p className={`font-semibold tabular-nums ${spent ? 'text-red-700' : 'text-emerald-700'}`}>{spent ? '−' : '+'}{amount}</p>
                        </li>
                      )
                    })}
                  </ul>
                ) : <p className="text-sm text-ink-500">No wallet or call-credit transactions yet.</p>}
              </section>
            )}

            {role === 'super_admin' && (
              <section>
                <h3 className="mb-3 text-sm font-semibold text-ink-900">Private uploads</h3>
                <p className="mb-3 text-xs text-ink-500">Access is restricted to super admins and each opened upload is recorded in the audit history.</p>
                {media.length ? (
                  <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {media.map((item) => {
                      const src = adminApi.userMediaUrl(memberDetails.accountId, item.mediaId)
                      return (
                        <li key={item.mediaId} className="overflow-hidden rounded-lg border border-ink-100">
                          {item.contentType.startsWith('image/') && <img src={src} alt={`${humanize(item.purpose)} upload`} className="aspect-video w-full bg-ink-50 object-contain" loading="lazy" onError={() => setMediaErrors((current) => ({ ...current, [item.mediaId]: 'Preview could not be loaded.' }))} />}
                          {item.contentType.startsWith('video/') && <video src={src} controls playsInline preload="metadata" className="aspect-video w-full bg-ink-900" onError={() => setMediaErrors((current) => ({ ...current, [item.mediaId]: 'Video could not be loaded.' }))} />}
                          {item.contentType === 'application/pdf' && <iframe title={`${humanize(item.purpose)} document`} src={src} className="aspect-video w-full bg-ink-50" />}
                          {!item.contentType.startsWith('image/') && !item.contentType.startsWith('video/') && item.contentType !== 'application/pdf' && (
                            <div className="grid aspect-video place-items-center bg-ink-50 px-4 text-center text-sm text-ink-500">Preview unavailable for {item.contentType}</div>
                          )}
                          <div className="p-3">
                            <p className="font-medium text-ink-900">{humanize(item.purpose)}</p>
                            <p className="mt-1 text-xs text-ink-500">{formatDate(item.createdAt)} · {(item.sizeBytes / 1024).toFixed(0)} KB</p>
                            {mediaErrors[item.mediaId] && <p role="alert" className="mt-1 text-xs text-danger">{mediaErrors[item.mediaId]}</p>}
                            {item.contentType.startsWith('image/') || item.contentType.startsWith('video/') ? (
                              <div className="mt-3 space-y-2">
                                <Input
                                  aria-label={`Removal reason for ${humanize(item.purpose)}`}
                                  placeholder="Reason for removal"
                                  value={mediaReasons[item.mediaId] ?? ''}
                                  onChange={(event) => setMediaReasons((current) => ({ ...current, [item.mediaId]: event.target.value }))}
                                />
                                <div className="flex gap-2">
                                  <Button size="sm" variant="destructive" onClick={() => void removeUpload(item)}>
                                    {pendingMediaRemoval === item.mediaId ? 'Confirm removal' : 'Remove upload'}
                                  </Button>
                                  {pendingMediaRemoval === item.mediaId && <Button size="sm" variant="outline" onClick={() => setPendingMediaRemoval(null)}>Cancel</Button>}
                                </div>
                              </div>
                            ) : null}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                ) : <p className="text-sm text-ink-500">No stored uploads are available for this member.</p>}
              </section>
            )}
          </div>
        )}
      </Dialog>
      {dialog}
    </section>
  )
}

/* --------------------------------------------------------- Monitored accounts */

export function AdminMonitoredAccountsPage() {
  const [items, setItems] = useState<AdminMonitoredAccount[]>([])
  const [busyAccount, setBusyAccount] = useState<string | null>(null)
  const [expandedAccount, setExpandedAccount] = useState<string | null>(null)
  const [actionItems, setActionItems] = useState<Record<string, AdminMonitoredAction[]>>({})
  const [actionOffsets, setActionOffsets] = useState<Record<string, number | null>>({})
  const [loadingActions, setLoadingActions] = useState<string | null>(null)
  const inProgress = useRef(false)
  const { clear, notify, fail, banner } = useFeedback()
  const { confirm, dialog } = useConfirm()

  async function load() {
    try {
      clear()
      setItems((await adminApi.monitoredAccounts()).items)
    } catch (e) {
      fail(e, 'Unable to load monitored accounts.')
    }
  }

  useEffect(() => { void load() }, [])

  async function loadActions(accountId: string, offset = 0) {
    try {
      setLoadingActions(accountId)
      const page = await adminApi.monitoredAccountActions(accountId, offset)
      setActionItems((current) => ({
        ...current,
        [accountId]: offset === 0
          ? page.items
          : [...(current[accountId] ?? []), ...page.items],
      }))
      setActionOffsets((current) => ({ ...current, [accountId]: page.nextOffset }))
    } catch (e) {
      fail(e, 'Unable to load monitored action history.')
    } finally {
      setLoadingActions(null)
    }
  }

  function toggleActions(accountId: string) {
    if (expandedAccount === accountId) {
      setExpandedAccount(null)
      return
    }
    setExpandedAccount(accountId)
    if (!actionItems[accountId]) void loadActions(accountId)
  }

  async function decide(item: AdminMonitoredAccount, status: 'suspended' | 'banned') {
    if (inProgress.current) return
    const approved = await confirm({
      title: `${status === 'banned' ? 'Ban' : 'Suspend'} ${item.displayName || item.email || item.accountId}?`,
      description: 'This account-level moderation action will be recorded under your admin identity.',
      confirmLabel: status === 'banned' ? 'Ban account' : 'Suspend account',
      tone: 'danger',
    })
    if (!approved) return
    inProgress.current = true
    setBusyAccount(item.accountId)
    try {
      await adminApi.setUserStatus(item.accountId, status, `${status === 'banned' ? 'Banned' : 'Suspended'} after monitored account review`)
      notify(`Account ${status}.`)
      await load()
    } catch (e) {
      fail(e, `Unable to ${status} account.`)
    } finally {
      setBusyAccount(null)
      inProgress.current = false
    }
  }

  async function stopMonitoring(item: AdminMonitoredAccount) {
    if (inProgress.current) return
    const approved = await confirm({
      title: `Stop monitoring ${item.displayName || item.email || item.accountId}?`,
      description: 'Future API action metadata will no longer be collected for this account.',
      confirmLabel: 'Stop monitoring',
    })
    if (!approved) return
    inProgress.current = true
    setBusyAccount(item.accountId)
    try {
      await adminApi.setAccountMonitoring(item.accountId, false, 'Monitoring stopped after administrator review')
      notify('Account monitoring stopped.')
      await load()
    } catch (e) {
      fail(e, 'Unable to stop account monitoring.')
    } finally {
      setBusyAccount(null)
      inProgress.current = false
    }
  }

  return (
    <section className="space-y-6">
      <PageHeader title="Monitored accounts" description="Review action metadata, then take an account decision or stop monitoring. Request bodies and private content are never collected by this feature." />
      {banner}
      <div className="space-y-3">
        {items.length ? items.map((item) => (
          <Panel key={item.accountId}>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="font-semibold text-ink-900">{item.displayName || item.email || 'Member'}</h2>
                <p className="mt-1 break-all font-mono text-xs text-ink-500">{item.accountId}</p>
                {item.email && <p className="mt-1 text-sm text-ink-500">{item.email}</p>}
                <p className="mt-2 text-sm text-ink-600">Reason: {item.reason}</p>
                <p className="mt-1 text-xs text-ink-500">Monitoring since {formatDate(item.startedAt)}</p>
                {item.lastAction ? (
                  <p className="mt-3 rounded-lg bg-ink-50 p-3 font-mono text-xs text-ink-700">
                    Last action: {item.lastAction.method || '—'} {item.lastAction.route || '—'} · HTTP {item.lastAction.statusCode ?? '—'} · {item.lastAction.durationMs ?? '—'} ms · {formatDate(item.lastActionAt)}
                  </p>
                ) : <p className="mt-3 text-xs text-ink-500">No monitored API actions recorded yet.</p>}
                <Button
                  className="mt-3"
                  size="sm"
                  variant="outline"
                  loading={loadingActions === item.accountId}
                  onClick={() => toggleActions(item.accountId)}
                >
                  {expandedAccount === item.accountId ? 'Hide action history' : 'View action history'}
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" loading={busyAccount === item.accountId} disabled={busyAccount !== null} onClick={() => void decide(item, 'suspended')}>Suspend</Button>
                <Button variant="destructive" loading={busyAccount === item.accountId} disabled={busyAccount !== null} onClick={() => void decide(item, 'banned')}>Ban</Button>
                <Button variant="outline" disabled={busyAccount !== null} onClick={() => void stopMonitoring(item)}>Stop monitoring</Button>
              </div>
            </div>
            {expandedAccount === item.accountId && (
              <div className="mt-4 border-t border-ink-100 pt-4">
                <h3 className="font-semibold text-ink-900">Recent monitored actions</h3>
                <p className="mt-1 text-xs text-ink-500">
                  Request bodies and private content are excluded. IP and device details are based on request headers and trusted proxy configuration.
                </p>
                <div className="mt-3 space-y-2">
                  {(actionItems[item.accountId] ?? []).map((action) => (
                    <details key={action.id} className="rounded-lg border border-ink-100 p-3">
                      <summary className="cursor-pointer text-sm">
                        <span className="font-mono">{action.metadata.method || '—'} {action.metadata.route || '—'}</span>
                        {' · '}HTTP {action.metadata.statusCode ?? '—'}
                        {' · '}{action.metadata.durationMs ?? '—'} ms
                        {' · '}{formatDate(action.createdAt)}
                      </summary>
                      <div className="mt-2 grid gap-1 break-all text-xs text-ink-600 sm:grid-cols-2">
                        <p>Result: {humanize(action.outcome)}</p>
                        <p>IP address: {action.metadata.clientIp || 'Not recorded'}</p>
                        <p>Device: {action.metadata.deviceLabel || action.metadata.userAgent || 'Unknown device'}</p>
                        <p>Session: <span className="font-mono">{action.metadata.sessionId || 'Not recorded'}</span></p>
                        <p>Request ID: <span className="font-mono">{action.requestId}</span></p>
                      </div>
                    </details>
                  ))}
                  {loadingActions !== item.accountId && !actionItems[item.accountId]?.length && (
                    <p className="text-sm text-ink-500">No actions recorded for this account.</p>
                  )}
                </div>
                {actionOffsets[item.accountId] !== null && actionItems[item.accountId]?.length > 0 && (
                  <Button
                    className="mt-3"
                    size="sm"
                    variant="outline"
                    loading={loadingActions === item.accountId}
                    disabled={loadingActions !== null}
                    onClick={() => void loadActions(item.accountId, actionOffsets[item.accountId] ?? 0)}
                  >
                    Load older actions
                  </Button>
                )}
              </div>
            )}
          </Panel>
        )) : <Panel>No accounts are currently monitored.</Panel>}
      </div>
      {dialog}
    </section>
  )
}

/* ------------------------------------------------------------ Safety reports */

export function AdminSafetyReportsPage() {
  const [reports, setReports] = useState<AdminSafetyReport[]>([])
  const [loading, setLoading] = useState(true)
  const { error, clear, notify, fail, banner } = useFeedback()

  async function load() {
    try {
      clear()
      setReports((await adminApi.safetyReports()).items)
    } catch (e) {
      fail(e, 'Unable to load safety reports.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [])

  async function decide(report: AdminSafetyReport, decision: 'reviewed' | 'dismissed') {
    try {
      await adminApi.decideSafetyReport(report.reportId, decision, `${decision === 'reviewed' ? 'Reviewed' : 'Dismissed'} by administrator`)
      await load()
      notify(decision === 'reviewed' ? 'Report marked as reviewed.' : 'Report dismissed.')
    } catch (e) {
      fail(e, 'Unable to resolve safety report.')
    }
  }

  return (
    <section className="space-y-6">
      <PageHeader title="Safety reports" description="Reports submitted directly by members. Reviewing a report doesn’t automatically suspend its subject." />
      {banner}
      <Async loading={loading} count={reports.length} failed={!!error} empty={<EmptyState icon={ShieldAlert} title="No open safety reports" description="New member reports will appear here." />}>
        <div className="space-y-4">
          {reports.map((report) => (
            <Panel key={report.reportId}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="warning">{humanize(report.reason)}</Badge>
                    <h2 className="font-medium text-ink-900">{report.targetName || report.targetId}</h2>
                  </div>
                  <p className="mt-1 text-sm text-ink-500">Reported by {report.reporterName || report.reporterId}</p>
                </div>
                <time className="text-sm text-ink-500">{formatDate(report.createdAt)}</time>
              </div>
              {report.description && <p className="mt-3 rounded-lg bg-ink-50 px-4 py-3 text-sm text-ink-900">{report.description}</p>}
              <div className="mt-4 flex justify-end gap-2">
                <Button size="sm" variant="outline" onClick={() => void decide(report, 'dismissed')}>Dismiss</Button>
                <Button size="sm" variant="accent" onClick={() => void decide(report, 'reviewed')}>Mark reviewed</Button>
              </div>
            </Panel>
          ))}
        </div>
      </Async>
    </section>
  )
}

/* ---------------------------------------------------------- Privacy requests */

export function AdminPrivacyRequestsPage() {
  const [requests, setRequests] = useState<AdminPrivacyRequest[]>([])
  const [loading, setLoading] = useState(true)
  const { error, clear, notify, fail, banner } = useFeedback()

  async function load() {
    try {
      clear()
      setRequests((await adminApi.privacyRequests('all')).items)
    } catch (e) {
      fail(e, 'Unable to load privacy requests.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [])

  async function retry(item: AdminPrivacyRequest) {
    try {
      await adminApi.retryPrivacyRequest(item.requestId)
      await load()
      notify('Request re-queued.')
    } catch (e) {
      fail(e, 'Unable to retry privacy request.')
    }
  }

  return (
    <section className="space-y-6">
      <PageHeader title="Privacy requests" description="Failed requests can be re-queued. Account-deletion requests can’t be cancelled here." />
      {banner}
      <Async loading={loading} count={requests.length} failed={!!error} empty={<EmptyState icon={LockKeyhole} title="No privacy requests" description="Data export and deletion requests will appear here." />}>
        <Panel flush title={`${requests.length} ${requests.length === 1 ? 'request' : 'requests'}`}>
          <Table head={['Request', 'Status', 'Member', 'Requested', 'Actions']} actions>
            {requests.map((item) => (
              <tr key={item.requestId} className="hover:bg-ink-50">
                <Td>
                  <p className="font-medium text-ink-900">{humanize(item.requestType)}</p>
                  <p className="font-mono text-xs text-ink-400">{item.requestId}</p>
                </Td>
                <Td><StatusBadge status={item.status} /></Td>
                <Td className="text-ink-600">{item.email || item.accountId}</Td>
                <Td className="text-ink-600">{formatDate(item.createdAt)}</Td>
                <Td right>{item.status === 'failed' && <Button size="sm" onClick={() => void retry(item)}>Retry</Button>}</Td>
              </tr>
            ))}
          </Table>
        </Panel>
      </Async>
    </section>
  )
}

/* ------------------------------------------------------------------ Payouts */

export function AdminPayoutsPage() {
  const [payouts, setPayouts] = useState<AdminPayout[]>([])
  const [processingControl, setProcessingControl] = useState<AdminPayoutProcessingControl | null>(null)
  const [processingReason, setProcessingReason] = useState('')
  const [processingBusy, setProcessingBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [accountId, setAccountId] = useState('')
  const [creditAmount, setCreditAmount] = useState('')
  const [creditReason, setCreditReason] = useState('')
  const [creditBusy, setCreditBusy] = useState(false)
  const creditInProgress = useRef(false)
  const [loading, setLoading] = useState(true)
  const { error, clear, fail, notify, banner } = useFeedback()
  const { confirm, dialog } = useConfirm()

  async function load(filter = status) {
    try {
      clear()
      const [result, control] = await Promise.all([
        adminApi.payouts(filter),
        adminApi.payoutProcessing(),
      ])
      setPayouts(result.items)
      setProcessingControl(control)
    } catch (e) {
      fail(e, 'Unable to load payouts.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load('') }, [])

  async function creditMemberWallet(event: FormEvent) {
    event.preventDefault()
    if (creditInProgress.current) return
    const amountNaira = Number(creditAmount)
    const reason = creditReason.trim()
    if (!accountId.trim() || !Number.isFinite(amountNaira) || amountNaira <= 0 || !reason) {
      fail(null, 'Enter a member account ID, positive amount, and reason.')
      return
    }
    creditInProgress.current = true
    try {
      const approved = await confirm({
        title: `Credit ${formatNaira(amountNaira)} to this member wallet?`,
        description: <>This credits the wallet balance for <span className="font-mono">{accountId.trim()}</span>. The member can then request a withdrawal to their saved bank account. This does not initiate a bank transfer.</>,
        confirmLabel: 'Credit member wallet',
      })
      if (!approved) return
      setCreditBusy(true)
      const result = await adminApi.adjustWallet(accountId.trim(), creditAmount.trim(), reason)
      notify(`Wallet credited. New balance: ${formatNaira(result.balanceKobo / 100)}.`)
      setCreditAmount('')
      setCreditReason('')
    } catch (e) {
      fail(e, 'Unable to credit member wallet.')
    } finally {
      setCreditBusy(false)
      creditInProgress.current = false
    }
  }

  async function updateProcessing(enabled: boolean) {
    const reason = processingReason.trim()
    if (reason.length < 10) {
      fail(null, 'Enter a reason of at least 10 characters for this payout control change.')
      return
    }
    try {
      const approved = await confirm({
        title: enabled ? 'Resume payout processing?' : 'Pause all payout processing?',
        description: enabled
          ? <>New payouts and reconciliation will resume. {processingControl?.deferredWebhookCount ?? 0} deferred Paystack transfer event(s) will be picked up by the worker.</>
          : <>This blocks new member payout requests and pauses automatic reconciliation. Incoming Paystack transfer events will be queued and handled after payouts are resumed. Transfers already sent to Paystack cannot be recalled.</>,
        confirmLabel: enabled ? 'Resume payouts' : 'Pause payouts',
        tone: enabled ? 'default' : 'danger',
      })
      if (!approved) return
      setProcessingBusy(true)
      const control = await adminApi.setPayoutProcessing(enabled, reason)
      setProcessingControl(control)
      setProcessingReason('')
      notify(enabled ? 'Payout processing resumed.' : 'Payout processing paused.')
    } catch (e) {
      fail(e, 'Unable to update payout processing.')
    } finally {
      setProcessingBusy(false)
    }
  }

  return (
    <section className="space-y-6">
      <PageHeader
        title="Payouts"
        description="Track member withdrawals and their transfer status."
        actions={
          <Select aria-label="Filter by status" className="w-48" value={status} onChange={(event) => { setStatus(event.target.value); void load(event.target.value) }}>
            <option value="">All statuses</option>
            <option value="initiating">Initiating</option>
            <option value="pending">Pending</option>
            <option value="completed">Completed</option>
            <option value="failed">Failed</option>
            <option value="reversed">Reversed</option>
          </Select>
        }
      />
      {banner}
      <Panel
        title="Payout processing control"
        description="Pausing blocks new payouts and stops local settlement/reconciliation. Provider transfers already sent may still complete; their signed webhook events are deferred until processing resumes."
      >
        {processingControl && (
          <div className="mb-4 text-sm">
            <p className="font-medium">
              Status: {processingControl.enabled ? 'Enabled' : 'Paused'}
              {processingControl.deferredWebhookCount > 0
                ? ` · ${processingControl.deferredWebhookCount} deferred transfer event(s)`
                : ''}
            </p>
            {processingControl.reason && <p className="mt-1 text-ink-500">Last reason: {processingControl.reason}</p>}
            <p className="mt-1 text-xs text-ink-400">
              Updated {formatDate(processingControl.updatedAt)}
              {processingControl.updatedByAdminId ? ` · Admin ${processingControl.updatedByAdminId}` : ''}
            </p>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <Field label="Reason" hint="Saved in the admin audit trail; at least 10 characters.">
            <Input
              value={processingReason}
              onChange={(event) => setProcessingReason(event.target.value)}
              maxLength={500}
              required
            />
          </Field>
          <Button
            variant={processingControl?.enabled ? 'destructive' : 'accent'}
            loading={processingBusy}
            disabled={!processingControl || processingBusy || processingReason.trim().length < 10}
            onClick={() => void updateProcessing(!processingControl?.enabled)}
          >
            {processingControl?.enabled ? 'Pause all payouts' : 'Resume payout processing'}
          </Button>
        </div>
      </Panel>
      <Panel title="Credit member wallet" description="Record an earnings payment in the member’s Flingra wallet. They can withdraw to their saved bank account.">
        <form className="grid gap-4 md:grid-cols-[1.4fr_1fr_1.5fr_auto] md:items-end" onSubmit={(event) => void creditMemberWallet(event)}>
          <Field label="Member account ID"><Input className="font-mono" value={accountId} onChange={(event) => setAccountId(event.target.value)} required /></Field>
          <Field label="Amount (₦)"><Input type="number" min="0.01" step="0.01" value={creditAmount} onChange={(event) => setCreditAmount(event.target.value)} required /></Field>
          <Field label="Reason"><Input value={creditReason} onChange={(event) => setCreditReason(event.target.value)} maxLength={500} required /></Field>
          <Button type="submit" loading={creditBusy} disabled={creditBusy}>Credit wallet</Button>
        </form>
      </Panel>
      <Async loading={loading} count={payouts.length} failed={!!error} empty={<EmptyState icon={Wallet} title="No payouts match this filter" description="Try a different status." />}>
        <Panel
          flush
          title={`${payouts.length} ${payouts.length === 1 ? 'payout' : 'payouts'}`}
          description="Paystack payment references are available here for reconciliation; you do not need to look them up in Paystack."
        >
          <Table head={['Amount', 'Status', 'Member', 'Paystack payment reference', 'Created']}>
            {payouts.map((payout) => (
              <tr key={payout.payoutId} className="hover:bg-ink-50">
                <Td className="font-medium tabular-nums text-ink-900">{formatNaira(payout.amountKobo / 100)}</Td>
                <Td><StatusBadge status={payout.status} /></Td>
                <Td className="text-ink-600">
                  <p>{payout.email || 'Member'}</p>
                  <p className="font-mono text-xs text-ink-400">{payout.accountId}</p>
                </Td>
                <Td>
                  <div className="flex items-start gap-2">
                    <p className="break-all font-mono text-xs text-ink-600">{payout.reference}</p>
                    <CopyButton value={payout.reference} />
                  </div>
                  {payout.transferCode && <p className="mt-1 break-all font-mono text-xs text-ink-400">Paystack transfer code: {payout.transferCode}</p>}
                </Td>
                <Td className="text-ink-600">{formatDate(payout.createdAt)}</Td>
              </tr>
            ))}
          </Table>
        </Panel>
      </Async>
      {dialog}
    </section>
  )
}

export function AdminWalletLedgerPage() {
  const [items, setItems] = useState<AdminWalletLedgerEntry[]>([])
  const [accountFilter, setAccountFilter] = useState('')
  const [transactionType, setTransactionType] = useState('')
  const [offset, setOffset] = useState(0)
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const { error, clear, fail, banner } = useFeedback()

  async function load(next = 0, replace = true) {
    setLoading(true)
    try {
      clear()
      const response = await adminApi.walletLedger({
        accountId: accountFilter.trim() || undefined,
        transactionType: transactionType.trim() || undefined,
        limit: 50,
        offset: next,
      })
      setItems((current) => replace ? response.items : [...current, ...response.items])
      setOffset(next)
      setNextOffset(response.nextOffset)
    } catch (e) {
      fail(e, 'Unable to load wallet ledger.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load(0) }, [])

  return (
    <section className="space-y-6">
      <PageHeader title="Wallet ledger" description="Paginated wallet credits and debits with member IDs, status, and admin reasons." />
      {banner}
      <Panel>
        <form className="grid gap-4 md:grid-cols-[1fr_1fr_auto]" onSubmit={(event) => { event.preventDefault(); void load(0) }}>
          <Field label="Member account ID"><Input className="font-mono" value={accountFilter} onChange={(event) => setAccountFilter(event.target.value)} /></Field>
          <Field label="Transaction type"><Input value={transactionType} onChange={(event) => setTransactionType(event.target.value)} placeholder="Optional exact match" /></Field>
          <Button type="submit" loading={loading}>Filter ledger</Button>
        </form>
      </Panel>
      <Async loading={loading && items.length === 0} count={items.length} failed={!!error} empty={<EmptyState icon={Wallet} title="No wallet transactions" description="No ledger entries match those filters." />}>
        <Panel flush title={`${items.length} wallet ${items.length === 1 ? 'entry' : 'entries'}`}>
          <Table head={['Member', 'Type and reason', 'Amount', 'Status', 'Date']}>
            {items.map((item) => (
              <tr key={item.id} className="hover:bg-ink-50">
                <Td>
                  <p className="font-medium text-ink-900">{item.displayName || item.email || 'Member'}</p>
                  <p className="font-mono text-xs text-ink-400">{item.accountId}</p>
                </Td>
                <Td>
                  <p className="font-medium text-ink-900">{humanize(item.transactionType)}</p>
                  <p className="max-w-md break-words text-xs text-ink-500">{item.description}</p>
                </Td>
                <Td className={item.amountKobo < 0 ? 'text-ink-700' : 'font-medium text-success'}>
                  {item.amountKobo < 0 ? '−' : '+'}{formatNaira(Math.abs(item.amountKobo) / 100)}
                </Td>
                <Td><StatusBadge status={item.status} /></Td>
                <Td className="text-ink-600">{formatDate(item.createdAt)}</Td>
              </tr>
            ))}
          </Table>
        </Panel>
      </Async>
      {nextOffset !== null && (
        <div className="flex items-center justify-between text-sm text-ink-500">
          <span>Showing {items.length} entries · page offset {offset}</span>
          <Button variant="outline" loading={loading} onClick={() => void load(nextOffset, false)}>Load more</Button>
        </div>
      )}
    </section>
  )
}

/* ------------------------------------------------------------- Platform audit */

export function AdminAuditEventsPage() {
  const [events, setEvents] = useState<AdminAuditEvent[]>([])
  const [accountId, setAccountId] = useState('')
  const [eventType, setEventType] = useState('')
  const [actorType, setActorType] = useState('')
  const [outcome, setOutcome] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [searched, setSearched] = useState(false)
  const [busy, setBusy] = useState(false)
  const { error, clear, fail, banner } = useFeedback()

  async function load(offset = 0, append = false) {
    setBusy(true)
    try {
      clear()
      const result = await adminApi.auditEvents({
        accountId: accountId.trim() || undefined,
        eventType: eventType.trim() || undefined,
        actorType: actorType || undefined,
        outcome: outcome || undefined,
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
        limit: 50,
        offset,
      })
      setEvents((current) => append ? [...current, ...result.items] : result.items)
      setNextOffset(result.nextOffset)
      setSearched(true)
    } catch (e) {
      fail(e, 'Unable to load audit events.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-6">
      <PageHeader title="Platform audit" description="Search recorded platform events by account or exact event type." />
      <Panel>
        <form className="grid gap-4 md:grid-cols-3 xl:grid-cols-4" onSubmit={(event) => { event.preventDefault(); void load() }}>
          <Field label="Account ID"><Input className="font-mono" placeholder="Optional exact account ID" value={accountId} onChange={(event) => setAccountId(event.target.value)} /></Field>
          <Field label="Event type"><Input className="font-mono" placeholder="Optional exact match" value={eventType} onChange={(event) => setEventType(event.target.value)} /></Field>
          <Field label="Actor type"><Select value={actorType} onChange={(event) => setActorType(event.target.value)}><option value="">All actors</option><option value="user">User</option><option value="admin">Admin</option><option value="system">System</option><option value="anonymous">Anonymous</option></Select></Field>
          <Field label="Outcome"><Select value={outcome} onChange={(event) => setOutcome(event.target.value)}><option value="">All outcomes</option><option value="success">Success</option><option value="failure">Failure</option><option value="denied">Denied</option></Select></Field>
          <Field label="From date"><Input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} /></Field>
          <Field label="To date"><Input type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} /></Field>
          <div className="flex items-end"><Button type="submit" disabled={busy}>{busy ? 'Searching…' : 'Search audit'}</Button></div>
        </form>
      </Panel>
      {banner}
      {!searched ? (
        !error && <EmptyState icon={ScrollText} title="Search the audit log" description="Enter an account ID, an event type, or both to see matching events." />
      ) : (
        <Async loading={false} count={events.length} failed={!!error} empty={<EmptyState icon={ScrollText} title="No matching events" description="Check the account ID and event type, then search again." />}>
          <Panel flush title={`${events.length} ${events.length === 1 ? 'event' : 'events'} · newest first`}>
            <ul className="divide-y divide-ink-100">
              {events.map((event) => {
                const metadata = auditMetadataEntries(event.metadata)
                return (
                  <li key={event.id} className="px-5 py-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-ink-900">{auditEventLabel(event.eventType)}</span>
                        <StatusBadge status={event.outcome} />
                      </div>
                      <span className="text-sm text-ink-500">{formatDate(event.createdAt)}</span>
                    </div>
                    <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                      <div className="min-w-0"><dt className="text-ink-500">Who</dt><dd className="truncate text-ink-900">{event.actorName || humanize(event.actorType)}</dd></div>
                      <div className="min-w-0"><dt className="text-ink-500">Member</dt><dd className="break-all text-ink-900">{event.accountName || 'Platform'}{event.accountId && <span className="block font-mono text-xs text-ink-500">{event.accountId}</span>}</dd></div>
                      <div className="min-w-0"><dt className="text-ink-500">Request ID</dt><dd className="break-all font-mono text-xs text-ink-700">{event.requestId}</dd></div>
                      <div className="min-w-0"><dt className="text-ink-500">Event type</dt><dd className="break-all font-mono text-xs text-ink-700">{event.eventType}</dd></div>
                    </dl>
                    {metadata.length > 0 && (
                      <dl className="mt-3 grid gap-x-6 gap-y-2 rounded-lg bg-ink-50 p-3 text-sm sm:grid-cols-2">
                        {metadata.map((entry) => (
                          <div key={entry.label}>
                            <dt className="text-ink-500">{entry.label}</dt>
                            <dd className="break-words text-ink-900">{entry.value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </li>
                )
              })}
            </ul>
          </Panel>
        </Async>
      )}
      {nextOffset !== null && <div className="flex justify-center"><Button variant="outline" loading={busy} onClick={() => void load(nextOffset, true)}>Load older events</Button></div>}
    </section>
  )
}

/* ----------------------------------------------------------------- Security */

export function AdminSecurityPage() {
  const [mfaEnabled, setMfaEnabled] = useState(false)
  const [secret, setSecret] = useState<string | null>(null)
  const [provisioningUri, setProvisioningUri] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const { clear, notify, fail, banner } = useFeedback()

  async function loadStatus() {
    try { setMfaEnabled((await adminApi.mfaStatus()).enabled) }
    catch (e) { fail(e, 'Unable to load admin security settings.') }
  }

  useEffect(() => { void loadStatus() }, [])

  async function setup() {
    try {
      const result = await adminApi.setupMfa()
      setSecret(result.secret)
      setProvisioningUri(result.provisioningUri)
      clear()
    } catch (e) { fail(e, 'Unable to begin MFA setup.') }
  }

  async function toggleMfa(event: FormEvent) {
    event.preventDefault()
    try {
      const result = mfaEnabled ? await adminApi.disableMfa(code) : await adminApi.enableMfa(code)
      setMfaEnabled(result.enabled)
      setSecret(null)
      setProvisioningUri(null)
      setCode('')
      notify(result.enabled ? 'Authenticator MFA is enabled.' : 'Authenticator MFA is disabled.')
    } catch (e) {
      fail(e, 'Unable to update MFA settings.')
    }
  }

  async function changePassword(event: FormEvent) {
    event.preventDefault()
    try {
      await adminApi.changePassword(currentPassword, newPassword)
      setCurrentPassword('')
      setNewPassword('')
      notify('Password changed. Other active admin sessions were revoked.')
    } catch (e) { fail(e, 'Unable to change password.') }
  }

  return (
    <section className="space-y-6">
      <PageHeader title="Security" description="Protect your admin account with an authenticator app and a strong password." />
      {banner}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Panel
          title="Authenticator MFA"
          description="Require a one-time code from an authenticator app when you sign in."
          actions={<Badge tone={mfaEnabled ? 'success' : 'neutral'}>{mfaEnabled ? 'Enabled' : 'Disabled'}</Badge>}
        >
          <div className="space-y-4">
            {!mfaEnabled && !secret && <Button onClick={() => void setup()}>Set up MFA</Button>}
            {secret && (
              <div className="space-y-3">
                <p className="text-sm text-ink-600">Add this secret to your authenticator app, then enter the 6-digit code it shows.</p>
                <div className="flex items-center justify-between gap-3 rounded-lg bg-ink-50 px-4 py-3">
                  <code className="break-all font-mono text-sm text-ink-900">{secret}</code>
                  <CopyButton value={secret} />
                </div>
                {provisioningUri && (
                  <details className="text-sm">
                    <summary className="cursor-pointer text-primary-700">Show authenticator URI</summary>
                    <p className="mt-2 break-all rounded-lg bg-ink-50 p-3 font-mono text-xs text-ink-600">{provisioningUri}</p>
                  </details>
                )}
              </div>
            )}
            {(mfaEnabled || secret) && (
              <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => void toggleMfa(event)}>
                <Field label="Authenticator code">
                  <Input className="w-40 text-center font-mono tracking-widest" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="000000" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} required />
                </Field>
                <Button type="submit" variant={mfaEnabled ? 'destructive' : 'accent'}>{mfaEnabled ? 'Disable MFA' : 'Enable MFA'}</Button>
              </form>
            )}
            {mfaEnabled && <p className="text-xs text-ink-500">Enter a current code to disable MFA.</p>}
          </div>
        </Panel>
        <Panel title="Change password" description="Other active admin sessions are signed out when you change it.">
          <form className="space-y-4" onSubmit={(event) => void changePassword(event)}>
            <Field label="Current password"><Input type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required /></Field>
            <Field label="New password" hint="At least 14 characters."><Input type="password" autoComplete="new-password" minLength={14} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required /></Field>
            <Button type="submit">Change password</Button>
          </form>
        </Panel>
      </div>
    </section>
  )
}

/* -------------------------------------------------------- Wallet adjustments */

function exactAuditTimestamp(value?: string | null) {
  if (!value) return '—'
  return `${value.replace('T', ' ')}${/[zZ]|[+-]\d\d:\d\d$/.test(value) ? '' : ' UTC'}`
}

export function AdminWalletTopUpIssuesPage() {
  const [items, setItems] = useState<AdminWalletTopUpIssue[]>([])
  const [auditReference, setAuditReference] = useState('')
  const [audit, setAudit] = useState<AdminWalletTopUpAudit | null>(null)
  const [auditBusy, setAuditBusy] = useState(false)
  const [reasons, setReasons] = useState<Record<string, string>>({})
  const [busyReference, setBusyReference] = useState<string | null>(null)
  const reconciliationInProgress = useRef(false)
  const { clear, notify, fail, banner } = useFeedback()
  const { confirm, dialog } = useConfirm()

  async function load() {
    try {
      clear()
      setItems((await adminApi.walletTopUpIssues()).items)
    } catch (e) {
      fail(e, 'Unable to load wallet top-up issues.')
    }
  }

  useEffect(() => { void load() }, [])

  async function inspectPayment(reference: string) {
    const normalized = reference.trim()
    if (!normalized) {
      fail(null, 'Enter a payment reference to inspect.')
      return
    }
    try {
      setAuditBusy(true)
      setAudit(await adminApi.walletTopUpAudit(normalized))
      setAuditReference(normalized)
      clear()
    } catch (e) {
      fail(e, 'Unable to load payment audit details.')
    } finally {
      setAuditBusy(false)
    }
  }

  async function reconcile(issue: AdminWalletTopUpIssue) {
    if (reconciliationInProgress.current) return
    const reason = reasons[issue.reference]?.trim()
    if (!reason || reason.length < 10) {
      fail(null, 'Enter a resolution reason of at least 10 characters.')
      return
    }
    reconciliationInProgress.current = true
    try {
      const approved = await confirm({
        title: `Credit ${formatNaira(issue.amountKobo / 100)}?`,
        description: (
          <>
            This credits the member with the wallet top-up’s requested amount, not the differing amount Paystack reported.
            First confirm the successful charge and its reference directly in Paystack. Reference: <span className="font-mono">{issue.reference}</span>
          </>
        ),
        confirmLabel: 'Credit requested amount',
        tone: 'default',
      })
      if (!approved) return
      setBusyReference(issue.reference)
      const result = await adminApi.reconcileWalletTopUp(issue.reference, reason)
      notify(`Top-up reconciled. New wallet balance: ${formatNaira(result.balanceKobo / 100)}.`)
      setReasons((current) => ({ ...current, [issue.reference]: '' }))
      await load()
    } catch (e) {
      fail(e, 'Unable to reconcile this wallet top-up.')
    } finally {
      setBusyReference(null)
      reconciliationInProgress.current = false
    }
  }

  return (
    <section className="space-y-6">
      <PageHeader
        title="Wallet top-up issues"
        description="Review unresolved Paystack mismatches or inspect any payment reference for its full lifecycle, ledger entries, request evidence, and related sessions."
      />
      {banner}
      <Panel title="Payment audit lookup" description="Enter a Paystack payment reference, including settled payments, to inspect its audit trail.">
        <form
          className="flex flex-col gap-3 sm:flex-row"
          onSubmit={(event) => {
            event.preventDefault()
            void inspectPayment(auditReference)
          }}
        >
          <Input
            aria-label="Payment reference"
            placeholder="flingra_…"
            value={auditReference}
            onChange={(event) => setAuditReference(event.target.value)}
            maxLength={100}
            required
          />
          <Button type="submit" variant="outline" loading={auditBusy}>Inspect payment</Button>
        </form>
      </Panel>
      {audit && (
        <Panel
          title={`Payment audit · ${audit.payment.reference}`}
          description="Timestamps are shown in UTC. Historical requests may not have stored IP or session context."
        >
          <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
            <p><span className="text-ink-500">Member</span><br />{audit.payment.displayName || audit.payment.email || audit.payment.accountId}</p>
            <p><span className="text-ink-500">Payment</span><br />{formatNaira(audit.payment.amountKobo / 100)} {audit.payment.currency} · {humanize(audit.payment.status)}</p>
            <p><span className="text-ink-500">Current wallet balance</span><br />{formatNaira(audit.currentBalanceKobo / 100)}</p>
            <p><span className="text-ink-500">Created (UTC)</span><br /><span className="font-mono text-xs">{exactAuditTimestamp(audit.payment.createdAt)}</span></p>
            <p><span className="text-ink-500">Last updated (UTC)</span><br /><span className="font-mono text-xs">{exactAuditTimestamp(audit.payment.updatedAt)}</span></p>
            <p><span className="text-ink-500">Settled (UTC)</span><br /><span className="font-mono text-xs">{exactAuditTimestamp(audit.payment.settledAt)}</span></p>
            <p className="sm:col-span-2 lg:col-span-3"><span className="text-ink-500">Payment intent ID</span><br /><span className="break-all font-mono text-xs">{audit.payment.id}</span></p>
          </div>

          <div className="mt-5">
            <h3 className="font-semibold text-ink-900">Wallet ledger entries</h3>
            {audit.ledgerEntries.length ? (
              <div className="mt-2 space-y-2">
                {audit.ledgerEntries.map((entry) => (
                  <div key={entry.id} className="rounded-lg border border-ink-100 p-3 text-sm">
                    <p className="font-medium">
                      {formatNaira(entry.amountKobo / 100)} · {humanize(entry.status)} · {
                        entry.matchType === 'intent_id'
                          ? 'direct payment-intent match'
                          : 'legacy amount/time candidate (not a definitive match)'
                      }
                    </p>
                    <p className="mt-1 text-ink-500">{entry.description} · {exactAuditTimestamp(entry.createdAt)}</p>
                    <p className="mt-1 break-all font-mono text-xs text-ink-500">Ledger ID: {entry.id}</p>
                  </div>
                ))}
              </div>
            ) : <p className="mt-2 text-sm text-ink-500">No matching wallet-top-up ledger entry was found.</p>}
          </div>

          <div className="mt-5">
            <h3 className="font-semibold text-ink-900">Payment lifecycle events</h3>
            {audit.events.length ? (
              <div className="mt-2 space-y-2">
                {audit.events.map((event) => (
                  <details key={event.id} className="rounded-lg border border-ink-100 p-3">
                    <summary className="cursor-pointer text-sm font-medium">
                      {humanize(event.eventType)} · {exactAuditTimestamp(event.createdAt)}
                    </summary>
                    <p className="mt-2 text-xs text-ink-500">
                      Actor: {event.actorType}{event.actorEmail ? ` · ${event.actorEmail}` : event.actorId ? ` · ${event.actorId}` : ''}
                      {' · '}Outcome: {humanize(event.outcome)}
                    </p>
                    <p className="mt-1 break-all font-mono text-xs text-ink-500">Request ID: {event.requestId}</p>
                    <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-ink-50 p-2 text-xs text-ink-700">
                      {JSON.stringify(event.metadata, null, 2)}
                    </pre>
                  </details>
                ))}
              </div>
            ) : <p className="mt-2 text-sm text-ink-500">No lifecycle audit events were found for this reference.</p>}
          </div>

          <div className="mt-5">
            <h3 className="font-semibold text-ink-900">Sessions overlapping payment activity</h3>
            <p className="mt-1 text-xs text-ink-500">Time overlap alone does not prove which session initiated the payment. “Linked” means its session ID was captured in a payment event.</p>
            {audit.sessions.length ? (
              <div className="mt-2 space-y-2">
                {audit.sessions.map((session) => (
                  <div key={session.id} className="rounded-lg border border-ink-100 p-3 text-sm">
                    <p className="font-medium">{session.deviceLabel}{session.linkedToPaymentEvent ? ' · linked to payment event' : ' · time overlap only'}</p>
                    <p className="mt-1 text-xs text-ink-500">Started {exactAuditTimestamp(session.createdAt)} · Last active {exactAuditTimestamp(session.lastActiveAt)} · Revoked {exactAuditTimestamp(session.revokedAt)}</p>
                    <p className="mt-1 break-all font-mono text-xs text-ink-500">Session ID: {session.id}</p>
                  </div>
                ))}
              </div>
            ) : <p className="mt-2 text-sm text-ink-500">No session records overlap this payment’s recorded timestamps.</p>}
          </div>
        </Panel>
      )}
      <div className="space-y-3">
        {items.length ? items.map((issue) => (
          <Panel key={issue.reference}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-semibold text-ink-900">{issue.displayName || issue.email || issue.accountId}</h2>
                <p className="mt-1 text-sm text-ink-500">
                  Requested {formatNaira(issue.amountKobo / 100)} {issue.currency} · {formatDate(issue.createdAt)}
                </p>
                <p className="mt-1 text-sm text-ink-600">
                  Paystack reported {issue.providerAmountKobo == null ? 'an unknown amount' : formatNaira(Number(issue.providerAmountKobo) / 100)}
                  {issue.providerCurrency ? ` ${issue.providerCurrency}` : ''}.
                  {` Mismatch: ${issue.mismatches.map(humanize).join(', ') || 'verification details'}.`}
                </p>
                <p className="mt-1 break-all font-mono text-xs text-ink-500">
                  Payment reference: {issue.reference}
                  {issue.providerReference && issue.providerReference !== issue.reference
                    ? ` · Paystack reference: ${issue.providerReference}`
                    : ''}
                </p>
                <p className="mt-1 break-all text-xs text-ink-400">Member account: {issue.accountId}</p>
              </div>
              <Badge tone="warning">Needs review</Badge>
            </div>
            <Button
              className="mt-3"
              size="sm"
              variant="outline"
              loading={auditBusy && auditReference === issue.reference}
              onClick={() => void inspectPayment(issue.reference)}
            >
              View payment audit
            </Button>
            <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
              <Field label="Resolution reason" hint="Saved with the admin audit event; explain the Paystack verification.">
                <Input
                  value={reasons[issue.reference] ?? ''}
                  onChange={(event) => setReasons((current) => ({ ...current, [issue.reference]: event.target.value }))}
                  maxLength={500}
                  required
                />
              </Field>
              <Button
                variant="accent"
                loading={busyReference === issue.reference}
                disabled={busyReference !== null || (reasons[issue.reference]?.trim().length ?? 0) < 10}
                onClick={() => void reconcile(issue)}
              >
                Credit requested amount
              </Button>
            </div>
          </Panel>
        )) : <Panel>No unresolved Paystack top-up issues.</Panel>}
      </div>
      {dialog}
    </section>
  )
}

export function AdminWalletAdjustmentsPage() {
  const [accountId, setAccountId] = useState('')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [ledger, setLedger] = useState<'wallet' | 'call_credits'>('wallet')
  const [busy, setBusy] = useState(false)
  const adjustmentInProgress = useRef(false)
  const { notify, fail, banner } = useFeedback()
  const { confirm, dialog } = useConfirm()

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (adjustmentInProgress.current) return
    const adjustment = Number(amount)
    if (!Number.isFinite(adjustment) || adjustment === 0 || (ledger === 'call_credits' && !Number.isInteger(adjustment)) || !reason.trim()) {
      fail(null, 'Enter a non-zero amount and a reason.')
      return
    }
    const credit = adjustment > 0
    const size = ledger === 'wallet' ? formatNaira(Math.abs(adjustment)) : `${Math.abs(adjustment)} coins`
    adjustmentInProgress.current = true
    try {
      const ok = await confirm({
        title: `${credit ? 'Credit' : 'Debit'} ${size}?`,
        description: <>This will {credit ? 'add to' : 'deduct from'} the balance of <span className="font-mono">{accountId.trim()}</span> and create a ledger entry and an audit event.</>,
        confirmLabel: credit ? 'Record credit' : 'Record debit',
        tone: credit ? 'default' : 'danger',
      })
      if (!ok) return
      setBusy(true)
      try {
        const result = ledger === 'wallet'
        ? await adminApi.adjustWallet(accountId.trim(), amount.trim(), reason.trim())
          : await adminApi.adjustCallCredits(accountId.trim(), adjustment, reason.trim())
        notify(`Adjustment recorded. New balance: ${'balanceKobo' in result ? formatNaira(result.balanceKobo / 100) : `${result.balance} coins`}.`)
        setAmount('')
        setReason('')
      } catch (e) {
        fail(e, 'Unable to adjust wallet.')
      } finally {
        setBusy(false)
      }
    } finally {
      adjustmentInProgress.current = false
    }
  }

  return (
    <section className="space-y-6">
      <PageHeader title="Wallet adjustments" description="Positive amounts credit the member and negative amounts debit. Every adjustment creates a ledger entry and an audit event." />
      {banner}
      <Panel className="max-w-2xl">
        <form className="space-y-5" onSubmit={(event) => void submit(event)}>
          <div>
            <p className="mb-1.5 text-sm font-medium text-ink-900">Balance</p>
            <Segmented
              label="Balance type"
              value={ledger}
              onChange={(value) => { setLedger(value); setAmount('') }}
              options={[{ value: 'wallet', label: 'Wallet (₦)' }, { value: 'call_credits', label: 'Call-credit coins' }]}
            />
          </div>
          <Field label="Member account ID"><Input className="font-mono" value={accountId} onChange={(event) => setAccountId(event.target.value)} required /></Field>
          <Field label={ledger === 'wallet' ? 'Amount (₦)' : 'Amount (coins)'} hint="Use a negative number to debit.">
            <Input type="number" step={ledger === 'wallet' ? '0.01' : '1'} value={amount} onChange={(event) => setAmount(event.target.value)} required />
          </Field>
          <Field label="Reason" hint="Saved with the ledger entry and audit event."><Input value={reason} onChange={(event) => setReason(event.target.value)} required /></Field>
          <Button type="submit" loading={busy} disabled={busy}>{busy ? 'Recording…' : 'Record adjustment'}</Button>
        </form>
      </Panel>
      {dialog}
    </section>
  )
}

/* ---------------------------------------------------------------- Dashboard */

type Stat = { key: string; label: string; icon: LucideIcon; to?: string; roles?: string[] }

const REVIEW = ['super_admin', 'admin', 'reviewer']
const SAFETY = ['super_admin', 'admin', 'safety_admin']
const SUPER = ['super_admin']

const ATTENTION: Stat[] = [
  { key: 'pendingAccountVerifications', label: 'Pending account verifications', icon: UserRound, to: '/admin/reviews', roles: REVIEW },
  { key: 'openSafetyReports', label: 'Open safety reports', icon: ShieldAlert, to: '/admin/safety-reports', roles: SAFETY },
  { key: 'openSafetyReviews', label: 'Open safety reviews', icon: ClipboardCheck, to: '/admin/safety-reviews', roles: SAFETY },
  { key: 'disputedMeetupPayments', label: 'Disputed meetup payments', icon: HeartHandshake, to: '/admin/meetup-disputes', roles: SUPER },
  { key: 'walletTopUpIssues', label: 'Wallet top-up issues', icon: CreditCard, to: '/admin/wallet-top-up-issues', roles: SUPER },
  { key: 'monitoredAccounts', label: 'Monitored accounts', icon: Eye, to: '/admin/monitoring', roles: SUPER },
  { key: 'pendingPayouts', label: 'Pending payouts', icon: Wallet, to: '/admin/payouts', roles: SUPER },
  { key: 'failedPrivacyRequests', label: 'Failed privacy requests', icon: LockKeyhole, to: '/admin/privacy-requests', roles: SUPER },
  { key: 'lockedAdminAccounts', label: 'Locked admin accounts', icon: KeyRound, to: '/admin/admins', roles: SUPER },
]

const LIVE: Stat[] = [
  { key: 'activeLiveStreams', label: 'Active live streams', icon: Radio, to: '/admin/live-streams', roles: SAFETY },
  { key: 'activeCalls', label: 'Active calls', icon: Phone },
]

const OVERVIEW_METRICS: {
  key: string
  label: string
  icon: LucideIcon
  format?: (value: number) => string
  roles?: string[]
}[] = [
  { key: 'registeredMembers', label: 'Total members', icon: Users },
  { key: 'activeAccounts', label: 'Active accounts', icon: UserRound },
  { key: 'activeMembersLast30Days', label: 'Active in last 30 days', icon: Eye },
  { key: 'newMembersLast30Days', label: 'New members · 30 days', icon: ClipboardCheck },
  { key: 'activeVipMembers', label: 'Active VIP members', icon: Gift },
  {
    key: 'walletFundingLast30DaysKobo',
    label: 'Wallet funding · 30 days',
    icon: Wallet,
    format: (kobo) => formatNaira(kobo / 100),
    roles: SUPER,
  },
]

function dashboardCount(summary: AdminDashboardSummary | null, key: string) {
  const value = summary?.[key]
  return typeof value === 'number' ? value : undefined
}

export function AdminDashboardPage() {
  const role = useAdminStore((state) => state.session?.role) ?? ''
  const [summary, setSummary] = useState<AdminDashboardSummary | null>(null)
  const { fail, banner } = useFeedback()

  useEffect(() => {
    adminApi.dashboard().then(setSummary).catch((e) => fail(e, 'Unable to load admin dashboard.'))
  }, [])

  const overviewMetrics = OVERVIEW_METRICS.filter(
    (metric) =>
      (!metric.roles || metric.roles.includes(role)) &&
      (summary === null || dashboardCount(summary, metric.key) !== undefined),
  )
  const attentionStats = ATTENTION.filter(
    (stat) => summary === null || dashboardCount(summary, stat.key) !== undefined,
  )
  const totalAttention = summary
    ? attentionStats.reduce((total, stat) => total + (dashboardCount(summary, stat.key) ?? 0), 0)
    : undefined
  const largestQueue = Math.max(
    1,
    ...attentionStats.map((stat) => dashboardCount(summary, stat.key) ?? 0),
  )
  const activityMetrics = [
    { key: 'postsLast30Days', label: 'Posts · last 30 days', icon: Newspaper },
    { key: 'activeStatuses', label: 'Active statuses', icon: Radio },
    ...LIVE.map(({ key, label, icon }) => ({ key, label, icon })),
  ].filter((metric) => summary === null || dashboardCount(summary, metric.key) !== undefined)
  const signupTrend = summary?.memberSignupsByDay ?? []
  const signupPeak = Math.max(0, ...signupTrend.map((day) => day.count))
  const signupTotal = signupTrend.reduce((total, day) => total + day.count, 0)

  return (
    <section className="space-y-7">
      <PageHeader title="Platform overview" description="Membership, growth, engagement, and operational work across Flingra." />
      {banner}

      {overviewMetrics.length > 0 && (
        <section aria-labelledby="admin-membership-heading" className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 id="admin-membership-heading" className="text-lg font-semibold text-ink-900">Membership</h2>
              <p className="mt-1 text-sm text-ink-500">A snapshot of your community.</p>
            </div>
            <p className="text-xs text-ink-400">Last 30 days</p>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-6">
            {overviewMetrics.map((metric) => {
              const Icon = metric.icon
              const value = dashboardCount(summary, metric.key)
              return (
                <article key={metric.key} className="rounded-2xl border border-sky-100 bg-white p-4 shadow-sm transition-shadow hover:shadow-md">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-medium leading-5 text-ink-500">{metric.label}</p>
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-sky-50 text-primary-700">
                      <Icon className="size-4" aria-hidden="true" />
                    </span>
                  </div>
                  <p className="mt-4 text-2xl font-semibold tabular-nums tracking-tight text-ink-900">
                    {value === undefined ? '—' : metric.format?.(value) ?? value.toLocaleString()}
                  </p>
                </article>
              )
            })}
          </div>
          <p className="text-xs text-ink-400">
            Total members excludes accounts requested for deletion; active members are based on recorded session activity.
          </p>
        </section>
      )}

      <div className="grid gap-4 xl:grid-cols-3">
        {signupTrend.length > 0 && (
          <section
            aria-labelledby="admin-signups-heading"
            className={`rounded-2xl border border-sky-100 bg-white p-5 shadow-sm sm:p-6 ${
              activityMetrics.length > 0 ? 'xl:col-span-2' : 'xl:col-span-3'
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 id="admin-signups-heading" className="text-lg font-semibold text-ink-900">Member growth</h2>
                <p className="mt-1 text-sm text-ink-500">New account registrations per day · last 30 days.</p>
              </div>
              <div className="rounded-xl bg-sky-50 px-3 py-2 text-right">
                <p className="text-lg font-semibold tabular-nums text-primary-800">{signupTotal.toLocaleString()}</p>
                <p className="text-xs text-primary-700">signups · peak {signupPeak}/day</p>
              </div>
            </div>
            <div
              className="mt-6 flex h-44 items-end gap-1 border-b border-sky-100 bg-[linear-gradient(to_bottom,transparent_24%,#e0f2fe_25%,transparent_26%,transparent_49%,#e0f2fe_50%,transparent_51%,transparent_74%,#e0f2fe_75%,transparent_76%)] px-1 sm:h-52"
              role="img"
              aria-label={`Daily member signups for the last 30 days, ${signupTotal} total`}
            >
              {signupTrend.map((day) => (
                <div
                  key={day.date}
                  className="flex h-full min-w-0 flex-1 items-end"
                  title={`${new Date(`${day.date}T00:00:00`).toLocaleDateString()}: ${day.count} signups`}
                >
                  <span
                    className="w-full rounded-t-sm bg-gradient-to-t from-primary-700 to-sky-400 transition-[height] hover:brightness-110"
                    style={{ height: signupPeak === 0 ? '0%' : `${Math.max((day.count / signupPeak) * 100, day.count > 0 ? 3 : 0)}%` }}
                  />
                </div>
              ))}
            </div>
            <div className="mt-2 flex justify-between text-xs text-ink-400">
              <span>{new Date(`${signupTrend[0].date}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
              <span>{new Date(`${signupTrend[signupTrend.length - 1].date}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
            </div>
          </section>
        )}

        {activityMetrics.length > 0 && (
          <section
            aria-labelledby="admin-activity-heading"
            className={`rounded-2xl bg-gradient-to-br from-slate-950 via-blue-950 to-primary-800 p-5 text-white shadow-sm sm:p-6 ${
              signupTrend.length > 0 ? '' : 'xl:col-span-3'
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="admin-activity-heading" className="text-lg font-semibold">Engagement & live activity</h2>
                <p className="mt-1 text-sm text-blue-100/75">Recent activity across the platform.</p>
              </div>
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-white/10 text-sky-200">
                <Radio className="size-4" aria-hidden="true" />
              </span>
            </div>
            <div className="mt-5 grid grid-cols-2 gap-3">
              {activityMetrics.map((metric) => {
                const Icon = metric.icon
                const value = dashboardCount(summary, metric.key)
                return (
                  <article key={metric.key} className="rounded-xl border border-white/10 bg-white/[0.08] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <Icon className="size-4 text-sky-200" aria-hidden="true" />
                      <p className="text-xl font-semibold tabular-nums">{value === undefined ? '—' : value.toLocaleString()}</p>
                    </div>
                    <p className="mt-2 text-xs leading-4 text-blue-100/80">{metric.label}</p>
                  </article>
                )
              })}
            </div>
          </section>
        )}
      </div>

      <section aria-labelledby="admin-queues-heading" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="admin-queues-heading" className="text-lg font-semibold text-ink-900">Needs attention</h2>
            <p className="mt-1 text-sm text-ink-500">Work waiting in each operational queue.</p>
          </div>
          <span className="rounded-full border border-sky-100 bg-white px-3 py-1.5 text-xs font-medium text-ink-600">
            {totalAttention === undefined ? '—' : totalAttention.toLocaleString()} open items · {attentionStats.length} queues
          </span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {attentionStats.map((stat) => {
            const Icon = stat.icon
            const value = dashboardCount(summary, stat.key)
            const hasItems = (value ?? 0) > 0
            const content = (
              <>
                <div className="flex items-start justify-between gap-3">
                  <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${hasItems ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'}`}>
                    <Icon className="size-5" aria-hidden="true" />
                  </span>
                  <span className={`min-w-9 rounded-full px-2.5 py-1 text-center text-sm font-semibold tabular-nums ${hasItems ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700'}`}>
                    {value === undefined ? '—' : value.toLocaleString()}
                  </span>
                </div>
                <p className="mt-4 text-sm font-medium leading-5 text-ink-800">{stat.label}</p>
                <span
                  className="mt-3 block h-1.5 overflow-hidden rounded-full bg-ink-100"
                  role="progressbar"
                  aria-label={`${stat.label} relative queue size`}
                  aria-valuemin={0}
                  aria-valuemax={largestQueue}
                  aria-valuenow={value ?? 0}
                >
                  <span
                    className={`block h-full rounded-full ${hasItems ? 'bg-amber-500' : 'bg-emerald-500'}`}
                    style={{ width: `${((value ?? 0) / largestQueue) * 100}%` }}
                  />
                </span>
              </>
            )
            const href = (stat.roles ?? []).includes(role) ? stat.to : undefined
            return href ? (
              <Link
                key={stat.key}
                to={href}
                className="rounded-2xl border border-sky-100 bg-white p-4 shadow-sm outline-none transition-all hover:-translate-y-0.5 hover:border-primary-200 hover:shadow-md focus-visible:ring-2 focus-visible:ring-primary-500"
              >
                {content}
              </Link>
            ) : (
              <div key={stat.key} className="rounded-2xl border border-sky-100 bg-white p-4 shadow-sm">
                {content}
              </div>
            )
          })}
        </div>
      </section>
    </section>
  )
}

/* ------------------------------------------------------------- Gift catalog */

type Gift = { id: string; name: string; emoji: string; priceKobo: number; active: boolean }

export function AdminGiftCatalogPage() {
  const [gifts, setGifts] = useState<Gift[]>([])
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [emoji, setEmoji] = useState('')
  const [price, setPrice] = useState('')
  const [loading, setLoading] = useState(true)
  const { error, clear, notify, fail, banner } = useFeedback()

  async function load() {
    try {
      clear()
      setGifts((await adminApi.giftCatalog()).items)
    } catch (e) {
      fail(e, 'Unable to load gift catalog.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [])

  async function create(event: FormEvent) {
    event.preventDefault()
    try {
      await adminApi.createGift({ id: id.trim(), name: name.trim(), emoji, priceKobo: Math.round(Number(price) * 100) })
      setId(''); setName(''); setEmoji(''); setPrice('')
      await load()
      notify('Gift added to the catalog.')
    } catch (e) {
      fail(e, 'Unable to create gift.')
    }
  }

  async function toggle(gift: Gift) {
    try {
      await adminApi.updateGift(gift.id, { active: !gift.active })
      await load()
    } catch (e) {
      fail(e, 'Unable to update gift.')
    }
  }

  return (
    <section className="space-y-6">
      <PageHeader title="Gift catalog" description="Gifts members can send. Deactivating a gift hides it without deleting it." />
      <Panel title="Add a gift">
        <form className="grid gap-4 md:grid-cols-[1fr_1.4fr_6rem_9rem_auto] md:items-end" onSubmit={(event) => void create(event)}>
          <Field label="Gift ID"><Input placeholder="sunflower" value={id} onChange={(event) => setId(event.target.value)} required /></Field>
          <Field label="Name"><Input value={name} onChange={(event) => setName(event.target.value)} required /></Field>
          <Field label="Emoji"><Input value={emoji} onChange={(event) => setEmoji(event.target.value)} required /></Field>
          <Field label="Price (₦)"><Input type="number" min="1" step="0.01" value={price} onChange={(event) => setPrice(event.target.value)} required /></Field>
          <Button type="submit">Add gift</Button>
        </form>
      </Panel>
      {banner}
      <Async loading={loading} count={gifts.length} failed={!!error} empty={<EmptyState icon={Gift} title="No gifts yet" description="Add the first gift above." />}>
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {gifts.map((gift) => (
            <li key={gift.id} className={`rounded-xl border border-ink-100 bg-white p-5 ${gift.active ? '' : 'opacity-70'}`}>
              <div className="flex items-start justify-between">
                <span aria-hidden className="text-4xl leading-none">{gift.emoji}</span>
                <Badge tone={gift.active ? 'success' : 'neutral'}>{gift.active ? 'Active' : 'Inactive'}</Badge>
              </div>
              <p className="mt-4 font-medium text-ink-900">{gift.name}</p>
              <p className="font-mono text-xs text-ink-400">{gift.id}</p>
              <div className="mt-4 flex items-center justify-between gap-3">
                <p className="text-lg font-semibold tabular-nums text-ink-900">{formatNaira(gift.priceKobo / 100)}</p>
                <Button size="sm" variant="outline" onClick={() => void toggle(gift)}>{gift.active ? 'Deactivate' : 'Activate'}</Button>
              </div>
            </li>
          ))}
        </ul>
      </Async>
    </section>
  )
}

/* ------------------------------------------------------------ Subscriptions */

export function AdminSubscriptionsPage() {
  const [plans, setPlans] = useState<Awaited<ReturnType<typeof adminApi.subscriptionPlans>>['items']>([])
  const [subscriptions, setSubscriptions] = useState<Awaited<ReturnType<typeof adminApi.subscriptions>>['items']>([])
  const [accountId, setAccountId] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [newPlan, setNewPlan] = useState({ id: '', name: '', durationDays: '', priceNaira: '' })
  const [editingPlan, setEditingPlan] = useState<{ id: string; name: string; durationDays: string; priceNaira: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const { clear, notify, fail, banner } = useFeedback()
  const { confirm, dialog } = useConfirm()

  async function load() {
    try {
      clear()
      const [planResult, subscriptionResult] = await Promise.all([adminApi.subscriptionPlans(), adminApi.subscriptions()])
      setPlans(planResult.items)
      setSubscriptions(subscriptionResult.items)
    } catch (e) {
      fail(e, 'Unable to load subscription data.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [])

  async function updatePlan(id: string, active: boolean) {
    try { await adminApi.updateSubscriptionPlan(id, { active }); await load() }
    catch (e) { fail(e, 'Unable to update subscription plan.') }
  }

  async function createPlan(event: FormEvent) {
    event.preventDefault()
    const durationDays = Number(newPlan.durationDays)
    const priceNaira = Number(newPlan.priceNaira)
    if (!Number.isInteger(durationDays) || durationDays < 1 || !Number.isFinite(priceNaira) || priceNaira < 0) {
      fail(null, 'Enter a positive whole number of days and a valid non-negative price.')
      return
    }
    try {
      await adminApi.createSubscriptionPlan({
        id: newPlan.id.trim().toLowerCase().replace(/\s+/g, '-'),
        name: newPlan.name.trim(),
        durationDays,
        priceKobo: Math.round(priceNaira * 100),
      })
      setNewPlan({ id: '', name: '', durationDays: '', priceNaira: '' })
      await load()
      notify('Subscription plan created.')
    } catch (e) {
      fail(e, 'Unable to create subscription plan.')
    }
  }

  async function savePlan(event: FormEvent) {
    event.preventDefault()
    if (!editingPlan) return
    const durationDays = Number(editingPlan.durationDays)
    const priceNaira = Number(editingPlan.priceNaira)
    if (!Number.isInteger(durationDays) || durationDays < 1 || !Number.isFinite(priceNaira) || priceNaira < 0) {
      fail(null, 'Enter a positive whole number of days and a valid non-negative price.')
      return
    }
    try {
      await adminApi.updateSubscriptionPlan(editingPlan.id, {
        name: editingPlan.name.trim(),
        durationDays,
        priceKobo: Math.round(priceNaira * 100),
      })
      setEditingPlan(null)
      await load()
      notify('Subscription plan updated.')
    } catch (e) {
      fail(e, 'Unable to update subscription plan.')
    }
  }

  async function archivePlan(id: string, name: string) {
    const approved = await confirm({
      title: `Archive ${name}?`,
      description: 'The plan will no longer be offered for new purchases. Existing member access and purchase history remain unchanged.',
      confirmLabel: 'Archive plan',
      tone: 'danger',
    })
    if (!approved) return
    try {
      await adminApi.archiveSubscriptionPlan(id)
      await load()
      notify('Subscription plan archived.')
    } catch (e) {
      fail(e, 'Unable to archive subscription plan.')
    }
  }

  async function grantVip(event: FormEvent) {
    event.preventDefault()
    try {
      await adminApi.updateUserSubscription(accountId.trim(), 'vip', new Date(expiresAt).toISOString(), 'VIP access granted by administrator')
      setAccountId('')
      setExpiresAt('')
      await load()
      notify('VIP access granted.')
    } catch (e) {
      fail(e, 'Unable to update member subscription.')
    }
  }

  async function revokeVip(targetId: string, name: string) {
    const ok = await confirm({ title: `Revoke VIP for ${name}?`, description: 'The member returns to the free plan immediately.', confirmLabel: 'Revoke VIP', tone: 'danger' })
    if (!ok) return
    try {
      await adminApi.updateUserSubscription(targetId, 'free', null, 'VIP access revoked by administrator')
      await load()
      notify('VIP access revoked.')
    } catch (e) {
      fail(e, 'Unable to update member subscription.')
    }
  }

  return (
    <section className="space-y-6">
      <PageHeader title="Subscriptions" description="Manage VIP plans and grant or revoke access for individual members." />
      {banner}
      <Panel title="Create plan" description="New plans are available for purchase as soon as they are active.">
        <form className="grid gap-4 md:grid-cols-5 md:items-end" onSubmit={(event) => void createPlan(event)}>
          <Field label="Plan ID"><Input value={newPlan.id} onChange={(event) => setNewPlan((value) => ({ ...value, id: event.target.value }))} pattern="[a-z0-9-]{1,64}" required /></Field>
          <Field label="Name"><Input value={newPlan.name} onChange={(event) => setNewPlan((value) => ({ ...value, name: event.target.value }))} maxLength={100} required /></Field>
          <Field label="Duration (days)"><Input type="number" min="1" max="3650" step="1" value={newPlan.durationDays} onChange={(event) => setNewPlan((value) => ({ ...value, durationDays: event.target.value }))} required /></Field>
          <Field label="Price (₦)"><Input type="number" min="0" step="0.01" value={newPlan.priceNaira} onChange={(event) => setNewPlan((value) => ({ ...value, priceNaira: event.target.value }))} required /></Field>
          <Button type="submit">Create plan</Button>
        </form>
      </Panel>
      <Panel flush title="Plans">
        {loading ? <p className="px-5 py-6 text-sm text-ink-500">Loading plans…</p> : (
          <Table head={['Plan', 'Duration', 'Price', 'Status', 'Actions']} actions>
            {plans.map((plan) => (
              <tr key={plan.id} className="hover:bg-ink-50">
                <Td><p className="font-medium text-ink-900">{plan.name}</p><p className="font-mono text-xs text-ink-400">{plan.id}</p></Td>
                <Td className="text-ink-600">{plan.durationDays} days</Td>
                <Td className="tabular-nums text-ink-600">{formatNaira(plan.priceKobo / 100)}</Td>
                <Td><Badge tone={plan.active ? 'success' : 'neutral'}>{plan.active ? 'Active' : 'Inactive'}</Badge></Td>
                <Td right><div className="flex justify-end gap-2">
                  <Button size="sm" variant="outline" onClick={() => setEditingPlan({ id: plan.id, name: plan.name, durationDays: String(plan.durationDays), priceNaira: String(plan.priceKobo / 100) })}>Edit</Button>
                  <Button size="sm" variant="outline" onClick={() => void updatePlan(plan.id, !plan.active)}>{plan.active ? 'Deactivate' : 'Activate'}</Button>
                  {plan.active && <Button size="sm" variant="destructive" onClick={() => void archivePlan(plan.id, plan.name)}>Archive</Button>}
                </div></Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
      <Dialog
        open={editingPlan !== null}
        onClose={() => setEditingPlan(null)}
        title="Edit subscription plan"
        description="Changes to price and duration affect new purchases; existing member access is not changed."
      >
        {editingPlan && (
          <form className="space-y-4" onSubmit={(event) => void savePlan(event)}>
            <Field label="Plan ID"><Input value={editingPlan.id} disabled /></Field>
            <Field label="Name"><Input value={editingPlan.name} onChange={(event) => setEditingPlan((current) => current && ({ ...current, name: event.target.value }))} maxLength={100} required /></Field>
            <Field label="Duration (days)"><Input type="number" min="1" max="3650" step="1" value={editingPlan.durationDays} onChange={(event) => setEditingPlan((current) => current && ({ ...current, durationDays: event.target.value }))} required /></Field>
            <Field label="Price (₦)"><Input type="number" min="0" step="0.01" value={editingPlan.priceNaira} onChange={(event) => setEditingPlan((current) => current && ({ ...current, priceNaira: event.target.value }))} required /></Field>
            <div className="flex justify-end gap-2"><Button type="button" variant="outline" onClick={() => setEditingPlan(null)}>Cancel</Button><Button type="submit">Save changes</Button></div>
          </form>
        )}
      </Dialog>
      <Panel title="Grant VIP" description="Gives a member VIP access until the date you choose.">
        <form className="grid gap-4 md:grid-cols-[1fr_1fr_auto] md:items-end" onSubmit={(event) => void grantVip(event)}>
          <Field label="Member account ID"><Input className="font-mono" value={accountId} onChange={(event) => setAccountId(event.target.value)} required /></Field>
          <Field label="VIP expires"><Input type="datetime-local" value={expiresAt} onChange={(event) => setExpiresAt(event.target.value)} required /></Field>
          <Button type="submit">Grant VIP</Button>
        </form>
      </Panel>
      <div className="space-y-3">
        <h2 className="text-sm font-semibold text-ink-900">Current VIP members</h2>
        <Async loading={loading} count={subscriptions.length} empty={<EmptyState icon={Users} title="No VIP members" description="Members with VIP access will appear here." />}>
          <Panel flush>
            <Table head={['Member', 'Expires', 'Actions']} actions>
              {subscriptions.map((subscription) => {
                const name = subscription.displayName || subscription.email || subscription.accountId
                return (
                  <tr key={subscription.accountId} className="hover:bg-ink-50">
                    <Td>
                      <p className="font-medium text-ink-900">{name}</p>
                      {subscription.displayName && <p className="text-ink-500">{subscription.email || subscription.accountId}</p>}
                    </Td>
                    <Td className="text-ink-600">{formatDate(subscription.expiresAt) === '—' ? 'Not set' : formatDate(subscription.expiresAt)}</Td>
                    <Td right><Button size="sm" variant="outline" onClick={() => void revokeVip(subscription.accountId, name)}>Revoke VIP</Button></Td>
                  </tr>
                )
              })}
            </Table>
          </Panel>
        </Async>
      </div>
      {dialog}
    </section>
  )
}

/* ------------------------------------------------------------- Live streams */

function AdminLiveMonitor({ streamId }: { streamId: string }) {
  const videoRef = useRef<HTMLDivElement>(null)
  const [videoTrack, setVideoTrack] = useState<IRemoteVideoTrack | null>(null)
  const [connectionState, setConnectionState] = useState<'connecting' | 'connected' | 'failed'>('connecting')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    let client: IAgoraRTCClient | null = null
    const audioTracks = new Set<IRemoteAudioTrack>()

    async function connect() {
      try {
        const [{ default: AgoraRTC }, credentials] = await Promise.all([import('agora-rtc-sdk-ng'), adminApi.liveMonitorToken(streamId)])
        if (cancelled) return
        client = AgoraRTC.createClient({ mode: 'live', codec: 'vp8' })
        await client.setClientRole('audience')
        client.on('user-published', async (user, mediaType) => {
          await client?.subscribe(user, mediaType)
          if (mediaType === 'video' && user.videoTrack) setVideoTrack(user.videoTrack)
          if (mediaType === 'audio' && user.audioTrack) {
            audioTracks.add(user.audioTrack)
            user.audioTrack.play()
          }
        })
        client.on('user-unpublished', (user, mediaType) => {
          if (mediaType === 'video' && user.videoTrack) {
            user.videoTrack.stop()
            setVideoTrack((current) => current === user.videoTrack ? null : current)
          }
          if (mediaType === 'audio' && user.audioTrack) {
            user.audioTrack.stop()
            audioTracks.delete(user.audioTrack)
          }
        })
        client.on('connection-state-change', (state) => {
          if (state !== 'DISCONNECTED') return
          if (!cancelled) {
            setConnectionState('failed')
            setError('The live media connection ended.')
          }
        })
        client.on('token-privilege-will-expire', async () => {
          try {
            const refreshed = await adminApi.liveMonitorToken(streamId)
            await client?.renewToken(refreshed.token)
          } catch (error) {
            if (!cancelled) {
              setConnectionState('failed')
              setError(error instanceof Error ? error.message : 'Could not renew the monitor token.')
            }
          }
        })
        await client.join(credentials.appId, credentials.channelName, credentials.token, credentials.uid)
        if (!cancelled) setConnectionState('connected')
      } catch (e) {
        if (!cancelled) {
          setConnectionState('failed')
          setError(e instanceof Error ? e.message : 'Unable to connect to the live stream.')
        }
        client?.removeAllListeners()
        void client?.leave().catch(() => {})
      }
    }

    void connect()
    return () => {
      cancelled = true
      client?.removeAllListeners()
      audioTracks.forEach((track) => track.stop())
      void client?.leave().catch(() => {})
    }
  }, [streamId])

  useEffect(() => {
    if (!videoTrack || !videoRef.current) return
    videoTrack.play(videoRef.current)
    return () => videoTrack.stop()
  }, [videoTrack])

  return (
    <div className="space-y-2">
      <div className="relative aspect-video overflow-hidden rounded-xl bg-ink-950">
        <div ref={videoRef} className="size-full [&_video]:size-full [&_video]:object-contain" />
        {connectionState === 'connecting' && <p className="absolute inset-0 grid place-items-center text-sm text-white">Connecting to live video…</p>}
        {connectionState === 'connected' && !videoTrack && <p className="absolute inset-0 grid place-items-center text-sm text-white">Waiting for the streamer’s camera…</p>}
        {error && <p role="alert" className="absolute inset-x-0 bottom-0 bg-red-950/90 p-3 text-sm text-white">{error}</p>}
      </div>
      <p className="text-xs text-ink-500">Live monitor · read-only</p>
    </div>
  )
}

export function AdminLiveStreamsPage() {
  const [streams, setStreams] = useState<Awaited<ReturnType<typeof adminApi.liveStreams>>['items']>([])
  const [loading, setLoading] = useState(true)
  const [monitoring, setMonitoring] = useState<string | null>(null)
  const [warningReasons, setWarningReasons] = useState<Record<string, string>>({})
  const { error, clear, notify, fail, banner } = useFeedback()
  const { confirm, dialog } = useConfirm()

  async function load(showLoading = true) {
    try {
      if (showLoading) clear()
      setStreams((await adminApi.liveStreams()).items)
    } catch (e) {
      fail(e, 'Unable to load live streams.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => { void load(false) }, 5000)
    return () => window.clearInterval(timer)
  }, [])

  async function end(streamId: string, title: string) {
    const ok = await confirm({ title: `End “${title}”?`, description: 'The stream ends and connected Flingra clients will disconnect as the server status updates. The action is audited.', confirmLabel: 'End stream', tone: 'danger' })
    if (!ok) return
    try {
      await adminApi.endLiveStream(streamId)
      await load()
      notify('Stream ended.')
    } catch (e) {
      fail(e, 'Unable to end live stream.')
    }
  }

  async function sendWarning(streamId: string, severity: 'warning' | 'violation') {
    const reason = warningReasons[streamId]?.trim()
    if (!reason) {
      fail(null, 'Enter a reason before sending a warning.')
      return
    }
    try {
      await adminApi.warnLiveStream(streamId, severity, reason)
      setWarningReasons((current) => ({ ...current, [streamId]: '' }))
      notify(`${severity === 'violation' ? 'Violation warning' : 'Warning'} sent to the live room.`)
    } catch (e) {
      fail(e, 'Unable to send the live warning.')
    }
  }

  async function changeHostStatus(stream: { streamId: string; hostId: string; hostName: string | null; title: string }, status: 'suspended' | 'banned') {
    const name = stream.hostName || 'this member'
    const action = status === 'banned' ? 'ban' : 'suspend'
    const ok = await confirm({
      title: `${status === 'banned' ? 'Ban' : 'Suspend'} ${name}?`,
      description: `This will end “${stream.title || 'Untitled stream'}” and ${action} the host’s account.`,
      confirmLabel: status === 'banned' ? 'End and ban' : 'End and suspend',
      tone: 'danger',
    })
    if (!ok) return
    try {
      await adminApi.endLiveStream(stream.streamId)
      await adminApi.setUserStatus(stream.hostId, status, `Live stream moderation: ${status} by administrator`)
      setMonitoring((current) => current === stream.streamId ? null : current)
      await load()
      notify(`${name} was ${status} and their stream was ended.`)
    } catch (e) {
      fail(e, `Unable to ${action} the host.`)
    }
  }

  return (
    <section className="space-y-6">
      <PageHeader title="Live streams" description="Monitor live video and audio, send warnings into the room, or take account action. The list refreshes automatically." />
      {banner}
      <Async loading={loading} count={streams.length} failed={!!error} empty={<EmptyState icon={Radio} title="No active streams" description="Streams that are live right now will appear here." />}>
        <div className="space-y-4">
            {streams.map((stream) => {
              const title = stream.title || 'Untitled stream'
              return (
                <Panel key={stream.streamId} flush title={`${stream.hostName || 'Member'} · ${title}`} actions={<Badge tone="danger">Live now</Badge>}>
                  <div className="space-y-4 p-5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-sm text-ink-500">Started {formatDate(stream.startedAt)}</p>
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" onClick={() => setMonitoring((current) => current === stream.streamId ? null : stream.streamId)}>
                          {monitoring === stream.streamId ? 'Stop monitoring' : 'Monitor live'}
                        </Button>
                        <Button size="sm" variant="destructive" onClick={() => void end(stream.streamId, title)}>End stream</Button>
                        <Button size="sm" variant="outline" onClick={() => void changeHostStatus(stream, 'suspended')}>Suspend host</Button>
                        <Button size="sm" variant="destructive" onClick={() => void changeHostStatus(stream, 'banned')}>Ban host</Button>
                      </div>
                    </div>
                    {monitoring === stream.streamId && <AdminLiveMonitor streamId={stream.streamId} />}
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Input
                        aria-label={`Warning reason for ${stream.hostName || 'stream'}`}
                        placeholder="Describe the issue for the streamer"
                        value={warningReasons[stream.streamId] ?? ''}
                        onChange={(event) => setWarningReasons((current) => ({ ...current, [stream.streamId]: event.target.value }))}
                      />
                      <Button size="sm" variant="outline" onClick={() => void sendWarning(stream.streamId, 'warning')}>Send warning</Button>
                      <Button size="sm" variant="destructive" onClick={() => void sendWarning(stream.streamId, 'violation')}>Violation warning</Button>
                    </div>
                  </div>
                </Panel>
              )
            })}
        </div>
      </Async>
      {dialog}
    </section>
  )
}

/* ------------------------------------------------------------------ Content */

export function AdminContentPage() {
  const role = useAdminStore((state) => state.session?.role)
  const [posts, setPosts] = useState<Awaited<ReturnType<typeof adminApi.contentPosts>>['items']>([])
  const [statuses, setStatuses] = useState<Awaited<ReturnType<typeof adminApi.contentStatuses>>['items']>([])
  const [tab, setTab] = useState<'posts' | 'statuses'>('posts')
  const [loading, setLoading] = useState(true)
  const { error, clear, notify, fail, banner } = useFeedback()
  const { confirm, dialog } = useConfirm()

  async function load() {
    try {
      clear()
      const [postResult, statusResult] = await Promise.all([adminApi.contentPosts(), adminApi.contentStatuses()])
      setPosts(postResult.items)
      setStatuses(statusResult.items)
    } catch (e) {
      fail(e, 'Unable to load member content.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [])

  async function remove(kind: 'post' | 'status', id: string) {
    const ok = await confirm({ title: `Remove this ${kind}?`, description: `The ${kind} will no longer be visible to members.`, confirmLabel: `Remove ${kind}`, tone: 'danger' })
    if (!ok) return
    try {
      await (kind === 'post' ? adminApi.removePost(id) : adminApi.removeStatus(id))
      await load()
      notify(`${humanize(kind)} removed.`)
    } catch (e) {
      fail(e, `Unable to remove ${kind}.`)
    }
  }

  return (
    <section className="space-y-6">
      <PageHeader
        title="Content"
        description="Remove member posts and statuses that break the community rules."
        actions={
          <Segmented
            label="Content type"
            value={tab}
            onChange={setTab}
            options={[{ value: 'posts', label: `Posts (${posts.length})` }, { value: 'statuses', label: `Statuses (${statuses.length})` }]}
          />
        }
      />
      {banner}
      {tab === 'posts' ? (
        <Async loading={loading} count={posts.length} failed={!!error} empty={<EmptyState icon={Newspaper} title="No posts" description="Member posts will appear here." />}>
          <Panel flush>
            <ul className="divide-y divide-ink-100">
              {posts.map((post) => (
                <li key={post.postId} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-ink-900">{post.authorName || post.authorId}</p>
                    <p className="mt-0.5 line-clamp-2 text-sm text-ink-600">{post.caption || 'No caption'}</p>
                    <p className="mt-1 text-xs text-ink-500">{formatDate(post.createdAt)}</p>
                    {role === 'super_admin' && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {(post.photos ?? []).map((photo) => {
                          const mediaId = /^\/media\/([0-9a-f]{32})$/.exec(photo)?.[1]
                          return mediaId ? <img key={mediaId} src={adminApi.userMediaUrl(post.authorId, mediaId)} alt="Post upload" className="size-24 rounded-lg bg-ink-50 object-cover" loading="lazy" /> : null
                        })}
                        {post.videoUrl && (() => {
                          const mediaId = /^\/media\/([0-9a-f]{32})$/.exec(post.videoUrl)?.[1]
                          return mediaId ? <video key={mediaId} src={adminApi.userMediaUrl(post.authorId, mediaId)} controls playsInline preload="metadata" className="aspect-video w-48 rounded-lg bg-ink-900" /> : null
                        })()}
                      </div>
                    )}
                  </div>
                  <Button size="sm" variant="destructive" onClick={() => void remove('post', post.postId)}>Remove post</Button>
                </li>
              ))}
            </ul>
          </Panel>
        </Async>
      ) : (
        <Async loading={loading} count={statuses.length} failed={!!error} empty={<EmptyState icon={Newspaper} title="No statuses" description="Active member statuses will appear here." />}>
          <Panel flush>
            <ul className="divide-y divide-ink-100">
              {statuses.map((status) => (
                <li key={status.statusId} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-medium text-ink-900">{status.authorName || status.authorId}</p>
                      <Badge>{humanize(status.mediaKind)}</Badge>
                    </div>
                    <p className="mt-1 text-xs text-ink-500">Expires {formatDate(status.expiresAt)}</p>
                    {role === 'super_admin' && status.mediaUrl && (() => {
                      const mediaId = /^\/media\/([0-9a-f]{32})$/.exec(status.mediaUrl)?.[1]
                      if (!mediaId) return null
                      const src = adminApi.userMediaUrl(status.authorId, mediaId)
                      return status.mediaKind === 'video'
                        ? <video src={src} controls playsInline preload="metadata" className="mt-3 aspect-video w-64 rounded-lg bg-ink-900" />
                        : <img src={src} alt="Status upload" className="mt-3 size-36 rounded-lg bg-ink-50 object-cover" loading="lazy" />
                    })()}
                  </div>
                  <Button size="sm" variant="destructive" onClick={() => void remove('status', status.statusId)}>Remove status</Button>
                </li>
              ))}
            </ul>
          </Panel>
        </Async>
      )}
      {dialog}
    </section>
  )
}