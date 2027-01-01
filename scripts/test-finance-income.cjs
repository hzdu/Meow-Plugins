// 安装 playwright-core，将 MEOW_BROWSER 指向支持加载本地扩展的 Edge 或 Chromium。
// node --test scripts/test-finance-income.cjs
'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright-core');

test('存入固定资产的收入保留在当天账本，不计入本月收支和下月期初', async t => {
    const root = path.resolve(__dirname, '..');
    // 使用独立的临时配置，避免读取或改动用户的实际账本。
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
    await worker.evaluate(() => chrome.storage.sync.set({
        meow_locale: 'zh-CN',
        meow_assets: [
            { id: 'a', type: 'deposit', name: '零钱', amount: '0.00' },
            { id: 'b', type: 'deposit', name: '工资卡', amount: '20.12' },
            { id: 'c', type: 'property', name: '住房' }
        ]
    }));
    const page = await context.newPage();
    const account = page.locator('#fin-from-deposit');
    const entries = page.locator('#fin-list .fin-item');
    async function openLedger() {
        await page.goto(popup);
        await page.waitForSelector('#assets-list .assets-item', { state: 'attached' });
        await page.click('.tab-btn[data-tab=finance]');
    }
    async function save(amount, destination) {
        if (amount !== undefined) await page.fill('#fin-amount', amount);
        if (destination !== undefined) await account.selectOption(destination);
        await page.click('#add-fin-btn');
    }
    async function check(income, balances, monthlyIncome = income) {
        const data = await worker.evaluate(key => chrome.storage.sync.get([key, 'meow_assets']), ledgerKey);
        const rows = data[ledgerKey] || [];
        assert.equal(rows.length, income === '0.00' ? 0 : 1);
        assert.deepEqual(data.meow_assets.filter(a => a.type === 'deposit').map(a => a.amount), balances);
        assert.equal(await page.textContent('#summary-income'), '+' + income);
        await page.waitForFunction(({ key, rows }) =>
            JSON.stringify(calendarAllData[key] || []) === JSON.stringify(rows), { key: ledgerKey, rows });
        assert.equal(await page.textContent('#month-total-income'), monthlyIncome);
        assert.equal(await page.textContent('#month-total-expense'), '0.00');
        assert.equal(await page.textContent('#month-total-balance'), monthlyIncome);
        assert.equal(await page.textContent('#month-end-val'), monthlyIncome);
        return rows[0];
    }

    await openLedger();
    const ledgerKey = await page.evaluate(() => 'fin_' + selectedDateKey);
    await page.selectOption('#fin-type', 'income');
    assert.deepEqual(await account.locator('option').allTextContents(),
        ['可选择存入固定资产的存款类别', '零钱 · ¥0', '工资卡 · ¥20.12']);
    await save('1234.56', 'a');
    const first = await check('1234.56', ['1234.56', '20.12'], '0.00');
    assert.equal(first.type, 'income');
    assert.equal(first.toDepositId, 'a');
    assert.equal(first.fromDepositId, undefined);

    await openLedger();
    await entries.locator('.edit-btn').click();
    assert.equal(await account.inputValue(), 'a');
    await save('40.09', 'b');
    assert.equal((await check('40.09', ['0.00', '60.21'], '0.00')).id, first.id);
    await entries.locator('.edit-btn').click();
    await save('40.09', '');
    assert.equal((await check('40.09', ['0.00', '20.12'])).toDepositId, undefined);

    // 编辑第二笔时删除第一笔，应保留正在编辑的账户，保存后也不应多出一笔。
    await save('18', 'a');
    assert.equal(await page.textContent('#summary-income'), '+58.09');
    await page.click('#open-finance-chart-btn');
    await page.waitForSelector('#chart-summary-bar .value.inc');
    assert.equal(await page.textContent('#chart-summary-bar .value.inc'), '¥40.09');
    assert.equal(await page.textContent('#month-total-income'), '40.09');
    await page.click('#chart-close-x');
    await entries.nth(1).locator('.edit-btn').click();
    await entries.first().locator('.delete-btn').click();
    assert.equal(await account.inputValue(), 'a');
    await save('19.12');
    await check('19.12', ['19.12', '20.12'], '0.00');
    await entries.locator('.delete-btn').click();
    await check('0.00', ['0.00', '20.12']);

    // 旧版收入已从工资卡扣款。改备注时保持原方向，删除时退回原扣款。
    const legacy = {
        id: 'old', type: 'income', amount: 50, note: '旧记录',
        fromDepositId: 'b', fromDepositName: '工资卡', depositDeducted: 50
    };
    await worker.evaluate(data => chrome.storage.sync.set(data), { [ledgerKey]: [legacy] });
    await openLedger();
    await entries.locator('.edit-btn').click();
    await page.fill('#fin-note', '新备注');
    await save();
    assert.deepEqual(await check('50.00', ['0.00', '20.12']), { ...legacy, note: '新备注' });
    await entries.locator('.delete-btn').click();
    await check('0.00', ['0.00', '70.12']);

    // 混合收支跨月时，只结转未存入的收入扣除支出后的余额。
    await save('21.50', 'a');
    await save('80');
    await page.selectOption('#fin-type', 'expense');
    await save('25');
    await page.waitForFunction(() => document.querySelector('#month-end-val').textContent === '55.00');
    assert.equal(await page.textContent('#month-total-income'), '80.00');
    assert.equal(await page.textContent('#month-total-expense'), '25.00');
    assert.equal(await page.textContent('#month-total-balance'), '55.00');
    await page.click('#next');
    await page.waitForFunction(() => document.querySelector('#month-begin-val').textContent === '55.00');
    assert.equal(await page.textContent('#month-total-income'), '0.00');
    assert.equal(await page.textContent('#month-end-val'), '55.00');
});
