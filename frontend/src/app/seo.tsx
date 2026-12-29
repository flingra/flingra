import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

type SeoConfig = {
  title: string
  description: string
  index?: boolean
  faq?: boolean
}

const SITE_URL = (import.meta.env.VITE_SITE_URL || 'https://flingra.com').replace(/\/$/, '')

const SEO_BY_PATH: Record<string, SeoConfig> = {
  '/': {
    title: 'Flingra — Meet, Connect and Create Your Circle',
    description:
      'Meet compatible people nearby in Nigeria with Flingra. Create your circle, chat safely, plan meetups and share live moments.',
  },
  '/signup': {
    title: 'Join Flingra — Create Your Account',
    description:
      'Create a Flingra account to discover people nearby, build your circle and connect with adults in Nigeria.',
  },
  '/login': {
    title: 'Sign in to Flingra',
    description: 'Sign in to Flingra to continue connecting, chatting and planning meetups.',
    index: false,
  },
  '/terms': {
    title: 'Terms of Use | Flingra',
    description: 'Read the Flingra terms of use for account eligibility, responsible use and platform rules.',
  },
  '/privacy': {
    title: 'Privacy Notice | Flingra',
    description: 'Learn how Flingra collects, protects and gives members control over their account information.',
  },
  '/safety': {
    title: 'Online Dating and Meetup Safety | Flingra',
    description:
      'Practical Flingra safety guidance for protecting your privacy, spotting red flags and meeting people securely.',
  },
  '/help': {
    title: 'Flingra Help Centre and FAQs',
    description:
      'Find answers about Flingra accounts, profile privacy, reporting, safety, payments and support.',
    faq: true,
  },
  '/password/forgot': {
    title: 'Forgot your Flingra password?',
    description: 'Reset access to your Flingra account.',
    index: false,
  },
  '/password/reset': {
    title: 'Reset your Flingra password',
    description: 'Choose a new password for your Flingra account.',
    index: false,
  },
}

const FAQ_ENTITIES = [
  {
    '@type': 'Question',
    name: 'How do I delete my Flingra account?',
    acceptedAnswer: {
      '@type': 'Answer',
      text:
        'Open Settings, choose Privacy, and select Delete account. Flingra will explain what happens to your data before you confirm.',
    },
  },
  {
    '@type': 'Question',
    name: 'Can other members see my exact location?',
    acceptedAnswer: {
      '@type': 'Answer',
      text:
        'No. Flingra only shows an approximate area or distance to other members and never publishes exact coordinates.',
    },
  },
  {
    '@type': 'Question',
    name: 'Who can see my phone number on Flingra?',
    acceptedAnswer: {
      '@type': 'Answer',
      text:
        'No other member can see your phone number. Communication with Flingra members happens inside the app.',
    },
  },
]

function setMeta(attribute: 'name' | 'property', value: string, content: string) {
  let element = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${value}"]`)
  if (!element) {
    element = document.createElement('meta')
    element.setAttribute(attribute, value)
    document.head.appendChild(element)
  }
  element.setAttribute('content', content)
}

export function RouteSeo() {
  const { pathname } = useLocation()

  useEffect(() => {
    const config = SEO_BY_PATH[pathname] ?? {
      title: pathname.startsWith('/profiles/') ? 'Flingra Profile' : 'Flingra',
      description: 'Discover connections and plan meetups safely on Flingra.',
      index: false,
    }
    const canonicalUrl = `${SITE_URL}${pathname === '/' ? '/' : pathname}`
    const index = config.index !== false

    document.title = config.title

    setMeta('name', 'description', config.description)
    setMeta(
      'name',
      'robots',
      index
        ? 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1'
        : 'noindex, follow',
    )
    setMeta('property', 'og:title', config.title)
    setMeta('property', 'og:description', config.description)
    setMeta('property', 'og:url', canonicalUrl)
    setMeta('name', 'twitter:title', config.title)
    setMeta('name', 'twitter:description', config.description)

    let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')
    if (!canonical) {
      canonical = document.createElement('link')
      canonical.setAttribute('rel', 'canonical')
      document.head.appendChild(canonical)
    }
    canonical.setAttribute('href', canonicalUrl)

    const existing = document.getElementById('route-seo-jsonld')
    if (existing) existing.remove()

    if (config.faq) {
      const script = document.createElement('script')
      script.id = 'route-seo-jsonld'
      script.type = 'application/ld+json'
      script.textContent = JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: FAQ_ENTITIES,
      })
      document.head.appendChild(script)
    }
  }, [pathname])

  return null
}
