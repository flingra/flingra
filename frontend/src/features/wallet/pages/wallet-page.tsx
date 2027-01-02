import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Coins, Gift, PhoneCall, Share2, Wallet as WalletIcon, Landmark, HeartHandshake, RefreshCw } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { PageSpinner } from '@/components/ui/spinner'
import { EmptyState } from '@/components/ui/state-message'
import { useToast } from '@/components/ui/toast'
import { formatNaira } from '@/lib/utils'
import { getOwnProfile } from '@/lib/api/profiles'
import {
  acceptMeetupPayment,
  cancelMeetupPayment,
  confirmMeetupCompletion,
  declineMeetupPayment,
  disputeMeetupPayment,
  fundWallet,
  getWalletBalance,
  listMeetupPayments,
  listTransactions,
  verifyWalletTopUp,
} from '@/lib/api/wallet'
import { getCallCreditBalance } from '@/lib/api/calls'
import { ApiError, type MeetupPayment, type WalletTransactionType } from '@/lib/api/types'
import { useSessionStore } from '@/lib/stores/session-store'

const QUICK_AMOUNTS = [500, 1000, 5000, 10000]

const TRANSACTION_LABELS: Record<WalletTransactionType, string> = {
  'wallet-top-up': 'Wallet top-up',
  'gift-purchase': 'Gift purchase',
  'gift-received': 'Gift received',
  redemption: 'Gift redeemed',
  'referral-bonus': 'Referral bonus',
  'call-bonus': 'Call bonus',
  payout: 'Payout',
  'payout-fee': 'Payout charges',
  'payout-refund': 'Payout refund',
  'admin-adjustment': 'Account adjustment',
  'meetup-payment-reserved': 'Meetup payment reserved',
  'meetup-payment-reservation-released': 'Meetup payment reservation returned',
  'meetup-payment-held': 'Meetup payment held',
  'meetup-payment-released': 'Meetup payment released',
  'meetup-payment-refunded': 'Meetup payment refunded',
  'video-unlock': 'Video unlocked',
  'video-sale': 'Video unlock earnings',
  'photo-post-unlock': 'Photo post unlocked',
  'photo-post-sale': 'Photo post earnings',
  'vip-subscription': 'VIP subscription',
  'coin-purchase': 'Call credit coins bought',
  'call-credit-spend': 'Call credit coins spent',
}

const LINKS = [
  { to: '/gifts/shop', icon: Gift, label: 'Gift shop', description: 'Buy gifts and view your collection' },
  { to: '/gifts/redeem', icon: WalletIcon, label: 'Redeem gifts', description: 'Trade received gifts for cash', womenOnly: true },
  { to: '/referrals', icon: Share2, label: 'Referrals', description: 'Invite friends, track referrals' },
  { to: '/payout', icon: Landmark, label: 'Payout', description: 'Withdraw to your bank account', womenOnly: true },
  { to: '/offers', icon: PhoneCall, label: 'Call rewards & offers', description: 'See upcoming rewards for women', womenOnly: true },
]

export function WalletPage() {
  const { showToast } = useToast()
  const queryClient = useQueryClient()
  const accountId = useSessionStore((state) => state.session?.accountId)
  const { data: ownProfile } = useQuery({ queryKey: ['own-profile'], queryFn: getOwnProfile, retry: false })
  const [searchParams] = useSearchParams()
  const [fundOpen, setFundOpen] = useState(false)
  const [amount, setAmount] = useState('')
  const [funding, setFunding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [paymentStatus, setPaymentStatus] = useState<'verifying' | 'pending' | 'success' | null>(null)
  const [paymentError, setPaymentError] = useState<string | null>(null)
  const [retryingVerification, setRetryingVerification] = useState(false)
  const [checkingTopUpReference, setCheckingTopUpReference] = useState<string | null>(null)
  const paymentReference = searchParams.get('reference') ?? searchParams.get('trxref')

  const [resolving, setResolving] = useState<{
    id: string
    action: 'accept' | 'decline' | 'cancel' | 'confirm' | 'dispute'
  } | null>(null)
  const confirmingMeetupRef = useRef(false)
  const [disputePaymentId, setDisputePaymentId] = useState<string | null>(null)
  const [disputeReason, setDisputeReason] = useState('')

  const {
    data: balance,
    isLoading: balanceLoading,
    isError: balanceError,
    refetch: refetchBalance,
  } = useQuery({ queryKey: ['wallet-balance'], queryFn: getWalletBalance })
  const {
    data: transactions,
    isLoading: transactionsLoading,
    isError: transactionsError,
    refetch: refetchTransactions,
  } = useQuery({
    queryKey: ['wallet-transactions'],
    queryFn: listTransactions,
    refetchInterval: (query) => query.state.data?.some(
      (transaction) => transaction.type === 'wallet-top-up' && transaction.status === 'pending',
    ) ? 15_000 : false,
  })
  const {
    data: meetupPayments = [],
    isError: meetupPaymentsError,
    refetch: refetchMeetupPayments,
  } = useQuery({ queryKey: ['meetup-payments'], queryFn: listMeetupPayments })
  const { data: callCredits, isError: callCreditsError } = useQuery({ queryKey: ['call-credits'], queryFn: getCallCreditBalance })

  useEffect(() => {
    if (!paymentReference) {
      setPaymentStatus(null)
      setPaymentError(null)
      return
    }

    let active = true
    setPaymentStatus('verifying')
    setPaymentError(null)
    void verifyWalletTopUp(paymentReference)
      .then(async (result) => {
        if (!active) return
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['wallet-balance'] }),
          queryClient.invalidateQueries({ queryKey: ['wallet-transactions'] }),
        ])
        if (active) setPaymentStatus(result.status)
      })
      .catch((err: unknown) => {
        if (!active) return
        setPaymentStatus(null)
        setPaymentError(err instanceof ApiError ? err.message : 'Could not verify this payment. Try again later.')
      })

    return () => {
      active = false
    }
  }, [paymentReference, queryClient])

  useEffect(() => {
    if (!paymentReference || paymentStatus !== 'pending') return

    let active = true
    let checking = false
    const timer = window.setInterval(() => {
      if (checking) return
      checking = true
      void verifyWalletTopUp(paymentReference)
        .then(async (result) => {
          if (!active) return
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['wallet-balance'] }),
            queryClient.invalidateQueries({ queryKey: ['wallet-transactions'] }),
          ])
          if (active) setPaymentStatus(result.status)
        })
        .catch((err: unknown) => {
          if (!active) return
          setPaymentStatus(null)
          setPaymentError(err instanceof ApiError ? err.message : 'Could not verify this payment. Try again later.')
        })
        .finally(() => {
          checking = false
        })
    }, 15_000)

    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [paymentReference, paymentStatus, queryClient])

  async function refreshWallet() {
    await queryClient.invalidateQueries({ queryKey: ['wallet-balance'] })
    await queryClient.invalidateQueries({ queryKey: ['wallet-transactions'] })
    await queryClient.invalidateQueries({ queryKey: ['meetup-payments'] })
  }

  async function handleConfirmMeetup(paymentId: string) {
    if (confirmingMeetupRef.current) return
    confirmingMeetupRef.current = true
    setResolving({ id: paymentId, action: 'confirm' })
    try {
      const updatedPayment = await confirmMeetupCompletion(paymentId)
      queryClient.setQueryData<MeetupPayment[]>(['meetup-payments'], (current) =>
        current?.map((payment) => payment.id === updatedPayment.id ? updatedPayment : payment),
      )
      showToast({
        title: 'Meetup confirmation recorded',
        description: updatedPayment.payerConfirmedAt && updatedPayment.recipientConfirmedAt
          ? 'Both participants confirmed. An administrator will review and release the held funds.'
          : 'Funds remain held until the other participant confirms and an administrator releases them.',
        variant: 'success',
      })
    } catch (error) {
      showToast({
        title: 'Could not confirm the meetup',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      confirmingMeetupRef.current = false
      setResolving(null)
    }
  }

  async function handleDisputeMeetup() {
    if (!disputePaymentId || !disputeReason.trim()) return
    setResolving({ id: disputePaymentId, action: 'dispute' })
    try {
      await disputeMeetupPayment(disputePaymentId, disputeReason.trim())
      await refreshWallet()
      setDisputePaymentId(null)
      setDisputeReason('')
      showToast({ title: 'Dispute opened', description: 'An administrator will review this meetup payment.', variant: 'info' })
    } catch (error) {
      showToast({
        title: 'Could not open dispute',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setResolving(null)
    }
  }

  async function handleAcceptMeetup(paymentId: string) {
    setResolving({ id: paymentId, action: 'accept' })
    try {
      await acceptMeetupPayment(paymentId)
      await refreshWallet()
      showToast({ title: 'Proposal accepted', description: "It's now held until the meetup is confirmed.", variant: 'success' })
    } catch (error) {
      showToast({
        title: 'Could not accept proposal',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setResolving(null)
    }
  }

  async function handleDeclineMeetup(paymentId: string) {
    setResolving({ id: paymentId, action: 'decline' })
    try {
      await declineMeetupPayment(paymentId)
      await refreshWallet()
      showToast({ title: 'Proposal declined', variant: 'info' })
    } finally {
      setResolving(null)
    }
  }

  async function handleCancelMeetup(paymentId: string) {
    setResolving({ id: paymentId, action: 'cancel' })
    try {
      await cancelMeetupPayment(paymentId)
      await refreshWallet()
      showToast({ title: 'Proposal cancelled', description: 'The reserved funds were returned to your wallet.', variant: 'info' })
    } catch (error) {
      showToast({
        title: 'Could not cancel proposal',
        description: error instanceof ApiError ? error.message : 'Try again.',
        variant: 'error',
      })
    } finally {
      setResolving(null)
    }
  }

  async function handleFund(amountNaira: number) {
    if (!Number.isSafeInteger(amountNaira) || amountNaira < 100 || amountNaira > 10_000_000) {
      setError('Enter an amount between ₦100 and ₦10,000,000.')
      return
    }
    setError(null)
    setFunding(true)
    try {
      const checkout = await fundWallet(amountNaira)
      const authorizationUrl = new URL(checkout.authorizationUrl)
      if (
        authorizationUrl.protocol !== 'https:'
        || (authorizationUrl.hostname !== 'paystack.com' && !authorizationUrl.hostname.endsWith('.paystack.com'))
      ) {
        throw new ApiError('INVALID_CHECKOUT_URL', 'Paystack returned an invalid checkout link.')
      }
      window.location.assign(authorizationUrl.toString())
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not fund your wallet. Try again.')
    } finally {
      setFunding(false)
    }
  }

  async function retryPaymentVerification() {
    if (!paymentReference || retryingVerification) return
    setRetryingVerification(true)
    setPaymentError(null)
    setPaymentStatus('verifying')
    try {
      const result = await verifyWalletTopUp(paymentReference)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['wallet-balance'] }),
        queryClient.invalidateQueries({ queryKey: ['wallet-transactions'] }),
      ])
      setPaymentStatus(result.status)
    } catch (err) {
      setPaymentStatus(null)
      setPaymentError(err instanceof ApiError ? err.message : 'Could not verify this payment. Try again later.')
    } finally {
      setRetryingVerification(false)
    }
  }

  async function checkTopUp(reference: string) {
    if (checkingTopUpReference) return
    setCheckingTopUpReference(reference)
    try {
      const result = await verifyWalletTopUp(reference)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['wallet-balance'] }),
        queryClient.invalidateQueries({ queryKey: ['wallet-transactions'] }),
      ])
      showToast({
        title: result.status === 'success' ? 'Payment confirmed' : 'Payment still processing',
        description: result.status === 'success'
          ? 'Your wallet balance has been updated.'
          : 'We will keep checking for confirmation. You do not need to pay again.',
        variant: result.status === 'success' ? 'success' : 'info',
      })
    } catch (err) {
      showToast({
        title: 'Could not check payment',
        description: err instanceof ApiError ? err.message : 'Try again shortly.',
        variant: 'error',
      })
    } finally {
      setCheckingTopUpReference(null)
    }
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6 sm:py-8 lg:py-10">
      <header>
        <h1 className="text-2xl font-bold text-ink-900 sm:text-3xl">Wallet</h1>
        <p className="mt-1 text-sm text-ink-500">Manage your balance, activity and payouts.</p>
      </header>

      {paymentReference && (
        <div role="status" className="mt-5 flex flex-col gap-3 rounded-2xl border border-ink-100 bg-white p-4 text-sm shadow-soft sm:flex-row sm:items-center sm:justify-between">
          {paymentError ? (
            <p className="text-danger">{paymentError}</p>
          ) : paymentStatus === 'verifying' ? (
            <p className="text-ink-700">Verifying your Paystack payment…</p>
          ) : paymentStatus === 'success' ? (
            <p className="font-medium text-success">Payment confirmed. Your wallet balance is up to date.</p>
          ) : paymentStatus === 'pending' ? (
            <p className="text-ink-700">Payment is still processing. Your wallet will update after Paystack confirms it.</p>
          ) : null}
          {(paymentError || paymentStatus === 'pending') && (
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              loading={retryingVerification}
              onClick={() => void retryPaymentVerification()}
            >
              <RefreshCw className="size-4" aria-hidden="true" />
              Check payment
            </Button>
          )}
        </div>
      )}

      <div className="mt-6 grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        <Card className="flex min-h-52 flex-col justify-between gap-6 bg-gradient-to-br from-primary-500 to-primary-700 text-white sm:flex-row sm:items-end">
          <div>
            <p className="text-sm font-medium text-white/80">Available balance</p>
            {balanceLoading ? (
              <div className="mt-2 h-10 w-40 animate-pulse rounded-lg bg-white/20" />
            ) : balanceError ? (
              <button type="button" onClick={() => void refetchBalance()} className="mt-2 text-left text-sm font-semibold text-white underline">
                Balance unavailable · Retry
              </button>
            ) : (
              <p className="mt-1 text-3xl font-extrabold tracking-tight sm:text-4xl">{formatNaira(balance ?? 0)}</p>
            )}
          </div>
          <Button variant="primary" className="bg-white text-primary-700 hover:bg-white/90" onClick={() => setFundOpen(true)}>
            Fund wallet
          </Button>
        </Card>

        <div className="grid gap-3 sm:grid-cols-2">
          <Link
            to="/credits/shop"
            className="flex min-h-20 items-center gap-3 rounded-2xl border border-ink-100 bg-white px-4 py-3 shadow-soft transition-colors hover:bg-ink-50 sm:col-span-2"
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary-50 text-primary-600">
              <Coins className="size-5" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold text-ink-800">Call credits</span>
              <span className="block truncate text-xs text-ink-500">
                {callCreditsError ? 'Credits unavailable' : `${callCredits ?? 0} coins · voice and video calls`}
              </span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-ink-300" aria-hidden="true" />
          </Link>
          {LINKS.filter(({ womenOnly }) => !womenOnly || ownProfile?.canCreateContent).map(({ to, icon: Icon, label }) => (
            <Link
              key={to}
              to={to}
              className="flex min-h-20 items-center gap-3 rounded-2xl border border-ink-100 bg-white px-4 py-3 shadow-soft transition-colors hover:bg-ink-50"
            >
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary-50 text-primary-600">
                <Icon className="size-5" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1 font-semibold text-ink-800">{label}</span>
              <ChevronRight className="size-4 shrink-0 text-ink-300" aria-hidden="true" />
            </Link>
          ))}
        </div>
      </div>

      {meetupPayments && meetupPayments.length > 0 && (
        <div className="mt-8">
          <h2 className="text-lg font-bold text-ink-900">Meetup payments</h2>
          <p className="mt-1 text-sm text-ink-500">
            Proposed amounts are reserved immediately and returned if declined, cancelled, or expired. Accepted amounts
            stay held until both participants confirm and an administrator releases them, or an administrator resolves
            a dispute.
          </p>
          <ul className="mt-3 flex flex-col gap-3">
            {meetupPayments.map((payment) => {
              const amIRecipient = payment.toId === accountId
              const counterpart = amIRecipient ? payment.fromName : payment.toName
              const isResolvingPayment = resolving?.id === payment.id
              const hasConfirmedMeetup = amIRecipient
                ? Boolean(payment.recipientConfirmedAt)
                : Boolean(payment.payerConfirmedAt)
              const otherParticipantConfirmed = amIRecipient
                ? Boolean(payment.payerConfirmedAt)
                : Boolean(payment.recipientConfirmedAt)
              const meetupTimeReached = payment.schedule?.status === 'confirmed'
                && new Date(payment.schedule.scheduledAt).getTime() <= Date.now()
              return (
                <li key={payment.id} className="rounded-2xl border border-ink-100 bg-white p-4 shadow-soft">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-50 text-primary-600">
                        <HeartHandshake className="size-5" aria-hidden="true" />
                      </span>
                      <div>
                        <p className="font-semibold text-ink-900">
                          {amIRecipient ? `From ${counterpart}` : `To ${counterpart}`}
                        </p>
                        <p className="text-xs text-ink-400">{new Date(payment.createdAt).toLocaleDateString()}</p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="font-bold text-ink-900">{formatNaira(payment.amountNaira)}</p>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                          payment.status === 'held' || payment.status === 'proposed'
                            ? 'bg-warning/10 text-warning'
                            : payment.status === 'released'
                              ? 'bg-success/10 text-success'
                              : 'bg-ink-100 text-ink-600'
                        }`}
                      >
                        {payment.status}
                      </span>
                    </div>
                  </div>
                  {payment.status === 'proposed' && amIRecipient && (
                    <div className="mt-3 flex gap-2">
                      <Button
                        size="sm"
                        className="flex-1"
                        loading={isResolvingPayment && resolving?.action === 'accept'}
                        disabled={isResolvingPayment}
                        onClick={() => handleAcceptMeetup(payment.id)}
                      >
                        Accept
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        loading={isResolvingPayment && resolving?.action === 'decline'}
                        disabled={isResolvingPayment}
                        onClick={() => handleDeclineMeetup(payment.id)}
                      >
                        Decline
                      </Button>
                    </div>
                  )}
                  {payment.status === 'proposed' && !amIRecipient && (
                    <div className="mt-3 flex items-center justify-between gap-3">
                      <p className="text-xs font-medium text-ink-400">Funds reserved; waiting for {counterpart}.</p>
                      <Button
                        size="sm"
                        variant="outline"
                        loading={isResolvingPayment && resolving?.action === 'cancel'}
                        disabled={isResolvingPayment}
                        onClick={() => handleCancelMeetup(payment.id)}
                      >
                        Cancel
                      </Button>
                    </div>
                  )}
                  {payment.status === 'held' && (
                    <>
                      <div className="mt-3 flex gap-2">
                        {payment.schedule?.status === 'confirmed' && !hasConfirmedMeetup && (
                          <Button
                            size="sm"
                            className="flex-1"
                            loading={isResolvingPayment && resolving?.action === 'confirm'}
                            disabled={isResolvingPayment || !meetupTimeReached}
                            onClick={() => handleConfirmMeetup(payment.id)}
                          >
                            Confirm meetup happened
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          className="flex-1"
                          loading={isResolvingPayment && resolving?.action === 'dispute'}
                          disabled={isResolvingPayment}
                          onClick={() => {
                            setDisputePaymentId(payment.id)
                            setDisputeReason('')
                          }}
                        >
                          Open dispute
                        </Button>
                      </div>
                      <p className="mt-2 text-xs leading-5 text-ink-500">
                        {!payment.schedule || payment.schedule.status !== 'confirmed'
                          ? 'Funds are held by Flingra. Agree on a date and time in Messages before confirming that the meetup happened.'
                          : hasConfirmedMeetup && otherParticipantConfirmed
                            ? 'Both of you confirmed the meetup. Funds remain held until a Flingra administrator releases them.'
                            : hasConfirmedMeetup
                              ? `Your confirmation is saved. Funds remain held while waiting for ${counterpart} to confirm.`
                              : !meetupTimeReached
                                ? 'You can confirm the meetup after its agreed date and time. Only an administrator can release the held funds.'
                                : 'Funds are held by Flingra. Confirm only if the meetup happened; an administrator releases funds after both participants confirm.'}
                      </p>
                    </>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {meetupPaymentsError && (
        <div role="alert" className="mt-8 flex items-center justify-between gap-3 rounded-2xl border border-danger/10 bg-white p-4">
          <p className="text-sm text-danger">Could not load meetup payments.</p>
          <Button variant="outline" size="sm" onClick={() => void refetchMeetupPayments()}>Retry</Button>
        </div>
      )}

      <div className="mt-8">
        <h2 className="text-lg font-bold text-ink-900">Transactions</h2>
        {transactionsLoading && <PageSpinner label="Loading transactions" />}
        {transactionsError && (
          <div role="alert" className="mt-3 flex items-center justify-between gap-3 rounded-2xl border border-danger/10 bg-white p-4">
            <p className="text-sm text-danger">Could not load wallet activity.</p>
            <Button variant="outline" size="sm" onClick={() => void refetchTransactions()}>Retry</Button>
          </div>
        )}
        {transactions && transactions.length === 0 && (
          <div className="mt-3">
            <EmptyState title="No transactions yet" description="Funding, gifts and payouts will show up here." />
          </div>
        )}
        {transactions && transactions.length > 0 && (
          <>
            <ul className="mt-3 flex flex-col gap-3 md:hidden">
              {transactions.map((transaction) => (
                <li key={transaction.id} className="rounded-2xl border border-ink-100 bg-white p-4 shadow-soft">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-words font-semibold text-ink-900">
                        {TRANSACTION_LABELS[transaction.type] ?? transaction.type}
                      </p>
                      <p className="mt-0.5 line-clamp-2 break-words text-xs text-ink-500">{transaction.description}</p>
                    </div>
                    <p className={`shrink-0 text-right font-bold ${transaction.amountNaira < 0 ? 'text-ink-700' : 'text-success'}`}>
                      {transaction.amountNaira > 0 ? '+' : ''}{formatNaira(transaction.amountNaira)}
                    </p>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-3 border-t border-ink-100 pt-3">
                    <time className="text-xs text-ink-500" dateTime={transaction.createdAt}>
                      {new Date(transaction.createdAt).toLocaleDateString()}
                    </time>
                    <div className="flex items-center gap-2">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                        transaction.status === 'completed' ? 'bg-success/10 text-success' : 'bg-warning/10 text-warning'
                      }`}>
                        {transaction.status.replace('_', ' ')}
                      </span>
                      {transaction.type === 'wallet-top-up' && transaction.status === 'pending' && transaction.reference && (
                        <Button
                          variant="outline"
                          size="sm"
                          loading={checkingTopUpReference === transaction.reference}
                          disabled={checkingTopUpReference !== null}
                          onClick={() => transaction.reference && void checkTopUp(transaction.reference)}
                        >
                          Check payment
                        </Button>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            <div className="mt-3 hidden overflow-hidden rounded-2xl border border-ink-100 bg-white shadow-soft md:block">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[700px] text-left text-sm">
                  <thead className="bg-ink-50 text-xs font-semibold uppercase tracking-wide text-ink-500">
                    <tr>
                      <th className="px-4 py-3">Description</th>
                      <th className="px-4 py-3">Date</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {transactions.map((transaction) => (
                      <tr key={transaction.id} className="border-t border-ink-100">
                        <td className="px-4 py-3">
                          <p className="max-w-md break-words font-medium text-ink-800">{transaction.description}</p>
                          <p className="text-xs text-ink-400">{TRANSACTION_LABELS[transaction.type] ?? transaction.type}</p>
                        </td>
                        <td className="px-4 py-3 text-ink-500">{new Date(transaction.createdAt).toLocaleDateString()}</td>
                        <td className="px-4 py-3">
                          <span
                            className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                              transaction.status === 'completed' ? 'bg-success/10 text-success' : 'bg-warning/10 text-warning'
                            }`}
                          >
                            {transaction.status.replace('_', ' ')}
                          </span>
                          {transaction.type === 'wallet-top-up' && transaction.status === 'pending' && transaction.reference && (
                            <Button
                              className="ml-2"
                              variant="outline"
                              size="sm"
                              loading={checkingTopUpReference === transaction.reference}
                              disabled={checkingTopUpReference !== null}
                              onClick={() => transaction.reference && void checkTopUp(transaction.reference)}
                            >
                              Check payment
                            </Button>
                          )}
                        </td>
                        <td className={`px-4 py-3 text-right font-semibold ${transaction.amountNaira < 0 ? 'text-ink-700' : 'text-success'}`}>
                          {transaction.amountNaira < 0 ? '' : '+'}
                          {formatNaira(transaction.amountNaira)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>

      <Dialog
        open={fundOpen}
        onClose={() => setFundOpen(false)}
        title="Fund wallet"
        description="Pay securely with Paystack. Funds appear after the payment is verified."
      >
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-2">
            {QUICK_AMOUNTS.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setAmount(String(value))}
                className="cursor-pointer rounded-full border border-ink-200 px-4 py-2 text-sm font-medium text-ink-700 hover:border-primary-300 hover:bg-primary-50"
              >
                {formatNaira(value)}
              </button>
            ))}
          </div>
          <Field id="fund-amount" label="Amount (₦)">
            <Input
              id="fund-amount"
              type="number"
              inputMode="numeric"
              min={100}
              max={10_000_000}
              step={1}
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </Field>
          {error && <p role="alert" className="text-sm font-medium text-danger">{error}</p>}
          <Button
            loading={funding}
            disabled={!Number.isSafeInteger(Number(amount)) || Number(amount) < 100 || Number(amount) > 10_000_000}
            onClick={() => void handleFund(Number(amount))}
          >
            Continue to Paystack
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={disputePaymentId !== null}
        onClose={() => setDisputePaymentId(null)}
        title="Open a meetup payment dispute"
        description="Held meetup funds require an administrator review before a refund can be issued."
      >
        <div className="flex flex-col gap-4">
          <Textarea
            value={disputeReason}
            onChange={(event) => setDisputeReason(event.target.value)}
            rows={3}
            maxLength={1000}
            placeholder="Explain why you are disputing this payment..."
          />
          <div className="flex gap-3">
            <Button variant="secondary" className="flex-1" onClick={() => setDisputePaymentId(null)}>
              Cancel
            </Button>
            <Button
              className="flex-1"
              disabled={!disputeReason.trim()}
              loading={resolving?.action === 'dispute'}
              onClick={handleDisputeMeetup}
            >
              Submit dispute
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  )
}
