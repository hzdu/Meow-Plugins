// popup-ai.js - AI Provider + AI Setting
// 此文件由 popup.js 拆分而来，请勿手动修改源文件 popup.js

// === AI Provider 模块 ===
function saveAIProviders() {
    chrome.storage.local.set({ 'meow_ai_providers': myAiProviders });
}

// ===== AI Provider 卡片拖拽排序 =====
// 交互与侧边栏「AI Provider」/「服务器管理」卡片完全一致：
//   · 只有标题栏(.ai-card-header)是拖拽手柄，卡片内容区不参与拖拽，
//     Base URL / Model / API Key 仍可正常点击复制与拖选；
//   · 拖拽期间被拖卡片脱离文档流、紧贴指针移动，原位由等高虚线占位块顶替，
//     占位块逐格移动实时指示松手后的落点；
//   · 其它卡片通过 FLIP 位移补间平滑让位。
// 事件用委托只绑一次：renderAIProviders 会重建所有卡片，逐卡绑定会重复注册。
function setupAIProviderCardDrag() {
    if (!aiList || typeof setupCardDragSort !== 'function') return;
    setupCardDragSort({
        container: aiList,
        cardSelector: '.ai-card',
        headerSelector: '.ai-card-header',
        handleClass: 'ai-card-drag-handle',
        // 弹出窗口用的是 Material Icons，而不是侧边栏的 Font Awesome
        handleIconClass: 'material-icons',
        handleText: 'drag_indicator',
        ignoreSelector: '.ai-card-actions .material-icons, .ai-official-link',
        placeholderClass: 'ai-drop-placeholder',
        boundKey: 'aiDragBound',
        onReorder: function (visibleIds) {
            // 被筛选隐藏的卡片只是 display:none，仍在 DOM 里且没有参与让位，
            // 因此按“可见卡片的新顺序填回原来的可见槽位”，隐藏项保持原位不动。
            const domCards = Array.from(aiList.querySelectorAll('.ai-card'));
            const visible = domCards.filter(c => c.style.display !== 'none').map(c => String(c.dataset.id));
            const visibleSet = new Set(visible);

            const providerById = new Map(myAiProviders.map(p => [String(p.id), p]));
            let vi = 0;
            const newOrder = myAiProviders.map(p => {
                if (!visibleSet.has(String(p.id))) return p;
                return providerById.get(visible[vi++]) || p;
            });

            const changed = newOrder.some((p, i) => p !== myAiProviders[i]);
            if (!changed) return;
            myAiProviders = newOrder;
            saveAIProviders();
            renderAIProviders();
        }
    });
}

function renderAIProviders() {
    if (!aiList) { console.error('ai-list element not found'); return; }
    if (!aiEmpty) { console.error('ai-empty element not found'); return; }
    aiList.innerHTML = '';

    const filterText = (aiFilterInput ? aiFilterInput.value.trim().toLowerCase() : '');

    if (myAiProviders.length === 0) {
        aiEmpty.querySelector('p').innerHTML = meowI18n.t('ai_empty') ? '' : '暂无 AI Provider<br>点击上方 + 添加';
        aiEmpty.classList.remove('hidden');
        setupAIProviderCardDrag();
        return;
    }

    let hasVisible = false;

    myAiProviders.forEach((provider) => {
        // 过滤：匹配标题或 Model
        let matchFilter = true;
        if (filterText) {
            const title = (provider.title || '').toLowerCase();
            const models = Array.isArray(provider.models) ? provider.models : (provider.model ? [provider.model] : []);
            const modelsStr = models.join(' ').toLowerCase();
            matchFilter = title.includes(filterText) || modelsStr.includes(filterText);
        }

        const card = document.createElement('div');
        card.className = 'ai-card';
        card.dataset.id = provider.id;

        // 兼容旧数据：单个 baseUrl 字符串 → 转为数组
        const urls = Array.isArray(provider.baseUrls) ? provider.baseUrls : (provider.baseUrl ? [provider.baseUrl] : []);
        const models = Array.isArray(provider.models) ? provider.models : (provider.model ? [provider.model] : []);
        const safeKey = escapeHtml(provider.key);
        const nameDisplay = provider.title ? escapeHtml(provider.title) : (urls.length > 0 ? escapeHtml(urls[0].replace(/^https?:\/\//, '').split('/')[0] || urls[0]) : 'AI Provider');
        const maskedKey = safeKey.length > 8 ? safeKey.slice(0, 4) + '••••' + safeKey.slice(-4) : '••••••••';

        const urlsHtml = urls.map((url, i) =>
            `<div class="ai-card-url" data-idx="${i}" title="点击复制 Base URL"><span class="material-icons">link</span>${escapeHtml(url)}</div>`
        ).join('');

        const modelsHtml = models.map((m, i) =>
            `<div class="ai-card-model" data-idx="${i}" title="点击复制 Model"><span class="material-icons">smart_toy</span><span class="badge">${escapeHtml(m)}</span></div>`
        ).join('');

        const apiType = normalizeAIProviderApiType(provider);
        const typeLabel = apiType === 'anthropic' ? 'Anthropic' : apiType === 'openai-responses' ? 'OpenAI Responses' : 'OpenAI Chat Completions';
        const typeIcon = apiType === 'anthropic' ? 'history' : 'api';
        const officialLink = provider.officialUrl ? escapeHtml(provider.officialUrl) : '';
        const hasNote = provider.note && provider.note.trim();

        card.innerHTML = `
            <div class="ai-card-header">
                <span class="material-icons ai-card-toggle">expand_more</span>
                <span class="ai-card-name">${nameDisplay}</span>
                <div class="ai-card-actions">
                    <span class="material-icons ai-apply-btn" title="应用到 AI Setting" style="font-size:16px;color:#8b5cf6;">play_arrow</span>
                    ${hasNote ? `<span class="material-icons ai-note-btn" title="查看备注">description</span>` : ''}
                    ${officialLink ? `<a class="ai-official-link" href="${officialLink}" target="_blank" title="打开官网"><span class="material-icons">open_in_new</span></a>` : ''}
                    <span class="material-icons ai-edit-btn" data-id="${provider.id}">edit</span>
                    <span class="material-icons ai-del-btn" data-id="${provider.id}">close</span>
                </div>
            </div>
            <div class="ai-card-body" style="display:none">
                <div class="ai-card-type-row" title="${typeLabel}">
                    <span class="material-icons">${typeIcon}</span>
                    <span class="badge type-badge">${typeLabel}</span>
                </div>
                ${urlsHtml}
                <div class="ai-card-key-row" title="点击复制 API Key">
                    <span class="material-icons">key</span>
                    <span class="ai-card-key-masked">${maskedKey}</span>
                </div>
                ${modelsHtml}
            </div>
        `;

        // 点击卡片头部切换展开/收起
        card.querySelector('.ai-card-header').addEventListener('click', function(e) {
            // 如果点击的是操作按钮（edit/del），不触发切换（它们有 stopPropagation）
            if (e.target.closest('.ai-card-drag-handle, .ai-card-actions, .ai-official-link')) return;
            const body = card.querySelector('.ai-card-body');
            const toggle = card.querySelector('.ai-card-toggle');
            const isExpanded = card.classList.toggle('expanded');
            body.style.display = isExpanded ? '' : 'none';
            toggle.textContent = isExpanded ? 'expand_less' : 'expand_more';
        });

        card.querySelectorAll('.ai-card-url').forEach(el => {
            el.addEventListener('click', function() {
                const idx = parseInt(this.dataset.idx);
                copyToClipboard(urls[idx]);
            });
        });

        card.querySelector('.ai-card-key-row').addEventListener('click', function() {
            copyToClipboard(provider.key);
        });

        card.querySelectorAll('.ai-card-model').forEach(el => {
            el.addEventListener('click', function() {
                const idx = parseInt(this.dataset.idx);
                copyToClipboard(models[idx]);
            });
        });

        card.querySelector('.ai-edit-btn').addEventListener('click', function(e) {
            e.stopPropagation();
            openAIModal(provider);
        });

        card.querySelector('.ai-apply-btn').addEventListener('click', function(e) {
            e.stopPropagation();
            applyProviderToAISetting(provider);
        });

        const noteBtn = card.querySelector('.ai-note-btn');
        if (noteBtn) {
            noteBtn.addEventListener('click', function(e) {
                e.stopPropagation();
                if (aiNoteViewerContent && provider.note) {
                    aiNoteViewerContent.textContent = provider.note;
                }
                if (aiNoteViewer) {
                    aiNoteViewer.classList.remove('hidden');
                    aiNoteViewer.classList.add('visible');
                }
            });
        }

        card.querySelector('.ai-del-btn').addEventListener('click', async function(e) {
            e.stopPropagation();
            if (await showConfirmDialog({ message: meowI18n.t('ai_msg_confirm_delete') || '确定删除此 AI Provider？', type: 'danger' })) {
                myAiProviders = myAiProviders.filter(p => p.id !== provider.id);
                saveAIProviders();
                renderAIProviders();
                showToast(meowI18n.t('ai_msg_deleted') || '已删除');
            }
        });

        // 拖拽排序见 setupAIProviderCardDrag()：标题栏是拖拽手柄，事件统一在列表上委托

        aiList.appendChild(card);

        if (!matchFilter) {
            card.style.display = 'none';
        } else {
            hasVisible = true;
        }
    });

    // 过滤后有匹配结果？显示/隐藏空状态
    if (hasVisible) {
        aiEmpty.classList.add('hidden');
    } else if (myAiProviders.length > 0) {
        aiEmpty.querySelector('p').innerHTML = meowI18n.t('ai_empty_search') || '无匹配结果';
        aiEmpty.classList.remove('hidden');
    }

    setupAIProviderCardDrag();
}

function openAIModal(provider) {
    editingAiId = null;
    aiTitleInput.value = '';
    aiTypeInput.value = 'openai';
    aiOfficialInput.value = '';
    aiUrlInput.value = '';
    aiKeyInput.value = '';
    aiModelInput.value = '';
    aiNoteInput.value = '';
    aiDeleteBtn.classList.add('hidden');

    if (provider) {
        editingAiId = provider.id;
        aiModalTitle.textContent = meowI18n.t('ai_btn_edit') || '编辑 Provider';
        aiTitleInput.value = provider.title || '';
        aiTypeInput.value = normalizeAIProviderApiType(provider);
        aiOfficialInput.value = provider.officialUrl || '';
        const urls = Array.isArray(provider.baseUrls) ? provider.baseUrls : (provider.baseUrl ? [provider.baseUrl] : []);
        aiUrlInput.value = urls.join('\n');
        aiKeyInput.value = provider.key;
        const models = Array.isArray(provider.models) ? provider.models : (provider.model ? [provider.model] : []);
        aiModelInput.value = models.join('\n');
        aiNoteInput.value = provider.note || '';
        aiDeleteBtn.classList.remove('hidden');
    } else {
        aiModalTitle.textContent = meowI18n.t('ai_btn_add') || '添加 Provider';
    }

    aiModal.classList.remove('hidden');
    aiModal.classList.add('visible');
    setTimeout(() => aiUrlInput.focus(), 100);
}

function closeAIModal() {
    aiModal.classList.add('hidden');
    aiModal.classList.remove('visible');
}

function exportAIProviders() {
    if (!myAiProviders || myAiProviders.length === 0) {
        showToast('没有可导出的 Provider');
        return;
    }
    const data = myAiProviders.map(p => ({
        title: p.title || '',
        apiType: normalizeAIProviderApiType(p),
        officialUrl: p.officialUrl || '',
        baseUrls: Array.isArray(p.baseUrls) ? p.baseUrls : (p.baseUrl ? [p.baseUrl] : []),
        key: p.key,
        models: Array.isArray(p.models) ? p.models : (p.model ? [p.model] : []),
        note: p.note || ''
    }));
    const content = JSON.stringify(data, null, 2);
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ai-provider-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast(`已导出 ${data.length} 个 Provider`);
}

function importAIProviders() {
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.json';
    fileInput.addEventListener('change', function() {
        const file = fileInput.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = function(e) {
            try {
                const imported = JSON.parse(e.target.result);
                if (!Array.isArray(imported)) throw new Error('格式错误');
                let added = 0, skipped = 0;
                imported.forEach(item => {
                    if (!item.baseUrls || item.baseUrls.length === 0 || !item.key) {
                        skipped++;
                        return;
                    }
                    const exists = myAiProviders.some(p => p.key === item.key);
                    if (exists) { skipped++; return; }
                    myAiProviders.push({
                        id: Date.now() + added,
                        title: item.title || '',
                        apiType: normalizeAIProviderApiType(item),
                        officialUrl: item.officialUrl || '',
                        baseUrls: item.baseUrls,
                        key: item.key,
                        models: item.models || [],
                        note: item.note || ''
                    });
                    added++;
                });
                if (added > 0) {
                    saveAIProviders();
                    renderAIProviders();
                    showToast(`成功导入 ${added} 个 Provider` + (skipped > 0 ? `，跳过 ${skipped} 个` : ''));
                } else {
                    showToast('未导入任何 Provider' + (skipped > 0 ? `（跳过 ${skipped} 个）` : ''));
                }
            } catch (err) {
                showToast('导入失败：文件格式错误');
            }
            fileInput.value = '';
        };
        reader.readAsText(file);
    });
    document.body.appendChild(fileInput);
    fileInput.click();
    setTimeout(() => fileInput.remove(), 1000);
}

// ================== 获取模型列表（AI Provider） ==================
// 模型选择弹窗状态：[{ id, source, existing, checked }]
let aiModelSelectEntries = [];
let aiModelSelectSearch = '';

function setAiModelFetchStatus(text, type) {
    if (!aiProviderModelFetchStatus) return;
    if (!text) {
        aiProviderModelFetchStatus.textContent = '';
        aiProviderModelFetchStatus.style.display = 'none';
        return;
    }
    aiProviderModelFetchStatus.textContent = text;
    aiProviderModelFetchStatus.className = 'ai-provider-fetch-status' + (type === 'error' ? ' error' : type === 'ok' ? ' ok' : '');
    aiProviderModelFetchStatus.style.display = 'block';
}

// 由 Base URL 推导 models 端点候选（依次尝试，取第一个成功返回的）
function buildModelsEndpointCandidates(rawUrl, apiType) {
    let b = (rawUrl || '').trim().replace(/\/+$/, '');
    if (!b) return [];
    // 用户已直接粘贴了 models 端点
    if (/\/models?$/i.test(b)) return [b];
    // 去掉可能粘贴的完整请求端点
    b = b.replace(/\/(chat\/completions|responses|messages)$/i, '');
    // 末尾已有版本段（/v1、/v2…）时按同版本补 /models，否则按 /v1 补，避免拼出 /v2/v1/models
    const hasVersion = /\/v\d+[a-z0-9.]*$/i.test(b);
    const list = [hasVersion ? b + '/models' : b + '/v1/models'];
    if (!hasVersion && apiType !== 'anthropic') list.push(b + '/models');
    return [...new Set(list)];
}

function buildModelsRequestHeaders(apiType, key) {
    if (apiType === 'anthropic') {
        return { 'x-api-key': key || '', 'anthropic-version': '2023-06-01' };
    }
    return { 'Authorization': 'Bearer ' + (key || '') };
}

function extractModelIdsFromJson(json) {
    if (!json || typeof json !== 'object') return [];
    let arr = null;
    if (Array.isArray(json)) {
        arr = json;
    } else {
        arr = Array.isArray(json.data) ? json.data
            : (Array.isArray(json.models) ? json.models
                : (Array.isArray(json.model) ? json.model
                    : (Array.isArray(json.list) ? json.list : null)));
    }
    const ids = [];
    if (arr) {
        arr.forEach(function(it) {
            if (it == null) return;
            if (typeof it === 'string') { if (it) ids.push(it); return; }
            if (typeof it === 'object') {
                let val = it.id || it.name || it.model || it.key || it.slug;
                if (typeof val === 'string' && val) ids.push(val);
                else if (typeof val === 'number') ids.push(String(val));
            }
        });
    } else if (json.id) {
        ids.push(String(json.id));
    }
    return ids;
}

// 针对单个 Base URL 获取模型（多候选地址，认证失败立即终止）
async function fetchModelsFromBase(baseUrl, apiType, key) {
    const candidates = buildModelsEndpointCandidates(baseUrl, apiType);
    if (candidates.length === 0) throw new Error('Base URL 无效');
    const headers = buildModelsRequestHeaders(apiType, key);
    let lastErr = new Error('获取失败');
    for (const endpoint of candidates) {
        const ctrl = new AbortController();
        const timer = setTimeout(function() { ctrl.abort(); }, 20000);
        try {
            const res = await fetch(endpoint, { method: 'GET', headers: headers, signal: ctrl.signal, credentials: 'omit' });
            if (res.status === 401 || res.status === 403) {
                throw new Error('认证失败 (' + res.status + ')');
            }
            if (!res.ok) {
                const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 160);
                lastErr = new Error('HTTP ' + res.status + (detail ? ' ' + detail : ''));
                continue;
            }
            const text = await res.text();
            let json = null;
            try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
            const ids = extractModelIdsFromJson(json);
            if (ids.length) return ids;
            lastErr = new Error('返回数据中没有模型');
        } catch (e) {
            if (e && e.name === 'AbortError') { lastErr = new Error('请求超时'); break; }
            if (e && /认证失败/.test(e.message)) throw e;
            lastErr = e || lastErr;
        } finally {
            clearTimeout(timer);
        }
    }
    throw lastErr;
}

// 点击“获取模型”：对每个 Base URL 并行获取，汇总后弹出选择框
async function handleFetchProviderModels() {
    if (!aiProviderFetchModelsBtn || !aiUrlInput || !aiKeyInput || !aiTypeInput) return;
    const apiType = aiTypeInput.value || 'openai';
    const urls = (aiUrlInput.value || '').split('\n').map(function(s) { return s.trim(); }).filter(Boolean);
    const key = (aiKeyInput.value || '').trim();

    if (urls.length === 0) { setAiModelFetchStatus('请先填写 Base URL', 'error'); aiUrlInput.focus(); return; }
    if (!key) { setAiModelFetchStatus('请先填写 API Key', 'error'); aiKeyInput.focus(); return; }

    const origHtml = aiProviderFetchModelsBtn.innerHTML;
    aiProviderFetchModelsBtn.disabled = true;
    aiProviderFetchModelsBtn.innerHTML = '<span class="material-icons" style="font-size:16px;vertical-align:middle;animation:spin 0.8s linear infinite;">autorenew</span> 获取中…';
    setAiModelFetchStatus(urls.length > 1 ? '正在获取模型…（共 ' + urls.length + ' 个 Base URL）' : '正在获取模型…');

    const foundMap = new Map();   // model id -> 来源 host（跨地址去重）
    const errors = [];
    await Promise.all(urls.map(function(u) {
        return fetchModelsFromBase(u, apiType, key).then(function(ids) {
            (ids || []).forEach(function(id) {
                if (id && !foundMap.has(id)) {
                    let host = u;
                    try { host = new URL(u).host; } catch (e) { host = u; }
                    foundMap.set(id, host);
                }
            });
        }).catch(function(e) {
            errors.push({ url: u, msg: (e && e.message) || '未知错误' });
        });
    }));

    aiProviderFetchModelsBtn.disabled = false;
    aiProviderFetchModelsBtn.innerHTML = origHtml;

    const ids = Array.from(foundMap.keys());
    if (ids.length === 0) {
        let text = '未获取到模型';
        if (errors.length) text += '：' + errors[0].msg + (errors.length > 1 ? '（另有 ' + (errors.length - 1) + ' 个地址失败）' : '');
        setAiModelFetchStatus(text, 'error');
        return;
    }
    const partial = errors.length ? '（' + errors.length + ' 个地址失败）' : '';
    setAiModelFetchStatus('成功获取 ' + ids.length + ' 个模型' + partial, 'ok');
    openAiProviderModelSelect(ids.map(function(id) { return { id: id, source: foundMap.get(id) }; }));
}

// ================== 模型多选弹窗（全量编辑 Model 字段） ==================
function openAiProviderModelSelect(found) {
    const existingSet = new Set((aiModelInput.value || '').split('\n').map(function(s) { return s.trim(); }).filter(Boolean));
    aiModelSelectEntries = found.map(function(f) {
        // 默认只勾选已在 Model 字段中的（=保留）；新获取默认不勾选，需手动勾选才添加
        return { id: f.id, source: f.source, existing: existingSet.has(f.id), checked: existingSet.has(f.id) };
    });
    // 每次打开重置过滤关键字
    aiModelSelectSearch = '';
    if (aiProviderModelSelectSearchInput) aiProviderModelSelectSearchInput.value = '';
    if (aiProviderModelSelectSource) {
        const existingCount = aiModelSelectEntries.filter(function(en) { return en.existing; }).length;
        const tip = '保存后 Model 字段将被替换为勾选的模型；未勾选的（含不在本次获取结果中的旧模型）会被清除';
        aiProviderModelSelectSource.title = tip;
        aiProviderModelSelectSource.textContent = existingCount > 0
            ? '共 ' + found.length + ' 个，其中 ' + existingCount + ' 个已在 Model'
            : '共 ' + found.length + ' 个模型';
    }
    renderAiProviderModelSelectList();
    if (aiProviderModelSelectModal) {
        aiProviderModelSelectModal.classList.remove('hidden');
        aiProviderModelSelectModal.classList.add('visible');
    }
}

function renderAiProviderModelSelectList() {
    if (!aiProviderModelSelectList) return;
    aiProviderModelSelectList.innerHTML = '';
    const q = aiModelSelectSearch.trim().toLowerCase();
    // 过滤只影响可见列表；勾选状态保存在 entries 里，不受过滤影响
    const visible = q
        ? aiModelSelectEntries.filter(function(en) {
            return en.id.toLowerCase().includes(q) || (en.source || '').toLowerCase().includes(q);
        })
        : aiModelSelectEntries;

    if (visible.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'ai-model-select-empty';
        empty.textContent = q ? '没有匹配的模型' : '无可用模型';
        aiProviderModelSelectList.appendChild(empty);
        updateAiProviderModelSelectCount();
        return;
    }

    visible.forEach(function(en) {
        const idx = aiModelSelectEntries.indexOf(en);
        const label = document.createElement('label');
        label.className = 'ai-model-select-item';

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.dataset.idx = String(idx);
        cb.checked = !!en.checked;
        cb.addEventListener('change', function() {
            if (aiModelSelectEntries[idx]) aiModelSelectEntries[idx].checked = cb.checked;
            updateAiProviderModelSelectCount();
        });
        label.appendChild(cb);

        const idSpan = document.createElement('span');
        idSpan.className = 'model-id';
        idSpan.textContent = en.id;
        label.appendChild(idSpan);

        if (en.source) {
            const srcSpan = document.createElement('span');
            srcSpan.className = 'model-src';
            srcSpan.textContent = en.source;
            label.appendChild(srcSpan);
        }
        if (en.existing) {
            const st = document.createElement('span');
            st.className = 'model-state';
            st.textContent = '已有';
            st.title = '已在 Model 字段中，取消勾选后将移除';
            label.appendChild(st);
        }
        aiProviderModelSelectList.appendChild(label);
    });
    updateAiProviderModelSelectCount();
}

function updateAiProviderModelSelectCount() {
    const n = aiModelSelectEntries.filter(function(en) { return en.checked; }).length;
    if (aiProviderModelSelectCount) aiProviderModelSelectCount.textContent = '已选 ' + n + ' 项';
    if (aiProviderModelSelectAddBtn) aiProviderModelSelectAddBtn.textContent = '保存 (' + n + ')';
}

function setAiProviderModelSelectAll(checked) {
    aiModelSelectEntries.forEach(function(en) { en.checked = checked; });
    renderAiProviderModelSelectList();
}

function closeAiProviderModelSelect() {
    if (aiProviderModelSelectModal) {
        aiProviderModelSelectModal.classList.add('hidden');
        aiProviderModelSelectModal.classList.remove('visible');
    }
    aiModelSelectEntries = [];
    aiModelSelectSearch = '';
}

// 应用勾选：勾选项即 Model 字段最终内容（全量替换，不在本次获取结果中的旧模型会被清除）
function confirmAiProviderModelSelectAdd() {
    if (!aiModelInput) return;
    // 从数据读取勾选状态（含被过滤隐藏的项）
    const result = aiModelSelectEntries.filter(function(en) { return en.checked; }).map(function(en) { return en.id; });
    const resultSet = new Set(result);

    const original = (aiModelInput.value || '').split('\n').map(function(s) { return s.trim(); }).filter(Boolean);
    const originalSet = new Set(original);
    const addedCount = result.filter(function(id) { return !originalSet.has(id); }).length;
    const removedCount = original.filter(function(m) { return !resultSet.has(m); }).length;

    aiModelInput.value = result.join('\n');
    closeAiProviderModelSelect();
    if (addedCount && removedCount) showToast('新增 ' + addedCount + ' 个 · 移除 ' + removedCount + ' 个');
    else if (addedCount) showToast('已添加 ' + addedCount + ' 个模型');
    else if (removedCount) showToast('已移除 ' + removedCount + ' 个模型');
    else showToast('Model 无变化');
    aiModelInput.focus();
}

// === AI Setting 模块 ===
function saveAISetting() {
    chrome.storage.local.set({ 'meow_ai_setting': myAiSetting });
}

async function loadAISetting() {
    try {
        const result = await chrome.storage.local.get(['meow_ai_setting']);
        myAiSetting = result.meow_ai_setting || { baseUrl: '', modelId: '', apiKey: '', autoProtocol: true };
        if (aiSettingBaseUrl) aiSettingBaseUrl.value = myAiSetting.baseUrl || '';
        if (aiSettingModelId) aiSettingModelId.value = myAiSetting.modelId || '';
        if (aiSettingApiKey) aiSettingApiKey.value = myAiSetting.apiKey || '';
        if (aiSettingAutoProtocol) aiSettingAutoProtocol.checked = myAiSetting.autoProtocol !== false;
    } catch (e) {
        console.error('AI Setting load error:', e);
        myAiSetting = { baseUrl: '', modelId: '', apiKey: '', autoProtocol: true };
    }
}

function showAISettingStatus(msg, isError) {
    if (!aiSettingStatus) return;
    aiSettingStatus.textContent = msg;
    aiSettingStatus.style.color = isError ? '#ef4444' : '#22c55e';
    setTimeout(() => { if (aiSettingStatus) aiSettingStatus.textContent = ''; }, 3000);
}

function openAISettingSelectModal(title, items, callback) {
    if (!aiSettingSelectModal || !aiSettingSelectTitle || !aiSettingSelectList) return;
    aiSettingSelectTitle.textContent = title;
    if (aiSettingSelectSearch) aiSettingSelectSearch.value = '';

    const renderItems = () => {
        const query = aiSettingSelectSearch ? aiSettingSelectSearch.value.trim().toLocaleLowerCase() : '';
        const filteredItems = items.filter(item => String(item).toLocaleLowerCase().includes(query));
        aiSettingSelectList.innerHTML = '';
        if (filteredItems.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'ai-setting-select-empty';
            empty.textContent = '没有匹配项';
            aiSettingSelectList.appendChild(empty);
            return;
        }
        filteredItems.forEach((item) => {
            const btn = document.createElement('button');
            btn.className = 'ai-setting-select-item';
            btn.textContent = item;
            btn.addEventListener('click', function() {
                closeAISettingSelectModalFn();
                callback(item);
            });
            aiSettingSelectList.appendChild(btn);
        });
    };

    if (aiSettingSelectSearch) aiSettingSelectSearch.oninput = renderItems;
    renderItems();
    aiSettingSelectModal.classList.remove('hidden');
    aiSettingSelectModal.classList.add('visible');
    if (aiSettingSelectSearch) aiSettingSelectSearch.focus();
}

function closeAISettingSelectModalFn() {
    if (aiSettingSelectModal) {
        aiSettingSelectModal.classList.add('hidden');
        aiSettingSelectModal.classList.remove('visible');
    }
}

/**
 * 将 AI Provider 的内容填入 AI Setting
 */
function applyProviderToAISetting(provider) {
    const urls = Array.isArray(provider.baseUrls) ? provider.baseUrls : (provider.baseUrl ? [provider.baseUrl] : []);
    const models = Array.isArray(provider.models) ? provider.models : (provider.model ? [provider.model] : []);

    // 处理 API Key（立即设置）
    if (provider.key && aiSettingApiKey) {
        aiSettingApiKey.value = provider.key;
    }

    // 收集需要弹窗选择的项目（按顺序：先 URL 后 Model）
    const selections = [];

    // 处理 Base URL
    if (urls.length === 0) {
        if (aiSettingBaseUrl) aiSettingBaseUrl.value = '';
    } else if (urls.length === 1) {
        if (aiSettingBaseUrl) aiSettingBaseUrl.value = urls[0];
    } else {
        // 多个 URL，稍后弹窗选择
        selections.push({
            title: '选择 Base URL',
            items: urls,
            apply: function(selected) { if (aiSettingBaseUrl) aiSettingBaseUrl.value = selected; }
        });
    }

    // 处理 Model
    if (models.length === 0) {
        if (aiSettingModelId) aiSettingModelId.value = '';
    } else if (models.length === 1) {
        if (aiSettingModelId) aiSettingModelId.value = models[0];
    } else {
        // 多个 Model，稍后弹窗选择
        selections.push({
            title: '选择 Model',
            items: models,
            apply: function(selected) { if (aiSettingModelId) aiSettingModelId.value = selected; }
        });
    }

    // 自动补充协议地址：如果开启且 Base URL 为空则填入 OpenAI 地址
    if (aiSettingAutoProtocol && aiSettingAutoProtocol.checked) {
        const baseUrlVal = aiSettingBaseUrl ? aiSettingBaseUrl.value.trim() : '';
        if (!baseUrlVal) {
            const defaultUrl = 'https://api.openai.com';
            if (aiSettingBaseUrl) aiSettingBaseUrl.value = defaultUrl;
        }
    }

    // 保存函数：读取当前输入框值并写入 storage
    const doSave = () => {
        myAiSetting.baseUrl = aiSettingBaseUrl ? aiSettingBaseUrl.value : '';
        myAiSetting.modelId = aiSettingModelId ? aiSettingModelId.value : '';
        myAiSetting.apiKey = aiSettingApiKey ? aiSettingApiKey.value : '';
        myAiSetting.apiType = normalizeAIProviderApiType(provider);
        delete myAiSetting.financeApiFormat;
        myAiSetting.providerTitle = provider.title || '';
        saveAISetting();
        showToast('已从 Provider 填入 AI Setting');
    };

    if (selections.length === 0) {
        // 无需弹窗，直接保存
        doSave();
    } else {
        // 依次弹窗选择，最后一个选择完成后再保存
        const showNext = (index) => {
            if (index >= selections.length) {
                doSave();
                return;
            }
            const sel = selections[index];
            openAISettingSelectModal(sel.title, sel.items, function(selected) {
                sel.apply(selected);
                showNext(index + 1);
            });
        };
        showNext(0);
    }
}

// ================== 获取模型 UI 事件绑定 ==================
(function bindAIFetchModelsUI() {
    if (aiProviderFetchModelsBtn) {
        aiProviderFetchModelsBtn.addEventListener('click', handleFetchProviderModels);
    }
    if (aiProviderModelSelectModal) {
        // 与其它 popup 弹窗一致：禁止点击外部遮罩关闭，避免底层输入框失焦
        aiProviderModelSelectModal.addEventListener('mousedown', function(e) {
            if (e.target === aiProviderModelSelectModal) e.preventDefault();
        });
    }
    if (closeAiProviderModelSelectModal) {
        closeAiProviderModelSelectModal.addEventListener('click', closeAiProviderModelSelect);
    }
    if (aiProviderModelSelectCancelBtn) {
        aiProviderModelSelectCancelBtn.addEventListener('click', closeAiProviderModelSelect);
    }
    if (aiProviderModelSelectAllBtn) {
        aiProviderModelSelectAllBtn.addEventListener('click', function() { setAiProviderModelSelectAll(true); });
    }
    if (aiProviderModelSelectNoneBtn) {
        aiProviderModelSelectNoneBtn.addEventListener('click', function() { setAiProviderModelSelectAll(false); });
    }
    if (aiProviderModelSelectSearchInput) {
        aiProviderModelSelectSearchInput.addEventListener('input', function() {
            aiModelSelectSearch = this.value;
            renderAiProviderModelSelectList();
        });
    }
    if (aiProviderModelSelectAddBtn) {
        aiProviderModelSelectAddBtn.addEventListener('click', confirmAiProviderModelSelectAdd);
    }
})();
