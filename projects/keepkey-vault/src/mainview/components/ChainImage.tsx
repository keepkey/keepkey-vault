import { useState, type ReactNode } from 'react'
import { Image, type ImageProps } from '@chakra-ui/react'

/** Chakra v3 removed Image.fallback. Keep the chain marker when an icon is unavailable. */
export function ChainImage({ src, fallback, alt = '', ...props }: ImageProps & { fallback: ReactNode }) {
  const [failedSrc, setFailedSrc] = useState<string>()
  if (!src || src === failedSrc) return <>{fallback}</>
  return <Image {...props} src={src} alt={alt} onError={() => setFailedSrc(src)} />
}
