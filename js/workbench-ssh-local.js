/* workbench-ssh-local.js — 本地文件浏览与收藏夹
   工作台 SSH 功能模块，按 views/workbench.html 中的顺序加载。
*/

'use strict';

// ======================================================================
// 本地文件：浏览、新建目录、编辑文本、删除本机文件，拖动条目到「远程文件」即可上传
// ======================================================================

var LOCAL_DRAG_MIME = 'application/x-meow-local-paths';
var LOCAL_EDIT_LIMIT = 1024 * 1024;

var LOCAL_BROWSER_TEMPLATE = [
    '<div class="pane-head files-head local-head" title="拖动标题栏可停靠到上 / 下 / 左 / 右边缘">',
    '  <div class="pane-title">',
    '    <i class="fa-solid fa-hard-drive"></i>',
    '    <span class="files-title local-title">本地文件</span>',
    '    <span class="count-badge local-count">0</span>',
    '  </div>',
    '  <div class="pane-actions">',
    '    <button type="button" class="icon-ghost local-act-favorite" title="打开收藏夹" aria-label="打开收藏夹" aria-haspopup="dialog" aria-expanded="false">',
    '      <i class="fa-regular fa-star"></i>',
    '    </button>',
    '    <button type="button" class="icon-ghost local-act-hidden" title="显示隐藏文件" aria-label="显示隐藏文件" aria-pressed="false">',
    '      <i class="fa-regular fa-eye-slash"></i>',
    '    </button>',
    '    <button type="button" class="icon-ghost local-act-refresh" title="刷新本地目录">',
    '      <i class="fa-solid fa-rotate"></i>',
    '    </button>',
    '  </div>',
    '</div>',
    '<div class="files-pathbar local-pathbar">',
    '  <select class="local-roots" aria-label="快速位置"><option value="">位置…</option></select>',
    '  <button type="button" class="files-nav-btn local-act-up" title="上级目录">',
    '    <i class="fa-solid fa-arrow-turn-up"></i>',
    '  </button>',
    '  <input type="text" class="files-path-input local-path-input" placeholder="C:\\Users\\…" spellcheck="false"',
    '    autocomplete="off" aria-label="本地目录路径">',
    '</div>',
    '<div class="files-breadcrumb local-breadcrumb"></div>',
    '<div class="files-context-menu local-context-menu hidden" role="menu" aria-label="本地文件操作">',
    '  <button type="button" class="files-context-item local-context-newdir" role="menuitem">',
    '    <i class="fa-solid fa-folder-plus"></i><span>新建目录</span>',
    '  </button>',
    '  <div class="files-context-separator"></div>',
    '  <button type="button" class="files-context-item local-context-edit" role="menuitem">',
    '    <i class="fa-regular fa-pen-to-square"></i><span>编辑</span>',
    '  </button>',
    '  <button type="button" class="files-context-item danger local-context-delete" role="menuitem">',
    '    <i class="fa-regular fa-trash-can"></i><span>删除</span><kbd>Del</kbd>',
    '  </button>',
    '</div>',
    '<div class="files-list local-list" role="listbox" aria-multiselectable="true"></div>',
    '<div class="files-empty local-empty hidden">',
    '  <i class="fa-solid fa-hard-drive"></i>',
    '  <span>打开面板读取本地文件</span>',
    '</div>',
    '<div class="pane-foot files-foot">',
    '  <span class="files-status local-status">—</span>',
    '  <span class="files-drop-hint">拖到「远程文件」上传</span>',
    '</div>'
].join('');

var LOCAL_FAVORITES_TEMPLATE = [
    '<div class="local-favorites-head">',
    '  <div class="local-favorites-title">',
    '    <i class="fa-solid fa-star"></i>',
    '    <span>收藏夹</span>',
    '    <span class="count-badge local-fav-count">0</span>',
    '  </div>',
    '  <div class="local-favorites-actions">',
    '    <button type="button" class="icon-ghost local-fav-add" title="收藏当前文件夹" aria-label="收藏当前文件夹">',
    '      <i class="fa-regular fa-star"></i><span>收藏当前文件夹</span>',
    '    </button>',
    '    <button type="button" class="icon-ghost local-fav-close" title="关闭收藏夹" aria-label="关闭收藏夹">',
    '      <i class="fa-regular fa-xmark"></i>',
    '    </button>',
    '  </div>',
    '</div>',
    '<div class="local-favorites-current" title="当前本地文件夹；右上角星标可收藏或取消收藏">',
    '  <i class="fa-regular fa-folder-open"></i>',
    '  <span class="local-favorites-current-path">未打开文件夹</span>',
    '</div>',
    '<div class="local-favorites-list" role="listbox" aria-label="收藏的文件夹"></div>',
    '<div class="local-favorites-empty hidden">',
    '  <i class="fa-regular fa-star"></i>',
    '  <span>还没有收藏文件夹<br>点击右上角星标收藏当前文件夹</span>',
    '</div>',
    '<div class="local-favorites-foot">',
    '  <i class="fa-regular fa-hand-pointer"></i>',
    '  <span>双击打开 · 行尾 × 移除</span>',
    '</div>'
].join('');

var localState = {
    root: null,
    body: null,
    els: {},
    path: '',
    entries: [],
    total: 0,
    truncated: false,
    selectedNames: [],
    anchor: '',
    seq: 0,
    loading: false,
    showHidden: false,
    favorites: [],
    roots: null,
    platform: 'win32',
    disposed: false
};
var activeLocalDrag = null;
var localBridge = {
    ws: null,
    status: 'idle',
    connecting: null,
    seq: 0,
    requests: {}
};
var localFavoritesWindow = {
    root: null,
    els: {},
    visible: false,
    drag: null,
    z: 90,
    positioned: false
};

// ------------------------------------------------------------ 桥接客户端

function rejectLocalRequests(message) {
    Object.keys(localBridge.requests).forEach(function (reqId) {
        var request = localBridge.requests[reqId];
        delete localBridge.requests[reqId];
        if (!request) return;
        clearTimeout(request.timer);
        request.reject(new Error(message || 'SSH 桥接连接已断开。'));
    });
}

function closeLocalBridge() {
    var ws = localBridge.ws;
    localBridge.ws = null;
    localBridge.connecting = null;
    localBridge.status = 'idle';
    if (ws) {
        try { ws.close(); } catch (e) { /* ignore */ }
    }
    rejectLocalRequests('SSH 桥接连接已重置。');
}

function ensureLocalBridge() {
    if (localBridge.ws && localBridge.ws.readyState === WebSocket.OPEN) {
        return Promise.resolve();
    }
    if (localBridge.connecting) return localBridge.connecting;
    if (!bridge.token) {
        return Promise.reject(new Error('请先在右上角插头按钮里配置 SSH 桥接地址和令牌。'));
    }
    if (!(window.MeowSshReal && window.MeowSshReal.buildWsUrl)) {
        return Promise.reject(new Error('SSH 桥接组件未加载，请刷新页面。'));
    }

    var url;
    try {
        url = window.MeowSshReal.buildWsUrl(bridge.url, bridge.token);
    } catch (err) {
        return Promise.reject(err);
    }

    localBridge.status = 'connecting';
    localBridge.connecting = new Promise(function (resolve, reject) {
        var settled = false;
        var ws;
        try {
            ws = new WebSocket(url);
        } catch (err) {
            localBridge.connecting = null;
            localBridge.status = 'offline';
            reject(new Error('无法创建本地桥接连接，请刷新页面后重试。'));
            return;
        }
        localBridge.ws = ws;
        var timer = setTimeout(function () {
            if (settled) return;
            settled = true;
            localBridge.connecting = null;
            localBridge.status = 'offline';
            try { ws.close(); } catch (e) { /* ignore */ }
            reject(new Error('连接 SSH 桥接超时，请确认桥接已启动且令牌正确。'));
        }, 6000);

        ws.onopen = function () {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            localBridge.status = 'online';
            localBridge.connecting = null;
            resolve();
            if (localState.path && isPanelVisible('local')) {
                loadLocalDir(localState.path, { quiet: true });
            }
        };

        ws.onerror = function () {
            if (settled || localBridge.ws !== ws) return;
            settled = true;
            clearTimeout(timer);
            localBridge.connecting = null;
            localBridge.status = 'offline';
            reject(new Error('无法连接 SSH 桥接，请确认桥接已启动，且地址和令牌正确。'));
        };

        ws.onclose = function () {
            clearTimeout(timer);
            if (localBridge.ws !== ws) return;
            localBridge.ws = null;
            localBridge.status = 'offline';
            if (!settled) {
                settled = true;
                localBridge.connecting = null;
                reject(new Error('SSH 桥接连接已断开。'));
            }
            rejectLocalRequests('SSH 桥接连接已断开。');
            if (localState.root && isPanelVisible('local')) {
                setLocalStatus('桥接已断开，正在等待重新打开或刷新', true);
            }
        };

        ws.onmessage = function (event) {
            var msg;
            try {
                msg = JSON.parse(event.data);
            } catch (e) {
                return;
            }
            if (!msg || (msg.type !== 'local-ok' && msg.type !== 'local-error')) return;
            var request = localBridge.requests[msg.reqId];
            if (!request) return;
            delete localBridge.requests[msg.reqId];
            clearTimeout(request.timer);
            if (msg.type === 'local-ok') request.resolve(msg);
            else request.reject(new Error(msg.message || '本地文件操作失败。'));
        };
    });
    return localBridge.connecting;
}

function localRequest(op, payload, timeoutMs) {
    return ensureLocalBridge().then(function () {
        return new Promise(function (resolve, reject) {
            var ws = localBridge.ws;
            if (!ws || ws.readyState !== WebSocket.OPEN) {
                reject(new Error('SSH 桥接未连接。'));
                return;
            }
            var reqId = 'lf' + (++localBridge.seq);
            var timer = setTimeout(function () {
                delete localBridge.requests[reqId];
                reject(new Error('本地文件请求超时；如果桥接版本较旧，请更新并重启 SSH 桥接。'));
            }, timeoutMs || 12000);
            localBridge.requests[reqId] = { resolve: resolve, reject: reject, timer: timer };
            var message = { type: 'local', reqId: reqId, op: op };
            Object.keys(payload || {}).forEach(function (key) {
                message[key] = payload[key];
            });
            try {
                ws.send(JSON.stringify(message));
            } catch (err) {
                clearTimeout(timer);
                delete localBridge.requests[reqId];
                reject(new Error('桥接连接已断开。'));
            }
        });
    });
}

// ------------------------------------------------------------ 本地浏览器

function localPathParent(input) {
    var value = String(input || '');
    if (!value) return '';
    if (value === '/' || /^[A-Za-z]:[\\/]$/.test(value)) return value;
    if (/^[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]?$/.test(value)) return value.replace(/[\\/]+$/, '');
    if (/^[A-Za-z]:$/.test(value)) return value + '\\';
    var trimmed = value.replace(/[\\/]+$/, '');
    if (!trimmed) return '/';
    var index = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
    if (index < 0) return trimmed;
    if (index === 0) return '/';
    var head = trimmed.slice(0, index);
    if (/^[A-Za-z]:$/.test(head)) return head + '\\';
    return head;
}

function normalizeLocalInputPath(input) {
    var value = String(input == null ? '' : input).trim();
    if (!value) return '';
    var home = localState.roots && localState.roots.home;
    if (home) {
        if (value === '~') return home;
        if (value.indexOf('~/') === 0) return home + value.slice(1);
        if (value.indexOf('~\\') === 0) return home + value.slice(1);
    }
    if (/^[A-Za-z]:$/.test(value)) return value + '\\';
    return value;
}

function localPathJoin(dir, name) {
    var base = String(dir || '');
    var child = String(name == null ? '' : name);
    if (!base) return child;
    if (/[\\/]$/.test(base)) return base + child;
    return base + (localState.platform === 'win32' ? '\\' : '/') + child;
}

function localPathCompareValue(value) {
    var text = String(value == null ? '' : value).replace(/[\\/]+$/, '');
    if (!text) text = String(value == null ? '' : value);
    if (localState.platform === 'win32') return text.replace(/\//g, '\\').toLowerCase();
    return text;
}

function localPathContains(parent, child) {
    var base = localPathCompareValue(parent);
    var target = localPathCompareValue(child);
    if (!base || !target) return false;
    if (target === base) return true;
    if (base === '/') return target.charAt(0) === '/';
    var separator = localState.platform === 'win32' ? '\\' : '/';
    return target.indexOf(base + separator) === 0;
}

function selectedLocalEntries() {
    return localState.selectedNames.map(function (name) {
        return findLocalEntry(name);
    }).filter(Boolean);
}

function localBytesToBase64(bytes) {
    var source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    var chunk = 0x8000;
    var parts = [];
    for (var offset = 0; offset < source.length; offset += chunk) {
        parts.push(String.fromCharCode.apply(null, source.subarray(offset, offset + chunk)));
    }
    return btoa(parts.join(''));
}

function localBase64ToBytes(encoded) {
    var binary = atob(String(encoded || ''));
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

function localFavoriteLabel(path) {
    var value = String(path == null ? '' : path);
    var trimmed = value.replace(/[\\/]+$/, '');
    if (!trimmed) return value || '/';
    if (/^[A-Za-z]:$/.test(trimmed)) return trimmed + '\\';
    var index = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
    return trimmed.slice(index + 1) || trimmed;
}

function localFavoriteDisplayName(path, fallback) {
    var key = localFavoriteKey(path);
    var places = (localState.roots && localState.roots.places) || [];
    for (var i = 0; i < places.length; i += 1) {
        if (localFavoriteKey(places[i].path) === key) {
            return places[i].label || localFavoriteLabel(path);
        }
    }
    return fallback || localFavoriteLabel(path);
}

function localFavoriteKey(path) {
    var value = String(path == null ? '' : path);
    var trimmed = value.replace(/[\\/]+$/, '');
    if (!trimmed) trimmed = value;
    return localState.platform === 'win32'
        ? trimmed.replace(/\//g, '\\').toLowerCase()
        : trimmed;
}

function normalizeLocalFavorites(raw) {
    var list = [];
    var seen = {};
    (Array.isArray(raw) ? raw : []).forEach(function (item) {
        var path = typeof item === 'string' ? item : (item && typeof item.path === 'string' ? item.path : '');
        path = String(path || '').trim();
        if (!path || seen[path]) return;
        if (list.length >= 30) return;
        seen[path] = true;
        var name = item && typeof item === 'object' && typeof item.name === 'string'
            ? item.name.trim() : '';
        list.push({ path: path, name: name || localFavoriteLabel(path) });
    });
    return list;
}

function isLocalFavorite(path) {
    if (!path) return false;
    var key = localFavoriteKey(path);
    return localState.favorites.some(function (item) {
        return localFavoriteKey(item.path) === key;
    });
}

function addLocalFavorite(path) {
    if (!path || isLocalFavorite(path)) return false;
    if (localState.favorites.length >= 30) {
        toast('收藏夹最多保留 30 个位置', 'info');
        return false;
    }
    localState.favorites.push({ path: path, name: localFavoriteDisplayName(path) });
    ui.localFavorites = localState.favorites.slice();
    saveUi();
    return true;
}

function removeLocalFavorite(path) {
    var key = localFavoriteKey(path);
    var before = localState.favorites.length;
    localState.favorites = localState.favorites.filter(function (item) {
        return localFavoriteKey(item.path) !== key;
    });
    if (localState.favorites.length === before) return false;
    ui.localFavorites = localState.favorites.slice();
    saveUi();
    return true;
}

function updateLocalFavoriteButton() {
    var btn = localState.els.favorite;
    if (!btn) return;
    var favorited = !!localState.path && isLocalFavorite(localState.path);
    var open = !!localFavoritesWindow.visible;
    btn.classList.toggle('favorited', favorited);
    btn.classList.toggle('active', open);
    btn.title = open ? '关闭收藏夹' : '打开收藏夹';
    if (favorited) btn.title += '（当前文件夹已收藏）';
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.innerHTML = '<i class="fa-' + (favorited ? 'solid' : 'regular') + ' fa-star"></i>';
}

function toggleCurrentLocalFavorite() {
    if (!localState.path) {
        toast('请先打开一个本地文件夹', 'info');
        return;
    }
    var name = localFavoriteDisplayName(localState.path);
    if (isLocalFavorite(localState.path)) {
        removeLocalFavorite(localState.path);
        toast('已取消收藏 ' + name, 'info');
    } else if (addLocalFavorite(localState.path)) {
        toast('已收藏 ' + name, 'success');
    }
    updateLocalFavoriteButton();
    renderLocalFavoritesWindow();
}

function localFavoritesWindowTemplate() {
    return LOCAL_FAVORITES_TEMPLATE;
}

function raiseLocalFavoritesWindow() {
    if (!localFavoritesWindow.root) return;
    localFavoritesWindow.z += 1;
    localFavoritesWindow.root.style.zIndex = String(localFavoritesWindow.z);
}

function positionLocalFavoritesWindow() {
    var win = localFavoritesWindow.root;
    if (!win) return;
    var width = Math.min(360, Math.max(290, Math.round(window.innerWidth * 0.28)));
    var itemCount = (localState.favorites || []).length;
    var height = itemCount
        ? Math.min(440, Math.max(240, 150 + Math.min(itemCount, 7) * 48))
        : 250;
    win.style.width = width + 'px';
    win.style.height = height + 'px';

    var panel = localState.root;
    var rect = panel && !panel.hidden ? panel.getBoundingClientRect() : null;
    var left = window.innerWidth - width - 32;
    var top = 88;
    if (rect && rect.width > 0) {
        left = rect.right + 12;
        if (left + width > window.innerWidth - 12) left = rect.left - width - 12;
        top = Math.max(12, Math.min(rect.top + 8, window.innerHeight - height - 12));
    }
    left = Math.max(12, Math.min(left, Math.max(12, window.innerWidth - width - 12)));
    top = Math.max(12, Math.min(top, Math.max(12, window.innerHeight - height - 12)));
    win.style.left = Math.round(left) + 'px';
    win.style.top = Math.round(top) + 'px';
}

function clampLocalFavoritesWindow() {
    var win = localFavoritesWindow.root;
    if (!win) return;
    var width = win.offsetWidth || 320;
    var height = win.offsetHeight || 380;
    var rect = win.getBoundingClientRect();
    var left = Math.max(12, Math.min(rect.left, Math.max(12, window.innerWidth - width - 12)));
    var top = Math.max(12, Math.min(rect.top, Math.max(12, window.innerHeight - height - 12)));
    win.style.left = Math.round(left) + 'px';
    win.style.top = Math.round(top) + 'px';
}

function enableLocalFavoritesDrag(win, head) {
    head.addEventListener('pointerdown', function (event) {
        if (event.button !== 0) return;
        if (event.target.closest && event.target.closest('button, input, select, textarea')) return;
        var rect = win.getBoundingClientRect();
        localFavoritesWindow.drag = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            left: rect.left,
            top: rect.top
        };
        head.classList.add('dragging');
        try { head.setPointerCapture(event.pointerId); } catch (err) { /* ignore */ }
        event.preventDefault();
    });

    head.addEventListener('pointermove', function (event) {
        var drag = localFavoritesWindow.drag;
        if (!drag || event.pointerId !== drag.pointerId) return;
        var width = win.offsetWidth || 320;
        var height = win.offsetHeight || 380;
        var left = Math.max(8, Math.min(drag.left + event.clientX - drag.startX,
            Math.max(8, window.innerWidth - width - 8)));
        var top = Math.max(8, Math.min(drag.top + event.clientY - drag.startY,
            Math.max(8, window.innerHeight - height - 8)));
        win.style.left = Math.round(left) + 'px';
        win.style.top = Math.round(top) + 'px';
        event.preventDefault();
    });

    function endDrag(event) {
        var drag = localFavoritesWindow.drag;
        if (!drag) return;
        if (event && event.pointerId != null && event.pointerId !== drag.pointerId) return;
        localFavoritesWindow.drag = null;
        head.classList.remove('dragging');
    }

    head.addEventListener('pointerup', endDrag);
    head.addEventListener('pointercancel', endDrag);
    head.addEventListener('lostpointercapture', endDrag);
}

function ensureLocalFavoritesWindow() {
    if (localFavoritesWindow.root) return;
    var win = document.createElement('div');
    win.className = 'local-favorites-window';
    win.setAttribute('role', 'dialog');
    win.setAttribute('aria-label', '收藏夹');
    win.tabIndex = -1;
    win.hidden = true;
    win.innerHTML = localFavoritesWindowTemplate();
    var host = $('view-ssh') || document.body;
    host.appendChild(win);

    localFavoritesWindow.root = win;
    localFavoritesWindow.els = {
        head: win.querySelector('.local-favorites-head'),
        count: win.querySelector('.local-fav-count'),
        current: win.querySelector('.local-favorites-current-path'),
        list: win.querySelector('.local-favorites-list'),
        empty: win.querySelector('.local-favorites-empty'),
        add: win.querySelector('.local-fav-add'),
        close: win.querySelector('.local-fav-close')
    };

    var els = localFavoritesWindow.els;
    if (els.close) els.close.addEventListener('click', closeLocalFavoritesWindow);
    if (els.add) els.add.addEventListener('click', toggleCurrentLocalFavorite);
    if (els.list) {
        els.list.addEventListener('dblclick', function (event) {
            var row = event.target.closest ? event.target.closest('.local-favorite-row') : null;
            if (!row || (event.target.closest && event.target.closest('.local-fav-remove'))) return;
            openLocalFavorite(row.dataset.path);
        });
        els.list.addEventListener('keydown', function (event) {
            var row = event.target.closest ? event.target.closest('.local-favorite-row') : null;
            if (!row || event.target !== row) return;
            if (event.key === 'Enter') {
                event.preventDefault();
                openLocalFavorite(row.dataset.path);
            } else if (event.key === 'Delete') {
                event.preventDefault();
                removeFavoriteAndRefresh(row.dataset.path);
            }
        });
    }

    win.addEventListener('pointerdown', raiseLocalFavoritesWindow, true);
    win.addEventListener('keydown', function (event) {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        closeLocalFavoritesWindow();
    });
    if (els.head) enableLocalFavoritesDrag(win, els.head);
}

function renderLocalFavoritesWindow() {
    if (!localFavoritesWindow.visible) return;
    ensureLocalFavoritesWindow();
    var win = localFavoritesWindow.root;
    var els = localFavoritesWindow.els;
    if (!win || !els.list) return;

    var favorites = localState.favorites || [];
    var hasPath = !!localState.path;
    var currentFavorite = hasPath && isLocalFavorite(localState.path);
    if (els.count) els.count.textContent = String(favorites.length);
    if (els.current) {
        els.current.textContent = localState.path || '未打开文件夹';
        els.current.title = localState.path || '';
    }
    if (els.add) {
        els.add.disabled = !hasPath;
        els.add.classList.toggle('active', currentFavorite);
        els.add.title = !hasPath
            ? '打开文件夹后可收藏'
            : (currentFavorite ? '取消收藏当前文件夹' : '收藏当前文件夹');
        els.add.setAttribute('aria-label', els.add.title);
        els.add.innerHTML = '<i class="fa-' + (currentFavorite ? 'solid' : 'regular') + ' fa-star"></i>' +
            '<span>' + (currentFavorite ? '取消收藏' : '收藏当前文件夹') + '</span>';
    }

    els.list.innerHTML = '';
    els.list.classList.toggle('hidden', !favorites.length);
    if (els.empty) els.empty.classList.toggle('hidden', !!favorites.length);

    favorites.forEach(function (favorite) {
        var displayName = localFavoriteDisplayName(favorite.path, favorite.name);
        var row = document.createElement('div');
        row.className = 'local-favorite-row' +
            (hasPath && localFavoriteKey(favorite.path) === localFavoriteKey(localState.path)
                ? ' active' : '');
        row.dataset.path = favorite.path;
        row.tabIndex = 0;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected',
            hasPath && localFavoriteKey(favorite.path) === localFavoriteKey(localState.path)
                ? 'true' : 'false');
        row.title = favorite.path + '\n双击打开';

        var icon = document.createElement('i');
        icon.className = 'fa-regular fa-folder';
        row.appendChild(icon);

        var info = document.createElement('div');
        info.className = 'local-favorite-info';
        var name = document.createElement('span');
        name.className = 'local-favorite-name';
        name.textContent = displayName;
        var path = document.createElement('span');
        path.className = 'local-favorite-path';
        path.textContent = favorite.path;
        info.appendChild(name);
        info.appendChild(path);
        row.appendChild(info);

        var remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'local-fav-remove';
        remove.title = '移除收藏';
        remove.setAttribute('aria-label', '移除收藏 ' + displayName);
        remove.innerHTML = '<i class="fa-regular fa-xmark"></i>';
        remove.addEventListener('click', function (event) {
            event.stopPropagation();
            removeFavoriteAndRefresh(favorite.path);
        });
        row.appendChild(remove);

        els.list.appendChild(row);
    });
}

function removeFavoriteAndRefresh(path) {
    var existing = localState.favorites.filter(function (item) {
        return localFavoriteKey(item.path) === localFavoriteKey(path);
    })[0];
    var name = localFavoriteDisplayName(path, existing && existing.name);
    if (!removeLocalFavorite(path)) return;
    updateLocalFavoriteButton();
    renderLocalFavoritesWindow();
    toast('已移除收藏 ' + name, 'info');
}

function openLocalFavorite(path) {
    if (!path) return;
    if (!isPanelVisible('local')) setPanelOpen('local', true);
    loadLocalDir(path);
    closeLocalFavoritesWindow();
}

function openLocalFavoritesWindow() {
    ensureLocalFavoritesWindow();
    var win = localFavoritesWindow.root;
    if (!win) return;
    win.hidden = false;
    if (!localFavoritesWindow.positioned) {
        positionLocalFavoritesWindow();
        localFavoritesWindow.positioned = true;
    } else {
        clampLocalFavoritesWindow();
    }
    localFavoritesWindow.visible = true;
    raiseLocalFavoritesWindow();
    renderLocalFavoritesWindow();
    updateLocalFavoriteButton();
    try { win.focus(); } catch (err) { /* ignore */ }
}

function closeLocalFavoritesWindow() {
    if (!localFavoritesWindow.root || !localFavoritesWindow.visible) return;
    localFavoritesWindow.visible = false;
    localFavoritesWindow.root.hidden = true;
    updateLocalFavoriteButton();
    if (localState.els.favorite) {
        try { localState.els.favorite.focus(); } catch (err) { /* ignore */ }
    }
}

function toggleLocalFavoritesWindow() {
    if (localFavoritesWindow.visible) closeLocalFavoritesWindow();
    else openLocalFavoritesWindow();
}

function setLocalStatus(text, isError) {
    var el = localState.els.status;
    if (!el) return;
    el.textContent = text || '—';
    el.title = text || '';
    el.classList.toggle('error', !!isError);
}

function updateLocalHiddenButton() {
    var btn = localState.els.hidden;
    if (!btn) return;
    var show = !!localState.showHidden;
    btn.classList.toggle('active', show);
    btn.title = show ? '不显示隐藏项目' : '显示隐藏文件';
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-pressed', show ? 'true' : 'false');
    btn.innerHTML = '<i class="fa-regular ' + (show ? 'fa-eye' : 'fa-eye-slash') + '"></i>';
}

function renderLocalRoots() {
    var select = localState.els.roots;
    if (!select) return;
    select.innerHTML = '';
    if (localState.els.pathInput) {
        localState.els.pathInput.placeholder = (localState.roots || {}).platform === 'win32'
            ? 'C:\\Users\\…' : '/home/user';
    }
    var placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = '位置…';
    select.appendChild(placeholder);
    var data = localState.roots || {};

    function addGroup(label, items) {
        if (!items || !items.length) return;
        var group = document.createElement('optgroup');
        group.label = label;
        items.forEach(function (item) {
            if (!item || !item.path) return;
            var option = document.createElement('option');
            option.value = item.path;
            option.textContent = item.label || item.path;
            option.title = item.path;
            group.appendChild(option);
        });
        if (group.children.length) select.appendChild(group);
    }

    addGroup('快速位置', data.places);
    addGroup(data.platform === 'win32' ? '磁盘' : '根目录', data.roots);
}

function renderLocalBreadcrumb() {
    var wrap = localState.els.breadcrumb;
    if (!wrap) return;
    wrap.innerHTML = '';
    var current = String(localState.path || '');
    if (!current) return;

    var normalized = current.replace(/\\/g, '/');
    var root = '';
    var rest = '';
    if (/^[A-Za-z]:\//.test(normalized)) {
        root = normalized.slice(0, 3);
        rest = normalized.slice(3);
    } else if (normalized.indexOf('//') === 0) {
        var unc = normalized.slice(2).split('/').filter(Boolean);
        if (unc.length >= 2) {
            root = '//' + unc[0] + '/' + unc[1];
            rest = unc.slice(2).join('/');
        } else {
            root = normalized;
        }
    } else {
        root = '/';
        rest = normalized.replace(/^\/+/, '');
    }

    var parts = rest.split('/').filter(Boolean);
    var rootButton = document.createElement('button');
    rootButton.type = 'button';
    rootButton.className = 'files-crumb' + (parts.length ? '' : ' current');
    rootButton.textContent = root === '/' ? '/' : root.replace(/\/+$/, '');
    rootButton.title = root;
    rootButton.addEventListener('click', function () { loadLocalDir(root); });
    wrap.appendChild(rootButton);

    var built = root === '/' ? '' : root.replace(/\/+$/, '');
    parts.forEach(function (part, index) {
        var sep = document.createElement('span');
        sep.className = 'files-crumb-sep';
        sep.textContent = '›';
        wrap.appendChild(sep);

        built += '/' + part;
        var target = built;
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'files-crumb' + (index === parts.length - 1 ? ' current' : '');
        btn.textContent = part;
        btn.title = target;
        btn.addEventListener('click', function () { loadLocalDir(target); });
        wrap.appendChild(btn);
    });
    wrap.scrollLeft = wrap.scrollWidth;
}

function visibleLocalEntries() {
    return localState.entries.filter(function (entry) {
        return localState.showHidden || !entry.hidden;
    });
}

function findLocalEntry(name) {
    for (var i = 0; i < localState.entries.length; i += 1) {
        if (localState.entries[i].name === name) return localState.entries[i];
    }
    return null;
}

function refreshLocalSelection() {
    if (!localState.els.list) return;
    var names = new Set(localState.selectedNames);
    Array.prototype.forEach.call(localState.els.list.querySelectorAll('.local-file-row'), function (row) {
        var selected = names.has(row.dataset.name);
        if (row.classList.contains('selected') === selected) return;
        row.classList.toggle('selected', selected);
        row.setAttribute('aria-selected', selected ? 'true' : 'false');
    });
}

function setLocalSelection(names) {
    localState.selectedNames = (names || []).slice();
    refreshLocalSelection();
}

function handleLocalRowClick(entry, event) {
    var visible = visibleLocalEntries();
    var names = localState.selectedNames.slice();
    if (event.shiftKey && localState.anchor) {
        var anchorIndex = -1;
        var targetIndex = -1;
        visible.forEach(function (item, index) {
            if (item.name === localState.anchor) anchorIndex = index;
            if (item.name === entry.name) targetIndex = index;
        });
        if (anchorIndex >= 0 && targetIndex >= 0) {
            names = visible.slice(Math.min(anchorIndex, targetIndex), Math.max(anchorIndex, targetIndex) + 1)
                .map(function (item) { return item.name; });
        } else {
            names = [entry.name];
            localState.anchor = entry.name;
        }
    } else if (event.ctrlKey || event.metaKey) {
        var at = names.indexOf(entry.name);
        if (at >= 0) names.splice(at, 1);
        else names.push(entry.name);
        localState.anchor = entry.name;
    } else {
        names = [entry.name];
        localState.anchor = entry.name;
    }
    setLocalSelection(names);
}

function clearRemoteDropHighlight() {
    Array.prototype.forEach.call(document.querySelectorAll('.file-row.drop-target-directory'), function (row) {
        row.classList.remove('drop-target-directory');
    });
    Array.prototype.forEach.call(document.querySelectorAll('.files-list.drop-target, .files-empty.drop-target'), function (node) {
        node.classList.remove('drop-target');
    });
}

function clearLocalDragState() {
    activeLocalDrag = null;
    Array.prototype.forEach.call(document.querySelectorAll('.local-file-row.dragging'), function (row) {
        row.classList.remove('dragging');
    });
    clearRemoteDropHighlight();
}

function hideLocalContextMenu() {
    var menu = localState.els.contextMenu;
    if (menu) menu.classList.add('hidden');
}

function updateLocalContextMenu() {
    var menu = localState.els.contextMenu;
    if (!menu) return;
    var selected = selectedLocalEntries();
    var hasPath = !!localState.path;
    var newDir = localState.els.contextNewDir;
    var edit = localState.els.contextEdit;
    var remove = localState.els.contextDelete;

    if (newDir) {
        newDir.disabled = !hasPath;
        newDir.title = hasPath ? '在当前文件夹新建目录' : '请先打开本地文件夹';
    }
    if (edit) {
        edit.disabled = !(selected.length === 1 && selected[0].type !== 'dir');
        edit.title = edit.disabled
            ? '请选择一个文件进行编辑'
            : '编辑 ' + selected[0].name;
    }
    if (remove) {
        remove.disabled = !selected.length;
        remove.title = selected.length
            ? '永久删除选中的 ' + selected.length + ' 个项目'
            : '请先选择文件或文件夹';
        var span = remove.querySelector('span');
        if (span) span.textContent = '删除' + (selected.length ? ' (' + selected.length + ')' : '');
    }
}

function showLocalContextMenu(event) {
    var menu = localState.els.contextMenu;
    if (!menu) return;
    updateLocalContextMenu();
    menu.classList.remove('hidden');
    menu.style.left = Math.max(6, Number(event.clientX) || 0) + 'px';
    menu.style.top = Math.max(6, Number(event.clientY) || 0) + 'px';
    var rect = menu.getBoundingClientRect();
    menu.style.left = Math.max(6,
        Math.min(Number(event.clientX) || 0, window.innerWidth - rect.width - 6)) + 'px';
    menu.style.top = Math.max(6,
        Math.min(Number(event.clientY) || 0, window.innerHeight - rect.height - 6)) + 'px';
}

function editSelectedLocalFile() {
    var selected = selectedLocalEntries();
    if (selected.length !== 1) {
        toast('请选择一个文件进行编辑', 'info');
        return;
    }
    if (selected[0].type === 'dir') {
        toast('文件夹不能编辑，请选择文件', 'info');
        return;
    }
    openLocalEditor(selected[0]);
}

function createLocalDirectory() {
    var dir = localState.path;
    if (!dir) {
        toast('请先打开本地文件夹', 'error');
        return;
    }
    openPrompt({
        title: '新建目录',
        label: '目录名称',
        placeholder: '例如 new-folder',
        validator: function (value) {
            if (/[\\/:*?"<>|]/.test(value)) {
                toast('目录名称不能包含 \\ / : * ? " < > |', 'error');
                return false;
            }
            if (value === '.' || value === '..') {
                toast('目录名称无效', 'error');
                return false;
            }
            if (localState.entries.some(function (entry) { return entry.name === value; })) {
                toast('同名文件或文件夹已存在', 'error');
                return false;
            }
            return true;
        },
        onConfirm: function (name) {
            var target = localPathJoin(dir, name);
            setLocalStatus('正在新建目录 ' + name + '…', false);
            localRequest('mkdir', { path: target }, 15000).then(function () {
                toast('已新建目录 ' + name, 'success');
                loadLocalDir(dir, { quiet: true });
            }).catch(function (err) {
                setLocalStatus(err.message || '新建目录失败', true);
                toast('新建目录失败：' + (err.message || '未知错误'), 'error');
            });
        }
    });
}

function deleteSelectedLocalEntries() {
    var entries = selectedLocalEntries();
    if (!entries.length) {
        toast('请先选择要删除的文件或文件夹', 'info');
        return;
    }

    var names = entries.map(function (entry) { return entry.name; });
    var preview = names.slice(0, 6).join('、') +
        (names.length > 6 ? ' 等 ' + names.length + ' 项' : '');
    var hasDirs = entries.some(function (entry) { return entry.type === 'dir'; });
    var message = '将永久删除 ' + entries.length + ' 个项目：' + preview + '。' +
        (hasDirs ? '目录会连同其中内容一起删除。' : '') +
        '删除后不可恢复，是否继续？';

    confirmDialog({
        title: '删除本地项目',
        message: message,
        type: 'danger',
        confirmText: '永久删除',
        cancelText: '取消',
        defaultConfirm: false
    }).then(function (ok) {
        if (!ok) return;
        var index = 0;
        var succeeded = [];
        var failures = [];

        function finish() {
            if (fileEditor.kind === 'local' && succeeded.some(function (entry) {
                return localPathContains(entry.path, fileEditor.path);
            })) {
                closeModal('ssh-file-editor-modal');
                resetEditor();
                toast('正在编辑的文件已被删除', 'info');
            }
            localState.selectedNames = [];
            localState.anchor = '';
            loadLocalDir(localState.path, { quiet: true });
            if (failures.length) {
                toast('已删除 ' + succeeded.length + ' 项，失败 ' + failures.length +
                    ' 项：' + failures[0].message, 'error');
            } else {
                toast('已删除 ' + succeeded.length + ' 个项目', 'success');
            }
        }

        function next() {
            if (index >= entries.length) {
                finish();
                return;
            }
            var entry = entries[index];
            index += 1;
            setLocalStatus('正在删除 ' + entry.name + '（' + index + '/' + entries.length + '）…', false);
            localRequest('delete', { path: entry.path }, 120000).then(function () {
                succeeded.push(entry);
                next();
            }).catch(function (err) {
                failures.push({ entry: entry, message: err.message || '未知错误' });
                next();
            });
        }

        next();
    });
}

function hasLocalDragType(dataTransfer) {
    if (!dataTransfer || !dataTransfer.types) return false;
    var types = dataTransfer.types;
    if (typeof types.indexOf === 'function') return types.indexOf(LOCAL_DRAG_MIME) >= 0;
    for (var i = 0; i < types.length; i += 1) {
        if (types[i] === LOCAL_DRAG_MIME) return true;
    }
    return false;
}

function hasNativeFileDrag(dataTransfer) {
    if (!dataTransfer || !dataTransfer.types) return false;
    var types = dataTransfer.types;
    if (typeof types.indexOf === 'function') return types.indexOf('Files') >= 0;
    for (var i = 0; i < types.length; i += 1) {
        if (types[i] === 'Files') return true;
    }
    return false;
}

function localDragItemsFromEvent(event) {
    if (activeLocalDrag && activeLocalDrag.items && activeLocalDrag.items.length) {
        return activeLocalDrag.items;
    }
    if (!event || !event.dataTransfer) return null;
    try {
        var raw = event.dataTransfer.getData(LOCAL_DRAG_MIME);
        if (!raw) return null;
        var parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : null;
    } catch (err) {
        return null;
    }
}

function handleLocalDragStart(event) {
    if (event.altKey) {
        event.preventDefault();
        return;
    }
    var row = event.target.closest ? event.target.closest('.local-file-row') : null;
    if (!row || !event.dataTransfer) return;
    var entry = findLocalEntry(row.dataset.name);
    if (!entry) {
        event.preventDefault();
        return;
    }
    if (localState.selectedNames.indexOf(entry.name) < 0) {
        localState.anchor = entry.name;
        setLocalSelection([entry.name]);
    }
    var items = localState.entries.filter(function (item) {
        return localState.selectedNames.indexOf(item.name) >= 0;
    }).map(function (item) {
        return { name: item.name, path: item.path, type: item.type, size: item.size || 0 };
    });
    if (!items.length) {
        event.preventDefault();
        return;
    }

    activeLocalDrag = { items: items };
    try {
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData(LOCAL_DRAG_MIME, JSON.stringify(items));
        event.dataTransfer.setData('text/plain', items.map(function (item) { return item.path; }).join('\n'));
    } catch (err) { /* ignore */ }
    Array.prototype.forEach.call(localState.els.list.querySelectorAll('.local-file-row'), function (item) {
        if (localState.selectedNames.indexOf(item.dataset.name) >= 0) item.classList.add('dragging');
    });
}

function buildLocalFileRow(entry) {
    var selected = localState.selectedNames.indexOf(entry.name) >= 0;
    var row = document.createElement('div');
    row.className = 'file-row local-file-row' + (selected ? ' selected' : '');
    row.dataset.name = entry.name;
    row.dataset.path = entry.path;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', selected ? 'true' : 'false');
    row.tabIndex = 0;
    row.draggable = true;
    row.title = entry.path + (entry.link ? '（链接）' : '') +
        (entry.mtime ? '\n' + new Date(entry.mtime).toLocaleString() : '') +
        (entry.type === 'dir' ? '\n双击进入' : '\n双击编辑') + ' · 按住 Alt 拖动框选';

    var icon = document.createElement('i');
    icon.className = fileIcon(entry) + ' file-icon' +
        (entry.type === 'dir' ? ' dir' : entry.type === 'link' ? ' link' : '');
    row.appendChild(icon);

    var name = document.createElement('span');
    name.className = 'file-name';
    name.textContent = entry.name;
    row.appendChild(name);

    var size = document.createElement('span');
    size.className = 'file-size';
    size.textContent = entry.type === 'dir' ? '' : formatBytes(entry.size);
    row.appendChild(size);

    row.addEventListener('click', function (event) {
        handleLocalRowClick(entry, event);
    });
    row.addEventListener('dblclick', function () {
        if (entry.type === 'dir') loadLocalDir(entry.path);
        else openLocalEditor(entry);
    });
    row.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
            event.preventDefault();
            if (entry.type === 'dir') loadLocalDir(entry.path);
            else openLocalEditor(entry);
        } else if (event.key === ' ') {
            event.preventDefault();
            localState.anchor = entry.name;
            setLocalSelection([entry.name]);
        }
    });
    return row;
}

function renderLocalFiles() {
    var list = localState.els.list;
    if (!list) return;
    var scroll = list.scrollTop;
    var visible = visibleLocalEntries();
    list.innerHTML = '';
    visible.forEach(function (entry) {
        list.appendChild(buildLocalFileRow(entry));
    });
    if (localState.els.count) localState.els.count.textContent = String(visible.length);
    if (localState.els.pathInput && document.activeElement !== localState.els.pathInput) {
        localState.els.pathInput.value = localState.path || '';
    }
    renderLocalBreadcrumb();
    updateLocalFavoriteButton();
    renderLocalFavoritesWindow();

    if (localState.els.empty) {
        var empty = !visible.length;
        localState.els.empty.classList.toggle('hidden', !empty);
        if (empty) {
            var span = localState.els.empty.querySelector('span');
            if (span) {
                if (!localState.path) span.textContent = '打开面板读取本地文件';
                else if (!localState.entries.length) span.textContent = '这个文件夹是空的';
                else span.textContent = '仅包含隐藏项目，点击眼睛按钮显示';
            }
        }
    }

    if (visible.length) {
        var dirs = visible.filter(function (entry) { return entry.type === 'dir'; }).length;
        setLocalStatus(visible.length + ' 项 · ' + dirs + ' 个文件夹 / ' +
            (visible.length - dirs) + ' 个文件' +
            (localState.truncated ? ' · 仅显示前 5000 项' : ''), false);
    } else if (localState.path) {
        setLocalStatus('空文件夹', false);
    } else {
        setLocalStatus('—', false);
    }
    refreshLocalSelection();
    list.scrollTop = scroll;
}

function renderLocalPlaceholder(message, isError) {
    localState.entries = [];
    localState.total = 0;
    localState.truncated = false;
    localState.selectedNames = [];
    localState.anchor = '';
    if (localState.els.list) localState.els.list.innerHTML = '';
    if (localState.els.count) localState.els.count.textContent = '0';
    if (localState.els.pathInput && !localState.path) localState.els.pathInput.value = '';
    renderLocalBreadcrumb();
    updateLocalFavoriteButton();
    renderLocalFavoritesWindow();
    if (localState.els.empty) {
        localState.els.empty.classList.remove('hidden');
        var span = localState.els.empty.querySelector('span');
        if (span) span.textContent = message || '打开面板读取本地文件';
    }
    setLocalStatus(message || '—', !!isError);
}

function loadLocalDir(path, options) {
    options = options || {};
    if (!localState.root || localState.disposed) return Promise.resolve();
    var target = String(path == null ? '' : path).trim();
    if (!target) return Promise.resolve();
    hideLocalContextMenu();

    var seq = ++localState.seq;
    localState.loading = true;
    if (!options.quiet) setLocalStatus('正在读取 ' + target + '…', false);

    return localRequest('list', { path: target }, 12000).then(function (result) {
        if (seq !== localState.seq || localState.disposed) return;
        localState.loading = false;
        localState.path = result.path || target;
        localState.entries = Array.isArray(result.entries) ? result.entries : [];
        localState.total = result.total || localState.entries.length;
        localState.truncated = !!result.truncated;
        localState.selectedNames = [];
        localState.anchor = '';
        renderLocalFiles();
    }).catch(function (err) {
        if (seq !== localState.seq || localState.disposed) return;
        localState.loading = false;
        var message = String(err && err.message || '读取本地目录失败');
        setLocalStatus(message, true);
        if (!options.quiet) toast('读取本地目录失败：' + message, 'error');
        if (!localState.entries.length) {
            renderLocalPlaceholder('无法读取本地目录：' + message, true);
            if (localState.els.pathInput && !options.quiet) localState.els.pathInput.value = target;
        } else if (localState.els.pathInput) {
            localState.els.pathInput.value = localState.path || '';
        }
        if (options.fallbackHome && localState.roots && localState.roots.home && target !== localState.roots.home) {
            loadLocalDir(localState.roots.home, { quiet: true, fallbackHome: false });
        }
    });
}

function ensureLocalRoots() {
    if (localState.roots) return Promise.resolve(localState.roots);
    return localRequest('roots', {}, 10000).then(function (result) {
        localState.roots = result;
        localState.platform = result.platform || 'win32';
        renderLocalRoots();
        updateLocalFavoriteButton();
        renderLocalFavoritesWindow();
        return result;
    });
}

function syncLocalBrowser(force) {
    if (!localState.root || localState.disposed) return;
    if (!isPanelVisible('local')) return;
    updateLocalHiddenButton();

    if (!bridge.token) {
        renderLocalPlaceholder('请先在右上角插头按钮配置 SSH 桥接', true);
        return;
    }
    if (force && localState.path) {
        loadLocalDir(localState.path, { quiet: true });
        return;
    }
    if (localState.loading) return;
    if (localState.path) {
        renderLocalFiles();
        return;
    }

    setLocalStatus('正在连接本地桥接…', false);
    ensureLocalRoots().then(function (roots) {
        if (!isPanelVisible('local')) return;
        var start = localState.path || roots.home || roots.cwd ||
            (roots.roots && roots.roots[0] && roots.roots[0].path);
        if (start) {
            loadLocalDir(start, { fallbackHome: !localState.path });
        } else {
            renderLocalPlaceholder('没有可浏览的本地位置', true);
        }
    }).catch(function (err) {
        renderLocalPlaceholder('无法读取本地文件：' + (err.message || '未知错误'), true);
        if (isPanelVisible('local')) {
            toast('无法读取本地文件：' + (err.message || '未知错误'), 'error');
        }
    });
}

function resetLocalBridge() {
    closeLocalBridge();
    hideLocalContextMenu();
    localState.roots = null;
    localState.path = '';
    localState.entries = [];
    localState.selectedNames = [];
    localState.anchor = '';
    renderLocalPlaceholder('桥接配置已更新，正在重新连接…', false);
    if (localState.root && isPanelVisible('local')) syncLocalBrowser(false);
}

function bindLocalBrowser() {
    var els = localState.els;

    if (els.roots) {
        els.roots.addEventListener('change', function () {
            var value = els.roots.value;
            els.roots.value = '';
            els.roots.blur();
            if (value) loadLocalDir(value);
        });
    }

    if (els.up) {
        els.up.addEventListener('click', function () {
            if (localState.path) loadLocalDir(localPathParent(localState.path));
        });
    }

    if (els.pathInput) {
        els.pathInput.addEventListener('keydown', function (event) {
            if (event.key === 'Enter') {
                event.preventDefault();
                var value = normalizeLocalInputPath(els.pathInput.value);
                if (value) {
                    els.pathInput.blur();
                    loadLocalDir(value);
                }
            } else if (event.key === 'Escape') {
                els.pathInput.value = localState.path || '';
                els.pathInput.blur();
            }
        });
        els.pathInput.addEventListener('focus', function () { els.pathInput.select(); });
    }

    if (els.refresh) {
        els.refresh.addEventListener('click', function () {
            if (localState.path) loadLocalDir(localState.path);
            else syncLocalBrowser(false);
        });
    }

    if (els.hidden) {
        els.hidden.addEventListener('click', function () {
            localState.showHidden = !localState.showHidden;
            ui.localShowHidden = localState.showHidden;
            localState.selectedNames = [];
            localState.anchor = '';
            updateLocalHiddenButton();
            renderLocalFiles();
            saveUi();
        });
    }

    if (els.favorite) {
        els.favorite.addEventListener('click', toggleLocalFavoritesWindow);
    }

    if (els.contextMenu) {
        els.contextMenu.addEventListener('contextmenu', function (event) {
            event.preventDefault();
        });
        if (els.contextNewDir) {
            els.contextNewDir.addEventListener('click', function () {
                hideLocalContextMenu();
                createLocalDirectory();
            });
        }
        if (els.contextEdit) {
            els.contextEdit.addEventListener('click', function () {
                hideLocalContextMenu();
                editSelectedLocalFile();
            });
        }
        if (els.contextDelete) {
            els.contextDelete.addEventListener('click', function () {
                hideLocalContextMenu();
                deleteSelectedLocalEntries();
            });
        }
        els.contextMenu.addEventListener('keydown', function (event) {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            hideLocalContextMenu();
        });
        document.addEventListener('mousedown', function (event) {
            if (!els.contextMenu.contains(event.target)) hideLocalContextMenu();
        });
        document.addEventListener('keydown', function (event) {
            if (event.key !== 'Escape') return;
            if (els.contextMenu.classList.contains('hidden')) return;
            event.preventDefault();
            event.stopPropagation();
            hideLocalContextMenu();
        }, true);
        window.addEventListener('resize', hideLocalContextMenu);
        window.addEventListener('blur', hideLocalContextMenu);
        document.addEventListener('meow:tabchange', function (event) {
            if (!event.detail || event.detail.tab !== 'ssh') hideLocalContextMenu();
        });
    }

    if (localState.body) {
        localState.body.addEventListener('contextmenu', function (event) {
            if (event.target.closest &&
                event.target.closest('input, select, textarea, button, .pane-head')) return;
            event.preventDefault();
            var row = event.target.closest ? event.target.closest('.local-file-row') : null;
            if (row) {
                var name = row.dataset.name;
                if (localState.selectedNames.indexOf(name) < 0) {
                    localState.anchor = name;
                    setLocalSelection([name]);
                }
            }
            showLocalContextMenu(event);
        });
    }

    if (els.list) {
        bindFileMarquee(localState, function (names) {
            localState.anchor = names[names.length - 1] || '';
            setLocalSelection(names);
        });
        els.list.addEventListener('dragstart', handleLocalDragStart);
        els.list.addEventListener('dragend', clearLocalDragState);
        els.list.addEventListener('scroll', hideLocalContextMenu);
        els.list.addEventListener('keydown', function (event) {
            var target = event.target;
            if (target && target.closest && target.closest('input, select, textarea')) return;
            var key = String(event.key || '').toLowerCase();
            if ((event.ctrlKey || event.metaKey) && key === 'a') {
                event.preventDefault();
                setLocalSelection(visibleLocalEntries().map(function (entry) { return entry.name; }));
            } else if (event.key === 'Escape') {
                if (localState.els.contextMenu &&
                    !localState.els.contextMenu.classList.contains('hidden')) {
                    event.preventDefault();
                    hideLocalContextMenu();
                } else {
                    setLocalSelection([]);
                }
            } else if (event.key === 'Delete') {
                event.preventDefault();
                hideLocalContextMenu();
                deleteSelectedLocalEntries();
            } else if (event.key === 'Backspace') {
                if (!localState.path) return;
                event.preventDefault();
                loadLocalDir(localPathParent(localState.path));
            }
        });
    }

    // 本地面板只负责浏览和作为拖动源；系统文件拖到这里时阻止浏览器打开文件。
    if (localState.body) {
        localState.body.addEventListener('dragover', function (event) {
            if (!hasNativeFileDrag(event.dataTransfer)) return;
            event.preventDefault();
            if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
        });
        localState.body.addEventListener('drop', function (event) {
            if (!hasNativeFileDrag(event.dataTransfer)) return;
            event.preventDefault();
            toast('请把文件拖到「远程文件」面板上传', 'info');
        });
    }

    document.addEventListener('dragend', clearLocalDragState);
}

function initLocalBrowser() {
    var panel = $('ssh-local-panel');
    if (!panel || localState.root) return;
    panel.innerHTML = '';

    var body = document.createElement('div');
    body.className = 'files-body local-body';
    body.innerHTML = LOCAL_BROWSER_TEMPLATE;
    panel.appendChild(body);

    localState.root = panel;
    localState.body = body;
    localState.showHidden = !!ui.localShowHidden;
    localState.favorites = normalizeLocalFavorites(ui.localFavorites);
    localState.els = {
        head: body.querySelector('.local-head'),
        title: body.querySelector('.local-title'),
        count: body.querySelector('.local-count'),
        list: body.querySelector('.local-list'),
        roots: body.querySelector('.local-roots'),
        pathInput: body.querySelector('.local-path-input'),
        breadcrumb: body.querySelector('.local-breadcrumb'),
        empty: body.querySelector('.local-empty'),
        status: body.querySelector('.local-status'),
        contextMenu: body.querySelector('.local-context-menu'),
        contextNewDir: body.querySelector('.local-context-newdir'),
        contextEdit: body.querySelector('.local-context-edit'),
        contextDelete: body.querySelector('.local-context-delete'),
        favorite: body.querySelector('.local-act-favorite'),
        hidden: body.querySelector('.local-act-hidden'),
        refresh: body.querySelector('.local-act-refresh'),
        up: body.querySelector('.local-act-up')
    };

    if (localState.els.contextMenu) document.body.appendChild(localState.els.contextMenu);
    if (localState.els.list) {
        localState.els.list.title = '双击文件夹进入、双击文件编辑；右键可新建目录 / 编辑 / 删除；' +
            'Ctrl/⌘ 点击多选，Shift 点击范围选择；拖动空白处框选，按住 Alt 可从项目上开始框选；' +
            '拖动文件或文件夹到「远程文件」即可上传';
    }
    if (localState.els.head) {
        localState.els.head.title = '拖动标题栏可停靠到上 / 下 / 左 / 右边缘';
    }

    bindLocalBrowser();
    updateLocalHiddenButton();
    updateLocalFavoriteButton();
    renderLocalPlaceholder('打开面板读取本地文件', false);
}
