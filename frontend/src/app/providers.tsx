import { type ReactNode, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter, useLocation } from 'react-router-dom'
import { ToastProvider } from '@/components/ui/toast'
import { AppErrorBoundary } from './error-boundary'
import { SessionRevocationListener } from '@/components/session-revocation-listener'
import { NetworkStatusMonitor } from '@/components/layout/network-status-monitor'
import { ApiError } from '@/lib/api/types'

function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()

  return <AppErrorBoundary key={pathname}>{children}</AppErrorBoundary>
}

export function AppProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: (failureCount, error) =>
              failureCount < 1 &&
              !(error instanceof TypeError) &&
              !(error instanceof ApiError && error.code === 'IDENTITY_VERIFICATION_REQUIRED'),
            refetchOnWindowFocus: false,
            staleTime: 30_000,
          },
        },
      }),
  )

  return (
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <BrowserRouter>
            <SessionRevocationListener />
            <NetworkStatusMonitor />
            <RouteErrorBoundary>{children}</RouteErrorBoundary>
          </BrowserRouter>
        </ToastProvider>
      </QueryClientProvider>
    </AppErrorBoundary>
  )
}
