/** The picture a user gives a wallet: an upload or one of their NFTs. Kept small, on this computer only. */
import { useSyncExternalStore } from 'react'

const KEY = 'keepkey-vault-wallet-pictures', SIZE = 160
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024
export const WALLET_PICTURE_EVENT = 'keepkey-vault:wallet-picture'
/** Opens the picture dialog for a wallet from anywhere. */
export const openWalletPicture = (deviceId: string, label: string) => window.dispatchEvent(new CustomEvent(WALLET_PICTURE_EVENT, { detail: { deviceId, label } }))

/** Only pictures this file made are ever shown: a small bitmap, never a link or an SVG. */
const isPicture = (value: unknown): value is string => typeof value === 'string' && value.length < 400_000 && /^data:image\/(png|webp|jpeg);base64,[A-Za-z0-9+/=]+$/.test(value)
export function parsePictures(raw: string | null): Record<string, string> {
  try {
    const saved = JSON.parse(raw || '{}')
    return saved && typeof saved === 'object' ? Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, string] => isPicture(entry[1]))) : {}
  } catch { return {} }
}

let pictures = parsePictures(typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY))
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
const store = (next: Record<string, string>) => {
  localStorage.setItem(KEY, JSON.stringify(next)) // throws when full, before anything changes on screen
  pictures = next
  listeners.forEach(listener => listener())
}

export const setWalletPicture = (deviceId: string, picture: string | null) => {
  const { [deviceId]: _old, ...rest } = pictures
  store(picture ? { ...rest, [deviceId]: picture } : rest)
}
export const clearWalletPictures = () => store({})
export function useWalletPicture(deviceId?: string | null): string | undefined {
  return useSyncExternalStore(subscribe, () => (deviceId && Object.prototype.hasOwnProperty.call(pictures, deviceId) ? pictures[deviceId] : undefined), () => undefined)
}

/** The largest centred square, redrawn small. Redrawing also drops camera data such as the place a photo was taken. */
export async function makePicture(source: string): Promise<string> {
  const image = new Image()
  image.src = source
  await image.decode()
  // An SVG may have no size of its own.
  const width = image.naturalWidth || SIZE, height = image.naturalHeight || SIZE, side = Math.min(width, height)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIZE
  const context = canvas.getContext('2d')
  if (!context) throw new Error('No canvas')
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, (width - side) / 2, (height - side) / 2, side, side, 0, 0, SIZE, SIZE)
  const picture = canvas.toDataURL('image/webp', 0.88) // WebKit answers with PNG, which is fine
  if (!isPicture(picture)) throw new Error('Not a picture')
  return picture
}
