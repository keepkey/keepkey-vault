export const SUPPORT_DIALOG_EVENT = 'keepkey-open-support'
// Window-capture shortcuts run before the dialog's bubbling event boundary.
export function inSupportDialog(event: KeyboardEvent): boolean {
  return !!(event.target as Element | null)?.closest?.('.kk-support-dialog[open]')
}
export function openSupportDialog(event?: { currentTarget: EventTarget | null }) {
  const source = event?.currentTarget ?? window
  source.dispatchEvent(new Event(SUPPORT_DIALOG_EVENT, { bubbles: true }))
}
