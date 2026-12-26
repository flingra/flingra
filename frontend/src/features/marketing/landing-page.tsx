import { Link } from 'react-router-dom'
import { ChevronRight, Heart, MapPin, MessageCircle } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import { cn, hashSeed } from '@/lib/utils'

function avatar(seed: string) {
  return `https://i.pravatar.cc/200?img=${hashSeed(seed, 70) + 1}`
}

function AvatarCluster() {
  return (
    <div className="relative mx-auto h-44 w-full max-w-[280px] sm:h-52 sm:max-w-[320px]" aria-hidden="true">
      <div className="absolute left-1/2 top-1/2 h-36 w-36 -translate-x-1/2 -translate-y-1/2 rounded-full border border-primary-400/20 bg-primary-500/10 shadow-[0_0_70px_rgba(255,90,60,0.18)] sm:h-44 sm:w-44" />
      <span className="absolute left-1/2 top-1/2 h-28 w-28 -translate-x-1/2 -translate-y-1/2 rounded-full border border-dashed border-primary-300/25 sm:h-36 sm:w-36" />

      <div className="absolute left-[13%] top-3 w-[43%] -rotate-[8deg] rounded-[1.25rem] border border-white/15 bg-[#f7eee8] p-1.5 shadow-[0_18px_45px_rgba(0,0,0,0.42)] sm:left-[10%]">
        <img
          src={avatar('Tunde-hero')}
          alt=""
          className="h-28 w-full rounded-[0.9rem] object-cover sm:h-32"
        />
      </div>

      <div className="absolute right-[10%] top-8 w-[47%] rotate-[7deg] rounded-[1.25rem] border border-white/15 bg-primary-500 p-1.5 shadow-[0_18px_45px_rgba(0,0,0,0.48)] sm:right-[7%]">
        <img
          src={avatar('Amaka-hero')}
          alt=""
          className="h-32 w-full rounded-[0.9rem] object-cover sm:h-36"
        />
      </div>

      <span className="absolute left-[5%] top-[58%] flex size-9 items-center justify-center rounded-full border-2 border-[#27110f] bg-primary-500 text-white shadow-lg sm:size-11">
        <MessageCircle className="size-4 fill-current sm:size-5" />
      </span>
      <span className="absolute right-[2%] top-[68%] flex size-10 items-center justify-center rounded-full border-2 border-[#27110f] bg-primary-400 text-white shadow-lg sm:size-12">
        <MapPin className="size-5 fill-current sm:size-6" />
      </span>
      <span className="absolute left-[57%] top-1 flex size-8 items-center justify-center rounded-full border-2 border-[#27110f] bg-[#5c78ff] text-white shadow-lg sm:size-10">
        <Heart className="size-4 fill-current sm:size-5" />
      </span>
    </div>
  )
}

export function LandingPage() {
  return (
    <section className="relative flex h-full flex-col items-center justify-center overflow-x-hidden overflow-y-auto bg-[#17100e] px-4 py-5 text-center text-white sm:px-6">
      <span
        className="pointer-events-none absolute -left-24 top-[-8%] size-80 rounded-full bg-primary-600/35 blur-3xl"
        aria-hidden="true"
      />
      <span
        className="pointer-events-none absolute -bottom-28 -right-20 size-96 rounded-full bg-primary-700/25 blur-3xl"
        aria-hidden="true"
      />
      <span
        className="pointer-events-none absolute inset-0 opacity-30"
        style={{
          backgroundImage:
            'radial-gradient(circle at 50% 20%, rgba(255,255,255,0.08) 0, transparent 24%), radial-gradient(circle at 20% 70%, rgba(255,90,60,0.12) 0, transparent 22%)',
        }}
        aria-hidden="true"
      />

      <div className="relative mx-auto flex w-full max-w-sm flex-col items-center">
        <AvatarCluster />
        <h1 className="mt-1 text-[1.7rem] font-extrabold leading-[1.05] tracking-tight text-[#ff8a73] sm:text-3xl">
          Create, find and join your circle now!
        </h1>
        <p className="mx-auto mt-3 max-w-xs text-xs leading-relaxed text-white/60 sm:mt-4 sm:text-sm">
          Flingra helps adults in Nigeria discover people nearby, with privacy-conscious location and
          safety tools built in from the start.
        </p>
        <div className="mt-5 w-full sm:mt-7">
          <Link
            to="/signup"
            className={cn(
              buttonVariants({ variant: 'primary', size: 'lg' }),
              'group h-14 w-full border border-primary-400/20 bg-primary-500 px-3 text-white shadow-[0_14px_35px_rgba(255,90,60,0.22)] hover:bg-primary-600',
            )}
          >
            <span className="flex size-9 items-center justify-center rounded-full bg-[#ffb09f] text-[#7a2212]">
              <Heart className="size-4 fill-current" />
            </span>
            <span className="flex-1">Get started</span>
            <ChevronRight className="mr-1 size-5 transition-transform group-hover:translate-x-1" />
          </Link>
        </div>
        <Link to="/login" className="mt-3 inline-block text-sm font-semibold text-white/70 hover:text-white hover:underline">
          Sign in
        </Link>
      </div>
    </section>
  )
}
