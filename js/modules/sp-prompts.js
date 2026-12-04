// sp-prompts.js - AI 提示词模块（分类、筛选、列表渲染、增删改）
// 此文件由 sidepanel.js 拆分而来

// ================== 提示词查看/编辑 Modal ==================
const promptViewModal = document.getElementById('prompt-view-modal');
const promptViewTitleInput = document.getElementById('prompt-view-title-input');
const promptViewEditor = document.getElementById('prompt-view-editor');
const promptViewFmtBar = document.getElementById('prompt-view-fmt-bar');
const promptViewSelectAllBtn = document.getElementById('prompt-view-selectall-btn');
const promptViewCopyBtn = document.getElementById('prompt-view-copy-btn');
const promptViewCancelBtn = document.getElementById('prompt-view-cancel-btn');
const promptViewSaveBtn = document.getElementById('prompt-view-save-btn');
const promptViewCatRow = document.getElementById('prompt-view-cat-row');
const closePromptViewModal = document.getElementById('close-prompt-view-modal');
let currentViewingPromptId = null;

// === 富文本内容读写 ===
// 加粗 / 字号 / 文字颜色与暂存板共用 setupRichToolbar，排版落在内联 style 上。
// 保存时清洗后写入 contentHtml；content 仍保留纯文本，供搜索、复制兜底和旧数据兼容。
function sanitizePromptHtml(html) {
    const clean = sanitizeHtml(html || '');
    if (clean.indexOf('<img') === -1) return clean;
    // 提示词只保留文字排版，不保存图片
    const doc = new DOMParser().parseFromString(clean, 'text/html');
    doc.body.querySelectorAll('img').forEach(function (n) { n.remove(); });
    return doc.body.innerHTML;
}

function plainTextToPromptHtml(text) {
    return String(text || '').split('\n').map(function (line) { return escapeHtml(line); }).join('<br>');
}

function promptEditorText() {
    if (!promptViewEditor) return '';
    return (promptViewEditor.innerText || promptViewEditor.textContent || '').replace(/\u00a0/g, ' ');
}

function promptEditorHtml() {
    return promptViewEditor ? sanitizePromptHtml(promptViewEditor.innerHTML) : '';
}

function setPromptEditorContent(item) {
    if (!promptViewEditor) return;
    if (item && item.contentHtml) promptViewEditor.innerHTML = sanitizePromptHtml(item.contentHtml);
    else promptViewEditor.innerHTML = plainTextToPromptHtml(item ? item.content : '');
}

// 工具条行为只绑一次；延迟到弹窗打开时绑定，确保 setupRichToolbar 已随脚本加载
function ensurePromptToolbar() {
    if (!promptViewEditor || !promptViewFmtBar) return;
    if (typeof setupRichToolbar !== 'function') return;
    if (promptViewEditor.dataset.promptRichFmtBound === '1') return;
    setupRichToolbar(promptViewEditor, { bar: promptViewFmtBar, boundKey: 'promptRichFmtBound' });
    // 取色面板是动态挂到 body 上的，补一次翻译
    try { if (window.meowI18n && typeof meowI18n.updatePage === 'function') meowI18n.updatePage(); } catch (e) {}
}

// currentViewingPromptId === null 表示「新增」模式：弹窗清空，显示分类选择框
function openPromptCreateModal() {
    currentViewingPromptId = null;
    promptViewTitleInput.value = '';
    setPromptEditorContent(null);
    ensurePromptToolbar();
    renderCategories();
    // 分类默认跟随当前筛选，否则用第一个分类
    if (promptCategories.length) {
        const preferred = (currentFilter !== 'all' && promptCategories.some(c => c.id === currentFilter)) ? currentFilter : promptCategories[0].id;
        categorySelect.value = preferred;
    }
    promptViewCatRow.classList.remove('hidden');
    promptViewModal.classList.remove('hidden');
    setTimeout(() => { promptViewEditor.focus(); }, 100);
}

function openPromptViewModal(item) {
    currentViewingPromptId = item.id;
    promptViewTitleInput.value = item.title || '';
    setPromptEditorContent(item);
    ensurePromptToolbar();
    promptViewCatRow.classList.add('hidden');
    promptViewModal.classList.remove('hidden');
    setTimeout(() => { promptViewEditor.focus(); }, 100);
}

function closePromptViewModalFn() {
    promptViewModal.classList.add('hidden');
    promptViewCatRow.classList.add('hidden');
    currentViewingPromptId = null;
}

closePromptViewModal.addEventListener('click', closePromptViewModalFn);
promptViewCancelBtn.addEventListener('click', closePromptViewModalFn);
// 点击遮罩层不关闭弹窗且不丢失焦点（与服务器弹窗行为一致）
promptViewModal.addEventListener('mousedown', function(e) { if (e.target === promptViewModal) e.preventDefault(); });

promptViewSelectAllBtn.addEventListener('click', function() {
    promptViewEditor.focus();
    const range = document.createRange();
    range.selectNodeContents(promptViewEditor);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
});

promptViewCopyBtn.addEventListener('click', function() {
    const text = promptEditorText();
    if (!text.trim()) { showToast(meowI18n.t('msg_empty')); return; }
    // 带 HTML 复制：粘贴到支持富文本的输入框时保留加粗/字号/颜色
    copyToClipboard(text, promptViewCopyBtn, promptEditorHtml());
});

promptViewSaveBtn.addEventListener('click', function() {
    const newTitle = promptViewTitleInput.value.trim();
    const newContent = promptEditorText();
    if (!newContent.trim()) { showToast(meowI18n.t('msg_empty')); return; }
    const html = promptEditorHtml();
    // 没有实际格式时只存纯文本，保持与旧数据一致；有排版才额外写入 contentHtml
    const richHtml = (html && html !== plainTextToPromptHtml(newContent)) ? html : '';

    // 新增模式
    if (currentViewingPromptId === null) {
        const category = categorySelect.value || (promptCategories[0] && promptCategories[0].id) || 'default';
        myPrompts.push({ id: Date.now(), title: newTitle, content: newContent, contentHtml: richHtml, category: category, order: nextPromptOrder() });
        if (currentFilter !== 'all' && currentFilter !== category) { currentFilter = 'all'; renderFilters(); }
        saveData();
        renderPromptList();
        showToast(meowI18n.t('msg_saved'));
        closePromptViewModalFn();
        return;
    }

    // 查看/编辑模式
    const index = myPrompts.findIndex(p => p.id === currentViewingPromptId);
    if (index !== -1) {
        myPrompts[index].title = newTitle;
        myPrompts[index].content = newContent;
        if (richHtml) myPrompts[index].contentHtml = richHtml;
        else delete myPrompts[index].contentHtml;
        saveData();
        renderPromptList();
        showToast(meowI18n.t('msg_saved'));
    }
    closePromptViewModalFn();
});

// ================== PROMPTS 逻辑 ==================
// 新增提示词统一走「提示词查看/编辑」弹窗（prompt-add-btn 打开）
promptAddBtn.addEventListener('click', openPromptCreateModal);

function renderCategories() {
    const currentVal = categorySelect.value;
    let html = '';
    promptCategories.forEach(cat => { html += '<option value="' + cat.id + '">' + escapeHtml(cat.name) + '</option>'; });
    categorySelect.innerHTML = html;
    if (promptCategories.some(c => c.id === currentVal)) categorySelect.value = currentVal;
}

function renderFilters() {
    const displayTextAll = (meowI18n.lang.indexOf('zh') !== -1) ? '全部' : 'All';
    let html = '<button class="filter-btn' + (currentFilter === 'all' ? ' active' : '') + '" data-id="all">' + displayTextAll + '</button>';
    promptCategories.forEach(cat => { html += '<button class="filter-btn' + (currentFilter === cat.id ? ' active' : '') + '" data-id="' + cat.id + '">' + escapeHtml(cat.name) + '</button>'; });
    filterContainer.innerHTML = html;
    filterContainer.querySelectorAll('.filter-btn').forEach(btn => {
        btn.addEventListener('click', function() { currentFilter = btn.dataset.id; renderFilters(); renderPromptList(); });
    });
}

// ================== 提示词卡片拖拽排序 ==================
// 交互与「服务器管理」卡片一致：标题行是唯一拖拽手柄（左侧 grip 图标提示，
// 与侧边栏服务器管理卡片的 grip 手柄相同），松手后按新顺序落盘。

// 保证每条提示词都有 order 字段：早期数据按原本的展示顺序（id 倒序）铺开一次，
// 之后 order 就是用户拖拽出来的顺序。
function ensurePromptOrder() {
    const missing = myPrompts.filter(p => !Number.isFinite(p.order));
    if (!missing.length) return false;
    if (missing.length === myPrompts.length) {
        myPrompts.slice().sort((a, b) => b.id - a.id).forEach((p, i) => { p.order = i; });
    } else {
        // 个别新记录缺 order：放到最前面，与「新增在最上」的观感一致
        let min = Infinity;
        myPrompts.forEach(p => { if (Number.isFinite(p.order)) min = Math.min(min, p.order); });
        if (!Number.isFinite(min)) min = 0;
        missing.sort((a, b) => a.id - b.id).forEach(p => { p.order = --min; });
    }
    return true;
}

// 新增提示词的 order：排在现有卡片最前面
function nextPromptOrder() {
    let min = 0;
    myPrompts.forEach(p => { if (Number.isFinite(p.order)) min = Math.min(min, p.order); });
    return min - 1;
}

// 可见卡片占据的 order 槽位固定不变，只把可见记录按新顺序填回这些槽位，
// 被分类/搜索过滤掉的卡片保持原位。
function applyPromptVisibleOrder(visibleIds) {
    const byId = new Map(myPrompts.map(p => [String(p.id), p]));
    const visible = visibleIds.map(id => byId.get(String(id))).filter(Boolean);
    if (visible.length < 2) return false;
    const visibleSet = new Set(visible);
    const slots = myPrompts.filter(p => visibleSet.has(p)).map(p => p.order).sort((a, b) => a - b);
    let changed = false;
    visible.forEach((p, i) => {
        if (p.order !== slots[i]) { p.order = slots[i]; changed = true; }
    });
    return changed;
}

function setupPromptCardDrag() {
    if (!listContainer || typeof setupCardDragSort !== 'function') return;
    setupCardDragSort({
        container: listContainer,
        cardSelector: '.prompt-card',
        headerSelector: '.p-header',
        handleClass: 'prompt-drag-handle',
        ignoreSelector: '.p-cat-select, .delete-btn',
        placeholderClass: 'prompt-drop-placeholder',
        placeholderTag: 'li',
        boundKey: 'promptDragBound',
        onReorder: function (visibleIds) {
            if (!applyPromptVisibleOrder(visibleIds)) return;
            saveData();
            renderPromptList();
        }
    });
}

function renderPromptList() {
    ensurePromptOrder();
    listContainer.innerHTML = '';
    let filtered = (currentFilter === 'all') ? myPrompts : myPrompts.filter(p => p.category === currentFilter);
    const searchTerm = searchPromptsInput.value.toLowerCase();
    if (searchTerm) filtered = filtered.filter(p => (p.title && p.title.toLowerCase().indexOf(searchTerm) !== -1) || (p.content && p.content.toLowerCase().indexOf(searchTerm) !== -1));
    filtered.sort((a, b) => (a.order - b.order) || (b.id - a.id));

    if (filtered.length === 0) { emptyState.classList.remove('hidden'); } else {
        emptyState.classList.add('hidden');
        filtered.forEach(item => {
            const li = document.createElement('li');
            li.className = 'prompt-card';
            li.dataset.id = item.id;
            let catOptionsHtml = '';
            promptCategories.forEach(cat => { catOptionsHtml += '<option value="' + cat.id + '"' + (cat.id === item.category ? ' selected' : '') + '>' + escapeHtml(cat.name) + '</option>'; });
            li.innerHTML = '<div class="p-header"><span class="p-title">' + escapeHtml(item.title || meowI18n.t('ph_title')) + '</span><span class="p-header-right"><select class="p-cat-select">' + catOptionsHtml + '</select><i class="fa-regular fa-xmark delete-btn" title="' + meowI18n.t('action_delete') + '"></i></span></div><div class="p-content">' + (item.contentHtml ? sanitizePromptHtml(item.contentHtml) : escapeHtml(item.content)) + '</div>';
            li.addEventListener('click', function(e) { if (e.target.closest('.delete-btn') || e.target.closest('.p-cat-select') || e.target.closest('.prompt-drag-handle')) return; openPromptViewModal(item); });
            li.querySelector('.p-cat-select').addEventListener('change', function(e) {
                e.stopPropagation();
                const index = myPrompts.findIndex(p => p.id === item.id);
                if (index !== -1) {
                    myPrompts[index].category = e.target.value;
                    saveData();
                    if (currentFilter !== 'all' && currentFilter !== e.target.value) {
                        renderPromptList();
                    } else {
                        renderFilters();
                    }
                    showToast(meowI18n.t('msg_saved'));
                }
            });
            li.querySelector('.delete-btn').addEventListener('click', async function(e) { e.stopPropagation(); if (await showConfirmDialog({ message: meowI18n.t('msg_confirm_del'), type: 'danger' })) { myPrompts = myPrompts.filter(p => p.id !== item.id); saveData(); renderPromptList(); } });
            listContainer.appendChild(li);
        });
    }
    // 拖拽排序见 setupPromptCardDrag()：标题行是拖拽手柄，事件统一在列表上委托
    setupPromptCardDrag();
}
