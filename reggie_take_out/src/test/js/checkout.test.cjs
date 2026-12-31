// node --test src/test/js/checkout.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const html = fs.readFileSync(path.join(__dirname, '../../main/resources/front/page/add-order.html'), 'utf8')
const script = html.match(/<script>\s*(new Vue\([\s\S]*?)<\/script>/)[1]

function checkout(addOrderApi) {
    let component
    const frames = []
    const notices = []
    const redirects = []
    vm.runInNewContext(script, {
        Vue: function (options) { component = options },
        window: {
            requestAnimationFrame: callback => frames.push(callback),
            location: { replace: url => redirects.push(url) }
        },
        addOrderApi
    })
    const page = Object.assign(component.data(), component.methods, {
        $notify: notice => notices.push(notice),
        address: { id: '42' },
        cartData: [{ number: 1, amount: 10 }]
    })
    for (const [key, get] of Object.entries(component.computed)) {
        Object.defineProperty(page, key, { get })
    }
    return { page, notices, frames, redirects }
}

test('do not submit an empty cart or incomplete address', async () => {
    let calls = 0
    const { page } = checkout(async () => { calls++; return { code: 1 } })
    page.address = {}
    await page.goToPaySuccess()
    page.address.id = '42'
    page.cartData = []
    await page.goToPaySuccess()
    assert.equal(calls, 0)
})

test('double tap and tap before redirect send just one order', async () => {
    let resolve
    const pending = new Promise(done => { resolve = done })
    const requests = []
    const { page, frames, redirects } = checkout(params => { requests.push(params); return pending })
    const first = page.goToPaySuccess()
    const second = page.goToPaySuccess()
    resolve({ code: 1 })
    await Promise.all([first, second])
    await page.goToPaySuccess()
    assert.equal(requests.length, 1)
    assert.equal(requests[0].addressBookId, '42')
    assert.equal(frames.length, 1)
    frames[0]()
    assert.deepEqual(redirects, ['/front/page/pay-success.html'])
})

test('business error or rejected request releases the submit lock', async () => {
    let calls = 0
    const { page, frames, notices } = checkout(async () => {
        if (++calls === 1) return { code: 0, msg: '库存不足' }
        if (calls === 2) throw new Error('offline')
        return { code: 1 }
    })
    await page.goToPaySuccess()
    assert.equal(notices[0].message, '库存不足')
    await page.goToPaySuccess()
    assert.equal(frames.length, 0)
    await page.goToPaySuccess()
    assert.equal(calls, 3)
    assert.equal(frames.length, 1)
})

test('quick notes toggle independently and send the preview with custom text', async () => {
    const orders = []
    const { page } = checkout(async params => { orders.push(params); return { code: 1 } })
    page.note = '请放前台'
    page.toggleNote('少油')
    page.toggleNote('少盐')
    page.toggleNote('少油')
    page.toggleNote('无需餐具')
    assert.equal(page.note, '请放前台')
    assert.equal(page.orderNote, '少盐；无需餐具；请放前台')
    await page.goToPaySuccess()
    page.toggleNote('少盐')
    assert.equal(orders[0].remark, page.orderNote)
})

test('limit includes separators and never truncates an existing draft', () => {
    const { page, notices } = checkout()
    page.note = '甲'.repeat(47)
    page.toggleNote('少盐')
    assert.equal(page.noteLimit, 47)
    assert.equal(page.orderNote.length, 50)
    page.toggleNote('少油')
    assert.equal(notices.length, 1)
    assert.equal(page.note, '甲'.repeat(47))
    page.toggleNote('少盐')
    assert.equal(page.noteLimit, 50)
    assert.equal(page.orderNote, page.note)
})

test('overlong combined remark cannot be submitted even if the field is bypassed', async () => {
    const { page } = checkout(() => assert.fail('Unexpected order'))
    page.toggleNote('少油')
    page.note = '甲'.repeat(48)
    assert.equal(page.canSubmit, false)
    await page.goToPaySuccess()
})
