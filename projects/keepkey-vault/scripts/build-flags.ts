// Build hosts only. No runtime environment variable can enable XMR in a release.
export const includeMonero = process.env.KEEPKEY_BUILD_TARGET === 'dev'
export const buildDefines = (serve = false) => ({
  __KEEPKEY_MONERO_DEV__: JSON.stringify(serve || includeMonero),
})
