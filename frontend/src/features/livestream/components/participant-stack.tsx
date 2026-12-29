import { ProfileAvatarLink } from '@/components/ui/profile-avatar-link'

interface Participant {
  id: string
  name: string
  photo: string
}

/** Guest tiles stack from the top-right corner downward; tapping one brings it into focus. */
export function ParticipantStack({
  participants,
  focusedId,
  onFocus,
}: {
  participants: Participant[]
  focusedId: string
  onFocus: (id: string) => void
}) {
  const others = participants.filter((participant) => participant.id !== focusedId)
  if (others.length === 0) return null

  return (
    <div className="absolute right-3 top-20 z-10 flex flex-col gap-2">
      {others.map((participant) => (
        <div
          key={participant.id}
          className="relative size-16 overflow-hidden rounded-xl border-2 border-white/70 shadow-float transition-transform hover:scale-105"
        >
          <ProfileAvatarLink
            id={participant.id}
            name={participant.name}
            className="absolute inset-0 size-full overflow-hidden rounded-xl"
          >
            <img src={participant.photo} alt="" className="size-full object-cover" />
          </ProfileAvatarLink>
          <button
            type="button"
            onClick={() => onFocus(participant.id)}
            aria-label={`Switch to ${participant.name}'s stream`}
            className="absolute inset-x-0 bottom-0 z-10 cursor-pointer truncate bg-black/55 px-1 py-0.5 text-[10px] font-medium text-white"
          >
            {participant.name}
          </button>
        </div>
      ))}
    </div>
  )
}
