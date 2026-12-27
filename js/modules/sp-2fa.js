// sp-2fa.js - 2FA 验证码模块（获取、渲染、定时刷新、导入导出、弹窗管理）
// 此文件由 sidepanel.js 拆分而来

// ================== 2FA 模块逻辑 ==================
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const FA_STEP_SECONDS = 30;
const FA_CODE_DIGITS = 6;

function base32Decode(input) {
    const clean = String(input || '').toUpperCase().replace(/[\s-=]/g, '');
    if (!clean) return null;

    const bytes = [];
    let bits = 0;
    let value = 0;
    for (const ch of clean) {
        const idx = BASE32_ALPHABET.indexOf(ch);
        if (idx === -1) return null;
        value = (value << 5) | idx;
        bits += 5;
        if (bits >= 8) {
            bytes.push((value >>> (bits - 8)) & 0xff);
            bits -= 8;
        }
    }
    return bytes.length ? new Uint8Array(bytes) : null;
}

// RFC 6238 TOTP：密钥不出设备，纯本地 HMAC-SHA1 计算
async function computeLocalTOTP(secret) {
    const keyBytes = base32Decode(secret);
    if (!keyBytes) return null;

    const counter = Math.floor(Date.now() / 1000 / FA_STEP_SECONDS);
    const counterBuf = new ArrayBuffer(8);
    const counterView = new DataView(counterBuf);
    // 计数器超过 32 位，JS 位运算会截断，高低位要分开写
    counterView.setUint32(0, Math.floor(counter / 0x100000000));
    counterView.setUint32(4, counter >>> 0);

    const hmacKey = await crypto.subtle.importKey(
        'raw', keyBytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']
    );
    const hash = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, counterBuf));

    const offset = hash[hash.length - 1] & 0x0f;
    const binCode = ((hash[offset] & 0x7f) << 24)
        | ((hash[offset + 1] & 0xff) << 16)
        | ((hash[offset + 2] & 0xff) << 8)
        | (hash[offset + 3] & 0xff);
    return String(binCode % Math.pow(10, FA_CODE_DIGITS)).padStart(FA_CODE_DIGITS, '0');
}

async function fetch2FACode(secret) {
    if (faComputeMode === 'local') {
        try {
            return await computeLocalTOTP(secret);
        } catch (error) {
            console.error('2FA local compute error:', error);
            return null;
        }
    }

    try {
        const response = await fetch(`https://api.zhi.to/2fa/app/2fa.php?key=${encodeURIComponent(secret)}`);
        const res = await response.json();
        if (res.code) return res.code;
        return null;
    } catch (error) {
        console.error('2FA fetch error:', error);
        return null;
    }
}

// ===== 2FA 卡片拖拽排序 =====
// 与「服务器管理」卡片同一套交互：
//   · 只有标题栏(.fa-card-header)是拖拽手柄，卡片内容区不参与拖拽，
//     这样密钥文本仍可用鼠标拖选；
//   · 拖拽期间被拖卡片脱离文档流、紧贴指针移动，原位由等大占位块顶替，
//     占位块逐格移动实时指示落点；
//   · 其它卡片通过 FLIP 位移补间平滑让位。
// 事件用委托只绑一次：render2FA 会重建所有卡片，逐卡绑定会重复注册。
function setup2FACardDrag(container) {
    container = container || faList;
    if (!container) return;

    function refreshIndices() {
        container.querySelectorAll('.fa-card').forEach((card, i) => {
            card.dataset.index = i;
            card.removeAttribute('draggable');
            const header = card.querySelector('.fa-card-header');
            if (!header) return;
            header.setAttribute('draggable', 'true');
            header.querySelectorAll('a[href]').forEach(a => a.setAttribute('draggable', 'false'));
            if (!header.querySelector('.fa-card-drag-handle')) {
                const handle = document.createElement('span');
                handle.className = 'mi fa-regular fa-grip-dots-vertical fa-card-drag-handle';
                header.insertBefore(handle, header.firstChild);
            }
        });
    }

    refreshIndices();

    if (container.dataset.faDragBound === '1') return;
    container.dataset.faDragBound = '1';

    let dragCard = null;
    let placeholder = null;
    let srcIndex = null;
    let grabOffsetX = 0;
    let grabOffsetY = 0;

    function isActiveCard(card) {
        return !!card && card !== dragCard && card.style.display !== 'none' && card.offsetParent !== null;
    }

    function followPointer(x, y) {
        if (!dragCard) return;
        dragCard.style.left = (x - grabOffsetX) + 'px';
        dragCard.style.top = (y - grabOffsetY) + 'px';
    }

    // 用 offsetTop 而非 getBoundingClientRect：offsetTop 不受 transform 影响，
    // 让位动画未结束时再次测量也不会把动画位移算进去。
    function snapshotTops() {
        const tops = new Map();
        container.querySelectorAll('.fa-card').forEach(card => {
            if (!isActiveCard(card)) return;
            tops.set(card, card.offsetTop);
        });
        return tops;
    }

    function animateLetWay(prevTops) {
        container.querySelectorAll('.fa-card').forEach(card => {
            if (!isActiveCard(card)) return;
            const before = prevTops.get(card);
            if (before === undefined) return;
            const dy = before - card.offsetTop;
            if (!dy) return;
            card.style.transition = 'none';
            card.style.transform = 'translateY(' + dy + 'px)';
            void card.offsetWidth;
            card.style.transition = 'transform .18s cubic-bezier(.2, .8, .2, 1)';
            card.style.transform = '';
        });
    }

    function siblingCard(dir) {
        let node = placeholder;
        if (!node) return null;
        while ((node = dir > 0 ? node.nextElementSibling : node.previousElementSibling)) {
            if (node.classList && node.classList.contains('fa-card') && isActiveCard(node)) return node;
        }
        return null;
    }

    function shiftPlaceholder(dir) {
        if (!placeholder || !placeholder.parentNode) return false;
        const prevTops = snapshotTops();
        if (dir > 0) {
            const next = siblingCard(1);
            if (!next) return false;
            container.insertBefore(placeholder, next.nextElementSibling);
        } else {
            const prev = siblingCard(-1);
            if (!prev) return false;
            container.insertBefore(placeholder, prev);
        }
        animateLetWay(prevTops);
        return true;
    }

    // 基准取「相邻卡片中线」：卡片高度不同时，以占位块中心为基准会让落点判断偏后
    function shiftTowardsPointer(clientY) {
        if (!placeholder) return false;
        const y = clientY - container.getBoundingClientRect().top;

        const next = siblingCard(1);
        if (next && y > next.offsetTop + next.offsetHeight / 2) return shiftPlaceholder(1);

        const prev = siblingCard(-1);
        if (prev && y < prev.offsetTop + prev.offsetHeight / 2) return shiftPlaceholder(-1);

        return false;
    }

    function finishDrag(keepPosition) {
        if (!dragCard) return;
        const card = dragCard;
        const fromIndex = srcIndex;

        if (placeholder) {
            if (keepPosition) {
                container.insertBefore(card, placeholder);
            } else {
                const others = Array.from(container.querySelectorAll('.fa-card')).filter(c => c !== card);
                const anchor = others[fromIndex] || null;
                if (anchor) container.insertBefore(card, anchor);
                else container.appendChild(card);
            }
            if (placeholder.parentNode) placeholder.parentNode.removeChild(placeholder);
        }
        placeholder = null;

        card.classList.remove('dragging-follow', 'dragging', 'drag-over');
        card.style.left = '';
        card.style.top = '';
        card.style.width = '';
        card.style.height = '';

        // 先关过渡再清位移，否则清除位移会按 CSS 的 all .2s 再滑一次
        const cleanupCards = container.querySelectorAll('.fa-card');
        cleanupCards.forEach(c => {
            c.style.transition = 'none';
            c.style.transform = '';
        });
        void container.offsetWidth;
        cleanupCards.forEach(c => { c.style.transition = ''; });

        dragCard = null;

        if (!keepPosition || fromIndex === null) {
            refreshIndices();
            return;
        }

        // DOM 顺序即保存顺序；倒序显示时 DOM 与数据顺序相反，写回前反转
        const domIds = Array.from(container.querySelectorAll('.fa-card')).map(c => String(c.dataset.id));
        const accountById = new Map(my2faAccounts.map(a => [String(a.id), a]));
        const newOrder = domIds.map(id => accountById.get(id)).filter(Boolean);
        if (faSortDir === 'desc') newOrder.reverse();
        my2faAccounts.forEach(a => {
            if (!domIds.includes(String(a.id))) newOrder.push(a);
        });

        const changed = newOrder.some((a, i) => a !== my2faAccounts[i]);
        if (changed) {
            my2faAccounts = newOrder;
            saveData();
            render2FA();
        }
        refreshIndices();
    }

    // 只有拖拽源是标题栏时才视为卡片排序，内容区选中文字等原生拖拽一律忽略
    function getDragCard(e) {
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return null;
        const header = target.closest('.fa-card-header');
        if (!header || !container.contains(header)) return null;
        return header.closest('.fa-card');
    }

    container.addEventListener('dragstart', function(e) {
        const card = getDragCard(e);
        if (!card || !isActiveCard(card)) return;

        const rect = card.getBoundingClientRect();
        dragCard = card;
        srcIndex = Array.from(container.querySelectorAll('.fa-card')).indexOf(card);
        grabOffsetX = e.clientX - rect.left;
        grabOffsetY = e.clientY - rect.top;

        // 原生拖影会和 fixed 跟随的卡片叠成重影，用 1×1 透明图替换
        try {
            const blank = document.createElement('canvas');
            blank.width = 1;
            blank.height = 1;
            e.dataTransfer.setDragImage(blank, 0, 0);
        } catch (_) {}

        if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move';
            try { e.dataTransfer.setData('text/plain', String(card.dataset.id || srcIndex)); } catch (_) {}
        }

        placeholder = document.createElement('div');
        placeholder.className = 'fa-drop-placeholder';
        placeholder.style.height = rect.height + 'px';
        container.insertBefore(placeholder, card);

        card.style.width = rect.width + 'px';
        card.style.height = rect.height + 'px';
        card.style.left = rect.left + 'px';
        card.style.top = rect.top + 'px';
        card.classList.add('dragging-follow');
        card.classList.remove('dragging', 'drag-over');
    });

    container.addEventListener('dragover', function(e) {
        if (!dragCard || !placeholder) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        followPointer(e.clientX, e.clientY);

        for (let i = 0; i < 4; i++) {
            if (!shiftTowardsPointer(e.clientY)) break;
        }
    });

    container.addEventListener('drop', function(e) {
        if (!dragCard) return;
        e.preventDefault();
        e.stopPropagation();
        finishDrag(true);
    });

    container.addEventListener('dragend', function() {
        // drop 分支已处理则 dragCard 已置空；这里兜底「拖到区域外松手」的取消
        if (dragCard) finishDrag(false);
    });

    // 指针移出列表时容器收不到 dragover，用 document 捕获阶段保持跟随
    document.addEventListener('dragover', function(e) {
        if (dragCard) followPointer(e.clientX, e.clientY);
    }, true);
}

function render2FA() {
    updateFASortButton();

    // 清除所有定时器
    Object.keys(faRefreshIntervals).forEach(id => {
        clearInterval(faRefreshIntervals[id]);
        clearTimeout(faRefreshIntervals[id + '_timeout']);
    });
    faRefreshIntervals = {};

    faList.innerHTML = '';

    if (my2faAccounts.length === 0) {
        faEmpty.classList.remove('hidden');
        setup2FACardDrag(faList);
        return;
    }

    faEmpty.classList.add('hidden');

    const displayAccounts = faSortDir === 'desc' ? my2faAccounts.slice().reverse() : my2faAccounts;
    displayAccounts.forEach((account) => {
        const card = document.createElement('div');
        card.className = 'fa-card';
        card.dataset.id = account.id;

        const safeName = escapeHtml(account.name);

        card.innerHTML = `
            <div class="fa-card-header" draggable="true">
                <span class="mi fa-card-drag-handle fa-regular fa-grip-dots-vertical"></span>
                <span class="fa-card-name">${safeName}</span>
                <div class="fa-card-actions">
                    <span class="mi fa-refresh-btn fa-regular fa-arrows-rotate" data-id="${account.id}"></span>
                    <span class="mi fa-edit-btn fa-regular fa-pen-to-square" data-id="${account.id}"></span>
                    <i class="fa-regular fa-xmark fa-del-btn" data-id="${account.id}"></i>
                </div>
            </div>
            <div class="fa-code-row" data-id="${account.id}">
                <div class="fa-timer">
                    <svg class="fa-timer-svg" viewBox="0 0 28 28">
                        <circle class="fa-timer-bg" cx="14" cy="14" r="11"/>
                        <circle class="fa-timer-progress" id="timer-progress-${account.id}" cx="14" cy="14" r="11" stroke-dasharray="69.115" stroke-dashoffset="0"/>
                    </svg>
                </div>
                <span class="fa-code-value refreshing" id="fa-code-${account.id}">${meowI18n.t('2fa_code_refreshing')}</span>
                <span class="fa-copy-hint"><span class="mi fa-regular fa-copy" style="font-size:12px"></span> ${meowI18n.t('action_copy')}</span>
            </div>
        `;

        // 复制代码
        card.querySelector('.fa-code-row').addEventListener('click', function(e) {
            if (e.target.closest('.fa-refresh-btn')) return;
            const codeEl = this.querySelector('.fa-code-value');
            if (codeEl && !codeEl.classList.contains('refreshing') && !codeEl.classList.contains('error')) {
                if (codeEl.classList.contains('fetch-prompt')) {
                    fetchSingle2FACode(account);
                } else {
                    copyToClipboard(codeEl.textContent, this.querySelector('.fa-copy-hint'));
                }
            }
        });

        // 刷新按钮
        card.querySelector('.fa-refresh-btn').addEventListener('click', function(e) {
            e.stopPropagation();
            this.classList.add('spin');
            setTimeout(() => this.classList.remove('spin'), 600);
            fetchSingle2FACode(account);
        });

        // 编辑按钮
        card.querySelector('.fa-edit-btn').addEventListener('click', function(e) {
            e.stopPropagation();
            open2FAModal(account);
        });

        // 删除按钮
        card.querySelector('.fa-del-btn').addEventListener('click', async function(e) {
            e.stopPropagation();
            if (await showConfirmDialog({ message: meowI18n.t('2fa_msg_confirm_delete'), type: 'danger' })) {
                my2faAccounts = my2faAccounts.filter(a => a.id !== account.id);
                if (faRefreshIntervals[account.id]) {
                    clearInterval(faRefreshIntervals[account.id]);
                    clearTimeout(faRefreshIntervals[account.id + '_timeout']);
                    delete faRefreshIntervals[account.id];
                    delete faRefreshIntervals[account.id + '_timeout'];
                }
                saveData();
                render2FA();
                showToast(meowI18n.t('2fa_msg_deleted'));
            }
        });

        // 拖拽排序见 setup2FACardDrag()：标题栏是拖拽手柄，事件统一在列表上委托

        faList.appendChild(card);

        // 开始自动刷新代码
        start2FATimer(account);
    });

    setup2FACardDrag(faList);
}

function start2FATimer(account) {
    // 先清除旧的定时器
    if (faRefreshIntervals[account.id]) {
        clearInterval(faRefreshIntervals[account.id]);
        clearTimeout(faRefreshIntervals[account.id + '_timeout']);
    }

    if (faAutoFetch) {
        // 立即获取一次
        fetchSingle2FACode(account);

        if (faComputeMode === 'local') {
            // 本地模式下有效期由真实时钟决定，等到时间片边界再刷新
            scheduleLocalRefresh(account);
        } else {
            // 每30秒自动刷新
            faRefreshIntervals[account.id] = setInterval(() => {
                fetchSingle2FACode(account);
            }, FA_STEP_SECONDS * 1000);
        }

        // 定时器进度条更新（每秒）
        faRefreshIntervals[account.id + '_timeout'] = setInterval(() => {
            // 无论云端还是本地，进度条都跟随真实 30 秒时间片，避免与服务端验证码错位
            const elapsed = Math.floor((Date.now() / 1000) % FA_STEP_SECONDS);
            updateTimerProgress(account.id, elapsed);
        }, 1000);
    } else {
        const codeEl = document.getElementById(`fa-code-${account.id}`);
        if (codeEl) {
            codeEl.textContent = meowI18n.t('2fa_click_to_fetch');
            codeEl.className = 'fa-code-value fetch-prompt';
        }
        const timerEl = document.querySelector(`.fa-card[data-id="${account.id}"] .fa-timer`);
        if (timerEl) {
            timerEl.style.display = 'none';
        }
    }
}

// === 列表排序（顺序 / 倒序）===
// 只改变显示顺序，不改写 my2faAccounts 的保存顺序；拖拽排序写回时会按当前方向换算
function updateFASortButton() {
    if (!faSortBtn) return;
    const isDesc = faSortDir === 'desc';
    faSortBtn.classList.toggle('sort-desc', isDesc);
    const titleKey = isDesc ? '2fa_sort_desc' : '2fa_sort_asc';
    faSortBtn.title = meowI18n.t(titleKey);
    // 同步 data-i18n-title，语言切换重刷文案时仍保持当前方向
    faSortBtn.setAttribute('data-i18n-title', titleKey);
    const icon = faSortBtn.querySelector('i');
    if (icon) icon.className = `fa-regular ${isDesc ? 'fa-arrow-down-wide-short' : 'fa-arrow-up-wide-short'}`;
}

function toggleFASortDir() {
    faSortDir = faSortDir === 'desc' ? 'asc' : 'desc';
    chrome.storage.local.set({ 'meow_2fa_sort_dir': faSortDir });
    render2FA();
    showToast(meowI18n.t(faSortDir === 'desc' ? '2fa_sort_to_desc' : '2fa_sort_to_asc'));
}

// 本地模式下等到 30 秒时间片边界再刷新，避免显示上一时间片的过期验证码
function scheduleLocalRefresh(account) {
    const nextBoundary = (Math.floor(Date.now() / 1000 / FA_STEP_SECONDS) + 1) * FA_STEP_SECONDS * 1000;
    faRefreshIntervals[account.id] = setTimeout(() => {
        fetchSingle2FACode(account);
        scheduleLocalRefresh(account);
    }, Math.max(1000, nextBoundary - Date.now()));
}

// 自动获取关闭时，手动点击「点击获取」或刷新按钮取码后也要补上周期刷新，
// 否则倒计时走完就没有下一个验证码了
function ensure2FARefresh(account) {
    if (faRefreshIntervals[account.id]) return;
    if (faComputeMode === 'local') {
        scheduleLocalRefresh(account);
    } else {
        faRefreshIntervals[account.id] = setInterval(() => {
            fetchSingle2FACode(account);
        }, FA_STEP_SECONDS * 1000);
    }
}

function updateTimerProgress(id, elapsed) {
    const progressEl = document.getElementById(`timer-progress-${id}`);
    if (!progressEl) return;
    const totalLength = 69.115; // 2 * PI * r (r=11)
    const remaining = (30 - elapsed) / 30;
    const offset = totalLength * (1 - remaining);
    progressEl.style.strokeDashoffset = offset;

    // 颜色变化
    progressEl.classList.remove('warning', 'danger');
    if (remaining < 0.2) {
        progressEl.classList.add('danger');
    } else if (remaining < 0.5) {
        progressEl.classList.add('warning');
    }
}

async function fetchSingle2FACode(account) {
    const codeEl = document.getElementById(`fa-code-${account.id}`);
    if (!codeEl) return;

    codeEl.textContent = meowI18n.t('2fa_code_refreshing');
    codeEl.className = 'fa-code-value refreshing';

    const code = await fetch2FACode(account.key);
    if (code) {
        codeEl.textContent = code;
        codeEl.className = 'fa-code-value';

        // 显示倒计时圆环
        const timerEl = document.querySelector(`.fa-card[data-id="${account.id}"] .fa-timer`);
        if (timerEl) timerEl.style.display = '';

        // 手动取码后确保后续周期刷新已启动
        ensure2FARefresh(account);

        // 获取验证码成功后启动倒计时动画（如果尚未启动）
        if (!faRefreshIntervals[account.id + '_timeout']) {
            faRefreshIntervals[account.id + '_timeout'] = setInterval(() => {
                const elapsed = Math.floor((Date.now() / 1000) % FA_STEP_SECONDS);
                updateTimerProgress(account.id, elapsed);
            }, 1000);
        }
    } else {
        codeEl.textContent = meowI18n.t('2fa_code_failed');
        codeEl.className = 'fa-code-value error';
    }
}

// 2FA 弹窗管理
function open2FAModal(account) {
    if (account) {
        editing2faId = account.id;
        faModalTitle.textContent = meowI18n.t('2fa_btn_edit_key');
        faNameInput.value = account.name;
        faKeyInput.value = account.key;
        faDeleteBtn.classList.remove('hidden');
    } else {
        editing2faId = null;
        faModalTitle.textContent = meowI18n.t('2fa_btn_add_key');
        faNameInput.value = '';
        faKeyInput.value = '';
        faDeleteBtn.classList.add('hidden');
    }
    faModal.classList.remove('hidden');
    setTimeout(() => faNameInput.focus(), 100);
}

function close2FAModal() {
    faModal.classList.add('hidden');
    editing2faId = null;
}

function import2FABackup() {
    // 创建隐藏的文件输入
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.txt,.otpauth,.txt,text/plain';
    fileInput.style.display = 'none';

    fileInput.addEventListener('change', function(e) {
        const file = e.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = function(e) {
            const content = e.target.result;
            const lines = content.split(/\r?\n/).filter(line => line.trim());
            let imported = 0;
            let skipped = 0;

            lines.forEach(line => {
                line = line.trim();
                // 解析 otpauth://totp/ 格式
                if (!line.startsWith('otpauth://totp/')) {
                    skipped++;
                    return;
                }

                try {
                    const withoutPrefix = line.slice('otpauth://totp/'.length);
                    const qIndex = withoutPrefix.indexOf('?');
                    if (qIndex === -1) return;

                    const labelPart = withoutPrefix.substring(0, qIndex);
                    const queryStr = withoutPrefix.substring(qIndex + 1);
                    const params = new URLSearchParams(queryStr);
                    const secret = params.get('secret');
                    const issuer = params.get('issuer');

                    if (!secret) {
                        skipped++;
                        return;
                    }

                    // 确定显示名称: 优先用 issuer 参数，其次从 label 中提取
                    let name = issuer ? decodeURIComponent(issuer).trim() : '';
                    if (!name) {
                        // label 格式可能是 "Issuer:username" 或 "username"
                        const colonIdx = labelPart.indexOf(':');
                        name = colonIdx > 0 ? labelPart.substring(0, colonIdx) : labelPart;
                        name = decodeURIComponent(name).trim();
                    }

                    // 检查是否已存在相同 secret 的账号
                    const exists = my2faAccounts.some(a => a.key === secret);
                    if (exists) {
                        skipped++;
                        return;
                    }

                    my2faAccounts.push({
                        id: Date.now() + imported,
                        name: name || 'Imported',
                        key: secret.toUpperCase()
                    });
                    imported++;
                } catch (err) {
                    skipped++;
                }
            });

            if (imported > 0) {
                saveData();
                render2FA();
                showToast(`成功导入 ${imported} 个密钥` + (skipped > 0 ? `，跳过 ${skipped} 个` : ''));
            } else {
                showToast('未导入任何密钥' + (skipped > 0 ? `（跳过 ${skipped} 个）` : ''));
            }

            // 清理文件输入以便下次选择同一个文件也能触发 change
            fileInput.value = '';
        };
        reader.readAsText(file);
    });

    document.body.appendChild(fileInput);
    fileInput.click();
    // 使用后移除 DOM 节点
    setTimeout(() => fileInput.remove(), 1000);
}

// === 导出2FA备份 ===
function export2FABackup() {
    if (!my2faAccounts || my2faAccounts.length === 0) {
        showToast('没有可导出的密钥');
        return;
    }

    const lines = my2faAccounts.map(acc => {
        const encodedName = encodeURIComponent(acc.name);
        return `otpauth://totp/${encodedName}?secret=${acc.key}&issuer=${acc.name}`;
    });

    const content = lines.join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `2fa-backup-${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    showToast(`已导出 ${lines.length} 个密钥`);
}

// 解析 otpauth://totp/Issuer:account?secret=XXX&issuer=Issuer
// 返回 { name, key }；Google Authenticator 迁移码返回 { migration: true }；无法识别返回 null
function parseOtpAuthUri(text) {
    const raw = String(text || '').trim();
    if (!raw) return null;
    if (/^otpauth-migration:\/\//i.test(raw)) return { migration: true };
    if (!/^otpauth:\/\/(totp|hotp)\//i.test(raw)) return null;

    let url;
    try {
        url = new URL(raw);
    } catch (err) {
        return null;
    }

    const secret = (url.searchParams.get('secret') || '').replace(/[\s-]+/g, '').toUpperCase();
    // 密钥只可能是 Base32 字符，顺带过滤掉误扫到的普通网址
    if (!secret || !/^[A-Z2-7]+=*$/.test(secret)) return null;

    let label = '';
    try {
        label = decodeURIComponent(url.pathname.replace(/^\/+/, '')).trim();
    } catch (err) {
        label = url.pathname.replace(/^\/+/, '').trim();
    }

    // 名称优先取 issuer 参数，其次取 label 中冒号前的部分
    let name = (url.searchParams.get('issuer') || '').trim();
    if (!name && label) {
        const colonIndex = label.indexOf(':');
        name = (colonIndex > 0 ? label.slice(0, colonIndex) : label).trim();
    }
    if (!name) name = meowI18n.t('2fa_default_name');

    return { name: name, key: secret };
}

// 解析一次解码结果：none 未识别到二维码 / invalid 非 2FA 二维码 / migration 迁移码 / duplicate 已存在 / ok 可用
function resolve2FAQRResult(qrResult) {
    if (!qrResult || !qrResult.data) return { status: 'none' };
    const parsed = parseOtpAuthUri(qrResult.data);
    if (!parsed) return { status: 'invalid' };
    if (parsed.migration) return { status: 'migration' };
    if (my2faAccounts.some(account => account.key === parsed.key)) return { status: 'duplicate' };
    return { status: 'ok', parsed: parsed };
}

// 展示解码结果；返回 true 表示流程可以结束，false 表示自动识别未命中、继续让用户框选
function apply2FAQRResult(outcome, fromSelection) {
    switch (outcome.status) {
        case 'ok':
            // 复用添加弹窗：填好名称与密钥，由用户确认后保存，避免误扫直接入库
            open2FAModal(null);
            faNameInput.value = outcome.parsed.name;
            faKeyInput.value = outcome.parsed.key;
            setTimeout(() => faSaveBtn.focus(), 120);
            showToast(meowI18n.t('2fa_scan_found'));
            return true;
        case 'migration':
            showToast(meowI18n.t('2fa_scan_migration'));
            return true;
        case 'duplicate':
            showToast(meowI18n.t('2fa_scan_duplicate'));
            return true;
        case 'invalid':
            showToast(meowI18n.t(fromSelection ? '2fa_scan_select_invalid' : '2fa_scan_invalid'));
            return fromSelection;
        default:
            showToast(meowI18n.t(fromSelection ? '2fa_scan_select_not_found' : '2fa_scan_not_found'));
            return fromSelection;
    }
}

async function scanQRCodeFromPage() {
    if (!faScanBtn || faScanBtn.classList.contains('scanning')) return;

    faScanBtn.classList.add('scanning');
    showToast(meowI18n.t('2fa_scan_scanning'));

    try {
        const dataUrl = await captureVisibleTabForQR();
        const qrResult = await decodeQRFromDataUrl(dataUrl);
        if (apply2FAQRResult(resolve2FAQRResult(qrResult), false)) return;

        // 自动识别不到有效二维码：让用户在网页上拖动框选二维码区域再识别一次
        let rect;
        try {
            rect = await promptQRRegionSelection(meowI18n.t('2fa_scan_select_hint'));
        } catch (selectErr) {
            console.warn('[2FA] 框选二维码失败:', selectErr);
            showToast(meowI18n.t('2fa_scan_select_unavailable'));
            return;
        }
        if (!rect) {
            showToast(meowI18n.t('2fa_scan_select_cancelled'));
            return;
        }

        showToast(meowI18n.t('2fa_scan_scanning'));
        // 框选结束时遮罩已移除，重新截图后只裁剪框选区域解码
        const regionDataUrl = await captureVisibleTabForQR();
        const regionResult = await decodeQRFromDataUrl(regionDataUrl, rect);
        apply2FAQRResult(resolve2FAQRResult(regionResult), true);
    } catch (err) {
        console.warn('[2FA] 扫描二维码失败:', err);
        showToast(meowI18n.t('2fa_scan_failed'));
    } finally {
        faScanBtn.classList.remove('scanning');
    }
}

function setup2FALogic() {
    if (!faList || !faAddBtn) return;

    // 添加按钮
    faAddBtn.addEventListener('click', function() {
        open2FAModal(null);
    });

    // 扫描当前网页二维码
    if (faScanBtn) {
        faScanBtn.addEventListener('click', scanQRCodeFromPage);
    }

    // 顺序 / 倒序切换
    if (faSortBtn) {
        faSortBtn.addEventListener('click', toggleFASortDir);
    }

    // 导入备份按钮
    if (faImportBtn) {
        faImportBtn.addEventListener('click', import2FABackup);
    }

    // 导出备份按钮
    if (faExportBtn) {
        faExportBtn.addEventListener('click', export2FABackup);
    }

    // 关闭弹窗
    if (closeFaModal) {
        closeFaModal.addEventListener('click', close2FAModal);
    }
    faModal.addEventListener('click', function(e) {
        if (e.target === faModal) close2FAModal();
    });

    // 保存
    faSaveBtn.addEventListener('click', function() {
        const name = faNameInput.value.trim();
        const key = faKeyInput.value.trim().replace(/\s+/g, '').toUpperCase();

        if (!name) {
            showToast(meowI18n.t('2fa_msg_empty_name'));
            faNameInput.focus();
            return;
        }
        if (!key) {
            showToast(meowI18n.t('2fa_msg_empty_key'));
            faKeyInput.focus();
            return;
        }

        if (editing2faId) {
            const index = my2faAccounts.findIndex(a => a.id === editing2faId);
            if (index !== -1) {
                // 如果key改变了，清除旧的定时器
                if (my2faAccounts[index].key !== key) {
                    if (faRefreshIntervals[editing2faId]) {
                        clearInterval(faRefreshIntervals[editing2faId]);
                        clearTimeout(faRefreshIntervals[editing2faId + '_timeout']);
                        delete faRefreshIntervals[editing2faId];
                        delete faRefreshIntervals[editing2faId + '_timeout'];
                    }
                }
                my2faAccounts[index].name = name;
                my2faAccounts[index].key = key;
                showToast(meowI18n.t('2fa_msg_updated'));
            }
        } else {
            my2faAccounts.push({ id: Date.now(), name: name, key: key });
            showToast(meowI18n.t('2fa_msg_added'));
        }

        saveData();
        render2FA();
        close2FAModal();
    });

    // 删除
    faDeleteBtn.addEventListener('click', async function() {
        if (!editing2faId) return;
        if (await showConfirmDialog({ message: meowI18n.t('2fa_msg_confirm_delete'), type: 'danger' })) {
            my2faAccounts = my2faAccounts.filter(a => a.id !== editing2faId);
            if (faRefreshIntervals[editing2faId]) {
                clearInterval(faRefreshIntervals[editing2faId]);
                clearTimeout(faRefreshIntervals[editing2faId + '_timeout']);
                delete faRefreshIntervals[editing2faId];
                delete faRefreshIntervals[editing2faId + '_timeout'];
            }
            saveData();
            render2FA();
            close2FAModal();
            showToast(meowI18n.t('2fa_msg_deleted'));
        }
    });

    // 回车键快速保存
    faKeyInput.addEventListener('keydown', function(e) {
        if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault();
            faSaveBtn.click();
        }
    });
}
