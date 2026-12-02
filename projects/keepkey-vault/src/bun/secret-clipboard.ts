export const SECRET_CLIPBOARD_MS = 45_000

interface Clipboard { write(text: string): void; read(): string; clear(): void }

/** A copied password leaves the clipboard after SECRET_CLIPBOARD_MS, on lock and
 * on quit. Anything the user copied since is left alone. */
export function secretClipboard(clipboard: Clipboard, ms = SECRET_CLIPBOARD_MS) {
  let secret: string | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const clear = () => {
    clearTimeout(timer); timer = undefined
    if (secret !== null && clipboard.read() === secret) clipboard.clear()
    secret = null
  }
  return {
    copy(text: string) {
      clear()
      clipboard.write(text)
      if (clipboard.read() !== text) throw new Error('Clipboard unavailable')
      secret = text
      timer = setTimeout(clear, ms)
      ;(timer as { unref?: () => void }).unref?.()
    },
    clear,
  }
}
