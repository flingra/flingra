import { useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, MessageCircle, Search, ShieldCheck, Sparkles } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { ProfileAvatarLink } from '@/components/ui/profile-avatar-link'
import { Button } from '@/components/ui/button'
import { EmptyState, ErrorState } from '@/components/ui/state-message'
import { PageSpinner } from '@/components/ui/spinner'
import { useToast } from '@/components/ui/toast'
import { CallHistoryPanel } from '@/features/calls/pages/call-history-page'
import {
  acceptInterestRequest,
  declineInterestRequest,
  listIncomingInterestRequests,
  listThreads,
} from '@/lib/api/chat'
import { ApiError } from '@/lib/api/types'
import { MessagesTabs, type MessagesTab } from '@/features/messages/components/messages-tabs'

function formatThreadDate(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''

  const now = new Date()
  const isToday = date.toDateString() === now.toDateString()
  if (isToday) return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday'

  const isThisYear = date.getFullYear() === now.getFullYear()
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(isThisYear ? {} : { year: 'numeric' }),
  })
}

export function MessagesInboxPage() {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const location = useLocation()
  const [search, setSearch] = useState('')
  const [activeTab, setActiveTab] = useState<MessagesTab>(() => {
    const state = location.state as { messagesTab?: unknown } | null
    return state?.messagesTab === 'calls' ? 'calls' : 'chats'
  })
  const [responding, setResponding] = useState<{ id: string; action: 'accept' | 'decline' } | null>(null)
  const {
    data: threads = [],
    isLoading: threadsLoading,
    isError: threadsError,
    refetch: refetchThreads,
  } = useQuery({
    queryKey: ['chat-threads'],
    queryFn: listThreads,
  })
  const {
    data: incomingRequests = [],
    isLoading: requestsLoading,
    isError: requestsError,
    refetch: refetchRequests,
  } = useQuery({
    queryKey: ['chat-interests'],
    queryFn: listIncomingInterestRequests,
  })
  const filteredThreads = useMemo(() => {
    const query = search.trim().toLocaleLowerCase()
    if (!query) return threads
    return threads.filter((thread) =>
      `${thread.otherName} ${thread.lastMessage}`.toLocaleLowerCase().includes(query),
    )
  }, [search, threads])

  async function handleInterestResponse(interestId: string, action: 'accept' | 'decline') {
    setResponding({ id: interestId, action })
    try {
      if (action === 'accept') {
        await acceptInterestRequest(interestId)
        showToast({ title: 'Interest accepted', description: 'You can now chat with this person.', variant: 'success' })
      } else {
        await declineInterestRequest(interestId)
        showToast({ title: 'Interest declined', variant: 'info' })
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['chat-interests'] }),
        queryClient.invalidateQueries({ queryKey: ['chat-threads'] }),
      ])
    } catch (error) {
      showToast({
        title: action === 'accept' ? 'Could not accept interest' : 'Could not decline interest',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setResponding(null)
    }
  }

  if (activeTab === 'chats' && (threadsLoading || requestsLoading)) {
    return <PageSpinner label="Loading messages" />
  }

  return (
    <section className="mx-auto max-w-6xl px-4 pb-8 pt-6 sm:px-6 sm:pt-9">
      <header className="mb-6 flex flex-col gap-5 sm:mb-8 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.16em] text-primary-600">
            <MessageCircle className="size-4" aria-hidden="true" />
            Your space
          </p>
          <h1 className="text-3xl font-extrabold tracking-tight text-ink-900 sm:text-4xl">Messages</h1>
          <p className="mt-2 text-sm text-ink-500 sm:text-base">Good connections start with a conversation.</p>
        </div>
        <MessagesTabs activeTab={activeTab} onTabChange={setActiveTab} className="mb-0" />
      </header>

      <div
        className={
          activeTab === 'chats'
            ? 'grid gap-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(260px,0.8fr)] lg:items-start'
            : 'hidden'
        }
      >
        <div className="min-w-0 space-y-6">
          {requestsError && (
            <ErrorState
              title="Couldn't load interest requests"
              action={{ label: 'Try again', onClick: () => void refetchRequests() }}
            />
          )}

          {incomingRequests.length > 0 && (
            <section aria-labelledby="interest-requests-heading">
              <div className="mb-3 flex items-center justify-between gap-3">
                <div>
                  <h2 id="interest-requests-heading" className="text-lg font-bold text-ink-900">
                    New interest
                  </h2>
                  <p className="mt-0.5 text-sm text-ink-500">People hoping to get to know you.</p>
                </div>
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary-100 text-sm font-bold text-primary-700">
                  {incomingRequests.length}
                </span>
              </div>
              <div className="divide-y divide-ink-100 overflow-hidden rounded-3xl border border-ink-100 bg-white shadow-soft">
                {incomingRequests.map((request) => {
                  const isResponding = responding?.id === request.id
                  const isBusy = responding !== null
                  const dateLabel = formatThreadDate(request.createdAt)

                  return (
                    <article key={request.id} className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:p-5">
                      <ProfileAvatarLink id={request.senderId} name={request.senderName}>
                        <Avatar name={request.senderName} src={request.senderPhoto} size="lg" />
                      </ProfileAvatarLink>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-3">
                          <p className="text-sm font-bold text-ink-900">
                            {request.senderName} is interested in you
                          </p>
                          {dateLabel && <span className="shrink-0 pt-0.5 text-xs text-ink-400">{dateLabel}</span>}
                        </div>
                        <p className="mt-1 text-sm leading-5 text-ink-500">
                          Accept to open a conversation, or pass if it doesn’t feel right.
                        </p>
                      </div>
                      <div className="flex gap-2 sm:shrink-0">
                        <Button
                          size="sm"
                          loading={isResponding && responding?.action === 'accept'}
                          disabled={isBusy}
                          onClick={() => void handleInterestResponse(request.id, 'accept')}
                          className="flex-1 sm:flex-none"
                        >
                          Say hello
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          loading={isResponding && responding?.action === 'decline'}
                          disabled={isBusy}
                          onClick={() => void handleInterestResponse(request.id, 'decline')}
                          className="flex-1 sm:flex-none"
                        >
                          Pass
                        </Button>
                      </div>
                    </article>
                  )
                })}
              </div>
            </section>
          )}

          {threadsError ? (
            <ErrorState
              title="Couldn't load your conversations"
              action={{ label: 'Try again', onClick: () => void refetchThreads() }}
            />
          ) : threads.length > 0 ? (
            <section aria-labelledby="conversations-heading">
              <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <h2 id="conversations-heading" className="text-lg font-bold text-ink-900">Your conversations</h2>
                  <p className="mt-0.5 text-sm text-ink-500">
                    {threads.length} {threads.length === 1 ? 'conversation' : 'conversations'}
                  </p>
                </div>
                <label className="relative block sm:w-64">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-400" aria-hidden="true" />
                  <input
                    type="search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Find a conversation"
                    aria-label="Find a conversation"
                    className="h-11 w-full rounded-xl border border-ink-100 bg-white pl-9 pr-3 text-sm text-ink-900 shadow-sm outline-none transition focus:border-primary-300 focus:ring-4 focus:ring-primary-100"
                  />
                </label>
              </div>
              <div className="divide-y divide-ink-100 overflow-hidden rounded-3xl border border-ink-100 bg-white shadow-soft">
                {filteredThreads.length > 0 ? (
                  filteredThreads.map((thread) => (
                    <div
                      key={thread.id}
                      className="group flex min-h-20 items-center gap-3 px-4 py-4 transition-colors hover:bg-primary-50/50 sm:gap-4 sm:px-5"
                    >
                      <ProfileAvatarLink id={thread.otherId} name={thread.otherName}>
                        <Avatar name={thread.otherName} src={thread.otherPhoto} size="lg" />
                      </ProfileAvatarLink>
                      <Link
                        to={`/messages/${encodeURIComponent(thread.id)}`}
                        aria-label={`Open conversation with ${thread.otherName}`}
                        className="flex min-w-0 flex-1 items-center gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center justify-between gap-3">
                            <span className="truncate text-sm font-bold text-ink-900">{thread.otherName}</span>
                            <span className="shrink-0 text-xs text-ink-400">{formatThreadDate(thread.lastMessageAt)}</span>
                          </span>
                          <span className="mt-1 block truncate text-sm text-ink-500">
                            {thread.lastMessage || 'Conversation started'}
                          </span>
                        </span>
                        <ArrowRight className="size-4 shrink-0 text-ink-300 transition group-hover:translate-x-0.5 group-hover:text-primary-500" aria-hidden="true" />
                      </Link>
                    </div>
                  ))
                ) : (
                  <p className="px-5 py-8 text-center text-sm text-ink-500">
                    No conversations match “{search.trim()}”.
                  </p>
                )}
              </div>
            </section>
          ) : incomingRequests.length === 0 && !requestsError ? (
            <div className="space-y-4 rounded-3xl border border-ink-100 bg-white p-5 shadow-soft sm:p-8">
              <EmptyState
                title="Your next good conversation starts here"
                description="When an interest request is accepted, the conversation will appear in this space."
              />
              <Link
                to="/discover"
                className="mx-auto flex min-h-11 w-fit items-center gap-2 rounded-full bg-primary-500 px-5 text-sm font-bold text-white transition-colors hover:bg-primary-600"
              >
                Discover people <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </div>
          ) : null}
        </div>

        <aside className="hidden space-y-4 lg:block">
          <div className="overflow-hidden rounded-3xl bg-ink-900 p-6 text-white shadow-soft">
            <div className="mb-6 flex size-12 items-center justify-center rounded-2xl bg-primary-500/20 text-primary-300">
              <Sparkles className="size-6" aria-hidden="true" />
            </div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-300">Make it yours</p>
            <h2 className="mt-2 text-2xl font-bold leading-tight">A thoughtful hello goes a long way.</h2>
            <p className="mt-3 text-sm leading-6 text-white/65">
              Mention something you noticed on their profile and let the conversation find its own pace.
            </p>
            <Link
              to="/discover"
              className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-full bg-white px-4 text-sm font-bold text-ink-900 transition-colors hover:bg-primary-50"
            >
              Explore profiles <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </div>
          <div className="flex gap-3 rounded-3xl border border-ink-100 bg-white p-5">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-success/10 text-success">
              <ShieldCheck className="size-5" aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-sm font-bold text-ink-900">Keep it comfortable</h2>
              <p className="mt-1 text-sm leading-5 text-ink-500">
                Take your time. You’re always in control of what you share.
              </p>
            </div>
          </div>
        </aside>
      </div>
      {activeTab === 'calls' && <CallHistoryPanel />}
    </section>
  )
}
