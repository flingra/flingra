import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Phone, PhoneOff, Video as VideoIcon } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { ProfileAvatarLink } from '@/components/ui/profile-avatar-link'
import { useToast } from '@/components/ui/toast'
import { useSessionStore } from '@/lib/stores/session-store'
import { acceptCall, declineCall, listIncomingCalls } from '@/lib/api/calls'
import { ApiError } from '@/lib/api/types'
import { CallScreen, type CallParticipant } from './call-screen'
import { startRingingTone } from '@/lib/ringtone'
import { useRealtimeFallbackRefetchInterval } from '@/lib/api/realtime'

/**
 * Surfaces a real incoming call from the backend (`GET /calls/incoming`) as a private
 * accept/decline prompt, mounted once near the app root so it can interrupt any page.
 * Realtime call events invalidate this query; slower polling remains as a fallback.
 */
export function IncomingCallListener() {
  const signedIn = useSessionStore((state) => state.session?.stage === 'active')
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [activeCall, setActiveCall] = useState<{ callId: string; mode: 'video' | 'voice'; profile: CallParticipant } | null>(null)
  const [responding, setResponding] = useState(false)
  const realtimePollingInterval = useRealtimeFallbackRefetchInterval(60_000)

  const { data: incoming = [] } = useQuery({
    queryKey: ['incoming-calls'],
    queryFn: listIncomingCalls,
    enabled: signedIn && !activeCall,
    refetchInterval: realtimePollingInterval,
    refetchIntervalInBackground: false,
  })
  const ringingCall = incoming.find((call) => call.status === 'ringing')

  useEffect(() => {
    if (!ringingCall || activeCall) return
    return startRingingTone()
  }, [ringingCall?.callId, activeCall])

  async function handleAccept() {
    if (!ringingCall) return
    setResponding(true)
    try {
      const session = await acceptCall(ringingCall.callId)
      setActiveCall({
        callId: session.callId,
        mode: ringingCall.callType === 'video' ? 'video' : 'voice',
        profile: {
          id: ringingCall.callerId,
          displayName: ringingCall.callerName,
          identity: ringingCall.callerIdentity,
          photos: ringingCall.callerPhoto ? [ringingCall.callerPhoto] : [],
        },
      })
    } catch (error) {
      showToast({
        title: 'Could not accept call',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setResponding(false)
    }
  }

  async function handleDecline() {
    if (!ringingCall) return
    setResponding(true)
    try {
      await declineCall(ringingCall.callId)
      await queryClient.invalidateQueries({ queryKey: ['incoming-calls'] })
    } finally {
      setResponding(false)
    }
  }

  if (activeCall) {
    return <CallScreen callId={activeCall.callId} profile={activeCall.profile} mode={activeCall.mode} onEnd={() => setActiveCall(null)} />
  }

  if (!ringingCall) return null

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#080808]/85 p-0 backdrop-blur-xl sm:items-center sm:p-6">
      <div className="relative h-[min(680px,100dvh)] w-full overflow-hidden bg-[#171717] text-white shadow-float sm:h-[620px] sm:max-w-[390px] sm:rounded-[32px] sm:border sm:border-white/10">
        {ringingCall.callerPhoto ? (
          <img
            src={ringingCall.callerPhoto}
            alt=""
            className="absolute inset-0 size-full object-cover"
          />
        ) : (
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_28%,#5b3b32_0%,#201815_38%,#111111_72%)]" />
        )}
        <div className="absolute inset-0 bg-gradient-to-b from-black/55 via-black/5 to-black/90" aria-hidden="true" />

        <div className="relative z-10 flex h-full flex-col items-center px-6 pb-[max(24px,env(safe-area-inset-bottom))] pt-[max(24px,env(safe-area-inset-top))]">
          <div className="flex items-center gap-2 rounded-full border border-white/15 bg-black/25 px-3 py-1.5 text-xs font-semibold backdrop-blur-md">
            <span className="size-2 rounded-full bg-primary-400 animate-pulse" />
            Incoming {ringingCall.callType === 'video' ? 'video' : 'voice'} call
          </div>

          <div className="mt-auto mb-8 flex flex-col items-center">
            <div className="relative mb-5">
              <div className="absolute inset-[-18px] rounded-full border border-white/15 animate-pulse" />
              <ProfileAvatarLink id={ringingCall.callerId} name={ringingCall.callerName}>
                <Avatar
                  name={ringingCall.callerName}
                  src={ringingCall.callerPhoto ?? undefined}
                  size="xl"
                  className="size-32 border-4 border-white/25 text-2xl shadow-float"
                />
              </ProfileAvatarLink>
            </div>
            <p className="text-center text-[28px] font-bold leading-tight">{ringingCall.callerName}</p>
            <p className="mt-2 text-sm font-medium text-white/65">
              {ringingCall.callType === 'video' ? 'Video call from Flingra' : 'Voice call from Flingra'}
            </p>
          </div>

          <div className="flex w-full max-w-[280px] items-end justify-between">
            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={handleDecline}
                disabled={responding}
                aria-label="Decline call"
                className="flex size-16 cursor-pointer items-center justify-center rounded-full bg-danger text-white shadow-float transition-transform hover:scale-105 active:scale-95 disabled:opacity-50"
              >
                <PhoneOff className="size-6" aria-hidden="true" />
              </button>
              <span className="text-xs font-semibold text-white/80">Decline</span>
            </div>
            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={handleAccept}
                disabled={responding}
                aria-label="Accept call"
                className="flex size-16 cursor-pointer items-center justify-center rounded-full bg-[#22a66a] text-white shadow-float transition-transform hover:scale-105 active:scale-95 disabled:opacity-50"
              >
                {ringingCall.callType === 'video' ? <VideoIcon className="size-6" aria-hidden="true" /> : <Phone className="size-6" aria-hidden="true" />}
              </button>
              <span className="text-xs font-semibold text-white/80">Accept</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
