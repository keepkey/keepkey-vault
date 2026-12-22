/** An in-flight operation and its submitted receipt own their inputs. API
 * callers must close the receipt and open a new swap before editing again. */
export function blocksSwapUiCommand(phase: string | undefined, command: string): boolean {
  // X and Escape are local cancellation controls while the device is waiting.
  if (command === 'close') return phase === 'signing' || phase === 'approving'
  return ['approving', 'signing', 'broadcasting', 'submitted'].includes(phase || '')
    && ['open', 'set', 'requote', 'advance'].includes(command)
}
