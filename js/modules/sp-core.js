// sp-core.js - 核心：全局状态、DOM元素、工具函数、数据加载、Tab切换、初始化入口
// 此文件由 sidepanel.js 拆分而来

// ================== 全局状态变量 ==================
let myPrompts = [];
let promptCategories = [
    { id: 'chatgpt', name: 'ChatGPT' },
    { id: 'midjourney', name: 'Midjourney' },
    { id: 'sd', name: 'Stable Diff' },
    { id: 'claude', name: 'Claude' },
    { id: 'other', name: '通用' }
];
let currentFilter = 'all';
let myScratchList = [];
let myReadLaterList = [];
let myGalleryImages = [];
let currentLightboxImageId = null;
let currentScratchEditId = null;
let myAiTags = [];
let currentAiTagId = null;
let editingAiTagId = null;

// 图集选中 ID 集合
let selectedImageIds = new Set();

// 2FA 数据
let my2faAccounts = [];
let editing2faId = null;
let faRefreshIntervals = {};
let faAutoFetch = false;
// 2FA 列表显示顺序：'asc' = 顺序（沿用数据原顺序），'desc' = 倒序
let faSortDir = 'asc';
// 2FA 计算方式与弹出窗口共用 meow_2fa_compute_mode；默认本地计算，密钥不出设备
let faComputeMode = 'local';

let myAiProviders = [];
let editingAiId = null;
let aiDragSrcIndex = null;

// 分类管理拖拽
let dragSrcIndex = null;

// 工具卡片拖拽
let toolDragSrcIndex = null;

// 热搜拖拽
// 时钟
let clockInterval = null;

// ================== DOM 元素获取 ==================
const tabBtns = document.querySelectorAll('.tab-btn');
const viewPrompts = document.getElementById('view-prompts');
const viewScratchpad = document.getElementById('view-scratchpad');
const viewReadLater = document.getElementById('view-readlater');
const viewGallery = document.getElementById('view-gallery');
const viewHot = document.getElementById('view-hot');
const viewClock = document.getElementById('view-clock');
const viewTools = document.getElementById('view-tools');
const viewServers = document.getElementById('view-servers');
const viewRegCodes = document.getElementById('view-regcodes');
const viewAiCollection = document.getElementById('view-aicollection');
const view2fa = document.getElementById('view-2fa');
const viewAiProvider = document.getElementById('view-ai-provider');
const viewEditor = document.getElementById('view-editor');

const filterSection = document.getElementById('sp-filters');
const toolsSection = document.getElementById('sp-tools');
const readLaterTools = document.getElementById('rl-tools');

const searchGroupPrompts = document.getElementById('search-group-prompts');
const searchGroupScratch = document.getElementById('search-group-scratch');
const searchGroupReadLater = document.getElementById('search-group-readlater');
const searchPromptsInput = document.getElementById('search-prompts-input');
const searchScratchInput = document.getElementById('search-scratch-input');
const searchReadLaterInput = document.getElementById('search-readlater-input');

const openFullCatBtn = document.getElementById('open-full-cat-btn');
const fullCatModal = document.getElementById('full-cat-modal');
const closeFullCatModal = document.getElementById('close-full-cat-modal');
const fullCatGrid = document.getElementById('full-cat-grid');

const bottomSection = document.querySelector('.bottom-section');
const inputGroupGallery = document.getElementById('input-group-gallery');
const inputGroupTools = document.getElementById('input-group-tools');
// 图集批量操作元素
const galleryControls = document.getElementById('gallery-controls');
const gallerySelectAllBtn = document.getElementById('gallery-select-all');
const galleryBulkDeleteBtn = document.getElementById('gallery-bulk-delete');
const gallerySelectCountLabel = document.getElementById('gallery-select-count');

// AI 提示词相关
// 分类下拉框已从底部内嵌表单移到「提示词查看/编辑」弹窗中，新增提示词统一走弹窗
const categorySelect = document.getElementById('prompt-view-cat-select');
const filterContainer = document.getElementById('sp-filters');
const listContainer = document.getElementById('sp-list');
const emptyState = document.getElementById('sp-empty');
const promptAddBtn = document.getElementById('prompt-add-btn');

const scratchList = document.getElementById('scratch-list');
const scratchEmpty = document.getElementById('scratch-empty');
// 新增暂存内容统一走「添加/编辑内容」弹窗（scratch-open-add-btn 打开）
const scratchOpenAddBtn = document.getElementById('scratch-open-add-btn');
const scratchClearBtn = document.getElementById('sp-clear-all');

const readLaterList = document.getElementById('readlater-list');
const readLaterEmpty = document.getElementById('readlater-empty');
const readLaterClearBtn = document.getElementById('rl-clear-all');

const galleryGrid = document.getElementById('gallery-grid');
const galleryEmpty = document.getElementById('gallery-empty');
const galleryDropZone = document.getElementById('gallery-drop-zone');
const lightbox = document.getElementById('gallery-lightbox');
const lbImage = document.getElementById('lb-image');
const lbCloseBtn = document.getElementById('lb-close-btn');
const lbCopyBtn = document.getElementById('lb-copy-btn');
const lbBase64Btn = document.getElementById('lb-base64-btn');
const lbOpenBtn = document.getElementById('lb-open-btn');
const lbDownloadBtn = document.getElementById('lb-download-btn');
const lbDeleteBtn = document.getElementById('lb-delete-btn');

// 热门榜单元素
const hotTabs = document.querySelectorAll('.hot-tab');
const hotListContainer = document.getElementById('hot-list');
const hotLoading = document.getElementById('hot-loading');
const hotEmpty = document.getElementById('hot-empty');

// 工具箱元素
const numShorthandInput = document.getElementById("num-shorthand-input");
const numShorthandOutput = document.getElementById("num-shorthand-output");
const numShorthandSpoken = document.getElementById("num-shorthand-spoken");
const numFormatInput = document.getElementById("num-format-input");
const numFormatOutput = document.getElementById("num-format-output");
const numCapitalInput = document.getElementById("num-capital-input");
const numCapitalOutput = document.getElementById("num-capital-output");
const urlInput = document.getElementById("url-input");
const btnUrlEncode = document.getElementById("btn-url-encode");
const btnUrlDecode = document.getElementById("btn-url-decode");
const uniInput = document.getElementById("uni-input");
const btnUniEncode = document.getElementById("btn-uni-encode");
const btnUniDecode = document.getElementById("btn-uni-decode");
const headerInput = document.getElementById("header-input");
const btnHeaderFmt = document.getElementById("btn-header-fmt");
const headerOutput = document.getElementById("header-output");
const imgB64DropZone = document.getElementById("img-b64-drop-zone");
const imgFileInput = document.getElementById("img-file-input");
const imgBase64Output = document.getElementById("img-base64-output");
const btnImgCopy = document.getElementById("btn-img-copy");
const btnImgClear = document.getElementById("btn-img-clear");
const base64ImgInput = document.getElementById("base64-img-input");
const btnBase64Preview = document.getElementById("btn-base64-preview");
const btnBase64Download = document.getElementById("btn-base64-download");
const btnBase64Clear = document.getElementById("btn-base64-clear");
const base64PreviewImg = document.getElementById("base64-preview-img");
const btnIpQuery = document.getElementById('btn-ip-query');
const ipResultArea = document.getElementById('ip-result-area');
const domainInput = document.getElementById('domain-input');
const btnDomainQuery = document.getElementById('btn-domain-query');
const domainResult = document.getElementById('domain-result');
const btnCopyCnIp = document.getElementById('btn-copy-cn-ip');
const btnCopyIntlIp = document.getElementById('btn-copy-intl-ip');
const b64TextInput = document.getElementById("b64-text-input");
const b64TextOutput = document.getElementById("b64-text-output");
const btnTextB64Encode = document.getElementById("btn-text-b64-encode");
const btnTextB64Decode = document.getElementById("btn-text-b64-decode");
const btnTextB64Clear = document.getElementById("btn-text-b64-clear");
const btnTextB64Copy = document.getElementById("btn-text-b64-copy");
const ipRiskVal = document.getElementById("ip-risk-val");
const linkScamalytics = document.getElementById("link-scamalytics");
const uuidOutput = document.getElementById("uuid-output");
const btnUuidGenerate = document.getElementById("btn-uuid-generate");
const btnUuidCopy = document.getElementById("btn-uuid-copy");

const toast = document.getElementById('toast');
const manageCatBtn = document.getElementById('manage-cat-btn');
const catModal = document.getElementById('cat-modal');
const closeCatModal = document.getElementById('close-cat-modal');
const catManageList = document.getElementById('cat-manage-list');
const newCatInput = document.getElementById('new-cat-name');
const addNewCatBtn = document.getElementById('add-new-cat-btn');
const textViewModal = document.getElementById('text-view-modal');
const closeTextViewModal = document.getElementById('close-text-modal');
const textViewContent = document.getElementById('text-modal-content');

const scratchEditModal = document.getElementById('scratch-edit-modal');
const closeScratchModalBtn = document.getElementById('close-scratch-modal');
const scratchModalTitle = document.getElementById('scratch-modal-title');
const scratchModalInput = document.getElementById('scratch-modal-input');
const scratchModalSaveBtn = document.getElementById('scratch-modal-save');
const scratchModalCancelBtn = document.getElementById('scratch-modal-cancel');
const scratchModalSelectAllBtn = document.getElementById('scratch-modal-selectall');
const scratchModalCopyBtn = document.getElementById('scratch-modal-copy');

// 2FA 元素
const faList = document.getElementById('fa-list');
const faEmpty = document.getElementById('fa-empty');
const faAddBtn = document.getElementById('fa-add-btn');
const faScanBtn = document.getElementById('fa-scan-btn');
const faSortBtn = document.getElementById('fa-sort-btn');
const faModal = document.getElementById('fa-modal');
const faModalTitle = document.getElementById('fa-modal-title');
const closeFaModal = document.getElementById('close-fa-modal');
const faNameInput = document.getElementById('fa-name-input');
const faKeyInput = document.getElementById('fa-key-input');
const faSaveBtn = document.getElementById('fa-save-btn');
const faDeleteBtn = document.getElementById('fa-delete-btn');
const faImportBtn = document.getElementById('fa-import-btn');
const faExportBtn = document.getElementById('fa-export-btn');

// AI Provider 元素
const aiProviderList = document.getElementById('ai-provider-list');
const aiProviderEmpty = document.getElementById('ai-provider-empty');
const aiProviderAddBtn = document.getElementById('ai-provider-add-btn');
const aiProviderExportBtn = document.getElementById('ai-provider-export-btn');
const aiProviderImportBtn = document.getElementById('ai-provider-import-btn');
const aiProviderFilterInput = document.getElementById('ai-provider-filter-input');
const aiProviderFilterClear = document.getElementById('ai-provider-filter-clear');
const aiProviderModal = document.getElementById('ai-provider-modal');
const aiProviderModalTitle = document.getElementById('ai-provider-modal-title');
const closeAiProviderModal = document.getElementById('close-ai-provider-modal');
const aiProviderTitleInput = document.getElementById('ai-provider-title-input');
const aiProviderTypeInput = document.getElementById('ai-provider-type-input');
const aiProviderOfficialInput = document.getElementById('ai-provider-official-input');
const aiProviderUrlInput = document.getElementById('ai-provider-url-input');
const aiProviderKeyInput = document.getElementById('ai-provider-key-input');
const aiProviderModelInput = document.getElementById('ai-provider-model-input');
const aiProviderNoteInput = document.getElementById('ai-provider-note-input');
const aiProviderSaveBtn = document.getElementById('ai-provider-save-btn');
const aiProviderDeleteBtn = document.getElementById('ai-provider-delete-btn');
const aiProviderNoteViewer = document.getElementById('ai-provider-note-viewer');
const aiProviderNoteViewerContent = document.getElementById('ai-provider-note-viewer-content');
const closeAiProviderNoteViewer = document.getElementById('close-ai-provider-note-viewer');

// AI Setting 选择弹窗元素
const aiSettingSelectModal = document.getElementById('ai-setting-select-modal');
const aiSettingSelectTitle = document.getElementById('ai-setting-select-title');
const aiSettingSelectList = document.getElementById('ai-setting-select-list');
const aiSettingSelectSearch = document.getElementById('ai-setting-select-search');
const closeAiSettingSelectModal = document.getElementById('close-ai-setting-select-modal');

// AI合集元素
const aiTagsContainer = document.getElementById('ai-tags-container');
const aiIframeWrapper = document.getElementById('ai-iframe-wrapper');
const aiIframe = document.getElementById('ai-iframe');
const aiEmpty = document.getElementById('ai-empty');
const aiTagAddBtn = document.getElementById('ai-tag-add-btn');
const aiTagModal = document.getElementById('ai-tag-modal');
const aiModalTitle = document.getElementById('ai-modal-title');
const closeAiModal = document.getElementById('close-ai-modal');
const aiTagNameInput = document.getElementById('ai-tag-name');
const aiTagUrlInput = document.getElementById('ai-tag-url');
const aiTagSaveBtn = document.getElementById('ai-tag-save-btn');
const aiTagDeleteBtn = document.getElementById('ai-tag-delete-btn');
const aiTagNewtabCheckbox = document.getElementById('ai-tag-newtab');
const aiTagDefaultCheckbox = document.getElementById('ai-tag-default');
const aiTagDefaultLabel = document.getElementById('ai-tag-default-label');
const aiTagAllBtn = document.getElementById('ai-tag-all-btn');
const aiAllModal = document.getElementById('ai-all-modal');
const aiAllGrid = document.getElementById('ai-all-grid');
const closeAiAllModal = document.getElementById('close-ai-all-modal');

// ================== 工具函数 ==================
// escapeHtml / isSafeHtmlUrl 见 js/utils.js（popup 与 sidepanel 共用）

// 暂存板内容来自任意网页的右键选区，渲染进扩展页面前要按白名单清洗，
// 否则网页能借 innerHTML 在扩展上下文里执行脚本（那里可读走 WebDAV 账密、API Key、2FA 密钥）。
const HTML_ALLOWED_TAGS = new Set([
    'A', 'ABBR', 'B', 'BLOCKQUOTE', 'BR', 'CODE', 'DD', 'DEL', 'DIV', 'DL', 'DT',
    'EM', 'FIGCAPTION', 'FIGURE', 'FONT', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR',
    'I', 'IMG', 'INS', 'LI', 'MARK', 'OL', 'P', 'PRE', 'S', 'SAMP', 'SECTION',
    'SMALL', 'SPAN', 'STRIKE', 'STRONG', 'SUB', 'SUP', 'TABLE', 'TBODY', 'TD',
    'TFOOT', 'TH', 'THEAD', 'TR', 'U', 'UL', 'WBR',
]);
const HTML_ALLOWED_ATTRS = new Set([
    'href', 'src', 'alt', 'title', 'width', 'height', 'style', 'colspan', 'rowspan', 'start',
]);
const HTML_DROP_SELECTOR = 'script,style,iframe,frame,frameset,object,embed,link,meta,base,'
    + 'form,input,button,textarea,select,option,label,fieldset,legend,'
    + 'svg,math,template,slot,noscript,xmp,plaintext,listing';
const HTML_UNSAFE_STYLE = /(^|[;{])\s*(position|z-index|inset|top|right|bottom|left)\s*:|javascript:|vbscript:|expression\(|@import|url\(/i;

function sanitizeNodes(node) {
    Array.from(node.childNodes).forEach(child => {
        if (child.nodeType === Node.COMMENT_NODE) { child.remove(); return; }
        if (child.nodeType !== Node.ELEMENT_NODE) return;

        if (!HTML_ALLOWED_TAGS.has(child.tagName)) {
            // 未知标签只拆外壳、保留里面的内容，避免 <foo><img onerror=...> 绕过
            sanitizeNodes(child);
            while (child.firstChild) node.insertBefore(child.firstChild, child);
            child.remove();
            return;
        }

        Array.from(child.attributes).forEach(attr => {
            const name = attr.name.toLowerCase();
            const value = attr.value;
            let keep = HTML_ALLOWED_ATTRS.has(name);
            if (keep && (name === 'href' || name === 'src')) keep = isSafeHtmlUrl(value);
            if (keep && name === 'style') keep = !HTML_UNSAFE_STYLE.test(value);
            if (!keep) child.removeAttribute(attr.name);
        });

        if (child.tagName === 'A') {
            child.setAttribute('target', '_blank');
            child.setAttribute('rel', 'noopener noreferrer');
        }
        sanitizeNodes(child);
    });
}

function sanitizeHtml(html) {
    const doc = new DOMParser().parseFromString(String(html == null ? '' : html), 'text/html');
    doc.body.querySelectorAll(HTML_DROP_SELECTOR).forEach(n => n.remove());
    sanitizeNodes(doc.body);
    return doc.body.innerHTML;
}

function showToast(msg) {
    toast.textContent = msg;
    toast.classList.remove('hidden');
    requestAnimationFrame(() => {
        toast.classList.add('show');
    });
    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => {
            toast.classList.add('hidden');
        }, 300);
    }, 3000);
}

function copyToClipboard(text, hintElement, html) {
    const onSuccess = () => {
        showToast(meowI18n.t('msg_copied'));
        if (hintElement) {
            if(hintElement.tagName === 'SPAN') {
                const originalHTML = hintElement.innerHTML;
                hintElement.innerHTML = `<span class="mi fa-regular fa-check" style="font-size:12px"></span> ${meowI18n.t('msg_copied')}`;
                hintElement.classList.add('copied');
                setTimeout(() => {
                    hintElement.innerHTML = originalHTML;
                    hintElement.classList.remove('copied');
                }, 1500);
            } else {
                hintElement.classList.add('copied');
                setTimeout(() => hintElement.classList.remove('copied'), 500);
            }
        }
    };
    const writePlain = () => {
        navigator.clipboard.writeText(text).then(onSuccess).catch(() => {
            const textArea = document.createElement("textarea");
            textArea.value = text;
            document.body.appendChild(textArea);
            textArea.select();
            try {
                document.execCommand('copy');
                onSuccess();
            } catch (e) {
                console.error('Copy fallback failed:', e);
            }
            document.body.removeChild(textArea);
        });
    };

    // 有富文本时同时写 text/html：粘贴到支持富文本的输入框可保留加粗 / 字号 / 颜色
    if (html && navigator.clipboard && typeof window.ClipboardItem === 'function') {
        try {
            const item = new ClipboardItem({
                'text/plain': new Blob([text], { type: 'text/plain' }),
                'text/html': new Blob([html], { type: 'text/html' })
            });
            navigator.clipboard.write([item]).then(onSuccess).catch(writePlain);
            return;
        } catch (e) {
            // 不支持多格式写入时退回纯文本
        }
    }
    writePlain();
}

function formatTime(timestamp) {
    const d = new Date(timestamp);
    return `${d.getMonth()+1}/${d.getDate()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
}

// ================== 数据加载与保存 ==================
// 带重试的 storage 读取：长时间未打开侧边栏时，Service Worker 可能已休眠，
// 首次唤醒 chrome.storage 偶发超时/连接断开，重试可大幅提升成功率。
async function _safeStorageGet(area, keys, retries = 2) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await chrome.storage[area].get(keys);
        } catch (err) {
            console.warn(`Meow: storage.${area}.get failed (attempt ${attempt + 1}/${retries + 1}):`, err);
            if (attempt >= retries) throw err;
            // 指数退避：100ms, 300ms
            await new Promise(r => setTimeout(r, 100 * Math.pow(3, attempt)));
        }
    }
}

async function loadData() {
    // sync 与 local 互不依赖，并发读取：原来串行等两轮 storage round-trip
    const [syncData, localData] = await Promise.all([
        _safeStorageGet('sync', ['meow_prompts', 'prompt_categories', 'meow_scratchpad_list', 'meow_read_later', 'meow_ai_tags', 'meow_hot_tab_order'])
            .catch((e) => { console.error("Meow: loadData() sync storage 读取最终失败，使用空数据继续。", e); return {}; }),
        _safeStorageGet('local', ['meow_gallery', 'meow_scratchpad', 'meow_scratchpad_list_local', 'meow_2fa_accounts', 'meow_2fa_auto_fetch', 'meow_2fa_compute_mode', 'meow_2fa_sort_dir', 'meow_prompts'])
            .catch((e) => { console.error("Meow: loadData() local storage 读取最终失败，使用空数据继续。", e); return {}; })
    ]);

    // 提示词从 sync 迁移到 local（sync 有 8KB 单项限制，长提示词会存储失败）
    if (localData.meow_prompts) {
        myPrompts = localData.meow_prompts;
    } else if (syncData.meow_prompts) {
        myPrompts = syncData.meow_prompts;
        // 迁移到 local 并清理 sync 中的旧数据
        chrome.storage.local.set({ 'meow_prompts': myPrompts });
        chrome.storage.sync.remove('meow_prompts');
    }
    if (syncData.prompt_categories) promptCategories = syncData.prompt_categories;

    if (localData.meow_scratchpad_list_local) {
        myScratchList = localData.meow_scratchpad_list_local;
    } else if (syncData.meow_scratchpad_list) {
        myScratchList = syncData.meow_scratchpad_list;
    }

    if (syncData.meow_read_later) myReadLaterList = syncData.meow_read_later;
    if (syncData.meow_ai_tags) myAiTags = syncData.meow_ai_tags;
    if (localData.meow_gallery) myGalleryImages = localData.meow_gallery;
    my2faAccounts = localData.meow_2fa_accounts || [];
    faAutoFetch = localData.meow_2fa_auto_fetch || false;
    faComputeMode = localData.meow_2fa_compute_mode === 'cloud' ? 'cloud' : 'local';
    faSortDir = localData.meow_2fa_sort_dir === 'desc' ? 'desc' : 'asc';
}

function saveData() {
    chrome.storage.sync.set({
        'prompt_categories': promptCategories,
        'meow_read_later': myReadLaterList,
        'meow_ai_tags': myAiTags
    });
    chrome.storage.local.set({
        'meow_prompts': myPrompts,
        'meow_gallery': myGalleryImages,
        'meow_scratchpad_list_local': myScratchList,
        'meow_2fa_accounts': my2faAccounts
    });
}

// ================== 辅助函数 ==================
function openIpToolsAndQuery() {
    const toolsBtn = document.querySelector('.tab-btn[data-target="tools"]');
    if (toolsBtn) {
        toolsBtn.click();
    }
    setTimeout(() => {
        const ipCard = document.querySelector('#view-tools [data-tool-id="tool-ip"]');
        if (ipCard && ipCard.classList.contains('collapsed')) {
            ipCard.classList.remove('collapsed');
        }
        if (ipCard && typeof syncToolboxOverviewActive === 'function') {
            syncToolboxOverviewActive(ipCard);
        }
        const queryBtn = document.getElementById('btn-ip-query');
        if (queryBtn) {
            queryBtn.click();
        }
    }, 100);
}

function switchToAiCollection() {
    const aiBtn = document.querySelector('.tab-btn[data-target="aicollection"]');
    if (aiBtn) {
        aiBtn.click();
    }
}

// ================== 保存/恢复上次活跃标签 ==================
function saveLastTab(target) {
    chrome.storage.local.set({ 'meow_last_tab': target });
}

// 显示指定的 Tab；传入 null/无效值时回退到 HTML 中默认激活的 Tab。
// 这一步是「保证面板可见」的关键：只有点击 Tab 才会移除对应 view 的 hidden 类。
function applyTabTarget(saved) {
    if (saved) {
        const targetBtn = document.querySelector(`.tab-btn[data-target="${saved}"]`);
        if (targetBtn) { targetBtn.click(); return; }
    }
    const defaultBtn = document.querySelector('.tab-btn.active') || document.querySelector('.tab-btn');
    if (defaultBtn) defaultBtn.click();
}

function restoreLastTab() {
    // 兜底看门狗：长时间未打开侧边栏时 Service Worker 可能仍处于休眠状态，
    // chrome.storage 的回调可能迟迟不返回（冷启动唤醒、重试等）。
    // 如果一直等它，就始终没有任何 view-content 被显示出来，首次绘制看到的
    // 就是空白面板。因此先立刻按默认 Tab 显示，storage 结果回来后再切换到上次的 Tab。
    let settled = false;
    const watchdog = setTimeout(() => {
        if (settled) return;
        console.warn('Meow: 恢复上次标签超时，先显示默认标签以保证面板可见。');
        applyTabTarget(null);
    }, 1200);

    try {
        chrome.storage.local.get(['meow_last_tab'], (result) => {
            if (chrome.runtime.lastError) {
                console.warn('Meow: 读取 meow_last_tab 失败：', chrome.runtime.lastError.message);
                settled = true;
                clearTimeout(watchdog);
                applyTabTarget(null);
                return;
            }
            settled = true;
            clearTimeout(watchdog);
            applyTabTarget(result && result.meow_last_tab);
        });
    } catch (err) {
        console.warn('Meow: restoreLastTab 访问 storage 失败：', err);
        clearTimeout(watchdog);
        applyTabTarget(null);
    }
}

// ================== 侧边栏顶部 Tab 拖拽排序 ==================
function saveSpTabOrder() {
    const tabGroup = document.querySelector('.tab-group');
    if (!tabGroup) return;
    const tabs = tabGroup.querySelectorAll('.tab-btn');
    const order = Array.from(tabs).map(t => t.dataset.target);
    chrome.storage.local.set({ 'meow_sp_tab_order': order });
}

function restoreSpTabOrder() {
    const tabGroup = document.querySelector('.tab-group');
    if (!tabGroup) return;
    chrome.storage.local.get(['meow_sp_tab_order'], (result) => {
        const order = result.meow_sp_tab_order;
        if (!order || !Array.isArray(order) || order.length === 0) return;
        const currentTabs = Array.from(tabGroup.querySelectorAll('.tab-btn'));
        const currentOrder = currentTabs.map(t => t.dataset.target);
        if (JSON.stringify(order) === JSON.stringify(currentOrder)) return;
        const tabMap = {};
        currentTabs.forEach(t => { tabMap[t.dataset.target] = t; });

        // 保存顺序中仍然存在的标签 key（去重）
        const savedKeys = order.filter((k, i) => order.indexOf(k) === i && tabMap[k]);

        // 将保存顺序中没有的新标签，按其默认 HTML 顺序中的相邻位置插入，
        // 避免新增标签被推到最前面（如注册码管理等新 Tab）。
        const merged = [...savedKeys];
        currentOrder.forEach(key => {
            if (savedKeys.includes(key)) return;
            const idx = currentOrder.indexOf(key);
            let leftKey = null;
            for (let i = idx - 1; i >= 0; i--) {
                if (savedKeys.includes(currentOrder[i])) { leftKey = currentOrder[i]; break; }
            }
            let rightKey = null;
            for (let i = idx + 1; i < currentOrder.length; i++) {
                if (savedKeys.includes(currentOrder[i])) { rightKey = currentOrder[i]; break; }
            }
            if (leftKey !== null) {
                merged.splice(merged.indexOf(leftKey) + 1, 0, key);
            } else if (rightKey !== null) {
                merged.splice(merged.indexOf(rightKey), 0, key);
            } else {
                merged.push(key);
            }
        });

        merged.forEach(tabKey => {
            if (tabMap[tabKey]) tabGroup.appendChild(tabMap[tabKey]);
        });
    });
}

function initSpTabDragSort() {
    const tabGroup = document.querySelector('.tab-group');
    if (!tabGroup) return;
    const tabs = tabGroup.querySelectorAll('.tab-btn');
    let dragSrcEl = null;
    tabs.forEach(tab => {
        tab.draggable = true;
        tab.addEventListener('dragstart', (e) => {
            dragSrcEl = tab;
            tab.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', tab.dataset.target);
        });
        tab.addEventListener('dragend', () => {
            tab.classList.remove('dragging');
            tabGroup.querySelectorAll('.tab-btn').forEach(t => t.classList.remove('drag-over'));
            dragSrcEl = null;
        });
        tab.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            tab.classList.add('drag-over');
        });
        tab.addEventListener('dragleave', () => {
            tab.classList.remove('drag-over');
        });
        tab.addEventListener('drop', (e) => {
            e.preventDefault();
            e.stopPropagation();
            tab.classList.remove('drag-over');
            if (!dragSrcEl || dragSrcEl === tab) return;
            const allTabs = tabGroup.querySelectorAll('.tab-btn');
            const srcIdx = Array.from(allTabs).indexOf(dragSrcEl);
            const tgtIdx = Array.from(allTabs).indexOf(tab);
            if (srcIdx < 0 || tgtIdx < 0) return;
            if (srcIdx < tgtIdx) tabGroup.insertBefore(dragSrcEl, tab.nextSibling);
            else tabGroup.insertBefore(dragSrcEl, tab);
            saveSpTabOrder();
        });
    });
}

// ================== 全部分类选择面板逻辑 ==================
function renderFullCatPanel() {
    fullCatGrid.innerHTML = '';
    const labelAll = meowI18n.lang.startsWith('zh') ? '全部' : 'All';

    const allItem = document.createElement('div');
    const isAllActive = (currentFilter === 'all');
    allItem.className = 'full-cat-item' + (isAllActive ? ' active' : '');
    allItem.innerHTML = '<span>' + labelAll + '</span>' + (isAllActive ? '<span class="mi fa-regular fa-circle-check"></span>' : '');
    allItem.addEventListener('click', function() { selectCategoryAndClose('all'); });
    fullCatGrid.appendChild(allItem);

    promptCategories.forEach(function(cat) {
        const item = document.createElement('div');
        const isActive = (currentFilter === cat.id);
        item.className = 'full-cat-item' + (isActive ? ' active' : '');
        item.innerHTML = '<span>' + escapeHtml(cat.name) + '</span>' + (isActive ? '<span class="mi fa-regular fa-circle-check"></span>' : '');
        item.addEventListener('click', function() { selectCategoryAndClose(cat.id); });
        fullCatGrid.appendChild(item);
    });
}

function selectCategoryAndClose(catId) {
    currentFilter = catId;
    renderFilters();
    renderPromptList();
    fullCatModal.classList.add('hidden');
    const activeBtn = filterContainer.querySelector('.filter-btn[data-id="' + catId + '"]');
    if (activeBtn) activeBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
}

// ================== 分类管理 ==================
function renderCatManager() {
    catManageList.innerHTML = '';
    promptCategories.forEach(function(cat, index) {
        const div = document.createElement('div');
        div.className = 'cat-item-row';
        div.draggable = true;
        div.dataset.index = index;
        div.innerHTML = '<span class="mi drag-handle fa-regular fa-grip-dots-vertical"></span><span class="cat-name" title="Rename">' + escapeHtml(cat.name) + '</span><div class="cat-actions"><span class="mi cat-del-btn fa-regular fa-trash-can" title="Delete"></span></div>';

        div.querySelector('.cat-name').addEventListener('click', function(e) {
            e.preventDefault(); e.stopPropagation();
            const newName = prompt('Rename "' + cat.name + '":', cat.name);
            if (newName && newName.trim()) { promptCategories[index].name = newName.trim(); saveData(); renderCatManager(); renderCategories(); renderFilters(); renderPromptList(); }
        });

        div.querySelector('.cat-del-btn').addEventListener('click', async function(e) {
            e.stopPropagation(); if (promptCategories.length <= 1) { showToast("Keep at least one"); return; }
            if (await showConfirmDialog({ message: meowI18n.t('msg_confirm_del'), type: 'danger' })) { promptCategories.splice(index, 1); if(currentFilter === cat.id) currentFilter = 'all'; saveData(); renderCatManager(); renderCategories(); renderFilters(); renderPromptList(); }
        });

        div.addEventListener('dragstart', function(e) { div.classList.add('dragging'); dragSrcIndex = index; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', index); });
        div.addEventListener('dragend', function() { div.classList.remove('dragging'); document.querySelectorAll('.cat-item-row').forEach(row => row.classList.remove('drag-over')); });
        div.addEventListener('dragover', function(e) { e.preventDefault(); div.classList.add('drag-over'); });
        div.addEventListener('dragleave', function() { div.classList.remove('drag-over'); });
        div.addEventListener('drop', function(e) {
            e.stopPropagation(); e.preventDefault();
            const dragDestIndex = index;
            if (dragSrcIndex !== null && dragSrcIndex !== dragDestIndex) {
                const itemToMove = promptCategories[dragSrcIndex];
                promptCategories.splice(dragSrcIndex, 1);
                promptCategories.splice(dragDestIndex, 0, itemToMove);
                saveData(); renderCatManager(); renderCategories(); renderFilters();
            }
            return false;
        });
        catManageList.appendChild(div);
    });
}

// ================== 初始化入口 ==================
async function initSidepanel() {
    // === 0. 国际化与数据加载互不依赖，先并发发起，少等一轮 storage round-trip ===
    // 国际化失败不应阻塞后续渲染，仍可使用默认中文文案
    const i18nReady = (async () => {
        try {
            if (window.meowI18n) {
                await window.meowI18n.init();
            }
        } catch (err) {
            console.error("Meow: i18n init failed, continue with defaults.", err);
        }
    })();
    // loadData 内部已做重试与容错；即使最终失败也继续渲染空数据界面
    const dataReady = loadData().catch((err) => {
        console.error("Meow: loadData() failed during initSidepanel, UI will render with empty data.", err);
    });

    await i18nReady;

    // === 1. 建立与后台的长连接 (实现 Toggle 关闭功能) ===
    // 即使连接失败也不影响侧边栏正常使用
    try {
        chrome.windows.getCurrent((win) => {
            if (win) {
                const port = chrome.runtime.connect({ name: 'meow-sidepanel-connection' });
                port.postMessage({ type: 'init', windowId: win.id });

                port.onMessage.addListener((msg) => {
                    if (msg.action === 'close-panel') {
                        window.close();
                    }
                    if (msg.action === 'open-ip-tools') {
                        openIpToolsAndQuery();
                    }
                    if (msg.action === 'open-ai-collection') {
                        switchToAiCollection();
                    }
                });
            }
        });
    } catch (err) {
        console.error("Meow: Failed to connect to background service worker.", err);
    }

    // === 1.5 自动聚焦 ===
    document.addEventListener('mouseenter', () => {
        window.focus();
        document.body.focus();
        console.log("Meow Sidepanel: Focused on mouseenter");
    });

    // 检查是否需要自动打开 IP 工具或 AI 合集
    chrome.storage.local.get(['meow_open_ip_tools', 'meow_open_ai_collection'], (result) => {
        if (result.meow_open_ip_tools) {
            chrome.storage.local.remove('meow_open_ip_tools');
            setTimeout(() => {
                openIpToolsAndQuery();
            }, 300);
        }
        if (result.meow_open_ai_collection) {
            chrome.storage.local.remove('meow_open_ai_collection');
            setTimeout(() => {
                switchToAiCollection();
            }, 300);
        }
    });

    // === 初始化加载 ===
    // 长时间未打开侧边栏时，Service Worker 可能已休眠，
    // chrome.storage 首次唤醒偶发超时/连接断开，loadData 内部已加重试与容错。
    // 即便 loadData 最终仍失败，也要保证 UI 基础逻辑（Tab 恢复等）不被跳过。
    await dataReady;

    // 将后续渲染拆分为独立 try/catch 块，单点失败不阻塞后续
    try {
        renderCategories();
        renderFilters();
        renderPromptList();
        renderScratchList();
        renderReadLaterList();
        renderGallery();
    } catch (err) {
        console.error("Meow: render functions failed.", err);
    }

    try {
        setupConverterLogic();
        setupGoldPriceTool();
        setupStringTool();
        setupQRTool();
        setupToolboxOverview();
        setupToolCardToggle();
        setupToolCardDrag();
        setupToolCopyButtons();
        applySavedToolOrder();
    } catch (err) {
        console.error("Meow: tools setup failed.", err);
    }

    try {
        setup2FALogic();
        setupAILogic();
        setupServerLogic();
        setupRegCodeLogic();
    } catch (err) {
        console.error("Meow: module setup failed.", err);
    }

    try {
        addPasteHandler(scratchModalInput);
    } catch (err) {
        console.error("Meow: paste handler setup failed.", err);
    }

    // === 初始化热榜Tab排序 ===
    try {
        applySavedHotTabOrder();
    } catch (err) {
        console.error("Meow: applySavedHotTabOrder failed.", err);
    }

    // === 热榜数据改为切到热榜 Tab 时再拉取（见 tab 点击逻辑） ===
    // 原来每次打开侧边栏都会无条件请求 60s 接口，即使用户停在其他 Tab，
    // 白白占用首屏带宽，弱网下还会让网络请求互相拖延。

    // === 搜索监听（在此注册以确保 render 函数已定义）===
    try {
        searchPromptsInput.addEventListener('input', renderPromptList);
        searchScratchInput.addEventListener('input', renderScratchList);
        searchReadLaterInput.addEventListener('input', renderReadLaterList);
    } catch (err) {
        console.error("Meow: search listener setup failed.", err);
    }

    // === 初始化编辑器（JSON / Markdown）===
    try {
        if (typeof initEditor === 'function') initEditor();
    } catch (err) {
        console.error("Meow: initEditor failed.", err);
    }

    // === 恢复顶部 Tab 排序 ===
    try {
        restoreSpTabOrder();
    } catch (err) {
        console.error("Meow: restoreSpTabOrder failed.", err);
    }

    // === 初始化顶部 Tab 拖拽排序 ===
    try {
        initSpTabDragSort();
    } catch (err) {
        console.error("Meow: initSpTabDragSort failed.", err);
    }

    // === 恢复上次停留的标签页 ===
    // 此步骤非常关键：它负责切换显示对应的 view-content。
    // 即使前面的渲染都失败了，这一步也要执行，否则所有 view 都是 hidden。
    try {
        restoreLastTab();
    } catch (err) {
        console.error("Meow: restoreLastTab failed, fallback to default active tab.", err);
        // 兜底：直接点击默认激活的 tab 按钮，确保至少有一个视图显示
        try {
            const defaultBtn = document.querySelector('.tab-btn.active') || document.querySelector('.tab-btn');
            if (defaultBtn) defaultBtn.click();
        } catch (e) {
            console.error("Meow: fallback tab click also failed.", e);
        }
    }

    console.log("Meow Sidepanel: initSidepanel finished.");
}

// ================== Tab 切换逻辑 ==================
tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
        const target = btn.dataset.target;

        tabBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        saveLastTab(target);

        // 1. 隐藏所有视图
        [viewPrompts, viewScratchpad, viewReadLater, viewGallery, viewTools, viewHot, viewClock, viewAiCollection, view2fa, viewAiProvider, viewServers, viewRegCodes, viewEditor].forEach(el => {
            if(el) el.classList.add('hidden');
        });
        [filterSection.parentElement, toolsSection, readLaterTools].forEach(el => el.classList.add('hidden'));
        [searchGroupPrompts, searchGroupScratch, searchGroupReadLater].forEach(el => el.classList.add('hidden'));

        // 2. 重置底部及批量操作条
        bottomSection.classList.add('hidden');
        galleryControls.classList.add('hidden');
        [inputGroupGallery, inputGroupTools].forEach(el => { if (el) el.classList.add('hidden'); });

        // 如果离开2FA标签，清理定时器
        if (target !== '2fa') {
            Object.keys(faRefreshIntervals).forEach(id => {
                clearInterval(faRefreshIntervals[id]);
                clearTimeout(faRefreshIntervals[id + '_timeout']);
            });
            faRefreshIntervals = {};
        }

        if (target === 'prompts') {
            viewPrompts.classList.remove('hidden');
            filterSection.parentElement.classList.remove('hidden');
            searchGroupPrompts.classList.remove('hidden');
        } else if (target === 'scratchpad') {
            viewScratchpad.classList.remove('hidden');
            toolsSection.classList.remove('hidden');
            searchGroupScratch.classList.remove('hidden');
        } else if (target === 'readlater') {
            viewReadLater.classList.remove('hidden');
            readLaterTools.classList.remove('hidden');
            searchGroupReadLater.classList.remove('hidden');
        } else if (target === 'gallery') {
            viewGallery.classList.remove('hidden');
            galleryControls.classList.remove('hidden');
            bottomSection.classList.remove('hidden');
            inputGroupGallery.classList.remove('hidden');
            renderGallery();
        } else if (target === 'hot') {
            viewHot.classList.remove('hidden');
            const activeHotTab = document.querySelector('.hot-tab.active');
            if (activeHotTab) {
                fetchHotList(activeHotTab.dataset.source);
            }
        } else if (target === 'clock') {
            viewClock.classList.remove('hidden');
            startClockTicker();
        } else if (target === '2fa') {
            view2fa.classList.remove('hidden');
            render2FA();
        } else if (target === 'tools') {
            viewTools.classList.remove('hidden');
            checkAndInitIpTools();
        } else if (target === 'editor') {
            if (typeof onEditorTabShown === 'function') onEditorTabShown();
            viewEditor.classList.remove('hidden');
        } else if (target === 'servers') {
            viewServers.classList.remove('hidden');
            if (typeof renderServers === 'function') renderServers();
        } else if (target === 'regcodes') {
            viewRegCodes.classList.remove('hidden');
            if (typeof renderRegCodes === 'function') renderRegCodes();
        } else if (target === 'aicollection') {
            viewAiCollection.classList.remove('hidden');
            renderAiTags();
            loadDefaultAiTag();
        } else if (target === 'ai-provider') {
            viewAiProvider.classList.remove('hidden');
            if (typeof renderAIProviders === 'function') renderAIProviders();
        }
    });
});

// ================== 全部分类面板事件 ==================
openFullCatBtn.addEventListener('click', function() { renderFullCatPanel(); fullCatModal.classList.remove('hidden'); });
closeFullCatModal.addEventListener('click', function() { fullCatModal.classList.add('hidden'); });
fullCatModal.addEventListener('click', function(e) { if (e.target === fullCatModal) fullCatModal.classList.add('hidden'); });

// ================== 分类管理事件 ==================
manageCatBtn.addEventListener('click', function() { renderCatManager(); catModal.classList.remove('hidden'); setTimeout(function() { newCatInput.focus(); }, 100); });
closeCatModal.addEventListener('click', function() { catModal.classList.add('hidden'); });

if (newCatInput) {
    newCatInput.addEventListener('keydown', function(e) { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addNewCatBtn.click(); } });
}

addNewCatBtn.addEventListener('click', function() {
    const name = newCatInput.value.trim(); if (!name) return;
    if (promptCategories.some(function(c) { return c.name === name; })) { showToast("Name exists"); return; }
    const id = 'cat_' + Date.now(); promptCategories.push({ id: id, name: name }); saveData();
    newCatInput.value = ''; renderCatManager(); renderCategories(); renderFilters(); categorySelect.value = id;
    setTimeout(function() { if(catManageList.lastElementChild) catManageList.lastElementChild.scrollIntoView({ behavior: 'smooth' }); }, 50);
});

// ================== 存储监听 ==================
chrome.storage.onChanged.addListener(function(changes, area) {
    if (area === 'local' && changes.meow_gallery) { loadData().then(renderGallery); return; }
    if (area === 'sync') {
        loadData().then(() => {
            renderCategories(); renderFilters(); renderPromptList(); renderReadLaterList();
            if (!catModal.classList.contains('hidden')) renderCatManager();
        });
    }
    if (area === 'local' && changes.meow_scratchpad_list_local) {
        myScratchList = changes.meow_scratchpad_list_local.newValue || [];
        renderScratchList();
    }
    if (area === 'local' && changes.meow_2fa_accounts) {
        my2faAccounts = changes.meow_2fa_accounts.newValue || [];
        if (!view2fa.classList.contains('hidden')) render2FA();
    }
    if (area === 'local' && changes.meow_2fa_compute_mode) {
        faComputeMode = changes.meow_2fa_compute_mode.newValue === 'cloud' ? 'cloud' : 'local';
        // 计算方式变化后需要按新方式重新取码并重建定时器
        if (!view2fa.classList.contains('hidden')) render2FA();
    }
});

// ================== 键盘与快捷键监听 ==================
document.addEventListener('keydown', function(e) {
    // Ctrl+S 在弹窗中保存内容
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        if (promptViewModal && !promptViewModal.classList.contains('hidden')) {
            e.preventDefault();
            promptViewSaveBtn.click();
        } else if (scratchEditModal && !scratchEditModal.classList.contains('hidden')) {
            e.preventDefault();
            scratchModalSaveBtn.click();
        }
    }
    // Alt+F1 切换标签页
    if (e.altKey && (e.code === 'F1' || e.key === 'F1')) {
        e.preventDefault();
        const tabs = Array.from(document.querySelectorAll('.tab-btn')), idx = tabs.findIndex(btn => btn.classList.contains('active'));
        tabs[(idx + 1) % tabs.length].click();
    }
    // Alt+F2 切换热榜竖向Tab
    if (e.altKey && (e.code === 'F2' || e.key === 'F2')) {
        e.preventDefault();
        const hotTabsList = Array.from(document.querySelectorAll('.hot-tab'));
        if (hotTabsList.length > 0) {
            const activeIdx = hotTabsList.findIndex(tab => tab.classList.contains('active'));
            const nextIdx = (activeIdx + 1) % hotTabsList.length;
            hotTabsList[nextIdx].click();
        }
    }
    // Alt+I 打开 IP 工具并查询
    if (e.altKey && (e.code === 'KeyI' || e.key === 'i' || e.key === 'I')) {
        e.preventDefault();
        openIpToolsAndQuery();
    }
    if (e.shiftKey) {
        const isUp = e.key === 'ArrowUp', isDown = e.key === 'ArrowDown';
        if (!isUp && !isDown) return;
        const activeEl = document.activeElement;
        const isInputFocus = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.getAttribute('contenteditable') === 'true');
        if (isInputFocus) return;

        const onScratchpad = !viewScratchpad.classList.contains('hidden');
        if (onScratchpad) {
            if (isUp) {
                e.preventDefault();
                if (typeof openScratchCreateModal === 'function') openScratchCreateModal();
            } else if (scratchEditModal && !scratchEditModal.classList.contains('hidden')) {
                e.preventDefault();
                if (typeof closeScratchEditModal === 'function') closeScratchEditModal();
            }
        }
    }
});
