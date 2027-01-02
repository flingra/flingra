import { CalendarClock, Clock3, Gift, LockKeyhole, PhoneCall, Sparkles } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Card } from '@/components/ui/card'

const CALL_OFFERS = [
  {
    id: 'four-15-minute-calls',
    icon: PhoneCall,
    title: 'Earn ₦4,000 per four 15-minute calls',
    description:
      'Earn ₦4,000 for each group of four inbound Flingra calls in one calendar day, with every call lasting at least 15 minutes. Calls of 30 minutes or longer also count toward the 30-minute offer.',
  },
  {
    id: 'one-30-minute-call',
    icon: Clock3,
    title: 'Earn ₦4,000 per 30-minute call',
    description:
      'Earn ₦4,000 for each inbound Flingra call lasting 30 continuous minutes or longer. A two-hour call earns this reward once, and also counts as one call toward the four-call offer.',
  },
]

export function OffersPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-10">
      <Link to="/wallet" className="text-sm font-semibold text-primary-700 hover:underline">
        ← Wallet
      </Link>

      <header className="mt-5">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-primary-50 px-3 py-1 text-xs font-semibold text-primary-700">
          <Sparkles className="size-3.5" aria-hidden="true" />
          For women
        </span>
        <h1 className="mt-3 text-2xl font-bold text-ink-900 sm:text-3xl">Call rewards &amp; upcoming offers</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-600">
          Explore upcoming Flingra call rewards. These offers are not active yet; we’ll announce when they’re available.
        </p>
      </header>

      <Card className="mt-6 border-warning/30 bg-warning/5">
        <p className="text-sm font-semibold text-ink-900">Please note how rewards are paid</p>
        <p className="mt-1 text-sm leading-relaxed text-ink-700">
          Each offer shows a <strong>₦4,000 gross reward</strong>. Applicable platform charges may be deducted, so the
          amount you receive may be less than ₦4,000.
        </p>
      </Card>

      <Card className="mt-3 border-primary-200 bg-primary-50/60">
        <div className="flex items-start gap-2.5">
          <LockKeyhole className="mt-0.5 size-4 shrink-0 text-primary-700" aria-hidden="true" />
          <div>
            <p className="text-sm font-semibold text-ink-900">Keep meetup payments in Flingra</p>
            <p className="mt-1 text-sm leading-relaxed text-ink-700">
              For your safety, agree on and pay for meetups through the app. Payments made elsewhere aren’t held in
              Flingra escrow or covered by the in-app dispute process.
            </p>
          </div>
        </div>
      </Card>

      <section className="mt-8" aria-labelledby="call-offers-heading">
        <div className="mb-4 flex items-center gap-2">
          <Gift className="size-5 text-primary-600" aria-hidden="true" />
          <h2 id="call-offers-heading" className="text-lg font-bold text-ink-900">Upcoming call offers</h2>
        </div>

        <div className="flex flex-col gap-4">
          {CALL_OFFERS.map(({ id, icon: Icon, title, description }) => (
            <Card key={id} className="overflow-hidden p-0">
              <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary-50 text-primary-600">
                    <Icon className="size-5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800">
                      <CalendarClock className="size-3" aria-hidden="true" />
                      Upcoming
                    </span>
                    <h3 className="mt-2 font-semibold text-ink-900">{title}</h3>
                    <p className="mt-1 text-sm leading-relaxed text-ink-600">{description}</p>
                  </div>
                </div>
                <div className="shrink-0 rounded-2xl bg-ink-50 px-5 py-3 text-center sm:min-w-36">
                  <p className="text-xl font-bold tabular-nums text-ink-900">₦4,000</p>
                  <p className="text-xs font-medium text-ink-500">gross reward</p>
                </div>
              </div>
              <p className="border-t border-ink-100 bg-ink-50/60 px-5 py-3 text-xs leading-relaxed text-ink-500 sm:px-6">
                Not live yet: calls are not being counted for this offer. We’ll announce the start date before reward tracking begins.
              </p>
            </Card>
          ))}
        </div>
      </section>
    </div>
  )
}
