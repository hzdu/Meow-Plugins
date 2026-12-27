/* workbench-ssh-init.js — 初始化与事件绑定
   工作台 SSH 功能模块，按 views/workbench.html 中的顺序加载。
*/

'use strict';

// ======================================================================
// 初始化 / 事件绑定
// ======================================================================

function cacheEls() {
    els.serverList = $('ssh-server-list');
    els.serverCount = $('ssh-server-count');
    els.serverBadge = $('ssh-activity-server-badge');
    els.commandList = $('ssh-command-list');
    els.commandCount = $('ssh-command-count');
    els.terminalTabs = $('terminal-tabs');
    els.terminalEmpty = $('terminal-empty');
    els.terminalScreen = $('terminal-screen');
    els.realTerminal = $('real-terminal');
    els.statusDot = $('term-status-dot');
    els.statusText = $('term-status-text');
    els.sessionMeta = $('term-session-meta');
    els.cwdWrap = $('term-cwd-wrap');
    els.cwdPath = $('term-cwd-path');
    els.copyCwd = $('btn-copy-cwd');
    els.syncCwdFiles = $('btn-sync-cwd-files');
    els.bridgeDot = $('ssh-bridge-dot');
    els.bridgeStatusRow = $('ssh-bridge-status');
    els.bridgeStatusText = $('ssh-bridge-status-text');
    els.filesPanel = $('ssh-files-panel');
}

function bindEye(btnId, inputId) {
    var button = $(btnId);
    var input = $(inputId);
    if (!button || !input) return;
    button.addEventListener('click', function () {
        var show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        button.innerHTML = '<i class="fa-regular ' + (show ? 'fa-eye-slash' : 'fa-eye') + '"></i>';
    });
}

function bindModalEnter(modalId, handler, skipSelector) {
    var modal = $(modalId);
    if (!modal) return;
    modal.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        if (e.target && skipSelector && e.target.matches(skipSelector)) return;
        e.preventDefault();
        handler();
    });
}

function bindStatic() {
    var addGroupBtn = $('btn-ssh-add-group');
    if (addGroupBtn) addGroupBtn.addEventListener('click', addServerGroup);

    var addServerBtn = $('btn-ssh-add-server');
    if (addServerBtn) addServerBtn.addEventListener('click', function () { openServerModal(null, null); });

    var syncBtn = $('btn-ssh-sync');
    if (syncBtn) syncBtn.addEventListener('click', syncServersFromManagement);

    var search = $('ssh-search');
    if (search) {
        search.addEventListener('input', function () {
            ui.search = search.value;
            var box = search.closest('.search-box');
            if (box) box.classList.toggle('has-value', !!search.value);
            renderServers();
        });
        search.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && search.value) {
                e.stopPropagation();
                search.value = '';
                ui.search = '';
                var box = search.closest('.search-box');
                if (box) box.classList.remove('has-value');
                renderServers();
            }
        });
    }

    var searchClear = $('btn-ssh-search-clear');
    if (searchClear) {
        searchClear.addEventListener('click', function () {
            if (!search) return;
            search.value = '';
            ui.search = '';
            var box = search.closest('.search-box');
            if (box) box.classList.remove('has-value');
            renderServers();
            search.focus();
        });
    }

    var addCmdBtn = $('btn-cmd-add');
    if (addCmdBtn) addCmdBtn.addEventListener('click', function () { openCommandModal(null, null); });

    var cmdSearchInput = $('ssh-cmd-search');
    if (cmdSearchInput) {
        cmdSearchInput.addEventListener('input', function () {
            commandSearch = cmdSearchInput.value;
            var box = cmdSearchInput.closest('.search-box');
            if (box) box.classList.toggle('has-value', !!cmdSearchInput.value);
            renderCommands();
        });
        cmdSearchInput.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && cmdSearchInput.value) {
                e.stopPropagation();
                cmdSearchInput.value = '';
                commandSearch = '';
                var box = cmdSearchInput.closest('.search-box');
                if (box) box.classList.remove('has-value');
                renderCommands();
            }
        });
    }

    var cmdSearchClear = $('btn-ssh-cmd-search-clear');
    if (cmdSearchClear) {
        cmdSearchClear.addEventListener('click', function () {
            if (!cmdSearchInput) return;
            cmdSearchInput.value = '';
            commandSearch = '';
            var box = cmdSearchInput.closest('.search-box');
            if (box) box.classList.remove('has-value');
            renderCommands();
            cmdSearchInput.focus();
        });
    }

    if (els.commandList) {
        els.commandList.addEventListener('dragover', onCommandDragOver);
        els.commandList.addEventListener('drop', onCommandDrop);
        els.commandList.addEventListener('dragleave', onCommandDragLeave);
    }

    var addCmdGroupBtn = $('btn-cmd-add-group');
    if (addCmdGroupBtn) addCmdGroupBtn.addEventListener('click', addCommandGroup);

    var xshellImportBtn = $('btn-cmd-import-xshell');
    if (xshellImportBtn) xshellImportBtn.addEventListener('click', openXshellImport);

    var xshellPickFolderBtn = $('btn-xshell-pick-folder');
    if (xshellPickFolderBtn) xshellPickFolderBtn.addEventListener('click', pickXshellFolder);

    var xshellPickFilesBtn = $('btn-xshell-pick-files');
    if (xshellPickFilesBtn) xshellPickFilesBtn.addEventListener('click', pickXshellFiles);

    var xshellFolderInput = $('xshell-folder-input');
    if (xshellFolderInput) {
        xshellFolderInput.addEventListener('change', function () {
            var files = this.files;
            handleXshellFiles(files);
            this.value = '';
        });
    }

    var xshellFilesInput = $('xshell-files-input');
    if (xshellFilesInput) {
        xshellFilesInput.addEventListener('change', function () {
            var files = this.files;
            handleXshellFiles(files);
            this.value = '';
        });
    }

    var xshellCancelBtn = $('btn-xshell-cancel');
    if (xshellCancelBtn) xshellCancelBtn.addEventListener('click', function () { closeModal('ssh-xshell-modal'); });

    var newSessionBtn = $('btn-terminal-new');
    if (newSessionBtn) {
        newSessionBtn.addEventListener('click', function () {
            if (!state.servers.length) {
                openServerModal(null, null);
                return;
            }
            if (search) search.focus();
            toast('从左侧选择一台服务器建立新会话');
        });
    }

    var clearBtn = $('btn-terminal-clear');
    if (clearBtn) clearBtn.addEventListener('click', clearActiveTerminal);

    var copyCwdBtn = $('btn-copy-cwd');
    if (copyCwdBtn) copyCwdBtn.addEventListener('click', copyCurrentCwd);

    var syncCwdFilesBtn = $('btn-sync-cwd-files');
    if (syncCwdFilesBtn) syncCwdFilesBtn.addEventListener('click', syncCurrentCwdToFiles);

    // 远程文件面板：停靠面板与浮动窗口共用同一套浏览器实例
    initFileBrowsers();
    // 本地文件面板：浏览、新建目录、编辑文本、删除本机文件，拖到远程文件面板即可上传
    initLocalBrowser();

    var filesToggle = $('btn-terminal-files');
    if (filesToggle) filesToggle.addEventListener('click', function () { toggleFilesPanel(); });

    // 远程文件编辑器
    var editorText = $('file-editor-text');
    if (editorText) {
        editorText.addEventListener('input', function () {
            if (!fileEditor.dirty) {
                fileEditor.dirty = true;
                updateEditorState('未保存', 'dirty');
            }
        });
        editorText.addEventListener('keydown', function (e) {
            if (e.key !== 'Tab') return;
            e.preventDefault();
            var start = editorText.selectionStart;
            var end = editorText.selectionEnd;
            var value = editorText.value;
            var indent = '    ';
            editorText.value = value.slice(0, start) + indent + value.slice(end);
            editorText.selectionStart = start + indent.length;
            editorText.selectionEnd = start + indent.length;
            if (typeof sshFileEditorRefresh === 'function') sshFileEditorRefresh();
            if (!fileEditor.dirty) {
                fileEditor.dirty = true;
                updateEditorState('未保存', 'dirty');
            }
        });
    }

    var editorSave = $('btn-file-editor-save');
    if (editorSave) editorSave.addEventListener('click', saveEditor);

    var editorCancel = $('btn-file-editor-cancel');
    if (editorCancel) editorCancel.addEventListener('click', closeEditor);

    var editorModal = $('ssh-file-editor-modal');
    if (editorModal) {
        editorModal.addEventListener('mousedown', function (e) {
            if (e.target === editorModal || (e.target.classList && e.target.classList.contains('modal-overlay'))) {
                closeEditor();
            }
        });
        Array.prototype.forEach.call(editorModal.querySelectorAll('[data-close]'), function (btn) {
            btn.addEventListener('click', closeEditor);
        });
    }

    document.addEventListener('keydown', function (e) {
        if (!(e.ctrlKey || e.metaKey) || String(e.key).toLowerCase() !== 's') return;
        var modal = $('ssh-file-editor-modal');
        if (!modal || !modal.classList.contains('visible')) return;
        e.preventDefault();
        saveEditor();
    });

    var bridgeBtn = $('btn-ssh-bridge');
    if (bridgeBtn) bridgeBtn.addEventListener('click', openBridgeModal);

    var connectBridgeBtn = $('btn-connect-bridge-config');
    if (connectBridgeBtn) connectBridgeBtn.addEventListener('click', openBridgeModal);

    var bridgeSave = $('btn-ssh-bridge-save');
    if (bridgeSave) bridgeSave.addEventListener('click', saveBridgeConfig);
    var bridgeCancel = $('btn-ssh-bridge-cancel');
    if (bridgeCancel) bridgeCancel.addEventListener('click', function () { closeModal('ssh-bridge-modal'); });

    var toggleCommands = $('btn-toggle-commands');
    if (toggleCommands) {
        toggleCommands.addEventListener('click', function () {
            togglePanel('commands');
        });
    }

    var collapseBtn = $('btn-ssh-sidebar-collapse');
    if (collapseBtn) {
        collapseBtn.addEventListener('click', function () {
            setSidebarCollapsed(!ui.sidebarCollapsed);
        });
    }

    Array.prototype.forEach.call(document.querySelectorAll('#ssh-layout [data-view]'), function (btn) {
        btn.addEventListener('click', function (e) {
            var key = btn.getAttribute('data-view');
            if (e.detail > 0 && key === suppressActivityClickKey) {
                suppressActivityClickKey = '';
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            togglePanel(key);
        });
    });

    initFloatingPanels();
    initDockResizers();
    initPanelDock();

    var emptyAdd = $('btn-empty-add-server');
    if (emptyAdd) emptyAdd.addEventListener('click', function () { openServerModal(null, null); });

    var emptySync = $('btn-empty-sync');
    if (emptySync) emptySync.addEventListener('click', syncServersFromManagement);

    els.terminalScreen.addEventListener('click', function () {
        if (window.getSelection() && String(window.getSelection()).length) return;
        focusInput();
    });

    // 弹窗
    bindModalDismiss('ssh-server-modal');
    bindModalDismiss('ssh-connect-modal');
    bindModalDismiss('ssh-bridge-modal');
    bindModalDismiss('ssh-cmd-modal');
    bindModalDismiss('glass-prompt-modal');

    var srvSave = $('btn-ssh-srv-save');
    if (srvSave) srvSave.addEventListener('click', saveServer);
    var srvCancel = $('btn-ssh-srv-cancel');
    if (srvCancel) srvCancel.addEventListener('click', function () { closeModal('ssh-server-modal'); });

    var cmdSave = $('btn-ssh-cmd-save');
    if (cmdSave) cmdSave.addEventListener('click', saveCommand);
    var cmdCancel = $('btn-ssh-cmd-cancel');
    if (cmdCancel) cmdCancel.addEventListener('click', function () { closeModal('ssh-cmd-modal'); });

    var connectGo = $('btn-ssh-connect-go');
    if (connectGo) connectGo.addEventListener('click', submitConnect);
    var connectCancel = $('btn-ssh-connect-cancel');
    if (connectCancel) connectCancel.addEventListener('click', function () { closeModal('ssh-connect-modal'); });

    var promptOk = $('glass-prompt-ok');
    if (promptOk) promptOk.addEventListener('click', submitPrompt);
    var promptCancel = $('glass-prompt-cancel');
    if (promptCancel) promptCancel.addEventListener('click', function () {
        promptCallback = null;
        promptValidator = null;
        closeModal('glass-prompt-modal');
    });
    var promptInput = $('glass-prompt-input');
    if (promptInput) {
        promptInput.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                submitPrompt();
            }
        });
    }

    bindEye('btn-ssh-srv-eye', 'ssh-srv-pass');
    bindEye('btn-ssh-connect-eye', 'ssh-connect-pass');
    bindEye('btn-ssh-bridge-eye', 'ssh-bridge-token');
    bindModalEnter('ssh-server-modal', saveServer, 'textarea, select, button');
    bindModalEnter('ssh-connect-modal', submitConnect, 'button');
    bindModalEnter('ssh-bridge-modal', saveBridgeConfig, 'button');
    bindModalEnter('ssh-cmd-modal', saveCommand, 'textarea, select, button');

    document.addEventListener('keydown', function (e) {
        if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
        if (dockDrag) return;
        if (e.target && e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"], .xterm')) return;
        var key = String(e.key || '').toLowerCase();
        if (key === 'b') {
            e.preventDefault();
            setSidebarCollapsed(!ui.sidebarCollapsed);
        } else if (e.shiftKey && key === 'e') {
            e.preventDefault();
            togglePanel('servers');
        }
    });

    document.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape') return;
        if (document.querySelector('.meow-confirm-overlay')) return;

        ['ssh-server-modal', 'ssh-connect-modal', 'ssh-bridge-modal', 'ssh-cmd-modal', 'ssh-xshell-modal', 'ssh-file-editor-modal', 'glass-prompt-modal'].forEach(function (id) {
            var modal = $(id);
            if (!modal || !modal.classList.contains('visible')) return;
            if (id === 'ssh-file-editor-modal') closeEditor();
            else closeModal(id);
        });
    });

    document.addEventListener('meow:tabchange', function (e) {
        if (e.detail && e.detail.tab === 'ssh') {
            setTimeout(focusInput, 120);
        }
    });
}

function normalizeUi(savedUi) {
    savedUi = savedUi && typeof savedUi === 'object' ? savedUi : {};
    var panels = {};
    var hasPanels = savedUi.panels && typeof savedUi.panels === 'object';
    var legacyView = SIDEBAR_VIEWS.indexOf(savedUi.sidebarView) >= 0 ? savedUi.sidebarView : 'servers';
    var legacyDock = SIDEBAR_DOCKS.indexOf(savedUi.sidebarDock) >= 0 ? savedUi.sidebarDock : 'left';

    PANEL_KEYS.forEach(function (key) {
        var saved = hasPanels && savedUi.panels[key] && typeof savedUi.panels[key] === 'object'
            ? savedUi.panels[key]
            : null;
        panels[key] = {
            open: saved ? !!saved.open : key === legacyView,
            dock: SIDEBAR_DOCKS.indexOf(saved && saved.dock) >= 0 ? saved.dock : legacyDock,
            floating: !!(saved && saved.floating),
            floatRect: saved && saved.floatRect && typeof saved.floatRect === 'object'
                ? clampFloatingRect(key, saved.floatRect) : null,
            grow: saved && isFinite(Number(saved.grow)) && Number(saved.grow) > 0
                ? Number(saved.grow) : 1
        };
    });

    function validSize(value, fallback) {
        var number = Number(value);
        return isFinite(number) && number > 0 ? number : fallback;
    }

    var sizes = savedUi.dockSizes && typeof savedUi.dockSizes === 'object' ? savedUi.dockSizes : {};
    var legacyWidth = validSize(savedUi.sidebarWidth, DOCK_DEFAULT_SIZE.left);
    var legacyHeight = validSize(savedUi.sidebarHeight, DOCK_DEFAULT_SIZE.top);
    var leftFallback = legacyDock === 'left' ? legacyWidth : DOCK_DEFAULT_SIZE.left;
    var rightFallback = legacyDock === 'right' ? legacyWidth : DOCK_DEFAULT_SIZE.right;
    var topFallback = legacyDock === 'top' ? legacyHeight : DOCK_DEFAULT_SIZE.top;
    var bottomFallback = legacyDock === 'bottom' ? legacyHeight : DOCK_DEFAULT_SIZE.bottom;

    return {
        collapsed: (savedUi.collapsed && typeof savedUi.collapsed === 'object')
            ? savedUi.collapsed : {},
        cmdCollapsed: (savedUi.cmdCollapsed && typeof savedUi.cmdCollapsed === 'object')
            ? savedUi.cmdCollapsed : {},
        search: typeof savedUi.search === 'string' ? savedUi.search : '',
        panels: panels,
        dockOrder: normalizeDockOrder(savedUi.dockOrder, panels),
        dockSizes: {
            left: validSize(sizes.left, leftFallback),
            right: validSize(sizes.right, rightFallback),
            top: validSize(sizes.top, topFallback),
            bottom: validSize(sizes.bottom, bottomFallback)
        },
        sidebarCollapsed: !!savedUi.sidebarCollapsed,
        localShowHidden: !!savedUi.localShowHidden,
        localFavorites: normalizeLocalFavorites(savedUi.localFavorites),
        remoteFavorites: typeof normalizeRemoteFavorites === 'function'
            ? normalizeRemoteFavorites(savedUi.remoteFavorites) : {}
    };
}

function init() {
    // 保留原入口在非工作台页面上的安全短路。模块文件可能被统一入口预加载，
    // 但只有包含 SSH 视图的页面才需要绑定和读取工作台状态。
    if (!view) return;

    cacheEls();

    storageGet([STORE_KEY, UI_KEY, BRIDGE_KEY]).then(function (data) {
        var raw = data[STORE_KEY];
        state = normalizeData(raw);
        ui = normalizeUi(data[UI_KEY]);

        var savedBridge = data[BRIDGE_KEY];
        if (savedBridge && typeof savedBridge === 'object') {
            bridge.url = typeof savedBridge.url === 'string' && savedBridge.url.trim()
                ? savedBridge.url.trim() : 'ws://127.0.0.1:8765';
            bridge.token = typeof savedBridge.token === 'string' ? savedBridge.token : '';
        }

        if (!raw) saveState(true);

        bindStatic();

        SIDEBAR_DOCKS.forEach(function (dock) {
            setDockSize(dock, ui.dockSizes[dock], false);
        });
        syncPanelLayout();
        if (files && isPanelVisible('files')) {
            syncFileBrowser(files, true);
        }
        if (localState.root && isPanelVisible('local')) {
            syncLocalBrowser(true);
        }

        var search = $('ssh-search');
        if (search && ui.search) {
            search.value = ui.search;
            var box = search.closest('.search-box');
            if (box) box.classList.add('has-value');
        }

        renderGroupSelects();
        renderServers();
        renderCommands();
        renderSessionTabs();
        renderTerminal(false);
        setTimeout(refreshBridgeStatus, 250);
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
