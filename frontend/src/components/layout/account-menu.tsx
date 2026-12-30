import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, Crown, LifeBuoy, LogOut, Settings, User, UserRound } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { ProfileAvatarLink } from '@/components/ui/profile-avatar-link'
import { useSignOut } from '@/lib/hooks/use-sign-out'

export function AccountMenu({ id, name, photo }: { id: string; name: string; photo?: string }) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const { isSigningOut, signOutAndRedirect } = useSignOut()

  useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  async function handleSignOut() {
    if (await signOutAndRedirect()) setOpen(false)
  }

  return (
    <div className="relative" ref={containerRef}>
      <div className="flex items-center gap-1 rounded-full border border-ink-100 py-1 pl-1 pr-1.5 shadow-soft transition-shadow hover:shadow-float">
        <ProfileAvatarLink id={id} name={name} onClick={() => setOpen(false)}>
          <Avatar name={name} src={photo} size="sm" />
        </ProfileAvatarLink>
        <button
          type="button"
          onClick={() => setOpen((current) => !current)}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="Account menu"
          className="flex size-7 cursor-pointer items-center justify-center rounded-full hover:bg-ink-50"
        >
          <ChevronDown className="size-4 text-ink-400" aria-hidden="true" />
        </button>
      </div>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-40 mt-2 w-56 overflow-hidden rounded-2xl border border-ink-100 bg-white py-2 shadow-float"
        >
          <Link
            to="/profile"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="flex items-center gap-3 px-4 py-2.5 text-sm text-ink-700 hover:bg-ink-50"
          >
            <UserRound className="size-4" aria-hidden="true" /> My profile
          </Link>
          <Link
            to="/settings/profile"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="flex items-center gap-3 px-4 py-2.5 text-sm text-ink-700 hover:bg-ink-50"
          >
            <User className="size-4" aria-hidden="true" /> Edit profile
          </Link>
          <Link
            to="/vip"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="flex items-center gap-3 px-4 py-2.5 text-sm text-ink-700 hover:bg-ink-50"
          >
            <Crown className="size-4" aria-hidden="true" /> VIP &amp; membership
          </Link>
          <Link
            to="/settings"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="flex items-center gap-3 px-4 py-2.5 text-sm text-ink-700 hover:bg-ink-50"
          >
            <Settings className="size-4" aria-hidden="true" /> Settings
          </Link>
          <Link
            to="/safety"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="flex items-center gap-3 px-4 py-2.5 text-sm text-ink-700 hover:bg-ink-50"
          >
            <LifeBuoy className="size-4" aria-hidden="true" /> Safety &amp; help
          </Link>
          <div className="my-1 border-t border-ink-100" />
          <button
            type="button"
            role="menuitem"
            onClick={() => void handleSignOut()}
            disabled={isSigningOut}
            aria-busy={isSigningOut}
            className="flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left text-sm text-danger hover:bg-danger/5 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <LogOut className="size-4" aria-hidden="true" />
            {isSigningOut ? 'Signing out...' : 'Sign out'}
          </button>
        </div>
      )}
    </div>
  )
}
