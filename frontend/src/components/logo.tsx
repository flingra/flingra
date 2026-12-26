import { cn } from '@/lib/utils'

export function Logo({ className, mark = false }: { className?: string; mark?: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-2 font-extrabold tracking-tight', className)}>
      <span className="relative inline-flex size-7 shrink-0 items-center justify-center" aria-hidden="true">
        <svg className="size-full" viewBox="0 0 32 32" fill="none">
          <circle cx="16" cy="16" r="14" className="fill-primary-500" />
          <circle cx="11.5" cy="12.5" r="5" fill="white" />
          <circle cx="20.5" cy="20.5" r="5" fill="white" fillOpacity="0.60" />
          <path d="M15 8.2C18.2 3.9 23.2 2.5 27.1 5.2C24.6 7.1 23.4 9.4 23 12.3L15 8.2Z" fill="#EF4444" />
          <rect x="13.2" y="7.7" width="11.3" height="3.4" rx="1.7" transform="rotate(-2 13.2 7.7)" fill="white" />
          <circle cx="27.4" cy="5" r="2.5" fill="white" />
        </svg>
      </span>
      {!mark && 'Flingra'}
    </span>
  )
}
