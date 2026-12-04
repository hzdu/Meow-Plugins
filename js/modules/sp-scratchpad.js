// sp-scratchpad.js - 便签模块（列表渲染、编辑、粘贴处理）
// 此文件由 sidepanel.js 拆分而来

// ================== SCRATCHPAD 逻辑 ==================
// 新增内容统一走「添加/编辑内容」弹窗（工具栏 + 按钮打开），不再使用底部内嵌输入框。

function addPasteHandler(element) {
    if (!element) return;
    element.addEventListener('paste', function(e) {
        const items = (e.clipboardData || e.originalEvent.clipboardData).items;
        for (let i = 0; i < items.length; i++) {
            if (items[i].type.indexOf("image") === 0) {
                e.preventDefault();
                const reader = new FileReader();
                reader.onload = function(event) { document.execCommand('insertHTML', false, '<img src="' + event.target.result + '">'); };
                reader.readAsDataURL(items[i].getAsFile());
            }
        }
    });
}

// ================== 富文本快捷工具条（暂存板 / AI 提示词共用） ==================
// 暂存板「添加/编辑内容」弹窗与 AI 提示词弹窗共用一套工具条：字号 / 颜色 / 加粗（暂存板额外有插入图片）。
// 排版全部落在 contenteditable 的内联样式上（<span style="font-size:..;color:..">、<b>），
// 这些标签与 style 属性都在 sp-core.js 的 sanitizeHtml 白名单里，保存后能原样渲染。

const SCRATCH_TOOL_MAX_IMAGE = 5 * 1024 * 1024;
const SCRATCH_TOOL_SIZES = ['12', '14', '16', '18', '22', '28'];
// 取色面板的预设色（红/橙/黄/绿/天蓝/蓝/紫/粉）
const SCRATCH_TOOL_COLORS = ['#ef4444', '#f97316', '#f59e0b', '#10b981', '#0ea5e9', '#3b82f6', '#8b5cf6', '#ec4899'];

function buildRichToolbar(options) {
    const opts = options || {};
    const bar = document.createElement('div');
    bar.className = 'scratch-fmt-bar';
    let html =
        '<button type="button" class="scratch-fmt-btn" data-fmt="bold" title="加粗" aria-label="加粗" data-i18n-title="scratch_fmt_bold">' +
            '<span class="mi fa-solid fa-bold" style="font-size:13px;"></span>' +
        '</button>' +
        '<span class="scratch-fmt-sep"></span>' +
        '<select class="scratch-fmt-size" data-fmt="size" title="字号" aria-label="字号" data-i18n-title="scratch_fmt_size">' +
            '<option value="" data-i18n="scratch_fmt_size_label">字号</option>' +
            SCRATCH_TOOL_SIZES.map(s => '<option value="' + s + '">' + s + '</option>').join('') +
        '</select>' +
        '<button type="button" class="scratch-fmt-btn scratch-fmt-color" data-fmt="color" title="文字颜色" aria-label="文字颜色" data-i18n-title="scratch_fmt_color">' +
            '<span class="scratch-fmt-color-glyph">A</span>' +
            '<span class="scratch-fmt-color-bar"></span>' +
        '</button>';
    if (opts.image !== false) {
        html +=
        '<button type="button" class="scratch-fmt-btn" data-fmt="image" title="插入图片" aria-label="插入图片" data-i18n-title="scratch_fmt_image">' +
            '<span class="mi fa-regular fa-image" style="font-size:13px;"></span>' +
        '</button>' +
        '<input type="file" class="scratch-fmt-file" accept="image/*" multiple>';
    }
    bar.innerHTML = html;
    return bar;
}

// 把当前选区包上样式：
// - 有选中文字：逐个文本节点分包（跨标签选区也能保留原有结构），只加内联样式、不做块级重排；
// - 折叠光标：在光标处插一个带样式的空 span，接下来输入的文字沿用该样式。
// decorate(span) 负责往外壳上写 style，返回 true 表示确实应用了。
function scratchWrapSelection(editor, decorate) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return false;

    if (range.collapsed) {
        const span = document.createElement('span');
        decorate(span);
        range.insertNode(span);
        const caret = document.createRange();
        caret.setStart(span, 0);
        caret.setEnd(span, 0);
        sel.removeAllRanges();
        sel.addRange(caret);
        return true;
    }

    const root = range.commonAncestorContainer.nodeType === Node.TEXT_NODE
        ? range.commonAncestorContainer.parentNode
        : range.commonAncestorContainer;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    const textNodes = [];
    while (walker.nextNode()) {
        const node = walker.currentNode;
        if (node.nodeValue && range.intersectsNode(node)) textNodes.push(node);
    }
    if (!textNodes.length) return false;

    // 从后往前处理：先切后面的文本节点，前面节点的偏移量才不会被打乱
    const wrapped = [];
    for (let i = textNodes.length - 1; i >= 0; i--) {
        let node = textNodes[i];
        const start = node === range.startContainer ? range.startOffset : 0;
        const end = node === range.endContainer ? range.endOffset : node.nodeValue.length;
        if (start >= end) continue;
        if (end < node.nodeValue.length) node.splitText(end);
        if (start > 0) node = node.splitText(start);
        const span = document.createElement('span');
        decorate(span);
        node.parentNode.insertBefore(span, node);
        span.appendChild(node);
        wrapped.push(span);
    }
    if (!wrapped.length) return false;

    // 保持原来的选区，方便连续调整（先改字号再改颜色）
    const newRange = document.createRange();
    newRange.setStartBefore(wrapped[wrapped.length - 1]);
    newRange.setEndAfter(wrapped[0]);
    sel.removeAllRanges();
    sel.addRange(newRange);
    return true;
}

function setupRichToolbar(editor, options) {
    if (!editor) return;
    const opts = options || {};
    const boundKey = opts.boundKey || 'richFmtBound';
    if (editor.dataset[boundKey] === '1') return;
    editor.dataset[boundKey] = '1';

    let bar = opts.bar || null;
    if (!bar) {
        bar = buildRichToolbar(opts);
        editor.parentNode.insertBefore(bar, editor);
    }

    const boldBtn = bar.querySelector('[data-fmt="bold"]');
    const sizeSelect = bar.querySelector('[data-fmt="size"]');
    const colorBtn = bar.querySelector('[data-fmt="color"]');
    const colorBar = bar.querySelector('.scratch-fmt-color-bar');
    const imageBtn = bar.querySelector('[data-fmt="image"]');
    const fileInput = bar.querySelector('.scratch-fmt-file');

    // 点工具条会让输入框失焦，这里记住编辑区里的最后一次选区，操作前再恢复
    let savedRange = null;

    function captureRange() {
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount) return;
        const range = sel.getRangeAt(0);
        if (!editor.contains(range.commonAncestorContainer)) return;
        savedRange = range.cloneRange();
    }

    function ensureCaret() {
        editor.focus();
        const sel = window.getSelection();
        if (!sel) return;
        if (savedRange && editor.contains(savedRange.startContainer) && editor.contains(savedRange.endContainer)) {
            sel.removeAllRanges();
            sel.addRange(savedRange);
            return;
        }
        // 从没在编辑区落过光标：放到内容末尾
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
    }

    function syncBoldState() {
        let on = false;
        try { on = document.queryCommandState('bold'); } catch (e) { on = false; }
        boldBtn.classList.toggle('active', !!on);
    }

    // === 加粗 ===
    // mousedown 阻止默认行为，输入框不失焦，选区原地保留
    boldBtn.addEventListener('mousedown', function (e) { e.preventDefault(); });
    boldBtn.addEventListener('click', function () {
        ensureCaret();
        document.execCommand('bold');
        captureRange();
        syncBoldState();
    });

    // === 字号 ===
    sizeSelect.addEventListener('change', function () {
        const px = sizeSelect.value;
        if (!px) return;
        ensureCaret();
        if (scratchWrapSelection(editor, function (span) { span.style.fontSize = px + 'px'; })) captureRange();
        // 复位成提示项，同一字号才能连续点两次
        sizeSelect.value = '';
    });

    // === 文字颜色 ===
    // 点颜色按钮弹出取色面板：选色只更新待应用颜色，点「确定」才写到选中的文字上
    const pop = document.createElement('div');
    pop.className = 'scratch-fmt-pop';
    pop.innerHTML =
        '<div class="scratch-fmt-swatches">' +
            SCRATCH_TOOL_COLORS.map(function (c) {
                return '<button type="button" class="scratch-fmt-swatch" data-color="' + c + '" style="background:' + c + '" title="' + c + '"></button>';
            }).join('') +
        '</div>' +
        '<div class="scratch-fmt-custom">' +
            '<span class="scratch-fmt-custom-label" data-i18n="scratch_fmt_color_custom">自定义</span>' +
            '<input type="color" class="scratch-fmt-custom-input" value="#ef4444" aria-label="自定义颜色">' +
        '</div>' +
        '<div class="scratch-fmt-actions">' +
            '<button type="button" class="scratch-fmt-cancel" data-i18n="action_cancel">取消</button>' +
            '<button type="button" class="scratch-fmt-ok" data-i18n="action_confirm">确定</button>' +
        '</div>';
    // 面板挂到 body 上：fixed 定位 + 不被折叠容器的 overflow / 层叠上下文影响
    document.body.appendChild(pop);

    const customInput = pop.querySelector('.scratch-fmt-custom-input');
    let pendingColor = '#ef4444';

    function setPendingColor(value) {
        pendingColor = value;
        colorBar.style.background = value;
        customInput.value = value;
        const lower = String(value).toLowerCase();
        pop.querySelectorAll('.scratch-fmt-swatch').forEach(function (btn) {
            btn.classList.toggle('selected', btn.dataset.color.toLowerCase() === lower);
        });
    }

    function onPopDocMouseDown(e) {
        if (pop.contains(e.target) || colorBtn.contains(e.target)) return;
        closeColorPop();
    }

    function onPopKeyDown(e) {
        if (e.key === 'Escape') closeColorPop();
    }

    function closeColorPop() {
        if (!pop.classList.contains('open')) return;
        pop.classList.remove('open');
        document.removeEventListener('mousedown', onPopDocMouseDown, true);
        document.removeEventListener('keydown', onPopKeyDown, true);
        window.removeEventListener('resize', closeColorPop);
        document.removeEventListener('scroll', closeColorPop, true);
    }

    function openColorPop() {
        setPendingColor(pendingColor);
        pop.classList.add('open');
        pop.style.visibility = 'hidden';
        const popW = pop.offsetWidth || 176;
        const popH = pop.offsetHeight || 132;
        const rect = colorBtn.getBoundingClientRect();
        let left = rect.left;
        if (left + popW > window.innerWidth - 8) left = Math.max(8, window.innerWidth - popW - 8);
        let top = rect.bottom + 6;
        // 底部输入区贴着面板下沿，下方放不下就往上弹
        if (top + popH > window.innerHeight - 8) top = Math.max(8, rect.top - popH - 6);
        pop.style.left = left + 'px';
        pop.style.top = top + 'px';
        pop.style.visibility = '';
        document.addEventListener('mousedown', onPopDocMouseDown, true);
        document.addEventListener('keydown', onPopKeyDown, true);
        window.addEventListener('resize', closeColorPop);
        document.addEventListener('scroll', closeColorPop, true);
    }

    colorBtn.addEventListener('mousedown', function (e) { e.preventDefault(); });
    colorBtn.addEventListener('click', function () {
        if (pop.classList.contains('open')) closeColorPop();
        else openColorPop();
    });

    pop.addEventListener('click', function (e) {
        const swatch = e.target.closest('.scratch-fmt-swatch');
        if (swatch) setPendingColor(swatch.dataset.color);
    });
    customInput.addEventListener('input', function () { setPendingColor(customInput.value); });
    customInput.addEventListener('change', function () { setPendingColor(customInput.value); });

    pop.querySelector('.scratch-fmt-ok').addEventListener('click', function () {
        ensureCaret();
        if (scratchWrapSelection(editor, function (span) { span.style.color = pendingColor; })) captureRange();
        closeColorPop();
    });
    pop.querySelector('.scratch-fmt-cancel').addEventListener('click', closeColorPop);

    // === 插入图片（工具条不带图片按钮时跳过，如提示词弹窗） ===
    if (imageBtn && fileInput) {
        imageBtn.addEventListener('mousedown', function (e) { e.preventDefault(); });
        imageBtn.addEventListener('click', function () {
            fileInput.value = '';
            fileInput.click();
        });
        fileInput.addEventListener('change', function () {
            const files = Array.from(fileInput.files || []);
            if (!files.length) return;
            (async function () {
                for (const file of files) {
                    await insertImageFile(file);
                }
            })();
        });

        async function insertImageFile(file) {
            if (!file || !file.type || file.type.indexOf('image/') !== 0) return;
            if (file.size > SCRATCH_TOOL_MAX_IMAGE) { showToast(meowI18n.t('msg_img_too_large')); return; }
            const dataUrl = await new Promise(function (resolve) {
                const reader = new FileReader();
                reader.onload = function (e) { resolve(e.target.result); };
                reader.onerror = function () { resolve(null); };
                reader.readAsDataURL(file);
            });
            if (!dataUrl) return;
            ensureCaret();
            document.execCommand('insertHTML', false, '<img src="' + dataUrl + '">');
            captureRange();
        }
    }

    // 打字 / 点选后同步选区与加粗按钮状态
    editor.addEventListener('keyup', syncBoldState);
    editor.addEventListener('mouseup', function () { captureRange(); syncBoldState(); });
    editor.addEventListener('input', captureRange);
    document.addEventListener('selectionchange', function () {
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount) return;
        if (!editor.contains(sel.getRangeAt(0).commonAncestorContainer)) return;
        captureRange();
        syncBoldState();
    });
}

// ================== 暂存板卡片拖拽排序 ==================
// 交互与「服务器管理」卡片一致：卡片标题行（时间行）是唯一拖拽手柄，
// 左侧 grip 图标提示可拖拽，松手后按新顺序落盘。

// 保证每条暂存记录都有 order 字段：早期数据按原本的展示顺序（时间倒序）铺开一次，
// 之后 order 就是用户拖拽出来的顺序，编辑内容不再把卡片顶到最前。
function ensureScratchOrder() {
    const missing = myScratchList.filter(s => !Number.isFinite(s.order));
    if (!missing.length) return false;
    if (missing.length === myScratchList.length) {
        myScratchList.slice().sort((a, b) => (b.time || 0) - (a.time || 0)).forEach((s, i) => { s.order = i; });
    } else {
        // 个别新记录缺 order（例如右键菜单保存的）：放到最前面
        let min = Infinity;
        myScratchList.forEach(s => { if (Number.isFinite(s.order)) min = Math.min(min, s.order); });
        if (!Number.isFinite(min)) min = 0;
        missing.sort((a, b) => (a.time || 0) - (b.time || 0)).forEach(s => { s.order = --min; });
    }
    return true;
}

// 新增暂存记录的 order：排在现有卡片最前面
function nextScratchOrder() {
    let min = 0;
    myScratchList.forEach(s => { if (Number.isFinite(s.order)) min = Math.min(min, s.order); });
    return min - 1;
}

// 可见卡片占据的 order 槽位固定不变，只把可见记录按新顺序填回这些槽位，
// 被搜索过滤掉的卡片保持原位。
function applyScratchVisibleOrder(visibleIds) {
    const byId = new Map(myScratchList.map(s => [String(s.id), s]));
    const visible = visibleIds.map(id => byId.get(String(id))).filter(Boolean);
    if (visible.length < 2) return false;
    const visibleSet = new Set(visible);
    const slots = myScratchList.filter(s => visibleSet.has(s)).map(s => s.order).sort((a, b) => a - b);
    let changed = false;
    visible.forEach((s, i) => {
        if (s.order !== slots[i]) { s.order = slots[i]; changed = true; }
    });
    return changed;
}

function setupScratchCardDrag() {
    if (!scratchList || typeof setupCardDragSort !== 'function') return;
    setupCardDragSort({
        container: scratchList,
        cardSelector: '.scratch-card',
        headerSelector: '.scratch-meta',
        handleClass: 'scratch-drag-handle',
        ignoreSelector: '.delete-btn',
        placeholderClass: 'scratch-drop-placeholder',
        placeholderTag: 'li',
        boundKey: 'scratchDragBound',
        onReorder: function (visibleIds) {
            if (!applyScratchVisibleOrder(visibleIds)) return;
            saveData();
            renderScratchList();
        }
    });
}

function renderScratchList() {
    ensureScratchOrder();
    scratchList.innerHTML = '';
    let sorted = myScratchList.slice().sort((a, b) => (a.order - b.order) || ((b.time || 0) - (a.time || 0)));
    const searchTerm = searchScratchInput.value.toLowerCase();
    if (searchTerm) sorted = sorted.filter(s => s.content && s.content.toLowerCase().indexOf(searchTerm) !== -1);
    if (sorted.length === 0) { scratchEmpty.classList.remove('hidden'); } else {
        scratchEmpty.classList.add('hidden');
        sorted.forEach(item => {
            const li = document.createElement('li');
            li.className = 'scratch-card';
            li.dataset.id = item.id;
            li.innerHTML = '<div class="scratch-meta"><span>' + formatTime(item.time) + '</span><i class="fa-regular fa-xmark delete-btn" title="' + meowI18n.t('action_delete') + '"></i></div><div class="scratch-content">' + sanitizeHtml(item.content) + '</div>';
            li.addEventListener('click', function(e) { if (e.target.closest('.delete-btn') || e.target.closest('.scratch-drag-handle')) return; openScratchEditModal(item); });
            li.querySelector('.delete-btn').addEventListener('click', async function(e) { e.stopPropagation(); if(await showConfirmDialog({ message: meowI18n.t('msg_confirm_del'), type: 'danger' })) { myScratchList = myScratchList.filter(s => s.id !== item.id); saveData(); renderScratchList(); } });
            scratchList.appendChild(li);
        });
    }
    // 拖拽排序见 setupScratchCardDrag()：标题行是拖拽手柄，事件统一在列表上委托
    setupScratchCardDrag();
}

function openScratchEditModal(item) {
    currentScratchEditId = item.id;
    if (scratchModalTitle) scratchModalTitle.textContent = meowI18n.t('lbl_edit_content');
    scratchModalInput.innerHTML = sanitizeHtml(item.content);
    scratchEditModal.classList.remove('hidden');
    setTimeout(() => { scratchModalInput.focus(); updateScratchImgSelection(); }, 100);
}

// 新增模式：与编辑共用同一个弹窗，currentScratchEditId 置空后保存即新建一条记录
function openScratchCreateModal() {
    currentScratchEditId = null;
    if (scratchModalTitle) scratchModalTitle.textContent = meowI18n.t('lbl_add_new_scratch');
    scratchModalInput.innerHTML = '';
    scratchEditModal.classList.remove('hidden');
    setTimeout(() => { scratchModalInput.focus(); updateScratchImgSelection(); }, 100);
}

function closeScratchEditModal() {
    scratchEditModal.classList.add('hidden');
    if (scratchModalTitle) scratchModalTitle.textContent = meowI18n.t('lbl_edit_content');
    currentScratchEditId = null;
}

if (scratchModalSaveBtn) {
    scratchModalSaveBtn.addEventListener('click', function() {
        const newContent = sanitizeHtml(scratchModalInput.innerHTML).trim(); if (!newContent) { showToast(meowI18n.t('msg_empty')); return; }
        // 新增模式
        if (currentScratchEditId === null) {
            myScratchList.push({ id: Date.now(), content: newContent, time: Date.now(), order: nextScratchOrder() });
            saveData();
            renderScratchList();
            showToast(meowI18n.t('msg_saved'));
            closeScratchEditModal();
            return;
        }
        const index = myScratchList.findIndex(s => s.id === currentScratchEditId);
        if (index !== -1) { myScratchList[index].content = newContent; myScratchList[index].time = Date.now(); saveData(); renderScratchList(); showToast(meowI18n.t('msg_saved')); closeScratchEditModal(); }
    });
}

if (scratchModalCancelBtn) scratchModalCancelBtn.addEventListener('click', closeScratchEditModal);
if (closeScratchModalBtn) closeScratchModalBtn.addEventListener('click', closeScratchEditModal);
// 点击遮罩层不关闭弹窗且不丢失焦点（与服务器弹窗行为一致）
scratchEditModal.addEventListener('mousedown', function(e) { if (e.target === scratchEditModal) e.preventDefault(); });

if (scratchModalSelectAllBtn) {
    scratchModalSelectAllBtn.addEventListener('click', function() {
        scratchModalInput.focus();
        const range = document.createRange();
        range.selectNodeContents(scratchModalInput);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        updateScratchImgSelection();
    });
}

// 监听选区变化，为选中的图片添加高亮边框
function updateScratchImgSelection() {
    const imgs = scratchModalInput.querySelectorAll('img');
    imgs.forEach(img => img.classList.remove('selected'));
    const sel = window.getSelection();
    if (sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        imgs.forEach(img => {
            if (range.intersectsNode(img) && sel.containsNode(img, true)) {
                img.classList.add('selected');
            }
        });
    }
}

scratchModalInput.addEventListener('click', function() { setTimeout(updateScratchImgSelection, 0); });
scratchModalInput.addEventListener('keyup', function() { setTimeout(updateScratchImgSelection, 0); });
document.addEventListener('selectionchange', function() {
    if (!scratchEditModal.classList.contains('hidden')) {
        const activeEl = document.activeElement;
        if (activeEl === scratchModalInput || (activeEl && scratchModalInput.contains(activeEl))) {
            updateScratchImgSelection();
        }
    }
});

if (scratchModalCopyBtn) {
    scratchModalCopyBtn.addEventListener('click', function() {
        const text = scratchModalInput.innerText || scratchModalInput.textContent;
        if (!text.trim()) { showToast(meowI18n.t('msg_empty')); return; }
        copyToClipboard(text, scratchModalCopyBtn);
    });
}

closeTextViewModal.addEventListener('click', function() { textViewModal.classList.add('hidden'); textViewContent.innerHTML = ''; });

if (scratchOpenAddBtn) scratchOpenAddBtn.addEventListener('click', openScratchCreateModal);

scratchClearBtn.addEventListener('click', async function() { if (myScratchList.length === 0) return; if (await showConfirmDialog({ message: meowI18n.t('msg_confirm_clear'), type: 'warning' })) { myScratchList = []; saveData(); renderScratchList(); showToast(meowI18n.t('msg_deleted')); } });

// ================== 工具条挂载 ==================
// 「添加/编辑内容」弹窗一条，挂在输入框正上方（新增加入与编辑共用）。
setupRichToolbar(scratchModalInput);
// 工具条是动态创建的，按钮 title 走 data-i18n-title，需要让 i18n 重新扫一遍
// （此时 init 可能还没读完语言设置，init 完成后它自己还会再扫一次）
try { if (window.meowI18n && typeof meowI18n.updatePage === 'function') meowI18n.updatePage(); } catch (e) {}
