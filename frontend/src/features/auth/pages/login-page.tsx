import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Card } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PasswordInput } from '@/components/ui/password-input'
import { Button } from '@/components/ui/button'
import { GoogleButton } from '@/components/ui/google-button'
import { AuthPageShell } from '../components/auth-page-shell'
import { LocationWarmupButton } from '../components/location-warmup-button'
import { continueWithGoogle, signIn } from '@/lib/api/auth'
import { preloadAuthenticatedHome } from '@/lib/auth-warmup'
import { getPrefetchedCurrentLocation } from '@/lib/location'
import { ApiError, type Session } from '@/lib/api/types'
import { useSessionStore } from '@/lib/stores/session-store'

const schema = z.object({
  identifier: z.string().min(1, 'Enter your email or mobile number.'),
  password: z.string().min(1, 'Enter your password.'),
})

type FormValues = z.infer<typeof schema>

const STAGE_ROUTE = {
  'needs-verification': '/verify-contact',
  'needs-onboarding': '/onboarding',
  active: '/discover',
} as const

export function LoginPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()
  const setSession = useSessionStore((state) => state.setSession)
  const [formError, setFormError] = useState<string | null>(null)
  const [googleLoading, setGoogleLoading] = useState(false)
  const [mfaMethod, setMfaMethod] = useState<'password' | 'google' | null>(null)
  const [mfaCode, setMfaCode] = useState('')
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ resolver: zodResolver(schema) })

  function finishSignIn(session: Session) {
    queryClient.clear()
    setSession(session)
    const from = (location.state as { from?: string } | null)?.from
    if (session.stage === 'active') {
      preloadAuthenticatedHome(queryClient, getPrefetchedCurrentLocation(), !from)
    }
    navigate(from && session.stage === 'active' ? from : STAGE_ROUTE[session.stage])
  }

  async function onSubmit(values: FormValues) {
    setFormError(null)
    try {
      const session = await signIn({
        ...values,
        ...(mfaMethod === 'password' ? { mfaCode } : {}),
      })
      finishSignIn(session)
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === 'TWO_FACTOR_REQUIRED' || error.code === 'TWO_FACTOR_INVALID')
      ) {
        setMfaMethod('password')
      }
      setFormError(error instanceof ApiError ? error.message : 'Something went wrong. Try again.')
    }
  }

  async function handleGoogle() {
    setFormError(null)
    setGoogleLoading(true)
    try {
      const session = await continueWithGoogle(mfaMethod === 'google' ? { mfaCode } : {})
      finishSignIn(session)
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === 'TWO_FACTOR_REQUIRED' || error.code === 'TWO_FACTOR_INVALID')
      ) {
        setMfaMethod('google')
      }
      setFormError(error instanceof ApiError ? error.message : 'Google sign-in failed. Try again.')
    } finally {
      setGoogleLoading(false)
    }
  }

  function returnToSignIn() {
    setMfaMethod(null)
    setMfaCode('')
    setFormError(null)
  }

  return (
    <AuthPageShell
      title="Sign in"
      subtitle="Welcome back to Flingra."
      footer={
        <>
          <p className="mt-3">
            New to Flingra?{' '}
            <Link to="/signup" className="font-semibold text-primary-600 hover:underline">
              Create an account
            </Link>
          </p>
        </>
      }
    >
      <Card className="transition-shadow duration-300 hover:shadow-float">
        {mfaMethod === null ? (
          <>
            <GoogleButton label="Continue with Google" loading={googleLoading} onClick={handleGoogle} className="w-full" />

            <div className="my-5 flex items-center gap-3 text-xs font-medium text-ink-400">
              <span className="h-px flex-1 bg-ink-100" />
              or sign in with email
              <span className="h-px flex-1 bg-ink-100" />
            </div>
          </>
        ) : (
          <div className="mb-5 rounded-xl bg-primary-50 px-4 py-3 text-sm text-ink-700">
            <p className="font-semibold">Two-factor verification</p>
            <p className="mt-1">Enter the 6-digit code from your authenticator app or email to finish signing in.</p>
          </div>
        )}

        <form
          className="flex flex-col gap-5"
          onSubmit={mfaMethod === 'google'
            ? (event) => {
              event.preventDefault()
              void handleGoogle()
            }
            : handleSubmit(onSubmit)}
          noValidate
        >
          {formError && (
            <p role="alert" className="rounded-xl bg-danger/10 px-4 py-3 text-sm font-medium text-danger">
              {formError}
            </p>
          )}

          {mfaMethod === null ? (
            <>
              <Field id="identifier" label="Email or mobile number" error={errors.identifier?.message}>
                <Input id="identifier" autoComplete="username" aria-invalid={!!errors.identifier} {...register('identifier')} />
              </Field>

              <Field id="password" label="Password" error={errors.password?.message}>
                <PasswordInput id="password" autoComplete="current-password" aria-invalid={!!errors.password} {...register('password')} />
              </Field>

              <div className="-mt-2 text-right">
                <Link to="/password/forgot" className="text-sm font-semibold text-primary-600 hover:underline">
                  Forgot password?
                </Link>
              </div>
            </>
          ) : (
            <Field id="mfa-code" label="Two-factor code">
              <Input
                id="mfa-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                autoFocus
                value={mfaCode}
                onChange={(event) => setMfaCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                required
              />
            </Field>
          )}

          {mfaMethod === null && <LocationWarmupButton />}

          <Button
            type="submit"
            loading={isSubmitting || googleLoading}
            disabled={mfaMethod !== null && mfaCode.length !== 6}
          >
            {mfaMethod === null
              ? 'Sign in'
              : mfaMethod === 'google'
                ? 'Continue with Google'
                : 'Verify and sign in'}
          </Button>
          {mfaMethod !== null && (
            <Button type="button" variant="ghost" onClick={returnToSignIn}>
              Back to sign in
            </Button>
          )}
        </form>
      </Card>
    </AuthPageShell>
  )
}
