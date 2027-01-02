export interface AgoraConnection {
  appId: string
  channelName: string
  uid: string
  token: string
}

export type AudiencePreference = 'men' | 'women' | 'everyone'

export type AccountStage = 'needs-verification' | 'needs-onboarding' | 'active'

export interface Session {
  accountId: string
  maskedContact: string
  stage: AccountStage
}

export interface ProfileVideo {
  url: string
  /** Women-only: hide behind a paywall until a viewer pays `priceNaira` to unlock it. */
  locked?: boolean
  priceNaira?: number
  previewImage?: string | null
}

export type SubscriptionTier = 'free' | 'vip'

export interface MemberProfile {
  id: string
  username: string
  displayName: string
  bio: string
  photos: string[]
  videos?: ProfileVideo[]
  ageRange: string
  area: string
  latitude?: number | null
  longitude?: number | null
  distanceKm: number | null
  interests: string[]
  discoverableBy: AudiencePreference
  wantsToDiscover: AudiencePreference
  identity: 'man' | 'woman' | 'private'
  canCall?: boolean
  showIdentity: boolean
  subscriptionTier: SubscriptionTier
  isDemo?: boolean
}

export interface NearbyMapProfile {
  id: string
  displayName: string
  photo: string | null
  latitude: number
  longitude: number
  distanceKm: number
}

export interface VipPlan {
  id: string
  name: string
  durationDays: number
  priceNaira: number
}

export type VerificationStatus = 'unverified' | 'pending' | 'verified' | 'rejected'
export type VerificationDocumentType = 'NIN' | 'BVN' | 'voters-card'
export type DojahVerificationStatus = 'starting' | 'ongoing' | 'pending' | 'verified' | 'rejected' | 'failed' | 'abandoned'

export interface DojahVerificationSummary {
  verificationId: string
  documentType: 'NIN' | 'BVN'
  status: DojahVerificationStatus
  verificationUrl: string | null
  providerStatus: string | null
  reason: string | null
  createdAt: string
  completedAt: string | null
}

export interface DojahVerificationStatusResponse {
  configured: boolean
  verification: DojahVerificationSummary | null
}

export interface DojahVerificationStartResponse {
  verificationId: string
  verificationUrl: string
  status: DojahVerificationStatus
}

export interface OwnProfile extends MemberProfile {
  gender: 'man' | 'woman'
  canCreateContent: boolean
  moderationStatus: 'approved' | 'pending' | 'rejected'
  usernameChangeAvailableAt?: string | null
  displayNameChangeAvailableAt?: string | null
  locationSharingEnabled?: boolean
  showOnMap: boolean
  twoFactorEnabled?: boolean
  twoFactorMethod?: 'email' | 'authenticator'
  onboardingComplete?: boolean
  /** Government ID check, required for all accounts. */
  documentVerification?: VerificationStatus
  documentType?: VerificationDocumentType
  /** Set only while `subscriptionTier` is 'vip'; past this date the account reverts to free. */
  vipExpiresAt?: string
}

export interface ProfileSearchResult {
  id: string
  username: string
  displayName: string
  photo: string | null
}

export interface DiscoveryFilters {
  minAge: number
  maxAge: number
  maxDistanceKm: number
  interests: string[]
  liveOnly: boolean
  lookingFor: AudiencePreference
}

export interface PagedResult<T> {
  items: T[]
  nextCursor: number | null
}

export interface BlockedAccount {
  id: string
  displayName: string
  photo: string | null
  blockedAt: string
}

export type ReportReason = 'fake-profile' | 'harassment' | 'inappropriate-content' | 'underage' | 'other'

export interface Post {
  id: string
  authorId: string
  photos: string[]
  locked?: boolean
  unlocked?: boolean
  priceNaira?: number | null
  photoCount?: number
  video?: string
  caption?: string
  createdAt: string
  visibility: 'public' | 'private'
  likeCount: number
  likedByMe: boolean
}

export interface PhotoPostPricing {
  minPriceNaira: number
  maxPriceNaira: number
}

export interface Status {
  id: string
  authorId: string
  authorName: string
  authorPhoto: string
  media: string
  kind: 'image' | 'video'
  createdAt: string
}

export interface LiveStream {
  id: string
  hostId: string
  hostName: string
  hostPhoto: string
  hostVideo?: string
  title: string
  startedAt: string
  participantIds: string[]
}

export interface JoinRequest {
  id: string
  streamId: string
  requesterId: string
  requesterName: string
  requesterPhoto: string
}

export interface StreamMessage {
  id: string
  streamId: string
  authorId: string
  authorName: string
  kind: 'message' | 'gift' | 'join' | 'warning'
  text: string
  giftId?: string
  createdAt: string
}

export interface GiftType {
  id: string
  name: string
  emoji: string
  priceNaira: number
}

export interface OwnedGift {
  gift: GiftType
  quantity: number
}

/** A purchasable bundle of call-credit coins. `priceNaira` is always `coins * coinPriceNaira`, computed live off the admin-set price — never stored stale. */
export interface CoinPackage {
  coins: number
  priceNaira: number
}

export interface ReceivedGift {
  id: string
  giftTypeId: string
  fromId: string
  fromName: string
  valueNaira: number
  redeemed: boolean
  createdAt: string
}

export type WalletTransactionType =
  | 'wallet-top-up'
  | 'gift-purchase'
  | 'gift-received'
  | 'redemption'
  | 'referral-bonus'
  | 'call-bonus'
  | 'payout'
  | 'payout-fee'
  | 'payout-refund'
  | 'admin-adjustment'
  | 'meetup-payment-reserved'
  | 'meetup-payment-reservation-released'
  | 'meetup-payment-held'
  | 'meetup-payment-released'
  | 'meetup-payment-refunded'
  | 'video-unlock'
  | 'video-sale'
  | 'photo-post-unlock'
  | 'photo-post-sale'
  | 'vip-subscription'
  | 'coin-purchase'
  | 'call-credit-spend'

export interface WalletTransaction {
  id: string
  reference?: string | null
  type: WalletTransactionType
  amountNaira: number
  description: string
  status: 'completed' | 'pending' | 'needs_review'
  createdAt: string
}

export interface BankAccount {
  bankName: string
  accountNumberMasked: string
  accountName: string
}

export interface ReferralRecord {
  id: string
  referredName: string
  bonusNaira: number
  joinedAt: string
}

export interface PayoutRequest {
  id: string
  amountNaira: number
  status: 'initiating' | 'pending' | 'completed' | 'failed' | 'reversed'
  requestedAt: string
}

/**
 * A payment a male member proposes toward meeting a female member in person.
 * Funds are reserved from the payer when proposed. Acceptance moves the reservation
 * into Flingra-held funds; decline, cancellation, or expiry returns the reservation to the payer.
 * Both participants confirm meetup completion before an admin releases the funds.
 * The server derives payer and recipient identity from the signed-in account.
 */
export interface MeetupPayment {
  id: string
  fromId: string
  fromName: string
  toId: string
  toName: string
  amountNaira: number
  status: 'proposed' | 'held' | 'released' | 'refunded' | 'declined' | 'disputed' | 'expired' | 'cancelled'
  createdAt: string
  resolvedAt?: string
  expiresAt?: string | null
  payerConfirmedAt?: string | null
  recipientConfirmedAt?: string | null
  schedule?: MeetupSchedule | null
}

export interface MeetupSchedule {
  id: string
  status: 'proposed' | 'confirmed'
  proposedById: string
  scheduledAt: string
  venue: string
}

export interface AdminReviewRequest {
  id: string
  targetId: string
  targetName: string
  reason: string
  createdAt: string
}

export interface ChatThread {
  id: string
  otherId: string
  otherName: string
  otherPhoto: string
  lastMessage: string
  lastMessageAt: string
}

export interface ChatInterestRequest {
  id: string
  senderId: string
  senderName: string
  senderPhoto: string
  status: 'pending' | 'accepted' | 'declined'
  createdAt: string
}

export type ChatAttachmentType = 'image' | 'video' | 'file'

export interface ChatAttachment {
  url: string
  type: ChatAttachmentType
  name: string
}

export interface DirectMessage {
  id: string
  threadId: string
  authorId: string
  text: string
  attachment?: ChatAttachment
  /** Set when this message is an embedded meetup-payment proposal card rather than plain text. */
  paymentId?: string
  createdAt: string
  readAt?: string | null
}

export interface EmergencyContact {
  id: string
  name: string
  phone: string
  relationship: string
}

export interface SafetyCheckIn {
  id: string
  message: string
  notifiedContacts: string[]
  status: 'sending' | 'sent' | 'partially_sent' | 'failed'
  locationLink?: string
  createdAt: string
}

export class ApiError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}
