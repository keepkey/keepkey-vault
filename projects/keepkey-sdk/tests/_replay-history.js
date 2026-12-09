/**
 * Replay real signing requests from Vault history on the EMULATOR and keep what
 * Desktop and the device showed. Then judge it: node tests/_judge.js <out dir>.
 *
 * History is private: both paths live outside the repo.
 *   KEEPKEY_HISTORY=requests.json KEEPKEY_HISTORY_OUT=<dir> node tests/_replay-history.js
 *
 * Needs Desktop on a throwaway flash with KEEPKEY_TEST_EMULATOR_CONTROL=1.
 * The signer is the throwaway wallet and the nonce is the sentinel, so nothing
 * signed here can be mined. Nothing is broadcast.
 */
const fs = require('fs')
const path = require('path')
const { getSdk, ETH_PATH, SENTINEL_NONCE } = require('./_helpers')
const { takeTape } = require('./_review')

async function main() {
  const { KEEPKEY_HISTORY: input, KEEPKEY_HISTORY_OUT: out } = process.env
  if (!input || !out) throw new Error('set KEEPKEY_HISTORY and KEEPKEY_HISTORY_OUT')
  const history = JSON.parse(fs.readFileSync(input, 'utf8'))
  const sdk = await getSdk()
  await takeTape(false) // fails unless this is an emulator with test control on
  const f = await sdk.system.info.getFeatures()
  const device = { firmware: `${f.major_version}.${f.minor_version}.${f.patch_version}`, revision: f.revision, capabilities: f.capabilities, policies: f.policies }
  console.log(`emulator ${device.firmware} revision ${device.revision} capabilities ${device.capabilities}`)
  // The emulator reports no git revision, so the library under test is pinned by
  // hash: KEEPKEY_EXPECT_LIBRARY_SHA256 is checked against the file Desktop loaded.
  const lib = process.env.KEEPKEY_EMULATOR_LIB
  if (lib) {
    device.librarySha256 = require('crypto').createHash('sha256').update(fs.readFileSync(lib)).digest('hex')
    console.log(`library ${lib} sha256 ${device.librarySha256}`)
    const want = process.env.KEEPKEY_EXPECT_LIBRARY_SHA256
    if (want && device.librarySha256 !== want) throw new Error(`library sha256 ${device.librarySha256} is not ${want}`)
  }
  if ((f.policies || []).some((p) => p.policy_name === 'AdvancedMode' && p.enabled)) throw new Error('AdvancedMode is on; real users have it off')
  const { address } = await sdk.address.ethGetAddress({ address_n: ETH_PATH })
  fs.mkdirSync(out, { recursive: true })
  for (const [i, r] of history.entries()) {
    const typed = r.route === '/eth/sign-typed-data'
    if (!typed && r.route !== '/eth/sign-transaction') { console.log(`${i} SKIPPED route ${r.route}`); continue }
    const request = typed
      ? { ...r.body, address, addressNList: ETH_PATH }
      : { ...r.body, from: address, addressNList: ETH_PATH, nonce: SENTINEL_NONCE }
    await takeTape(true)
    let outcome = 'signed'
    try { await (typed ? sdk.eth.ethSignTypedData(request) : sdk.eth.ethSignTransaction(request)) } catch (e) { outcome = `refused: ${e.message}` }
    const tape = await takeTape(false)
    const id = String(i).padStart(3, '0')
    fs.writeFileSync(path.join(out, `case-${id}.json`), JSON.stringify({ id, route: r.route, app: r.app, device, outcome, request, tape }, null, 2))
    console.log(`${id} ${outcome.slice(0, 100)}  screens ${tape.filter((e) => e.screen).length}`)
  }
}

main().catch((e) => { console.error(e.message); process.exit(1) })
