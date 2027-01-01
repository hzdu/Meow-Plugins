/* workbench-ssh-files.js — 远程文件浏览、传输与在线编辑
   工作台 SSH 功能模块，按 views/workbench.html 中的顺序加载。
*/

'use strict';

// 远程文件（上传 / 下载 / 在线编辑 / 多窗口 / 传输队列）
// ======================================================================

var FILE_EDIT_LIMIT = 4 * 1024 * 1024;      // 与桥接端 read 上限一致
var FILE_UPLOAD_LIMIT = 256 * 1024 * 1024;
var FILE_DOWNLOAD_LIMIT = 200 * 1024 * 1024;
var REMOTE_ARCHIVE_SUFFIX = /\.(?:zip|tar\.gz|tar)$/i;

var FILE_BROWSER_TEMPLATE = [
    '<div class="pane-head files-head" title="拖动标题栏可停靠到上 / 下 / 左 / 右边缘">',
    '  <div class="pane-title">',
    '    <i class="fa-solid fa-folder-open"></i>',
    '    <span class="files-title">远程文件</span>',
    '    <span class="count-badge files-count">0</span>',
    '  </div>',
    '  <div class="pane-actions">',
    '    <button type="button" class="icon-ghost files-act-window" title="在新窗口打开远程文件">',
    '      <i class="fa-regular fa-window-restore"></i>',
    '    </button>',
    '    <button type="button" class="icon-ghost files-act-favorite" title="打开收藏夹" aria-label="打开收藏夹" aria-haspopup="dialog" aria-expanded="false">',
    '      <i class="fa-regular fa-star"></i>',
    '    </button>',
    '    <button type="button" class="icon-ghost files-act-sync-terminal" title="同步终端到当前目录" aria-label="同步终端到当前目录">',
    '      <i class="fa-regular fa-terminal"></i>',
    '    </button>',
    '    <button type="button" class="icon-ghost files-act-upload" title="上传文件">',
    '      <i class="fa-solid fa-arrow-up-from-bracket"></i>',
    '    </button>',
    '    <button type="button" class="icon-ghost files-act-refresh" title="刷新目录">',
    '      <i class="fa-solid fa-rotate"></i>',
    '    </button>',
    '    <button type="button" class="icon-ghost files-act-close" title="关闭文件面板">',
    '      <i class="fa-regular fa-xmark"></i>',
    '    </button>',
    '  </div>',
    '</div>',
    '<div class="files-pathbar">',
    '  <button type="button" class="files-nav-btn files-act-up" title="上级目录">',
    '    <i class="fa-solid fa-arrow-turn-up"></i>',
    '  </button>',
    '  <input type="text" class="files-path-input" placeholder="/path/to/dir" spellcheck="false"',
    '    autocomplete="off" aria-label="远程目录路径">',
    '</div>',
    '<nav class="files-path-nav" aria-label="远程目录导航">',
    '  <div class="files-breadcrumb"></div>',
    '  <button type="button" class="files-nav-btn files-path-toggle" aria-expanded="false" title="展开完整路径" aria-label="展开完整路径"></button>',
    '  <div class="files-path-menu" popover="auto" role="group" aria-label="全部目录层级"></div>',
    '</nav>',
    '<div class="files-context-menu hidden" role="menu" aria-label="远程文件操作">',
    '  <button type="button" class="files-context-item files-context-newfile" role="menuitem"><i class="fa-solid fa-file-circle-plus"></i><span>新建文件</span></button>',
    '  <button type="button" class="files-context-item files-context-newdir" role="menuitem"><i class="fa-solid fa-folder-plus"></i><span>新建文件夹</span></button>',
    '  <div class="files-context-separator"></div>',
    '  <button type="button" class="files-context-item files-context-edit" role="menuitem"><i class="fa-regular fa-pen-to-square"></i><span>编辑</span><kbd>Ctrl+E</kbd></button>',
    '  <button type="button" class="files-context-item files-context-extract" role="menuitem"><i class="fa-solid fa-file-zipper"></i><span>解压</span></button>',
    '  <button type="button" class="files-context-item files-context-copy" role="menuitem"><i class="fa-regular fa-copy"></i><span>复制</span><kbd>Ctrl+C</kbd></button>',
    '  <button type="button" class="files-context-item files-context-cut" role="menuitem"><i class="fa-solid fa-scissors"></i><span>剪切 / 移动</span><kbd>Ctrl+X</kbd></button>',
    '  <button type="button" class="files-context-item files-context-paste" role="menuitem"><i class="fa-regular fa-paste"></i><span>粘贴到此处</span><kbd>Ctrl+V</kbd></button>',
    '  <div class="files-context-separator"></div>',
    '  <button type="button" class="files-context-item danger files-context-delete" role="menuitem"><i class="fa-regular fa-trash-can"></i><span>删除</span><kbd>Del</kbd></button>',
    '</div>',
    '<div class="files-list" role="listbox" aria-multiselectable="true"></div>',
    '<div class="files-empty hidden">',
    '  <i class="fa-solid fa-folder-open"></i>',
    '  <span>连接服务器后可浏览远程文件</span>',
    '</div>',
    '<div class="files-transfers hidden">',
    '  <div class="files-transfers-head">',
    '    <span class="files-transfers-title">传输队列 <b class="files-transfer-count">0</b></span>',
    '    <span class="files-transfer-tools">',
    '      <button type="button" class="icon-ghost files-transfer-pause" title="暂停选中的上传">',
    '        <i class="fa-regular fa-pause"></i>',
    '      </button>',
    '      <button type="button" class="icon-ghost files-transfer-cancel" title="取消选中的上传">',
    '        <i class="fa-regular fa-circle-xmark"></i>',
    '      </button>',
    '      <button type="button" class="icon-ghost files-transfer-clear" title="清除已结束的任务">',
    '        <i class="fa-regular fa-broom"></i>',
    '      </button>',
    '    </span>',
    '  </div>',
    '  <div class="files-transfer-list" role="list" aria-label="传输队列"></div>',
    '</div>',
    '<div class="pane-foot files-foot">',
    '  <span class="files-status">—</span>',
    '  <span class="files-drop-hint">拖拽文件到此处可上传</span>',
    '</div>',
    '<input type="file" class="files-upload-input" multiple hidden>'
].join('');

var REMOTE_FAVORITES_TEMPLATE = [
    '<div class="local-favorites-head">',
    '  <div class="local-favorites-title">',
    '    <i class="fa-solid fa-star"></i>',
    '    <span>远程收藏夹</span>',
    '    <span class="count-badge local-fav-count">0</span>',
    '    <span class="remote-favorites-server"></span>',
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
    '<div class="local-favorites-current" title="当前远程文件夹；右上角星标可收藏或取消收藏">',
    '  <i class="fa-regular fa-folder-open"></i>',
    '  <span class="local-favorites-current-path">未打开文件夹</span>',
    '</div>',
    '<div class="local-favorites-list" role="listbox" aria-label="收藏的远程文件夹"></div>',
    '<div class="local-favorites-empty hidden">',
    '  <i class="fa-regular fa-star"></i>',
    '  <span>还没有收藏远程文件夹<br>点击右上角星标收藏当前文件夹</span>',
    '</div>',
    '<div class="local-favorites-foot">',
    '  <i class="fa-regular fa-hand-pointer"></i>',
    '  <span>双击打开 · 行尾 × 移除</span>',
    '</div>'
].join('');

var fileBrowsers = [];
var files = null;               // 停靠面板实例（沿用旧名字）
var fileWindowSeq = 0;
var fileWindowZ = 60;
var fileTransferSeq = 0;
var fileClipboard = null;
var activeFileDrag = null;
var extractingArchives = new Set();
var deletingRemotePaths = new Set();
var remoteFavoritesWindow = {
    root: null,
    els: {},
    visible: false,
    browserId: '',
    positioned: false,
    drag: null,
    z: 100
};

var fileEditor = {
    kind: 'remote',
    browserId: '',
    sessionId: '',
    dir: '',
    path: '',
    name: '',
    original: '',
    dirty: false,
    saving: false
};

// ---------------------------------------------------------------- 工具函数

function findSession(id) {
    for (var i = 0; i < sessions.length; i++) {
        if (sessions[i].id === id) return sessions[i];
    }
    return null;
}

function filePathJoin(dir, name) {
    var base = String(dir || '/');
    var child = String(name == null ? '' : name);
    if (child.charAt(0) === '/') return child;
    if (base === '/') return '/' + child;
    return base.replace(/\/+$/, '') + '/' + child;
}

function shellQuote(value) {
    return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

function filePathParent(path) {
    var value = String(path || '/').replace(/\/+$/, '');
    if (!value || value === '/') return '/';
    var index = value.lastIndexOf('/');
    if (index <= 0) return '/';
    return value.slice(0, index);
}

function formatBytes(bytes) {
    var value = Number(bytes) || 0;
    if (value < 1024) return value + ' B';
    if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
    if (value < 1024 * 1024 * 1024) return (value / 1024 / 1024).toFixed(1) + ' MB';
    return (value / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

function formatSpeed(bytesPerSec) {
    var value = Number(bytesPerSec) || 0;
    if (value <= 0) return '';
    if (value < 1024) return Math.round(value) + ' B/s';
    if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB/s';
    return (value / 1024 / 1024).toFixed(1) + ' MB/s';
}

function formatEta(seconds) {
    var value = Number(seconds);
    if (!isFinite(value) || value <= 0) return '';
    var total = Math.max(1, Math.round(value));
    if (total < 60) return total + ' 秒';
    var minutes = Math.floor(total / 60);
    if (minutes < 60) return minutes + ' 分 ' + (total % 60) + ' 秒';
    return Math.floor(minutes / 60) + ' 小时 ' + (minutes % 60) + ' 分';
}

function fileIcon(entry) {
    if (entry.type === 'dir') return 'fa-regular fa-folder';
    if (entry.type === 'link') return 'fa-regular fa-link';
    var name = String(entry.name || '').toLowerCase();
    var dot = name.lastIndexOf('.');
    var ext = dot >= 0 ? name.slice(dot + 1) : '';
    if (/^(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/.test(ext)) return 'fa-regular fa-file-image';
    if (/^(zip|gz|tgz|bz2|xz|7z|rar|tar)$/.test(ext)) return 'fa-solid fa-file-zipper';
    if (/^(exe|dll|so|bin|deb|rpm|apk|jar|class|wasm)$/.test(ext)) return 'fa-solid fa-file-binary';
    if (/^(js|mjs|cjs|ts|tsx|jsx|json|md|txt|log|conf|cfg|ini|yml|yaml|toml|xml|html?|css|scss|sh|bash|zsh|py|go|rs|java|c|h|cpp|hpp|cs|php|rb|sql|env|service|nginx)$/.test(ext)) return 'fa-regular fa-file-lines';
    return 'fa-regular fa-file';
}

function fileBrowserById(id) {
    for (var i = 0; i < fileBrowsers.length; i++) {
        if (fileBrowsers[i].id === id) return fileBrowsers[i];
    }
    return null;
}

function normalizeRemoteFavorites(raw) {
    var result = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
    Object.keys(raw).forEach(function (serverKey) {
        var list = [];
        var seen = {};
        var source = Array.isArray(raw[serverKey]) ? raw[serverKey] : [];
        source.forEach(function (item) {
            var path = typeof item === 'string' ? item :
                (item && typeof item.path === 'string' ? item.path : '');
            path = String(path || '').trim();
            if (!path || seen[path] || list.length >= 30) return;
            seen[path] = true;
            var name = item && typeof item === 'object' && typeof item.name === 'string'
                ? item.name.trim() : '';
            list.push({ path: path, name: name || remoteFavoriteLabel(path) });
        });
        if (list.length) result[String(serverKey)] = list;
    });
    return result;
}

function remoteFavoriteLabel(path) {
    var value = String(path == null ? '' : path).replace(/\/+$/, '');
    if (!value) return '/';
    var index = value.lastIndexOf('/');
    return value.slice(index + 1) || '/';
}

function remoteFavoriteKey(path) {
    var value = String(path == null ? '' : path).replace(/\/+$/, '');
    return value || '/';
}

function remoteFavoriteSession(browser) {
    if (!browser) return null;
    return browserSession(browser);
}

function remoteFavoriteServerKey(browser) {
    var session = remoteFavoriteSession(browser);
    if (!session) return '';
    if (session.serverId != null && String(session.serverId)) return String(session.serverId);
    return [String(session.host || '').toLowerCase(), String(session.port || 22),
        String(session.username || '')].join('\u0000');
}

function remoteFavoritesForBrowser(browser, create) {
    var key = remoteFavoriteServerKey(browser);
    if (!key) return [];
    if (!ui.remoteFavorites || typeof ui.remoteFavorites !== 'object' || Array.isArray(ui.remoteFavorites)) {
        ui.remoteFavorites = {};
    }
    if (!Array.isArray(ui.remoteFavorites[key])) {
        if (!create) return [];
        ui.remoteFavorites[key] = [];
    }
    return ui.remoteFavorites[key];
}

function isRemoteFavorite(browser, path) {
    var key = remoteFavoriteKey(path);
    return !!path && remoteFavoritesForBrowser(browser, false).some(function (item) {
        return remoteFavoriteKey(item.path) === key;
    });
}

function addRemoteFavorite(browser, path) {
    var value = String(path || '').trim();
    if (!value || !remoteFavoriteServerKey(browser) || isRemoteFavorite(browser, value)) return false;
    var list = remoteFavoritesForBrowser(browser, true);
    if (list.length >= 30) {
        toast('每台服务器最多保留 30 个远程收藏位置', 'info');
        return false;
    }
    list.push({ path: value, name: remoteFavoriteLabel(value) });
    saveUi();
    fileBrowsers.forEach(updateRemoteFavoriteButton);
    return true;
}

function removeRemoteFavorite(browser, path) {
    var list = remoteFavoritesForBrowser(browser, false);
    var key = remoteFavoriteKey(path);
    var before = list.length;
    var next = list.filter(function (item) { return remoteFavoriteKey(item.path) !== key; });
    if (next.length === before) return false;
    var serverKey = remoteFavoriteServerKey(browser);
    if (serverKey) {
        if (next.length) ui.remoteFavorites[serverKey] = next;
        else delete ui.remoteFavorites[serverKey];
    }
    saveUi();
    fileBrowsers.forEach(updateRemoteFavoriteButton);
    return true;
}

function updateRemoteFavoriteButton(browser) {
    if (!browser || !browser.els || !browser.els.favorite) return;
    var button = browser.els.favorite;
    var hasSession = !!remoteFavoriteSession(browser);
    var count = remoteFavoritesForBrowser(browser, false).length;
    var favorited = count > 0 && isRemoteFavorite(browser, browser.path);
    var active = !!(remoteFavoritesWindow.visible && remoteFavoritesWindow.browserId === browser.id);
    button.disabled = !hasSession;
    button.classList.toggle('has-favorites', count > 0);
    button.classList.toggle('favorited', favorited);
    button.classList.toggle('active', active);
    button.title = hasSession ? (active ? '关闭收藏夹' : '打开收藏夹') : '连接服务器后可使用收藏夹';
    if (count) button.title += '（' + count + ' 项' + (favorited ? '，当前目录已收藏' : '') + '）';
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-expanded', active ? 'true' : 'false');
    button.querySelector('i').className = 'fa-' + (favorited ? 'solid' : 'regular') + ' fa-star';
}

function toggleCurrentRemoteFavorite(browser) {
    var session = remoteFavoriteSession(browser);
    if (!session || !browser.path) {
        toast(!session ? '请先连接服务器' : '请先打开一个远程文件夹', 'info');
        return;
    }
    var name = remoteFavoriteLabel(browser.path);
    if (isRemoteFavorite(browser, browser.path)) {
        removeRemoteFavorite(browser, browser.path);
        toast('已取消收藏 ' + name, 'info');
    } else if (addRemoteFavorite(browser, browser.path)) {
        toast('已收藏 ' + name, 'success');
    }
    renderRemoteFavoritesWindow();
}

function raiseRemoteFavoritesWindow() {
    if (!remoteFavoritesWindow.root) return;
    remoteFavoritesWindow.z += 1;
    remoteFavoritesWindow.root.style.zIndex = String(remoteFavoritesWindow.z);
}

function positionRemoteFavoritesWindow(browser) {
    var win = remoteFavoritesWindow.root;
    if (!win) return;
    var width = Math.min(370, Math.max(300, Math.round(window.innerWidth * 0.29)));
    var count = remoteFavoritesForBrowser(browser, false).length;
    var height = count ? Math.min(450, Math.max(245, 150 + Math.min(count, 7) * 48)) : 255;
    win.style.width = width + 'px';
    win.style.height = height + 'px';

    var anchor = browser && browser.root;
    var rect = anchor && !anchor.hidden ? anchor.getBoundingClientRect() : null;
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

function clampRemoteFavoritesWindow() {
    var win = remoteFavoritesWindow.root;
    if (!win) return;
    var width = win.offsetWidth || 330;
    var height = win.offsetHeight || 380;
    var rect = win.getBoundingClientRect();
    win.style.left = Math.round(Math.max(12, Math.min(rect.left,
        Math.max(12, window.innerWidth - width - 12)))) + 'px';
    win.style.top = Math.round(Math.max(12, Math.min(rect.top,
        Math.max(12, window.innerHeight - height - 12)))) + 'px';
}

function enableRemoteFavoritesDrag(win, head) {
    head.addEventListener('pointerdown', function (event) {
        if (event.button !== 0 || (event.target.closest && event.target.closest('button'))) return;
        var rect = win.getBoundingClientRect();
        remoteFavoritesWindow.drag = {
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
        var drag = remoteFavoritesWindow.drag;
        if (!drag || event.pointerId !== drag.pointerId) return;
        var width = win.offsetWidth || 330;
        var height = win.offsetHeight || 380;
        win.style.left = Math.round(Math.max(8, Math.min(drag.left + event.clientX - drag.startX,
            Math.max(8, window.innerWidth - width - 8)))) + 'px';
        win.style.top = Math.round(Math.max(8, Math.min(drag.top + event.clientY - drag.startY,
            Math.max(8, window.innerHeight - height - 8)))) + 'px';
        event.preventDefault();
    });
    function endDrag(event) {
        var drag = remoteFavoritesWindow.drag;
        if (!drag || (event && event.pointerId != null && event.pointerId !== drag.pointerId)) return;
        remoteFavoritesWindow.drag = null;
        head.classList.remove('dragging');
    }
    head.addEventListener('pointerup', endDrag);
    head.addEventListener('pointercancel', endDrag);
    head.addEventListener('lostpointercapture', endDrag);
}

function ensureRemoteFavoritesWindow() {
    if (remoteFavoritesWindow.root) return;
    var win = document.createElement('div');
    win.className = 'local-favorites-window remote-favorites-window';
    win.setAttribute('role', 'dialog');
    win.setAttribute('aria-label', '远程收藏夹');
    win.tabIndex = -1;
    win.hidden = true;
    win.innerHTML = REMOTE_FAVORITES_TEMPLATE;
    (document.getElementById('view-ssh') || document.body).appendChild(win);
    remoteFavoritesWindow.root = win;
    remoteFavoritesWindow.els = {
        head: win.querySelector('.local-favorites-head'),
        count: win.querySelector('.local-fav-count'),
        server: win.querySelector('.remote-favorites-server'),
        current: win.querySelector('.local-favorites-current-path'),
        list: win.querySelector('.local-favorites-list'),
        empty: win.querySelector('.local-favorites-empty'),
        add: win.querySelector('.local-fav-add'),
        close: win.querySelector('.local-fav-close')
    };
    var els = remoteFavoritesWindow.els;
    if (els.close) els.close.addEventListener('click', closeRemoteFavoritesWindow);
    if (els.add) els.add.addEventListener('click', function () {
        var browser = fileBrowserById(remoteFavoritesWindow.browserId);
        if (browser) toggleCurrentRemoteFavorite(browser);
    });
    if (els.list) {
        els.list.addEventListener('dblclick', function (event) {
            var row = event.target.closest ? event.target.closest('.local-favorite-row') : null;
            if (!row || (event.target.closest && event.target.closest('.local-fav-remove'))) return;
            openRemoteFavorite(row.dataset.path);
        });
        els.list.addEventListener('keydown', function (event) {
            var row = event.target.closest ? event.target.closest('.local-favorite-row') : null;
            if (!row || event.target !== row) return;
            if (event.key === 'Enter') {
                event.preventDefault();
                openRemoteFavorite(row.dataset.path);
            } else if (event.key === 'Delete') {
                event.preventDefault();
                removeRemoteFavoriteAndRefresh(row.dataset.path);
            }
        });
    }
    win.addEventListener('pointerdown', raiseRemoteFavoritesWindow, true);
    win.addEventListener('keydown', function (event) {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        closeRemoteFavoritesWindow();
    });
    if (els.head) enableRemoteFavoritesDrag(win, els.head);
}

function renderRemoteFavoritesWindow() {
    if (!remoteFavoritesWindow.visible) return;
    var browser = fileBrowserById(remoteFavoritesWindow.browserId);
    if (!browser || browser.disposed) {
        closeRemoteFavoritesWindow();
        return;
    }
    ensureRemoteFavoritesWindow();
    var els = remoteFavoritesWindow.els;
    var session = remoteFavoriteSession(browser);
    var favorites = remoteFavoritesForBrowser(browser, false);
    var hasPath = !!(session && browser.path);
    var currentFavorite = hasPath && isRemoteFavorite(browser, browser.path);
    if (els.count) els.count.textContent = String(favorites.length);
    if (els.server) {
        els.server.textContent = session ? (session.title || session.host || '服务器') : '未连接';
        els.server.title = session ? (session.username + '@' + session.host + ':' + session.port) : '';
    }
    if (els.current) {
        els.current.textContent = hasPath ? browser.path : '未打开文件夹';
        els.current.title = hasPath ? browser.path : '';
    }
    if (els.add) {
        els.add.disabled = !hasPath;
        els.add.classList.toggle('active', currentFavorite);
        els.add.title = !hasPath ? '打开远程文件夹后可收藏' :
            (currentFavorite ? '取消收藏当前文件夹' : '收藏当前文件夹');
        els.add.setAttribute('aria-label', els.add.title);
        els.add.innerHTML = '<i class="fa-' + (currentFavorite ? 'solid' : 'regular') + ' fa-star"></i>' +
            '<span>' + (currentFavorite ? '取消收藏' : '收藏当前文件夹') + '</span>';
    }
    if (!els.list) return;
    els.list.innerHTML = '';
    els.list.classList.toggle('hidden', !favorites.length);
    if (els.empty) els.empty.classList.toggle('hidden', !!favorites.length);
    favorites.forEach(function (favorite) {
        var active = hasPath && remoteFavoriteKey(favorite.path) === remoteFavoriteKey(browser.path);
        var row = document.createElement('div');
        row.className = 'local-favorite-row' + (active ? ' active' : '');
        row.dataset.path = favorite.path;
        row.tabIndex = 0;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', active ? 'true' : 'false');
        row.title = favorite.path + '\n双击打开';
        var icon = document.createElement('i');
        icon.className = 'fa-regular fa-folder';
        row.appendChild(icon);
        var info = document.createElement('div');
        info.className = 'local-favorite-info';
        var name = document.createElement('span');
        name.className = 'local-favorite-name';
        name.textContent = favorite.name || remoteFavoriteLabel(favorite.path);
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
        remove.setAttribute('aria-label', '移除收藏 ' + name.textContent);
        remove.innerHTML = '<i class="fa-regular fa-xmark"></i>';
        remove.addEventListener('click', function (event) {
            event.stopPropagation();
            removeRemoteFavoriteAndRefresh(favorite.path);
        });
        row.appendChild(remove);
        els.list.appendChild(row);
    });
    updateRemoteFavoriteButton(browser);
}

function removeRemoteFavoriteAndRefresh(path) {
    var browser = fileBrowserById(remoteFavoritesWindow.browserId);
    if (!browser) return;
    var existing = remoteFavoritesForBrowser(browser, false).filter(function (item) {
        return remoteFavoriteKey(item.path) === remoteFavoriteKey(path);
    })[0];
    if (!removeRemoteFavorite(browser, path)) return;
    renderRemoteFavoritesWindow();
    toast('已移除收藏 ' + (existing && existing.name || remoteFavoriteLabel(path)), 'info');
}

function openRemoteFavorite(path) {
    var browser = fileBrowserById(remoteFavoritesWindow.browserId);
    if (!browser || !remoteFavoriteSession(browser)) {
        toast('请先连接服务器', 'error');
        return;
    }
    if (!path) return;
    loadBrowserDir(browser, path, { noFallback: true });
    closeRemoteFavoritesWindow();
}

function openRemoteFavoritesWindow(browser) {
    var session = remoteFavoriteSession(browser);
    if (!browser || !session) {
        toast('请先连接服务器', 'error');
        return;
    }
    ensureRemoteFavoritesWindow();
    var oldBrowser = fileBrowserById(remoteFavoritesWindow.browserId);
    remoteFavoritesWindow.browserId = browser.id;
    if (oldBrowser && oldBrowser !== browser) updateRemoteFavoriteButton(oldBrowser);
    remoteFavoritesWindow.root.hidden = false;
    if (!remoteFavoritesWindow.positioned || oldBrowser !== browser) {
        positionRemoteFavoritesWindow(browser);
        remoteFavoritesWindow.positioned = true;
    } else {
        clampRemoteFavoritesWindow();
    }
    remoteFavoritesWindow.visible = true;
    raiseRemoteFavoritesWindow();
    renderRemoteFavoritesWindow();
    updateRemoteFavoriteButton(browser);
    try { remoteFavoritesWindow.root.focus(); } catch (err) { /* ignore */ }
}

function closeRemoteFavoritesWindow() {
    if (!remoteFavoritesWindow.root || !remoteFavoritesWindow.visible) return;
    var browser = fileBrowserById(remoteFavoritesWindow.browserId);
    remoteFavoritesWindow.visible = false;
    remoteFavoritesWindow.root.hidden = true;
    remoteFavoritesWindow.browserId = '';
    if (browser) updateRemoteFavoriteButton(browser);
    if (browser && browser.els.favorite) {
        try { browser.els.favorite.focus(); } catch (err) { /* ignore */ }
    }
}

function toggleRemoteFavoritesWindow(browser) {
    if (remoteFavoritesWindow.visible && remoteFavoritesWindow.browserId === browser.id) {
        closeRemoteFavoritesWindow();
    } else {
        openRemoteFavoritesWindow(browser);
    }
}

function browserSession(browser) {
    if (!browser) return null;
    var session = browser.docked ? getActiveSession() : findSession(browser.sessionId);
    if (!session || session.status !== 'connected' || !session.real) return null;
    return session;
}

function selectedFileEntries(browser) {
    var names = browser && Array.isArray(browser.selectedNames)
        ? browser.selectedNames : (browser && browser.selected ? [browser.selected] : []);
    return names.map(function (name) {
        for (var i = 0; i < browser.entries.length; i++) {
            if (browser.entries[i].name === name) return browser.entries[i];
        }
        return null;
    }).filter(Boolean);
}

function hideFileContextMenu(browser) {
    if (browser && browser.els && browser.els.contextMenu) browser.els.contextMenu.classList.add('hidden');
}

function isRemoteArchive(entry) {
    return entry && entry.type === 'file' && validateRemoteEntryName(entry.name) &&
        REMOTE_ARCHIVE_SUFFIX.test(entry.name);
}

function remoteEntryKey(session, dir, entry) {
    return session.id + ':' + filePathJoin(dir, entry.name);
}

function updateFileContextMenu(browser) {
    if (!browser || !browser.els.contextMenu) return;
    var selected = selectedFileEntries(browser);
    var selectedCount = selected.length;
    var single = selectedCount === 1 ? selected[0] : null;
    var session = browserSession(browser);
    var sourceSession = fileClipboard && findSession(fileClipboard.sessionId);
    var canPaste = !!(fileClipboard && fileClipboard.items.length && sourceSession &&
        sourceSession.status === 'connected' && session && browser.path);
    var copy = browser.els.contextCopy;
    var cut = browser.els.contextCut;
    var paste = browser.els.contextPaste;
    var edit = browser.els.contextEdit;
    var extract = browser.els.contextExtract;
    var remove = browser.els.contextDelete;
    var canCreate = !!(session && browser.path);
    if (browser.els.contextNewFile) browser.els.contextNewFile.disabled = !canCreate;
    if (browser.els.contextNewDir) browser.els.contextNewDir.disabled = !canCreate;
    if (copy) {
        copy.disabled = !selectedCount || !session;
        copy.querySelector('span').textContent = '复制' + (selectedCount ? ' (' + selectedCount + ')' : '');
    }
    if (cut) {
        cut.disabled = !selectedCount || !session;
        cut.querySelector('span').textContent = '剪切 / 移动' + (selectedCount ? ' (' + selectedCount + ')' : '');
    }
    if (paste) {
        paste.disabled = !canPaste;
        paste.querySelector('span').textContent = canPaste
            ? '粘贴到此处 (' + fileClipboard.items.length + ')' : '粘贴到此处';
        paste.title = canPaste ? '' : fileClipboard && fileClipboard.items.length
            ? '源 SSH 会话需要保持连接' : '剪贴板为空';
    }
    if (edit) {
        var canEdit = !!(single && single.type !== 'dir' && session);
        edit.disabled = !canEdit;
        edit.title = canEdit ? '在线编辑（Ctrl+E）' : '请选择一个文件';
    }
    if (extract) {
        var supported = canCreate && isRemoteArchive(single);
        var pending = supported && extractingArchives.has(remoteEntryKey(session, browser.path, single));
        extract.disabled = !supported || pending;
        extract.title = pending ? '正在解压，请稍候' : extract.disabled
            ? '请选择一个 .zip、.tar.gz 或 .tar 文件' : '解压到当前目录或新文件夹';
    }
    if (remove) {
        remove.disabled = !selectedCount || !session || selected.some(function (entry) {
            return deletingRemotePaths.has(remoteEntryKey(session, browser.path, entry));
        });
        remove.querySelector('span').textContent = '删除' + (selectedCount ? ' (' + selectedCount + ')' : '');
    }
}

function editSelectedRemoteFile(browser) {
    var selected = selectedFileEntries(browser);
    if (selected.length !== 1) {
        toast(selected.length ? '请只选择一个文件编辑' : '请先选择要编辑的文件', 'info');
        return;
    }
    if (selected[0].type === 'dir') {
        toast('文件夹不能编辑，请选择文件', 'info');
        return;
    }
    openEditor(browser, selected[0]);
}

function extractSelectedRemoteFile(browser) {
    var session = browserSession(browser);
    var selected = selectedFileEntries(browser);
    var dir = browser.path;
    if (!session || !dir || selected.length !== 1 || !isRemoteArchive(selected[0])) return;
    var key = remoteEntryKey(session, dir, selected[0]);
    if (extractingArchives.has(key)) return;
    var real = session.real;
    var archive = selected[0].name;

    function sameDirectory() {
        return !browser.disposed && browserSession(browser) === session && session.real === real && browser.path === dir;
    }

    function extract(name) {
        if (!sameDirectory()) {
            toast('远程目录或会话已切换，请重新选择压缩包', 'info');
            return;
        }
        if (extractingArchives.has(key)) return;
        extractingArchives.add(key);
        setBrowserStatus(browser, '正在解压 ' + archive + '…', false, true);
        real.sftpExtract(filePathJoin(dir, archive), name).then(function (result) {
            if (typeof result.fileCount === 'number') {
                toast('已解压 ' + result.fileCount + ' 个文件到 ' + result.path, 'success');
            } else if (/\.zip$/i.test(archive)) {
                toast('旧版桥接已执行解压，但未核对 ZIP 内容。请更新并重启 SSH 桥接。', 'info');
            } else {
                toast('已解压到 ' + result.path, 'success');
            }
            refreshFileBrowsersForPaths(session.id, [result.path], true);
        }).catch(function (err) {
            var message = '解压失败：' + err.message;
            if (sameDirectory()) setBrowserStatus(browser, message, true);
            toast(message, 'error');
        }).finally(function () {
            extractingArchives.delete(key);
            fileBrowsers.forEach(updateFileContextMenu);
        });
    }

    confirmDialog({
        title: '解压远程文件',
        message: '是否将「' + archive + '」直接解压到当前目录？同名文件将被覆盖，同名文件夹将合并。',
        type: 'info',
        confirmText: '是，直接解压',
        cancelText: '否，新建文件夹',
        defaultConfirm: true,
        distinguishDismiss: true
    }).then(function (direct) {
        if (direct === true) extract();
        else if (direct === false && sameDirectory()) promptRemoteExtractFolder(browser, archive, extract);
    });
}

function promptRemoteExtractFolder(browser, archive, onConfirm) {
    var stem = archive.replace(REMOTE_ARCHIVE_SUFFIX, '').trim();
    if (!validateRemoteEntryName(stem)) stem = '解压文件';
    var existing = new Set(browser.entries.map(function (entry) { return entry.name; }));
    var suggestion = stem;
    for (var i = 2; existing.has(suggestion); i++) suggestion = stem + ' (' + i + ')';

    openPrompt({
        title: '解压远程文件',
        label: '新文件夹名称',
        value: suggestion,
        maxLength: 255,
        hint: '将 ' + archive + ' 解压到当前目录下的新文件夹，保留原压缩包。',
        validator: function (name) {
            if (!validateRemoteEntryName(name)) {
                toast('请输入有效的文件夹名称，不能包含斜杠', 'error');
                return false;
            }
            if (existing.has(name)) {
                toast('同名文件或文件夹已存在，请换一个名称', 'error');
                return false;
            }
            return true;
        },
        onConfirm: onConfirm
    });
}

function openFileContextMenu(browser, event) {
    if (!browser || !browser.els.contextMenu) return;
    updateFileContextMenu(browser);
    var menu = browser.els.contextMenu;
    menu.classList.remove('hidden');
    menu.style.left = Math.max(6, Number(event.clientX) || 0) + 'px';
    menu.style.top = Math.max(6, Number(event.clientY) || 0) + 'px';
    var rect = menu.getBoundingClientRect();
    menu.style.left = Math.max(6, Math.min(Number(event.clientX) || 0, window.innerWidth - rect.width - 6)) + 'px';
    menu.style.top = Math.max(6, Math.min(Number(event.clientY) || 0, window.innerHeight - rect.height - 6)) + 'px';
}

function refreshFileSelection(browser) {
    if (!browser || browser.disposed) return;
    var names = Array.isArray(browser.selectedNames) ? browser.selectedNames : [];
    var selected = Object.create(null);
    names.forEach(function (name) { selected[name] = true; });
    if (browser.els.list) {
        Array.prototype.forEach.call(browser.els.list.querySelectorAll('.file-row'), function (row) {
            var active = !!selected[row.dataset.name];
            row.classList.toggle('selected', active);
            row.classList.toggle('cut', !!(fileClipboard && fileClipboard.mode === 'cut' &&
                fileClipboard.sessionId === browser.sessionId &&
                fileClipboard.items.some(function (item) { return item.path === filePathJoin(browser.path, row.dataset.name); })));
            row.setAttribute('aria-selected', active ? 'true' : 'false');
            row.draggable = true;
        });
    }

    updateFileContextMenu(browser);
}

function refreshAllFileSelections() {
    fileBrowsers.slice().forEach(refreshFileSelection);
}

function setFileSelection(browser, names, anchor) {
    if (!browser) return;
    var seen = Object.create(null);
    browser.selectedNames = (names || []).filter(function (name) {
        if (seen[name]) return false;
        seen[name] = true;
        return browser.entries.some(function (entry) { return entry.name === name; });
    });
    browser.selected = browser.selectedNames.length ? browser.selectedNames[browser.selectedNames.length - 1] : '';
    if (anchor !== undefined) browser.selectionAnchor = anchor || '';
    refreshFileSelection(browser);
}

function selectFileEntry(browser, entry, event) {
    var names = browser.selectedNames.slice();
    var index = browser.entries.indexOf(entry);
    var anchor = browser.selectionAnchor || entry.name;
    if (event.shiftKey && index >= 0) {
        var anchorIndex = -1;
        for (var i = 0; i < browser.entries.length; i++) {
            if (browser.entries[i].name === anchor) { anchorIndex = i; break; }
        }
        if (anchorIndex < 0) anchorIndex = index;
        var range = [];
        for (var j = Math.min(anchorIndex, index); j <= Math.max(anchorIndex, index); j++) {
            range.push(browser.entries[j].name);
        }
        if (event.ctrlKey || event.metaKey) names = names.concat(range);
        else names = range;
    } else if (event.ctrlKey || event.metaKey) {
        if (names.indexOf(entry.name) >= 0) {
            names = names.filter(function (name) { return name !== entry.name; });
        } else {
            names.push(entry.name);
        }
        anchor = entry.name;
    } else {
        names = [entry.name];
        anchor = entry.name;
    }
    setFileSelection(browser, names, anchor);
}

function setFileClipboard(browser, mode) {
    var session = browserSession(browser);
    var selected = selectedFileEntries(browser);
    if (!session || !selected.length) {
        toast('请先选择要操作的文件', 'info');
        return;
    }
    fileClipboard = {
        mode: mode,
        sessionId: session.id,
        items: selected.map(function (entry) {
            return {
                name: entry.name,
                type: entry.type,
                path: filePathJoin(browser.path, entry.name),
                size: entry.size || 0
            };
        })
    };
    refreshAllFileSelections();
    toast((mode === 'cut' ? '已剪切 ' : '已复制 ') + selected.length + ' 项，可在任一已连接的 SSH 文件窗口中粘贴', 'success');
}

function remotePathContains(parent, child) {
    var root = String(parent || '/').replace(/\/+$/, '') || '/';
    var value = String(child || '/').replace(/\/+$/, '') || '/';
    return value === root || (root === '/' ? value.charAt(0) === '/' : value.indexOf(root + '/') === 0);
}

function validateRemoteEntryName(name) {
    return !!name && name !== '.' && name !== '..' && name.indexOf('/') === -1 && name.indexOf('\0') === -1;
}

function sameRemoteEndpoint(first, second) {
    if (!first || !second) return false;
    return String(first.host || '').toLowerCase() === String(second.host || '').toLowerCase() &&
        String(first.port || 22) === String(second.port || 22) &&
        String(first.username || '') === String(second.username || '');
}

function copyRemoteTree(sourceSession, targetSession, sourcePath, targetPath, type, depth, size) {
    if (depth > 16) return Promise.reject(new Error('目录层级超过 16 层，已停止复制。'));
    if (type === 'link') return Promise.reject(new Error('暂不支持复制符号链接：' + sourcePath));
    if (type !== 'dir') {
        if (sourceSession.id === targetSession.id && targetSession.real && typeof targetSession.real.sftpCopy === 'function') {
            return targetSession.real.sftpCopy(sourcePath, targetPath);
        }
        if (Number(size) > FILE_DOWNLOAD_LIMIT) {
            return Promise.reject(new Error('跨 SSH 会话复制单文件限制为 ' + formatBytes(FILE_DOWNLOAD_LIMIT) + '，请在源服务器本地处理大文件。'));
        }
        if (typeof sourceSession.real.sftpDownload !== 'function' ||
            typeof targetSession.real.sftpWriteExclusive !== 'function') {
            return Promise.reject(new Error('当前桥接版本不支持远程复制，请重启 SSH 桥接后重试。'));
        }
        return sourceSession.real.sftpDownload(sourcePath, null, FILE_DOWNLOAD_LIMIT).then(function (download) {
            return targetSession.real.sftpWriteExclusive(targetPath, download.bytes);
        });
    }

    var created = false;
    return targetSession.real.sftpMkdir(targetPath).then(function () {
        created = true;
        return sourceSession.real.sftpList(sourcePath);
    }).then(function (result) {
        var children = result.entries || [];
        var chain = Promise.resolve();
        children.forEach(function (entry) {
            if (!validateRemoteEntryName(entry.name)) return;
            chain = chain.then(function () {
                return copyRemoteTree(sourceSession, targetSession, filePathJoin(sourcePath, entry.name),
                    filePathJoin(targetPath, entry.name), entry.type, depth + 1, entry.size || 0);
            });
        });
        return chain;
    }).catch(function (err) {
        if (!created) throw err;
        return targetSession.real.sftpRemove(targetPath, 'dir').catch(function () {}).then(function () { throw err; });
    });
}

function refreshFileBrowsersForPaths(sessionId, paths, includeChildren) {
    var activeSession = getActiveSession();
    fileBrowsers.slice().forEach(function (browser) {
        // 后台操作完成时，不能用旧路径打断用户正在进行的目录切换。
        if (browser.disposed || browser.loading || !browser.path) return;
        var browserSessionId = browser.docked
            ? (activeSession && activeSession.id)
            : browser.sessionId;
        if (browserSessionId !== sessionId) return;
        var affected = paths.some(function (path) {
            return browser.path === filePathParent(path) || browser.path === path ||
                (includeChildren && remotePathContains(path, browser.path));
        });
        if (affected) loadBrowserDir(browser, browser.path, { noFallback: true, quiet: true });
    });
}

function transferRemoteItems(items, sourceSessionId, targetBrowser, mode, targetPath) {
    var targetSession = browserSession(targetBrowser);
    var sourceSession = findSession(sourceSessionId);
    var destinationDir = targetPath || (targetBrowser && targetBrowser.path) || '';
    if (!sourceSession || sourceSession.status !== 'connected' || !sourceSession.real ||
        !targetSession || !destinationDir) {
        toast('请确认源、目标 SSH 会话仍已连接，并打开目标目录', 'error');
        return;
    }
    var session = targetSession;
    var validItems = (items || []).filter(function (item) {
        return item && validateRemoteEntryName(item.name) && item.path && item.path !== '/';
    });
    if (!validItems.length) {
        toast('没有可操作的文件', 'info');
        return;
    }

    var sameEndpoint = sourceSession.id === targetSession.id || sameRemoteEndpoint(sourceSession, targetSession);
    var sourceDirectories = sameEndpoint ? validItems.filter(function (item) { return item.type === 'dir'; }) : [];
    var directorySafety = Promise.resolve(false);
    if (sourceDirectories.length) {
        if (typeof sourceSession.real.sftpRealpath !== 'function' || typeof targetSession.real.sftpRealpath !== 'function') {
            directorySafety = Promise.reject(new Error('无法安全验证目录真实路径，请重启 SSH 桥接后重试。'));
        } else {
            directorySafety = targetSession.real.sftpRealpath(destinationDir).then(function (canonicalTarget) {
                return Promise.all(sourceDirectories.map(function (item) {
                    return sourceSession.real.sftpRealpath(item.path).then(function (canonicalSource) {
                        return remotePathContains(canonicalSource, canonicalTarget);
                    });
                }));
            }).then(function (unsafe) {
                return unsafe.some(Boolean);
            });
        }
    }
    setBrowserStatus(targetBrowser, (mode === 'copy' ? '正在复制 ' : '正在移动 ') + validItems.length + ' 项…', false);
    directorySafety.then(function (unsafeDirectoryTransfer) {
        if (unsafeDirectoryTransfer) {
            setBrowserStatus(targetBrowser, '不能复制或移动目录到自身或子目录', true);
            toast('不能将目录复制或移动到它自身或其子目录中', 'error');
            return;
        }
        return session.real.sftpList(destinationDir).then(function (listing) {
        var existing = Object.create(null);
        (listing.entries || []).forEach(function (entry) { existing[entry.name] = true; });
        var effective = [];
        var collisions = [];
        validItems.forEach(function (item) {
            var sameDirectory = sourceSession.id === session.id && filePathParent(item.path) === destinationDir;
            if (mode === 'move' && sameDirectory) return;
            var targetName = item.name;
            if (mode === 'copy' && sameDirectory) {
                var dot = item.type === 'dir' ? -1 : item.name.lastIndexOf('.');
                var stem = dot > 0 ? item.name.slice(0, dot) : item.name;
                var extension = dot > 0 ? item.name.slice(dot) : '';
                var copyIndex = 1;
                targetName = stem + ' (副本)' + extension;
                while (existing[targetName]) {
                    copyIndex += 1;
                    targetName = stem + ' (副本 ' + copyIndex + ')' + extension;
                }
            } else if (existing[targetName]) {
                collisions.push(item);
                return;
            }
            existing[targetName] = true;
            var planned = {};
            Object.keys(item).forEach(function (key) { planned[key] = item[key]; });
            planned.targetName = targetName;
            effective.push(planned);
        });
        if (collisions.length) {
            setBrowserStatus(targetBrowser, '目标目录存在同名项目', true);
            toast('目标目录已有同名项目：' + collisions.slice(0, 3).map(function (item) { return item.name; }).join('、') +
                (collisions.length > 3 ? ' 等' : '') + '。为防止覆盖，本次操作未执行。', 'error');
            return;
        }
        if (!effective.length) {
            setBrowserStatus(targetBrowser, '所选项目已在此目录', false);
            toast('所选项目已在目标目录', 'info');
            return;
        }

        var succeeded = [];
        var failures = [];
        var chain = Promise.resolve();
        effective.forEach(function (item) {
            chain = chain.then(function () {
                var destination = filePathJoin(destinationDir, item.targetName || item.name);
                if (destination === item.path && sourceSession.id === session.id) return;
                if (mode === 'move' && sourceSession.id === session.id) {
                    return session.real.sftpRename(item.path, destination);
                }
                return copyRemoteTree(sourceSession, session, item.path, destination, item.type, 0, item.size).then(function () {
                    if (mode !== 'move') return;
                    return sourceSession.real.sftpRemove(item.path, item.type).catch(function (err) {
                        var message = err && err.message || '未知错误';
                        throw new Error('目标副本已保留；源端删除失败（源目录可能已部分删除）：' + message);
                    });
                });
            }).then(function () {
                succeeded.push(item);
            }).catch(function (err) {
                failures.push({ item: item, message: err && err.message || '未知错误' });
            });
        });

        return chain.then(function () {
            var affectedPaths = effective.map(function (item) { return item.path; });
            effective.forEach(function (item) { affectedPaths.push(filePathJoin(destinationDir, item.targetName || item.name)); });
            refreshFileBrowsersForPaths(session.id, affectedPaths);
            if (mode === 'move' && sourceSession.id !== session.id) {
                refreshFileBrowsersForPaths(sourceSession.id, effective.map(function (item) { return item.path; }));
            }

            if (mode === 'move' && fileClipboard && fileClipboard.mode === 'cut') {
                var done = Object.create(null);
                succeeded.forEach(function (item) { done[item.path] = true; });
                fileClipboard.items = fileClipboard.items.filter(function (item) { return !done[item.path]; });
                if (!fileClipboard.items.length) fileClipboard = null;
                refreshAllFileSelections();
            }
            if (failures.length) {
                setBrowserStatus(targetBrowser, '已完成 ' + succeeded.length + ' 项，失败 ' + failures.length + ' 项', true);
                toast('已完成 ' + succeeded.length + ' 项；失败 ' + failures.length + ' 项：' + failures[0].message, 'error');
            } else {
                setBrowserStatus(targetBrowser, (mode === 'copy' ? '复制完成 ' : '移动完成 ') + succeeded.length + ' 项', false);
                toast((mode === 'copy' ? '已复制 ' : '已移动 ') + succeeded.length + ' 项', 'success');
            }
        });
        });
    }).catch(function (err) {
        setBrowserStatus(targetBrowser, err && err.message || '文件操作失败', true);
        toast('文件操作失败：' + (err && err.message || '未知错误'), 'error');
    });
}

function pasteRemoteItems(browser) {
    if (!fileClipboard || !fileClipboard.items.length) {
        toast('剪贴板为空', 'info');
        return;
    }
    transferRemoteItems(fileClipboard.items.slice(), fileClipboard.sessionId, browser,
        fileClipboard.mode === 'cut' ? 'move' : 'copy');
}

async function deleteSelectedFileEntries(browser, singleEntry) {
    var session = browserSession(browser);
    var dir = browser.path;
    var selected = singleEntry ? [singleEntry] : selectedFileEntries(browser);
    if (!session || !dir || !selected.length) return;
    var real = session.real;
    var targets = selected.filter(function (entry) {
        return validateRemoteEntryName(entry.name);
    }).map(function (entry) {
        return {
            name: entry.name,
            path: filePathJoin(dir, entry.name),
            type: entry.type,
            key: remoteEntryKey(session, dir, entry)
        };
    });
    if (!targets.length) return;

    function sameDirectory() {
        return !browser.disposed && browserSession(browser) === session && session.real === real && browser.path === dir;
    }
    function pending() {
        return targets.some(function (item) { return deletingRemotePaths.has(item.key); });
    }
    if (pending()) return;
    var dirs = targets.filter(function (item) { return item.type === 'dir'; }).length;
    var description = targets.length === 1 ? '「' + targets[0].path + '」' : targets.length + ' 项';
    var ok = await confirmDialog({
        title: '删除选中的远程项目',
        message: '确定删除' + description + '吗？' +
            (dirs ? '所选目录及其全部内容都会被删除。' : '') + '此操作不可撤销。',
        type: 'danger',
        confirmText: '删除'
    });
    if (!ok || pending()) return;
    if (!sameDirectory()) {
        toast('远程目录或会话已切换，请重新选择要删除的项目', 'info');
        return;
    }

    var succeeded = [];
    var failures = [];
    var started = Date.now();
    var index = 0;
    function showProgress() {
        if (!sameDirectory() || browser.loading) return;
        var seconds = Math.floor((Date.now() - started) / 1000);
        setBrowserStatus(browser, '正在删除 ' + (index + 1) + '/' + targets.length +
            (seconds ? ' · ' + seconds + ' 秒' : '') + ' · ' + targets[index].name + '…', false, true);
    }
    targets.forEach(function (item) { deletingRemotePaths.add(item.key); });
    var timer = setInterval(showProgress, 1000);
    try {
        for (; index < targets.length; index++) {
            var item = targets[index];
            showProgress();
            try {
                await real.sftpRemove(item.path, item.type);
                succeeded.push(item);
            } catch (err) {
                failures.push(item.name + '：' + (err && err.message || '未知错误'));
            }
        }
    } finally {
        clearInterval(timer);
        targets.forEach(function (item) { deletingRemotePaths.delete(item.key); });
        fileBrowsers.forEach(updateFileContextMenu);
    }
    if (fileEditor.kind === 'remote' && fileEditor.sessionId === session.id && succeeded.some(function (item) {
        return remotePathContains(item.path, fileEditor.path);
    })) {
        closeModal('ssh-file-editor-modal');
        resetEditor();
    }
    var message = '已删除 ' + succeeded.length + ' 项';
    if (failures.length) message += '，失败 ' + failures.length + ' 项：' + failures[0];
    if (sameDirectory()) setBrowserStatus(browser, message, !!failures.length);
    toast(message, failures.length ? 'error' : 'success');
    if (succeeded.length) refreshFileBrowsersForPaths(session.id, targets.map(function (item) { return item.path; }));
}

function isPendingTransfer(transfer) {
    if (!transfer) return false;
    return transfer.status === 'queued' || transfer.status === 'checking' ||
        transfer.status === 'reading' || transfer.status === 'confirm' ||
        transfer.status === 'scanning' ||
        transfer.status === 'active' || transfer.status === 'paused' ||
        transfer.status === 'cancelling';
}

function isUploadTransfer(transfer) {
    return !!transfer && (transfer.kind === 'upload' || transfer.kind === 'local-upload');
}

// ------------------------------------------------------------ 浏览器实例

function createFileBrowser(options) {
    options = options || {};
    var browser = {
        id: 'fb' + (++fileWindowSeq),
        docked: !!options.docked,
        sessionId: options.sessionId || '',
        open: true,
        path: '',
        entries: [],
        selected: '',
        selectedNames: [],
        selectionAnchor: '',
        loading: false,
        autoLoad: null,
        seq: 0,
        transfers: [],
        selectedTransfer: '',
        uploadActive: false,
        uploadStats: null,
        renderTimer: null,
        refreshTimer: null,
        disposed: false,
        root: null,
        body: null,
        els: {}
    };
    return browser;
}

function mountFileBrowser(browser, container) {
    var body = document.createElement('div');
    body.className = 'files-body';
    body.innerHTML = FILE_BROWSER_TEMPLATE;
    container.appendChild(body);

    browser.body = body;
    browser.els = {
        head: body.querySelector('.files-head'),
        title: body.querySelector('.files-title'),
        count: body.querySelector('.files-count'),
        list: body.querySelector('.files-list'),
        path: body.querySelector('.files-path-input'),
        breadcrumb: body.querySelector('.files-breadcrumb'),
        pathToggle: body.querySelector('.files-path-toggle'),
        pathMenu: body.querySelector('.files-path-menu'),
        contextMenu: body.querySelector('.files-context-menu'),
        contextNewFile: body.querySelector('.files-context-newfile'),
        contextNewDir: body.querySelector('.files-context-newdir'),
        contextEdit: body.querySelector('.files-context-edit'),
        contextExtract: body.querySelector('.files-context-extract'),
        contextCopy: body.querySelector('.files-context-copy'),
        contextCut: body.querySelector('.files-context-cut'),
        contextPaste: body.querySelector('.files-context-paste'),
        contextDelete: body.querySelector('.files-context-delete'),
        empty: body.querySelector('.files-empty'),
        status: body.querySelector('.files-status'),
        transfers: body.querySelector('.files-transfers'),
        transferList: body.querySelector('.files-transfer-list'),
        transferCount: body.querySelector('.files-transfer-count'),
        transferPause: body.querySelector('.files-transfer-pause'),
        transferCancel: body.querySelector('.files-transfer-cancel'),
        transferClear: body.querySelector('.files-transfer-clear'),
        uploadInput: body.querySelector('.files-upload-input'),
        upload: body.querySelector('.files-act-upload'),
        favorite: body.querySelector('.files-act-favorite'),
        syncTerminal: body.querySelector('.files-act-sync-terminal'),
        newWindow: body.querySelector('.files-act-window'),
        refresh: body.querySelector('.files-act-refresh'),
        up: body.querySelector('.files-act-up'),
        close: body.querySelector('.files-act-close')
    };
    if (browser.els.contextMenu) document.body.appendChild(browser.els.contextMenu);
    if (browser.els.list) {
        browser.els.list.title = 'Ctrl/⌘ 点击多选，Shift 点击范围选择；拖动空白处框选，按住 Alt 可从项目上开始框选；' +
            '拖动选中项可移动；Ctrl+E 编辑选中文件；右键可新建 / 编辑 / 解压 / 复制 / 移动 / 删除';
    }

    if (browser.els.head) {
        browser.els.head.title = browser.docked
            ? '拖动标题栏可停靠到上 / 下 / 左 / 右边缘'
            : '拖动标题栏移动窗口';
    }

    bindFileBrowser(browser);
    if (!browser.docked && browser.els.close) {
        browser.els.close.title = '关闭窗口';
        browser.els.close.setAttribute('aria-label', '关闭窗口');
    }
    renderBrowserTitle(browser);
    renderFilesPlaceholder(browser, browser.docked
        ? '连接服务器后可浏览远程文件'
        : '会话已断开，请重新连接');
}

function renderBrowserTitle(browser) {
    if (!browser.els.title) return;
    var label = '远程文件';
    if (!browser.docked) {
        var session = findSession(browser.sessionId);
        if (session) label = (session.title || session.host || '远程文件') + ' · 文件';
    }
    browser.els.title.textContent = label;
    browser.els.title.title = label;
}

// 普通拖动文件行用于上传或移动，按住 Alt 时才从行上开始框选。
function bindFileMarquee(browser, applySelection) {
    var list = browser.els.list;
    var suppressRowClick = false;
    list.tabIndex = 0;
    // 在起始行松开鼠标也会触发 click，避免再次切换选中状态。
    list.addEventListener('click', function (event) {
        if (suppressRowClick && event.detail) event.stopPropagation();
    }, true);
    list.addEventListener('mousedown', function (event) {
        if (event.button !== 0) return;
        suppressRowClick = false;
        if (event.target.closest('button, input, select, textarea')) return;
        var row = event.target.closest('.file-row');
        if (row && !event.altKey) return;

        var rect = list.getBoundingClientRect();
        var originX = rect.left + list.clientLeft;
        var originY = rect.top + list.clientTop;
        // 保留滚动条的原生拖动。
        if (event.clientX >= originX + list.clientWidth || event.clientY >= originY + list.clientHeight) return;
        event.preventDefault();
        list.focus({ preventScroll: true });

        var additive = event.ctrlKey || event.metaKey;
        var base = additive ? browser.selectedNames.slice() : [];
        var startX = event.clientX - originX + list.scrollLeft;
        var startY = event.clientY - originY + list.scrollTop;
        var marquee = document.createElement('div');
        marquee.className = 'files-marquee';
        var rows;
        var pointer = event;

        function update() {
            var x = Math.max(0, Math.min(list.clientWidth, pointer.clientX - originX)) + list.scrollLeft;
            var y = Math.max(0, Math.min(list.clientHeight, pointer.clientY - originY)) + list.scrollTop;
            var width = Math.abs(x - startX);
            var height = Math.abs(y - startY);
            if (!rows) {
                if (width + height <= 3) return;
                suppressRowClick = !!row;
                // 记录相对列表内容的坐标，滚动时无需逐行重新测量。
                rows = Array.from(list.querySelectorAll('.file-row'), function (item) {
                    var left = item.offsetLeft;
                    var top = item.offsetTop;
                    return {
                        name: item.dataset.name,
                        left: left, right: left + item.offsetWidth,
                        top: top, bottom: top + item.offsetHeight
                    };
                });
                list.appendChild(marquee);
            }
            if (!marquee.isConnected) return finish();

            var left = Math.min(startX, x);
            var top = Math.min(startY, y);
            var names = new Set(base);
            rows.forEach(function (item) {
                if (item.right >= left && item.left <= left + width &&
                    item.bottom >= top && item.top <= top + height) names.add(item.name);
            });
            marquee.style.left = left + 'px';
            marquee.style.top = top + 'px';
            marquee.style.width = width + 'px';
            marquee.style.height = height + 'px';
            var next = Array.from(names);
            if (next.length !== browser.selectedNames.length ||
                next.some(function (name, i) { return name !== browser.selectedNames[i]; })) {
                applySelection(next);
            }
        }

        function onMove(e) {
            pointer = e;
            update();
        }

        function finish() {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            window.removeEventListener('blur', finish);
            list.removeEventListener('scroll', update);
            list.removeEventListener('keydown', onKey);
            marquee.remove();
        }

        function onUp() {
            finish();
            if (!rows && !row && !additive) applySelection([]);
        }

        function onKey(e) {
            if (e.key === 'Escape') finish();
        }

        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
        window.addEventListener('blur', finish);
        list.addEventListener('scroll', update);
        list.addEventListener('keydown', onKey);
    });
}

function bindFileBrowser(browser) {
    var els = browser.els;

    els.pathMenu.id = browser.id + '-path-menu';
    els.pathToggle.setAttribute('popovertarget', els.pathMenu.id);
    els.pathMenu.addEventListener('beforetoggle', function (event) {
        var open = event.newState === 'open';
        els.pathToggle.setAttribute('aria-expanded', String(open));
        els.pathToggle.title = open ? '收起完整路径' : '展开完整路径';
        els.pathToggle.setAttribute('aria-label', els.pathToggle.title);
    });
    els.pathMenu.addEventListener('toggle', function (event) {
        if (event.newState === 'open') els.pathMenu.scrollTop = 0;
    });

    if (els.refresh) {
        els.refresh.addEventListener('click', function () {
            if (!browser.path) syncFileBrowser(browser, true);
            else loadBrowserDir(browser, browser.path, { noFallback: true });
        });
    }

    if (els.up) {
        els.up.addEventListener('click', function () {
            if (!browser.path) return;
            loadBrowserDir(browser, filePathParent(browser.path), { noFallback: true });
        });
    }

    if (els.path) {
        els.path.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                var value = String(els.path.value || '');
                if (value.trim()) loadBrowserDir(browser, value, { noFallback: true });
            } else if (e.key === 'Escape') {
                els.path.value = browser.path || '';
                els.path.blur();
            }
        });
        els.path.addEventListener('focus', function () { els.path.select(); });
    }

    if (els.upload) {
        els.upload.addEventListener('click', function () { pickUpload(browser); });
    }

    if (els.syncTerminal) {
        els.syncTerminal.addEventListener('click', function () {
            var session = browserSession(browser);
            if (!session) {
                toast('请先连接服务器', 'error');
                return;
            }
            var path = String(browser.path || '');
            if (!path) {
                toast('请先打开一个远程目录', 'error');
                return;
            }
            if (/[\r\n]/.test(path)) {
                toast('目录路径包含换行符，无法同步到终端', 'error');
                return;
            }
            if (!session.real || typeof session.real.sendLine !== 'function') {
                toast('当前终端不可用，请重新连接服务器', 'error');
                return;
            }

            if (session !== getActiveSession()) activateSession(session.id);
            session.real.sendLine('cd ' + shellQuote(path));
            session.real.focus();
            toast('已向终端发送目录切换命令', 'success');
        });
    }

    if (els.favorite) {
        els.favorite.addEventListener('click', function () {
            toggleRemoteFavoritesWindow(browser);
        });
    }

    updateRemoteFavoriteButton(browser);

    if (els.contextEdit) els.contextEdit.addEventListener('click', function () {
        hideFileContextMenu(browser);
        editSelectedRemoteFile(browser);
    });
    if (els.contextExtract) els.contextExtract.addEventListener('click', function () {
        hideFileContextMenu(browser);
        extractSelectedRemoteFile(browser);
    });
    if (els.contextCopy) els.contextCopy.addEventListener('click', function () {
        hideFileContextMenu(browser);
        setFileClipboard(browser, 'copy');
    });
    if (els.contextCut) els.contextCut.addEventListener('click', function () {
        hideFileContextMenu(browser);
        setFileClipboard(browser, 'cut');
    });
    if (els.contextPaste) els.contextPaste.addEventListener('click', function () {
        hideFileContextMenu(browser);
        pasteRemoteItems(browser);
    });
    if (els.contextDelete) els.contextDelete.addEventListener('click', function () {
        hideFileContextMenu(browser);
        deleteSelectedFileEntries(browser);
    });

    function showFileMenuAtTarget(event) {
        event.preventDefault();
        var row = event.target.closest ? event.target.closest('.file-row') : null;
        if (row && browser.selectedNames.indexOf(row.dataset.name) < 0) {
            setFileSelection(browser, [row.dataset.name], row.dataset.name);
        }
        openFileContextMenu(browser, event);
    }

    if (browser.body) {
        browser.body.addEventListener('contextmenu', function (event) {
            if (event.target.closest && event.target.closest('input, textarea, select, button, .files-transfers')) return;
            showFileMenuAtTarget(event);
        });
    }
    if (browser.els.contextMenu) {
        browser.dismissContextHandler = function (event) {
            if (!browser.els.contextMenu.contains(event.target)) hideFileContextMenu(browser);
        };
        document.addEventListener('mousedown', browser.dismissContextHandler);
    }

    if (browser.body) {
        browser.body.addEventListener('keydown', function (e) {
            if (els.pathMenu.matches(':popover-open')) return;
            var target = e.target;
            if (target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]')) return;
            var key = String(e.key || '').toLowerCase();
            var command = e.ctrlKey || e.metaKey;
            if (command && key === 'c') {
                e.preventDefault();
                setFileClipboard(browser, 'copy');
            } else if (command && key === 'x') {
                e.preventDefault();
                setFileClipboard(browser, 'cut');
            } else if (command && key === 'v') {
                e.preventDefault();
                pasteRemoteItems(browser);
            } else if (command && key === 'e') {
                e.preventDefault();
                editSelectedRemoteFile(browser);
            } else if (command && key === 'a') {
                e.preventDefault();
                setFileSelection(browser, browser.entries.map(function (entry) { return entry.name; }),
                    browser.entries.length ? browser.entries[0].name : '');
            } else if (e.key === 'Delete') {
                e.preventDefault();
                deleteSelectedFileEntries(browser);
            } else if (e.key === 'Escape') {
                if (!browser.els.contextMenu.classList.contains('hidden')) {
                    e.preventDefault();
                    hideFileContextMenu(browser);
                } else if (browser.selectedNames.length) {
                    e.preventDefault();
                    setFileSelection(browser, [], '');
                }
            }
        });
    }

    if (browser.els.contextMenu) {
        browser.els.contextMenu.addEventListener('keydown', function (e) {
            var key = String(e.key || '').toLowerCase();
            var command = e.ctrlKey || e.metaKey;
            if (command && key === 'c') {
                e.preventDefault();
                e.stopPropagation();
                setFileClipboard(browser, 'copy');
                hideFileContextMenu(browser);
            } else if (command && key === 'x') {
                e.preventDefault();
                e.stopPropagation();
                setFileClipboard(browser, 'cut');
                hideFileContextMenu(browser);
            } else if (command && key === 'v') {
                e.preventDefault();
                e.stopPropagation();
                pasteRemoteItems(browser);
                hideFileContextMenu(browser);
            } else if (command && key === 'e') {
                e.preventDefault();
                e.stopPropagation();
                editSelectedRemoteFile(browser);
                hideFileContextMenu(browser);
            } else if (e.key === 'Delete') {
                e.preventDefault();
                e.stopPropagation();
                deleteSelectedFileEntries(browser);
                hideFileContextMenu(browser);
            } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                hideFileContextMenu(browser);
            }
        });
    }

    if (els.uploadInput) {
        els.uploadInput.addEventListener('change', function () {
            var list = this.files;
            uploadFiles(browser, list);
            this.value = '';
        });
    }

    if (els.contextNewFile) els.contextNewFile.addEventListener('click', function () {
        hideFileContextMenu(browser);
        newRemoteFile(browser);
    });
    if (els.contextNewDir) els.contextNewDir.addEventListener('click', function () {
        hideFileContextMenu(browser);
        newRemoteDir(browser);
    });
    if (els.newWindow) els.newWindow.addEventListener('click', function () { openFileWindow(browser); });

    if (els.close) {
        els.close.addEventListener('click', function () {
            if (browser.docked) toggleFilesPanel(false);
            else closeFileBrowser(browser);
        });
    }

    if (els.transferPause) {
        els.transferPause.addEventListener('click', function () { toggleSelectedTransfer(browser); });
    }
    if (els.transferCancel) {
        els.transferCancel.addEventListener('click', function () {
            var transfer = selectedTransfer(browser);
            if (!transfer || !isPendingTransfer(transfer)) {
                toast('请先选择正在上传的文件', 'info');
                return;
            }
            cancelTransfer(browser, transfer);
        });
    }
    if (els.transferClear) {
        els.transferClear.addEventListener('click', function () {
            browser.transfers = browser.transfers.filter(function (transfer) {
                return isPendingTransfer(transfer);
            });
            if (!browser.transfers.length) browser.selectedTransfer = '';
            renderTransfers(browser);
        });
    }

    if (els.list) {
        bindFileMarquee(browser, function (names) {
            setFileSelection(browser, names, names[names.length - 1] || '');
        });

        els.list.addEventListener('dragstart', function (e) {
            var row = e.target.closest ? e.target.closest('.file-row') : null;
            if (!row || !e.dataTransfer) return;
            if (e.target.closest && e.target.closest('.file-actions')) {
                e.preventDefault();
                return;
            }
            if (e.altKey) {
                e.preventDefault();
                return;
            }
            var entry = browser.entries.filter(function (item) { return item.name === row.dataset.name; })[0];
            var session = browserSession(browser);
            if (!entry || !session) {
                e.preventDefault();
                return;
            }
            if (browser.selectedNames.indexOf(entry.name) < 0) setFileSelection(browser, [entry.name], entry.name);
            var items = selectedFileEntries(browser).map(function (item) {
                return { name: item.name, type: item.type, path: filePathJoin(browser.path, item.name), size: item.size || 0 };
            });
            activeFileDrag = { sessionId: session.id, browserId: browser.id, items: items };
            e.dataTransfer.effectAllowed = 'move';
            row.classList.add('dragging');
        });

        els.list.addEventListener('dragend', function (e) {
            var row = e.target.closest ? e.target.closest('.file-row') : null;
            if (row) row.classList.remove('dragging');
            activeFileDrag = null;
            Array.prototype.forEach.call(document.querySelectorAll('.file-row.drop-target-directory'), function (item) {
                item.classList.remove('drop-target-directory');
            });
            els.list.classList.remove('drop-target');
        });

        els.list.addEventListener('dragover', function (e) {
            if (!browserSession(browser)) return;
            var row = e.target.closest ? e.target.closest('.file-row') : null;
            if (activeLocalDrag || hasLocalDragType(e.dataTransfer)) {
                e.preventDefault();
                if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
                els.list.classList.add('drop-target');
                if (row) {
                    var localTarget = browser.entries.filter(function (item) {
                        return item.name === row.dataset.name;
                    })[0];
                    if (localTarget && localTarget.type === 'dir') {
                        row.classList.add('drop-target-directory');
                    }
                }
                return;
            }
            if (activeFileDrag) {
                var entry = row && browser.entries.filter(function (item) { return item.name === row.dataset.name; })[0];
                if (!entry || entry.type === 'dir') {
                    e.preventDefault();
                    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                    els.list.classList.add('drop-target');
                    if (row && entry && entry.type === 'dir') row.classList.add('drop-target-directory');
                }
                return;
            }
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
            els.list.classList.add('drop-target');
        });
        els.list.addEventListener('dragleave', function (e) {
            var row = e.target.closest ? e.target.closest('.file-row') : null;
            if (row && !row.contains(e.relatedTarget)) row.classList.remove('drop-target-directory');
            if (!els.list.contains(e.relatedTarget)) els.list.classList.remove('drop-target');
        });
        els.list.addEventListener('drop', function (e) {
            var localItems = localDragItemsFromEvent(e);
            if (localItems) {
                e.preventDefault();
                els.list.classList.remove('drop-target');
                var localRow = e.target.closest ? e.target.closest('.file-row') : null;
                var localEntry = localRow && browser.entries.filter(function (item) {
                    return item.name === localRow.dataset.name;
                })[0];
                var localTargetPath = localEntry && localEntry.type === 'dir'
                    ? filePathJoin(browser.path, localEntry.name) : browser.path;
                if (localRow) localRow.classList.remove('drop-target-directory');
                clearLocalDragState();
                if (localTargetPath) uploadLocalItems(browser, localItems, localTargetPath);
                return;
            }
            if (activeFileDrag) {
                var drag = activeFileDrag;
                e.preventDefault();
                els.list.classList.remove('drop-target');
                var row = e.target.closest ? e.target.closest('.file-row') : null;
                var entry = row && browser.entries.filter(function (item) { return item.name === row.dataset.name; })[0];
                var targetPath = entry && entry.type === 'dir'
                    ? filePathJoin(browser.path, entry.name) : browser.path;
                if (row) row.classList.remove('drop-target-directory');
                if (targetPath) transferRemoteItems(drag.items, drag.sessionId, browser, 'move', targetPath);
                return;
            }
            if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
                e.preventDefault();
                els.list.classList.remove('drop-target');
                uploadFiles(browser, e.dataTransfer.files);
            }
        });
    }

    if (els.empty) {
        els.empty.addEventListener('dragover', function (e) {
            if (browser.entries.length || !browserSession(browser)) return;
            if (activeLocalDrag || hasLocalDragType(e.dataTransfer)) {
                e.preventDefault();
                if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
                els.empty.classList.add('drop-target');
                return;
            }
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = activeFileDrag ? 'move' : 'copy';
            els.empty.classList.add('drop-target');
        });
        els.empty.addEventListener('dragleave', function (e) {
            if (!els.empty.contains(e.relatedTarget)) els.empty.classList.remove('drop-target');
        });
        els.empty.addEventListener('drop', function (e) {
            if (browser.entries.length || !browserSession(browser)) return;
            var localItems = localDragItemsFromEvent(e);
            if (localItems) {
                e.preventDefault();
                els.empty.classList.remove('drop-target');
                clearLocalDragState();
                if (browser.path) uploadLocalItems(browser, localItems, browser.path);
                return;
            }
            e.preventDefault();
            els.empty.classList.remove('drop-target');
            if (activeFileDrag) {
                transferRemoteItems(activeFileDrag.items, activeFileDrag.sessionId, browser, 'move', browser.path);
            } else if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
                uploadFiles(browser, e.dataTransfer.files);
            }
        });
    }
}

function setBrowserStatus(browser, text, isError, busy) {
    var el = browser.els.status;
    if (!el) return;
    el.textContent = text || '—';
    el.title = text || '';
    el.classList.toggle('error', !!isError);
    el.classList.toggle('busy', !!busy);
}

function renderFilesPlaceholder(browser, message) {
    browser.entries = [];
    browser.path = '';
    browser.selected = '';
    browser.selectedNames = [];
    browser.selectionAnchor = '';
    if (browser.els.list) browser.els.list.innerHTML = '';
    if (browser.els.count) browser.els.count.textContent = '0';
    if (browser.els.path) browser.els.path.value = '';
    renderBreadcrumb(browser);
    if (browser.els.empty) {
        browser.els.empty.classList.remove('hidden');
        var span = browser.els.empty.querySelector('span');
        if (span) span.textContent = message || '连接服务器后可浏览远程文件';
    }
    setBrowserStatus(browser, '—', false);
    refreshFileSelection(browser);
    if (remoteFavoritesWindow.visible && remoteFavoritesWindow.browserId === browser.id) {
        renderRemoteFavoritesWindow();
    }
    updateRemoteFavoriteButton(browser);
}

function renderBreadcrumb(browser) {
    var wrap = browser.els.breadcrumb;
    var menu = browser.els.pathMenu;
    menu.hidePopover();
    wrap.replaceChildren();
    menu.replaceChildren();
    browser.els.pathToggle.classList.toggle('hidden', !browser.path);
    if (!browser.path) return;

    function addCrumb(name, target, current) {
        function navigate() { loadBrowserDir(browser, target); }

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'files-crumb' + (current ? ' current' : '');
        btn.textContent = name;
        btn.title = target;
        if (current) btn.setAttribute('aria-current', 'location');
        btn.addEventListener('click', navigate);
        wrap.appendChild(btn);

        var item = btn.cloneNode(true);
        item.className = 'files-path-item';
        item.addEventListener('click', navigate);
        menu.appendChild(item);
    }

    var parts = browser.path.split('/').filter(Boolean);
    addCrumb('/', '/', !parts.length);
    var built = '';
    parts.forEach(function (part, index) {
        var sep = document.createElement('span');
        sep.className = 'files-crumb-sep';
        sep.textContent = '›';
        wrap.appendChild(sep);

        built += '/' + part;
        addCrumb(part, built, index === parts.length - 1);
    });

    wrap.scrollLeft = wrap.scrollWidth;
}

function buildFileRow(browser, entry) {
    var row = document.createElement('div');
    row.className = 'file-row' + (browser.selectedNames.indexOf(entry.name) >= 0 ? ' selected' : '');
    row.dataset.name = entry.name;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', browser.selectedNames.indexOf(entry.name) >= 0 ? 'true' : 'false');
    row.tabIndex = 0;
    row.draggable = true;
    row.title = entry.type === 'dir' ? entry.name + '（目录）' : entry.name;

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

    var actions = document.createElement('span');
    actions.className = 'file-actions';

    function addAction(act, iconClass, title, danger) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'file-act' + (danger ? ' danger' : '');
        btn.dataset.act = act;
        btn.title = title;
        btn.setAttribute('aria-label', title);
        btn.innerHTML = '<i class="' + iconClass + '"></i>';
        btn.addEventListener('click', function (e) {
            e.stopPropagation();
            handleFileAction(browser, act, entry);
        });
        actions.appendChild(btn);
    }

    if (entry.type !== 'dir') {
        addAction('edit', 'fa-regular fa-pen-to-square', '在线编辑', false);
        addAction('download', 'fa-solid fa-arrow-down-to-line', '下载到本地', false);
    }
    addAction('rename', 'fa-solid fa-i-cursor', '重命名', false);
    addAction('delete', 'fa-regular fa-trash-can', '删除', true);
    row.appendChild(actions);

    row.addEventListener('click', function (e) {
        selectFileEntry(browser, entry, e);
        row.focus();
    });
    row.addEventListener('dblclick', function () { openFileEntry(browser, entry); });
    row.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            openFileEntry(browser, entry);
        } else if (e.key === 'F2') {
            e.preventDefault();
            renameFileEntry(browser, entry);
        } else if (e.key === 'Delete') {
            e.preventDefault();
            e.stopPropagation();
            if (browser.selectedNames.indexOf(entry.name) < 0) setFileSelection(browser, [entry.name], entry.name);
            deleteSelectedFileEntries(browser);
        }
    });

    return row;
}

function renderFiles(browser) {
    var list = browser.els.list;
    if (!list) return;
    var scroll = list.scrollTop;
    list.innerHTML = '';
    if (browser.els.count) browser.els.count.textContent = String(browser.entries.length);
    if (browser.els.path) browser.els.path.value = browser.path || '';
    renderBreadcrumb(browser);
    renderBrowserTitle(browser);
    updateRemoteFavoriteButton(browser);

    if (browser.els.empty) {
        var empty = !browser.entries.length;
        browser.els.empty.classList.toggle('hidden', !empty);
        if (empty) {
            var span = browser.els.empty.querySelector('span');
            if (span) span.textContent = browser.path ? '这个目录是空的' : '连接服务器后可浏览远程文件';
        }
    }

    browser.entries.forEach(function (entry) {
        list.appendChild(buildFileRow(browser, entry));
    });
    refreshFileSelection(browser);

    list.scrollTop = scroll;

    if (browser.entries.length) {
        var dirs = browser.entries.filter(function (entry) { return entry.type === 'dir'; }).length;
        setBrowserStatus(browser, browser.entries.length + ' 项 · ' + dirs + ' 个目录 / ' +
            (browser.entries.length - dirs) + ' 个文件', false);
    } else {
        setBrowserStatus(browser, '空目录', false);
    }
    if (remoteFavoritesWindow.visible && remoteFavoritesWindow.browserId === browser.id) {
        renderRemoteFavoritesWindow();
    }
}

// 切换目录或会话后，旧请求即使稍后才返回也不能覆盖当前列表。
function cancelBrowserDirLoad(browser) {
    if (browser.autoLoad) clearTimeout(browser.autoLoad.timer);
    browser.autoLoad = null;
    browser.loading = false;
    browser.seq += 1;
}

function loadBrowserDir(browser, path, options) {
    options = options || {};
    if (!browser || browser.disposed) return;
    browser.els.pathMenu.hidePopover();
    hideFileContextMenu(browser);
    cancelBrowserDirLoad(browser);

    var session = browserSession(browser);
    if (!session) {
        renderFilesPlaceholder(browser, browser.docked
            ? '连接服务器后可浏览远程文件'
            : '会话已断开，请重新连接');
        return;
    }

    var seq = browser.seq;
    browser.loading = true;
    if (!options.quiet) setBrowserStatus(browser, '正在读取目录…', false);

    var raw = String(path == null ? '' : path);
    if (raw.charAt(0) !== '/') raw = raw.trim();
    if (options.autoAttempt) browser.autoLoad = { target: raw, timer: null };
    var start = (raw && raw.charAt(0) === '/')
        ? Promise.resolve(raw)
        : session.real.sftpRealpath(raw || '.');

    return start.then(function (resolved) {
        if (seq !== browser.seq || browser.disposed) return null;
        if (browser.autoLoad) browser.autoLoad.target = resolved;
        return session.real.sftpList(resolved);
    }).then(function (result) {
        if (!result || seq !== browser.seq || browser.disposed) return;
        browser.loading = false;
        browser.autoLoad = null;
        browser.path = result.path || '';
        browser.sessionId = session.id;
        browser.entries = result.entries || [];
        browser.selected = '';
        browser.selectedNames = [];
        browser.selectionAnchor = '';
        renderFiles(browser);
    }).catch(function (err) {
        if (seq !== browser.seq || browser.disposed) return;
        browser.loading = false;
        var message = String(err && err.message || '读取目录失败');
        if (browser.autoLoad && options.autoAttempt <= AUTO_LOAD_RETRY_DELAYS.length) {
            setBrowserStatus(browser, '已连接，正在等待远程目录…', false);
            browser.autoLoad.timer = setTimeout(function () {
                autoLoadBrowserDir(browser, options.autoAttempt + 1);
            }, AUTO_LOAD_RETRY_DELAYS[options.autoAttempt - 1]);
            return;
        }
        browser.autoLoad = null;
        if (options.fromCwd && raw !== '/') {
            return loadBrowserDir(browser, '/', { noFallback: true });
        }
        if (!browser.path) renderFilesPlaceholder(browser, '读取目录失败，请点击刷新重试');
        setBrowserStatus(browser, message, true);
        if (!options.noFallback) toast('读取远程目录失败：' + message, 'error');
    });
}

// 不等终端提示符，立即通过 SFTP 解析登录目录。仅请求失败时重试。
var AUTO_LOAD_RETRY_DELAYS = [150, 350, 700];

function autoLoadBrowserDir(browser, attempt) {
    if (browser.disposed || (browser.docked && !browser.open)) return;
    var session = browserSession(browser);
    if (!session || session.id !== browser.sessionId) return;
    return loadBrowserDir(browser, session.cwd || '.', { fromCwd: true, autoAttempt: attempt || 1 });
}

function syncFileBrowser(browser, force) {
    if (!browser || browser.disposed) return;
    if (browser.docked && !browser.open) {
        if (browser.autoLoad) cancelBrowserDirLoad(browser);
        return;
    }

    var session = browserSession(browser);
    if (!session) {
        cancelBrowserDirLoad(browser);
        renderFilesPlaceholder(browser, browser.docked
            ? '连接服务器后可浏览远程文件'
            : '会话已断开，请重新连接');
        return;
    }

    renderBrowserTitle(browser);

    if (browser.sessionId !== session.id || !browser.path) {
        if (!force && browser.sessionId === session.id && (browser.loading || browser.autoLoad)) return;
        browser.sessionId = session.id;
        renderFilesPlaceholder(browser, '正在读取远程目录…');
        return autoLoadBrowserDir(browser);
    }

    if (force) {
        loadBrowserDir(browser, browser.path, { noFallback: true });
        return;
    }
    renderFiles(browser);
}

function syncFileBrowsers() {
    fileBrowsers.slice().forEach(function (browser) {
        syncFileBrowser(browser);
    });
    if (remoteFavoritesWindow.visible) renderRemoteFavoritesWindow();
}

function syncFilesPanel() {
    if (files) syncFileBrowser(files, true);
}

function toggleFilesPanel(force) {
    if (!files) return;
    if (typeof force === 'boolean') setPanelOpen('files', force);
    else togglePanel('files');
}

function initFileBrowsers() {
    var panel = $('ssh-files-panel');
    if (!panel || files) return;
    panel.innerHTML = '';
    files = createFileBrowser({ docked: true });
    files.open = false;
    files.root = panel;
    mountFileBrowser(files, panel);
    fileBrowsers.push(files);
}
