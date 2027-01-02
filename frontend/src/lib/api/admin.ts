import { ApiError } from './types'
import type { PhotoPostPricing } from './types'
import { API_BASE_URL, fetchWithNetworkRetry, pollingApiUrl } from './client'

let csrfToken: string | null = null

export type AdminRole = 'super_admin' | 'admin' | 'reviewer' | 'safety_admin' | 'auditor'
export type AdminPermission =
  | 'dashboard' | 'members' | 'verification_review' | 'safety_reports' | 'safety_reviews'
  | 'content_moderation' | 'live_stream_moderation' | 'meetup_disputes' | 'account_monitoring'
  | 'audit_read' | 'platform_audit' | 'finance_read' | 'finance_manage' | 'subscriptions'
  | 'gift_catalog' | 'privacy_requests' | 'admin_accounts'
export interface AdminSession { adminId: string; email: string; role: AdminRole; permissions: AdminPermission[] }
export interface AdminAccount { adminId: string; email: string; role: AdminRole; permissions: AdminPermission[]; disabled: boolean; createdAt: string }
export interface ReviewItem {
  reviewId: string
  type: 'account-verification'
  accountId: string
  displayName: string | null
  status: string
  profileStatus: string
  documentStatus: string
  documentType: string | null
  createdAt: string
}
export interface ReviewDetails {
  reviewId: string
  type: 'account-verification'
  accountId: string
  displayName: string
  bio: string
  photos: string[]
  area: string
  identity: string
  dateOfBirth: string
  contact: string
  accountStatus: string
  profileStatus: string
  documentStatus: string
  documentType: string | null
  contentType: string
  sizeBytes: number
  documentSubmittedAt: string
}
export interface SafetyReviewItem {
  reviewId: string
  sourceType: string
  sourceId: string
  targetId: string
  targetName: string | null
  requesterId: string
  requesterName: string | null
  reason: string
  status: string
  createdAt: string
}
export interface MeetupDisputeItem {
  id: string
  payerId: string
  payerName: string
  recipientId: string
  recipientName: string
  amountNaira: number
  reason: string
  openedBy: string
  createdAt: string
  updatedAt: string
  payerConfirmedAt: string | null
  recipientConfirmedAt: string | null
  scheduledAt: string | null
  venue: string | null
}

export interface MeetupEscrowReleaseItem {
  id: string
  payerName: string
  recipientName: string
  amountNaira: number
  createdAt: string
  payerConfirmedAt: string
  recipientConfirmedAt: string
  scheduledAt: string
  venue: string
}

export type PayoutDeductionId = 'vat' | 'transfer_fee' | 'app_fee' | 'other'
export type PayoutDeductionMode = 'percentage' | 'fixed'

export interface PayoutDeduction {
  id: PayoutDeductionId
  enabled: boolean
  mode: PayoutDeductionMode
  value: number
}

export interface PayoutDeductionSettings {
  charges: PayoutDeduction[]
}

export interface AdminUser {
  accountId: string
  email: string | null
  displayName: string | null
  accountStatus: string
  emailVerified: boolean
  moderationStatus: string | null
  documentVerification: string | null
  monitoringEnabled: boolean
  createdAt: string
}

export interface AdminUserDetails extends AdminUser {
  contact: string
  identifierType: string
  dateOfBirth: string
  gender: string
  emergencyContactName: string
  emergencyContactPhone: string
  termsVersion: string
  privacyVersion: string
  username: string | null
  bio: string
  ageRange: string
  area: string
  interests: string[]
  identity: string
  showIdentity: boolean | null
  discoverableBy: string
  wantsToDiscover: string
  onboardingComplete: boolean | null
  documentType: string | null
  subscriptionTier: string | null
  vipExpiresAt: string | null
  updatedAt: string
}

export interface AdminUserWallet {
  walletBalanceKobo: number
  callCreditBalance: number
  walletSpentKobo: number
  callCreditsSpent: number
  transactions: Array<{
    ledger: 'wallet' | 'call credits'
    transactionType: string
    amount: number
    description: string
    status: string
    createdAt: string
  }>
}

export interface AdminUserConversation {
  threadId: string
  otherDisplayName: string
  lastMessageAt: string
  messageCount: number
}

export interface AdminReviewedMessage {
  id: string
  authorId: string
  authorDisplayName: string
  text: string
  attachment: {
    type: 'image' | 'video' | 'file'
    name: string
    mediaId: string | null
    ownerAccountId: string
  } | null
  paymentId: string | null
  createdAt: string
}

export interface AdminUserMedia {
  mediaId: string
  purpose: string
  contentType: string
  sizeBytes: number
  createdAt: string
}

export interface AdminSafetyReport {
  reportId: string
  reporterId: string
  reporterName: string | null
  targetId: string
  targetName: string | null
  reason: string
  description: string | null
  status: string
  createdAt: string
}

export interface AdminPrivacyRequest {
  requestId: string
  accountId: string
  email: string | null
  requestType: string
  status: string
  createdAt: string
  updatedAt: string
}

export interface AdminPayout {
  payoutId: string
  accountId: string
  email: string | null
  reference: string
  amountKobo: number
  status: string
  transferCode: string | null
  createdAt: string
  updatedAt: string
}

export interface AdminPayoutProcessingControl {
  enabled: boolean
  reason: string | null
  updatedByAdminId: string | null
  updatedAt: string
  deferredWebhookCount: number
}

export interface AdminWalletTopUpIssue {
  reference: string
  accountId: string
  email: string | null
  displayName: string | null
  amountKobo: number
  currency: string
  status: string
  mismatches: string[]
  providerAmountKobo: number | string | null
  providerCurrency: string | null
  providerReference: string | null
  createdAt: string
}

export interface AdminWalletTopUpAudit {
  payment: {
    id: string
    reference: string
    accountId: string
    email: string | null
    displayName: string | null
    amountKobo: number
    currency: string
    status: string
    createdAt: string
    updatedAt: string
    settledAt: string | null
    verificationDetails: Record<string, unknown> | null
  }
  currentBalanceKobo: number
  ledgerEntries: Array<{
    id: string
    amountKobo: number
    description: string
    status: string
    createdAt: string
    matchType: 'intent_id' | 'legacy_amount_and_time_candidate'
  }>
  events: Array<{
    id: string
    eventType: string
    actorType: string
    actorId: string | null
    actorEmail: string | null
    outcome: string
    requestId: string
    metadata: Record<string, unknown>
    createdAt: string
  }>
  sessions: Array<{
    id: string
    deviceLabel: string
    createdAt: string
    lastActiveAt: string | null
    expiresAt: string
    revokedAt: string | null
    linkedToPaymentEvent: boolean
  }>
}

export interface AdminAuditEvent {
  id: string
  eventType: string
  actorType: string
  actorId: string | null
  accountId: string | null
  outcome: string
  requestId: string
  metadata: unknown
  createdAt: string
  actorName?: string | null
  accountName?: string | null
}

export interface AdminWalletLedgerEntry {
  id: string
  accountId: string
  email: string | null
  displayName: string | null
  transactionType: string
  amountKobo: number
  description: string
  status: string
  createdAt: string
}

export interface AdminMonitoredAccount {
  accountId: string
  email: string | null
  displayName: string | null
  reason: string
  setByAdminId: string
  startedAt: string
  lastAction: {
    method?: string
    route?: string
    statusCode?: number
    durationMs?: number
    clientIp?: string
    userAgent?: string | null
    sessionId?: string
    deviceLabel?: string
  } | null
  lastActionAt: string | null
}

export interface AdminMonitoredAction {
  id: string
  outcome: string
  requestId: string
  createdAt: string
  metadata: {
    method?: string
    route?: string
    statusCode?: number
    durationMs?: number
    clientIp?: string
    userAgent?: string | null
    sessionId?: string
    deviceLabel?: string
  }
}

export interface AdminSignupDay {
  date: string
  count: number
}

export interface AdminDashboardSummary {
  [key: string]: number | AdminSignupDay[] | undefined
  memberSignupsByDay?: AdminSignupDay[]
}

function csrfHeaders(): HeadersInit {
  if (csrfToken) return { 'X-CSRF-Token': csrfToken }
  const token = document.cookie.split('; ').find((cookie) => cookie.startsWith('flingra_admin_csrf='))?.split('=').slice(1).join('=')
  return token ? { 'X-CSRF-Token': decodeURIComponent(token) } : {}
}

export async function adminRequest<T>(
  path: string,
  init: RequestInit = {},
  retryCsrf = true,
  polling = false,
): Promise<T> {
  if (!API_BASE_URL) throw new ApiError('API_NOT_CONFIGURED', 'The frontend API URL is not configured.')
  const headers = new Headers(init.headers)
  headers.set('Accept', 'application/json')
  if (init.method && init.method !== 'GET') Object.entries(csrfHeaders()).forEach(([key, value]) => headers.set(key, value))
  const requestUrl = polling ? pollingApiUrl(path) : `${API_BASE_URL}${path}`
  const response = await fetchWithNetworkRetry(requestUrl, { ...init, credentials: 'include', headers })
  const responseCsrfToken = response.headers.get('X-CSRF-Token')
  if (responseCsrfToken) csrfToken = responseCsrfToken
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null
    if (retryCsrf && body?.error?.code === 'CSRF_FAILED') {
      await adminRequest('/admin/auth/session', {}, false)
      return adminRequest<T>(path, init, false, polling)
    }
    throw new ApiError(body?.error?.code ?? 'REQUEST_FAILED', body?.error?.message ?? 'The request could not be completed.')
  }
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

export async function getPayoutDeductionSettings(): Promise<PayoutDeductionSettings> {
  return adminRequest<PayoutDeductionSettings>('/admin/payout-deductions')
}

export async function savePayoutDeductionSettings(
  settings: PayoutDeductionSettings,
): Promise<PayoutDeductionSettings> {
  return adminRequest<PayoutDeductionSettings>('/admin/payout-deductions', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  })
}

export async function getAdminPhotoPostPricing(): Promise<PhotoPostPricing> {
  return adminRequest<PhotoPostPricing>('/admin/photo-post-pricing')
}

export async function saveAdminPhotoPostPricing(
  pricing: PhotoPostPricing,
): Promise<PhotoPostPricing> {
  return adminRequest<PhotoPostPricing>('/admin/photo-post-pricing', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(pricing),
  })
}

export function adminMediaUrl(path: string): string {
  if (!API_BASE_URL) throw new ApiError('API_NOT_CONFIGURED', 'The frontend API URL is not configured.')
  return `${API_BASE_URL}${path}`
}

export const adminApi = {
  login: (body: { email: string; password: string; mfaCode?: string }) => adminRequest<AdminSession>('/admin/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  session: () => adminRequest<AdminSession | null>('/admin/auth/session'),
  mfaStatus: () => adminRequest<{ enabled: boolean }>('/admin/auth/mfa/status'),
  setupMfa: () => adminRequest<{ secret: string; provisioningUri: string }>('/admin/auth/mfa/setup', { method: 'POST' }),
  enableMfa: (code: string) => adminRequest<{ enabled: boolean }>('/admin/auth/mfa/enable', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) }),
  disableMfa: (code: string) => adminRequest<{ enabled: boolean }>('/admin/auth/mfa/disable', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) }),
  changePassword: (currentPassword: string, newPassword: string) =>
    adminRequest<{ status: string }>('/admin/auth/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currentPassword, newPassword }) }),
  logout: async () => {
    await adminRequest<void>('/admin/auth/logout', { method: 'POST' })
    csrfToken = null
  },
  accounts: () => adminRequest<{ items: AdminAccount[]; nextOffset: number | null }>('/admin/admins'),
  createAccount: (body: { email: string; password: string; role: AdminRole; permissions: AdminPermission[] }) => adminRequest<AdminAccount>('/admin/admins', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  updateAccount: (id: string, body: { role?: AdminRole; disabled?: boolean; permissions?: AdminPermission[] }) => adminRequest<AdminAccount>(`/admin/admins/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  reviews: () => adminRequest<{ items: ReviewItem[]; nextOffset: number | null }>('/admin/reviews'),
  getReview: (id: string) => adminRequest<ReviewDetails>(`/admin/reviews/${id}`),
  reviewDocumentUrl: (id: string) => adminMediaUrl(`/admin/reviews/${id}/document`),
  reviewProfilePhotoUrl: (reviewId: string, mediaId: string) =>
    adminMediaUrl(`/admin/reviews/${reviewId}/profile-photos/${mediaId}`),
  decide: (id: string, decision: 'approved' | 'rejected', reason: string) => adminRequest(`/admin/reviews/${id}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision, reason }) }),
  audit: (accountId: string, offset = 0) =>
    adminRequest<{ items: Array<{ id: string; eventType: string; actorType: string; actorId: string | null; actorLabel: string | null; outcome: string; requestId: string; metadata: unknown; createdAt: string }>; nextOffset: number | null }>(
      `/admin/users/${encodeURIComponent(accountId)}/audit?limit=50&offset=${offset}`,
    ),
  safetyReviews: async (status: 'open' | 'reviewed' | 'dismissed' | 'all' = 'open') => {
    const response = await adminRequest<{ items: Array<Record<string, unknown>> }>(`/admin/safety/reviews?status=${status}`)
    return response.items.map((item) => ({
      reviewId: String(item.id),
      sourceType: String(item.sourceType),
      sourceId: String(item.sourceId),
      targetId: String(item.targetId),
      targetName: typeof item.targetName === 'string' ? item.targetName : null,
      requesterId: String(item.requesterId),
      requesterName: typeof item.requesterName === 'string' ? item.requesterName : null,
      reason: String(item.reason),
      status: String(item.status),
      createdAt: String(item.createdAt),
    })) as SafetyReviewItem[]
  },
  decideSafetyReview: (id: string, decision: 'reviewed' | 'dismissed', reason: string) =>
    adminRequest(`/admin/safety/reviews/${id}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision, reason }) }),
  meetupDisputes: async () => {
    const response = await adminRequest<{ items: MeetupDisputeItem[] }>('/admin/meetup-payments/disputes')
    return response.items
  },
  meetupPaymentsReadyForRelease: async () => {
    const response = await adminRequest<{ items: MeetupEscrowReleaseItem[] }>('/admin/meetup-payments/ready-for-release')
    return response.items
  },
  releaseConfirmedMeetup: (id: string, reason: string) =>
    adminRequest(`/admin/meetup-payments/${encodeURIComponent(id)}/release`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    }),
  resolveMeetupDispute: (id: string, resolution: 'release' | 'refund', reason: string) =>
    adminRequest(`/admin/meetup-payments/${id}/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resolution, reason }) }),
  users: (search = '') => adminRequest<{ items: AdminUser[]; nextOffset: number | null }>(`/admin/users${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  userDetails: (accountId: string) => adminRequest<AdminUserDetails>(`/admin/users/${encodeURIComponent(accountId)}`),
  reviewUserConversations: (accountId: string, reason: string, offset = 0) =>
    adminRequest<{ items: AdminUserConversation[]; nextOffset: number | null }>(
      `/admin/users/${encodeURIComponent(accountId)}/message-review/conversations?offset=${offset}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) },
    ),
  reviewUserConversationMessages: (accountId: string, threadId: string, reason: string, offset = 0) =>
    adminRequest<{ threadId: string; items: AdminReviewedMessage[]; nextOffset: number | null }>(
      `/admin/users/${encodeURIComponent(accountId)}/message-review/conversations/${encodeURIComponent(threadId)}?offset=${offset}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) },
    ),
  monitoredAccounts: () =>
    adminRequest<{ items: AdminMonitoredAccount[] }>('/admin/monitored-accounts'),
  monitoredAccountActions: (accountId: string, offset = 0) =>
    adminRequest<{ accountId: string; items: AdminMonitoredAction[]; nextOffset: number | null }>(
      `/admin/monitored-accounts/${encodeURIComponent(accountId)}/actions?offset=${offset}`,
    ),
  setAccountMonitoring: (accountId: string, enabled: boolean, reason: string) =>
    adminRequest<{ accountId: string; enabled: boolean; reason: string }>(
      `/admin/users/${encodeURIComponent(accountId)}/monitoring`,
      { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled, reason }) },
    ),
  userWallet: (accountId: string) => adminRequest<AdminUserWallet>(`/admin/users/${encodeURIComponent(accountId)}/wallet`),
  userMedia: (accountId: string) => adminRequest<{ items: AdminUserMedia[] }>(`/admin/users/${encodeURIComponent(accountId)}/media`),
  userMediaUrl: (accountId: string, mediaId: string) =>
    adminMediaUrl(`/admin/users/${encodeURIComponent(accountId)}/media/${encodeURIComponent(mediaId)}`),
  removeUserMedia: (accountId: string, mediaId: string, reason: string) =>
    adminRequest(`/admin/users/${encodeURIComponent(accountId)}/media/${encodeURIComponent(mediaId)}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) }),
  setUserStatus: (accountId: string, status: 'active' | 'suspended' | 'banned', reason: string) =>
    adminRequest(`/admin/users/${accountId}/status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status, reason }) }),
  adjustWallet: (accountId: string, amountNaira: string, reason: string) =>
    adminRequest<{ accountId: string; balanceKobo: number }>(`/admin/users/${accountId}/wallet-adjustments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amountNaira, reason }) }),
  adjustCallCredits: (accountId: string, amount: number, reason: string) =>
    adminRequest<{ accountId: string; balance: number }>(`/admin/users/${accountId}/call-credit-adjustments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount, reason }) }),
  dashboard: () =>
    adminRequest<AdminDashboardSummary>('/admin/dashboard'),
  revokeUserSessions: (accountId: string) =>
    adminRequest<{ revokedCount: number }>(`/admin/users/${accountId}/sessions/revoke`, { method: 'POST' }),
  safetyReports: (status: 'open' | 'reviewed' | 'dismissed' | 'all' = 'open') =>
    adminRequest<{ items: AdminSafetyReport[]; nextOffset: number | null }>(`/admin/safety/reports?status=${status}`),
  decideSafetyReport: (reportId: string, decision: 'reviewed' | 'dismissed', reason: string) =>
    adminRequest(`/admin/safety/reports/${reportId}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision, reason }) }),
  privacyRequests: (status: 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled' | 'all' = 'queued') =>
    adminRequest<{ items: AdminPrivacyRequest[]; nextOffset: number | null }>(`/admin/privacy/requests?status=${status}`),
  retryPrivacyRequest: (requestId: string) =>
    adminRequest(`/admin/privacy/requests/${requestId}/retry`, { method: 'POST' }),
  payouts: (status = '') =>
    adminRequest<{ items: AdminPayout[]; nextOffset: number | null }>(`/admin/payouts${status ? `?status=${encodeURIComponent(status)}` : ''}`),
  payoutProcessing: () =>
    adminRequest<AdminPayoutProcessingControl>('/admin/payouts/processing'),
  setPayoutProcessing: (enabled: boolean, reason: string) =>
    adminRequest<AdminPayoutProcessingControl>('/admin/payouts/processing', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled, reason }),
    }),
  walletTopUpIssues: () =>
    adminRequest<{ items: AdminWalletTopUpIssue[]; nextOffset: number | null }>('/admin/wallet-top-up-issues'),
  walletTopUpAudit: (reference: string) =>
    adminRequest<AdminWalletTopUpAudit>(
      `/admin/wallet-top-up-issues/${encodeURIComponent(reference)}/audit`,
    ),
  reconcileWalletTopUp: (reference: string, reason: string) =>
    adminRequest<{ accountId: string; balanceKobo: number; status: string }>(
      `/admin/wallet-top-up-issues/${encodeURIComponent(reference)}/reconcile`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) },
    ),
  giftCatalog: () =>
    adminRequest<{ items: Array<{ id: string; name: string; emoji: string; priceKobo: number; active: boolean }> }>('/admin/gift-catalog'),
  createGift: (body: { id: string; name: string; emoji: string; priceKobo: number }) =>
    adminRequest('/admin/gift-catalog', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, price_kobo: body.priceKobo }) }),
  updateGift: (id: string, body: { name?: string; emoji?: string; priceKobo?: number; active?: boolean }) =>
    adminRequest(`/admin/gift-catalog/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, price_kobo: body.priceKobo }) }),
  subscriptionPlans: () =>
    adminRequest<{ items: Array<{ id: string; name: string; durationDays: number; priceKobo: number; active: boolean }> }>('/admin/subscription-plans'),
  updateSubscriptionPlan: (id: string, body: { active?: boolean; name?: string; durationDays?: number; priceKobo?: number }) =>
    adminRequest(`/admin/subscription-plans/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, duration_days: body.durationDays, price_kobo: body.priceKobo }) }),
  createSubscriptionPlan: (body: { id: string; name: string; durationDays: number; priceKobo: number; active?: boolean }) =>
    adminRequest('/admin/subscription-plans', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, duration_days: body.durationDays, price_kobo: body.priceKobo }) }),
  archiveSubscriptionPlan: (id: string) =>
    adminRequest(`/admin/subscription-plans/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  subscriptions: () =>
    adminRequest<{ items: Array<{ accountId: string; email: string | null; displayName: string | null; tier: string; expiresAt: string | null }> }>('/admin/subscriptions'),
  updateUserSubscription: (accountId: string, tier: 'free' | 'vip', expiresAt: string | null, reason: string) =>
    adminRequest(`/admin/users/${accountId}/subscription`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tier, expires_at: expiresAt, reason }) }),
  liveStreams: () =>
    adminRequest<{ items: Array<{ streamId: string; hostId: string; hostName: string | null; title: string; status: string; startedAt: string }> }>('/admin/live-streams', {}, true, true),
  liveMonitorToken: (streamId: string) =>
    adminRequest<{ appId: string; channelName: string; uid: string; token: string }>(`/admin/live-streams/${encodeURIComponent(streamId)}/monitor-token`, { method: 'POST' }),
  warnLiveStream: (streamId: string, severity: 'warning' | 'violation', reason: string) =>
    adminRequest(`/admin/live-streams/${encodeURIComponent(streamId)}/warnings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ severity, reason }) }),
  endLiveStream: (streamId: string) =>
    adminRequest(`/admin/live-streams/${streamId}/end`, { method: 'POST' }),
  contentPosts: () =>
    adminRequest<{ items: Array<{ postId: string; authorId: string; authorName: string | null; caption: string | null; createdAt: string; photos?: string[]; videoUrl?: string | null }> }>('/admin/content/posts'),
  removePost: (postId: string) =>
    adminRequest(`/admin/content/posts/${postId}`, { method: 'DELETE' }),
  contentStatuses: () =>
    adminRequest<{ items: Array<{ statusId: string; authorId: string; authorName: string | null; mediaKind: string; createdAt: string; expiresAt: string; mediaUrl?: string }> }>('/admin/content/statuses'),
  removeStatus: (statusId: string) =>
    adminRequest(`/admin/content/statuses/${statusId}`, { method: 'DELETE' }),
  auditEvents: (params: { eventType?: string; outcome?: string; accountId?: string; actorType?: string; fromDate?: string; toDate?: string; limit?: number; offset?: number } = {}) => {
    const query = new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== ''))
    return adminRequest<{ items: AdminAuditEvent[]; nextOffset: number | null }>(`/admin/audit/events${query.size ? `?${query}` : ''}`)
  },
  walletLedger: (params: { accountId?: string; transactionType?: string; limit?: number; offset?: number } = {}) => {
    const query = new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== ''))
    return adminRequest<{ items: AdminWalletLedgerEntry[]; nextOffset: number | null }>(`/admin/wallet/ledger${query.size ? `?${query}` : ''}`)
  },
}
