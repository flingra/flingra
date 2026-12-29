import type { MouseEventHandler, ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useSessionStore } from '@/lib/stores/session-store'
import { cn } from '@/lib/utils'

export function ProfileAvatarLink({
  id,
  name,
  children,
  className,
  onClick,
  ariaLabel,
}: {
  id: string
  name: string
  children: ReactNode
  className?: string
  onClick?: MouseEventHandler<HTMLAnchorElement>
  ariaLabel?: string
}) {
  const accountId = useSessionStore((state) => state.session?.accountId)

  return (
    <Link
      to={id === accountId ? '/settings/profile' : `/profiles/${encodeURIComponent(id)}`}
      aria-label={ariaLabel ?? `View ${name}'s profile`}
      onClick={onClick}
      className={cn(
        'inline-flex shrink-0 cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2',
        className,
      )}
    >
      {children}
    </Link>
  )
}
