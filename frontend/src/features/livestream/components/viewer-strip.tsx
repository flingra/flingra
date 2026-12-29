import { ProfileAvatarLink } from '@/components/ui/profile-avatar-link'

interface Viewer {
  id: string
  name: string
  photo: string
}

/** Tiny bottom-left strip of who's watching, à la every real livestream app. */
export function ViewerStrip({ viewers, count }: { viewers: Viewer[]; count: number }) {
  return (
    <div className="flex items-center gap-1.5">
      <div className="flex -space-x-2">
        {viewers.slice(0, 5).map((viewer) => (
          <ProfileAvatarLink key={viewer.id} id={viewer.id} name={viewer.name}>
            <img src={viewer.photo} alt="" title={viewer.name} className="size-6 rounded-full border border-white object-cover" />
          </ProfileAvatarLink>
        ))}
      </div>
      <span className="text-[11px] font-medium text-white/90">{count} watching</span>
    </div>
  )
}
