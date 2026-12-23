import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  IAgoraRTCClient,
  ICameraVideoTrack,
  ILocalTrack,
  ILocalVideoTrack,
  IRemoteAudioTrack,
  IRemoteVideoTrack,
} from 'agora-rtc-sdk-ng'
import { Coins, Gift, HeartHandshake, Loader2, Mic, MicOff, MonitorUp, MonitorX, PhoneOff, Video, VideoOff, Volume2, VolumeX } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { ProfileAvatarLink } from '@/components/ui/profile-avatar-link'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { useFocusTrap } from '@/lib/use-focus-trap'
import { useToast } from '@/components/ui/toast'
import { useRealtimeFallbackRefetchInterval } from '@/lib/api/realtime'
import { getOwnProfile } from '@/lib/api/profiles'
import { getOwnedGifts, spendOwnedGift } from '@/lib/api/wallet'
import {
  CALL_CREDIT_TICK_SECONDS,
  endCall,
  getCall,
  getCallCreditBalance,
  getCallToken,
  heartbeatCall,
  LOW_CREDIT_WARNING_THRESHOLD,
  markCallConnected,
} from '@/lib/api/calls'
import { getOrCreateThread, proposePaymentInChat } from '@/lib/api/chat'
import { ApiError, type MemberProfile } from '@/lib/api/types'
import { startRingingTone } from '@/lib/ringtone'

export type CallParticipant = Pick<MemberProfile, 'id' | 'displayName' | 'identity' | 'photos'>

function formatElapsed(seconds: number) {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

export function CallScreen({
  callId,
  profile,
  mode,
  onEnd,
}: {
  callId: string
  profile: CallParticipant
  mode: 'video' | 'voice'
  onEnd: () => void
}) {
  const containerRef = useFocusTrap(true)
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [elapsed, setElapsed] = useState(0)
  const [muted, setMuted] = useState(false)
  const [cameraOn, setCameraOn] = useState(mode === 'video')
  const [speakerOn, setSpeakerOn] = useState(true)
  const [sharingScreen, setSharingScreen] = useState(false)
  const [giftPickerOpen, setGiftPickerOpen] = useState(false)
  const [sendingGiftId, setSendingGiftId] = useState<string | null>(null)
  const [paymentDialogOpen, setPaymentDialogOpen] = useState(false)
  const [paymentAmount, setPaymentAmount] = useState('')
  const [proposingPayment, setProposingPayment] = useState(false)
  const [mediaConnected, setMediaConnected] = useState(false)
  const [mediaError, setMediaError] = useState<string | null>(null)
  const [retryConnection, setRetryConnection] = useState(0)
  const [localVideoTrack, setLocalVideoTrack] = useState<ICameraVideoTrack | null>(null)
  const [remoteVideoTrack, setRemoteVideoTrack] = useState<IRemoteVideoTrack | null>(null)
  const endedRef = useRef(false)
  const sendingGiftRef = useRef(false)
  const mediaStartedRef = useRef(false)
  const lowCreditWarnedRef = useRef(false)
  const clientRef = useRef<IAgoraRTCClient | null>(null)
  const microphoneTrackRef = useRef<ILocalTrack | null>(null)
  const cameraTrackRef = useRef<ICameraVideoTrack | null>(null)
  const screenShareTrackRef = useRef<ILocalVideoTrack | null>(null)
  const speakerOnRef = useRef(true)
  const remoteAudioTracksRef = useRef(new Set<IRemoteAudioTrack>())
  const remoteVideoTrackRef = useRef<IRemoteVideoTrack | null>(null)
  const localVideoRef = useRef<HTMLDivElement>(null)
  const remoteVideoRef = useRef<HTMLDivElement>(null)
  const realtimePollingInterval = useRealtimeFallbackRefetchInterval(45_000)

  // Authoritative call status lives on the backend — this is the one source of
  // truth for ringing → active → declined/ended, not local component state.
  const { data: call } = useQuery({
    queryKey: ['call', callId],
    queryFn: () => getCall(callId),
    refetchInterval: realtimePollingInterval,
    refetchIntervalInBackground: false,
  })
  const status = call?.status
  const connected = status === 'active'
  const shouldConnect = status === 'connecting' || status === 'active'

  useEffect(() => {
    if (status !== 'ringing') return
    return startRingingTone()
  }, [status, callId])

  const { data: ownedGifts = [] } = useQuery({ queryKey: ['owned-gifts'], queryFn: getOwnedGifts, enabled: connected })
  const { data: ownProfile } = useQuery({ queryKey: ['own-profile'], queryFn: getOwnProfile, retry: false })
  const canProposePayment = ownProfile?.identity === 'man' && profile.identity === 'woman'

  // Only male accounts spend call credits — the same asymmetric economy as meetup
  // payments (men pay, women earn free). The balance and low/out-of-credit
  // notices below are local component state, so only the caller themselves ever
  // sees them — nothing is broadcast to the other party.
  const isPayingCaller = ownProfile?.identity === 'man'
  const { data: callCredits } = useQuery({
    queryKey: ['call-credits'],
    queryFn: getCallCreditBalance,
    enabled: isPayingCaller,
  })

  async function hangUp() {
    if (endedRef.current) return
    endedRef.current = true
    try {
      await endCall(callId)
    } catch (error) {
      showToast({
        title: 'Could not end the call',
        description: error instanceof ApiError ? error.message : 'The connection will close when the server times out.',
        variant: 'error',
      })
    } finally {
      onEnd()
    }
  }

  useEffect(() => {
    if (!shouldConnect || mediaStartedRef.current) return
    mediaStartedRef.current = true
    let cancelled = false
    let client: IAgoraRTCClient | null = null
    const localTracks: ILocalTrack[] = []

    async function connect() {
      try {
        setMediaError(null)
        setMediaConnected(false)
        const [{ default: AgoraRTC }, credentials] = await Promise.all([import('agora-rtc-sdk-ng'), getCallToken(callId)])
        if (cancelled) return
        client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' })
        clientRef.current = client
        client.on('user-published', async (user, mediaType) => {
          await client?.subscribe(user, mediaType)
          if (mediaType === 'video' && user.videoTrack) {
            remoteVideoTrackRef.current = user.videoTrack
            setRemoteVideoTrack(user.videoTrack)
          } else if (mediaType === 'audio' && user.audioTrack) {
            remoteAudioTracksRef.current.add(user.audioTrack)
            user.audioTrack.setVolume(speakerOnRef.current ? 100 : 0)
            user.audioTrack.play()
          }
        })
        client.on('user-unpublished', (user, mediaType) => {
          if (mediaType === 'video' && user.videoTrack) user.videoTrack.stop()
          if (mediaType === 'audio' && user.audioTrack) {
            user.audioTrack.stop()
            remoteAudioTracksRef.current.delete(user.audioTrack)
          }
          if (mediaType === 'video' && user.videoTrack === remoteVideoTrackRef.current) {
            remoteVideoTrackRef.current = null
            setRemoteVideoTrack(null)
          }
        })
        client.on('user-left', (user) => {
          if (user.videoTrack === remoteVideoTrackRef.current) {
            remoteVideoTrackRef.current = null
            setRemoteVideoTrack(null)
          }
          if (user.audioTrack) {
            user.audioTrack.stop()
            remoteAudioTracksRef.current.delete(user.audioTrack)
          }
        })
        client.on('connection-state-change', (state) => {
          if (state !== 'DISCONNECTED' || cancelled) return
          if (cancelled) return
          setMediaConnected(false)
          setMediaError('The media connection was lost. Ending the call.')
          void endCall(callId).catch((error: unknown) => {
            showToast({
              title: 'Could not end the disconnected call',
              description: error instanceof ApiError ? error.message : 'The server will time out the call.',
              variant: 'error',
            })
          })
        })
        client.on('token-privilege-will-expire', async () => {
          try {
            const refreshed = await getCallToken(callId)
            await client?.renewToken(refreshed.token)
          } catch (error) {
            if (!cancelled) {
              setMediaError(error instanceof Error ? error.message : 'Could not renew the call token.')
              void endCall(callId).catch(() => {})
            }
          }
        })
        await client.join(credentials.appId, credentials.channelName, credentials.token, credentials.uid)
        if (cancelled) return
        const microphone = await AgoraRTC.createMicrophoneAudioTrack()
        microphoneTrackRef.current = microphone
        localTracks.push(microphone)
        await client.publish(microphone)
        if (mode === 'video') {
          const camera = await AgoraRTC.createCameraVideoTrack()
          cameraTrackRef.current = camera
          localTracks.push(camera)
          await client.publish(camera)
          setLocalVideoTrack(camera)
        }
        if (cancelled) return
        const updated = await markCallConnected(callId)
        if (cancelled) return
        queryClient.setQueryData(['call', callId], updated)
        setMediaConnected(true)
      } catch (error) {
        if (cancelled) return
        setMediaError(error instanceof Error ? error.message : 'Could not connect your camera and microphone.')
        mediaStartedRef.current = false
        client?.removeAllListeners()
        localTracks.forEach((track) => {
          track.stop()
          track.close()
        })
        void client?.leave().catch(() => {})
        if (clientRef.current === client) clientRef.current = null
      }
    }

    void connect()
    return () => {
      cancelled = true
      client?.removeAllListeners()
      localTracks.forEach((track) => {
        track.stop()
        track.close()
      })
      if (screenShareTrackRef.current) {
        screenShareTrackRef.current.stop()
        screenShareTrackRef.current.close()
        screenShareTrackRef.current = null
      }
      remoteAudioTracksRef.current.forEach((track) => track.stop())
      remoteAudioTracksRef.current.clear()
      void client?.leave().catch(() => {})
      if (clientRef.current === client) clientRef.current = null
      microphoneTrackRef.current = null
      cameraTrackRef.current = null
    }
  }, [shouldConnect, callId, mode, queryClient, retryConnection])

  useEffect(() => {
    if (!localVideoTrack || !localVideoRef.current) return
    localVideoTrack.play(localVideoRef.current)
    return () => localVideoTrack.stop()
  }, [localVideoTrack])

  useEffect(() => {
    if (!remoteVideoTrack || !remoteVideoRef.current) return
    remoteVideoTrack.play(remoteVideoRef.current)
    return () => remoteVideoTrack.stop()
  }, [remoteVideoTrack])

  useEffect(() => {
    speakerOnRef.current = speakerOn
    remoteAudioTracksRef.current.forEach((track) => track.setVolume(speakerOn ? 100 : 0))
  }, [speakerOn])

  useEffect(() => {
    if (endedRef.current) return
    if (status === 'declined') {
      showToast({ title: `${profile.displayName} declined`, variant: 'info' })
      void hangUp()
    } else if (status === 'ended') {
      showToast({ title: 'Call ended', variant: 'info' })
      void hangUp()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status])

  useEffect(() => {
    if (!connected) return
    const tick = setInterval(() => setElapsed((s) => s + 1), 1000)
    return () => clearInterval(tick)
  }, [connected])

  // Meters the caller's own call-credit balance via the backend heartbeat while
  // connected, warns them once it runs low, and ends the call once the backend
  // reports it exhausted — all private to this caller.
  useEffect(() => {
    if (!connected || !mediaConnected || !isPayingCaller) return
    const tick = setInterval(async () => {
      try {
        const updated = await heartbeatCall(callId)
        queryClient.setQueryData(['call', callId], updated)
        const remaining = updated.creditBalance ?? 0
        queryClient.setQueryData(['call-credits'], remaining)
        if (updated.status === 'ended' || remaining <= 0) {
          showToast({
            title: "You're out of call credits",
            description: 'This call is ending. Buy more call credits to keep talking.',
            variant: 'error',
          })
          hangUp()
          return
        }
        if (remaining <= LOW_CREDIT_WARNING_THRESHOLD && !lowCreditWarnedRef.current) {
          lowCreditWarnedRef.current = true
          showToast({
            title: 'Call credit running low',
            description: `Only ${remaining} coin${remaining === 1 ? '' : 's'} left. Buy more from the call credit store.`,
            variant: 'info',
          })
        }
      } catch {
        // A missed heartbeat isn't fatal — the next tick (or the status poll) will catch a real end-of-call state.
      }
    }, CALL_CREDIT_TICK_SECONDS * 1000)
    return () => clearInterval(tick)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, mediaConnected, isPayingCaller, callId])

  async function handleSendGift(giftTypeId: string) {
    if (sendingGiftRef.current) return
    sendingGiftRef.current = true
    setSendingGiftId(giftTypeId)
    try {
      const gift = await spendOwnedGift(giftTypeId, profile.id)
      await queryClient.invalidateQueries({ queryKey: ['owned-gifts'] })
      showToast({ title: `You sent ${gift.emoji} ${gift.name}`, variant: 'success' })
      setGiftPickerOpen(false)
    } catch (error) {
      showToast({
        title: 'Could not send gift',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      sendingGiftRef.current = false
      setSendingGiftId(null)
    }
  }

  async function handleProposePayment() {
    setProposingPayment(true)
    try {
      const thread = await getOrCreateThread(profile.id)
      await proposePaymentInChat(thread.id, profile.id, profile.displayName, Number(paymentAmount))
      setPaymentDialogOpen(false)
      setPaymentAmount('')
      showToast({
        title: 'Proposal sent',
        description: `Funds are reserved while ${profile.displayName} considers it. They return if she declines, you cancel, or it expires.`,
        variant: 'success',
      })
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

  async function toggleMicrophone() {
    const nextMuted = !muted
    try {
      const microphone = microphoneTrackRef.current
      if (!microphone) throw new Error('The microphone is not connected.')
      await microphone.setEnabled(!nextMuted)
      setMuted(nextMuted)
    } catch (error) {
      showToast({
        title: 'Could not change microphone',
        description: error instanceof Error ? error.message : 'Check your microphone permissions.',
        variant: 'error',
      })
    }
  }

  async function toggleCamera() {
    const nextCameraOn = !cameraOn
    try {
      const camera = cameraTrackRef.current
      if (!camera) throw new Error('The camera is not connected.')
      await camera.setEnabled(nextCameraOn)
      setCameraOn(nextCameraOn)
    } catch (error) {
      showToast({
        title: 'Could not change camera',
        description: error instanceof Error ? error.message : 'Check your camera permissions.',
        variant: 'error',
      })
    }
  }

  async function toggleScreenShare() {
    try {
      const client = clientRef.current
      if (!client) throw new Error('The call is not connected.')
      const currentTrack = screenShareTrackRef.current
      if (currentTrack) {
        await client.unpublish(currentTrack)
        currentTrack.stop()
        currentTrack.close()
        screenShareTrackRef.current = null
        setSharingScreen(false)
        return
      }

      const { default: AgoraRTC } = await import('agora-rtc-sdk-ng')
      const track = await AgoraRTC.createScreenVideoTrack({ encoderConfig: '1080p_1' }, 'disable')
      screenShareTrackRef.current = track
      track.on('track-ended', () => {
        void client.unpublish(track).catch(() => {})
        track.close()
        if (screenShareTrackRef.current === track) screenShareTrackRef.current = null
        setSharingScreen(false)
      })
      await client.publish(track)
      setSharingScreen(true)
    } catch (error) {
      showToast({
        title: 'Could not share screen',
        description: error instanceof Error ? error.message : 'Screen sharing is unavailable.',
        variant: 'error',
      })
    }
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') void hangUp()
    }
    document.addEventListener('keydown', onKeyDown)
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = ''
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Best-effort: tell the backend the call is over if this screen unmounts any
  // other way (navigation, etc.) without the hang-up button being pressed.
  useEffect(() => {
    return () => {
      if (!endedRef.current) {
        void endCall(callId).catch((error: unknown) => {
          showToast({
            title: 'Could not end the call',
            description: error instanceof ApiError ? error.message : 'The server will time out the call.',
            variant: 'error',
          })
        })
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callId, showToast])

  return createPortal(
    <>
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={`${mode === 'video' ? 'Video' : 'Voice'} call with ${profile.displayName}`}
      className="fixed inset-0 z-50 flex flex-col items-center justify-between overflow-hidden bg-[#080808] text-white"
    >
      {mode === 'video' && remoteVideoTrack && (
        <div ref={remoteVideoRef} className="absolute inset-0 size-full [&_video]:size-full [&_video]:object-cover" />
      )}
      {!remoteVideoTrack && profile.photos[0] && (
        <div
          className={`absolute inset-0 scale-110 bg-cover bg-center ${mode === 'video' ? 'opacity-45 blur-xl' : 'opacity-35 blur-2xl'}`}
          style={{ backgroundImage: `url(${profile.photos[0]})` }}
          aria-hidden="true"
        />
      )}
      {mode === 'voice' && (
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_35%,rgba(255,140,100,0.18),transparent_32%),radial-gradient(circle_at_50%_100%,rgba(255,90,60,0.12),transparent_38%),#080808]" aria-hidden="true" />
      )}
      <div className="absolute inset-0 bg-gradient-to-b from-black/55 via-transparent to-black/75" aria-hidden="true" />

      {sharingScreen && (
        <div className="absolute left-1/2 top-[max(20px,env(safe-area-inset-top))] z-20 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full bg-primary-500 px-3 py-1.5 text-xs font-semibold shadow-float">
          <MonitorUp className="size-3.5" aria-hidden="true" /> You're sharing your screen
        </div>
      )}

      <header className="relative z-20 flex w-full items-start justify-between px-4 pt-[max(18px,env(safe-area-inset-top))] sm:px-7 sm:pt-6">
        <div className="rounded-2xl border border-white/10 bg-black/25 px-3 py-2 backdrop-blur-lg">
          <p className="text-sm font-bold leading-tight">{profile.displayName}</p>
          <p className="mt-1 text-[11px] font-medium text-white/65">
            {connected ? `${mode === 'video' ? 'Video' : 'Voice'} · ${formatElapsed(elapsed)}` : status === 'connecting' ? 'Connecting…' : 'Ringing…'}
          </p>
        </div>
        {isPayingCaller && callCredits !== undefined && (
          <Link
            to="/credits/shop"
            className={`flex items-center gap-1.5 rounded-full border px-3 py-2 text-xs font-bold backdrop-blur-lg transition-colors ${
              callCredits <= LOW_CREDIT_WARNING_THRESHOLD ? 'border-danger/30 bg-danger/90 text-white' : 'border-white/10 bg-black/25 text-white'
            }`}
          >
            <Coins className="size-3.5" aria-hidden="true" />
            {callCredits}
          </Link>
        )}
      </header>

      {mode === 'voice' && (
        <div className="absolute left-1/2 top-[42%] z-10 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center">
          <div className="relative mb-7">
            <div className="absolute inset-[-28px] rounded-full border border-primary-300/20 animate-pulse" />
            <div className="absolute inset-[-14px] rounded-full border border-white/10" />
            <ProfileAvatarLink id={profile.id} name={profile.displayName}>
              <Avatar name={profile.displayName} src={profile.photos[0]} size="xl" className="size-36 border-4 border-white/20 text-3xl shadow-float" />
            </ProfileAvatarLink>
          </div>
          <p className="text-2xl font-bold sm:text-3xl">{profile.displayName}</p>
          <p className="mt-2 text-sm font-medium text-white/65">
            {connected ? formatElapsed(elapsed) : status === 'connecting' ? mediaError ? 'Media connection failed' : mediaConnected ? 'Waiting to connect…' : 'Connecting…' : 'Calling…'}
          </p>
        </div>
      )}

      {mode === 'video' && !remoteVideoTrack && (
        <div className="absolute left-1/2 top-[42%] z-10 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center text-center">
          <ProfileAvatarLink id={profile.id} name={profile.displayName}>
            <Avatar name={profile.displayName} src={profile.photos[0]} size="xl" className="size-28 border-4 border-white/20 text-2xl shadow-float" />
          </ProfileAvatarLink>
          <p className="mt-5 text-2xl font-bold">{profile.displayName}</p>
          <p className="mt-2 text-sm font-medium text-white/65">
            {connected ? 'Live' : status === 'connecting' ? 'Setting up your call…' : 'Ringing…'}
          </p>
        </div>
      )}

      {mediaError && (
        <div className="absolute left-1/2 top-24 z-30 w-[calc(100%-32px)] max-w-sm -translate-x-1/2 rounded-2xl border border-red-300/20 bg-red-950/80 p-3 text-center backdrop-blur-lg">
          <p role="alert" className="text-sm text-red-100">{mediaError}</p>
        </div>
      )}
      {mediaError && (
        <button
          type="button"
          className="absolute left-1/2 top-40 z-30 -translate-x-1/2 rounded-full border border-white/15 bg-white/15 px-4 py-2 text-sm font-semibold backdrop-blur-lg"
          onClick={() => setRetryConnection((value) => value + 1)}
        >
          Retry media connection
        </button>
      )}

      {mode === 'video' && localVideoTrack && cameraOn && (
        <div
          ref={localVideoRef}
          className="absolute bottom-36 right-4 z-10 aspect-[3/4] w-24 overflow-hidden rounded-2xl border-2 border-white/30 bg-black shadow-float sm:bottom-36 sm:right-8 sm:aspect-video sm:w-44 [&_video]:size-full [&_video]:object-cover"
        />
      )}

      <div className="absolute inset-x-0 bottom-0 z-20 flex justify-center pb-[max(18px,env(safe-area-inset-bottom))] sm:pb-8">
        <div className="flex items-end justify-center gap-2 rounded-[28px] border border-white/10 bg-black/35 px-2 py-2.5 shadow-float backdrop-blur-2xl sm:gap-3 sm:px-3">
          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={() => void toggleMicrophone()}
              aria-label={muted ? 'Unmute' : 'Mute'}
              aria-pressed={muted}
              disabled={!mediaConnected}
              className={`flex size-11 cursor-pointer items-center justify-center rounded-full transition-all sm:size-12 ${
                muted ? 'bg-white text-ink-900' : 'bg-white/12 text-white hover:bg-white/20'
              }`}
            >
              {muted ? <MicOff className="size-5" aria-hidden="true" /> : <Mic className="size-5" aria-hidden="true" />}
            </button>
            <span className="text-[9px] font-semibold text-white/65">{muted ? 'Unmute' : 'Mute'}</span>
          </div>

          {mode === 'video' && (
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={() => void toggleCamera()}
                aria-label={cameraOn ? 'Turn camera off' : 'Turn camera on'}
                aria-pressed={!cameraOn}
                disabled={!mediaConnected}
                className={`flex size-11 cursor-pointer items-center justify-center rounded-full transition-all sm:size-12 ${
                  !cameraOn ? 'bg-white text-ink-900' : 'bg-white/12 text-white hover:bg-white/20'
                }`}
              >
                {cameraOn ? <Video className="size-5" aria-hidden="true" /> : <VideoOff className="size-5" aria-hidden="true" />}
              </button>
              <span className="text-[9px] font-semibold text-white/65">{cameraOn ? 'Camera' : 'Start'}</span>
            </div>
          )}

          {mode === 'video' && (
            <div className="hidden flex-col items-center gap-1.5 sm:flex">
              <button
                type="button"
                onClick={() => void toggleScreenShare()}
                aria-label={sharingScreen ? 'Stop sharing your screen' : 'Share your screen'}
                aria-pressed={sharingScreen}
                disabled={!mediaConnected}
                className={`flex size-12 cursor-pointer items-center justify-center rounded-full transition-all ${
                  sharingScreen ? 'bg-white text-ink-900' : 'bg-white/12 text-white hover:bg-white/20'
                }`}
              >
                {sharingScreen ? <MonitorX className="size-5" aria-hidden="true" /> : <MonitorUp className="size-5" aria-hidden="true" />}
              </button>
              <span className="text-[9px] font-semibold text-white/65">Share</span>
            </div>
          )}

          {mode === 'video' && (
            <div className="relative flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={() => setGiftPickerOpen((v) => !v)}
                disabled={!connected}
                aria-label="Send a gift"
                aria-pressed={giftPickerOpen}
                className="flex size-11 cursor-pointer items-center justify-center rounded-full bg-white/12 text-white transition-all hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40 sm:size-12"
              >
                <Gift className="size-5" aria-hidden="true" />
              </button>
              <span className="text-[9px] font-semibold text-white/65">Gift</span>
              {giftPickerOpen && (
                <div className="absolute bottom-full left-1/2 mb-3 w-56 -translate-x-1/2 rounded-2xl bg-white p-3 text-ink-900 shadow-float">
                  {ownedGifts.length === 0 ? (
                    <Link to="/gifts/shop" onClick={() => setGiftPickerOpen(false)} className="block text-sm font-semibold text-primary-600 hover:underline">
                      You have no gifts. Visit the gift shop →
                    </Link>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {ownedGifts.map(({ gift, quantity }) => (
                        <button
                          key={gift.id}
                          type="button"
                          onClick={() => void handleSendGift(gift.id)}
                          disabled={sendingGiftId !== null}
                          aria-busy={sendingGiftId === gift.id}
                          className="flex flex-col items-center gap-0.5 rounded-xl px-2 py-1.5 hover:bg-ink-50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {sendingGiftId === gift.id ? (
                            <Loader2 className="size-5 animate-spin" aria-hidden="true" />
                          ) : (
                            <span className="text-xl">{gift.emoji}</span>
                          )}
                          <span className="text-[10px] font-semibold text-ink-500">×{quantity}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {canProposePayment && (
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPaymentDialogOpen(true)}
                disabled={!connected}
                aria-label="Propose a meetup payment"
                className="flex size-11 cursor-pointer items-center justify-center rounded-full bg-white/12 text-white transition-all hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40 sm:size-12"
              >
                <HeartHandshake className="size-5" aria-hidden="true" />
              </button>
              <span className="text-[9px] font-semibold text-white/65">Meetup</span>
            </div>
          )}

          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={() => void hangUp()}
              aria-label="End call"
              className="flex size-14 cursor-pointer items-center justify-center rounded-full bg-danger text-white shadow-float transition-all hover:scale-105 active:scale-95 hover:bg-danger/90 sm:size-14"
            >
              <PhoneOff className="size-6" aria-hidden="true" />
            </button>
            <span className="text-[9px] font-semibold text-white/65">End</span>
          </div>

          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSpeakerOn((v) => !v)}
              aria-label={speakerOn ? 'Turn speaker off' : 'Turn speaker on'}
              aria-pressed={!speakerOn}
              className={`flex size-11 cursor-pointer items-center justify-center rounded-full transition-all sm:size-12 ${
                !speakerOn ? 'bg-white text-ink-900' : 'bg-white/12 text-white hover:bg-white/20'
              }`}
            >
              {speakerOn ? <Volume2 className="size-5" aria-hidden="true" /> : <VolumeX className="size-5" aria-hidden="true" />}
            </button>
            <span className="text-[9px] font-semibold text-white/65">{speakerOn ? 'Speaker' : 'Quiet'}</span>
          </div>
        </div>
      </div>
    </div>

    <Dialog
      open={paymentDialogOpen}
      onClose={() => setPaymentDialogOpen(false)}
      title={`Propose a payment to ${profile.displayName}`}
      description="Funds are reserved from your wallet while she considers the proposal. If she declines, you cancel, or it expires in 7 days, they return to your wallet."
    >
      <div className="flex flex-col gap-4">
        <Field id="call-payment-amount" label="Amount (₦)">
          <Input
            id="call-payment-amount"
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
    </>,
    document.body,
  )
}
