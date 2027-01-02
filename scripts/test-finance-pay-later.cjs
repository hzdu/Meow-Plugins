// 与 test-finance-income.cjs 使用相同的 playwright-core 和 MEOW_BROWSER。
// node --test scripts/test-finance-pay-later.cjs
'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright-core');

test('先用后付仅在直接关联等额支出后显示已扣款，收支只计算实际支出', async t => {
    const root = path.resolve(__dirname, '..');
    const context = await chromium.launchPersistentContext('', {
        executablePath: process.env.MEOW_BROWSER,
        headless: true,
        ignoreDefaultArgs: ['--disable-extensions'],
        args: ['--headless=new', '--disable-background-networking', '--disable-sync',
            '--host-resolver-rules=MAP * ~NOTFOUND', '--disable-extensions-except=' + root, '--load-extension=' + root]
    });
    t.after(() => context.close());
    context.setDefaultTimeout(10000);
    await context.route(/^https?:/, route => route.abort());
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const popup = await worker.evaluate(() => chrome.runtime.getURL('popup.html'));
    await worker.evaluate(() => chrome.storage.sync.set({ meow_locale: 'zh-CN' }));
    const page = await context.newPage();
    await page.setViewportSize({ width: 800, height: 600 });
    const rows = page.locator('#fin-list .fin-item');
    const order = rows.first();
    const payment = rows.last();

    async function openLedger() {
        await page.goto(popup);
        await page.waitForSelector('#calendar-days .active');
        await page.click('.tab-btn[data-tab=finance]');
    }
    async function save(type, amount, note) {
        await page.selectOption('#fin-type', type);
        await page.fill('#fin-amount', amount);
        if (note !== undefined) await page.fill('#fin-note', note);
        await page.click('#add-fin-btn');
    }
    async function check(status, expense) {
        await order.locator('.fin-meta').filter({ hasText: status }).waitFor();
        assert.equal(await order.locator('.fin-val').textContent(), '37.50');
        assert.equal(await page.textContent('#summary-expense'), '-' + expense);
        await page.waitForFunction(expected => document.querySelector('#month-total-expense').textContent === expected, expense);
        assert.equal(await page.textContent('#month-end-val'), expense === '0.00' ? expense : '-' + expense);
        assert.equal(await page.evaluate(async () => (await initChartData()).totalExpense), Number(expense));
    }

    await openLedger();
    await save('pay_later', '37.50', '');
    assert.equal(await order.locator('.fin-note').textContent(), '先用后付');
    assert.equal(await page.isVisible('.fin-pay-later-hint'), true);
    await check('待扣款', '0.00');
    await save('expense', '37.5', '实际扣款');
    assert.equal(await page.isVisible('.fin-pay-later-hint'), false);
    await check('待扣款', '37.50');

    // 从支出端反向连线。同金额的两笔记录仍只扣一次。
    await payment.locator('.fin-link-btn').click();
    await page.click('#fin-link-graph-toggle');
    await page.click('.fin-link-graph-node.current .anchor-bottom');
    await page.locator('.fin-link-graph-panel-item').filter({ hasText: '待扣款' }).click();
    await page.locator('.fin-link-graph-node').filter({ hasText: '已扣款' }).waitFor();
    await page.click('#fin-link-close');
    await check('已扣款', '37.50');
    await openLedger();
    await check('已扣款', '37.50');

    await order.locator('.edit-btn').click();
    assert.equal(await page.inputValue('#fin-type'), 'pay_later');
    await save('pay_later', '37.49', '订单');
    assert.equal(await order.locator('.fin-meta').textContent(), '先用后付 · 待扣款');
    assert.equal(await page.textContent('#summary-expense'), '-37.50');
    await order.locator('.edit-btn').click();
    await save('pay_later', '37.50');
    await check('已扣款', '37.50');

    await payment.locator('.edit-btn').click();
    await save('expense', '37.51');
    await check('待扣款', '37.51');
    await payment.locator('.edit-btn').click();
    await save('repay', '37.50');
    await check('待扣款', '37.50');
    await payment.locator('.edit-btn').click();
    await save('expense', '37.50');
    await check('已扣款', '37.50');
    await order.locator('.fin-link-btn').click();
    await page.click('.fin-link-linked-del');
    await page.click('#fin-link-close');
    await check('待扣款', '37.50');
    await payment.locator('.delete-btn').click();
    await check('待扣款', '0.00');

    // 跨月从先用后付端关联，支出月期初不受订单影响。
    await page.click('#next');
    await page.waitForFunction(() => currentFinList.length === 0);
    const paymentDay = await page.evaluate(() => selectedDateKey);
    await save('expense', '37.5', '下月扣款');
    await page.waitForFunction(() => document.querySelector('#month-end-val').textContent === '-37.50');
    assert.equal(await page.textContent('#month-begin-val'), '0.00');
    await openLedger();
    await order.locator('.fin-link-btn').click();
    await page.click('#fin-link-graph-toggle');
    await page.click('.fin-link-graph-node.current .anchor-bottom');
    await page.evaluate(key => {
        const [y, m, d] = key.split('-').map(Number);
        finLinkGraphPanelDatePicker.setDate(new Date(y, m - 1, d), true);
    }, paymentDay);
    await page.locator('.fin-link-graph-panel-item').filter({ hasText: '下月扣款' }).click();
    await page.locator('.fin-link-graph-node.current').filter({ hasText: '已扣款' }).waitFor();
    await page.click('#fin-link-close');
    await check('已扣款', '0.00');
    await page.click('#next');
    await rows.filter({ hasText: '下月扣款' }).locator('.delete-btn').click();
    await openLedger();
    await check('待扣款', '0.00');
});
