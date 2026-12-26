import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Menu } from 'lucide-react'
import { Logo } from '@/components/logo'
import { buttonVariants } from '@/components/ui/button'
import { Drawer } from '@/components/ui/drawer'
import { cn } from '@/lib/utils'
import { useSessionStore } from '@/lib/stores/session-store'
import { getOwnProfile } from '@/lib/api/profiles'
import { AccountMenu } from './account-menu'
import { NotificationBell } from './notification-bell'

export function Header({ minimal = false }: { minimal?: boolean }) {
  const session = useSessionStore((state) => state.session)
  const location = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  const signedIn = session?.stage === 'active'
  const { data: profile } = useQuery({ queryKey: ['own-profile'], queryFn: getOwnProfile, enabled: signedIn, retry: false })

  // The pre-access flow (landing, sign up, sign in, verify, password reset) gets
  // just a centered logo — no nav, no account chrome — until the user is in.
  if (minimal) {
    const landing = location.pathname === '/'
    return (
      <header className={cn(
        'sticky top-0 z-30 border-b backdrop-blur',
        landing ? 'border-white/10 bg-[#17100e]' : 'border-ink-100 bg-white/90',
      )}>
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-center px-4 sm:px-6">
          <Link to="/" aria-label="Flingra home">
            <Logo className={landing ? 'text-white' : 'text-ink-900'} />
          </Link>
        </div>
      </header>
    )
  }

  // Primary navigation lives in the BottomNav. The header keeps notifications
  // and account-scoped destinations in the profile dropdown.
  if (signedIn) {
    return (
      <header className="sticky top-0 z-30 border-b border-ink-100 bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link to="/discover" aria-label="Flingra home">
            <Logo className="text-ink-900" />
          </Link>
          <div className="flex items-center gap-2.5">
            <NotificationBell />
            <AccountMenu id={session.accountId} name={profile?.displayName ?? session.maskedContact} photo={profile?.photos[0]} />
          </div>
        </div>
      </header>
    )
  }

  return (
    <header className="sticky top-0 z-30 border-b border-ink-100 bg-white/90 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
        <Link to="/" aria-label="Flingra home">
          <Logo className="text-ink-900" />
        </Link>

        <div className="hidden items-center gap-3 md:flex">
          <Link to="/login" className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }))}>
            Sign in
          </Link>
          <Link to="/signup" className={cn(buttonVariants({ variant: 'accent', size: 'sm' }))}>
            Join
          </Link>
        </div>

        <button
          type="button"
          onClick={() => setMenuOpen(true)}
          aria-label="Open menu"
          className="flex size-11 cursor-pointer items-center justify-center rounded-full bg-white text-ink-700 shadow-soft transition-shadow hover:shadow-float md:hidden"
        >
          <Menu className="size-5" aria-hidden="true" />
        </button>
      </div>

      <Drawer open={menuOpen} onClose={() => setMenuOpen(false)} title="Menu">
        <nav className="flex flex-col gap-1" aria-label="Mobile">
          <Link to="/login" onClick={() => setMenuOpen(false)} className="rounded-xl px-3 py-3 text-base font-medium text-ink-800 hover:bg-ink-50">
            Sign in
          </Link>
          <Link to="/signup" onClick={() => setMenuOpen(false)} className="rounded-xl px-3 py-3 text-base font-semibold text-primary-600 hover:bg-primary-50">
            Join
          </Link>
          <Link to="/safety" onClick={() => setMenuOpen(false)} className="rounded-xl px-3 py-3 text-base font-medium text-ink-800 hover:bg-ink-50">
            Safety
          </Link>
        </nav>
      </Drawer>
    </header>
  )
}
