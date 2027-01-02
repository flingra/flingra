import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  Crown,
  Flag,
  MapPin,
  MessageCircle,
  ShieldOff,
  Heart,
  ShieldCheck,
  Phone,
  Radio,
  Video as VideoIcon,
  Lock,
  HeartHandshake,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PageSpinner } from '@/components/ui/spinner'
import { ErrorState } from '@/components/ui/state-message'
import { getDiscoverableProfile, getOwnProfile } from '@/lib/api/profiles'
import { likePost, listProfilePosts, unlockPhotoPost } from '@/lib/api/posts'
import { resolveMediaUrl } from '@/lib/api/client'
import { blockMember } from '@/lib/api/safety'
import { createInterestRequest, getOrCreateThread, listThreads, proposePaymentInChat } from '@/lib/api/chat'
import { listUnlockedVideos, unlockVideo } from '@/lib/api/wallet'
import { getCallCreditBalance, startCall } from '@/lib/api/calls'
import { canInteract } from '@/lib/api/subscription'
import { ApiError, type Post, type ProfileVideo } from '@/lib/api/types'
import { useToast } from '@/components/ui/toast'
import { cn, formatNaira } from '@/lib/utils'
import { ReportDialog } from '@/features/safety/components/report-dialog'
import { CallScreen } from '@/features/calls/components/call-screen'
import { VideoThumbnail } from '@/components/ui/video-thumbnail'
import { VideoPlayerDialog } from '@/components/ui/video-player-dialog'
import { getPresence } from '@/lib/api/presence'

export function ProfileDetailPage() {
  const { profileId = '' } = useParams()
  const navigate = useNavigate()
  const { showToast } = useToast()
  const queryClient = useQueryClient()
  const [reportOpen, setReportOpen] = useState(false)
  const [blockConfirmOpen, setBlockConfirmOpen] = useState(false)
  const [blocking, setBlocking] = useState(false)
  const [interestStatus, setInterestStatus] = useState<'idle' | 'pending' | 'declined'>('idle')
  const [activePhoto, setActivePhoto] = useState(0)
  const [call, setCall] = useState<{ callId: string; mode: 'video' | 'voice' } | null>(null)
  const [startingCallMode, setStartingCallMode] = useState<'video' | 'voice' | null>(null)
  const [playingVideo, setPlayingVideo] = useState<string | null>(null)
  const [likingPostId, setLikingPostId] = useState<string | null>(null)
  const [unlockTarget, setUnlockTarget] = useState<ProfileVideo | null>(null)
  const [unlocking, setUnlocking] = useState(false)
  const [unlockPostTarget, setUnlockPostTarget] = useState<Post | null>(null)
  const [unlockingPost, setUnlockingPost] = useState(false)
  const [paymentOpen, setPaymentOpen] = useState(false)
  const [paymentAmount, setPaymentAmount] = useState('')
  const [sendingPayment, setSendingPayment] = useState(false)

  const { data: profile, isLoading, isError, refetch } = useQuery({
    queryKey: ['profile', profileId],
    queryFn: () => getDiscoverableProfile(profileId),
  })
  const { data: presence } = useQuery({
    queryKey: ['presence', profileId],
    queryFn: () => getPresence(profileId),
    enabled: Boolean(profile?.id),
  })
  const { data: profilePosts = [], isLoading: postsLoading } = useQuery({
    queryKey: ['profile-posts', profileId],
    queryFn: () => listProfilePosts(profileId),
    enabled: Boolean(profile?.id && !profile.isDemo),
    retry: false,
  })
  const { data: ownProfile } = useQuery({ queryKey: ['own-profile'], queryFn: getOwnProfile, retry: false })
  const { data: chatThreads = [] } = useQuery({
    queryKey: ['chat-threads'],
    queryFn: listThreads,
    staleTime: 30_000,
  })
  const { data: unlockedVideos = [] } = useQuery({ queryKey: ['unlocked-videos'], queryFn: listUnlockedVideos })
  const locked = !!profile && !canInteract(ownProfile, profile)
  const chatThread = chatThreads.find((thread) => thread.otherId === profile?.id)
  const isPayingCaller = ownProfile?.identity === 'man'
  const { data: callCredits } = useQuery({ queryKey: ['call-credits'], queryFn: getCallCreditBalance, enabled: isPayingCaller })

  async function handleStartCall(mode: 'video' | 'voice') {
    if (startingCallMode) return
    if (!profile) return
    if (profile.canCall === false) {
      showToast({
        title: 'Call unavailable',
        description: 'Women cannot call men.',
        variant: 'error',
      })
      return
    }
    if (isPayingCaller && (callCredits ?? 0) <= 0) {
      showToast({
        title: 'No call credits left',
        description: 'Buy call credits to start a call.',
        variant: 'error',
      })
      navigate('/credits/shop')
      return
    }
    setStartingCallMode(mode)
    try {
      const session = await startCall(profile.id, mode === 'video' ? 'video' : 'audio')
      setCall({ callId: session.callId, mode })
    } catch (error) {
      showToast({
        title: 'Could not start call',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setStartingCallMode(null)
    }
  }

  async function handleUnlockVideo() {
    if (!unlockTarget?.priceNaira || !profile) return
    setUnlocking(true)
    try {
      await unlockVideo(unlockTarget.url)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['wallet-balance'] }),
        queryClient.invalidateQueries({ queryKey: ['unlocked-videos'] }),
      ])
      showToast({ title: 'Video unlocked', variant: 'success' })
      setPlayingVideo(unlockTarget.url)
      setUnlockTarget(null)
    } catch (error) {
      showToast({
        title: 'Could not unlock video',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setUnlocking(false)
    }
  }

  async function handleUnlockPhotoPost() {
    if (!unlockPostTarget?.priceNaira) return
    setUnlockingPost(true)
    try {
      await unlockPhotoPost(unlockPostTarget.id)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['profile-posts', profileId] }),
        queryClient.invalidateQueries({ queryKey: ['wallet-balance'] }),
        queryClient.invalidateQueries({ queryKey: ['wallet-transactions'] }),
      ])
      setUnlockPostTarget(null)
      showToast({ title: 'Photo post unlocked', description: 'You now have permanent access to all photos in this post.', variant: 'success' })
    } catch (error) {
      showToast({
        title: 'Could not unlock this photo post',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setUnlockingPost(false)
    }
  }

  async function handleSendPayment() {
    if (!profile || locked || !chatThread) return
    setSendingPayment(true)
    try {
      const thread = await getOrCreateThread(profile.id)
      await proposePaymentInChat(thread.id, profile.id, profile.displayName, Number(paymentAmount))
      showToast({
        title: 'Proposal sent',
        description: `Funds are reserved while ${profile.displayName} considers it. They return if she declines, you cancel, or it expires.`,
        variant: 'success',
      })
      setPaymentOpen(false)
      setPaymentAmount('')
    } catch (error) {
      showToast({
        title: error instanceof ApiError && error.code === 'INSUFFICIENT_BALANCE'
          ? 'Insufficient wallet balance'
          : 'Could not send proposal',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setSendingPayment(false)
    }
  }

  async function handleShowInterest() {
    if (!profile || locked || interestStatus !== 'idle') return
    try {
      const request = await createInterestRequest(profile.id)
      if (request.status === 'accepted') {
        navigate('/messages')
        return
      }
      setInterestStatus(request.status === 'declined' ? 'declined' : 'pending')
      showToast({
        title: request.status === 'declined' ? 'Interest request declined' : 'Interest request sent',
        description: request.status === 'declined'
          ? 'This member has already declined the request.'
          : `${profile.displayName} must accept before you can message.`,
        variant: request.status === 'declined' ? 'info' : 'success',
      })
    } catch (error) {
      showToast({
        title: "Couldn't open conversation",
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    }
  }

  async function handleTogglePostLike(postId: string, likedByMe: boolean) {
    if (likingPostId) return
    setLikingPostId(postId)
    try {
      await likePost(postId, !likedByMe)
      await queryClient.invalidateQueries({ queryKey: ['profile-posts', profileId] })
    } catch (error) {
      showToast({
        title: likedByMe ? "Couldn't remove like" : "Couldn't like this post",
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setLikingPostId(null)
    }
  }

  async function handleBlock() {
    setBlocking(true)
    try {
      await blockMember(profileId)
      showToast({ title: `${profile?.displayName ?? 'Member'} blocked`, description: 'They can no longer see your profile or contact you.', variant: 'success' })
      setBlockConfirmOpen(false)
      navigate('/discover')
    } catch (error) {
      showToast({
        title: "Couldn't block this member",
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setBlocking(false)
    }
  }

  if (isLoading) return <PageSpinner label="Loading profile" />
  if (isError || !profile) {
    return (
      <div className="mx-auto max-w-lg px-4 py-12">
        <ErrorState
          title="Profile unavailable"
          description="This profile may have been removed or is no longer available."
          action={{ label: 'Try again', onClick: () => refetch() }}
        />
      </div>
    )
  }

  const photos = profile.photos.length > 0 ? profile.photos : undefined
  const isLive = presence?.isLive ?? false
  const streamId = presence?.streamId

  return (
    <div className="mx-auto max-w-2xl px-4 py-8">
      <Link to="/discover" className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink-600 hover:text-ink-900">
        <ArrowLeft className="size-4" aria-hidden="true" /> Back to Discover
      </Link>

      {isLive && streamId && (
        <Link
          to={`/live/${streamId}`}
          className="mt-4 flex items-center gap-3 rounded-2xl bg-danger px-4 py-3 text-white shadow-soft transition-opacity hover:opacity-90"
        >
          <Radio className="size-5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{profile.displayName} is live right now</span>
          <span className="shrink-0 rounded-full bg-white/20 px-3 py-1 text-xs font-bold">Watch</span>
        </Link>
      )}

      <div className="mt-4 overflow-hidden rounded-3xl border border-ink-100 bg-white shadow-soft">
        <div className="relative aspect-square w-full overflow-hidden bg-primary-50 sm:aspect-[4/3]">
          {photos ? (
            <img src={photos[activePhoto]} alt={`${profile.displayName}'s photo`} className="size-full object-cover" />
          ) : (
            <div className="flex size-full items-center justify-center text-6xl font-bold text-primary-300">
              {profile.displayName[0]}
            </div>
          )}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/50 to-transparent" />
          <span
            className={`absolute left-4 top-4 inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold shadow-soft ${
              profile.isDemo ? 'bg-amber-100 text-amber-900' : 'bg-white/95 text-ink-900'
            }`}
          >
            {profile.isDemo ? (
              'Demo profile · test verification'
            ) : (
              <>
                <ShieldCheck className="size-3.5 text-success" aria-hidden="true" /> Verified profile
              </>
            )}
          </span>
          <div className="absolute bottom-4 left-4 right-4 text-white">
            <h1 className="flex flex-wrap items-center gap-2 text-2xl font-bold drop-shadow-sm">
              {profile.displayName}, {profile.ageRange}
              {profile.subscriptionTier === 'vip' && (
                <span className="flex shrink-0 items-center gap-1 rounded-full bg-amber-400 px-2 py-0.5 text-xs font-bold text-amber-950">
                  <Crown className="size-3" aria-hidden="true" /> VIP
                </span>
              )}
            </h1>
            <p className="mt-1 flex items-center gap-1.5 text-sm text-white/90 drop-shadow-sm">
              <MapPin className="size-4" aria-hidden="true" /> {profile.area}
            </p>
          </div>
        </div>

        {photos && photos.length > 1 && (
          <div className="flex gap-2 overflow-x-auto border-b border-ink-100 p-3">
            {photos.map((photo, index) => (
              <button
                key={photo}
                type="button"
                onClick={() => setActivePhoto(index)}
                aria-label={`Show photo ${index + 1} of ${photos.length}`}
                aria-pressed={index === activePhoto}
                className={cn(
                  'size-16 shrink-0 overflow-hidden rounded-2xl ring-2 transition-opacity',
                  index === activePhoto ? 'ring-primary-500' : 'opacity-70 ring-transparent hover:opacity-100',
                )}
              >
                <img src={photo} alt="" className="size-full object-cover" />
              </button>
            ))}
          </div>
        )}

        <div className="p-6">
          {profile.showIdentity && profile.identity !== 'private' && (
            <Badge variant="neutral" className="mb-3 capitalize">
              {profile.identity}
            </Badge>
          )}
          <p className="text-ink-700">{profile.bio}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            {profile.interests.map((interest) => (
              <Badge key={interest} variant="accent">
                {interest}
              </Badge>
            ))}
          </div>

          {profile.videos && profile.videos.length > 0 && (
            <div className="mt-5">
              <p className="mb-2 text-sm font-medium text-ink-800">Videos</p>
              <div className="grid max-w-xs grid-cols-3 gap-2">
                {profile.videos.map((video) => {
                  const locked = video.locked && !unlockedVideos.includes(video.url)
                  return locked ? (
                    <button
                      key={video.url}
                      type="button"
                      onClick={() => setUnlockTarget(video)}
                      aria-label={`Unlock ${profile.displayName}'s video for ${formatNaira(video.priceNaira ?? 0)}`}
                      className="group relative flex aspect-square w-full cursor-pointer items-center justify-center overflow-hidden rounded-2xl bg-ink-800 text-white"
                    >
                      {video.previewImage ? (
                        <img
                          src={video.previewImage}
                          alt=""
                          className="absolute inset-0 size-full scale-110 object-cover blur-xl"
                        />
                      ) : photos?.[0] ? (
                        <img
                          src={photos[0]}
                          alt=""
                          className="absolute inset-0 size-full scale-110 object-cover blur-xl"
                        />
                      ) : (
                        <div className="absolute inset-0 bg-gradient-to-br from-primary-800 via-ink-800 to-ink-900" />
                      )}
                      <span className="absolute inset-0 bg-black/35 transition-colors group-hover:bg-black/45" />
                      <span className="relative flex flex-col items-center gap-2 rounded-full bg-black/45 px-4 py-3 backdrop-blur-sm">
                        <Lock className="size-5" aria-hidden="true" />
                        <span className="text-xs font-semibold">{formatNaira(video.priceNaira ?? 0)}</span>
                      </span>
                    </button>
                  ) : (
                    <VideoThumbnail key={video.url} src={video.url} onClick={() => setPlayingVideo(video.url)} />
                  )
                })}
              </div>
            </div>
          )}

          {locked && (
            <div className="mt-6 flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 p-4">
              <Crown className="size-6 shrink-0 text-amber-500" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-ink-900">{profile.displayName} is a VIP member</p>
                <p className="text-xs text-ink-600">Upgrade to VIP to message, call, or send a meetup payment.</p>
              </div>
              <Link to="/vip" className={cn(buttonVariants({ variant: 'primary', size: 'sm' }), 'shrink-0 bg-amber-500 hover:bg-amber-600')}>
                Upgrade
              </Link>
            </div>
          )}

          <div className="mt-6 flex flex-wrap gap-3">
            {!locked && (
              <>
                {ownProfile?.identity === 'man' && profile.identity === 'woman' && !chatThread && (
                  <Button
                    variant={interestStatus === 'idle' ? 'accent' : 'secondary'}
                    onClick={handleShowInterest}
                    disabled={interestStatus !== 'idle'}
                  >
                    <Heart className="size-4" aria-hidden="true" />
                    {interestStatus === 'pending'
                      ? 'Interest sent'
                      : interestStatus === 'declined'
                        ? 'Request declined'
                        : 'Show interest'}
                  </Button>
                )}
                {chatThread && (
                  <Link to={`/messages/${encodeURIComponent(chatThread.id)}`} className={cn(buttonVariants({ variant: 'accent' }))}>
                    <MessageCircle className="size-4" aria-hidden="true" /> Chat
                  </Link>
                )}
                {ownProfile?.identity === 'man' && profile.identity === 'woman' && chatThread && (
                  <Button variant="outline" onClick={() => setPaymentOpen(true)}>
                    <HeartHandshake className="size-4" aria-hidden="true" /> Propose a payment
                  </Button>
                )}
                {profile.canCall !== false && (
                  <>
                    <Button variant="outline" loading={startingCallMode === 'voice'} disabled={startingCallMode !== null} onClick={() => handleStartCall('voice')}>
                      <Phone className="size-4" aria-hidden="true" /> Voice call
                    </Button>
                    <Button variant="outline" loading={startingCallMode === 'video'} disabled={startingCallMode !== null} onClick={() => handleStartCall('video')}>
                      <VideoIcon className="size-4" aria-hidden="true" /> Video call
                    </Button>
                  </>
                )}
              </>
            )}
            <Button variant="outline" onClick={() => setReportOpen(true)}>
              <Flag className="size-4" aria-hidden="true" /> Report
            </Button>
            <Button variant="ghost" className="text-danger hover:bg-danger/5" onClick={() => setBlockConfirmOpen(true)}>
              <ShieldOff className="size-4" aria-hidden="true" /> Block
            </Button>
          </div>
        </div>
      </div>

      {!profile.isDemo && (
        <section className="mt-6" aria-labelledby="member-posts-heading">
          <h2 id="member-posts-heading" className="mb-3 text-lg font-bold text-ink-900">
            Posts
          </h2>
          {postsLoading ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {Array.from({ length: 3 }, (_, index) => (
                <div key={index} className="aspect-square animate-pulse rounded-2xl bg-ink-100" />
              ))}
            </div>
          ) : profilePosts.length === 0 ? (
            <p className="rounded-2xl border border-ink-100 bg-white px-4 py-6 text-center text-sm text-ink-500">
              No public posts yet.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {profilePosts.map((post) => (
                <article key={post.id} className="overflow-hidden rounded-2xl border border-ink-100 bg-white">
                  <div className="relative aspect-square bg-ink-100">
                    {post.locked && !post.unlocked ? (
                      <div className="flex size-full flex-col items-center justify-center gap-2 bg-ink-900 px-4 text-center text-white">
                        <Lock className="size-7 text-white/80" aria-hidden="true" />
                        <p className="font-semibold">Paid photo post</p>
                        {post.photoCount !== undefined && (
                          <p className="text-xs text-white/75">{post.photoCount} {post.photoCount === 1 ? 'photo' : 'photos'}</p>
                        )}
                        {post.priceNaira && (
                          <p className="text-sm font-bold tabular-nums">{formatNaira(post.priceNaira)}</p>
                        )}
                        <Button
                          size="sm"
                          variant="accent"
                          disabled={!post.priceNaira || unlockingPost}
                          onClick={() => setUnlockPostTarget(post)}
                        >
                          Unlock all photos
                        </Button>
                      </div>
                    ) : post.video ? (
                      <>
                        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                        <video
                          src={resolveMediaUrl(post.video)}
                          className="size-full object-cover"
                          muted
                          preload="metadata"
                        />
                        <VideoIcon className="absolute right-2 top-2 size-5 text-white drop-shadow" aria-hidden="true" />
                      </>
                    ) : (
                      <img
                        src={resolveMediaUrl(post.photos[0])}
                        alt={post.caption || `${profile.displayName}'s post`}
                        className="size-full object-cover"
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => void handleTogglePostLike(post.id, post.likedByMe)}
                      disabled={likingPostId === post.id}
                      aria-pressed={post.likedByMe}
                      aria-label={post.likedByMe ? 'Unlike post' : 'Like post'}
                      className="absolute bottom-2 left-2 inline-flex min-h-9 items-center gap-1.5 rounded-full bg-white/95 px-3 text-sm font-semibold text-ink-800 shadow-soft disabled:opacity-60"
                    >
                      <Heart
                        className={`size-4 ${post.likedByMe ? 'fill-primary-500 text-primary-500' : 'text-ink-600'}`}
                        aria-hidden="true"
                      />
                      {post.likeCount}
                    </button>
                  </div>
                  {post.caption && (
                    <p className="line-clamp-3 px-3 py-2 text-sm text-ink-700">{post.caption}</p>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      <ReportDialog open={reportOpen} onClose={() => setReportOpen(false)} targetId={profile.id} targetName={profile.displayName} onBlocked={() => navigate('/discover')} />

      <Dialog
        open={blockConfirmOpen}
        onClose={() => setBlockConfirmOpen(false)}
        title={`Block ${profile.displayName}?`}
        description="They won't be able to see your profile, discover you, or contact you. This also files a report with our safety team for review — repeat or serious reports can lead to a ban. You can unblock them later from Settings."
      >
        <div className="flex gap-3">
          <Button variant="secondary" className="flex-1" onClick={() => setBlockConfirmOpen(false)}>
            Cancel
          </Button>
          <Button variant="destructive" className="flex-1" loading={blocking} onClick={handleBlock}>
            Block
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={!!unlockTarget}
        onClose={() => setUnlockTarget(null)}
        title="Unlock this video?"
        description={`Pay ${formatNaira(unlockTarget?.priceNaira ?? 0)} from your wallet to watch this video for 30 days. Video unlocks are non-refundable.`}
      >
        <div className="flex gap-3">
          <Button variant="secondary" className="flex-1" onClick={() => setUnlockTarget(null)}>
            Cancel
          </Button>
          <Button className="flex-1" loading={unlocking} onClick={handleUnlockVideo}>
            Pay &amp; unlock
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={unlockPostTarget !== null}
        onClose={() => !unlockingPost && setUnlockPostTarget(null)}
        title="Unlock this photo post?"
        description={`Pay ${formatNaira(unlockPostTarget?.priceNaira ?? 0)} from your wallet once for permanent access to all photos in this post. Photo-post unlocks are non-refundable.`}
      >
        <div className="flex gap-3">
          <Button
            variant="secondary"
            className="flex-1"
            disabled={unlockingPost}
            onClick={() => setUnlockPostTarget(null)}
          >
            Cancel
          </Button>
          <Button
            className="flex-1"
            loading={unlockingPost}
            disabled={!unlockPostTarget?.priceNaira}
            onClick={() => void handleUnlockPhotoPost()}
          >
            Pay &amp; unlock
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={paymentOpen}
        onClose={() => setPaymentOpen(false)}
        title={`Propose a payment to ${profile.displayName}`}
        description="Funds are reserved from your wallet while she considers the proposal. If she declines, you cancel, or it expires in 7 days, they return to your wallet."
      >
        <div className="flex flex-col gap-4">
          <Field id="payment-amount" label="Amount (₦)">
            <Input
              id="payment-amount"
              type="number"
              min={100}
              value={paymentAmount}
              onChange={(event) => setPaymentAmount(event.target.value)}
            />
          </Field>
          <Button loading={sendingPayment} disabled={!paymentAmount || Number(paymentAmount) <= 0} onClick={handleSendPayment}>
            Send proposal
          </Button>
        </div>
      </Dialog>

      {call && profile && <CallScreen callId={call.callId} profile={profile} mode={call.mode} onEnd={() => setCall(null)} />}
      <VideoPlayerDialog src={playingVideo} onClose={() => setPlayingVideo(null)} />
    </div>
  )
}
