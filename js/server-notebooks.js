/* 「服务器管理」和工作台「侧栏记事本」共用同一份本机数据。 */
'use strict';

const ServerNotebooks = (() => {
    const key = 'meow_srv_notebooks';
    const activeKey = 'meow_srv_active_notebook';
    const legacyKey = 'meow_srv_commands';
    const catalogKey = 'meow_workbench_ssh_notebooks';
    const bodyKey = id => catalogKey + '_' + id;
    const storage = globalThis.chrome?.storage?.local;

    function normalize(items) {
        if (!Array.isArray(items)) return [];
        return items.filter(n => n && typeof n === 'object').map((n, i) => ({
            id: String(n.id || 'nb_legacy_' + i),
            name: String(n.name || '未命名记事本'),
            content: typeof n.content === 'string' ? n.content : '',
            updatedAt: Number(n.updatedAt) || Date.now()
        }));
    }

    // 整个侧栏列表存储在同一个键中。每次只在最新列表上修改指定的一本。
    function locked(action) {
        return navigator.locks ? navigator.locks.request(key, action) : action();
    }

    async function read(keys) {
        if (storage) return storage.get(keys);
        return Object.fromEntries(keys.map(k => [k, JSON.parse(localStorage.getItem(k))]));
    }

    async function write(values) {
        if (storage) return storage.set(values);
        for (const [k, value] of Object.entries(values)) localStorage.setItem(k, JSON.stringify(value));
    }

    function load(createDefault = false) {
        return locked(async () => {
            // 工作台目录和侧栏列表必须来自同一次读取，避免刚移动的记事本重复或消失。
            const data = await read([key, activeKey, legacyKey, catalogKey]);
            const books = normalize(data[key]);
            // 兼容旧版单本记录。已存在的空数组表示用户主动删空，不再创建默认本。
            if (data[key] == null && (createDefault || typeof data[legacyKey] === 'string')) {
                books.push({ id: 'nb_default', name: '我的记事本', content: data[legacyKey] || '', updatedAt: Date.now() });
                await write({ [key]: books });
                if (data[legacyKey] != null) {
                    if (storage) await storage.remove(legacyKey);
                    else localStorage.removeItem(legacyKey);
                }
            }
            return { books, activeId: data[activeKey], catalog: data[catalogKey] };
        });
    }

    // 目录的普通编辑也要和跨分类移动互斥，不能用另一个标签页的旧目录覆盖刚移入的记事本。
    function saveCatalog(previous, next) {
        return locked(async () => {
            const current = (await read([catalogKey]))[catalogKey] || {};
            const matches = (list = [], expected = []) => list.length === expected.length &&
                list.every((item, i) => item.id === expected[i].id && item.name === expected[i].name &&
                    item.categoryId === expected[i].categoryId);
            if (!matches(current.categories, previous.categories) || !matches(current.books, previous.books)) {
                throw new Error('记事本目录已在其他页面更新，请重试');
            }
            await write({ [catalogKey]: next });
        });
    }

    // patch 为 null 表示删除。移动时在锁内读取两边的最新目录和源正文，再一次写入目标。
    function change(id, patch, { create = false, activate = false, move } = {}) {
        return locked(async () => {
            const keys = [key, activeKey];
            if (move) keys.push(catalogKey, bodyKey(id));
            const data = await read(keys);
            const books = normalize(data[key]);
            const index = books.findIndex(n => n.id === id);
            if (create && index >= 0) throw new Error('记事本已存在');
            if (!create && index < 0) throw new Error('该记事本已被删除或移出侧栏');
            if (patch?.name && books.some(n => n.id !== id && n.name === patch.name)) {
                throw new Error('侧栏中已有同名记事本');
            }
            const values = {};
            if (move) {
                const { categories = [], books: local = [] } = data[catalogKey] || {};
                if (create) {
                    if (!local.some(b => b.id === id)) throw new Error('原记事本已被删除或移动');
                    patch = { ...patch, content: data[bodyKey(id)] ?? '' };
                    values[catalogKey] = { categories, books: local.filter(b => b.id !== id) };
                } else {
                    if (move.categoryId && !categories.some(c => c.id === move.categoryId)) {
                        throw new Error('分类已删除，请重新选择');
                    }
                    if (local.some(b => b.id === id || (b.categoryId === move.categoryId && b.name === move.name))) {
                        throw new Error('该分类中已有同名记事本');
                    }
                    values[catalogKey] = { categories, books: local.concat(move) };
                    values[bodyKey(id)] = books[index].content;
                }
            }
            // 同一毫秒内的连续保存也需要能区分先后。
            const updatedAt = Math.max(Date.now(), (books[index]?.updatedAt || 0) + 1);
            if (create) books.push({ id, content: '', ...patch, updatedAt });
            else if (patch) Object.assign(books[index], patch, { updatedAt });
            else books.splice(index, 1);

            values[key] = books;
            if (activate) values[activeKey] = id;
            else if (!books.some(n => n.id === data[activeKey])) {
                values[activeKey] = books[index]?.id || books[index - 1]?.id || books[0]?.id || '';
            }
            await write(values);
            if (move && create) {
                // 释放锁前清理旧正文，防止紧接着移出时误删新正文。
                try {
                    if (storage) await storage.remove(bodyKey(id));
                    else localStorage.removeItem(bodyKey(id));
                } catch (err) {
                    console.warn('未能清理原记事本的本机正文', err);
                }
            }
            return { books, activeId: values[activeKey] ?? data[activeKey], updatedAt, catalog: values[catalogKey] };
        });
    }

    // 页面关闭时，读取列表再写回的异步操作需要交给扩展后台完成。
    async function saveText(id, content) {
        if (!storage) return (await change(id, { content })).updatedAt;
        const result = await chrome.runtime.sendMessage({ action: 'save-server-notebook-text', id, content });
        if (!result?.success) throw new Error(result?.error || '记事本保存失败');
        return result.updatedAt;
    }

    // 后台回执和 storage.onChanged 到达的先后顺序不固定。另一端已经写入更新内容时保留它。
    function applySavedText(book, content, updatedAt) {
        if (book.updatedAt <= updatedAt) Object.assign(book, { content, updatedAt });
    }

    return { key, activeKey, catalogKey, bodyKey, normalize, load, change, saveCatalog, saveText, applySavedText };
})();
