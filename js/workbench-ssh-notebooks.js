/* 工作台 SSH 记事本。普通分类按本存储，固定的「侧栏记事本」直接使用服务器管理的数据。 */
'use strict';

function initSshNotebooks() {
    const { catalogKey, bodyKey } = ServerNotebooks;
    const uncategorized = { id: '', name: '未分类' };
    const sidebar = { id: 'sidebar', name: '侧栏记事本' };
    const isSidebar = book => book?.categoryId === sidebar.id;
    const panel = $('ssh-notebooks');
    const list = $('ssh-notebook-list');
    const search = $('ssh-notebook-search');
    const editor = $('ssh-notebook-text');
    const numbers = $('ssh-notebook-numbers');
    const gutter = numbers.parentElement;
    const linesButton = $('btn-nb-lines');
    const wrapButton = $('btn-nb-wrap');
    const size = $('ssh-notebook-size');
    const color = $('ssh-notebook-color');
    const background = $('ssh-notebook-background');
    const status = $('ssh-notebook-status');
    const addCategory = $('btn-nb-add-category');
    const addBook = $('btn-nb-add');
    const collapsed = new Set();
    let catalogSnapshot = {};
    let categories = [];
    let books = [];
    let sidebarBooks = [];
    let currentId = '';
    let saveTimer;
    let pendingSave;
    let dirty = false;

    async function read(key) {
        if (HAS_CHROME_STORAGE) return (await chrome.storage.local.get(key))[key];
        return JSON.parse(localStorage.getItem(key));
    }

    async function write(key, value) {
        if (HAS_CHROME_STORAGE) return chrome.storage.local.set({ [key]: value });
        localStorage.setItem(key, JSON.stringify(value));
    }

    function booksIn(categoryId) {
        return categoryId === sidebar.id ? sidebarBooks : books.filter(b => b.categoryId === categoryId);
    }

    function currentBook() {
        return books.find(book => book.id === currentId) || sidebarBooks.find(book => book.id === currentId);
    }

    function stillEditing(book) {
        const current = currentBook();
        return current?.id === book.id && current.categoryId === book.categoryId;
    }

    function returnToList() {
        clearTimeout(saveTimer);
        currentId = '';
        dirty = false;
        pendingSave = null;
        editor.value = '';
        numbers.replaceChildren();
        panel.classList.remove('editing');
        renderList();
    }

    function showCatalog(data, shared) {
        if (data) {
            catalogSnapshot = data;
            // 升级前可能已有同名普通分类，不能把它的内容自动暴露给侧栏。
            categories = (data.categories || []).map(category => category.name === sidebar.name
                ? { ...category, name: sidebar.name + '（本地）' } : category);
            books = data.books || [];
        }
        if (shared) {
            const sameList = shared.length === sidebarBooks.length &&
                shared.every((b, i) => b.id === sidebarBooks[i].id && b.name === sidebarBooks[i].name);
            sidebarBooks = shared.map(book => ({ ...book, categoryId: sidebar.id }));
            // 侧栏每次输入都会更新正文。列表不显示正文，保留当前焦点和滚动位置。
            if (!data && sameList && !currentId && list.childElementCount) return;
        }
        const book = currentBook();
        if (!book) {
            returnToList();
            return;
        }
        renderHeading();
        if (isSidebar(book) && !dirty) displayText(book.content, '已从侧栏更新');
    }

    function displayText(text, message) {
        if (typeof text !== 'string' || editor.value === text) return;
        editor.value = text;
        updateLines();
        status.textContent = message;
    }

    async function saveCatalog(nextCategories, nextBooks, keepSearch = false) {
        const data = { categories: nextCategories, books: nextBooks };
        try {
            await ServerNotebooks.saveCatalog(catalogSnapshot, data);
        } catch (err) {
            toast(err.message || '记事本目录保存失败，请重试', 'error');
            return false;
        }
        if (!keepSearch) search.value = '';
        showCatalog(data);
        return true;
    }

    function editCategory(category) {
        openPrompt({
            title: category ? '重命名分类' : '新建分类',
            label: '分类名称',
            value: category?.name,
            placeholder: '例如：部署记录',
            validator(name) {
                if (name === uncategorized.name || name === sidebar.name || categories.some(c => c.id !== category?.id && c.name === name)) {
                    toast('已存在同名分类', 'error');
                    return false;
                }
            },
            async onConfirm(name) {
                const next = category
                    ? categories.map(c => c.id === category.id ? { ...c, name } : c)
                    : categories.concat({ id: uid('nbc'), name });
                if (await saveCatalog(next, books) && !category) {
                    const group = list.children[next.length];
                    if (group) group.querySelector('.nb-create').focus();
                }
            }
        });
    }

    async function deleteCategory(category) {
        const count = books.filter(b => b.categoryId === category.id).length;
        const ok = await confirmDialog({
            message: '删除分类「' + category.name + '」？' + (count ? '其中的 ' + count + ' 本记事本会移到「未分类」。' : ''),
            type: 'danger', confirmText: '删除', defaultConfirm: false
        });
        if (!ok) return;
        const names = new Set(books.filter(b => !b.categoryId).map(b => b.name));
        const moved = books.map(book => {
            if (book.categoryId !== category.id) return book;
            let name = book.name;
            for (let i = 2; names.has(name); i++) name = book.name + ' (' + i + ')';
            names.add(name);
            return { ...book, categoryId: '', name };
        });
        collapsed.delete('');
        await saveCatalog(categories.filter(c => c.id !== category.id), moved);
    }

    function editBook(book, categoryId) {
        openPrompt({
            title: book ? '编辑记事本' : '新建记事本',
            label: '记事本名称',
            value: book?.name,
            maxLength: 80,
            placeholder: '例如：上线清单',
            choice: { label: '分类', items: [sidebar, ...categories, uncategorized], value: book?.categoryId ?? categoryId },
            hint: '「侧栏记事本」与侧边栏的「服务器管理」双向同步，移出该分类后仅在工作台保留。',
            validator(name, target) {
                if (target && target !== sidebar.id && !categories.some(c => c.id === target)) {
                    toast('分类已删除，请重新选择', 'error');
                    return false;
                }
                if (booksIn(target).some(b => b.id !== book?.id && b.name === name)) {
                    toast('该分类中已有同名记事本', 'error');
                    return false;
                }
            },
            async onConfirm(name, target) {
                if (book && !stillEditing(book)) {
                    toast('记事本已被移动或删除，请重新选择', 'error');
                    return;
                }
                const entry = { id: book ? book.id : uid('nb'), name, categoryId: target };
                collapsed.delete(target);
                if (isSidebar(book) || isSidebar(entry)) {
                    if (!await saveSidebarEntry(book, entry)) return;
                } else {
                    const next = book ? books.map(b => b.id === book.id ? entry : b) : books.concat(entry);
                    if (!await saveCatalog(categories, next)) return;
                }
                if (book) editor.focus();
                else openBook(entry.id);
            }
        });
    }

    async function saveSidebarEntry(book, entry) {
        await saveBody();
        if (dirty || (book && !stillEditing(book))) return false;
        const movingIn = !!book && !isSidebar(book);
        const movingOut = !isSidebar(entry);
        const patch = movingOut ? null : { name: entry.name };
        try {
            const result = await ServerNotebooks.change(entry.id, patch, {
                create: !book || movingIn, move: movingIn || movingOut ? entry : null
            });
            search.value = '';
            showCatalog(result.catalog, result.books);
            status.textContent = movingOut ? '已保存到本机' : '已同步到服务器管理';
            return true;
        } catch (err) {
            toast(err.message || '侧栏记事本保存失败，请重试', 'error');
            return false;
        }
    }

    async function deleteBook(book) {
        if (!book) return;
        const ok = await confirmDialog({
            message: '删除记事本「' + book.name + '」及其全部内容？' +
                (isSidebar(book) ? '侧边栏「服务器管理」也会同步删除。' : '') + '此操作无法撤销。',
            type: 'danger', confirmText: '删除', defaultConfirm: false
        });
        if (!ok || !booksIn(book.categoryId).some(b => b.id === book.id)) return;
        if (isSidebar(book)) {
            try {
                const result = await ServerNotebooks.change(book.id, null);
                showCatalog(null, result.books);
            } catch (err) {
                toast(err.message || '删除记事本失败', 'error');
            }
        } else if (await saveCatalog(categories, books.filter(b => b.id !== book.id), true)) {
            await removeBody(book.id);
        }
    }

    async function removeBody(id) {
        const key = bodyKey(id);
        try {
            if (HAS_CHROME_STORAGE) await chrome.storage.local.remove(key);
            else localStorage.removeItem(key);
        } catch (err) {
            toast('未能清理原记事本的本机正文', 'error');
        }
    }

    function categorySection(category, items, searching) {
        const editable = category.id && category !== sidebar;
        const group = document.createElement('div');
        group.className = 'srv-group';
        group.innerHTML =
            '<div class="srv-group-head">' +
                '<button type="button" class="nb-toggle">' +
                    '<i class="fa-regular fa-chevron-down srv-group-toggle"></i>' +
                    '<i class="fa-regular fa-folder-open srv-group-folder"></i>' +
                    '<span class="srv-group-name" title="' + esc(category.name) + '">' + esc(category.name) + '</span>' +
                    '<span class="srv-group-count">' + items.length + '</span>' +
                '</button>' +
                '<button type="button" class="icon-ghost nb-create" title="在此分类新建记事本"><i class="fa-regular fa-plus"></i></button>' +
                (editable ?
                    '<button type="button" class="icon-ghost nb-rename" title="重命名分类"><i class="fa-regular fa-pen"></i></button>' +
                    '<button type="button" class="icon-ghost danger nb-remove" title="删除分类"><i class="fa-regular fa-trash-can"></i></button>' : '') +
            '</div><div class="srv-group-body"></div>';

        const toggle = group.querySelector('.nb-toggle');
        const folder = group.querySelector('.srv-group-folder');
        if (category === sidebar) {
            toggle.title = '与侧边栏「服务器管理」中的记事本双向同步';
            folder.className = 'fa-regular fa-arrows-rotate srv-group-folder';
        }
        function setFolded(folded) {
            group.classList.toggle('collapsed', folded);
            toggle.setAttribute('aria-expanded', String(!folded));
            if (category === sidebar) return;
            folder.classList.toggle('fa-folder', folded);
            folder.classList.toggle('fa-folder-open', !folded);
        }
        setFolded(!searching && collapsed.has(category.id));
        toggle.onclick = () => {
            const closing = !group.classList.contains('collapsed');
            setFolded(closing);
            if (!searching) {
                if (closing) collapsed.add(category.id);
                else collapsed.delete(category.id);
            }
        };
        const create = () => editBook(null, category.id);
        group.querySelector('.nb-create').onclick = create;
        if (editable) {
            group.querySelector('.nb-rename').onclick = () => editCategory(category);
            group.querySelector('.nb-remove').onclick = () => deleteCategory(category);
        }
        const body = group.querySelector('.srv-group-body');
        if (!items.length) {
            body.innerHTML = '<button type="button" class="srv-empty"><i class="fa-regular fa-plus"></i>新建记事本</button>';
            body.firstChild.onclick = create;
        }
        items.forEach(book => {
            const row = document.createElement('div');
            row.className = 'nb-row';
            row.innerHTML =
                '<button type="button" class="nb-item"><i class="fa-regular fa-book"></i><span>' + esc(book.name) + '</span></button>' +
                '<button type="button" class="icon-ghost danger nb-delete" title="删除记事本"><i class="fa-regular fa-trash-can"></i></button>';
            const open = row.querySelector('.nb-item');
            open.title = book.name;
            open.onclick = () => openBook(book.id);
            const remove = row.querySelector('.nb-delete');
            remove.setAttribute('aria-label', '删除记事本「' + book.name + '」');
            remove.onclick = () => deleteBook(book);
            body.appendChild(row);
        });
        return group;
    }

    function renderList() {
        $('ssh-notebook-count').textContent = books.length + sidebarBooks.length;
        search.parentElement.classList.remove('hidden');
        const query = search.value.trim().toLowerCase();
        const scrollTop = list.scrollTop;
        list.replaceChildren();
        [sidebar, ...categories, uncategorized].forEach(category => {
            const matches = category.name.toLowerCase().includes(query);
            const items = booksIn(category.id).filter(b => matches || b.name.toLowerCase().includes(query));
            if (!items.length && (!category.id || !matches)) return;
            list.appendChild(categorySection(category, items, !!query));
        });
        if (!list.childElementCount) {
            list.innerHTML = '<div class="cmd-empty">没有匹配的记事本或分类</div>';
        }
        list.scrollTop = scrollTop;
    }

    function renderHeading() {
        const book = currentBook();
        const category = isSidebar(book) ? sidebar : categories.find(c => c.id === book.categoryId) || uncategorized;
        $('ssh-notebook-title').textContent = book.name;
        $('ssh-notebook-category').textContent = category.name;
        $('ssh-notebook-title').title = category.name + ' / ' + book.name;
    }

    function syncScroll() {
        numbers.style.transform = 'translateY(' + -editor.scrollTop + 'px)';
    }

    function updateLines() {
        const text = editor.value;
        const lines = text.split('\n');
        $('ssh-notebook-lines').textContent = (text ? lines.length : 0) + ' 行';
        if (gutter.hidden) return;

        gutter.style.setProperty('--nb-digits', Math.max(2, String(lines.length).length));
        // 复用行号节点，仅更新发生变化的行。折行由浏览器按正文宽度排版。
        while (numbers.childElementCount > lines.length) numbers.lastChild.remove();
        let row = numbers.firstChild;
        for (let i = 0; i < lines.length; i++) {
            if (!row) {
                row = document.createElement('div');
                row.textContent = i + 1;
                numbers.appendChild(row);
            }
            const content = editor.wrap === 'soft' ? lines[i] : '';
            if (row.dataset.text !== content) row.dataset.text = content;
            row = row.nextSibling;
        }
        syncScroll();
    }

    function applyView(options) {
        gutter.hidden = options.lines === false;
        editor.wrap = options.wrap === false ? 'off' : 'soft';
        linesButton.setAttribute('aria-pressed', String(!gutter.hidden));
        wrapButton.setAttribute('aria-pressed', String(editor.wrap === 'soft'));
        size.value = options.size || 13;
        if (!size.value) size.value = 13;
        editor.parentElement.style.fontSize = size.value + 'px';
        color.value = options.color || color.defaultValue;
        background.value = options.background || background.defaultValue;
        editor.style.color = options.color ? color.value : '';
        editor.style.backgroundColor = options.background ? background.value : '';
        if (gutter.hidden) numbers.replaceChildren();
        else if (currentId) updateLines();
    }

    function changeView(patch) {
        ui.notebookView = patch ? { ...ui.notebookView, ...patch } : {};
        applyView(ui.notebookView);
        saveUi();
    }

    for (let px = 10; px <= 32; px++) size.add(new Option(px, px));
    applyView(ui.notebookView);
    linesButton.onclick = () => changeView({ lines: gutter.hidden });
    wrapButton.onclick = () => changeView({ wrap: editor.wrap === 'off' });
    size.onchange = () => changeView({ size: Number(size.value) });
    color.oninput = () => { editor.style.color = color.value; };
    background.oninput = () => { editor.style.backgroundColor = background.value; };
    color.onchange = () => changeView({ color: color.value });
    background.onchange = () => changeView({ background: background.value });
    $('btn-nb-reset').onclick = () => changeView(null);
    editor.addEventListener('scroll', syncScroll);
    new ResizeObserver(([entry]) => {
        numbers.style.setProperty('--nb-text-width', entry.contentRect.width + 'px');
    }).observe(editor);

    async function openBook(id) {
        currentId = id;
        try {
            const book = currentBook();
            const text = isSidebar(book) ? book.content : await read(bodyKey(id));
            if (currentId !== id) return;
            editor.value = typeof text === 'string' ? text : '';
        } catch (err) {
            if (currentId !== id) return;
            currentId = '';
            toast('无法读取记事本，请重试', 'error');
            return;
        }
        dirty = false;
        renderHeading();
        updateLines();
        status.textContent = isSidebar(currentBook()) ? '与服务器管理同步' : '自动保存到本机';
        panel.classList.add('editing');
        editor.focus();
    }

    function saveBody() {
        clearTimeout(saveTimer);
        if (!dirty || !currentId) return;
        // 点击返回时会先触发输入框失焦，同一次编辑只写一次。
        if (pendingSave) return pendingSave;
        const id = currentId;
        const text = editor.value;
        const shared = isSidebar(currentBook());
        const save = shared ? ServerNotebooks.saveText(id, text) : write(bodyKey(id), text);
        const request = save.then(async updatedAt => {
            if (pendingSave !== request) return;
            // 另一工作台可能在等待回执期间把本子移出侧栏，最新正文此时在本机目录下。
            const movedText = shared && !isSidebar(currentBook()) ? await read(bodyKey(id)) : undefined;
            if (pendingSave !== request) return;
            dirty = false;
            pendingSave = null;
            const book = currentBook();
            if (isSidebar(book)) {
                if (shared) ServerNotebooks.applySavedText(book, text, updatedAt);
                status.textContent = '已同步到服务器管理';
                displayText(book.content, '已从侧栏更新');
            } else {
                status.textContent = '已保存到本机';
                displayText(movedText, '已从其他工作台更新');
            }
        }).catch(() => {
            if (pendingSave !== request) return;
            pendingSave = null;
            status.textContent = '保存失败 · Ctrl+S 重试';
            toast('记事本保存失败，请按 Ctrl+S 重试', 'error');
        });
        pendingSave = request;
        return request;
    }

    editor.addEventListener('input', () => {
        dirty = true;
        pendingSave = null;
        status.textContent = '正在保存…';
        updateLines();
        clearTimeout(saveTimer);
        saveTimer = setTimeout(saveBody, 300);
    });
    editor.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            saveBody();
        }
    });
    editor.addEventListener('blur', saveBody);
    window.addEventListener('pagehide', saveBody);
    document.addEventListener('visibilitychange', () => { if (document.hidden) saveBody(); });

    $('btn-nb-back').onclick = async () => {
        await saveBody();
        if (!dirty) returnToList();
    };
    addCategory.onclick = () => editCategory();
    addBook.onclick = () => editBook(null, categories[0]?.id || '');
    $('btn-nb-edit').onclick = () => editBook(currentBook());
    $('btn-nb-delete').onclick = () => deleteBook(currentBook());
    search.addEventListener('input', renderList);

    // 工作台可同时打开多个标签页。跟随其他页面的修改，保留本页未保存的输入。
    if (HAS_CHROME_STORAGE && chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area !== 'local') return;
            const sideChange = changes[ServerNotebooks.key];
            if (changes[catalogKey] || sideChange) {
                showCatalog(changes[catalogKey] ? changes[catalogKey].newValue || {} : null,
                    sideChange ? ServerNotebooks.normalize(sideChange.newValue) : null);
            }
            if (!currentId || dirty || isSidebar(currentBook())) return;
            displayText(changes[bodyKey(currentId)]?.newValue, '已从其他工作台更新');
        });
    }

    // 读出已有目录前禁用创建操作，读取失败时不能用空目录覆盖旧数据。
    addCategory.disabled = addBook.disabled = true;
    search.parentElement.classList.add('hidden');
    ServerNotebooks.load().then(({ catalog, books }) => {
        showCatalog(catalog, books);
        addCategory.disabled = addBook.disabled = false;
    }).catch(() => {
        search.parentElement.classList.add('hidden');
        list.textContent = '无法读取记事本目录，请刷新工作台。';
    });
}
