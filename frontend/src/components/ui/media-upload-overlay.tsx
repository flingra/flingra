import type { ReactNode } from 'react'
import { CircleAlert, Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'

export type MediaUploadState = 'uploading' | 'failed'

export function MediaUploadOverlay({
  children,
  state,
  label = 'media',
  className,
}: {
  children: ReactNode
  state: MediaUploadState | null
  label?: string
  className?: string
}) {
  return (
    <div className={cn('relative overflow-hidden', className)}>
      {children}
      {state && (
        <div
          role="status"
          aria-label={`${state === 'uploading' ? 'Uploading' : 'Upload failed'} ${label}`}
          className="absolute inset-0 flex items-center justify-center bg-ink-900/30 backdrop-blur-[1px]"
        >
          {state === 'uploading' ? (
            <Loader2 className="size-8 animate-spin text-white drop-shadow" aria-hidden="true" />
          ) : (
            <CircleAlert className="size-8 text-white drop-shadow" aria-hidden="true" />
          )}
        </div>
      )}
    </div>
  )
}
