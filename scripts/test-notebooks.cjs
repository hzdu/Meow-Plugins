// 运行前安装 playwright-core，并将 MEOW_BROWSER 指向支持加载本地扩展的 Edge 或 Chromium。
// node --test scripts/test-notebooks.cjs
'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const shared = 'meow_srv_notebooks';
const catalog = 'meow_workbench_ssh_notebooks';
const editor = '#ssh-notebook-text';
const sidebar = '#srv-commands-textarea';

async function launch(t) {
    // 每个用例使用全新的临时浏览器配置，不读取用户的扩展数据。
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
    const base = await worker.evaluate(() => chrome.runtime.getURL('/'));
    const read = keys => worker.evaluate(keys => chrome.storage.local.get(keys), keys);
    const seed = values => worker.evaluate(values => chrome.storage.local.set(values), values);

    async function workbench() {
        const page = await context.newPage();
        await page.goto(base + 'views/workbench.html');
        await page.waitForSelector('#ssh-notebook-list .srv-group', { state: 'attached' });
        if (!await page.isVisible('#ssh-notebooks')) await page.click('[data-view="notebooks"]');
        await page.waitForSelector('#ssh-notebooks');
        return page;
    }

    async function sidepanel() {
        const page = await context.newPage();
        await page.setViewportSize({ width: 490, height: 880 });
        await page.goto(base + 'sidepanel.html');
        await page.click('[data-target="servers"]');
        await page.click('#srv-commands-btn');
        await page.waitForFunction(() => document.querySelector('#srv-nb-current-name').textContent !== '记事本');
        return page;
    }
    return { worker, read, seed, workbench, sidepanel };
}

function waitText(page, selector, text) {
    return page.waitForFunction(([selector, text]) => document.querySelector(selector)?.value === text, [selector, text]);
}

// 只延迟回执，保留真实的后台写入和 storage.onChanged 分发。
async function holdSave(page, selector, text) {
    await page.evaluate(() => {
        const save = ServerNotebooks.saveText;
        ServerNotebooks.saveText = async (...args) => {
            ServerNotebooks.saveText = save;
            const stamp = await save(...args);
            await new Promise(resolve => { window.releaseSave = resolve; });
            return stamp;
        };
    });
    await page.fill(selector, text);
    await page.waitForFunction(() => typeof window.releaseSave === 'function');
}

async function updateBeforeReply(held, other, selector, text) {
    // 在等待回执的页面上确认新内容已经送达，再让旧请求完成。
    await held.evaluate(expected => {
        window.receivedBody = false;
        function onChange(changes) {
            if (changes[ServerNotebooks.key]?.newValue?.[0]?.content !== expected) return;
            chrome.storage.onChanged.removeListener(onChange);
            window.receivedBody = true;
        }
        chrome.storage.onChanged.addListener(onChange);
    }, text);
    await other.fill(selector, text);
    await held.waitForFunction(() => window.receivedBody);
    await held.evaluate(() => { window.releaseSave(); delete window.releaseSave; });
}

test('双向编辑、延迟回执、行数及关闭前保存', async t => {
    const { workbench, sidepanel, seed, read } = await launch(t);
    await seed({ meow_srv_commands: '旧版正文' });
    const w = await workbench();
    const s = await sidepanel();
    await w.click('.nb-item');
    await waitText(w, editor, '旧版正文');
    await waitText(s, sidebar, '旧版正文');
    assert.deepEqual(await read(['meow_srv_commands']), {});

    await holdSave(w, editor, '工作台先写');
    await waitText(s, sidebar, '工作台先写');
    await updateBeforeReply(w, s, sidebar, '侧栏后写\n第二行');
    await waitText(w, editor, '侧栏后写\n第二行');
    assert.equal(await w.textContent('#ssh-notebook-lines'), '2 行');
    assert.deepEqual(await w.locator('#ssh-notebook-numbers > div').allTextContents(), ['1', '2']);

    await holdSave(s, sidebar, '侧栏先写');
    await waitText(w, editor, '侧栏先写');
    await updateBeforeReply(s, w, editor, '工作台后写\n\n第三行');
    await waitText(s, sidebar, '工作台后写\n\n第三行');
    assert.equal(await s.textContent('#srv-nb-meta'), '3 行');

    await s.click('#close-srv-commands-modal');
    await s.waitForSelector('#srv-commands-modal', { state: 'hidden' });
    await w.fill(editor, '弹窗关闭时的编辑');
    await w.press(editor, 'Control+s');
    await w.waitForFunction(() => document.querySelector('#ssh-notebook-status').textContent === '已同步到服务器管理');
    await s.click('#srv-commands-btn');
    await waitText(s, sidebar, '弹窗关闭时的编辑');

    await w.fill(editor, '关闭前的最后一次编辑');
    await w.close();
    await waitText(s, sidebar, '关闭前的最后一次编辑');
    assert.equal((await read(shared))[shared][0].content, '关闭前的最后一次编辑');
});

test('记事本行号随折行、字号、面板宽度和滚动位置对齐', async t => {
    const { workbench, seed } = await launch(t);
    await seed({ meow_srv_commands: '' });
    const w = await workbench();
    assert.equal(await w.isVisible('.nb-toolbar'), false);
    await w.click('.nb-item');
    const rows = w.locator('#ssh-notebook-numbers > div');
    assert.deepEqual(await rows.allTextContents(), ['1']);
    for (const id of ['#btn-nb-lines', '#btn-nb-wrap']) {
        assert.equal(await w.getAttribute(id, 'aria-pressed'), 'true');
    }

    const text = ('部署记录\t' + 'config/path/'.repeat(8) + '\n\n').repeat(12);
    await w.fill(editor, text);
    assert.equal(await rows.count(), 25);
    assert.equal(await w.textContent('#ssh-notebook-lines'), '25 行');
    async function checkAlignment() {
        await w.waitForFunction(() => {
            const text = document.getElementById('ssh-notebook-text');
            const numbers = document.getElementById('ssh-notebook-numbers');
            const padding = parseFloat(getComputedStyle(text).paddingTop);
            const top = text.getBoundingClientRect().top + padding - text.scrollTop;
            return Math.abs(numbers.getBoundingClientRect().top - top) < 1 &&
                Math.abs(numbers.offsetHeight + padding * 2 - text.scrollHeight) <= 1;
        });
    }
    await checkAlignment();
    const firstHeight = (await rows.first().boundingBox()).height;
    assert.ok(firstHeight > (await rows.nth(1).boundingBox()).height);
    await w.evaluate(() => setDockSize('left', 200));
    await w.selectOption('#ssh-notebook-size', '18');
    await checkAlignment();
    assert.ok((await rows.first().boundingBox()).height > firstHeight);
    assert.equal(await w.locator('.nb-toolbar').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await w.locator(editor).evaluate(el => { el.scrollTop = 103; });
    await checkAlignment();
    await w.click('#btn-nb-wrap');
    await checkAlignment();
    assert.equal((await rows.first().boundingBox()).height, (await rows.nth(1).boundingBox()).height);
    assert.equal(await w.locator(editor).evaluate(el => el.scrollWidth > el.clientWidth), true);
    await w.click('#btn-nb-lines');
    assert.equal(await w.isVisible('.nb-gutter'), false);
    assert.equal(await w.inputValue(editor), text);
    await w.click('#btn-nb-lines');
    assert.equal(await rows.count(), 25);
    await checkAlignment();
});

test('记事本显示设置可保留、可重置，纯文本同步内容不变', async t => {
    const { workbench, seed, read } = await launch(t);
    const books = [{ id: 'nb1', name: '记录', content: '<b>纯文本</b>\n第二行', updatedAt: 1 }];
    await seed({ [shared]: books });
    const w = await workbench();
    await w.click('.nb-item');
    await w.click('#btn-nb-lines');
    await w.click('#btn-nb-wrap');
    await w.selectOption('#ssh-notebook-size', '20');
    await w.fill('#ssh-notebook-color', '#123456');
    await w.fill('#ssh-notebook-background', '#ffeedd');
    const appearance = page => page.locator(editor).evaluate(el => {
        const style = getComputedStyle(el);
        return [el.wrap, style.fontSize, style.color, style.backgroundColor];
    });
    const custom = ['off', '20px', 'rgb(18, 52, 86)', 'rgb(255, 238, 221)'];
    assert.deepEqual(await appearance(w), custom);
    const next = await workbench();
    await next.click('.nb-item');
    assert.deepEqual(await appearance(next), custom);
    assert.equal(await next.isVisible('.nb-gutter'), false);
    await next.click('#btn-nb-reset');
    assert.equal(await next.isVisible('.nb-gutter'), true);
    assert.deepEqual(await appearance(next), ['soft', '13px', 'rgb(247, 250, 255)', 'rgba(0, 0, 0, 0)']);
    assert.deepEqual((await read(shared))[shared], books);
});

test('保存回执迟到，另一工作台移出侧栏后仍显示最新正文', async t => {
    const { workbench, sidepanel, read } = await launch(t);
    const s = await sidepanel();
    const first = await workbench();
    const second = await workbench();
    await first.click('.nb-item');
    await second.click('.nb-item');
    await holdSave(first, editor, '先写入');
    await waitText(s, sidebar, '先写入');
    const latest = '移出前的修改\n保留第二行';
    await s.fill(sidebar, latest);
    await waitText(second, editor, latest);
    await second.click('#btn-nb-edit');
    await second.selectOption('#glass-prompt-choice', '');
    await second.click('#glass-prompt-ok');
    await first.waitForFunction(() => document.querySelector('#ssh-notebook-category').textContent === '未分类');
    await first.evaluate(() => window.releaseSave());
    await waitText(first, editor, latest);
    assert.equal(await first.textContent('#ssh-notebook-lines'), '2 行');
    const bodyKey = catalog + '_nb_default';
    assert.deepEqual(await read([shared, bodyKey]), { [shared]: [], [bodyKey]: latest });
});

test('两个工作台并发移出、移入不同记事本，目录和正文都保留', async t => {
    const { workbench, worker, seed, read } = await launch(t);
    const books = ['甲', '乙'].map(name => ({ id: name, name, content: name + '的正文', updatedAt: 1 }));
    await seed({ [shared]: books });
    const pages = [await workbench(), await workbench()];
    for (const [i, page] of pages.entries()) {
        await page.getByTitle(books[i].name, { exact: true }).click();
        await waitText(page, editor, books[i].content);
    }
    for (const target of ['', 'sidebar']) {
        for (const page of pages) {
            await page.click('#btn-nb-edit');
            await page.selectOption('#glass-prompt-choice', target);
        }
        // 让两个窗口在同一份目录上发起操作，再按锁的排队顺序完成。
        await worker.evaluate(() => new Promise(ready => {
            navigator.locks.request(ServerNotebooks.key, () => new Promise(release => {
                self.releaseMoves = release;
                ready();
            }));
        }));
        await Promise.all(pages.map(page => page.click('#glass-prompt-ok')));
        await pages[0].waitForFunction(async () =>
            (await navigator.locks.query()).pending.filter(lock => lock.name === ServerNotebooks.key).length === 2);
        await worker.evaluate(() => self.releaseMoves());
        for (const page of pages) {
            await page.waitForFunction(name => document.querySelector('#ssh-notebook-category').textContent === name,
                target ? '侧栏记事本' : '未分类');
        }
        const state = await read([shared, catalog, ...books.map(b => catalog + '_' + b.id)]);
        assert.equal(state[shared].length, target ? 2 : 0);
        assert.equal(state[catalog].books.length, target ? 0 : 2);
        for (const book of books) {
            const body = state[catalog + '_' + book.id];
            if (target) {
                assert.equal(state[shared].find(b => b.id === book.id)?.content, book.content);
                assert.equal(body, undefined);
            } else {
                assert.ok(state[catalog].books.some(b => b.id === book.id));
                assert.equal(body, book.content);
            }
        }
    }
});
