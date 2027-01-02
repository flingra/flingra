import { apiRequest, ensureCsrfHeaders } from './client'
import { type PhotoPostPricing, type Post } from './types'

export interface CreatePostInput {
  photos: string[]
  video?: string
  caption?: string
  visibility?: 'public' | 'private'
  priceNaira?: number
}

export async function createPost(input: CreatePostInput): Promise<Post> {
  return apiRequest<Post>('/posts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await ensureCsrfHeaders()) },
    body: JSON.stringify({
      photos: input.photos,
      video: input.video ?? null,
      caption: input.caption,
      visibility: input.visibility ?? 'public',
      priceNaira: input.priceNaira,
    }),
  })
}

export async function getPhotoPostPricing(): Promise<PhotoPostPricing> {
  return apiRequest<PhotoPostPricing>('/posts/photo-pricing')
}

export async function unlockPhotoPost(postId: string): Promise<Post> {
  return apiRequest<Post>(`/posts/${encodeURIComponent(postId)}/unlock`, {
    method: 'POST',
    headers: await ensureCsrfHeaders(),
  })
}

export async function listMyPosts(): Promise<Post[]> {
  return apiRequest<Post[]>('/posts/me')
}

export async function listProfilePosts(profileId: string): Promise<Post[]> {
  return apiRequest<Post[]>(`/posts/profile/${encodeURIComponent(profileId)}`)
}

export async function updatePostVisibility(postId: string, visibility: Post['visibility']): Promise<Post> {
  return apiRequest<Post>(`/posts/${encodeURIComponent(postId)}/visibility`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...(await ensureCsrfHeaders()) },
    body: JSON.stringify({ visibility }),
  })
}

export async function likePost(postId: string, liked: boolean): Promise<Post> {
  return apiRequest<Post>(`/posts/${encodeURIComponent(postId)}/like`, {
    method: liked ? 'POST' : 'DELETE',
    headers: await ensureCsrfHeaders(),
  })
}

export async function deletePost(id: string): Promise<void> {
  await apiRequest<void>(`/posts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: await ensureCsrfHeaders(),
  })
}
