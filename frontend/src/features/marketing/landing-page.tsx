import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ChevronRight,
  Gift,
  Heart,
  MapPin,
  MessageCircle,
  PartyPopper,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { buttonVariants } from '@/components/ui/button'
import { Logo } from '@/components/logo'
import { cn } from '@/lib/utils'

const HOLIDAY_POPUP_SESSION_KEY = 'flingra-holiday-wishes-seen'

function shouldShowHolidayPopup() {
  const now = new Date()
  const isHolidayPeriod =
    (now.getMonth() === 11 && now.getDate() >= 20) ||
    (now.getMonth() === 0 && now.getDate() <= 7)
  if (!isHolidayPeriod) return false

  try {
    return sessionStorage.getItem(HOLIDAY_POPUP_SESSION_KEY) !== 'true'
  } catch {
    return true
  }
}

function AvatarCluster() {
  return (
    <div className="landing-visual relative mx-auto h-[420px] w-full max-w-[520px]" aria-hidden="true">
      <div className="absolute left-1/2 top-1/2 size-[330px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-primary-200/70 bg-primary-50/70" />
      <span className="landing-orbit absolute left-1/2 top-1/2 size-[390px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-dashed border-primary-300/60" />

      <div className="landing-card-left absolute left-[9%] top-14 w-[43%] -rotate-[8deg] rounded-[1.35rem] border border-white bg-[#fffaf7] p-2.5 shadow-[0_22px_55px_rgba(91,50,36,0.16)]">
        <img
          src="/images/nigerian-man.jpg"
          alt=""
          className="h-[270px] w-full rounded-2xl object-cover object-[center_28%]"
        />
      </div>

      <div className="landing-card-right absolute right-[8%] top-20 w-[44%] rotate-[7deg] rounded-[1.35rem] border border-white bg-primary-500 p-2.5 shadow-[0_22px_55px_rgba(91,50,36,0.18)]">
        <img
          src="/images/nigerian-woman.jpg"
          alt=""
          className="h-[280px] w-full rounded-2xl object-cover object-[center_25%]"
        />
      </div>

      <span className="landing-badge absolute left-[2%] top-[58%] flex size-14 items-center justify-center rounded-full border-4 border-white bg-primary-500 text-white shadow-[0_12px_30px_rgba(255,90,60,0.28)]">
        <MessageCircle className="size-6 fill-current" />
      </span>
      <span className="landing-badge-delay absolute right-[1%] top-[68%] flex size-16 items-center justify-center rounded-full border-4 border-white bg-primary-400 text-white shadow-[0_12px_30px_rgba(255,90,60,0.24)]">
        <MapPin className="size-7 fill-current" />
      </span>
      <span className="landing-badge absolute left-[54%] top-0 flex size-14 items-center justify-center rounded-full border-4 border-white bg-[#6f83ff] text-white shadow-[0_12px_30px_rgba(111,131,255,0.25)]">
        <Heart className="size-6 fill-current" />
      </span>
      <span className="absolute bottom-1 right-[24%] flex items-center gap-2 rounded-full border border-primary-100 bg-white px-4 py-2 text-xs font-bold text-ink-700 shadow-soft">
        <ShieldCheck className="size-4 text-success" />
        Privacy-conscious
      </span>
    </div>
  )
}

function MobileAvatarCluster() {
  return (
    <div className="mx-auto h-48 w-full max-w-[330px] sm:h-56 sm:max-w-[380px]" aria-hidden="true">
      <div className="grid h-full grid-cols-2 gap-[3px] overflow-hidden rounded-[1.6rem] border-4 border-white bg-white shadow-[0_16px_40px_rgba(91,50,36,0.16)] sm:rounded-[1.9rem] sm:border-[5px]">
        <div className="relative min-w-0 overflow-hidden">
          <img src="/images/nigerian-man.jpg" alt="" className="size-full object-cover object-[center_27%]" />
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-ink-900/75 to-transparent px-2 pb-2.5 pt-8 text-left text-[10px] font-bold text-white sm:px-3 sm:pb-3 sm:text-xs">
            Meet someone new
          </div>
        </div>
        <div className="relative min-w-0 overflow-hidden">
          <img src="/images/nigerian-woman.jpg" alt="" className="size-full object-cover object-[center_25%]" />
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-ink-900/75 to-transparent px-2 pb-2.5 pt-8 text-left text-[10px] font-bold text-white sm:px-3 sm:pb-3 sm:text-xs">
            Connect nearby
          </div>
        </div>
      </div>
    </div>
  )
}

export function LandingPage() {
  const [holidayPopupOpen, setHolidayPopupOpen] = useState(shouldShowHolidayPopup)
  const now = new Date()
  const holidayYear = now.getMonth() === 11 ? now.getFullYear() + 1 : now.getFullYear()

  function closeHolidayPopup() {
    setHolidayPopupOpen(false)
    try {
      sessionStorage.setItem(HOLIDAY_POPUP_SESSION_KEY, 'true')
    } catch {
      // The popup still closes when browser storage is unavailable.
    }
  }

  return (
    <>
      <Dialog
        open={holidayPopupOpen}
        onClose={closeHolidayPopup}
        title="Season's greetings!"
        description="Merry Christmas and Happy New Year from Flingra."
        className="max-w-lg"
      >
        <div className="relative overflow-hidden rounded-3xl border border-primary-100 bg-gradient-to-br from-primary-50 via-white to-amber-50 p-6 text-center">
          <span className="absolute -left-8 -top-8 size-24 rounded-full bg-primary-200/35 blur-2xl" aria-hidden="true" />
          <span className="absolute -bottom-10 -right-8 size-28 rounded-full bg-amber-200/45 blur-2xl" aria-hidden="true" />
          <div className="relative">
            <div className="mx-auto flex size-16 items-center justify-center rounded-full bg-white text-primary-500 shadow-soft">
              <Gift className="size-8" aria-hidden="true" />
            </div>
            <div className="mt-4 flex items-center justify-center gap-2 text-primary-500" aria-hidden="true">
              <Sparkles className="size-5" />
              <PartyPopper className="size-6" />
              <Sparkles className="size-5" />
            </div>
            <h3 className="mt-4 text-2xl font-extrabold tracking-tight text-ink-900">
              Merry Christmas & Happy New Year {holidayYear}!
            </h3>
            <p className="mx-auto mt-3 max-w-sm text-sm leading-relaxed text-ink-600">
              May this season bring you joy, meaningful connections, and a bright new year filled with
              beautiful moments.
            </p>
            <p className="mt-4 text-xs font-semibold text-primary-700">With love, the Flingra team</p>
          </div>
        </div>
        <Button type="button" className="mt-5 w-full" onClick={closeHolidayPopup}>
          Continue to Flingra
        </Button>
      </Dialog>

      <section className="relative flex h-full items-center justify-center overflow-hidden bg-[#fffaf7] px-5 text-ink-900 sm:px-8 lg:px-12">
      <span
        className="pointer-events-none absolute -left-32 top-[-18%] size-96 rounded-full bg-primary-200/45 blur-3xl"
        aria-hidden="true"
      />
      <span
        className="pointer-events-none absolute -bottom-36 right-[-12%] size-[28rem] rounded-full bg-[#ffd9c9]/55 blur-3xl"
        aria-hidden="true"
      />
      <span
        className="landing-grid pointer-events-none absolute inset-0 opacity-[0.36]"
        style={{
          backgroundImage:
            'radial-gradient(circle, rgba(255,90,60,0.18) 1px, transparent 1px)',
          backgroundSize: '28px 28px',
        }}
        aria-hidden="true"
      />

      <div className="relative mx-auto grid h-full w-full max-w-6xl items-center py-5 text-center lg:grid-cols-[0.88fr_1.12fr] lg:py-8 lg:text-left">
        <div className="flex h-full min-h-0 flex-col items-center lg:h-auto lg:items-start">
          <Link to="/" aria-label="Flingra home" className="landing-page-enter shrink-0">
            <Logo className="text-ink-900" />
          </Link>

          <div className="flex min-h-0 flex-1 flex-col items-center justify-center lg:block lg:flex-none lg:mt-12">
            <div className="lg:hidden">
              <MobileAvatarCluster />
            </div>
            <h1 className="landing-page-enter mt-4 max-w-md text-[1.75rem] font-extrabold leading-[1.08] tracking-[-0.035em] text-ink-900 sm:mt-5 sm:text-4xl lg:mt-0 lg:max-w-xl lg:text-6xl xl:text-[4.25rem]">
              Create, find and join your circle now!
            </h1>
            <p className="landing-page-enter mx-auto mt-3 max-w-sm text-xs leading-relaxed text-ink-600 sm:mt-4 sm:max-w-md sm:text-sm lg:mx-0 lg:mt-5 lg:max-w-lg lg:text-base">
              Flingra helps adults in Nigeria discover people nearby, with privacy-conscious location and
              safety tools built in from the start.
            </p>
            <div className="landing-page-enter mt-5 w-full max-w-sm sm:mt-6 lg:mt-8 lg:max-w-md">
          <Link
            to="/signup"
            className={cn(
              buttonVariants({ variant: 'primary', size: 'lg' }),
              'group h-14 w-full bg-primary-500 px-3 text-white shadow-[0_14px_35px_rgba(255,90,60,0.22)] hover:-translate-y-0.5 hover:bg-primary-600',
            )}
          >
            <span className="flex size-9 items-center justify-center rounded-full bg-white/20 text-white">
              <Heart className="size-4 fill-current" />
            </span>
            <span className="flex-1">Get started</span>
                <ChevronRight className="mr-1 size-5 transition-transform group-hover:translate-x-1" />
          </Link>
            
            </div>
          </div>
        </div>

        <div className="hidden lg:block">
          <AvatarCluster />
        </div>
      </div>
      </section>
    </>
  )
}
