import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Landmark, RefreshCw } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { PageSpinner } from '@/components/ui/spinner'
import { EmptyState } from '@/components/ui/state-message'
import { useToast } from '@/components/ui/toast'
import { formatNaira } from '@/lib/utils'
import { getOwnProfile } from '@/lib/api/profiles'
import { getWalletBalance } from '@/lib/api/wallet'
import { getBankAccount, listPayoutBanks, listPayoutRequests, requestPayout, saveBankAccount } from '@/lib/api/payout'
import { ApiError } from '@/lib/api/types'
import { StepUpDialog, type StepUpCredentials } from '@/components/ui/step-up-dialog'

const PAYOUTS_ENABLED = false

export function PayoutPage() {
  const { showToast } = useToast()
  const queryClient = useQueryClient()

  const { data: ownProfile } = useQuery({ queryKey: ['own-profile'], queryFn: getOwnProfile })
  const {
    data: balance,
    isError: balanceError,
    refetch: refetchBalance,
  } = useQuery({ queryKey: ['wallet-balance'], queryFn: getWalletBalance })
  const {
    data: bankAccount,
    isLoading: bankLoading,
    isError: bankLoadError,
    refetch: refetchBankAccount,
  } = useQuery({ queryKey: ['bank-account'], queryFn: getBankAccount })
  const {
    data: banks = [],
    isLoading: banksLoading,
    isError: banksError,
    refetch: refetchBanks,
  } = useQuery({ queryKey: ['payout-banks'], queryFn: listPayoutBanks })
  const {
    data: payouts,
    isLoading: payoutsLoading,
    isError: payoutsError,
    refetch: refetchPayouts,
  } = useQuery({ queryKey: ['payout-requests'], queryFn: listPayoutRequests })

  const [bankCode, setBankCode] = useState('')
  const [accountNumber, setAccountNumber] = useState('')
  const [savingAccount, setSavingAccount] = useState(false)
  const [editingAccount, setEditingAccount] = useState(false)
  const [bankError, setBankError] = useState<string | null>(null)

  const [amount, setAmount] = useState('')
  const [requesting, setRequesting] = useState(false)
  const [retryAmount, setRetryAmount] = useState<number | null>(null)
  const payoutRequestRef = useRef<{
    amount: number
    key: string
    destination: { bankName: string; accountNumberMasked: string }
  } | null>(null)
  const [stepUpAction, setStepUpAction] = useState<'save-bank' | 'request-payout' | null>(null)

  useEffect(() => {
    if (!bankAccount) return
    setAccountNumber('')
    setBankCode('')
  }, [bankAccount])

  async function handleSaveBank(credentials: StepUpCredentials) {
    setBankError(null)
    setSavingAccount(true)
    try {
      await saveBankAccount({ accountNumber, bankCode, ...credentials })
      await queryClient.invalidateQueries({ queryKey: ['bank-account'] })
      setAccountNumber('')
      setBankCode('')
      setEditingAccount(false)
      showToast({ title: 'Bank account saved', variant: 'success' })
    } catch (err) {
      setBankError(err instanceof ApiError ? err.message : 'Could not save your bank account. Try again.')
      throw err
    } finally {
      setSavingAccount(false)
    }
  }

  async function handleRequestPayout(credentials: StepUpCredentials) {
    if (!PAYOUTS_ENABLED) {
      showToast({ title: 'Payouts temporarily unavailable', variant: 'error' })
      return
    }

    const amountNaira = Number(amount)
    if (!Number.isSafeInteger(amountNaira) || amountNaira < 100 || amountNaira > 10_000_000) {
      showToast({ title: 'Enter a valid amount', description: 'Payouts must be between ₦100 and ₦10,000,000.', variant: 'error' })
      return
    }

    setRequesting(true)
    try {
      const payoutRequest = payoutRequestRef.current ?? {
        amount: amountNaira,
        key: crypto.randomUUID(),
        destination: {
          bankName: bankAccount?.bankName ?? 'your bank account',
          accountNumberMasked: bankAccount?.accountNumberMasked ?? '',
        },
      }
      payoutRequestRef.current = payoutRequest
      if (payoutRequest.amount !== amountNaira) {
        throw new ApiError('PAYOUT_RETRY_AMOUNT_MISMATCH', 'Retry with the original amount to avoid a duplicate payout.')
      }
      const result = await requestPayout(amountNaira, credentials, payoutRequest.key)
      payoutRequestRef.current = null
      setRetryAmount(null)
      setAmount('')
      showToast({
        title: result.status === 'completed' ? 'Payout completed' : 'Payout requested',
        description: `${formatNaira(result.amountNaira)} to ${bankAccount?.bankName ?? 'your bank account'} · ${bankAccount?.accountNumberMasked ?? ''}`,
        variant: 'success',
      })
    } catch (err) {
      showToast({
        title: err instanceof ApiError && err.code === 'INSUFFICIENT_BALANCE'
          ? 'Insufficient wallet balance'
          : 'Could not request a payout',
        description: err instanceof ApiError ? err.message : 'Try again.',
        variant: 'error',
      })
      throw err
    } finally {
      if (payoutRequestRef.current) setRetryAmount(payoutRequestRef.current.amount)
      void queryClient.invalidateQueries({ queryKey: ['payout-requests'] })
      void queryClient.invalidateQueries({ queryKey: ['wallet-balance'] })
      void queryClient.invalidateQueries({ queryKey: ['wallet-transactions'] })
      setRequesting(false)
    }
  }

  const retryDestination = payoutRequestRef.current?.destination ?? bankAccount
  const showBankForm = retryAmount === null && (editingAccount || (!bankLoading && !bankLoadError && !bankAccount))

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6 sm:py-8 lg:py-10">
      <Link to="/wallet" className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink-600 hover:text-ink-900">
        <ArrowLeft className="size-4" aria-hidden="true" /> Wallet
      </Link>

      <header className="mt-4">
        <h1 className="text-2xl font-bold text-ink-900 sm:text-3xl">Payouts</h1>
        <p className="mt-1 text-sm text-ink-500">Manage your verified bank account and withdrawals.</p>
      </header>

      <div className="mt-6 grid items-start gap-4 lg:grid-cols-2">
      <Card>
        <div className="flex items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-50 text-primary-600">
            <Landmark className="size-5" aria-hidden="true" />
          </span>
          <h2 className="text-lg font-bold text-ink-900">Bank account</h2>
        </div>

        {bankLoading ? (
          <PageSpinner label="Loading bank account" />
        ) : bankLoadError ? (
          <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl bg-danger/5 p-4">
            <p className="text-sm text-danger">Could not load your saved bank account.</p>
            <Button variant="outline" size="sm" onClick={() => void refetchBankAccount()}>
              <RefreshCw className="size-4" aria-hidden="true" /> Retry
            </Button>
          </div>
        ) : showBankForm ? (
          <div className="mt-4 flex flex-col gap-4">
            <Field id="bank-name" label="Bank name">
              <select
                id="bank-name"
                value={bankCode}
                onChange={(event) => {
                  setBankCode(event.target.value)
                  setAccountNumber('')
                  setBankError(null)
                }}
                disabled={banksLoading || banksError || banks.length === 0}
                className="h-11 w-full rounded-xl border border-ink-200 bg-white px-3 text-sm text-ink-900"
              >
                <option value="">{banksLoading ? 'Loading banks…' : 'Select a bank'}</option>
                {banks.map((bank) => (
                  <option key={bank.code} value={bank.code}>{bank.name}</option>
                ))}
              </select>
            </Field>
            {banksError && (
              <div role="alert" className="flex items-center justify-between gap-3 rounded-xl bg-danger/5 p-3">
                <p className="text-sm text-danger">Could not load supported banks.</p>
                <Button variant="outline" size="sm" onClick={() => void refetchBanks()}>Retry</Button>
              </div>
            )}
            <Field id="account-number" label="Account number">
              <Input
                id="account-number"
                value={accountNumber}
                onChange={(event) => setAccountNumber(event.target.value.replace(/\D/g, '').slice(0, 10))}
                inputMode="numeric"
                maxLength={10}
              />
            </Field>
            {bankError && <p role="alert" className="text-sm font-medium text-danger">{bankError}</p>}
            <div className="flex gap-3">
              {bankAccount && (
                <Button variant="secondary" className="flex-1" onClick={() => setEditingAccount(false)}>
                  Cancel
                </Button>
              )}
              <Button className="flex-1" loading={savingAccount} disabled={!bankCode || accountNumber.length !== 10 || banksError} onClick={() => setStepUpAction('save-bank')}>
                Save bank
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-4 flex items-center justify-between rounded-2xl bg-ink-50 p-4">
            <div>
              <p className="font-semibold text-ink-900">{bankAccount?.bankName}</p>
              <p className="text-sm text-ink-500">
                {bankAccount?.accountName} · {bankAccount?.accountNumberMasked}
              </p>
            </div>
            <Button variant="outline" size="sm" disabled={retryAmount !== null} onClick={() => setEditingAccount(true)}>
              Edit
            </Button>
          </div>
        )}
      </Card>

      <Card>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-ink-900">Withdraw funds</h2>
            {!PAYOUTS_ENABLED && (
              <p role="status" className="mt-1 text-sm text-ink-500">Payout requests are temporarily unavailable.</p>
            )}
            {balanceError ? (
              <button type="button" onClick={() => void refetchBalance()} className="mt-1 text-left text-sm font-medium text-danger hover:underline">
                Balance unavailable · Retry
              </button>
            ) : (
              <p className="mt-1 text-sm text-ink-500">Available · {formatNaira(balance ?? 0)}</p>
            )}
          </div>
          <Landmark className="mt-1 size-5 text-primary-500" aria-hidden="true" />
        </div>
        <div className="mt-4 flex flex-col gap-4">
          <Field id="payout-amount" label="Amount" hint="Minimum ₦100">
            <Input
              id="payout-amount"
              type="number"
              inputMode="numeric"
              min={100}
              max={10_000_000}
              step={1}
              value={amount}
              disabled={retryAmount !== null}
              onChange={(event) => setAmount(event.target.value)}
            />
          </Field>
          {retryAmount !== null && (
            <p role="status" className="rounded-xl bg-warning/10 px-3 py-2 text-xs text-ink-700">
              Request status is uncertain. Retry {formatNaira(retryAmount)} to {retryDestination?.bankName ?? 'your bank account'}
              {retryDestination?.accountNumberMasked ? ` · ${retryDestination.accountNumberMasked}` : ''} to check the same request without creating a duplicate.
            </p>
          )}
          <Button
            loading={requesting}
            disabled={
              !PAYOUTS_ENABLED
              || !bankAccount
              || bankLoading
              || bankLoadError
              || balanceError
              || balance === undefined
              || !Number.isSafeInteger(Number(amount))
              || Number(amount) < 100
              || Number(amount) > 10_000_000
              || (balance !== undefined && Number(amount) > balance)
            }
            onClick={() => setStepUpAction('request-payout')}
          >
            {!PAYOUTS_ENABLED
              ? 'Payouts temporarily unavailable'
              : retryAmount !== null
                ? 'Retry payout request'
                : 'Continue to confirmation'}
          </Button>
        </div>
      </Card>
      </div>

      <div className="mt-8">
        <h2 className="text-lg font-bold text-ink-900 sm:text-xl">Payout history</h2>
        {payoutsLoading && <PageSpinner label="Loading payouts" />}
        {payoutsError && (
          <div role="alert" className="mt-3 flex items-center justify-between gap-3 rounded-2xl border border-danger/10 bg-white p-4">
            <p className="text-sm text-danger">Could not load payout history.</p>
            <Button variant="outline" size="sm" onClick={() => void refetchPayouts()}>Retry</Button>
          </div>
        )}
        {payouts && payouts.length === 0 && (
          <div className="mt-3">
            <EmptyState title="No payouts yet" description="Requested payouts show up here with their status." />
          </div>
        )}
        {payouts && payouts.length > 0 && (
          <ul className="mt-3 flex flex-col gap-3">
            {payouts.map((payout) => (
              <li key={payout.id} className="flex flex-col gap-3 rounded-2xl border border-ink-100 bg-white p-4 shadow-soft sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="font-semibold text-ink-900">{formatNaira(payout.amountNaira)}</p>
                  <time className="text-xs text-ink-400" dateTime={payout.requestedAt}>
                    {new Date(payout.requestedAt).toLocaleDateString()}
                  </time>
                </div>
                <span
                  className={`w-fit rounded-full px-3 py-1 text-xs font-semibold ${
                    payout.status === 'completed'
                      ? 'bg-success/10 text-success'
                      : payout.status === 'failed'
                        ? 'bg-danger/10 text-danger'
                        : payout.status === 'reversed'
                          ? 'bg-ink-100 text-ink-700'
                          : 'bg-warning/10 text-warning'
                  }`}
                >
                  {payout.status === 'initiating' ? 'Processing' : payout.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <StepUpDialog
        open={stepUpAction !== null}
        onClose={() => setStepUpAction(null)}
        title={stepUpAction === 'save-bank' ? 'Verify to save bank account' : 'Verify to request payout'}
        description={stepUpAction === 'request-payout'
          ? `Confirm ${formatNaira(Number(amount))} payout to ${retryDestination?.bankName ?? 'your saved bank account'}${retryDestination?.accountNumberMasked ? ` · ${retryDestination.accountNumberMasked}` : ''}.`
          : 'Confirm your password to save this verified bank account.'}
        confirmLabel={stepUpAction === 'save-bank' ? 'Save bank account' : 'Confirm payout'}
        twoFactorEnabled={Boolean(ownProfile?.twoFactorEnabled)}
        twoFactorMethod={ownProfile?.twoFactorMethod}
        onConfirm={(credentials) =>
          stepUpAction === 'save-bank' ? handleSaveBank(credentials) : handleRequestPayout(credentials)
        }
      />
    </div>
  )
}
