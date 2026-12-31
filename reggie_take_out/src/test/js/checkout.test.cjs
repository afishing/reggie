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

test('receipt keeps cents, quantity and flavor, excluding personal fields', () => {
    const { page } = checkout()
    page.address = {id: 42, detail: '地址信息', phone: '1234', consignee: '测试人员'}
    page.note = '私人备注'
    page.cartData = [
        {number: 2, amount: '12.30', name: '鱼汤', dishFlavor: '微辣', image: 'private.png'},
        {number: 3, amount: 0.11, name: '青菜'}
    ]
    assert.equal(page.goodsPrice, '24.93')
    assert.equal(page.goodsNum, 5)
    assert.match(page.receiptText, /鱼汤（微辣） × 2.*24\.60/)
    assert.match(page.receiptText, /合计 5 份.*24\.93/)
    assert.doesNotMatch(page.receiptText, /地址信息|1234|测试人员|私人备注|private/)
})

test('split amounts add up exactly and differ by at most one cent', () => {
    const { page } = checkout()
    for (const cents of [0, 1, 3, 10, 99, 100, 101, 2493, 499999]) {
        page.cartData = [{number: 1, amount: (cents / 100).toFixed(2)}]
        for (let people = 1; people <= 30; people++) {
            page.people = people
            const groups = page.shares
            assert.equal(groups.reduce((sum, group) => sum + group.count, 0), people)
            assert.equal(groups.reduce((sum, group) => sum + group.count * group.cents, 0), cents)
            assert.ok(groups.length === 1 || groups[0].cents - groups[1].cents === 1)
        }
    }
    page.people = 30
    page.adjustPeople(1)
    assert.equal(page.people, 30)
    page.adjustPeople(-40)
    assert.equal(page.people, 1)
})

test('invalid lines cannot be paid or shared, and 99 portions is not 99+', async () => {
    const { page } = checkout(() => assert.fail('Unexpected order'))
    for (const line of [null, {number: 1, amount: '0.001'}, {number: -3, amount: 2},
            {number: 1.5, amount: '2'}, {number: 1, amount: ''},
            {number: 1, amount: -1}, {number: 1, amount: 1e17}, {number: 1, amount: null}]) {
        page.cartData = [line]
        assert.equal(page.canSubmit, false)
        assert.equal(page.receiptText, '')
        await page.goToPaySuccess()
    }
    page.cartData = [{number: '99', amount: '0.1000'}]
    assert.equal(page.goodsNum, 99)
    assert.equal(page.goodsPrice, '9.90')
    page.cartData.push({number: 1, amount: 0.10})
    assert.equal(page.goodsNum, '99+')
    assert.match(page.receiptText, /100 份/)
})

test('estimated arrival rolls over at midnight', () => {
    const { page } = checkout()
    page.getFinishTime(new Date(2026, 11, 31, 23, 4))
    assert.equal(page.finishTime, '次日 00:04')
    page.getFinishTime(new Date(2026, 11, 31, 8, 3))
    assert.equal(page.finishTime, '09:03')
})
