/* workbench-ssh-file-windows.js — 远程文件浮动窗口与编辑器
   工作台 SSH 功能模块，按 views/workbench.html 中的顺序加载。
*/

'use strict';

function openFileWindow(source) {
    var browser = source || files;
    var session = browserSession(browser);
    if (!session) {
        toast('请先连接服务器', 'error');
        return;
    }
    var path = browser && browser.path ? browser.path : (session.cwd || '.');
    createFloatingFileBrowser(session, path);
}

function createFloatingFileBrowser(session, path) {
    var browser = createFileBrowser({ docked: false, sessionId: session.id });

    var win = document.createElement('div');
    win.className = 'files-window';
    win.dataset.browserId = browser.id;
    win.setAttribute('role', 'dialog');
    win.setAttribute('aria-label', '远程文件窗口');

    var width = Math.min(470, Math.max(330, Math.round(window.innerWidth * 0.32)));
    var height = Math.min(580, Math.max(360, Math.round(window.innerHeight * 0.62)));
    var offset = fileBrowsers.filter(function (item) { return !item.docked; }).length;
    // 停靠面板打开时给右侧留出位置，避免新窗口一打开就盖住文件面板。
    var reserved = (files && files.open && panelState('files') && !panelState('files').floating && window.innerWidth > 1150) ? 320 : 24;
    var left = Math.max(12, window.innerWidth - width - reserved - offset * 26);
    var top = Math.max(12, 92 + offset * 28);

    win.style.width = width + 'px';
    win.style.height = height + 'px';
    win.style.left = left + 'px';
    win.style.top = top + 'px';
    win.style.zIndex = String(++fileWindowZ);

    var host = $('view-ssh') || document.body;
    host.appendChild(win);
    browser.root = win;
    mountFileBrowser(browser, win);
    fileBrowsers.push(browser);
    enableFileWindowDrag(browser, win);

    loadBrowserDir(browser, path, { fromCwd: true });
    return browser;
}

function enableFileWindowDrag(browser, win) {
    var head = browser.els.head;
    if (!head) return;
    var drag = null;

    head.addEventListener('pointerdown', function (e) {
        if (e.button !== 0) return;
        if (e.target && e.target.closest && e.target.closest('button')) return;
        drag = { x: e.clientX, y: e.clientY, left: win.offsetLeft, top: win.offsetTop };
        head.classList.add('dragging');
        win.style.zIndex = String(++fileWindowZ);
        if (head.setPointerCapture) {
            try { head.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        }
        e.preventDefault();
    });

    head.addEventListener('pointermove', function (e) {
        if (!drag) return;
        var left = drag.left + (e.clientX - drag.x);
        var top = drag.top + (e.clientY - drag.y);
        var maxLeft = Math.max(0, window.innerWidth - 120);
        var maxTop = Math.max(0, window.innerHeight - 44);
        left = Math.min(Math.max(120 - win.offsetWidth, left), maxLeft);
        top = Math.min(Math.max(0, top), maxTop);
        win.style.left = left + 'px';
        win.style.top = top + 'px';
    });

    function stopDrag() {
        if (!drag) return;
        drag = null;
        head.classList.remove('dragging');
    }
    head.addEventListener('pointerup', stopDrag);
    head.addEventListener('pointercancel', stopDrag);

    win.addEventListener('pointerdown', function () {
        win.style.zIndex = String(++fileWindowZ);
    }, true);
}

function closeFileBrowser(browser) {
    if (!browser || browser.disposed) return;
    if (browser.docked) {
        toggleFilesPanel(false);
        return;
    }

    var pending = browser.transfers.filter(function (transfer) {
        return isUploadTransfer(transfer) && isPendingTransfer(transfer);
    });

    function dispose() {
        if (typeof remoteFavoritesWindow !== 'undefined' && remoteFavoritesWindow.visible &&
            remoteFavoritesWindow.browserId === browser.id &&
            typeof closeRemoteFavoritesWindow === 'function') {
            closeRemoteFavoritesWindow();
        }
        browser.disposed = true;
        cancelBrowserDirLoad(browser);
        if (browser.dismissContextHandler) document.removeEventListener('mousedown', browser.dismissContextHandler);
        hideFileContextMenu(browser);
        if (browser.els.contextMenu && browser.els.contextMenu.parentNode) {
            browser.els.contextMenu.parentNode.removeChild(browser.els.contextMenu);
        }
        browser.transfers.slice().forEach(function (transfer) {
            cancelTransfer(browser, transfer, true);
        });
        if (browser.renderTimer) clearTimeout(browser.renderTimer);
        if (browser.refreshTimer) clearTimeout(browser.refreshTimer);
        if (browser.root && browser.root.parentNode) {
            browser.root.parentNode.removeChild(browser.root);
        }
        var index = fileBrowsers.indexOf(browser);
        if (index >= 0) fileBrowsers.splice(index, 1);
    }

    if (pending.length) {
        confirmDialog({
            title: '关闭文件窗口',
            message: '还有 ' + pending.length + ' 个传输任务未完成，关闭窗口会取消它们。',
            type: 'warning',
            confirmText: '关闭并取消',
            cancelText: '继续上传'
        }).then(function (ok) {
            if (ok) dispose();
        });
        return;
    }

    dispose();
}

function openFileEntry(browser, entry) {
    if (entry.type === 'dir') {
        loadBrowserDir(browser, filePathJoin(browser.path, entry.name));
        return;
    }
    if (entry.type === 'link') {
        var session = browserSession(browser);
        if (!session) {
            toast('请先连接服务器', 'error');
            return;
        }
        var target = filePathJoin(browser.path, entry.name);
        setBrowserStatus(browser, '正在解析 ' + entry.name + '…', false);
        session.real.sftpStat(target).then(function (stats) {
            if (stats.type === 'dir') loadBrowserDir(browser, target);
            else openEditor(browser, { name: entry.name, type: 'file', size: stats.size });
        }).catch(function (err) {
            setBrowserStatus(browser, err.message || '无法解析链接', true);
            toast('无法打开该链接：' + (err.message || '未知错误'), 'error');
        });
        return;
    }
    openEditor(browser, entry);
}

function handleFileAction(browser, action, entry) {
    if (action === 'edit') openEditor(browser, entry);
    else if (action === 'download') downloadFileEntry(browser, entry);
    else if (action === 'rename') renameFileEntry(browser, entry);
    else if (action === 'delete') deleteSelectedFileEntries(browser, entry);
}

// ---------------------------------------------------------------- 编辑器

function updateEditorState(text, tone) {
    var el = $('file-editor-state');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('dirty', tone === 'dirty');
    el.classList.toggle('error', tone === 'error');
}

function resetEditor() {
    fileEditor = {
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
    if (typeof sshFileEditorSetContent === 'function') sshFileEditorSetContent('');
    else {
        var text = $('file-editor-text');
        if (text) text.value = '';
    }
    updateEditorState('已保存', '');
}

function openEditor(browser, entry) {
    var session = browserSession(browser);
    if (!session) {
        toast('请先连接服务器', 'error');
        return;
    }
    if (entry.size > FILE_EDIT_LIMIT) {
        toast('文件超过 ' + formatBytes(FILE_EDIT_LIMIT) + '，请下载后编辑', 'error');
        return;
    }

    var target = filePathJoin(browser.path, entry.name);
    setBrowserStatus(browser, '正在读取 ' + entry.name + '…', false);

    session.real.sftpRead(target, FILE_EDIT_LIMIT).then(function (file) {
        var bytes = file.bytes;
        var probe = Math.min(bytes.length, 4096);
        for (var i = 0; i < probe; i++) {
            if (bytes[i] === 0) {
                setBrowserStatus(browser, '二进制文件，无法在线编辑', true);
                toast('这是二进制文件，请下载后用本地工具打开', 'error');
                return;
            }
        }

        var text;
        try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch (e) {
            setBrowserStatus(browser, '不是 UTF-8 文本', true);
            toast('该文件不是 UTF-8 文本，无法在线编辑', 'error');
            return;
        }
        if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);

        fileEditor = {
            kind: 'remote',
            browserId: browser.id,
            sessionId: session.id,
            dir: browser.path,
            path: target,
            name: entry.name,
            original: text,
            dirty: false,
            saving: false
        };

        $('file-editor-name').textContent = entry.name;
        $('file-editor-path').textContent = target;
        $('file-editor-path').title = target;
        if (typeof sshFileEditorSetContent === 'function') sshFileEditorSetContent(text);
        else $('file-editor-text').value = text;
        var saveButton = $('btn-file-editor-save');
        if (saveButton) saveButton.textContent = '保存到服务器';
        updateEditorState('已保存', '');
        setBrowserStatus(browser, '已打开 ' + entry.name + '（' + formatBytes(file.size) + '）', false);

        openModal('ssh-file-editor-modal');
        setTimeout(function () {
            if (typeof sshFileEditorRefresh === 'function') sshFileEditorRefresh();
            $('file-editor-text').focus();
        }, 60);
    }).catch(function (err) {
        setBrowserStatus(browser, err.message || '读取文件失败', true);
        toast('读取文件失败：' + (err.message || '未知错误'), 'error');
    });
}

function openLocalEditor(entry) {
    if (!entry || entry.type === 'dir') {
        toast('文件夹不能编辑，请选择文件', 'info');
        return;
    }
    if (entry.size > LOCAL_EDIT_LIMIT) {
        toast('文件超过 ' + formatBytes(LOCAL_EDIT_LIMIT) + '，无法在线编辑', 'error');
        return;
    }

    var target = entry.path;
    var ownerDir = localState.path;
    setLocalStatus('正在读取 ' + entry.name + '…', false);
    hideLocalContextMenu();
    localRequest('read', {
        path: target,
        maxBytes: LOCAL_EDIT_LIMIT
    }, 20000).then(function (result) {
        var bytes = localBase64ToBytes(result.data);
        var probe = Math.min(bytes.length, 4096);
        for (var i = 0; i < probe; i += 1) {
            if (bytes[i] === 0) {
                setLocalStatus('二进制文件，无法在线编辑', true);
                toast('这是二进制文件，请用本地工具打开', 'error');
                return;
            }
        }

        var text;
        try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch (e) {
            setLocalStatus('不是 UTF-8 文本', true);
            toast('该文件不是 UTF-8 文本，无法在线编辑', 'error');
            return;
        }
        if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);

        fileEditor = {
            kind: 'local',
            browserId: '',
            sessionId: '',
            dir: ownerDir,
            path: target,
            name: entry.name,
            original: text,
            dirty: false,
            saving: false
        };

        $('file-editor-name').textContent = entry.name;
        $('file-editor-path').textContent = target;
        $('file-editor-path').title = target;
        if (typeof sshFileEditorSetContent === 'function') sshFileEditorSetContent(text);
        else $('file-editor-text').value = text;
        var saveButton = $('btn-file-editor-save');
        if (saveButton) saveButton.textContent = '保存到本机';
        updateEditorState('已保存', '');
        setLocalStatus('已打开 ' + entry.name + '（' + formatBytes(result.size) + '）', false);

        openModal('ssh-file-editor-modal');
        setTimeout(function () {
            if (typeof sshFileEditorRefresh === 'function') sshFileEditorRefresh();
            $('file-editor-text').focus();
        }, 60);
    }).catch(function (err) {
        setLocalStatus(err.message || '读取本地文件失败', true);
        toast('读取本地文件失败：' + (err.message || '未知错误'), 'error');
    });
}

function saveEditor() {
    if (fileEditor.saving || !fileEditor.path) return;
    if (fileEditor.kind === 'local') {
        saveLocalEditor();
        return;
    }

    var session = findSession(fileEditor.sessionId);
    if (!session || session.status !== 'connected' || !session.real) {
        toast('会话已断开，无法保存', 'error');
        updateEditorState('会话已断开', 'error');
        return;
    }

    var text = $('file-editor-text').value;
    var bytes = new TextEncoder().encode(text);
    if (bytes.length > FILE_EDIT_LIMIT) {
        toast('内容超过 ' + formatBytes(FILE_EDIT_LIMIT) + '，无法保存', 'error');
        return;
    }

    fileEditor.saving = true;
    var saveBtn = $('btn-file-editor-save');
    if (saveBtn) saveBtn.disabled = true;
    updateEditorState('保存中…', '');

    session.real.sftpWrite(fileEditor.path, bytes, function (done, total) {
        var percent = total > 0 ? Math.round(done / total * 100) : 100;
        updateEditorState('保存中 ' + percent + '%', '');
    }).then(function () {
        fileEditor.original = text;
        fileEditor.dirty = false;
        updateEditorState('已保存', '');
        toast('已保存 ' + fileEditor.name, 'success');
        var owner = fileBrowserById(fileEditor.browserId);
        if (owner && owner.path === fileEditor.dir) {
            loadBrowserDir(owner, owner.path, { noFallback: true, quiet: true });
        }
    }).catch(function (err) {
        updateEditorState('保存失败', 'error');
        toast('保存失败：' + (err.message || '未知错误'), 'error');
    }).then(function () {
        fileEditor.saving = false;
        if (saveBtn) saveBtn.disabled = false;
    });
}

function saveLocalEditor() {
    if (fileEditor.saving || !fileEditor.path) return;
    if (!bridge.token) {
        updateEditorState('桥接未配置', 'error');
        toast('请先配置 SSH 桥接', 'error');
        return;
    }

    var text = $('file-editor-text').value;
    var bytes = new TextEncoder().encode(text);
    if (bytes.length > LOCAL_EDIT_LIMIT) {
        toast('内容超过 ' + formatBytes(LOCAL_EDIT_LIMIT) + '，无法保存', 'error');
        return;
    }

    fileEditor.saving = true;
    var saveBtn = $('btn-file-editor-save');
    if (saveBtn) saveBtn.disabled = true;
    updateEditorState('保存中…', '');

    localRequest('write', {
        path: fileEditor.path,
        data: localBytesToBase64(bytes),
        maxBytes: LOCAL_EDIT_LIMIT
    }, 20000).then(function (result) {
        fileEditor.original = text;
        fileEditor.dirty = false;
        updateEditorState('已保存', '');
        toast('已保存 ' + fileEditor.name, 'success');
        if (result && result.size != null) {
            setLocalStatus('已保存 ' + fileEditor.name + '（' + formatBytes(result.size) + '）', false);
        }
        if (localState.path === fileEditor.dir) {
            loadLocalDir(localState.path, { quiet: true });
        }
    }).catch(function (err) {
        updateEditorState('保存失败', 'error');
        toast('保存失败：' + (err.message || '未知错误'), 'error');
    }).then(function () {
        fileEditor.saving = false;
        if (saveBtn) saveBtn.disabled = false;
    });
}

function closeEditor() {
    if (fileEditor.saving) return;
    if (fileEditor.dirty) {
        confirmDialog({
            title: '放弃修改',
            message: '文件尚未保存，关闭后将丢失本次修改。',
            type: 'warning',
            confirmText: '放弃修改',
            cancelText: '继续编辑',
            defaultConfirm: false
        }).then(function (ok) {
            if (!ok) return;
            closeModal('ssh-file-editor-modal');
            resetEditor();
        });
        return;
    }
    closeModal('ssh-file-editor-modal');
    resetEditor();
}

// ------------------------------------------------------------ 传输队列
