import { type ChangeEvent, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useQuery } from '@tanstack/react-query'
import { Camera, KeyRound, Mail } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Select } from '@/components/ui/select'
import { Chip } from '@/components/ui/chip'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { Avatar } from '@/components/ui/avatar'
import { MediaUploadOverlay } from '@/components/ui/media-upload-overlay'
import { ProgressSteps } from '@/components/ui/progress-steps'
import { useToast } from '@/components/ui/toast'
import { preloadAuthenticatedHome } from '@/lib/auth-warmup'
import { getOwnProfile, saveOwnProfile, uploadPhoto } from '@/lib/api/profiles'
import {
  completeOnboarding,
  requestTwoFactorCode,
  setupAuthenticator,
  verifyAuthenticator,
  verifyTwoFactorCode,
} from '@/lib/api/auth'
import type { AudiencePreference } from '@/lib/api/types'
import { useSessionStore } from '@/lib/stores/session-store'
import { INTERESTS } from '@/lib/constants/interests'
import {
  getApproximateArea,
  getCurrentLocation,
  getPrefetchedCurrentLocation,
  searchLocations,
  type LocationSearchResult,
} from '@/lib/location'
import {
  MapboxMapView,
  isMapboxConfigured,
} from '@/features/discovery/components/mapbox-map-view'
import { LocationAccessDialog } from '@/features/discovery/components/location-access-dialog'

interface Draft {
  displayName: string
  photo: string | null
  bio: string
  identity: 'man' | 'woman' | 'private'
  showIdentity: boolean
  wantsToDiscover: AudiencePreference
  discoverableBy: AudiencePreference
  interests: string[]
  area: string
  useBrowserLocation: boolean
  latitude: number | null
  longitude: number | null
  maxDistanceKm: number
}

const initialDraft: Draft = {
  displayName: '',
  photo: null,
  bio: '',
  identity: 'private',
  showIdentity: false,
  wantsToDiscover: 'everyone',
  discoverableBy: 'everyone',
  interests: [],
  area: '',
  useBrowserLocation: false,
  latitude: null,
  longitude: null,
  maxDistanceKm: 25,
}

const ONBOARDING_STORAGE_KEY = 'flingra:onboarding-progress'

interface SavedOnboardingProgress {
  step: number
  draft: Draft
  locationAccuracyMeters: number | null
  twoFactorMethod: 'email' | 'authenticator' | null
}

export function OnboardingPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const setSession = useSessionStore((state) => state.setSession)
  const { data: existingProfile } = useQuery({ queryKey: ['own-profile'], queryFn: getOwnProfile, retry: false })
  const oppositeAudience: AudiencePreference | null = existingProfile
    ? existingProfile.gender === 'man' ? 'women' : 'men'
    : null
  const isWoman = existingProfile?.gender === 'woman'
  const totalSteps = isWoman ? 5 : 4

  const [step, setStep] = useState(1)
  const [draft, setDraft] = useState<Draft>(initialDraft)
  const [photoPreview, setPhotoPreview] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [photoUploadFailed, setPhotoUploadFailed] = useState(false)
  const localPhotoUrls = useRef(new Set<string>())
  const [finishing, setFinishing] = useState(false)
  const [locating, setLocating] = useState(false)
  const [locationError, setLocationError] = useState<string | null>(null)
  const [locationDialogOpen, setLocationDialogOpen] = useState(false)
  const [locationRequestMessage, setLocationRequestMessage] = useState<string | null>(null)
  const [locationSearch, setLocationSearch] = useState('')
  const [locationResults, setLocationResults] = useState<LocationSearchResult[]>([])
  const [searchingLocation, setSearchingLocation] = useState(false)
  const [locationAccuracyMeters, setLocationAccuracyMeters] = useState<number | null>(null)

  const [twoFactorMethod, setTwoFactorMethod] = useState<'email' | 'authenticator' | null>(null)
  const [authenticatorSetup, setAuthenticatorSetup] = useState<{ secret: string; qrDataUrl: string } | null>(null)
  const [codeSent, setCodeSent] = useState(false)
  const [twoFactorCode, setTwoFactorCode] = useState('')
  const [twoFactorError, setTwoFactorError] = useState<string | null>(null)
  const [twoFactorSending, setTwoFactorSending] = useState(false)
  const [progressHydrated, setProgressHydrated] = useState(false)
  const prefetchedLocationApplied = useRef(false)

  useEffect(() => () => {
    localPhotoUrls.current.forEach((url) => URL.revokeObjectURL(url))
    localPhotoUrls.current.clear()
  }, [])

  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [key]: value }))
  }

  useEffect(() => {
    if (existingProfile) {
      setDraft((current) => ({
        ...current,
        displayName: current.displayName || existingProfile.displayName || '',
        identity: existingProfile.identity !== 'private' ? existingProfile.identity : current.identity,
      }))
    }
  }, [existingProfile])

  useEffect(() => {
    if (!oppositeAudience) return
    setDraft((current) => ({
      ...current,
      wantsToDiscover: oppositeAudience,
      discoverableBy: oppositeAudience,
    }))
  }, [oppositeAudience, progressHydrated])

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(ONBOARDING_STORAGE_KEY)
      if (saved) {
        const progress = JSON.parse(saved) as Partial<SavedOnboardingProgress>
        if (progress.draft && typeof progress.draft === 'object') setDraft({ ...initialDraft, ...progress.draft })
        if (typeof progress.step === 'number' && progress.step >= 1 && progress.step <= totalSteps) setStep(progress.step)
        if (typeof progress.locationAccuracyMeters === 'number') {
          setLocationAccuracyMeters(progress.locationAccuracyMeters)
        }
        if (progress.twoFactorMethod === 'email' || progress.twoFactorMethod === 'authenticator') {
          setTwoFactorMethod(progress.twoFactorMethod)
        }
      }
    } catch {
      window.localStorage.removeItem(ONBOARDING_STORAGE_KEY)
    } finally {
      setProgressHydrated(true)
    }
  }, [totalSteps])

  useEffect(() => {
    if (!progressHydrated) return
    const progress: SavedOnboardingProgress = {
      step,
      draft,
      locationAccuracyMeters,
      twoFactorMethod,
    }
    window.localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(progress))
  }, [draft, locationAccuracyMeters, progressHydrated, step, twoFactorMethod])

  useEffect(() => {
    if (!progressHydrated || prefetchedLocationApplied.current) return
    prefetchedLocationApplied.current = true
    const location = getPrefetchedCurrentLocation()
    if (!location || draft.area.trim() || draft.latitude !== null || draft.longitude !== null) return

    setDraft((current) => ({
      ...current,
      useBrowserLocation: true,
      latitude: location.latitude,
      longitude: location.longitude,
    }))
    setLocationAccuracyMeters(location.accuracyMeters)
    void getApproximateArea(location)
      .then((area) => {
        if (area) {
          setDraft((current) =>
            current.latitude === location.latitude && current.longitude === location.longitude
              ? { ...current, area }
              : current,
          )
        } else {
          setLocationError('We could not find a named nearby area. Search for your city or area instead.')
        }
      })
      .catch(() => {
        setLocationError('We could not find a named nearby area. Search for your city or area instead.')
      })
  }, [draft, progressHydrated])

  useEffect(() => {
    return () => {
      if (photoPreview) URL.revokeObjectURL(photoPreview)
    }
  }, [photoPreview])

  function toggleInterest(interest: string) {
    setDraft((current) => ({
      ...current,
      interests: current.interests.includes(interest)
        ? current.interests.filter((item) => item !== interest)
        : [...current.interests, interest],
    }))
  }

  function toggleBrowserLocation(enabled: boolean) {
    setLocationError(null)
    if (!enabled) {
      setDraft((current) => ({
        ...current,
        useBrowserLocation: false,
        area: '',
        latitude: null,
        longitude: null,
      }))
      setLocationAccuracyMeters(null)
      return
    }

    setLocationRequestMessage(null)
    setLocationDialogOpen(true)
  }

  async function requestBrowserLocation() {
    setLocationRequestMessage(null)
    setLocating(true)
    try {
      const location = await getCurrentLocation()
      let area: string | null = null
      try {
        area = await getApproximateArea(location)
        if (!area) {
          setLocationError('We could not identify a nearby area. Enter one manually.')
        }
      } catch {
        setLocationError('We found your location, but could not identify the area. Enter one manually.')
      }
      setDraft((current) => ({
        ...current,
        useBrowserLocation: true,
        area: area ?? 'Nearby',
        latitude: location.latitude,
        longitude: location.longitude,
      }))
      setLocationAccuracyMeters(location.accuracyMeters)
      setLocationDialogOpen(false)
    } catch {
      setLocationRequestMessage('We couldn’t get a location fix this time. Try again or choose your area manually.')
    } finally {
      setLocating(false)
    }
  }

  async function handleLocationSearch() {
    if (locationSearch.trim().length < 2) return
    setSearchingLocation(true)
    setLocationError(null)
    setLocationResults([])
    try {
      setLocationResults(await searchLocations(locationSearch))
    } catch {
      setLocationError('Location search is temporarily unavailable. Enter an area manually.')
      setLocationResults([])
    } finally {
      setSearchingLocation(false)
    }
  }

  function selectLocation(result: LocationSearchResult) {
    setSearchingLocation(false)
    setLocationError(null)
    setLocationResults([])
    setLocationSearch(result.area)
    setDraft((current) => ({
      ...current,
      useBrowserLocation: false,
      area: result.area,
      latitude: result.latitude,
      longitude: result.longitude,
    }))
    setLocationAccuracyMeters(null)
  }

  function handleAreaChange(area: string) {
    setDraft((current) => ({
      ...current,
      area,
      useBrowserLocation: false,
      latitude: null,
      longitude: null,
    }))
    setLocationAccuracyMeters(null)
  }

  async function handlePhotoChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    if (photoPreview) {
      URL.revokeObjectURL(photoPreview)
      localPhotoUrls.current.delete(photoPreview)
    }
    const previewUrl = URL.createObjectURL(file)
    localPhotoUrls.current.add(previewUrl)
    setPhotoPreview(previewUrl)
    setPhotoUploadFailed(false)
    setUploading(true)
    try {
      const url = await uploadPhoto(file)
      update('photo', url)
      setPhotoPreview(null)
      URL.revokeObjectURL(previewUrl)
      localPhotoUrls.current.delete(previewUrl)
    } catch (error) {
      setPhotoUploadFailed(true)
      showToast({
        title: 'Could not upload photo',
        description: error instanceof Error ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setUploading(false)
      event.target.value = ''
    }
  }

  async function finish() {
    if (!draft.displayName.trim()) {
      showToast({
        title: 'Add a display name',
        description: 'Enter a display name before finishing onboarding.',
        variant: 'error',
      })
      return
    }

    if (!draft.photo) {
      showToast({
        title: 'Add a profile photo',
        description: 'Upload a profile photo before finishing onboarding.',
        variant: 'error',
      })
      return
    }

    if (!oppositeAudience) {
      showToast({
        title: 'Could not load discovery preferences',
        description: 'Refresh the page and try again.',
        variant: 'error',
      })
      return
    }

    setFinishing(true)
    try {
      const savedProfile = await saveOwnProfile({
        displayName: draft.displayName,
        bio: draft.bio,
        photos: draft.photo ? [draft.photo] : [],
        identity: draft.identity,
        showIdentity: draft.showIdentity,
        wantsToDiscover: oppositeAudience,
        discoverableBy: oppositeAudience,
        interests: draft.interests,
        area: draft.area,
        latitude: draft.latitude,
        longitude: draft.longitude,
        distanceKm: 0,
        moderationStatus: 'pending',
        onboardingComplete: true,
      })
      queryClient.setQueryData(['own-profile'], savedProfile)
      const updated = await completeOnboarding()
      window.localStorage.removeItem(ONBOARDING_STORAGE_KEY)
      setSession(updated)
      preloadAuthenticatedHome(queryClient, getPrefetchedCurrentLocation())
      navigate('/discover')
    } catch (error) {
      showToast({
        title: 'Could not finish onboarding',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'error',
      })
    } finally {
      setFinishing(false)
    }
  }

  function handleVerifyTwoFactor() {
    setTwoFactorError(null)
    const normalizedCode = twoFactorCode.replace(/\D/g, '')
    if (normalizedCode.length !== 6) {
      setTwoFactorError('Enter the 6-digit code.')
      return
    }
    const verify = twoFactorMethod === 'authenticator' ? verifyAuthenticator : verifyTwoFactorCode
    void verify(normalizedCode)
      .then(() => {
        showToast({ title: 'Two-factor authentication enabled', variant: 'success' })
        return finish()
      })
      .catch((error) => {
        setTwoFactorError(error instanceof Error ? error.message : 'That code could not be verified.')
      })
  }

  const canContinueStep1 = draft.displayName.trim().length > 0

  return (
    <Card>
      <ProgressSteps current={step} total={totalSteps} label="Onboarding progress" />

      {step === 1 && (
        <div className="mt-6 flex flex-col gap-5">
          <div>
            <h1 className="text-xl font-bold text-ink-900">Create your profile</h1>
            <p className="mt-1 text-sm text-ink-500">This is what other members will see first.</p>
          </div>

          <label
            htmlFor="profile-photo"
            className="group flex cursor-pointer items-center gap-4 rounded-2xl border-2 border-dashed border-primary-200 bg-primary-50/60 p-4 transition-colors hover:border-primary-400 hover:bg-primary-50"
          >
            <MediaUploadOverlay
              state={photoPreview ? (uploading ? 'uploading' : photoUploadFailed ? 'failed' : null) : null}
              label="profile photo"
              className="size-24 shrink-0 rounded-full ring-4 ring-white shadow-sm"
            >
              <Avatar name={draft.displayName || '?'} src={photoPreview ?? draft.photo ?? undefined} size="xl" />
            </MediaUploadOverlay>
            <span className="flex min-w-0 flex-col gap-1">
              <span className="text-sm font-bold text-ink-900">
                {draft.photo ? 'Change your profile photo' : 'Add your profile photo'}
              </span>
              <span className="text-xs leading-relaxed text-ink-600">
                {photoUploadFailed
                  ? 'That photo did not upload. Choose a photo to try again.'
                  : uploading
                    ? 'Uploading your photo…'
                    : 'Choose a clear photo so other members can recognize you.'}
              </span>
              <span className="mt-1 inline-flex w-fit items-center gap-2 rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-primary-700 shadow-sm ring-1 ring-primary-100">
                <Camera className="size-3.5" aria-hidden="true" />
                {draft.photo ? 'Change photo' : 'Choose photo'}
              </span>
              <input
                id="profile-photo"
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={handlePhotoChange}
                disabled={uploading}
              />
            </span>
          </label>

          <Field id="displayName" label="Display name">
            <Input id="displayName" value={draft.displayName} onChange={(event) => update('displayName', event.target.value)} />
          </Field>

          <Field id="bio" label="Bio" optional hint={`${draft.bio.length}/280`}>
            <Textarea id="bio" maxLength={280} value={draft.bio} onChange={(event) => update('bio', event.target.value)} />
          </Field>

          <Button disabled={!canContinueStep1} onClick={() => setStep(2)}>
            Continue
          </Button>
        </div>
      )}

      {step === 2 && (
        <div className="mt-6 flex flex-col gap-5">
          <div>
            <h1 className="text-xl font-bold text-ink-900">Identity &amp; discovery</h1>
            <p className="mt-1 text-sm text-ink-500">
              Men discover women, and women discover men. Your public identity stays private unless you choose
              to show it.
            </p>
          </div>

          <Field id="identity" label="Your identity" optional hint="Private by default.">
            <Select id="identity" value={draft.identity} onChange={(event) => update('identity', event.target.value as Draft['identity'])}>
              <option value="private">Prefer not to say</option>
              <option value="man">Man</option>
              <option value="woman">Woman</option>
            </Select>
          </Field>

          <label className="flex items-center gap-3 text-sm text-ink-700">
            <Checkbox checked={draft.showIdentity} onChange={(event) => update('showIdentity', event.target.checked)} />
            Show my identity on my public profile
          </label>

          <Field id="wantsToDiscover" label="Who you want to discover">
            <output id="wantsToDiscover" className="text-sm text-ink-700" aria-live="polite">
              {oppositeAudience === 'women' ? 'Women' : oppositeAudience === 'men' ? 'Men' : 'Loading...'}
            </output>
          </Field>

          <Field id="discoverableBy" label="Who may discover you">
            <output id="discoverableBy" className="text-sm text-ink-700" aria-live="polite">
              {oppositeAudience === 'women' ? 'Women' : oppositeAudience === 'men' ? 'Men' : 'Loading...'}
            </output>
          </Field>

          <Field id="interests" label="Interests" optional>
            <div className="flex flex-wrap gap-2">
              {INTERESTS.map((interest) => (
                <Chip key={interest} selected={draft.interests.includes(interest)} onClick={() => toggleInterest(interest)}>
                  {interest}
                </Chip>
              ))}
            </div>
          </Field>

          <div className="flex gap-3">
            <Button variant="secondary" className="flex-1" onClick={() => setStep(1)}>
              Back
            </Button>
            <Button className="flex-1" disabled={!oppositeAudience} onClick={() => setStep(3)}>
              Continue
            </Button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="mt-6 flex flex-col gap-5">
          <div>
            <h1 className="text-xl font-bold text-ink-900">Location</h1>
            <p className="mt-1 text-sm text-ink-500">We only ever show an approximate area or distance.</p>
            <p className="mt-1 text-xs text-ink-500">
              Place data ©{' '}
              <a
                href="https://www.openstreetmap.org/copyright"
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                OpenStreetMap contributors
              </a>
            </p>
          </div>

          <div className="flex gap-2">
            <Input
              aria-label="Search for an area"
              role="searchbox"
              placeholder="Search a street, landmark, neighbourhood or city"
              value={locationSearch}
              onChange={(event) => {
                setLocationSearch(event.target.value)
                setLocationResults([])
                setLocationError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void handleLocationSearch()
                }
              }}
            />
            <Button type="button" variant="outline" onClick={() => void handleLocationSearch()} disabled={searchingLocation}>
              {searchingLocation ? 'Searching…' : 'Search'}
            </Button>
          </div>
          {searchingLocation && <p className="text-sm text-ink-500" role="status">Searching locations…</p>}
          {locationResults.length > 0 && (
            <div className="overflow-hidden rounded-2xl border border-ink-100 bg-white">
              {locationResults.map((result) => (
                <button
                  key={`${result.latitude}-${result.longitude}-${result.name}`}
                  type="button"
                  onClick={() => selectLocation(result)}
                  className="block w-full border-b border-ink-100 px-4 py-3 text-left text-sm hover:bg-ink-50 last:border-b-0"
                >
                  <span className="block font-semibold text-ink-900">{result.area}</span>
                  <span className="block truncate text-xs text-ink-500">{result.name}</span>
                </button>
              ))}
              <p className="px-4 pb-3 text-xs text-ink-500">
                {locationResults[0].source === 'mapbox' ? (
                  <>
                    Location data © Mapbox and its suppliers.{' '}
                    <a
                      href="https://www.mapbox.com/about/maps/"
                      target="_blank"
                      rel="noreferrer"
                      className="underline"
                    >
                      Mapbox terms
                    </a>
                  </>
                ) : (
                  <>
                    Place data ©{' '}
                    <a
                      href="https://www.openstreetmap.org/copyright"
                      target="_blank"
                      rel="noreferrer"
                      className="underline"
                    >
                      OpenStreetMap contributors
                    </a>
                  </>
                )}
              </p>
            </div>
          )}

          <label className="flex items-center gap-3 text-sm text-ink-700">
            <Checkbox
              checked={draft.useBrowserLocation}
              onChange={(event) => void toggleBrowserLocation(event.target.checked)}
              disabled={locating}
            />
            {locating ? 'Getting your current location…' : 'Use my current location for more accurate distance (optional)'}
          </label>
          {draft.useBrowserLocation && (
            <div className="rounded-2xl border border-primary-200 bg-primary-50 p-4">
              <p className="text-sm font-semibold text-primary-800">Approximate location detected</p>
              <p className="mt-1 text-sm text-primary-700">
                {draft.area ? (
                  <>Your profile will show <strong>{draft.area}</strong></>
                ) : (
                  'Check the name of your area or city below and adjust it if needed.'
                )}
                {locationAccuracyMeters !== null && ` within about ${Math.round(locationAccuracyMeters)} metres`}.
                Exact coordinates stay private.
              </p>
            </div>
          )}
          {locationError && <p className="text-sm text-ink-500" role="status">{locationError}</p>}

          <div>
            <p className="mb-2 text-xs font-medium text-ink-500">Map preview</p>
            <div className="h-52 overflow-hidden rounded-2xl border border-ink-100">
              {isMapboxConfigured() ? (
                <MapboxMapView
                  profiles={[]}
                  center={
                    draft.latitude !== null && draft.longitude !== null
                      ? { lat: draft.latitude, lng: draft.longitude }
                      : { lat: 6.4698, lng: 3.5852 }
                  }
                  zoom={draft.latitude !== null && draft.longitude !== null ? 13 : 11}
                  userLocation={
                    draft.latitude !== null && draft.longitude !== null
                      ? { latitude: draft.latitude, longitude: draft.longitude }
                      : null
                  }
                />
              ) : (
                <div className="flex size-full items-center justify-center bg-ink-50 px-4 text-center text-sm text-ink-500" role="status">
                  Mapbox is not configured in this environment.
                </div>
              )}
            </div>
          </div>

          <Field
            id="area"
            label="Display area"
            hint="Choose what appears on your profile. Enter another area if you do not want to display your current location."
          >
            <Input
              id="area"
              placeholder="Enter an approximate area"
              value={draft.area}
              onChange={(event) => handleAreaChange(event.target.value)}
            />
          </Field>

          <Field id="maxDistanceKm" label="Discovery distance (km)">
            <Input
              id="maxDistanceKm"
              type="number"
              min={1}
              max={200}
              value={draft.maxDistanceKm}
              onChange={(event) => update('maxDistanceKm', Number(event.target.value))}
            />
          </Field>

          <div className="flex gap-3">
            <Button variant="secondary" className="flex-1" onClick={() => setStep(2)}>
              Back
            </Button>
            <Button className="flex-1" disabled={!draft.area.trim() || locating} onClick={() => setStep(4)}>
              Continue
            </Button>
          </div>
        </div>
      )}

      {step === 4 && (
        <div className="mt-6 flex flex-col gap-5">
          <div>
            <h1 className="text-xl font-bold text-ink-900">Review &amp; finish</h1>
            <p className="mt-1 text-sm text-ink-500">Here's what other members will and won't see.</p>
          </div>

          <div className="rounded-2xl bg-ink-50 p-4">
            <p className="text-sm font-semibold text-ink-900">Public on your profile</p>
            <p className="mt-1 text-sm text-ink-600">
              {draft.displayName || 'Your name'} · {draft.area}
              {draft.showIdentity && draft.identity !== 'private' ? ` · ${draft.identity}` : ''}
            </p>
            {draft.interests.length > 0 && <p className="mt-1 text-sm text-ink-600">{draft.interests.join(', ')}</p>}
          </div>
          <div className="rounded-2xl border border-primary-200 bg-primary-50 p-4">
            <p className="text-sm font-semibold text-primary-800">Manual account review</p>
            <p className="mt-1 text-sm text-primary-700">
              Our admin team will review your account and may approve or block it if it does not meet our requirements.
            </p>
          </div>
          <div className="rounded-2xl bg-ink-50 p-4">
            <p className="text-sm font-semibold text-ink-900">Stays private</p>
            <p className="mt-1 text-sm text-ink-600">
              Exact location, who you chose to discover, and who may discover you.
              {!draft.showIdentity && ' Your identity selection.'}
            </p>
          </div>
          <div className="rounded-2xl bg-primary-50 p-4">
            <p className="text-sm font-semibold text-primary-800">One more thing</p>
            <p className="mt-1 text-sm text-primary-700">
              After onboarding, go to Settings → Verification to upload a NIN, BVN or voter's card. ID approval is
              required before messaging, livestreaming or making payments.
              {isWoman && ' You will also set up two-factor sign-in next.'}
            </p>
          </div>

          <div className="flex gap-3">
            <Button variant="secondary" className="flex-1" onClick={() => setStep(3)}>
              Back
            </Button>
            {isWoman ? (
              <Button className="flex-1" onClick={() => setStep(5)}>
                Continue
              </Button>
            ) : (
              <Button className="flex-1" loading={finishing} onClick={finish}>
                Finish
              </Button>
            )}
          </div>
        </div>
      )}

      {step === 5 && isWoman && (
        <div className="mt-6 flex flex-col gap-5">
          <div>
            <h1 className="text-xl font-bold text-ink-900">Set up two-factor authentication</h1>
            <p className="mt-1 text-sm text-ink-500">
              Required for female accounts. This adds a second check when you sign in, on top of your password.
            </p>
          </div>

          {!twoFactorMethod && (
            <div className="flex flex-col gap-3">
              <button
                type="button"
                onClick={() => {
                  if (twoFactorSending) return
                  setTwoFactorError(null)
                  setTwoFactorSending(true)
                  void requestTwoFactorCode()
                    .then(() => {
                      setTwoFactorMethod('email')
                      setCodeSent(true)
                    })
                    .catch((error) => setTwoFactorError(error instanceof Error ? error.message : 'The code could not be sent.'))
                    .finally(() => setTwoFactorSending(false))
                }}
                className="flex cursor-pointer items-center gap-3 rounded-2xl border border-ink-200 p-4 text-left hover:border-primary-300 hover:bg-primary-50"
              >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-50 text-primary-600">
                  <Mail className="size-5" aria-hidden="true" />
                </span>
                <span>
                  <span className="block font-semibold text-ink-900">Email code</span>
                  <span className="block text-sm text-ink-500">We'll send a 6-digit code to your email each time you sign in.</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setTwoFactorError(null)
                  void setupAuthenticator()
                    .then((setup) => {
                      setAuthenticatorSetup({ secret: setup.secret, qrDataUrl: setup.qrDataUrl })
                      setTwoFactorMethod('authenticator')
                    })
                    .catch((error) =>
                      setTwoFactorError(error instanceof Error ? error.message : 'Authenticator setup is unavailable.'),
                    )
                }}
                className="flex cursor-pointer items-center gap-3 rounded-2xl border border-ink-200 p-4 text-left hover:border-primary-300 hover:bg-primary-50"
              >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-50 text-primary-600">
                  <KeyRound className="size-5" aria-hidden="true" />
                </span>
                <span>
                  <span className="block font-semibold text-ink-900">Authenticator app</span>
                  <span className="block text-sm text-ink-500">Use Google Authenticator, Authy, or another TOTP app.</span>
                </span>
              </button>
            </div>
          )}

          {twoFactorMethod === 'email' && (
            <div className="flex flex-col gap-4">
              {!codeSent ? (
                <Button
                  loading={twoFactorSending}
                  disabled={twoFactorSending}
                  onClick={() => {
                    setTwoFactorError(null)
                    setTwoFactorSending(true)
                    void requestTwoFactorCode()
                      .then(() => setCodeSent(true))
                      .catch((error) => setTwoFactorError(error instanceof Error ? error.message : 'The code could not be sent.'))
                      .finally(() => setTwoFactorSending(false))
                  }}
                >
                  <Mail className="size-4" aria-hidden="true" /> Send code to my email
                </Button>
              ) : (
                <>
                  <p className="text-sm text-ink-500">
                    We sent a 6-digit code to your email. The code expires in 10 minutes.
                  </p>
                  <Field id="twofactor-code" label="Verification code" error={twoFactorError ?? undefined}>
                    <Input
                      id="twofactor-code"
                      inputMode="numeric"
                      maxLength={6}
                      value={twoFactorCode}
                      onChange={(event) => setTwoFactorCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    />
                  </Field>
                </>
              )}
            </div>
          )}

          {twoFactorMethod === 'authenticator' && authenticatorSetup && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col items-center gap-3 rounded-2xl bg-ink-50 p-4">
                <img src={authenticatorSetup.qrDataUrl} alt="Authenticator setup QR code" className="size-40 rounded-lg" />
                <p className="text-center text-xs text-ink-500">
                  Scan the QR code and confirm the account is named <strong>Flingra</strong>. If you already
                  have an old 0auth entry, remove it and scan this QR code again. Or enter this setup key manually:
                  <strong className="mt-1 block font-mono text-ink-700">{authenticatorSetup.secret}</strong>
                </p>
              </div>
              <Field id="twofactor-code" label="6-digit code from your app" error={twoFactorError ?? undefined}>
                <Input
                  id="twofactor-code"
                  inputMode="numeric"
                  maxLength={6}
                  value={twoFactorCode}
                  onChange={(event) => setTwoFactorCode(event.target.value.replace(/\D/g, ''))}
                />
              </Field>
            </div>
          )}

          <div className="flex gap-3">
            <Button
              variant="secondary"
              className="flex-1"
              onClick={() => {
                if (twoFactorMethod) {
                  setTwoFactorMethod(null)
                  setCodeSent(false)
                  setTwoFactorCode('')
                  setTwoFactorError(null)
                } else {
                  setStep(4)
                }
              }}
            >
              Back
            </Button>
            <Button
              className="flex-1"
              loading={finishing}
              disabled={!twoFactorMethod || (twoFactorMethod === 'email' && !codeSent) || (twoFactorMethod === 'authenticator' && !authenticatorSetup)}
              onClick={handleVerifyTwoFactor}
            >
              Verify &amp; finish
            </Button>
          </div>
        </div>
      )}
      <LocationAccessDialog
        open={locationDialogOpen}
        locating={locating}
        message={locationRequestMessage}
        onClose={() => setLocationDialogOpen(false)}
        onAllow={() => void requestBrowserLocation()}
        onChooseManually={() => {
          setLocationDialogOpen(false)
          setLocationRequestMessage(null)
        }}
      />
    </Card>
  )
}
