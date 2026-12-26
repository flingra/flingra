import { Link } from 'react-router-dom'
import { ChevronRight, Heart, MapPin, MessageCircle, ShieldCheck } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import { Logo } from '@/components/logo'
import { cn } from '@/lib/utils'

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
    <div className="relative mx-auto h-52 w-full max-w-[310px] sm:h-64 sm:max-w-[370px]" aria-hidden="true">
      <span className="absolute inset-x-[12%] bottom-3 top-7 rounded-[2rem] bg-gradient-to-br from-primary-100 via-[#fff1e9] to-[#ffe0d2] sm:inset-x-[10%] sm:bottom-1 sm:top-8" />
      <div className="absolute left-[5%] top-3 w-[46%] overflow-hidden rounded-[1.25rem] border-[5px] border-white bg-white shadow-[0_18px_45px_rgba(91,50,36,0.18)] sm:left-[6%] sm:top-5 sm:rounded-[1.6rem] sm:border-[6px]">
        <img src="/images/nigerian-man.jpg" alt="" className="h-36 w-full object-cover object-[center_28%] sm:h-44" />
        <div className="flex h-8 items-center gap-1.5 px-2 text-[10px] font-bold text-ink-700 sm:h-9 sm:px-3 sm:text-xs">
          <span className="size-1.5 rounded-full bg-success" />
          Meet someone new
        </div>
      </div>
      <div className="absolute right-[5%] top-9 z-10 w-[46%] overflow-hidden rounded-[1.25rem] border-[5px] border-white bg-white shadow-[0_18px_45px_rgba(91,50,36,0.2)] sm:right-[6%] sm:top-11 sm:rounded-[1.6rem] sm:border-[6px]">
        <img src="/images/nigerian-woman.jpg" alt="" className="h-40 w-full object-cover object-[center_25%] sm:h-48" />
        <div className="flex h-8 items-center gap-1.5 px-2 text-[10px] font-bold text-ink-700 sm:h-9 sm:px-3 sm:text-xs">
          <span className="size-1.5 rounded-full bg-primary-500" />
          Connect nearby
        </div>
      </div>
    </div>
  )
}

export function LandingPage() {
  return (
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
            <h1 className="landing-page-enter max-w-md text-[1.75rem] font-extrabold leading-[1.08] tracking-[-0.035em] text-ink-900 sm:text-4xl lg:max-w-xl lg:text-6xl xl:text-[4.25rem]">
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
  )
}
