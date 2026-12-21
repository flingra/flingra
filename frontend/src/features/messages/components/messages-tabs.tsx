import { cn } from '@/lib/utils'

export type MessagesTab = 'chats' | 'calls'

export function MessagesTabs({
  activeTab,
  onTabChange,
  className,
}: {
  activeTab: MessagesTab
  onTabChange: (tab: MessagesTab) => void
  className?: string
}) {
  return (
    <div
      role="group"
      aria-label="Messages sections"
      className={cn('mb-5 inline-flex w-full max-w-[260px] rounded-full bg-ink-100 p-1 sm:mb-0', className)}
    >
      <button
        type="button"
        aria-pressed={activeTab === 'chats'}
        onClick={() => onTabChange('chats')}
        className={`flex-1 rounded-full px-4 py-2 text-center text-sm font-medium transition-all duration-200 ${
          activeTab === 'chats' ? 'bg-white text-ink-900 shadow-soft' : 'text-ink-500 hover:text-ink-900'
        }`}
      >
        Chats
      </button>
      <button
        type="button"
        aria-pressed={activeTab === 'calls'}
        onClick={() => onTabChange('calls')}
        className={`flex-1 rounded-full px-4 py-2 text-center text-sm font-medium transition-all duration-200 ${
          activeTab === 'calls' ? 'bg-white text-ink-900 shadow-soft' : 'text-ink-500 hover:text-ink-900'
        }`}
      >
        Calls
      </button>
    </div>
  )
}
