import { useEffect, useState } from 'react'
import { resolveMediaUrl } from '@/lib/api/client'
import { cn } from '@/lib/utils'

interface AvatarProps {
  src?: string
  name: string
  size?: 'sm' | 'md' | 'lg' | 'xl'
  className?: string
}

const AVATAR_BACKGROUNDS = ['#FDE2D5', '#DDE8FF', '#DDF4E7', '#F4DDFC', '#FFF1C7']
const AVATAR_SHIRTS = ['#FF6B4A', '#4F67D8', '#2F9C70', '#A654D8', '#D48632']
const AVATAR_SKINS = ['#F6C9A8', '#D99A67', '#A8613C', '#6E3F28', '#432719']
const AVATAR_HAIR = ['#241714', '#2E211C', '#4A2C20', '#17191F']

const sizeClasses = {
  sm: 'size-8 text-xs',
  md: 'size-11 text-sm',
  lg: 'size-16 text-lg',
  xl: 'size-24 text-2xl',
}

function avatarStyle(name: string) {
  let hash = 0
  for (const character of name) hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  return {
    background: AVATAR_BACKGROUNDS[hash % AVATAR_BACKGROUNDS.length],
    shirt: AVATAR_SHIRTS[(hash >>> 3) % AVATAR_SHIRTS.length],
    skin: AVATAR_SKINS[(hash >>> 6) % AVATAR_SKINS.length],
    hair: AVATAR_HAIR[(hash >>> 9) % AVATAR_HAIR.length],
    hairStyle: (hash >>> 12) % 3,
  }
}

function AvatarIllustration({ name }: { name: string }) {
  const style = avatarStyle(name)
  const hairPath =
    style.hairStyle === 0
      ? 'M14 22C14 13 18 9 23 9c6 0 9 5 9 13-2-2-4-3-7-4-4 1-7 3-11 4Z'
      : style.hairStyle === 1
        ? 'M14 21C14 13 18 9 23 9c7 0 10 5 10 14-3-4-6-5-10-6-4 1-6 3-9 4Z'
        : 'M14 22C14 14 18 10 23 10c6 0 9 4 9 12-3-2-5-3-9-3-4 0-7 1-9 3Z'

  return (
    <svg viewBox="0 0 44 44" aria-hidden="true" className="size-full">
      <rect width="44" height="44" fill={style.background} />
      <path d="M7 44c1-9 7-13 15-13s14 4 15 13H7Z" fill={style.shirt} />
      <path d="M19 28h6v7h-6z" fill={style.skin} />
      <circle cx="22" cy="21" r="10" fill={style.skin} />
      <path d={hairPath} fill={style.hair} />
      <circle cx="18.5" cy="21.5" r="0.8" fill="#2A211F" />
      <circle cx="25.5" cy="21.5" r="0.8" fill="#2A211F" />
      <path d="M19.5 25c1.5 1.2 3.5 1.2 5 0" fill="none" stroke="#6F3B30" strokeLinecap="round" />
    </svg>
  )
}

export function Avatar({ src, name, size = 'md', className }: AvatarProps) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [src])
  const showImage = src && !failed

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary-100 font-semibold text-primary-700',
        sizeClasses[size],
        className,
      )}
    >
      {showImage ? (
        <img
          src={resolveMediaUrl(src)}
          alt=""
          className="size-full object-cover"
          onError={() => setFailed(true)}
        />
      ) : (
        <AvatarIllustration name={name} />
      )}
    </span>
  )
}
