import { Link } from 'react-router-dom'
import { ChevronRight, Heart } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import { Logo } from '@/components/logo'
import { cn } from '@/lib/utils'

function AvatarCluster() {
  return (
    <div className="relative mx-auto h-52 w-full max-w-[310px] sm:h-64 sm:max-w-[370px] lg:h-[420px] lg:max-w-[520px]" aria-hidden="true">
      <span className="absolute inset-x-[12%] bottom-3 top-7 rounded-[2rem] bg-gradient-to-br from-primary-100 via-[#fff1e9] to-[#ffe0d2] sm:inset-x-[10%] sm:bottom-1 sm:top-8 lg:inset-x-[8%] lg:rounded-[3rem]" />

      <div className="landing-card-left absolute left-[5%] top-3 z-10 w-[46%] overflow-hidden rounded-[1.25rem] border-[5px] border-white bg-white shadow-[0_18px_45px_rgba(91,50,36,0.18)] sm:left-[6%] sm:top-5 sm:rounded-[1.6rem] sm:border-[6px] lg:left-[7%] lg:top-10 lg:w-[44%] lg:rounded-[2rem]">
        <img
          src="/images/nigerian-man.jpg"
          alt=""
          className="h-36 w-full object-cover object-[center_28%] sm:h-44 lg:h-[270px]"
        />
        <div className="flex h-8 items-center gap-1.5 px-2 text-[10px] font-bold text-ink-700 sm:h-9 sm:px-3 sm:text-xs">
          <span className="size-1.5 rounded-full bg-success" />
          Meet someone new
        </div>
      </div>

      <div className="landing-card-right absolute right-[5%] top-9 z-20 w-[46%] overflow-hidden rounded-[1.25rem] border-[5px] border-white bg-white shadow-[0_18px_45px_rgba(91,50,36,0.2)] sm:right-[6%] sm:top-11 sm:rounded-[1.6rem] sm:border-[6px] lg:right-[7%] lg:top-16 lg:w-[44%] lg:rounded-[2rem]">
        <img
          src="/images/nigerian-woman.jpg"
          alt=""
          className="h-40 w-full object-cover object-[center_25%] sm:h-48 lg:h-[280px]"
        />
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
