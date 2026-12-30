import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Camera, Globe2, Heart, Lock, Plus, Settings2, Trash2, Video as VideoIcon } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { Button, buttonVariants } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { EmptyState, ErrorState } from '@/components/ui/state-message'
import { PageSpinner } from '@/components/ui/spinner'
import { useToast } from '@/components/ui/toast'
import { CreatePostDrawer } from '@/features/profile/components/create-post-drawer'
import { deletePost, listMyPosts, updatePostVisibility } from '@/lib/api/posts'
import { resolveMediaUrl } from '@/lib/api/client'
import { getOwnProfile } from '@/lib/api/profiles'
import type { Post } from '@/lib/api/types'
import { cn } from '@/lib/utils'

export function ProfilePage() {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [createPostOpen, setCreatePostOpen] = useState(false)
  const [postToDelete, setPostToDelete] = useState<Post | null>(null)
  const [busyPostId, setBusyPostId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)

  const profileQuery = useQuery({
    queryKey: ['own-profile'],
    queryFn: getOwnProfile,
  })
  const postsQuery = useQuery({
    queryKey: ['my-posts'],
    queryFn: listMyPosts,
    enabled: Boolean(profileQuery.data),
  })

  async function handleToggleVisibility(post: Post) {
    if (busyPostId) return
    const visibility = post.visibility === 'public' ? 'private' : 'public'
    setBusyPostId(post.id)
    try {
      await updatePostVisibility(post.id, visibility)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['my-posts'] }),
        queryClient.invalidateQueries({ queryKey: ['profile-posts'] }),
      ])
      showToast({
        title: visibility === 'public' ? 'Post shared with everyone' : 'Post is now private',
        variant: 'success',
      })
    } catch (error) {
      showToast({
        title: 'Could not change post privacy',
        description: error instanceof Error ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setBusyPostId(null)
    }
  }

  async function handleDeletePost() {
    if (!postToDelete) return
    setDeleting(true)
    try {
      await deletePost(postToDelete.id)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['my-posts'] }),
        queryClient.invalidateQueries({ queryKey: ['profile-posts'] }),
      ])
      setPostToDelete(null)
      showToast({ title: 'Post deleted', variant: 'success' })
    } catch (error) {
      showToast({
        title: 'Could not delete post',
        description: error instanceof Error ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setDeleting(false)
    }
  }

  if (profileQuery.isLoading) return <PageSpinner label="Loading your profile" />
  if (profileQuery.isError || !profileQuery.data) {
    return (
      <div className="mx-auto max-w-lg px-4 py-12">
        <ErrorState
          title="Couldn't load your profile"
          action={{ label: 'Retry', onClick: () => void profileQuery.refetch() }}
        />
      </div>
    )
  }

  const profile = profileQuery.data
  const posts = postsQuery.data ?? []
  const likes = posts.reduce((total, post) => total + post.likeCount, 0)

  return (
    <div className="mx-auto w-full max-w-5xl px-3 pb-10 pt-4 sm:px-6 sm:pt-8">
      <section className="overflow-hidden rounded-[1.75rem] border border-ink-100 bg-white shadow-soft sm:rounded-[2rem]">
        <div className="h-24 bg-gradient-to-r from-primary-100 via-rose-100 to-amber-100 sm:h-36" />
        <div className="px-4 pb-5 sm:px-7 sm:pb-7">
          <div className="-mt-11 flex items-end justify-between gap-3 sm:-mt-14">
            <Avatar
              name={profile.displayName || profile.username}
              src={profile.photos[0]}
              size="xl"
              className="size-24 border-4 border-white shadow-md sm:size-28"
            />
            <Link
              to="/settings/profile"
              className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'mb-1')}
            >
              <Settings2 className="size-4" aria-hidden="true" />
              Edit profile
            </Link>
          </div>

          <div className="mt-3">
            <h1 className="text-xl font-bold tracking-tight text-ink-900 sm:text-2xl">
              {profile.displayName || profile.username}
            </h1>
            <p className="mt-0.5 text-sm text-ink-500">@{profile.username}</p>
            {profile.bio ? (
              <p className="mt-3 max-w-2xl whitespace-pre-wrap text-sm leading-relaxed text-ink-700 sm:text-base">
                {profile.bio}
              </p>
            ) : (
              <p className="mt-3 text-sm text-ink-500">Add a bio to tell people a little about yourself.</p>
            )}
            {profile.moderationStatus === 'pending' && (
              <p className="mt-3 inline-flex rounded-full bg-warning/10 px-3 py-1 text-xs font-semibold text-warning">
                Profile pending review
              </p>
            )}
          </div>

          <dl className="mt-5 grid grid-cols-2 overflow-hidden rounded-2xl border border-ink-100 bg-ink-50/70 sm:max-w-sm">
            <div className="px-4 py-3 text-center">
              <dt className="text-xs font-medium uppercase tracking-wide text-ink-500">Posts</dt>
              <dd className="mt-0.5 text-lg font-bold tabular-nums text-ink-900">
                {postsQuery.isSuccess ? posts.length : '—'}
              </dd>
            </div>
            <div className="border-l border-ink-100 px-4 py-3 text-center">
              <dt className="text-xs font-medium uppercase tracking-wide text-ink-500">Likes</dt>
              <dd className="mt-0.5 text-lg font-bold tabular-nums text-ink-900">
                {postsQuery.isSuccess ? likes : '—'}
              </dd>
            </div>
          </dl>

          <div className="mt-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            {profile.canCreateContent && (
              <>
                <Button className="w-full sm:w-auto" onClick={() => setCreatePostOpen(true)}>
                  <Plus className="size-4" aria-hidden="true" />
                  Create post
                </Button>
                <Link
                  to="/status"
                  className={cn(buttonVariants({ variant: 'secondary' }), 'w-full sm:w-auto')}
                >
                  <Camera className="size-4" aria-hidden="true" />
                  Add to status
                </Link>
              </>
            )}
          </div>
        </div>
      </section>

      <section className="mt-7 sm:mt-9" aria-labelledby="profile-posts-heading">
        <div className="mb-3 flex items-end justify-between gap-3 px-1">
          <div>
            <h2 id="profile-posts-heading" className="text-lg font-bold text-ink-900 sm:text-xl">
              Your posts
            </h2>
            <p className="mt-0.5 text-xs text-ink-500 sm:text-sm">
              Choose who can see each post or remove it from your profile.
            </p>
          </div>
          {profile.canCreateContent && (
            <button
              type="button"
              onClick={() => setCreatePostOpen(true)}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 py-2 text-sm font-semibold text-primary-700 hover:bg-primary-50"
            >
              <Plus className="size-4" aria-hidden="true" />
              <span className="hidden sm:inline">New post</span>
            </button>
          )}
        </div>

        {postsQuery.isError ? (
          <ErrorState
            title="Couldn't load your posts"
            action={{ label: 'Retry', onClick: () => void postsQuery.refetch() }}
          />
        ) : postsQuery.isLoading ? (
          <div className="grid grid-cols-3 gap-1.5 sm:gap-3" aria-label="Loading posts">
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className="aspect-square animate-pulse rounded-xl bg-ink-100 sm:rounded-2xl" />
            ))}
          </div>
        ) : posts.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-ink-200 bg-white px-4 py-8 sm:py-12">
            <EmptyState
              title="Your story starts here"
              description={
                profile.canCreateContent
                  ? 'Create a post to share a moment with the people who discover you.'
                  : 'Your posts will show up here when you share them.'
              }
            />
            {profile.canCreateContent && (
              <div className="mt-4 flex justify-center">
                <Button onClick={() => setCreatePostOpen(true)}>
                  <Plus className="size-4" aria-hidden="true" />
                  Create your first post
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-1.5 sm:gap-3">
            {posts.map((post) => (
              <article key={post.id} className="min-w-0 overflow-hidden rounded-xl border border-ink-100 bg-white sm:rounded-2xl">
                <div className="relative aspect-square overflow-hidden bg-ink-100">
                  {post.video ? (
                    <>
                      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                      <video
                        src={resolveMediaUrl(post.video)}
                        className="size-full object-cover"
                        muted
                        preload="metadata"
                      />
                      <span className="absolute left-2 top-2 flex size-7 items-center justify-center rounded-full bg-black/55 text-white">
                        <VideoIcon className="size-4" aria-hidden="true" />
                      </span>
                    </>
                  ) : (
                    <img
                      src={resolveMediaUrl(post.photos[0])}
                      alt={post.caption || 'Post photo'}
                      className="size-full object-cover"
                    />
                  )}
                  {post.photos.length > 1 && (
                    <span className="absolute left-2 top-2 flex items-center rounded-full bg-black/55 px-2 py-1 text-[10px] font-semibold text-white">
                      {post.photos.length} photos
                    </span>
                  )}
                  <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-1 bg-gradient-to-t from-black/70 to-transparent p-2 pt-8">
                    <span className="inline-flex min-w-0 items-center gap-1 text-xs font-semibold text-white">
                      <Heart className="size-3.5 fill-current" aria-hidden="true" />
                      {post.likeCount}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleToggleVisibility(post)}
                      disabled={busyPostId === post.id}
                      aria-label={post.visibility === 'public' ? 'Make post private' : 'Share post with everyone'}
                      title={post.visibility === 'public' ? 'Visible to everyone' : 'Only you can see this'}
                      className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/90 text-ink-800 hover:bg-white disabled:opacity-60"
                    >
                      {post.visibility === 'public' ? (
                        <Globe2 className="size-4" aria-hidden="true" />
                      ) : (
                        <Lock className="size-4" aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPostToDelete(post)}
                      aria-label="Delete post"
                      className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/90 text-danger hover:bg-white"
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
                {post.caption && (
                  <p className="line-clamp-2 px-2 py-2 text-xs leading-relaxed text-ink-600 sm:px-3 sm:text-sm">
                    {post.caption}
                  </p>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      <CreatePostDrawer open={createPostOpen} onClose={() => setCreatePostOpen(false)} />
      <Dialog
        open={postToDelete !== null}
        onClose={() => !deleting && setPostToDelete(null)}
        title="Delete this post?"
        description="This removes the post and its likes from your profile. This can't be undone."
      >
        <div className="flex gap-3">
          <Button
            variant="secondary"
            className="flex-1"
            onClick={() => setPostToDelete(null)}
            disabled={deleting}
          >
            Keep post
          </Button>
          <Button variant="destructive" className="flex-1" loading={deleting} onClick={handleDeletePost}>
            Delete post
          </Button>
        </div>
      </Dialog>
    </div>
  )
}
