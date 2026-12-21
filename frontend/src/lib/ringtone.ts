export function startRingingTone(): () => void {
  const AudioContextConstructor = window.AudioContext
  if (!AudioContextConstructor) return () => {}

  let context: AudioContext
  try {
    context = new AudioContextConstructor()
  } catch {
    return () => {}
  }

  let stopped = false
  let timer: number | undefined
  let waitingForGesture = false

  const playBurst = () => {
    if (stopped || context.state !== 'running') return
    const now = context.currentTime
    for (const frequency of [440, 480]) {
      const oscillator = context.createOscillator()
      const gain = context.createGain()
      oscillator.frequency.value = frequency
      gain.gain.setValueAtTime(0, now)
      gain.gain.linearRampToValueAtTime(0.08, now + 0.04)
      gain.gain.setValueAtTime(0.08, now + 0.9)
      gain.gain.linearRampToValueAtTime(0, now + 0.96)
      oscillator.connect(gain)
      gain.connect(context.destination)
      oscillator.start(now)
      oscillator.stop(now + 0.97)
    }
    timer = window.setTimeout(playBurst, 3000)
  }

  const resumeOnGesture = () => {
    waitingForGesture = false
    window.removeEventListener('pointerdown', resumeOnGesture)
    window.removeEventListener('keydown', resumeOnGesture)
    void context.resume().then(playBurst).catch(() => {})
  }

  if (context.state === 'running') {
    playBurst()
  } else {
    waitingForGesture = true
    window.addEventListener('pointerdown', resumeOnGesture, { once: true })
    window.addEventListener('keydown', resumeOnGesture, { once: true })
  }

  return () => {
    stopped = true
    if (timer !== undefined) window.clearTimeout(timer)
    if (waitingForGesture) {
      window.removeEventListener('pointerdown', resumeOnGesture)
      window.removeEventListener('keydown', resumeOnGesture)
    }
    void context.close().catch(() => {})
  }
}
