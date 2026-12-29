/* workbench-ssh-terminal.js — SSH 连接、会话与终端输入
   工作台 SSH 功能模块，按 views/workbench.html 中的顺序加载。
*/

'use strict';

var connectClickGuard = {};

function requestConnect(server) {
    // 双击服务器卡片只新建一个会话；稍后再点即可继续开新会话。
    var guardKey = String(server.id || server.host || '');
    var now = Date.now();
    if (connectClickGuard[guardKey] && now - connectClickGuard[guardKey] < 450) return;
    connectClickGuard[guardKey] = now;

    if (!server.username || !server.password) {
        openConnectModal(server);
        return;
    }
    if (!bridge.token) {
        openBridgeModal();
        toast('请先配置真实 SSH 桥接', 'error');
        return;
    }
    connectServer(server, { username: server.username, password: server.password });
}

function openConnectModal(server) {
    connectTargetId = server.id;
    $('ssh-connect-title').textContent = server.name;
    $('ssh-connect-addr').textContent = (server.username || 'root') + '@' + server.host + ':' + (server.port || '22');
    $('ssh-connect-user').value = server.username || 'root';
    $('ssh-connect-pass').value = server.password || '';
    $('ssh-connect-pass').type = 'password';
    $('btn-ssh-connect-eye').innerHTML = '<i class="fa-regular fa-eye"></i>';
    $('ssh-connect-save').checked = true;

    openModal('ssh-connect-modal');
    setTimeout(function () {
        if (server.password) $('ssh-connect-pass').focus();
        else $('ssh-connect-user').focus();
    }, 60);
}

function submitConnect() {
    var server = getServer(connectTargetId);
    if (!server) {
        closeModal('ssh-connect-modal');
        return;
    }

    var username = $('ssh-connect-user').value.trim();
    var password = $('ssh-connect-pass').value;

    if (!username) {
        toast('请输入用户名', 'error');
        $('ssh-connect-user').focus();
        return;
    }
    if (!password) {
        toast('请输入密码', 'error');
        $('ssh-connect-pass').focus();
        return;
    }
    if (!bridge.token) {
        toast('请先配置真实 SSH 桥接', 'error');
        openBridgeModal();
        return;
    }

    if ($('ssh-connect-save').checked) {
        server.username = username;
        server.password = password;
        saveState(true);
        renderServers();
    }

    closeModal('ssh-connect-modal');
    connectServer(server, { username: username, password: password });
}

// ======================================================================
// 终端会话
// ======================================================================

function createSession(server, creds) {
    var ordinal = server.ordinal || 0;
    if (!ordinal) {
        var maxOrdinal = 0;
        sessions.forEach(function (item) {
            if (item.serverId === server.id && item.ordinal > maxOrdinal) maxOrdinal = item.ordinal;
        });
        ordinal = maxOrdinal + 1;
    }
    return {
        id: uid('sess'),
        serverId: server.id,
        title: server.name || server.host,
        ordinal: ordinal,
        host: server.host,
        port: String(server.port || '22'),
        username: String(creds.username || 'root'),
        status: 'connecting',
        connectStartedAt: Date.now(),
        autoRetried: false,
        creds: creds,
        real: null,
        hostKey: '',
        connectedAt: 0,
        cwd: ''
    };
}

function connectServer(server, creds) {
    // 同一台服务器允许同时打开多个会话，每次连接都新建独立会话。
    if (!(window.MeowSshReal && window.MeowSshReal.isSupported())) {
        toast('真实终端组件未加载，请刷新页面后重试', 'error');
        return;
    }
    if (location.protocol === 'file:') {
        toast('真实 SSH 需要通过扩展页面打开；file:// 页面会被浏览器阻止本地 WebSocket', 'error');
        return;
    }
    if (!bridge.token) {
        toast('请先配置真实 SSH 桥接', 'error');
        openBridgeModal();
        return;
    }

    var session = createSession(server, creds);
    try {
        session.real = window.MeowSshReal.createSession(els.realTerminal, {
            id: session.id,
            onStatus: function (status) { onRealStatus(session, status); },
            onReady: function () { onRealReady(session); },
            onError: function (message) { onRealError(session, message); },
            onClose: function () { onRealClosed(session); },
            onHostKey: function (info) { onRealHostKey(session, info); },
            onCwd: function (cwd) { onRealCwd(session, cwd); }
        });
    } catch (err) {
        toast('真实终端初始化失败：' + err.message, 'error');
        return;
    }

    sessions.push(session);
    activeSessionId = session.id;
    if (files && files.open) syncFileBrowser(files);

    renderSessionTabs();
    renderTerminal(true);
    renderServers();

    session.real.connect({
        url: bridge.url,
        token: bridge.token,
        host: session.host,
        port: session.port,
        username: session.username,
        password: creds.password
    });
}

function onRealStatus(session, status) {
    if (sessions.indexOf(session) === -1) return;
    if (status === 'connected') {
        session.status = 'connected';
        session.connectedAt = Date.now();
        bridge.status = 'online';
        updateBridgeIndicator();
    } else if (status === 'error' || status === 'closed') {
        session.status = 'closed';
        session.cwd = '';
        syncFileBrowsers();
    }
    renderSessionTabs();
    updateStatusBar();
    renderServers();
}

function onRealCwd(session, cwd) {
    if (sessions.indexOf(session) === -1) return;
    var value = String(cwd || '').trim();
    if (!value || session.cwd === value) return;
    session.cwd = value;
    if (session !== getActiveSession()) return;
    updateStatusBar();
    // 首次读取期间才跟随终端上报的目录，避免打断用户之后的手动浏览。
    if (files && files.autoLoad && files.sessionId === session.id &&
        value !== '~' && value !== files.autoLoad.target) {
        autoLoadBrowserDir(files);
    }
}

function onRealReady(session) {
    if (sessions.indexOf(session) === -1) return;
    session.status = 'connected';
    session.connectedAt = Date.now();
    bridge.status = 'online';
    updateBridgeIndicator();
    if (session.real && typeof session.real.getCwd === 'function') {
        var cwd = session.real.getCwd();
        if (cwd) onRealCwd(session, cwd);
    }
    renderSessionTabs();
    renderTerminal(true);
    renderServers();
    syncFileBrowsers();
    toast('已连接 ' + session.host, 'success');
}

function onRealError(session, message) {
    if (sessions.indexOf(session) === -1) return;

    // 某些服务器/端口转发会在旧连接刚释放时拒绝下一次握手。
    // 首次遇到这种瞬时错误时自动重连一次；主机密钥、认证失败等不会走这里。
    if (!session.autoRetried && session.creds &&
        /Connection lost before handshake/i.test(String(message || ''))) {
        session.autoRetried = true;
        var retryCreds = session.creds;
        var retryServer = {
            id: session.serverId,
            name: session.title,
            ordinal: session.ordinal,
            host: session.host,
            port: session.port
        };
        toast('SSH 握手被服务器中断，正在重试一次…', 'info');
        setTimeout(function () {
            if (sessions.indexOf(session) === -1) return;
            closeSession(session.id, true);
            connectServer(retryServer, retryCreds);
        }, 900);
        return;
    }

    if (session.status !== 'connected') session.status = 'closed';
    renderSessionTabs();
    updateStatusBar();
    renderServers();
    toast(message || 'SSH 连接失败', 'error');
}

function onRealClosed(session) {
    if (sessions.indexOf(session) === -1) return;
    session.status = 'closed';
    session.cwd = '';
    renderSessionTabs();
    updateStatusBar();
    renderServers();
    syncFileBrowsers();
}

function onRealHostKey(session, info) {
    if (!info) return;
    session.hostKey = info.fingerprint || '';
    if (info.isNew) {
        toast('首次连接，已记录主机指纹 ' + (info.fingerprint || ''), 'success');
    }
}

function activateSession(id) {
    if (activeSessionId === id) {
        focusInput();
        return;
    }
    activeSessionId = id;
    renderSessionTabs();
    renderTerminal(true);
    renderServers();
    syncFileBrowsers();
}

function sessionIndex(id) {
    return sessions.findIndex(function (session) { return session.id === id; });
}

function closeSession(id, silent) {
    closeSessionRange(sessionIndex(id), 1, silent);
}

function closeSessionRange(start, count, silent) {
    if (start < 0 || count <= 0) return;
    var closed = sessions.splice(start, count);
    closed.forEach(function (session) {
        if (session.real) session.real.dispose();
        session.creds = null;
    });

    if (!getActiveSession()) {
        activeSessionId = sessions.length
            ? sessions[Math.min(start, sessions.length - 1)].id
            : null;
    }

    renderSessionTabs();
    renderTerminal(false);
    renderServers();
    syncFileBrowsers();
    if (!silent) toast(closed.length === 1 ? '会话已关闭' : '已关闭 ' + closed.length + ' 个会话');
}

function bindTerminalTabMenu() {
    var tabs = els.terminalTabs;
    var menu = $('terminal-tab-menu');
    var targetId;

    tabs.addEventListener('contextmenu', function (event) {
        var tab = event.target.closest('.term-tab');
        if (!tab) return;
        event.preventDefault();
        targetId = tab.dataset.sid;
        var index = sessionIndex(targetId);
        menu.querySelector('[data-close-tabs="left"]').disabled = index === 0;
        menu.querySelector('[data-close-tabs="right"]').disabled = index === sessions.length - 1;
        menu.showPopover();
        menu.style.left = Math.max(6, Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 6)) + 'px';
        menu.style.top = Math.max(6, Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 6)) + 'px';
        menu.querySelector('button:enabled').focus({ preventScroll: true });
    });

    menu.addEventListener('click', function (event) {
        var button = event.target.closest('[data-close-tabs]');
        if (!button || button.disabled) return;
        menu.hidePopover();
        // 连接状态变化可能重绘标签，执行时按右键点中的会话重新定位。
        var index = sessionIndex(targetId);
        if (index < 0) return;
        var action = button.dataset.closeTabs;
        if (action === 'left') closeSessionRange(0, index);
        else if (action === 'right') closeSessionRange(index + 1, sessions.length - index - 1);
        else if (action === 'all') closeSessionRange(0, sessions.length);
        focusInput();
    });

    menu.addEventListener('keydown', function (event) {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        var items = Array.from(menu.querySelectorAll('button:enabled'));
        var step = event.key === 'ArrowDown' ? 1 : -1;
        items[(items.indexOf(document.activeElement) + step + items.length) % items.length].focus();
    });

    function hideMenu() { menu.hidePopover(); }
    tabs.addEventListener('scroll', hideMenu);
    window.addEventListener('resize', hideMenu);
    window.addEventListener('blur', hideMenu);
    document.addEventListener('meow:tabchange', hideMenu);
}

function renderSessionTabs() {
    var tabs = els.terminalTabs;
    if (!tabs) return;
    tabs.innerHTML = '';

    sessions.forEach(function (session) {
        var label = session.title + (session.ordinal > 1 ? ' (' + session.ordinal + ')' : '');
        var tab = document.createElement('div');
        tab.className = 'term-tab' + (session.id === activeSessionId ? ' active' : '');
        tab.dataset.sid = session.id;
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-haspopup', 'menu');
        tab.setAttribute('aria-selected', session.id === activeSessionId ? 'true' : 'false');
        tab.tabIndex = session.id === activeSessionId ? 0 : -1;
        tab.title = label + ' · ' + session.username + '@' + session.host + ':' + session.port;

        tab.innerHTML =
            '<span class="tab-dot ' + session.status + '"></span>' +
            '<span class="tab-title">' + esc(label) + '</span>' +
            '<span class="tab-close" role="button" title="关闭会话" aria-label="关闭会话">' +
            '<i class="fa-regular fa-xmark"></i></span>';

        tab.addEventListener('click', function (e) {
            if (e.target.closest('.tab-close')) {
                e.stopPropagation();
                closeSession(session.id);
                return;
            }
            activateSession(session.id);
        });

        tab.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                activateSession(session.id);
            } else if (e.key === 'Delete') {
                e.preventDefault();
                closeSession(session.id);
            }
        });

        tabs.appendChild(tab);
    });

    var activeTab = tabs.querySelector('.term-tab.active');
    if (activeTab && activeTab.scrollIntoView) {
        activeTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
}

function renderTerminal(focus) {
    var session = getActiveSession();
    var empty = els.terminalEmpty;
    var screen = els.terminalScreen;
    if (!empty || !screen) return;

    if (!session) {
        empty.classList.remove('hidden');
        screen.classList.add('hidden');
        if (els.realTerminal) els.realTerminal.classList.add('hidden');
        sessions.forEach(function (item) {
            if (item.real) item.real.setActive(false);
        });
        updateStatusBar();
        return;
    }

    empty.classList.add('hidden');
    screen.classList.remove('hidden');
    if (els.realTerminal) els.realTerminal.classList.remove('hidden');
    sessions.forEach(function (item) {
        if (item.real) item.real.setActive(item === session);
    });
    updateStatusBar();

    if (session.real) {
        session.real.fit();
        if (focus && session.status === 'connected') {
            setTimeout(function () { session.real.focus(); }, 50);
        }
    }
}

function updateStatusBar() {
    var session = getActiveSession();
    var dot = els.statusDot;
    var text = els.statusText;
    var meta = els.sessionMeta;
    var cwdPath = els.cwdPath;
    var cwdWrap = els.cwdWrap;
    var copyBtn = els.copyCwd;
    var syncBtn = els.syncCwdFiles;
    var cwd = session && session.cwd ? session.cwd : '';

    if (cwdPath) {
        cwdPath.textContent = cwd || '—';
        cwdPath.title = cwd
            ? '当前目录：' + cwd + (cwd === '~' ? '（用户主目录）' : '')
            : '尚未获取当前目录';
    }
    if (cwdWrap) cwdWrap.classList.toggle('empty', !cwd);
    if (copyBtn) {
        copyBtn.disabled = !cwd;
        copyBtn.title = cwd ? '复制当前目录' : '当前目录不可用';
    }
    if (syncBtn) {
        syncBtn.disabled = !cwd || !session || session.status !== 'connected';
        syncBtn.title = cwd && session && session.status === 'connected'
            ? '同步当前路径到远程文件'
            : '连接服务器并获取当前目录后可同步';
    }

    if (!dot || !text || !meta) return;

    dot.className = 'status-dot';
    if (!session) {
        text.textContent = '未连接';
        meta.textContent = '选择服务器开始';
        return;
    }

    var labels = {
        connecting: '连接中',
        connected: '已连接',
        closed: '已断开'
    };

    dot.classList.add(session.status === 'connected' ? 'connected'
        : session.status === 'connecting' ? 'connecting' : 'closed');
    text.textContent = labels[session.status] || session.status;

    var index = sessions.indexOf(session) + 1;
    meta.textContent = session.username + '@' + session.host + ':' + session.port +
        ' · 会话 ' + index + '/' + sessions.length;
}

function copyCurrentCwd() {
    var session = getActiveSession();
    var cwd = session && session.cwd ? session.cwd : '';
    if (!cwd) {
        toast('当前目录不可用', 'error');
        return;
    }
    copyText(cwd).then(function () {
        toast('已复制当前目录', 'success');
    }).catch(function () {
        toast('复制失败，请手动选择路径', 'error');
    });
}

function syncCurrentCwdToFiles() {
    var session = getActiveSession();
    var cwd = session && session.cwd ? session.cwd : '';
    if (!session || session.status !== 'connected') {
        toast('请先连接一台服务器', 'error');
        return;
    }
    if (!cwd) {
        toast('当前目录尚未获取，请稍后重试', 'error');
        return;
    }
    if (!files) {
        toast('远程文件面板不可用，请刷新页面后重试', 'error');
        return;
    }

    toggleFilesPanel(true);
    loadBrowserDir(files, cwd);
    toast('正在同步当前路径到远程文件…', 'info');
}

function focusInput() {
    var session = getActiveSession();
    if (!session || session.status !== 'connected' || !session.real) return;
    session.real.focus();
}

// ======================================================================
// 输入 / 快捷命令
// ======================================================================

function sendCommandText(text, onlyFill) {
    var session = getActiveSession();
    if (!session || session.status !== 'connected') {
        toast('请先连接一台服务器', 'error');
        return;
    }

    var lines = String(text || '').split(/\r?\n/).map(function (line) {
        return line.trim();
    }).filter(Boolean);

    if (!lines.length || !session.real) return;

    if (onlyFill) {
        session.real.paste(lines[0]);
        toast('已填入命令，按 Enter 执行');
    } else {
        lines.forEach(function (line) { session.real.sendLine(line); });
        session.real.focus();
    }
}

function clearActiveTerminal() {
    var session = getActiveSession();
    if (!session || !session.real) return;
    session.real.clear();
    session.real.focus();
}

// ======================================================================
