import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'

const repo = process.argv[2]
if (!repo || !path.isAbsolute(repo)) throw new Error('absolute repo root required')
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-hold-'))
const req = createRequire(path.join(repo, 'directus/extensions/directus-module-storefront-ops/package.json'))
const vitePkg = req.resolve('vite/package.json')
const viteDir = path.dirname(vitePkg)
const vuePkg = req.resolve('vue/package.json')
const vueDir = path.dirname(vuePkg)
const pluginPkg = req.resolve('@vitejs/plugin-vue/package.json')
const playwright = req('playwright')
const { createServer } = await import(path.join(viteDir, 'dist/node/index.js'))
const vuePlugin = (await import(path.join(path.dirname(pluginPkg), 'dist/index.js'))).default

const pickerFile = path.join(repo, 'directus/runtime-extensions/directus-interface-storefront-entity-picker/dist/index.js')
const tabFile = path.join(repo, 'directus/extensions/directus-module-storefront-ops/src/components/tabs/PromotionsTab.vue')
const vueEntry = path.join(vueDir, 'dist/vue.esm-bundler.js')
const stub = path.join(scratch, 'extensions-sdk-stub.js')
fs.writeFileSync(stub, `export const useApi = () => ({ request: async () => window.__fixtures })`)
const fixtures = [
  { id: 'FULL', code: 'FULL', status: 'ACTIVE', activeNow: true, maxRedemptions: 3, redemptionCount: 1, activeHoldCount: 2 },
  { id: 'OPEN', code: 'OPEN', status: 'ACTIVE', activeNow: true, maxRedemptions: 3, redemptionCount: 1, activeHoldCount: 1 },
  { id: 'LEGACY', code: 'LEGACY', status: 'ACTIVE', activeNow: true, maxRedemptions: 3, redemptionCount: 1 },
  { id: 'PAIDOUT', code: 'PAIDOUT', status: 'ACTIVE', activeNow: true, maxRedemptions: 3, redemptionCount: 3, activeHoldCount: 0 },
  { id: 'SNAKE', code: 'SNAKE', status: 'ACTIVE', activeNow: true, maxRedemptions: 3, redemptionCount: 1, active_hold_count: 2 },
  { id: 'UNLIMITED', code: 'UNLIMITED', status: 'ACTIVE', activeNow: true, maxRedemptions: null, redemptionCount: 2, activeHoldCount: 99 },
]
const html = `<!doctype html><div id="picker"></div><div id="ops"></div><script type="module" src="/main.js"></script>`
fs.writeFileSync(path.join(scratch, 'index.html'), html)
const main = `
import { createApp, h } from 'vue'
import pickerMod from '${pickerFile}'
import PromotionsTab from '${tabFile}'
window.__fixtures = ${JSON.stringify(fixtures)}
const picker = pickerMod.default ?? pickerMod
window.__picker = createApp({
  render() { return h(picker.component, {
    entity: 'promo_code', endpoint: '/fixture', labelField: 'code',
    onInput: v => window.__selected = v,
  }) },
})
window.__picker.component('v-icon', { render: () => h('span') })
window.__picker.mount('#picker')
window.__ops = createApp({
  render() { return h(PromotionsTab, {
    promotionState: { items: [], promoCodes: ${JSON.stringify(fixtures)}, mode: 'promoCode', selectedPromoCodeId: null },
    promoCodeForm: { status: 'ACTIVE' }, isTabLoading: () => false, closeActiveDetail: () => {},
  }) },
})
window.__ops.component('v-icon', { render: () => h('span') })
window.__ops.mount('#ops')
`
fs.writeFileSync(path.join(scratch, 'main.js'), main)

const server = await createServer({
  configFile: false, root: scratch, server: { host: '127.0.0.1', port: 0, strictPort: false, fs: { allow: [scratch, repo] } },
  resolve: {
    alias: {
      '@directus/extensions-sdk': stub,
      '@vitejs/plugin-vue': path.dirname(pluginPkg),
      'vue': vueEntry,
      'vue/': vueDir + '/',
    },
  },
  plugins: [vuePlugin({ template: { compilerOptions: { isCustomElement: (t) => t.startsWith('v-') } } })],
  optimizeDeps: { include: ['vue'] },
})
await server.listen()
const base = 'http://127.0.0.1:' + server.httpServer.address().port
const browser = await playwright.chromium.launch()
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url())
    if (u.origin === 'http://127.0.0.1' || u.hostname === '127.0.0.1') return route.continue()
    if (u.pathname === '/fixture') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixtures) })
    return route.abort()
  })
  await page.addInitScript((fx) => { window.__fixtures = fx }, fixtures)
  await page.goto(base + '/', { waitUntil: 'networkidle' })
  const { expect } = req('@playwright/test')
  const pickerRoot = page.locator('#picker')
  await pickerRoot.getByRole('searchbox').click()
  const optionFor = label => pickerRoot.locator('.entity-picker-option')
    .filter({ has: page.getByText(label, { exact: true }) })
  await expect(optionFor('FULL')).toBeDisabled()
  await expect(optionFor('FULL')).toContainText('Оставшиеся применения зарезервированы.')
  await expect(optionFor('SNAKE')).toBeDisabled()
  await expect(optionFor('PAIDOUT')).toBeDisabled()
  await expect(optionFor('PAIDOUT')).toContainText('Лимит использований исчерпан.')
  for (const label of ['OPEN', 'LEGACY', 'UNLIMITED']) {
    await expect(optionFor(label)).toBeEnabled()
  }
  await optionFor('OPEN').click()
  await page.waitForFunction(() => window.__selected === 'OPEN')

  const cardFor = label => page.locator('#ops .list-card').filter({ has: page.getByText(label, { exact: true }) })
  await expect(cardFor('FULL')).toContainText('1 использований')
  await expect(cardFor('FULL')).toContainText('Зарезервировано: 2')
  await expect(cardFor('LEGACY')).not.toContainText('Зарезервировано:')
  await expect(page.locator('#promo-limit-help')).toBeVisible()
  assert.equal(errors.length, 0, errors.join('\n'))
  console.log(JSON.stringify({ success: true, fixtures: fixtures.length, base, opsHasReserved: true }))
} finally {
  await browser.close()
  await server.close()
  fs.rmSync(scratch, { recursive: true, force: true })
}
process.exit(0)
