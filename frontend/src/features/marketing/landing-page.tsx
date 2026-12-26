import { Link } from 'react-router-dom'
import { ChevronRight, Heart, MapPin, MessageCircle, ShieldCheck } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import { Logo } from '@/components/logo'
import { cn, hashSeed } from '@/lib/utils'

function avatar(seed: string) {
  return `https://i.pravatar.cc/200?img=${hashSeed(seed, 70) + 1}`
}

function AvatarCluster() {
  return (
    <div className="landing-visual relative mx-auto h-52 w-full max-w-[290px] sm:h-64 sm:max-w-[350px] lg:h-[420px] lg:max-w-[520px]" aria-hidden="true">
      <div className="absolute left-1/2 top-1/2 h-44 w-44 -translate-x-1/2 -translate-y-1/2 rounded-full border border-primary-200/70 bg-primary-50/70 sm:h-56 sm:w-56 lg:h-[330px] lg:w-[330px]" />
      <span className="landing-orbit absolute left-1/2 top-1/2 h-36 w-36 -translate-x-1/2 -translate-y-1/2 rounded-full border border-dashed border-primary-300/60 sm:h-48 sm:w-48 lg:h-[390px] lg:w-[390px]" />

      <div className="landing-card-left absolute left-[8%] top-5 w-[44%] -rotate-[8deg] rounded-[1.35rem] border border-white bg-[#fffaf7] p-2 shadow-[0_22px_55px_rgba(91,50,36,0.16)] sm:left-[7%] sm:top-7 sm:p-2.5 lg:left-[9%] lg:top-14 lg:w-[43%]">
        <img
          src={avatar('Tunde-hero')}
          alt=""
          className="h-36 w-full rounded-[0.95rem] object-cover sm:h-44 lg:h-[270px] lg:rounded-2xl"
        />
      </div>

      <div className="landing-card-right absolute right-[7%] top-10 w-[46%] rotate-[7deg] rounded-[1.35rem] border border-white bg-primary-500 p-2 shadow-[0_22px_55px_rgba(91,50,36,0.18)] sm:right-[6%] sm:top-12 sm:p-2.5 lg:right-[8%] lg:top-20 lg:w-[44%]">
        <img
          src={avatar('Amaka-hero')}
          alt=""
          className="h-40 w-full rounded-[0.95rem] object-cover sm:h-48 lg:h-[280px] lg:rounded-2xl"
        />
      </div>

      <span className="landing-badge absolute left-[1%] top-[58%] flex size-10 items-center justify-center rounded-full border-4 border-white bg-primary-500 text-white shadow-[0_12px_30px_rgba(255,90,60,0.28)] sm:size-12 lg:left-[2%] lg:size-14">
        <MessageCircle className="size-4 fill-current sm:size-5 lg:size-6" />
      </span>
      <span className="landing-badge-delay absolute right-[1%] top-[68%] flex size-11 items-center justify-center rounded-full border-4 border-white bg-primary-400 text-white shadow-[0_12px_30px_rgba(255,90,60,0.24)] sm:size-13 lg:right-[1%] lg:size-16">
        <MapPin className="size-5 fill-current sm:size-6 lg:size-7" />
      </span>
      <span className="landing-badge absolute left-[54%] top-0 flex size-9 items-center justify-center rounded-full border-4 border-white bg-[#6f83ff] text-white shadow-[0_12px_30px_rgba(111,131,255,0.25)] sm:size-11 lg:size-14">
        <Heart className="size-4 fill-current sm:size-5 lg:size-6" />
      </span>
      <span className="absolute bottom-1 right-[24%] hidden items-center gap-2 rounded-full border border-primary-100 bg-white px-4 py-2 text-xs font-bold text-ink-700 shadow-soft lg:flex">
        <ShieldCheck className="size-4 text-success" />
        Privacy-conscious
      </span>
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
              <AvatarCluster />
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
              <Link to="/login" className="mt-3 inline-block text-sm font-semibold text-ink-600 hover:text-primary-600 hover:underline">
                Sign in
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
