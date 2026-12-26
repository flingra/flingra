import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Logo } from '@/components/logo'
import { cn } from '@/lib/utils'

interface AuthPageShellProps {
  title: string
  subtitle?: string
  children: ReactNode
  footer?: ReactNode
  maxWidth?: string
}

export function AuthPageShell({ title, subtitle, children, footer, maxWidth = 'max-w-md' }: AuthPageShellProps) {
  return (
    <div className="relative flex h-full flex-col items-center justify-start overflow-y-auto bg-[#fffaf7] px-4 py-5 sm:justify-center sm:px-6 sm:py-8">
      <span
        className="pointer-events-none absolute -left-24 -top-24 size-72 rounded-full bg-primary-200/35 blur-3xl"
        aria-hidden="true"
      />
      <span
        className="pointer-events-none absolute -bottom-28 -right-24 size-80 rounded-full bg-primary-300/25 blur-3xl"
        aria-hidden="true"
      />

      <div className={cn('relative w-full animate-auth-in', maxWidth)}>
        <Link to="/" aria-label="Flingra home" className="mb-5 flex justify-center sm:mb-6">
          <Logo className="text-ink-900" />
        </Link>
        <div className="text-center">
          <h1 className="text-[1.75rem] font-extrabold tracking-[-0.025em] text-ink-900 sm:text-3xl">{title}</h1>
          {subtitle && <p className="mt-1.5 text-sm text-ink-500">{subtitle}</p>}
        </div>
        <div className="mt-5 sm:mt-6">{children}</div>
        {footer && <div className="mt-5 text-center text-sm text-ink-500">{footer}</div>}
      </div>
    </div>
  )
}
