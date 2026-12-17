/** Bun's fetch also exposes preconnect(). A fixture must never invoke the network. */
export function fetchStub(respond: () => Promise<Response>): typeof fetch {
  return Object.assign(respond, {
    preconnect() { throw new Error('Unexpected network preconnect in a fetch fixture') },
  })
}
