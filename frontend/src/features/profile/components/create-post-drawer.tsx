import { type ChangeEvent, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Globe2, ImagePlus, Lock, Video as VideoIcon, X } from 'lucide-react'
import { Drawer } from '@/components/ui/drawer'
import { MediaUploadOverlay, type MediaUploadState } from '@/components/ui/media-upload-overlay'
import { Field } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { Chip } from '@/components/ui/chip'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/toast'
import { uploadPhoto, uploadVideo } from '@/lib/api/profiles'
import { createPost, getPhotoPostPricing } from '@/lib/api/posts'
import { ApiError } from '@/lib/api/types'

type Mode = 'photos' | 'video'
type PendingPreview = { id: string; url: string; state: MediaUploadState }

const MIN_PHOTOS = 3

export function CreatePostDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { showToast } = useToast()
  const queryClient = useQueryClient()
  const [mode, setMode] = useState<Mode>('photos')
  const [photos, setPhotos] = useState<string[]>([])
  const [video, setVideo] = useState<string | null>(null)
  const [visibility, setVisibility] = useState<'public' | 'private'>('public')
  const [photoPreviews, setPhotoPreviews] = useState<PendingPreview[]>([])
  const [videoPreview, setVideoPreview] = useState<PendingPreview | null>(null)
  const [caption, setCaption] = useState('')
  const [paidPhotoPost, setPaidPhotoPost] = useState(false)
  const [photoPriceNaira, setPhotoPriceNaira] = useState('')
  const [uploading, setUploading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const localPreviewUrls = useRef(new Set<string>())
  const photoPricingQuery = useQuery({
    queryKey: ['photo-post-pricing'],
    queryFn: getPhotoPostPricing,
    enabled: open && mode === 'photos',
  })
  const photoPricing = photoPricingQuery.data
  const photoPricingIsValid = photoPricing
    && Number.isSafeInteger(photoPricing.minPriceNaira)
    && Number.isSafeInteger(photoPricing.maxPriceNaira)
    && photoPricing.minPriceNaira > 0
    && photoPricing.maxPriceNaira >= photoPricing.minPriceNaira

  const canPost = mode === 'photos'
    ? photos.length >= (paidPhotoPost ? 1 : MIN_PHOTOS)
    : Boolean(video)

  useEffect(() => () => {
    localPreviewUrls.current.forEach((url) => URL.revokeObjectURL(url))
    localPreviewUrls.current.clear()
  }, [])

  function revokePreview(url: string) {
    URL.revokeObjectURL(url)
    localPreviewUrls.current.delete(url)
  }

  function reset() {
    localPreviewUrls.current.forEach((url) => URL.revokeObjectURL(url))
    localPreviewUrls.current.clear()
    setPhotos([])
    setVideo(null)
    setVisibility('public')
    setPhotoPreviews([])
    setVideoPreview(null)
    setCaption('')
    setPaidPhotoPost(false)
    setPhotoPriceNaira('')
    setError(null)
    setMode('photos')
  }

  function handleClose() {
    reset()
    onClose()
  }

  async function handlePhotosChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length === 0) return
    const previews = files.map((file) => {
      const url = URL.createObjectURL(file)
      localPreviewUrls.current.add(url)
      return {
        file,
        preview: { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, url, state: 'uploading' as const },
      }
    })
    setPhotoPreviews((current) => [...current, ...previews.map(({ preview }) => preview)])
    setError(null)
    setUploading(true)
    try {
      const uploaded = await Promise.all(previews.map(async ({ file, preview }) => {
        try {
          const url = await uploadPhoto(file)
          revokePreview(preview.url)
          return { preview, url, error: null }
        } catch (uploadError) {
          setPhotoPreviews((current) => current.map((item) => (
            item.id === preview.id ? { ...item, state: 'failed' } : item
          )))
          return {
            preview,
            url: null,
            error: uploadError instanceof Error ? uploadError.message : 'An unexpected upload error occurred.',
          }
        }
      }))
      setPhotos((current) => [...current, ...uploaded.flatMap(({ url }) => url ? [url] : [])])
      setPhotoPreviews((current) => current.filter((item) => (
        !uploaded.some((result) => result.preview.id === item.id && result.url)
      )))
      if (uploaded.some(({ url }) => !url)) {
        const uploadError = uploaded.find((result) => result.error)?.error
        setError(`One or more photos could not be uploaded. ${uploadError ?? 'Remove failed previews and try again.'}`)
      }
    } finally {
      setUploading(false)
    }
  }

  async function handleVideoChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const previewUrl = URL.createObjectURL(file)
    localPreviewUrls.current.add(previewUrl)
    const preview = { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, url: previewUrl, state: 'uploading' as const }
    setVideoPreview(preview)
    setError(null)
    setUploading(true)
    try {
      const uploadedVideo = await uploadVideo(file, 'post')
      setVideo(uploadedVideo)
      setVideoPreview(null)
      revokePreview(previewUrl)
    } catch (uploadError) {
      setVideoPreview({ ...preview, state: 'failed' })
      setError(uploadError instanceof Error ? uploadError.message : 'The video could not be uploaded. Try again.')
    } finally {
      setUploading(false)
    }
  }

  function removePhotoPreview(id: string) {
    const preview = photoPreviews.find((item) => item.id === id)
    if (preview) revokePreview(preview.url)
    setPhotoPreviews((current) => current.filter((item) => item.id !== id))
  }

  function removeVideoPreview() {
    if (videoPreview) revokePreview(videoPreview.url)
    setVideoPreview(null)
  }

  async function handleSubmit() {
    setError(null)
    const priceNaira = Number(photoPriceNaira)
    if (paidPhotoPost && (
      !photoPricingIsValid
      || !Number.isSafeInteger(priceNaira)
      || priceNaira < photoPricing.minPriceNaira
      || priceNaira > photoPricing.maxPriceNaira
      || photos.length === 0
      || visibility !== 'public'
    )) {
      setError('Check that the photo post is public and the price is within the current admin-approved range.')
      return
    }
    setSubmitting(true)
    try {
      await createPost({
        photos,
        video: video ?? undefined,
        caption: caption || undefined,
        visibility,
        ...(paidPhotoPost ? { priceNaira } : {}),
      })
      await queryClient.invalidateQueries({ queryKey: ['my-posts'] })
      showToast({ title: 'Posted', description: 'Your post is now visible on your profile.', variant: 'success' })
      handleClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create post. Check your connection and try again.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Drawer open={open} onClose={handleClose} title="Create post">
      <div className="flex flex-col gap-4">
        <div className="inline-flex w-fit gap-1 rounded-full bg-ink-100 p-1">
          <Chip type="button" selected={mode === 'photos'} onClick={() => setMode('photos')} className="border-0">
            <ImagePlus className="size-4" aria-hidden="true" /> Photos
          </Chip>
          <Chip
            type="button"
            selected={mode === 'video'}
            onClick={() => {
              setMode('video')
              setPaidPhotoPost(false)
              setPhotoPriceNaira('')
            }}
            className="border-0"
          >
            <VideoIcon className="size-4" aria-hidden="true" /> Video
          </Chip>
        </div>

        {mode === 'photos' ? (
          <div>
            <div className="flex flex-wrap gap-3">
              {photos.map((photo, index) => (
                <div key={photo} className="relative size-20">
                  <img src={photo} alt="" className="size-full rounded-2xl object-cover" />
                  <button
                    type="button"
                    onClick={() => setPhotos((current) => current.filter((_, i) => i !== index))}
                    aria-label="Remove photo"
                    className="absolute -right-1.5 -top-1.5 cursor-pointer rounded-full bg-ink-900 p-1 text-white hover:bg-ink-700"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </div>
              ))}
              {photoPreviews.map((preview) => (
                <div key={preview.id} className="relative size-20">
                  <MediaUploadOverlay state={preview.state} label="photo" className="size-full rounded-2xl">
                    <img src={preview.url} alt="" className="size-full object-cover" />
                  </MediaUploadOverlay>
                  <button
                    type="button"
                    onClick={() => removePhotoPreview(preview.id)}
                    aria-label="Remove photo preview"
                    className="absolute -right-1.5 -top-1.5 z-10 cursor-pointer rounded-full bg-ink-900 p-1 text-white hover:bg-ink-700"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </div>
              ))}
              <label className="flex size-20 cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed border-ink-200 text-ink-400 hover:border-ink-300">
                <ImagePlus className="size-5" aria-hidden="true" />
                <span className="text-xs">Add</span>
                <input type="file" accept="image/*" multiple className="sr-only" onChange={handlePhotosChange} disabled={uploading} />
              </label>
            </div>
            <p className="mt-2 text-xs text-ink-400">
              {photos.length}/{paidPhotoPost ? 1 : MIN_PHOTOS} minimum
            </p>
            <div className="mt-4 rounded-2xl bg-ink-50 p-4">
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-semibold text-ink-800">
                <input
                  type="checkbox"
                  checked={paidPhotoPost}
                  disabled={!photoPricingIsValid}
                  onChange={(event) => {
                    const enabled = event.target.checked
                    setPaidPhotoPost(enabled)
                    setPhotoPriceNaira(enabled && photoPricing ? String(photoPricing.minPriceNaira) : '')
                    if (enabled) setVisibility('public')
                  }}
                  className="size-4 accent-primary-600"
                />
                Sell this photo post
              </label>
              {photoPricingQuery.isPending ? (
                <p role="status" className="text-xs text-ink-500">Loading admin-approved price range…</p>
              ) : photoPricingQuery.isError ? (
                <p role="alert" className="text-xs text-danger">
                  Paid photo posts are unavailable because admin pricing could not be loaded. You can still create a free post.
                </p>
              ) : !photoPricingIsValid ? (
                <p role="alert" className="text-xs text-danger">
                  Paid photo posts are unavailable because the admin price range is not configured correctly.
                </p>
              ) : (
                <>
                  <p className="text-xs leading-relaxed text-ink-500">
                    One purchase permanently unlocks all photos in this post. Choose a price from{' '}
                    ₦{photoPricing.minPriceNaira.toLocaleString()} to ₦{photoPricing.maxPriceNaira.toLocaleString()}.
                    Paid photo posts are public.
                  </p>
                  {paidPhotoPost && (
                    <Field
                      id="paid-photo-price"
                      className="mt-3"
                      label="Price for this post (₦)"
                      hint={`Admin-approved range: ₦${photoPricing.minPriceNaira.toLocaleString()}–₦${photoPricing.maxPriceNaira.toLocaleString()}`}
                    >
                      <input
                        id="paid-photo-price"
                        type="number"
                        inputMode="numeric"
                        min={photoPricing.minPriceNaira}
                        max={photoPricing.maxPriceNaira}
                        step={1}
                        value={photoPriceNaira}
                        onChange={(event) => setPhotoPriceNaira(event.target.value)}
                        className="h-11 w-full rounded-xl border border-ink-200 bg-white px-3 text-sm text-ink-900"
                      />
                    </Field>
                  )}
                </>
              )}
            </div>
          </div>
        ) : (
          <div>
            {videoPreview ? (
              <div className="relative">
                <MediaUploadOverlay state={videoPreview.state} label="video" className="rounded-2xl">
                  {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                  <video src={videoPreview.url} controls className="aspect-video w-full rounded-2xl bg-ink-900" />
                </MediaUploadOverlay>
                <button
                  type="button"
                  onClick={removeVideoPreview}
                  aria-label="Remove video preview"
                  className="absolute -right-1.5 -top-1.5 z-10 cursor-pointer rounded-full bg-ink-900 p-1 text-white hover:bg-ink-700"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </div>
            ) : video ? (
              <div className="relative">
                {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                <video src={video} controls className="aspect-video w-full rounded-2xl bg-ink-900" />
                <button
                  type="button"
                  onClick={() => setVideo(null)}
                  aria-label="Remove video"
                  className="absolute -right-1.5 -top-1.5 cursor-pointer rounded-full bg-ink-900 p-1 text-white hover:bg-ink-700"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <label className="flex aspect-video w-full cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-ink-200 text-ink-400 hover:border-ink-300">
                <VideoIcon className="size-6" aria-hidden="true" />
                <span className="text-xs">Add a video</span>
                <input type="file" accept="video/*" className="sr-only" onChange={handleVideoChange} disabled={uploading} />
              </label>
            )}
          </div>
        )}

        <Field id="post-caption" label="Caption" optional hint={`${caption.length}/280`}>
          <Textarea
            id="post-caption"
            maxLength={280}
            value={caption}
            onChange={(event) => setCaption(event.target.value)}
            placeholder="Say something about this post"
          />
        </Field>

        <div className="flex items-center justify-between gap-3 rounded-2xl bg-ink-50 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2 text-sm font-medium text-ink-700">
            {visibility === 'public' ? (
              <Globe2 className="size-4 shrink-0 text-primary-600" aria-hidden="true" />
            ) : (
              <Lock className="size-4 shrink-0 text-primary-600" aria-hidden="true" />
            )}
            <span>{visibility === 'public' ? 'Everyone can see this post' : 'Only you can see this post'}</span>
          </div>
          <button
            type="button"
            className="shrink-0 cursor-pointer text-sm font-semibold text-primary-700 hover:text-primary-800"
            onClick={() => setVisibility((current) => {
              const nextVisibility = current === 'public' ? 'private' : 'public'
              if (nextVisibility === 'private') {
                setPaidPhotoPost(false)
                setPhotoPriceNaira('')
              }
              return nextVisibility
            })}
            aria-label={`Change post privacy to ${visibility === 'public' ? 'only you' : 'everyone'}`}
          >
            Change
          </button>
        </div>

        {error && (
          <p role="alert" className="rounded-xl bg-danger/10 px-4 py-3 text-sm font-medium text-danger">
            {error}
          </p>
        )}

        <Button onClick={handleSubmit} loading={submitting} disabled={!canPost || uploading}>
          Post
        </Button>
      </div>
    </Drawer>
  )
}
