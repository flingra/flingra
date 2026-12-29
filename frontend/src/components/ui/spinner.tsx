import { Heart, Loader2, MapPin, Sparkles, Users } from 'lucide-react'
import { cn } from '@/lib/utils'

export function Spinner({ className, label = 'Loading' }: { className?: string; label?: string }) {
  return (
    <span role="status" className="inline-flex items-center gap-2 text-ink-500">
      <Loader2 className={cn('size-5 animate-spin', className)} aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </span>
  )
}

export function PageSpinner({ label = 'Loading' }: { label?: string }) {
  return <DynamicIllustrationLoader label={label} />
}

export function DynamicIllustrationLoader({
  label = 'Loading',
  compact = false,
  className,
}: {
  label?: string
  compact?: boolean
  className?: string
}) {
  return (
    <div
      role="status"
      aria-label={label}
      className={cn(
        'flex flex-col items-center justify-center text-center',
        compact ? 'gap-2 py-4' : 'min-h-[40vh] gap-3 py-10',
        className,
      )}
    >
      <div
        aria-hidden="true"
        className={cn('relative flex items-center justify-center', compact ? 'size-20' : 'size-28')}
      >
        <span className="absolute inset-3 rounded-full bg-primary-100 motion-safe:animate-pulse" />
        <span
          className="absolute inset-1 rounded-full border-2 border-dashed border-primary-200 motion-safe:animate-spin"
          style={{ animationDuration: '14s' }}
        />
        <span className="absolute -left-1 top-5 flex size-9 items-center justify-center rounded-full bg-white text-primary-500 shadow-soft motion-safe:animate-bounce">
          <Heart className="size-4" fill="currentColor" />
        </span>
        <span className="absolute -right-1 top-8 flex size-9 items-center justify-center rounded-full bg-white text-primary-500 shadow-soft motion-safe:animate-bounce [animation-delay:180ms]">
          <MapPin className="size-4" />
        </span>
        <span className="absolute bottom-1 left-5 flex size-8 items-center justify-center rounded-full bg-white text-amber-500 shadow-soft motion-safe:animate-bounce [animation-delay:360ms]">
          <Sparkles className="size-4" />
        </span>
        <span className="relative flex size-16 items-center justify-center rounded-2xl bg-primary-500 text-white shadow-soft">
          <Users className="size-8" strokeWidth={1.8} />
        </span>
      </div>
      <span className="text-sm font-semibold text-ink-700">{label}</span>
    </div>
  )
}
