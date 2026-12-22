/** Audit v6 D1: /docs showed no endpoints in the packaged app, and loaded an unpinned Swagger UI on the API's origin. */
import { describe, expect, mock, test } from 'bun:test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const userData = mkdtempSync(join(tmpdir(), 'vault-api-docs-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData } }))
mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
const { getSwagger, getSwaggerUiHtml, SWAGGER_UI_CSS, SWAGGER_UI_JS, SWAGGER_UI_VERSION } = await import('../src/bun/rest-api')

const src = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8')

/** The route conditions in rest-api.ts: each `if (...)` that tests `path`, with its exact paths, its path prefixes
 *  (`path.startsWith('/x/')`) and its methods.
 *  Only rest-api.ts is read: a route served elsewhere (e.g. rest-pioneer.ts) needs its `path === '...'` check here, or
 *  this test fails for it, which is the safe direction.
 *  A condition with no method check is not a handler (sub-branches of the signing flow, prefix gates), except for the
 *  routes listed below, which branch on the method inside. */
const METHODLESS_ROUTES = { exact: ['/mcp', '/bex-bridge', '/auth/pair', '/api/v1/passwords'], prefixes: ['/oauth/'] }
type Handler = { exact: string[]; prefixes: string[]; methods: string[] | null }
function restHandlers(source: string): Handler[] {
  const handlers: Handler[] = []
  for (let at = source.indexOf('if ('); at !== -1; at = source.indexOf('if (', at + 4)) {
    let depth = 0, end = at + 3
    for (; end < source.length; end++) {
      if (source[end] === '(') depth++
      else if (source[end] === ')' && --depth === 0) break
    }
    const condition = source.slice(at + 3, end + 1)
    const exact = [...condition.matchAll(/\bpath\s*===\s*'([^']+)'/g)].map(m => m[1])
    const prefixes = [...condition.matchAll(/\bpath\.startsWith\('([^']+)'\)/g)].map(m => m[1])
    if (!exact.length && !prefixes.length) continue
    const methods = [...condition.matchAll(/\bmethod\s*===\s*'([A-Z]+)'/g)].map(m => m[1])
    if (methods.length) { handlers.push({ exact, prefixes, methods }); continue }
    const allowed = exact.every(path => METHODLESS_ROUTES.exact.includes(path)) && prefixes.every(prefix => METHODLESS_ROUTES.prefixes.includes(prefix))
    if (allowed) handlers.push({ exact, prefixes, methods: null })
  }
  return handlers
}
/** "METHOD /path" for each documented operation no handler answers. Only a path with a {parameter} may be served by
 *  a prefix handler; any other path needs an exact one. */
function undocumentedHandlerless(paths: Record<string, Record<string, unknown>>, handlers: Handler[]): string[] {
  const verbs = new Set(['get', 'post', 'put', 'patch', 'delete'])
  const missing: string[] = []
  for (const [path, operations] of Object.entries(paths)) {
    const sample = path.replace(/\{[^}]+\}/g, 'x')
    for (const verb of Object.keys(operations).filter(key => verbs.has(key))) {
      const method = verb.toUpperCase()
      const served = handlers.some(h => (h.methods === null || h.methods.includes(method))
        && (h.exact.includes(path) || (path.includes('{') && h.prefixes.some(prefix => sample.startsWith(prefix)))))
      if (!served) missing.push(`${method} ${path}`)
    }
  }
  return missing
}

describe('/spec/swagger.json', () => {
  test('serves the real spec, not a "not found" placeholder', () => {
    const served = JSON.parse(getSwagger())
    expect(served.error).toBeUndefined()
    expect(served).toEqual(JSON.parse(src('src/bun/swagger.json')))
    expect(Object.keys(served.paths).length).toBeGreaterThan(50)
    expect(served.paths['/api/v2/tx/build']).toBeDefined()
  })
  test('every documented operation has a handler for its path and method (Audit v9 V9-16)', () => {
    const handlers = restHandlers(src('src/bun/rest-api.ts'))
    expect(handlers.length).toBeGreaterThan(80) // the extraction still finds the routes
    expect(undocumentedHandlerless(JSON.parse(getSwagger()).paths, handlers)).toEqual([])
  })
  test('the route check catches a missing route, a wrong method, a method-less sub-branch and a prefix-only path', () => {
    const handlers = restHandlers(src('src/bun/rest-api.ts'))
    expect(undocumentedHandlerless({
      '/api/shutdown': { post: {} },                      // no handler at all
      '/api/pioneer/url': { get: {}, post: {} },          // the server only answers POST
      '/api/portfolio/{deviceId}': { get: {}, delete: {} }, // prefix route, GET only
      '/eth/sign': { get: {}, post: {} },                 // signing sub-branches test the path without a method
      '/api/portfolio/all': { get: {} },                  // no {param}: a prefix handler does not count
      '/mcp': { post: {} },                               // listed: branches on the method inside
    }, handlers)).toEqual(['POST /api/shutdown', 'GET /api/pioneer/url', 'DELETE /api/portfolio/{deviceId}', 'GET /eth/sign', 'GET /api/portfolio/all'])
  })
  test('the spec survives bundling: the built module still serves it once its source folder is gone', async () => {
    // The packaged backend is one bundled index.js. Bun bakes the build machine's source folder into __dirname, so a
    // runtime read of swagger.json works where the app was built and fails on every user's machine. Reproduce that:
    // build from a copy of the source, delete the copy, then load the build.
    const root = mkdtempSync(join(tmpdir(), 'vault-api-docs-bundle-'))
    const source = join(root, 'src')
    try {
      mkdirSync(source)
      for (const file of ['api-docs-spec.ts', 'swagger.json']) copyFileSync(join(import.meta.dir, '../src/bun', file), join(source, file))
      const built = await Bun.build({ entrypoints: [join(source, 'api-docs-spec.ts')], target: 'bun', outdir: join(root, 'out') })
      expect(built.success).toBe(true)
      rmSync(source, { recursive: true, force: true })
      const bundled = await import(join(root, 'out', 'api-docs-spec.js'))
      expect(JSON.parse(bundled.swaggerJson())).toEqual(JSON.parse(src('src/bun/swagger.json')))
    } finally { rmSync(root, { recursive: true, force: true }) }
    // And /spec/swagger.json is served from that module, not from a file read at runtime.
    const code = src('src/bun/rest-api.ts')
    expect(code).toContain("import { swaggerJson } from './api-docs-spec'")
    expect(code).not.toMatch(/swagger\.json['"]\s*\)|readFileSync\([^)]*swagger|Bun\.file\([^)]*swagger/)
  })
})

describe('/docs', () => {
  const html = getSwaggerUiHtml()
  const external = [...html.matchAll(/<(script|link)\b[^>]*\b(?:src|href)="(https?:\/\/[^"]+)"[^>]*>/g)]

  test('loads Swagger UI at an exact version with Subresource Integrity', () => {
    expect(SWAGGER_UI_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
    expect(external.map(match => match[2]).sort()).toEqual([SWAGGER_UI_CSS.href, SWAGGER_UI_JS.src].sort())
    for (const [tag] of external) {
      expect(tag).toMatch(/\bintegrity="sha384-[A-Za-z0-9+/]{64}"/)
      expect(tag).toContain('crossorigin="anonymous"')
      expect(tag).toContain(`swagger-ui-dist@${SWAGGER_UI_VERSION}/`)
    }
    expect(html).toContain(`integrity="${SWAGGER_UI_CSS.integrity}"`)
    expect(html).toContain(`integrity="${SWAGGER_UI_JS.integrity}"`)
    // A floating major tag (the old @5/) could serve any future file.
    expect(html).not.toMatch(/swagger-ui-dist@\d+\//)
  })

  test('still points Swagger UI at the served spec, and says so when Swagger UI cannot load', () => {
    expect(html).toContain("url:'/spec/swagger.json'")
    expect(html).toContain("if(typeof SwaggerUIBundle==='undefined'){")
    expect(html).toContain(`The API explorer could not load (Swagger UI ${SWAGGER_UI_VERSION} from unpkg.com)`)
    // swagger-ui-bundle.js has no standalone preset; the page never loaded that file.
    expect(html).not.toContain('SwaggerUIStandalonePreset')
  })
})
