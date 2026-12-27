// workbench-ssh.js — 工作台页面第一 TAB：SSH 工作区
// 功能：服务器分组 / 凭据连接 / 真实 SSH（本地桥接）/ 多会话终端 / 常用命令分组
// 说明：真实 SSH 由 ssh-bridge 转发，不再提供本地模拟终端。

(function () {
    'use strict';

    var view = document.getElementById('view-ssh');
    if (!view) return;

    var STORE_KEY = 'meow_ssh_workspace_v1';
    var UI_KEY = 'meow_ssh_ui_v1';
    var BRIDGE_KEY = 'meow_ssh_bridge_v1';

    var SIDEBAR_VIEWS = ['servers', 'local', 'files', 'commands'];
    var PANEL_KEYS = ['servers', 'local', 'files', 'commands'];
    var PANEL_NAMES = { servers: '服务器', local: '本地文件', files: '远程文件', commands: '常用命令' };
    var SIDEBAR_DOCKS = ['left', 'right', 'top', 'bottom'];
    var DOCK_DEFAULT_SIZE = { left: 280, right: 280, top: 280, bottom: 280 };
    var DOCK_MIN_SIZE = { left: 200, right: 200, top: 180, bottom: 180 };
    var DOCK_MAX_SIZE = { left: 520, right: 520, top: 480, bottom: 480 };
    var FLOAT_DEFAULT_SIZE = {
        servers: { width: 360, height: 520 },
        local: { width: 420, height: 560 },
        files: { width: 440, height: 560 },
        commands: { width: 380, height: 500 }
    };
    var TERMINAL_MIN_WIDTH = 360;
    var TERMINAL_MIN_HEIGHT = 260;

    var HAS_CHROME_STORAGE = false;
    try {
        HAS_CHROME_STORAGE = !!(window.chrome && chrome.storage && chrome.storage.local);
    } catch (e) {
        HAS_CHROME_STORAGE = false;
    }

    // ======================================================================
    // 状态
    // ======================================================================

    var state = null;
    var ui = {
        collapsed: {},
        cmdCollapsed: {},
        search: '',
        panels: {
            servers: { open: true, dock: 'left', floating: false, floatRect: null, grow: 1 },
            local: { open: false, dock: 'left', floating: false, floatRect: null, grow: 1 },
            files: { open: false, dock: 'left', floating: false, floatRect: null, grow: 1 },
            commands: { open: false, dock: 'left', floating: false, floatRect: null, grow: 1 }
        },
        dockOrder: { left: ['servers', 'local', 'files', 'commands'], right: [], top: [], bottom: [] },
        dockSizes: { left: 280, right: 280, top: 280, bottom: 280 },
        sidebarCollapsed: false,
        localShowHidden: false,
        localFavorites: []
    };
    var commandSearch = '';
    var dragState = null;
    var sidebarDrag = null;
    var dockDrag = null;
    var layoutResizeObserver = null;
    var floatingResizeObserver = null;
    var floatingSaveTimer = null;
    var suppressCommandClickUntil = 0;
    var suppressActivityClickKey = '';
    var panelSplitterEls = {};
    var panelSplitDrag = null;
    var PANEL_SPLIT_MIN = 120;
    var bridge = { url: 'ws://127.0.0.1:8765', token: '', status: 'unknown' };

    var sessions = [];
    var activeSessionId = null;

    var editingServerId = null;
    var editingCommandId = null;
    var connectTargetId = null;

    var promptCallback = null;
    var promptValidator = null;

    var saveTimer = null;

    var els = {};

    // ======================================================================
    // 工具
    // ======================================================================

    function $(id) {
        return document.getElementById(id);
    }

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    function uid(prefix) {
        return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    }

    // ======================================================================
    // 存储
    // ======================================================================

    function storageGet(keys) {
        return new Promise(function (resolve) {
            if (HAS_CHROME_STORAGE) {
                var finished = false;
                var finish = function (value) {
                    if (finished) return;
                    finished = true;
                    resolve(value || {});
                };
                var timer = setTimeout(function () { finish({}); }, 1800);
                try {
                    chrome.storage.local.get(keys, function (result) {
                        clearTimeout(timer);
                        try {
                            if (chrome.runtime && chrome.runtime.lastError) {
                                finish({});
                                return;
                            }
                        } catch (e) { /* ignore */ }
                        finish(result);
                    });
                } catch (e) {
                    clearTimeout(timer);
                    finish({});
                }
                return;
            }

            var out = {};
            keys.forEach(function (key) {
                try {
                    var raw = localStorage.getItem(key);
                    out[key] = raw ? JSON.parse(raw) : null;
                } catch (e) {
                    out[key] = null;
                }
            });
            resolve(out);
        });
    }

    function storageSet(obj) {
        if (HAS_CHROME_STORAGE) {
            try {
                chrome.storage.local.set(obj);
            } catch (e) { /* ignore */ }
            return;
        }
        Object.keys(obj).forEach(function (key) {
            try {
                localStorage.setItem(key, JSON.stringify(obj[key]));
            } catch (e) { /* ignore */ }
        });
    }

    function saveState(immediate) {
        clearTimeout(saveTimer);
        var payload = {};
        payload[STORE_KEY] = state;
        if (immediate) {
            storageSet(payload);
        } else {
            saveTimer = setTimeout(function () { storageSet(payload); }, 100);
        }
    }

    function saveUi() {
        var payload = {};
        payload[UI_KEY] = ui;
        storageSet(payload);
    }

    // ======================================================================
    // VS Code 风格多面板：独立开关 / 四边停靠 / 分区尺寸 / 折叠
    // ======================================================================

    function readLayoutMetric(name, fallback) {
        var layout = $('ssh-layout');
        if (!layout) return fallback;
        var value = parseFloat(getComputedStyle(layout).getPropertyValue(name));
        return isFinite(value) ? value : fallback;
    }

    function panelState(key) {
        return ui.panels && ui.panels[key] ? ui.panels[key] : null;
    }

    function panelElement(key) {
        if (key === 'servers') return $('ssh-sidebar');
        if (key === 'local') return $('ssh-local-panel');
        if (key === 'files') return $('ssh-files-panel');
        if (key === 'commands') return $('ssh-commands');
        return null;
    }

    function dockElement(dock) {
        return $('ssh-dock-' + dock);
    }

    function normalizeDockOrder(savedOrder, panels) {
        var order = {};
        SIDEBAR_DOCKS.forEach(function (dock) {
            var saved = savedOrder && Array.isArray(savedOrder[dock]) ? savedOrder[dock] : [];
            var keys = [];
            saved.forEach(function (key) {
                if (PANEL_KEYS.indexOf(key) < 0 || keys.indexOf(key) >= 0) return;
                if (panels[key] && panels[key].dock === dock) keys.push(key);
            });
            // 新增面板（例如本地文件）没有历史顺序时，插到它在 PANEL_KEYS 中
            // 前一个同侧面板的后面，而不是一律追加到末尾。
            PANEL_KEYS.forEach(function (key, index) {
                if (keys.indexOf(key) >= 0) return;
                if (!panels[key] || panels[key].dock !== dock) return;
                var insertAt = keys.length;
                for (var i = index - 1; i >= 0; i -= 1) {
                    var previous = keys.indexOf(PANEL_KEYS[i]);
                    if (previous >= 0) {
                        insertAt = previous + 1;
                        break;
                    }
                }
                keys.splice(insertAt, 0, key);
            });
            order[dock] = keys;
        });
        return order;
    }

    function orderedPanelKeys() {
        ui.dockOrder = normalizeDockOrder(ui.dockOrder, ui.panels);
        return SIDEBAR_DOCKS.reduce(function (keys, dock) {
            return keys.concat(ui.dockOrder[dock]);
        }, []);
    }

    function syncChildOrder(container, nodes, selector, endNode) {
        if (!container) return;
        nodes.forEach(function (node, index) {
            var current = Array.prototype.filter.call(container.children, function (child) {
                return child.matches(selector);
            });
            var before = current[index] || endNode || null;
            if (before !== node) container.insertBefore(node, before);
        });
    }

    function isPanelVisible(key) {
        var panel = panelState(key);
        return !!(panel && panel.open && (panel.floating || !ui.sidebarCollapsed));
    }

    function isDockVisible(dock) {
        return PANEL_KEYS.some(function (key) {
            var panel = panelState(key);
            return !!(isPanelVisible(key) && !panel.floating && panel.dock === dock);
        });
    }

    function floatingBounds() {
        var host = $('ssh-floating-layer') || $('ssh-layout');
        var rect = host && host.getBoundingClientRect();
        return {
            left: rect ? rect.left : 0,
            top: rect ? rect.top : 0,
            width: rect && rect.width > 0 ? rect.width : Math.max(1, window.innerWidth - 32),
            height: rect && rect.height > 0 ? rect.height : Math.max(1, window.innerHeight - 108)
        };
    }

    function clampFloatingRect(key, rect) {
        var bounds = floatingBounds();
        var defaults = FLOAT_DEFAULT_SIZE[key] || FLOAT_DEFAULT_SIZE.servers;
        var saved = rect && typeof rect === 'object' ? rect : {};
        function finiteValue(value, fallback) {
            return value != null && isFinite(Number(value)) ? Number(value) : fallback;
        }
        var maxWidth = Math.max(1, bounds.width - 16);
        var maxHeight = Math.max(1, bounds.height - 16);
        var width = Math.min(maxWidth, Math.max(Math.min(280, maxWidth), finiteValue(saved.width, defaults.width)));
        var height = Math.min(maxHeight, Math.max(Math.min(180, maxHeight), finiteValue(saved.height, defaults.height)));
        return {
            left: Math.round(Math.min(Math.max(8, bounds.width - width - 8), Math.max(8, finiteValue(saved.left, 64)))),
            top: Math.round(Math.min(Math.max(8, bounds.height - height - 8), Math.max(8, finiteValue(saved.top, 40)))),
            width: Math.round(width),
            height: Math.round(height)
        };
    }

    function applyFloatingRect(key, rect) {
        var panel = panelElement(key);
        var state = panelState(key);
        if (!panel || !state) return;
        var next = clampFloatingRect(key, rect);
        state.floatRect = next;
        panel.style.left = next.left + 'px';
        panel.style.top = next.top + 'px';
        panel.style.width = next.width + 'px';
        panel.style.height = next.height + 'px';
        return next;
    }

    function raiseFloatingPanel(key) {
        var panel = panelElement(key);
        if (panel && panelState(key) && panelState(key).floating) {
            panel.style.zIndex = String(++fileWindowZ);
        }
    }

    function initFloatingPanels() {
        if (typeof ResizeObserver === 'function') {
            floatingResizeObserver = new ResizeObserver(function (entries) {
                var changed = false;
                entries.forEach(function (entry) {
                    var panel = entry.target;
                    var key = panel.getAttribute('data-panel');
                    var state = panelState(key);
                    if (!state || !state.floating || panel.hidden || !panel.offsetWidth || !panel.offsetHeight) return;
                    var rect = state.floatRect || {};
                    if (rect.width === panel.offsetWidth && rect.height === panel.offsetHeight) return;
                    applyFloatingRect(key, {
                        left: rect.left, top: rect.top,
                        width: panel.offsetWidth, height: panel.offsetHeight
                    });
                    changed = true;
                });
                updatePanelDensity();
                if (changed) {
                    clearTimeout(floatingSaveTimer);
                    floatingSaveTimer = setTimeout(saveUi, 150);
                }
            });
        }

        PANEL_KEYS.forEach(function (key) {
            var panel = panelElement(key);
            if (!panel) return;
            var head = panel.querySelector('.pane-head');
            var actions = head && head.querySelector('.pane-actions');
            if (actions) {
                var redock = document.createElement('button');
                redock.type = 'button';
                redock.className = 'icon-ghost panel-float-control';
                redock.title = '恢复停靠';
                redock.setAttribute('aria-label', '恢复停靠');
                redock.innerHTML = '<i class="fa-regular fa-thumbtack"></i>';
                redock.addEventListener('click', function () {
                    var state = panelState(key);
                    if (state) setPanelDock(key, state.dock);
                });
                actions.appendChild(redock);
                if (key !== 'files') {
                    var close = document.createElement('button');
                    close.type = 'button';
                    close.className = 'icon-ghost panel-float-control';
                    close.title = '收起浮动窗口';
                    close.setAttribute('aria-label', '收起浮动窗口');
                    close.innerHTML = '<i class="fa-regular fa-xmark"></i>';
                    close.addEventListener('click', function () { setPanelOpen(key, false); });
                    actions.appendChild(close);
                }
            }
            panel.addEventListener('pointerdown', function () { raiseFloatingPanel(key); }, true);
            panel.addEventListener('focusin', function () { raiseFloatingPanel(key); });
            if (floatingResizeObserver) {
                floatingResizeObserver.observe(panel);
            }
        });

        function fitFloatingPanels() {
            PANEL_KEYS.forEach(function (key) {
                var state = panelState(key);
                if (state && state.floating) applyFloatingRect(key, state.floatRect);
            });
        }
        window.addEventListener('resize', fitFloatingPanels);
        document.addEventListener('meow:tabchange', function (e) {
            if (e.detail && e.detail.tab === 'ssh') fitFloatingPanels();
        });
    }

    function currentDockSize(dock) {
        var sizes = ui.dockSizes || {};
        var value = Number(sizes[dock]);
        return isFinite(value) && value > 0 ? value : DOCK_DEFAULT_SIZE[dock];
    }

    function workspaceMetrics() {
        var workspace = $('ssh-workspace');
        var width = workspace && workspace.clientWidth > 0
            ? workspace.clientWidth
            : Math.max(0, window.innerWidth - 54);
        var height = workspace && workspace.clientHeight > 0
            ? workspace.clientHeight
            : Math.max(0, window.innerHeight - 140);
        return { width: width, height: height };
    }

    function clampDockSize(dock, size) {
        var isWidth = dock === 'left' || dock === 'right';
        var other = dock === 'left' ? 'right'
            : dock === 'right' ? 'left'
                : dock === 'top' ? 'bottom' : 'top';
        var gap = readLayoutMetric('--ssh-gap', 10) || 10;
        var metrics = workspaceMetrics();
        var total = isWidth ? metrics.width : metrics.height;
        var otherVisible = isDockVisible(other);
        var otherSize = otherVisible ? currentDockSize(other) : 0;
        var gaps = gap * (otherVisible ? 2 : 1);
        var room = total - otherSize - gaps - (isWidth ? TERMINAL_MIN_WIDTH : TERMINAL_MIN_HEIGHT);
        var min = DOCK_MIN_SIZE[dock];
        var max = Math.min(DOCK_MAX_SIZE[dock], Math.max(min, room));
        return Math.round(Math.min(max, Math.max(min, Number(size) || DOCK_DEFAULT_SIZE[dock])));
    }

    function setDockSize(dock, size, persist) {
        if (SIDEBAR_DOCKS.indexOf(dock) < 0) return;
        var next = clampDockSize(dock, size);
        var layout = $('ssh-layout');
        if (layout) {
            var isWidth = dock === 'left' || dock === 'right';
            layout.style.setProperty('--ssh-' + dock + '-' + (isWidth ? 'width' : 'height'), next + 'px');
        }
        if (!ui.dockSizes) ui.dockSizes = {};
        ui.dockSizes[dock] = next;
        updatePanelDensity();
        layoutPanelSplitters();
        if (persist) saveUi();
        return next;
    }

    function fitDockSizes(persist) {
        var gap = readLayoutMetric('--ssh-gap', 10) || 10;
        var metrics = workspaceMetrics();
        var changed = false;

        function fitPair(first, second, total, minSize, terminalMin) {
            var firstOpen = isDockVisible(first);
            var secondOpen = isDockVisible(second);
            var firstSize = currentDockSize(first);
            var secondSize = currentDockSize(second);
            var gaps = gap * ((firstOpen ? 1 : 0) + (secondOpen ? 1 : 0));
            var room = total - gaps - terminalMin;
            var nextFirst = firstSize;
            var nextSecond = secondSize;

            if (firstOpen && secondOpen) {
                if (nextFirst + nextSecond > room) {
                    if (room <= minSize * 2) {
                        nextFirst = minSize;
                        nextSecond = minSize;
                    } else {
                        var scale = room / (nextFirst + nextSecond);
                        nextFirst = Math.max(minSize, Math.round(nextFirst * scale));
                        nextSecond = Math.max(minSize, room - nextFirst);
                        if (nextFirst + nextSecond > room) {
                            nextFirst = Math.max(minSize, room - minSize);
                            nextSecond = minSize;
                        }
                    }
                }
            } else if (firstOpen) {
                nextFirst = Math.min(nextFirst, Math.max(minSize, room));
            } else if (secondOpen) {
                nextSecond = Math.min(nextSecond, Math.max(minSize, room));
            }

            nextFirst = Math.min(DOCK_MAX_SIZE[first], Math.max(minSize, nextFirst));
            nextSecond = Math.min(DOCK_MAX_SIZE[second], Math.max(minSize, nextSecond));
            if (nextFirst !== firstSize) {
                if (!ui.dockSizes) ui.dockSizes = {};
                ui.dockSizes[first] = nextFirst;
                changed = true;
            }
            if (nextSecond !== secondSize) {
                if (!ui.dockSizes) ui.dockSizes = {};
                ui.dockSizes[second] = nextSecond;
                changed = true;
            }
        }

        fitPair('left', 'right', metrics.width, DOCK_MIN_SIZE.left, TERMINAL_MIN_WIDTH);
        fitPair('top', 'bottom', metrics.height, DOCK_MIN_SIZE.top, TERMINAL_MIN_HEIGHT);

        var layout = $('ssh-layout');
        if (layout) {
            SIDEBAR_DOCKS.forEach(function (dock) {
                var isWidth = dock === 'left' || dock === 'right';
                layout.style.setProperty(
                    '--ssh-' + dock + '-' + (isWidth ? 'width' : 'height'),
                    currentDockSize(dock) + 'px'
                );
            });
        }
        layoutPanelSplitters();
        if (persist && changed) saveUi();
        return changed;
    }

    // 同一停靠区内多个面板之间的分隔条：左 / 右停靠区上下分，
    // 上 / 下停靠区左右分。拖动只改变相邻两个面板的 flex 权重。

    function visibleDockPanels(dock) {
        var container = dockElement(dock);
        if (!container || container.hidden) return [];
        return Array.prototype.filter.call(container.children, function (node) {
            return node && node.hasAttribute && node.hasAttribute('data-panel') &&
                !node.hidden && !node.classList.contains('ssh-floating-panel');
        });
    }

    function getPanelGrow(key) {
        var state = panelState(key);
        var value = state && Number(state.grow);
        return isFinite(value) && value > 0 ? value : 1;
    }

    function setPanelBoundaryGrow(first, second, growFirst, growSecond) {
        var firstKey = first.getAttribute('data-panel');
        var secondKey = second.getAttribute('data-panel');
        var safeFirst = isFinite(growFirst) && growFirst > 0 ? growFirst : 1;
        var safeSecond = isFinite(growSecond) && growSecond > 0 ? growSecond : 1;
        var firstState = panelState(firstKey);
        var secondState = panelState(secondKey);
        if (firstState) firstState.grow = safeFirst;
        if (secondState) secondState.grow = safeSecond;
        first.style.flexGrow = String(safeFirst);
        second.style.flexGrow = String(safeSecond);
    }

    function panelSplitMin(total) {
        if (!isFinite(total) || total <= 0) return 0;
        return Math.min(total / 2, Math.max(64, Math.min(PANEL_SPLIT_MIN, total * 0.2)));
    }

    function findBoundaryPanels(dock, beforeKey) {
        var panels = visibleDockPanels(dock);
        for (var i = 1; i < panels.length; i += 1) {
            if (panels[i].getAttribute('data-panel') === beforeKey) {
                return { panels: panels, index: i, first: panels[i - 1], second: panels[i] };
            }
        }
        return null;
    }

    function resizePanelBoundary(dock, beforeKey, delta, persist) {
        var found = findBoundaryPanels(dock, beforeKey);
        if (!found) return false;
        var stacked = dock === 'left' || dock === 'right';
        var firstRect = found.first.getBoundingClientRect();
        var secondRect = found.second.getBoundingClientRect();
        var firstSize = stacked ? firstRect.height : firstRect.width;
        var secondSize = stacked ? secondRect.height : secondRect.width;
        var total = firstSize + secondSize;
        if (total <= 0) return false;

        var minSize = panelSplitMin(total);
        var maxFirst = Math.max(minSize, total - minSize);
        var nextFirst = Math.min(Math.max(firstSize + delta, minSize), maxFirst);
        if (total < minSize * 2) nextFirst = total / 2;
        var nextSecond = total - nextFirst;
        var totalGrow = getPanelGrow(found.first.getAttribute('data-panel')) +
            getPanelGrow(found.second.getAttribute('data-panel'));
        var ratio = total > 0 ? nextFirst / total : 0.5;
        var growFirst = Math.max(0.05, totalGrow * ratio);
        var growSecond = Math.max(0.05, totalGrow - growFirst);
        setPanelBoundaryGrow(found.first, found.second, growFirst, growSecond);
        layoutPanelSplitters();
        if (persist) saveUi();
        return true;
    }

    function layoutPanelSplitters() {
        SIDEBAR_DOCKS.forEach(function (dock) {
            var container = dockElement(dock);
            if (!container) return;
            var list = panelSplitterEls[dock] || (panelSplitterEls[dock] = []);
            var panels = visibleDockPanels(dock);
            var needed = Math.max(0, panels.length - 1);

            while (list.length < needed) {
                var created = document.createElement('div');
                created.className = 'ssh-panel-resizer';
                created.tabIndex = 0;
                created.setAttribute('role', 'separator');
                created.addEventListener('pointerdown', startPanelSplit);
                created.addEventListener('keydown', onPanelSplitKey);
                created.addEventListener('dblclick', resetPanelSplit);
                container.appendChild(created);
                list.push(created);
            }

            for (var index = 0; index < list.length; index += 1) {
                var resizer = list[index];
                if (index >= needed) {
                    resizer.hidden = true;
                    continue;
                }
                var firstPanel = panels[index];
                var secondPanel = panels[index + 1];
                var firstKey = firstPanel.getAttribute('data-panel');
                var secondKey = secondPanel.getAttribute('data-panel');
                resizer.hidden = false;
                resizer.setAttribute('data-dock', dock);
                resizer.setAttribute('data-before', secondKey);
                resizer.setAttribute('aria-orientation',
                    dock === 'left' || dock === 'right' ? 'horizontal' : 'vertical');
                var firstLabel = PANEL_NAMES[firstKey] || '面板';
                var secondLabel = PANEL_NAMES[secondKey] || '面板';
                resizer.setAttribute('aria-label',
                    '调整' + firstLabel + '与' + secondLabel + '的大小');
                resizer.title = '拖动调整' + firstLabel + '与' + secondLabel +
                    '的大小；双击恢复等分';

                var containerRect = container.getBoundingClientRect();
                var firstRect = firstPanel.getBoundingClientRect();
                var secondRect = secondPanel.getBoundingClientRect();
                if (dock === 'left' || dock === 'right') {
                    var top = Math.round(firstRect.bottom - containerRect.top);
                    var height = Math.max(6, Math.round(secondRect.top - firstRect.bottom));
                    resizer.style.left = '0';
                    resizer.style.right = '0';
                    resizer.style.top = top + 'px';
                    resizer.style.height = height + 'px';
                    resizer.style.width = 'auto';
                    resizer.style.bottom = 'auto';
                } else {
                    var left = Math.round(firstRect.right - containerRect.left);
                    var width = Math.max(6, Math.round(secondRect.left - firstRect.right));
                    resizer.style.top = '0';
                    resizer.style.bottom = '0';
                    resizer.style.left = left + 'px';
                    resizer.style.width = width + 'px';
                    resizer.style.height = 'auto';
                    resizer.style.right = 'auto';
                }
            }
        });
    }

    function startPanelSplit(event) {
        if (event.button !== 0) return;
        if (panelSplitDrag) return;
        var resizer = event.currentTarget;
        var dock = resizer.getAttribute('data-dock') || '';
        var beforeKey = resizer.getAttribute('data-before') || '';
        var found = findBoundaryPanels(dock, beforeKey);
        if (!found) return;
        var stacked = dock === 'left' || dock === 'right';
        var firstRect = found.first.getBoundingClientRect();
        var secondRect = found.second.getBoundingClientRect();
        var firstSize = stacked ? firstRect.height : firstRect.width;
        var secondSize = stacked ? secondRect.height : secondRect.width;
        var total = firstSize + secondSize;
        if (total <= 0) return;

        var drag = {
            pointerId: event.pointerId,
            stacked: stacked,
            startX: event.clientX,
            startY: event.clientY,
            firstSize: firstSize,
            secondSize: secondSize,
            first: found.first,
            second: found.second,
            firstGrow: getPanelGrow(found.first.getAttribute('data-panel')),
            secondGrow: getPanelGrow(found.second.getAttribute('data-panel')),
            resizer: resizer,
            active: true
        };
        panelSplitDrag = drag;
        resizer.classList.add('dragging');
        document.body.classList.add(stacked ? 'ssh-splitting-y' : 'ssh-splitting-x');
        try { resizer.setPointerCapture(event.pointerId); } catch (err) { /* ignore */ }
        event.preventDefault();

        function onMove(moveEvent) {
            if (!drag.active || moveEvent.pointerId !== drag.pointerId) return;
            var delta = stacked
                ? moveEvent.clientY - drag.startY
                : moveEvent.clientX - drag.startX;
            var totalSize = drag.firstSize + drag.secondSize;
            var minSize = panelSplitMin(totalSize);
            var maxFirst = Math.max(minSize, totalSize - minSize);
            var nextFirst = Math.min(Math.max(drag.firstSize + delta, minSize), maxFirst);
            if (totalSize < minSize * 2) nextFirst = totalSize / 2;
            var nextSecond = totalSize - nextFirst;
            var totalGrow = drag.firstGrow + drag.secondGrow;
            var ratio = totalSize > 0 ? nextFirst / totalSize : 0.5;
            var growFirst = Math.max(0.05, totalGrow * ratio);
            var growSecond = Math.max(0.05, totalGrow - growFirst);
            setPanelBoundaryGrow(drag.first, drag.second, growFirst, growSecond);
            layoutPanelSplitters();
            moveEvent.preventDefault();
        }

        function onEnd() {
            if (!drag.active) return;
            drag.active = false;
            panelSplitDrag = null;
            resizer.classList.remove('dragging');
            document.body.classList.remove('ssh-splitting-y', 'ssh-splitting-x');
            document.removeEventListener('pointermove', onMove);
            document.removeEventListener('pointerup', onEnd);
            document.removeEventListener('pointercancel', onEnd);
            window.removeEventListener('blur', onEnd);
            saveUi();
            layoutPanelSplitters();
        }

        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onEnd);
        document.addEventListener('pointercancel', onEnd);
        window.addEventListener('blur', onEnd);
    }

    function onPanelSplitKey(event) {
        var resizer = event.currentTarget;
        var dock = resizer.getAttribute('data-dock') || '';
        var beforeKey = resizer.getAttribute('data-before') || '';
        var stacked = dock === 'left' || dock === 'right';
        var step = event.shiftKey ? 48 : 16;
        var delta = 0;
        if (stacked) {
            if (event.key === 'ArrowUp') delta = -step;
            else if (event.key === 'ArrowDown') delta = step;
        } else {
            if (event.key === 'ArrowLeft') delta = -step;
            else if (event.key === 'ArrowRight') delta = step;
        }
        if (!delta) return;
        event.preventDefault();
        resizePanelBoundary(dock, beforeKey, delta, true);
    }

    function resetPanelSplit(event) {
        event.preventDefault();
        var resizer = event.currentTarget;
        var dock = resizer.getAttribute('data-dock') || '';
        var beforeKey = resizer.getAttribute('data-before') || '';
        var found = findBoundaryPanels(dock, beforeKey);
        if (!found) return;
        var totalGrow = getPanelGrow(found.first.getAttribute('data-panel')) +
            getPanelGrow(found.second.getAttribute('data-panel'));
        setPanelBoundaryGrow(found.first, found.second, totalGrow / 2, totalGrow / 2);
        layoutPanelSplitters();
        saveUi();
    }

    function updateActivityButtons() {
        Array.prototype.forEach.call(document.querySelectorAll('#ssh-layout .activity-btn[data-view]'), function (btn) {
            var key = btn.getAttribute('data-view');
            var active = isPanelVisible(key);
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });

        var filesBtn = $('btn-terminal-files');
        if (filesBtn) {
            var filesActive = isPanelVisible('files');
            filesBtn.classList.toggle('active', filesActive);
            filesBtn.setAttribute('aria-pressed', filesActive ? 'true' : 'false');
        }

        var cmdBtn = $('btn-toggle-commands');
        if (cmdBtn) {
            var cmdActive = isPanelVisible('commands');
            cmdBtn.classList.toggle('active', cmdActive);
            cmdBtn.setAttribute('aria-pressed', cmdActive ? 'true' : 'false');
        }
    }

    function updateSidebarCollapseButton() {
        var btn = $('btn-ssh-sidebar-collapse');
        if (!btn) return;
        var collapsed = !!ui.sidebarCollapsed;
        btn.title = (collapsed ? '展开侧栏' : '折叠全部侧栏') + '（Ctrl+B）';
        btn.setAttribute('aria-label', collapsed ? '展开侧栏' : '折叠全部侧栏');
        btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        btn.innerHTML = '<i class="fa-regular ' + (collapsed ? 'fa-angles-right' : 'fa-angles-left') + '"></i>';
    }

    function syncActivityRail() {
        var leftRail = $('ssh-activitybar');
        var rightRail = $('ssh-activitybar-right');
        var topRail = $('ssh-dock-rail-top');
        var bottomRail = $('ssh-dock-rail-bottom');
        if (!leftRail) return;

        var leftSpacer = leftRail.querySelector('.activity-spacer');
        var rightSpacer = rightRail ? rightRail.querySelector('.activity-spacer') : null;
        var rails = { left: leftRail, right: rightRail, top: topRail, bottom: bottomRail };
        var spacers = { left: leftSpacer, right: rightSpacer, top: null, bottom: null };
        var assigned = { left: false, right: false, top: false, bottom: false };
        var buttons = { left: [], right: [], top: [], bottom: [] };

        orderedPanelKeys().forEach(function (key) {
            var btn = document.querySelector('#ssh-layout .activity-btn[data-view="' + key + '"]');
            if (!btn) return;
            var panel = panelState(key);
            var dock = panel.dock;

            btn.setAttribute('data-dock', dock);
            btn.classList.toggle('floating', !!panel.floating);
            btn.hidden = false;
            buttons[dock].push(btn);
            assigned[dock] = true;
        });

        // 先迁移跨边的图标，再只移动顺序变化的节点，保留其余按钮的焦点。
        SIDEBAR_DOCKS.forEach(function (dock) {
            var rail = rails[dock];
            if (!rail) return;
            buttons[dock].forEach(function (btn) {
                if (btn.parentNode !== rail) rail.insertBefore(btn, spacers[dock]);
            });
        });
        SIDEBAR_DOCKS.forEach(function (dock) {
            syncChildOrder(rails[dock], buttons[dock], '.activity-btn[data-view]', spacers[dock]);
        });

        if (rightRail) rightRail.hidden = !assigned.right || !!ui.sidebarCollapsed;
        if (topRail) topRail.hidden = !assigned.top || !!ui.sidebarCollapsed;
        if (bottomRail) bottomRail.hidden = !assigned.bottom || !!ui.sidebarCollapsed;
    }

    function syncPanelLayout() {
        var containers = {
            left: dockElement('left'),
            right: dockElement('right'),
            top: dockElement('top'),
            bottom: dockElement('bottom')
        };

        orderedPanelKeys().forEach(function (key) {
            var panel = panelElement(key);
            var state = panelState(key);
            if (!panel || !state) return;
            var dock = SIDEBAR_DOCKS.indexOf(state.dock) >= 0 ? state.dock : 'left';
            state.dock = dock;
            var container = state.floating ? $('ssh-floating-layer') : containers[dock];
            if (container && panel.parentNode !== container) container.appendChild(panel);
            panel.setAttribute('data-panel', key);
            panel.setAttribute('data-dock', state.floating ? 'floating' : dock);
            panel.classList.toggle('ssh-floating-panel', !!state.floating);
            panel.style.flexGrow = String(state.grow > 0 ? state.grow : 1);
            if (state.floating) {
                panel.setAttribute('role', 'dialog');
                panel.setAttribute('aria-label', (PANEL_NAMES[key] || '工作台面板') + '浮动窗口');
                applyFloatingRect(key, state.floatRect);
                if (!panel.style.zIndex) raiseFloatingPanel(key);
            } else {
                panel.removeAttribute('role');
                panel.setAttribute('aria-label', PANEL_NAMES[key]);
                ['left', 'top', 'width', 'height', 'z-index'].forEach(function (name) {
                    panel.style.removeProperty(name);
                });
            }
            var head = panel.querySelector('.pane-head');
            if (head) head.title = '拖动可在侧栏排序或四边停靠；拖到非停靠区域变为浮动窗口';
            var visible = isPanelVisible(key);
            panel.hidden = !visible;
            panel.setAttribute('aria-hidden', visible ? 'false' : 'true');
        });

        SIDEBAR_DOCKS.forEach(function (dock) {
            var container = containers[dock];
            if (!container) return;
            var panels = ui.dockOrder[dock].filter(function (key) {
                return !panelState(key).floating;
            }).map(panelElement).filter(Boolean);
            syncChildOrder(container, panels, '[data-panel]');
            var visible = isDockVisible(dock);
            // 上下活动栏在停靠区内，只有浮窗图标时也需要保留图标条。
            var show = (dock === 'top' || dock === 'bottom')
                ? ui.dockOrder[dock].length > 0 && !ui.sidebarCollapsed
                : visible;
            container.hidden = !show;
            container.classList.toggle('dock-empty', show && !visible);
            container.setAttribute('data-dock', dock);
        });

        syncActivityRail();
        updateActivityButtons();
        updateSidebarCollapseButton();
        fitDockSizes(false);
        updatePanelDensity();

        if (files) {
            files.open = isPanelVisible('files');
            if (!files.open) hideFileContextMenu(files);
        }
        if (!isPanelVisible('local')) {
            hideLocalContextMenu();
            if (localFavoritesWindow.visible) closeLocalFavoritesWindow();
        }
    }

    function updatePanelDensity() {
        PANEL_KEYS.forEach(function (key) {
            var panel = panelElement(key);
            if (!panel) return;
            var compact = !panel.hidden && panel.clientHeight > 0 && panel.clientHeight < 340;
            panel.classList.toggle('panel-compact', compact);
        });
    }

    function setSidebarCollapsed(collapsed, options) {
        var opts = options || {};
        var next = !!collapsed;
        var changed = ui.sidebarCollapsed !== next;
        ui.sidebarCollapsed = next;

        if (!next && !PANEL_KEYS.some(function (key) {
            var panel = panelState(key);
            return !!(panel && panel.open && !panel.floating);
        })) {
            var firstKey = orderedPanelKeys().filter(function (key) {
                return !panelState(key).floating;
            })[0];
            var first = panelState(firstKey);
            if (first) first.open = true;
        }

        syncPanelLayout();
        if (!opts.skipSave && changed) saveUi();
        if (!next && files && panelState('files') && panelState('files').open) {
            syncFileBrowser(files, true);
        }
        if (!next && localState.root && panelState('local') && panelState('local').open) {
            syncLocalBrowser(true);
        }
    }

    function setPanelOpen(key, open, options) {
        var opts = options || {};
        var panel = panelState(key);
        if (!panel) return;
        var next = !!open;
        var changed = panel.open !== next || (next && !panel.floating && ui.sidebarCollapsed);
        panel.open = next;
        if (next && !panel.floating && ui.sidebarCollapsed) ui.sidebarCollapsed = false;
        syncPanelLayout();
        if (next) raiseFloatingPanel(key);
        if (next && key === 'files' && files) syncFileBrowser(files, true);
        if (next && key === 'local' && localState.root) syncLocalBrowser(true);
        if (!opts.skipSave && changed) saveUi();
    }

    function togglePanel(key) {
        var panel = panelState(key);
        if (!panel) return;
        if (ui.sidebarCollapsed && !panel.floating) {
            ui.sidebarCollapsed = false;
            panel.open = true;
            syncPanelLayout();
            raiseFloatingPanel(key);
            if (files && panelState('files') && panelState('files').open) syncFileBrowser(files, true);
            if (key === 'local' && localState.root) syncLocalBrowser(true);
            saveUi();
            return;
        }
        setPanelOpen(key, !panel.open);
    }

    function setSidebarView(nextView, options) {
        var opts = options || {};
        if (SIDEBAR_VIEWS.indexOf(nextView) < 0) nextView = 'servers';
        PANEL_KEYS.forEach(function (key) {
            var panel = panelState(key);
            if (panel) panel.open = key === nextView;
        });
        ui.sidebarCollapsed = false;
        syncPanelLayout();
        if (nextView === 'files' && files) syncFileBrowser(files, true);
        if (nextView === 'local' && localState.root) syncLocalBrowser(true);
        if (!opts.skipSave) saveUi();
    }

    function setPanelDock(key, dock, options) {
        var opts = options || {};
        var panel = panelState(key);
        if (!panel || SIDEBAR_DOCKS.indexOf(dock) < 0) return;
        var wasVisible = isPanelVisible(key);
        // dock 同时记录图标所在侧和恢复停靠的位置。移动已收起的浮窗图标时只更新位置与顺序。
        panel.dock = dock;
        if (!opts.moveIconOnly) {
            panel.floating = false;
            panel.open = true;
            ui.sidebarCollapsed = false;
        }
        ui.dockOrder = normalizeDockOrder(ui.dockOrder, ui.panels);
        if (opts.beforeKey !== undefined) {
            var order = ui.dockOrder[dock].filter(function (item) { return item !== key; });
            var index = order.indexOf(opts.beforeKey);
            order.splice(index >= 0 ? index : order.length, 0, key);
            ui.dockOrder[dock] = order;
        }
        syncPanelLayout();
        if (!wasVisible && isPanelVisible(key)) {
            if (key === 'files' && files) syncFileBrowser(files, true);
            if (key === 'local' && localState.root) syncLocalBrowser(true);
        }
        saveUi();
    }

    function setPanelFloating(key, rect, persist) {
        var panel = panelState(key);
        if (!panel) return;
        var wasVisible = isPanelVisible(key);
        panel.floating = true;
        panel.open = true;
        panel.floatRect = clampFloatingRect(key, rect || panel.floatRect);
        syncPanelLayout();
        raiseFloatingPanel(key);
        // 保留原文件浏览器与传输队列；浮动只改变摆放位置。
        if (key === 'files' && files && !wasVisible) syncFileBrowser(files);
        if (key === 'local' && localState.root && !wasVisible) syncLocalBrowser(true);
        if (persist) saveUi();
    }

    function initDockResizers() {
        Array.prototype.forEach.call(document.querySelectorAll('.ssh-dock .ssh-resizer'), function (resizer) {
            var dock = resizer.getAttribute('data-resize');
            if (SIDEBAR_DOCKS.indexOf(dock) < 0) return;
            var isWidth = dock === 'left' || dock === 'right';

            resizer.addEventListener('pointerdown', function (e) {
                if (e.button !== 0) return;
                sidebarDrag = {
                    pointerId: e.pointerId,
                    startX: e.clientX,
                    startY: e.clientY,
                    startSize: currentDockSize(dock),
                    vertical: isWidth,
                    dock: dock
                };
                resizer.classList.add('dragging');
                document.body.classList.add(isWidth ? 'ssh-resizing' : 'ssh-resizing-y');
                try { resizer.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
                e.preventDefault();
            });

            resizer.addEventListener('pointermove', function (e) {
                if (!sidebarDrag || e.pointerId !== sidebarDrag.pointerId) return;
                var delta = isWidth
                    ? (e.clientX - sidebarDrag.startX) * (dock === 'right' ? -1 : 1)
                    : (e.clientY - sidebarDrag.startY) * (dock === 'bottom' ? -1 : 1);
                setDockSize(dock, sidebarDrag.startSize + delta, false);
                e.preventDefault();
            });

            function endDockResize(e) {
                if (!sidebarDrag) return;
                if (e && e.pointerId != null && e.pointerId !== sidebarDrag.pointerId) return;
                sidebarDrag = null;
                resizer.classList.remove('dragging');
                document.body.classList.remove('ssh-resizing', 'ssh-resizing-y');
                saveUi();
            }

            resizer.addEventListener('pointerup', endDockResize);
            resizer.addEventListener('pointercancel', endDockResize);
            resizer.addEventListener('lostpointercapture', function () { endDockResize(); });

            resizer.addEventListener('dblclick', function () {
                setDockSize(dock, DOCK_DEFAULT_SIZE[dock], true);
            });

            resizer.addEventListener('keydown', function (e) {
                var step = e.shiftKey ? 32 : 8;
                var size = currentDockSize(dock);
                var next = null;

                if (isWidth) {
                    if (e.key === 'ArrowLeft') next = size + (dock === 'right' ? step : -step);
                    else if (e.key === 'ArrowRight') next = size + (dock === 'right' ? -step : step);
                } else {
                    if (e.key === 'ArrowUp') next = size + (dock === 'bottom' ? step : -step);
                    else if (e.key === 'ArrowDown') next = size + (dock === 'bottom' ? -step : step);
                }
                if (e.key === 'Home') next = DOCK_MIN_SIZE[dock];
                else if (e.key === 'End') next = DOCK_MAX_SIZE[dock];
                if (next === null) return;
                e.preventDefault();
                setDockSize(dock, next, true);
            });
        });

        window.addEventListener('resize', function () {
            fitDockSizes(false);
            updatePanelDensity();
        });

        if (typeof ResizeObserver === 'function') {
            var workspace = $('ssh-workspace');
            if (workspace) {
                layoutResizeObserver = new ResizeObserver(function () {
                    fitDockSizes(false);
                    updatePanelDensity();
                });
                layoutResizeObserver.observe(workspace);
            }
        }
    }

    // 标题栏和活动栏图标共用拖放：四边停靠 / 同侧排序 / 自由浮动。
    function initPanelDock() {
        var layout = $('ssh-layout');
        var preview = $('ssh-dock-preview');
        var label = $('ssh-dock-preview-label');
        if (!layout || !preview) return;

        var dockLabels = { left: '左侧', right: '右侧', top: '上方', bottom: '下方' };

        function hidePreview() {
            preview.classList.add('hidden');
            preview.classList.remove('dock-left', 'dock-right', 'dock-top', 'dock-bottom', 'dock-insert', 'dock-floating');
            preview.removeAttribute('data-dock');
            preview.style.cssText = '';
        }

        function containsPoint(rect, x, y) {
            return rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
        }

        function insertionTarget(dock, rect, nodes, vertical, x, y, fromRail) {
            var before = null;
            var position = vertical ? rect.top : rect.left;
            var cursor = vertical ? y : x;
            var candidates = nodes.filter(function (node) {
                var key = node.getAttribute(fromRail ? 'data-view' : 'data-panel');
                var state = panelState(key);
                return key !== dockDrag.panelKey && state && (fromRail || !state.floating) && !node.hidden;
            });
            candidates.some(function (node) {
                var box = node.getBoundingClientRect();
                var midpoint = vertical ? box.top + box.height / 2 : box.left + box.width / 2;
                if (cursor < midpoint) {
                    before = node.getAttribute(fromRail ? 'data-view' : 'data-panel');
                    position = vertical ? box.top : box.left;
                    return true;
                }
                position = vertical ? box.bottom : box.right;
                return false;
            });
            return {
                dock: dock,
                beforeKey: before,
                marker: candidates.length ? {
                    left: vertical ? rect.left : position - 2,
                    top: vertical ? position - 2 : rect.top,
                    width: vertical ? rect.width : 4,
                    height: vertical ? 4 : rect.height
                } : null
            };
        }

        function resolveDrop(x, y) {
            var rect = layout.getBoundingClientRect();
            if (!containsPoint(rect, x, y)) return null;
            // 先命中活动栏和实际侧栏，再考虑空边缘；支持同侧任意位置插入。
            var railIds = { left: 'ssh-activitybar', right: 'ssh-activitybar-right', top: 'ssh-dock-rail-top', bottom: 'ssh-dock-rail-bottom' };
            for (var i = 0; i < SIDEBAR_DOCKS.length; i++) {
                var dock = SIDEBAR_DOCKS[i];
                var rail = $(railIds[dock]);
                var railRect = rail && !rail.hidden ? rail.getBoundingClientRect() : null;
                if (railRect && containsPoint(railRect, x, y)) {
                    return insertionTarget(dock, railRect,
                        Array.prototype.slice.call(rail.querySelectorAll('.activity-btn[data-view]')),
                        railRect.height > railRect.width, x, y, true);
                }
                var container = dockElement(dock);
                var box = container && !container.hidden ? container.getBoundingClientRect() : null;
                if (box && containsPoint(box, x, y)) {
                    return insertionTarget(dock, box,
                        Array.prototype.slice.call(container.children).filter(function (node) { return node.hasAttribute('data-panel'); }),
                        dock === 'left' || dock === 'right', x, y, false);
                }
            }
            var edgeWidth = Math.min(100, rect.width * 0.14);
            var edgeHeight = Math.min(80, rect.height * 0.16);
            var edges = [
                { dock: 'left', value: (x - rect.left) / edgeWidth },
                { dock: 'right', value: (rect.right - x) / edgeWidth },
                { dock: 'top', value: (y - rect.top) / edgeHeight },
                { dock: 'bottom', value: (rect.bottom - y) / edgeHeight }
            ];
            edges.sort(function (a, b) { return a.value - b.value; });
            return edges[0].value <= 1 ? { dock: edges[0].dock, beforeKey: null } : null;
        }

        function floatingDropRect(x, y) {
            var bounds = floatingBounds();
            return clampFloatingRect(dockDrag.panelKey, {
                left: x - bounds.left - dockDrag.grabX,
                top: y - bounds.top - dockDrag.grabY,
                width: dockDrag.width,
                height: dockDrag.height
            });
        }

        function showPreview(target, x, y) {
            hidePreview();
            preview.classList.remove('hidden');
            var key = dockDrag.panelKey;
            if (target) {
                preview.setAttribute('data-dock', target.dock);
                preview.classList.add('dock-' + target.dock);
                if (target.marker) {
                    var layoutRect = layout.getBoundingClientRect();
                    preview.classList.add('dock-insert');
                    preview.style.left = (target.marker.left - layoutRect.left) + 'px';
                    preview.style.top = (target.marker.top - layoutRect.top) + 'px';
                    preview.style.width = target.marker.width + 'px';
                    preview.style.height = target.marker.height + 'px';
                }
                var action = dockDrag.moveIconOnly ? '移动图标到' : '停靠到';
                if (label) label.textContent = PANEL_NAMES[key] + ' · ' + (target.marker ? '插入此处' : action + dockLabels[target.dock]);
            } else {
                var rect = floatingDropRect(x, y);
                preview.classList.add('dock-floating');
                preview.style.left = rect.left + 'px';
                preview.style.top = rect.top + 'px';
                preview.style.width = rect.width + 'px';
                preview.style.height = rect.height + 'px';
                if (label) label.textContent = PANEL_NAMES[key] + ' · 浮动窗口';
            }
        }

        function startDrag(e, key, handle, fromActivity) {
            if (e.button !== 0 || dockDrag || sidebarDrag || PANEL_KEYS.indexOf(key) < 0) return;
            var state = panelState(key);
            var panel = panelElement(key);
            var box = panel.getBoundingClientRect();
            var size = state.floating && state.floatRect ? state.floatRect : FLOAT_DEFAULT_SIZE[key];
            var width = state.floating || fromActivity ? size.width : Math.max(320, Math.min(520, box.width));
            var height = state.floating || fromActivity ? size.height : Math.max(300, Math.min(580, box.height));
            dockDrag = {
                pointerId: e.pointerId,
                startX: e.clientX,
                startY: e.clientY,
                active: false,
                target: null,
                panelKey: key,
                moveIconOnly: fromActivity && state.floating && !state.open,
                handle: handle,
                width: width,
                height: height,
                grabX: fromActivity ? 36 : Math.min(width - 32, Math.max(16, e.clientX - box.left)),
                grabY: fromActivity ? 24 : Math.min(48, Math.max(12, e.clientY - box.top))
            };
            try { handle.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
            e.preventDefault();
        }

        layout.addEventListener('pointerdown', function (e) {
            var head = e.target && e.target.closest ? e.target.closest('.pane-head') : null;
            var panel = head && head.closest ? head.closest('[data-panel]') : null;
            if (!head || !panel || !layout.contains(head)) return;
            if (e.target.closest('button, input, select, textarea, a')) return;
            startDrag(e, panel.getAttribute('data-panel'), head, false);
        });

        document.addEventListener('pointermove', function (e) {
            if (!dockDrag || e.pointerId !== dockDrag.pointerId) return;
            var dx = e.clientX - dockDrag.startX;
            var dy = e.clientY - dockDrag.startY;
            if (!dockDrag.active && Math.sqrt(dx * dx + dy * dy) < 6) return;

            if (!dockDrag.active) {
                dockDrag.active = true;
                document.body.classList.add('ssh-docking');
            }

            dockDrag.target = resolveDrop(e.clientX, e.clientY);
            showPreview(dockDrag.target, e.clientX, e.clientY);
            e.preventDefault();
        });

        function endPanelDock(e, cancelled) {
            if (!dockDrag) return;
            if (e && e.pointerId != null && e.pointerId !== dockDrag.pointerId) return;
            var drag = dockDrag;
            var target = !cancelled && drag.active ? resolveDrop(e.clientX, e.clientY) : null;
            var floatRect = !cancelled && drag.active && !target ? floatingDropRect(e.clientX, e.clientY) : null;
            dockDrag = null;
            document.body.classList.remove('ssh-docking');
            hidePreview();
            try { drag.handle.releasePointerCapture(drag.pointerId); } catch (err) { /* ignore */ }
            if (drag.active) suppressActivityClickKey = drag.panelKey;
            if (cancelled || !drag.active) return;
            if (target) {
                setPanelDock(drag.panelKey, target.dock, {
                    beforeKey: target.beforeKey,
                    moveIconOnly: drag.moveIconOnly
                });
            } else {
                setPanelFloating(drag.panelKey, floatRect, true);
            }
        }

        document.addEventListener('pointerup', function (e) { endPanelDock(e, false); });
        document.addEventListener('pointercancel', function (e) { endPanelDock(e, true); });
        document.addEventListener('lostpointercapture', function (e) {
            if (dockDrag && e.target === dockDrag.handle) endPanelDock(e, true);
        });
        window.addEventListener('blur', function () { endPanelDock(null, true); });

        document.addEventListener('keydown', function (e) {
            if (!dockDrag || e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            endPanelDock(null, true);
        }, true);

        // 已收起面板也可通过图标拖出；图标的同侧顺序与面板顺序同步。
        Array.prototype.forEach.call(document.querySelectorAll('#ssh-layout .activity-btn[data-view]'), function (btn) {
            btn.addEventListener('pointerdown', function (e) {
                // 只拦截拖放产生的 click，下一次按下即可正常开关面板。
                suppressActivityClickKey = '';
                startDrag(e, btn.getAttribute('data-view'), btn, true);
            });
        });
    }

    function saveBridge() {
        var payload = {};
        payload[BRIDGE_KEY] = { url: bridge.url, token: bridge.token };
        storageSet(payload);
    }

    function seedData() {
        var stamp = Date.now().toString(36);
        var ops = 'cg_ops_' + stamp;
        var logs = 'cg_logs_' + stamp;
        var deploy = 'cg_deploy_' + stamp;

        return {
            groups: [
                { id: 'grp_prod_' + stamp, name: '生产环境' },
                { id: 'grp_stage_' + stamp, name: '预发布环境' }
            ],
            servers: [],
            commandGroups: [
                { id: ops, name: '系统巡检' },
                { id: logs, name: '日志排查' },
                { id: deploy, name: '部署发布' }
            ],
            commands: [
                { id: 'cmd_df_' + stamp, name: '磁盘占用', cmd: 'df -h', groupId: ops },
                { id: 'cmd_free_' + stamp, name: '内存使用', cmd: 'free -h', groupId: ops },
                { id: 'cmd_load_' + stamp, name: '系统负载', cmd: 'uptime', groupId: ops },
                { id: 'cmd_ps_' + stamp, name: '进程列表', cmd: 'ps aux', groupId: ops },
                { id: 'cmd_syslog_' + stamp, name: '系统日志', cmd: 'tail -n 30 /var/log/syslog', groupId: logs },
                { id: 'cmd_nginx_' + stamp, name: 'Nginx 状态', cmd: 'systemctl status nginx', groupId: logs },
                { id: 'cmd_docker_' + stamp, name: '容器列表', cmd: 'docker ps', groupId: deploy },
                { id: 'cmd_neofetch_' + stamp, name: '系统信息', cmd: 'neofetch', groupId: '' }
            ]
        };
    }

    function normalizeData(raw) {
        var data = (raw && typeof raw === 'object') ? raw : seedData();

        var groups = (Array.isArray(data.groups) ? data.groups : []).filter(function (g) {
            return g && typeof g.name === 'string' && g.name.trim();
        }).map(function (g) {
            return { id: String(g.id || uid('grp')), name: String(g.name).trim() };
        });

        var groupIds = {};
        groups.forEach(function (g) { groupIds[g.id] = true; });

        var servers = (Array.isArray(data.servers) ? data.servers : []).filter(function (s) {
            return s && String(s.host || '').trim();
        }).map(function (s) {
            var groupId = String(s.groupId || '');
            return {
                id: String(s.id || uid('srv')),
                name: String(s.name || s.host).trim(),
                groupId: groupIds[groupId] ? groupId : '',
                host: String(s.host).trim(),
                port: String(s.port || '22'),
                username: String(s.username || 'root'),
                password: String(s.password || ''),
                note: String(s.note || ''),
                os: String(s.os || ''),
                managedServerId: s.managedServerId == null ? '' : String(s.managedServerId)
            };
        });

        var commandGroups = (Array.isArray(data.commandGroups) ? data.commandGroups : []).filter(function (g) {
            return g && typeof g.name === 'string' && g.name.trim();
        }).map(function (g) {
            return { id: String(g.id || uid('cg')), name: String(g.name).trim() };
        });

        var commandGroupIds = {};
        commandGroups.forEach(function (g) { commandGroupIds[g.id] = true; });

        var commands = (Array.isArray(data.commands) ? data.commands : []).filter(function (c) {
            return c && String(c.cmd || '').trim();
        }).map(function (c) {
            var groupId = String(c.groupId || '');
            return {
                id: String(c.id || uid('cmd')),
                name: String(c.name || c.cmd).trim(),
                cmd: String(c.cmd),
                groupId: commandGroupIds[groupId] ? groupId : ''
            };
        });

        return { groups: groups, servers: servers, commandGroups: commandGroups, commands: commands };
    }

    // ======================================================================
    // Toast / 确认框
    // ======================================================================

    function toast(message, type) {
        var stack = $('glass-toast-stack');
        if (!stack) return;

        var el = document.createElement('div');
        el.className = 'glass-toast' + (type ? ' ' + type : '');
        var icon = type === 'error' ? 'fa-circle-exclamation'
            : type === 'success' ? 'fa-circle-check' : 'fa-circle-info';
        el.innerHTML = '<i class="fa-regular ' + icon + '"></i><span>' + esc(message) + '</span>';
        stack.appendChild(el);

        setTimeout(function () {
            el.classList.add('leaving');
            setTimeout(function () {
                if (el.parentNode) el.parentNode.removeChild(el);
            }, 220);
        }, 2600);
    }

    function confirmDialog(options) {
        if (typeof window.showConfirmDialog === 'function') {
            try {
                return Promise.resolve(window.showConfirmDialog(options)).catch(function () { return false; });
            } catch (e) { /* fall through */ }
        }
        return Promise.resolve(window.confirm(options && options.message ? options.message : '确定继续？'));
    }

    function legacyCopyText(text) {
        return new Promise(function (resolve, reject) {
            var area = document.createElement('textarea');
            area.value = text;
            area.setAttribute('readonly', '');
            area.style.position = 'fixed';
            area.style.left = '-9999px';
            area.style.top = '0';
            document.body.appendChild(area);
            area.select();
            area.setSelectionRange(0, area.value.length);
            var ok = false;
            try { ok = document.execCommand('copy'); } catch (e) { /* ignore */ }
            if (area.parentNode) area.parentNode.removeChild(area);
            if (ok) resolve();
            else reject(new Error('复制命令不可用'));
        });
    }

    function copyText(text) {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            try {
                return navigator.clipboard.writeText(text).catch(function () {
                    return legacyCopyText(text);
                });
            } catch (e) {
                return legacyCopyText(text);
            }
        }
        return legacyCopyText(text);
    }

    // ======================================================================
    // 模态框
    // ======================================================================

    function openModal(id) {
        var modal = $(id);
        if (!modal) return;
        modal.classList.remove('hidden');
        void modal.offsetWidth;
        modal.classList.add('visible');
    }

    function closeModal(id) {
        var modal = $(id);
        if (!modal) return;
        modal.classList.remove('visible');
        setTimeout(function () {
            if (!modal.classList.contains('visible')) modal.classList.add('hidden');
        }, 200);
    }

    function bindModalDismiss(id) {
        var modal = $(id);
        if (!modal) return;
        modal.addEventListener('mousedown', function (e) {
            if (e.target === modal || e.target.classList.contains('modal-overlay')) {
                closeModal(id);
            }
        });
        Array.prototype.forEach.call(modal.querySelectorAll('[data-close]'), function (btn) {
            btn.addEventListener('click', function () { closeModal(id); });
        });
    }

    function openPrompt(options) {
        $('glass-prompt-title').textContent = options.title || '输入';
        $('glass-prompt-label').textContent = options.label || '名称';
        var input = $('glass-prompt-input');
        input.value = options.value || '';
        input.placeholder = options.placeholder || '';
        var hint = $('glass-prompt-hint');
        if (options.hint) {
            hint.textContent = options.hint;
            hint.classList.remove('hidden');
        } else {
            hint.textContent = '';
            hint.classList.add('hidden');
        }
        promptCallback = options.onConfirm || null;
        promptValidator = options.validator || null;
        openModal('glass-prompt-modal');
        setTimeout(function () {
            input.focus();
            input.select();
        }, 60);
    }

    function submitPrompt() {
        var value = $('glass-prompt-input').value.trim();
        if (!value) {
            toast('名称不能为空', 'error');
            return;
        }
        if (promptValidator && promptValidator(value) === false) return;
        var callback = promptCallback;
        promptCallback = null;
        promptValidator = null;
        closeModal('glass-prompt-modal');
        if (callback) callback(value);
    }

    // ======================================================================
    // 服务器渲染
    // ======================================================================

    function getActiveSession() {
        for (var i = 0; i < sessions.length; i++) {
            if (sessions[i].id === activeSessionId) return sessions[i];
        }
        return null;
    }

    function getServer(id) {
        for (var i = 0; i < state.servers.length; i++) {
            if (state.servers[i].id === id) return state.servers[i];
        }
        return null;
    }

    function getCommand(id) {
        for (var i = 0; i < state.commands.length; i++) {
            if (state.commands[i].id === id) return state.commands[i];
        }
        return null;
    }

    function osIcon(os) {
        var map = {
            Windows: 'fa-brands fa-windows',
            Ubuntu: 'fa-brands fa-ubuntu',
            Debian: 'fa-brands fa-debian',
            CentOS: 'fa-brands fa-centos'
        };
        return '<i class="' + (map[os] || 'fa-regular fa-server') + '"></i>';
    }

    function serverMatches(srv, query) {
        return [srv.name, srv.host, srv.username, srv.note, srv.port]
            .join(' ')
            .toLowerCase()
            .indexOf(query) >= 0;
    }

    function renderServers() {
        var list = els.serverList;
        if (!list) return;

        var scrollTop = list.scrollTop;
        var query = (ui.search || '').trim().toLowerCase();
        list.innerHTML = '';

        if (els.serverCount) els.serverCount.textContent = String(state.servers.length);
        if (els.serverBadge) {
            els.serverBadge.textContent = String(state.servers.length);
            els.serverBadge.classList.toggle('hidden', !state.servers.length);
        }

        if (!state.servers.length) {
            list.appendChild(buildServerListEmpty());
            return;
        }

        var groups = state.groups.slice();
        groups.push({ id: '', name: '未分组', fallback: true });

        var matched = 0;

        groups.forEach(function (group) {
            var items = state.servers.filter(function (srv) {
                return (srv.groupId || '') === group.id;
            });

            if (query) items = items.filter(function (srv) { return serverMatches(srv, query); });

            if (group.fallback && !items.length && !query) return;
            if (query && !items.length) return;

            matched += items.length;
            list.appendChild(buildServerGroup(group, items, !!query));
        });

        if (query && matched === 0) {
            var empty = document.createElement('div');
            empty.className = 'list-empty';
            empty.innerHTML = '<i class="fa-regular fa-magnifying-glass"></i>' +
                '<span>没有匹配「' + esc(ui.search) + '」的服务器</span>';
            list.appendChild(empty);
        }

        list.scrollTop = scrollTop;
    }

    function buildServerListEmpty() {
        var wrap = document.createElement('div');
        wrap.className = 'list-empty';
        wrap.innerHTML = '<i class="fa-regular fa-hard-drive"></i>' +
            '<span>还没有服务器<br>添加一台，填入账号密码即可开始</span>';

        var add = document.createElement('button');
        add.type = 'button';
        add.className = 'glass-btn primary';
        add.innerHTML = '<i class="fa-regular fa-plus"></i> 添加服务器';
        add.addEventListener('click', function () { openServerModal(null, null); });

        wrap.appendChild(add);
        return wrap;
    }

    function buildServerGroup(group, items, searching) {
        var collapsed = !!ui.collapsed[group.id] && !searching;
        var wrap = document.createElement('div');
        wrap.className = 'srv-group' + (collapsed ? ' collapsed' : '');
        var head = document.createElement('div');
        head.className = 'srv-group-head';
        head.innerHTML =
            '<button type="button" class="srv-group-toggle" title="展开 / 收起"><i class="fa-regular fa-chevron-down"></i></button>' +
            '<i class="fa-regular ' + (collapsed ? 'fa-folder' : 'fa-folder-open') + ' srv-group-folder"></i>' +
            '<span class="srv-group-name" title="' + esc(group.name) + '">' + esc(group.name) + '</span>' +
            '<span class="srv-group-count">' + items.length + '</span>' +
            '<div class="srv-group-actions">' +
            '<button type="button" class="icon-ghost" data-act="add" title="在此分组添加服务器"><i class="fa-regular fa-plus"></i></button>' +
            (group.fallback ? '' :
                '<button type="button" class="icon-ghost" data-act="rename" title="重命名分组"><i class="fa-regular fa-pen"></i></button>' +
                '<button type="button" class="icon-ghost danger" data-act="delete" title="删除分组"><i class="fa-regular fa-trash-can"></i></button>') +
            '</div>';

        head.addEventListener('click', function (e) {
            var action = e.target.closest('[data-act]');
            if (action) {
                e.stopPropagation();
                var act = action.dataset.act;
                if (act === 'add') {
                    openServerModal(null, group.id);
                } else if (act === 'rename') {
                    openPrompt({
                        title: '重命名分组',
                        label: '分组名称',
                        value: group.name,
                        validator: function (value) {
                            var dup = state.groups.some(function (g) {
                                return g.id !== group.id && g.name === value;
                            });
                            if (dup) {
                                toast('已存在同名分组', 'error');
                                return false;
                            }
                            return true;
                        },
                        onConfirm: function (value) {
                            group.name = value;
                            saveState(true);
                            renderServers();
                            renderGroupSelects();
                        }
                    });
                } else if (act === 'delete') {
                    deleteGroup(group);
                }
                return;
            }

            ui.collapsed[group.id] = !ui.collapsed[group.id];
            saveUi();
            renderServers();
        });

        wrap.appendChild(head);

        if (items.length) {
            var body = document.createElement('div');
            body.className = 'srv-group-body';
            items.forEach(function (srv) { body.appendChild(buildServerItem(srv)); });
            wrap.appendChild(body);
        } else if (!searching) {
            var empty = document.createElement('div');
            empty.className = 'srv-empty';
            empty.innerHTML = '<i class="fa-regular fa-plus"></i> 添加服务器到这个分组';
            empty.addEventListener('click', function () { openServerModal(null, group.id); });
            wrap.appendChild(empty);
        }

        return wrap;
    }

    function buildServerItem(srv) {
        var active = getActiveSession();
        var isActive = !!(active && active.serverId === srv.id);
        var online = sessions.some(function (s) {
            return s.serverId === srv.id && s.status === 'connected';
        });

        var item = document.createElement('div');
        item.className = 'srv-item' + (isActive ? ' active' : '');
        item.tabIndex = 0;
        item.setAttribute('role', 'button');
        item.setAttribute('aria-label', '连接 ' + srv.name);
        item.dataset.id = srv.id;
        item.title = srv.note ? (srv.name + '\n' + srv.note) : srv.name;

        item.innerHTML =
            '<span class="srv-status' + (online ? ' online' : '') + '"></span>' +
            '<div class="srv-info">' +
            '<div class="srv-name">' + esc(srv.name) + '</div>' +
            '<div class="srv-sub">' + esc(srv.username || 'root') + '@' + esc(srv.host) + ':' + esc(srv.port || '22') + '</div>' +
            '</div>' +
            '<span class="srv-os" title="' + esc(srv.os || '') + '">' + osIcon(srv.os) + '</span>' +
            '<div class="srv-actions">' +
            '<button type="button" class="icon-ghost" data-act="connect" title="连接"><i class="fa-solid fa-play"></i></button>' +
            '<button type="button" class="icon-ghost" data-act="edit" title="编辑"><i class="fa-regular fa-pen"></i></button>' +
            '<button type="button" class="icon-ghost danger" data-act="delete" title="删除"><i class="fa-regular fa-trash-can"></i></button>' +
            '</div>';

        item.addEventListener('click', function (e) {
            var action = e.target.closest('[data-act]');
            if (action) {
                e.stopPropagation();
                var act = action.dataset.act;
                if (act === 'connect') requestConnect(srv);
                else if (act === 'edit') openServerModal(srv, null);
                else if (act === 'delete') deleteServer(srv);
                return;
            }
            requestConnect(srv);
        });

        item.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                requestConnect(srv);
            }
        });

        return item;
    }

    function renderCommands() {
        var list = els.commandList;
        if (!list) return;

        if (dragState) clearCommandDrag();

        var listScrollTop = list.scrollTop;
        list.innerHTML = '';
        if (els.commandCount) els.commandCount.textContent = String(state.commands.length);

        var query = commandSearch.trim().toLowerCase();
        var searching = !!query;

        if (!state.commands.length) {
            var empty = document.createElement('div');
            empty.className = 'cmd-empty';
            empty.innerHTML = '还没有常用命令<br>点击右上角 + 添加，或从 Xshell 导入';
            list.appendChild(empty);
            list.scrollTop = listScrollTop;
            return;
        }

        var groups = state.commandGroups.slice();
        groups.push({ id: '', name: '未分组', fallback: true });
        var matched = 0;

        groups.forEach(function (group) {
            var allItems = state.commands.filter(function (cmd) {
                return (cmd.groupId || '') === group.id;
            });
            var groupMatch = searching && String(group.name || '').toLowerCase().indexOf(query) >= 0;
            var items = allItems;

            if (searching && !groupMatch) {
                items = allItems.filter(function (cmd) {
                    return String(cmd.name || '').toLowerCase().indexOf(query) >= 0 ||
                        String(cmd.cmd || '').toLowerCase().indexOf(query) >= 0;
                });
            }

            if (group.fallback && !allItems.length) return;
            if (searching && !items.length) return;

            matched += items.length;
            list.appendChild(buildCommandGroup(group, items, searching));
        });

        if (searching && !matched) {
            var noMatch = document.createElement('div');
            noMatch.className = 'cmd-empty';
            noMatch.innerHTML = '没有匹配「' + esc(commandSearch.trim()) + '」的命令';
            list.appendChild(noMatch);
        }
        list.scrollTop = listScrollTop;
    }

    function buildCommandGroup(group, items, searching) {
        var collapsed = !searching && ui.cmdCollapsed[group.id] !== false;
        var wrap = document.createElement('div');
        wrap.className = 'cmd-group' + (collapsed ? ' collapsed' : '');

        var head = document.createElement('div');
        head.className = 'cmd-group-head';
        head.innerHTML =
            '<button type="button" class="srv-group-toggle cmd-group-toggle" title="展开 / 收起" aria-expanded="' + (!collapsed) + '"><i class="fa-regular fa-chevron-down"></i></button>' +
            '<i class="fa-regular ' + (collapsed ? 'fa-folder' : 'fa-folder-open') + ' srv-group-folder"></i>' +
            '<span class="cmd-group-name" title="' + esc(group.name) + '">' + esc(group.name) + '</span>' +
            '<span class="srv-group-count">' + items.length + '</span>' +
            '<div class="cmd-group-actions">' +
            '<button type="button" class="icon-ghost" data-act="add" title="在此分组添加命令"><i class="fa-regular fa-plus"></i></button>' +
            (group.fallback ? '' :
                '<button type="button" class="icon-ghost" data-act="rename" title="重命名分组"><i class="fa-regular fa-pen"></i></button>' +
                '<button type="button" class="icon-ghost danger" data-act="delete" title="删除分组"><i class="fa-regular fa-trash-can"></i></button>') +
            '</div>';

        head.addEventListener('click', function (e) {
            var action = e.target.closest('[data-act]');
            if (!action) {
                if (searching) return;
                ui.cmdCollapsed[group.id] = !collapsed;
                saveUi();
                renderCommands();
                return;
            }
            e.stopPropagation();
            var act = action.dataset.act;
            if (act === 'add') {
                openCommandModal(null, group.id);
            } else if (act === 'rename') {
                openPrompt({
                    title: '重命名命令分组',
                    label: '分组名称',
                    value: group.name,
                    validator: function (value) {
                        var dup = state.commandGroups.some(function (g) {
                            return g.id !== group.id && g.name === value;
                        });
                        if (dup) {
                            toast('已存在同名分组', 'error');
                            return false;
                        }
                        return true;
                    },
                    onConfirm: function (value) {
                        group.name = value;
                        saveState(true);
                        renderCommands();
                        renderGroupSelects();
                    }
                });
            } else if (act === 'delete') {
                deleteCommandGroup(group);
            }
        });

        wrap.appendChild(head);

        var body = document.createElement('div');
        body.className = 'cmd-group-body';
        body.dataset.groupId = group.id || '';
        wrap.dataset.groupId = group.id || '';

        if (!items.length) {
            var hint = document.createElement('div');
            hint.className = 'cmd-empty';
            hint.textContent = searching ? '该分组没有匹配的命令' : '该分组暂无命令';
            body.appendChild(hint);
        } else {
            items.forEach(function (cmd) { body.appendChild(buildCommandItem(cmd, searching)); });
        }

        wrap.appendChild(body);
        return wrap;
    }

    function buildCommandItem(cmd, searching) {
        var item = document.createElement('div');
        item.className = 'cmd-item' + (searching ? ' cmd-no-drag' : '');
        item.tabIndex = 0;
        item.draggable = !searching;
        item.setAttribute('role', 'button');
        item.setAttribute('aria-label', '执行命令 ' + cmd.name);
        item.dataset.id = cmd.id;
        item.title = cmd.name + '\n' + cmd.cmd;

        var firstLine = String(cmd.cmd).split(/\r?\n/)[0];
        item.innerHTML =
            (searching ? '' : '<span class="cmd-drag-handle" title="拖动排序" aria-hidden="true"><i class="fa-regular fa-grip-dots-vertical"></i></span>') +
            '<div class="cmd-name">' + esc(cmd.name) + '</div>' +
            '<div class="cmd-text">' + esc(firstLine) + '</div>' +
            '<div class="cmd-actions">' +
            '<button type="button" class="icon-ghost" data-act="edit" title="编辑"><i class="fa-regular fa-pen"></i></button>' +
            '<button type="button" class="icon-ghost danger" data-act="delete" title="删除"><i class="fa-regular fa-trash-can"></i></button>' +
            '</div>';

        item.addEventListener('click', function (e) {
            if (e.target.closest('.cmd-drag-handle')) {
                e.stopPropagation();
                return;
            }
            var action = e.target.closest('[data-act]');
            if (action) {
                e.stopPropagation();
                var act = action.dataset.act;
                if (act === 'edit') openCommandModal(cmd, null);
                else if (act === 'delete') deleteCommand(cmd);
                return;
            }
            if (Date.now() < suppressCommandClickUntil) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            sendCommandText(cmd.cmd, e.shiftKey);
        });

        item.addEventListener('dragstart', function (e) {
            if (searching) {
                e.preventDefault();
                return;
            }
            beginCommandDrag(e, item, cmd);
        });
        item.addEventListener('dragend', endCommandDrag);

        item.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                sendCommandText(cmd.cmd, e.shiftKey);
            }
        });

        return item;
    }

    // ======================================================================
    // 常用命令拖放排序
    // ======================================================================

    function beginCommandDrag(e, item, cmd) {
        if (commandSearch.trim() || !e.dataTransfer) return;
        if (e.target && e.target.closest && e.target.closest('button')) {
            e.preventDefault();
            return;
        }

        var body = item.parentNode;
        if (!body || !body.classList.contains('cmd-group-body')) return;

        var height = Math.max(32, Math.round(item.getBoundingClientRect().height));
        var placeholder = document.createElement('div');
        placeholder.className = 'cmd-drop-placeholder';
        placeholder.style.height = height + 'px';
        placeholder.innerHTML =
            '<i class="fa-regular fa-grip-dots-vertical" aria-hidden="true"></i><span>放到这里</span>';
        body.insertBefore(placeholder, item);

        var next = item.nextElementSibling;
        dragState = {
            cmd: cmd,
            item: item,
            placeholder: placeholder,
            dropBody: body,
            targetGroupId: cmd.groupId || '',
            beforeId: next && next.classList.contains('cmd-item') ? next.dataset.id : null,
            dropped: false
        };

        item.classList.add('cmd-drag-source');
        item.setAttribute('aria-grabbed', 'true');
        e.dataTransfer.effectAllowed = 'move';
        try {
            e.dataTransfer.setData('text/plain', cmd.id);
        } catch (err) { /* ignore */ }
        if (els.commandList) els.commandList.classList.add('cmd-drag-active');

        // 让浏览器先截取拖拽缩略图，再把原节点从布局中移走，避免出现两个卡片。
        setTimeout(function () {
            if (dragState && dragState.item === item) item.classList.add('dragging');
        }, 0);
        suppressCommandClickUntil = Date.now() + 300;
    }

    function endCommandDrag() {
        if (!dragState) return;
        var dropped = dragState.dropped;
        clearCommandDrag();
        if (!dropped) renderCommands();
        suppressCommandClickUntil = Date.now() + 250;
    }

    function clearCommandDrag() {
        var current = dragState;
        if (!current) return;
        dragState = null;

        if (current.placeholder && current.placeholder.parentNode) {
            current.placeholder.parentNode.removeChild(current.placeholder);
        }
        if (current.item) {
            current.item.classList.remove('dragging', 'cmd-drag-source');
            current.item.removeAttribute('aria-grabbed');
        }
        if (els.commandList) {
            els.commandList.classList.remove('cmd-drag-active');
            var activeBodies = els.commandList.querySelectorAll('.cmd-group-body.drop-active');
            Array.prototype.forEach.call(activeBodies, function (body) {
                body.classList.remove('drop-active');
            });
        }
    }

    function onCommandDragOver(e) {
        if (!dragState) return;
        var target = e.target;
        if (!target || !target.closest) return;

        var body = target.closest('.cmd-group-body');
        var headerDrop = false;
        if (!body) {
            var head = target.closest('.cmd-group-head');
            if (!head) return;
            var group = head.closest('.cmd-group');
            body = group ? group.querySelector('.cmd-group-body') : null;
            if (!body) return;
            expandCommandGroupForDrag(group);
            headerDrop = true;
        }

        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        autoScrollCommandList(e.clientY);

        if (headerDrop) {
            setCommandDropTarget(body, null);
        } else {
            setCommandDropTarget(body, commandInsertionPoint(body, e.clientY));
        }
    }

    function onCommandDrop(e) {
        if (!dragState) return;
        var target = e.target;
        if (!target || !target.closest) return;

        var body = target.closest('.cmd-group-body');
        var headerDrop = false;
        if (!body) {
            var head = target.closest('.cmd-group-head');
            if (!head) return;
            var group = head.closest('.cmd-group');
            body = group ? group.querySelector('.cmd-group-body') : null;
            headerDrop = true;
        }
        if (!body) return;

        e.preventDefault();
        var groupId = body.dataset.groupId || '';
        var beforeId = headerDrop ? null : dragState.beforeId;
        var moved = moveCommandInState(dragState.cmd, groupId, beforeId);

        // 拖放后展开目标分组，确保用户能看到刚移动的命令。
        ui.cmdCollapsed[groupId] = false;
        saveUi();

        if (!moved) {
            endCommandDrag();
            return;
        }

        dragState.dropped = true;
        clearCommandDrag();
        saveState(true);
        renderCommands();
        suppressCommandClickUntil = Date.now() + 300;
    }

    function onCommandDragLeave(e) {
        if (!dragState || !els.commandList) return;
        var related = e.relatedTarget;
        if (related && related.nodeType && els.commandList.contains(related)) return;
        var activeBodies = els.commandList.querySelectorAll('.cmd-group-body.drop-active');
        Array.prototype.forEach.call(activeBodies, function (body) {
            body.classList.remove('drop-active');
        });
    }

    function expandCommandGroupForDrag(group) {
        if (!group || !group.classList.contains('collapsed')) return;
        group.classList.remove('collapsed');
        var toggle = group.querySelector('.cmd-group-toggle');
        if (toggle) toggle.setAttribute('aria-expanded', 'true');
        var folder = group.querySelector('.srv-group-folder');
        if (folder) {
            folder.classList.remove('fa-folder');
            folder.classList.add('fa-folder-open');
        }
    }

    function commandInsertionPoint(body, clientY) {
        var items = body.querySelectorAll('.cmd-item');
        for (var i = 0; i < items.length; i++) {
            var item = items[i];
            if (item.classList.contains('dragging') || item.classList.contains('cmd-drag-source')) continue;
            var rect = item.getBoundingClientRect();
            if (clientY < rect.top + rect.height / 2) return item;
        }
        return null;
    }

    function setCommandDropTarget(body, before) {
        if (!dragState || !dragState.placeholder) return;
        var placeholder = dragState.placeholder;
        var changed = placeholder.parentNode !== body || placeholder.nextElementSibling !== before;
        var snapshot = changed ? collectCommandLayout() : null;

        if (changed) {
            if (before) body.insertBefore(placeholder, before);
            else body.appendChild(placeholder);
        }

        dragState.dropBody = body;
        dragState.targetGroupId = body.dataset.groupId || '';
        dragState.beforeId = before ? before.dataset.id : null;

        if (els.commandList) {
            var activeBodies = els.commandList.querySelectorAll('.cmd-group-body.drop-active');
            Array.prototype.forEach.call(activeBodies, function (activeBody) {
                if (activeBody !== body) activeBody.classList.remove('drop-active');
            });
        }
        body.classList.add('drop-active');

        if (changed) animateCommandLayout(snapshot);
    }

    function collectCommandLayout() {
        if (!els.commandList) return [];
        var nodes = els.commandList.querySelectorAll('.cmd-item:not(.dragging):not(.cmd-drag-source), .cmd-drop-placeholder');
        var layout = [];
        Array.prototype.forEach.call(nodes, function (node) {
            // offsetTop 不受 FLIP 动画的 transform 影响，连续拖动时不会累加偏差。
            if (node.offsetParent === null) return;
            layout.push({ node: node, top: node.offsetTop });
        });
        return layout;
    }

    function animateCommandLayout(layout) {
        if (!layout || !layout.length) return;
        layout.forEach(function (entry) {
            var node = entry.node;
            if (!node || !node.parentNode || typeof node.animate !== 'function') return;
            var nextTop = node.offsetTop;
            var delta = entry.top - nextTop;
            if (!delta) return;
            try {
                node.animate(
                    [
                        { transform: 'translateY(' + delta + 'px)' },
                        { transform: 'translateY(0)' }
                    ],
                    { duration: 170, easing: 'cubic-bezier(.2, .8, .2, 1)' }
                );
            } catch (err) { /* ignore */ }
        });
    }

    function autoScrollCommandList(clientY) {
        var list = els.commandList;
        if (!list) return;
        var rect = list.getBoundingClientRect();
        var edge = 30;
        if (clientY < rect.top + edge) list.scrollTop -= 9;
        else if (clientY > rect.bottom - edge) list.scrollTop += 9;
    }

    function moveCommandInState(command, groupId, beforeId) {
        var index = state.commands.indexOf(command);
        if (index < 0) return false;
        state.commands.splice(index, 1);
        command.groupId = groupId || '';

        var insertAt = state.commands.length;
        if (beforeId) {
            for (var i = 0; i < state.commands.length; i++) {
                if (state.commands[i].id === beforeId) {
                    insertAt = i;
                    break;
                }
            }
        }
        state.commands.splice(insertAt, 0, command);
        return true;
    }

    function renderGroupSelects() {
        var srvSelect = $('ssh-srv-group');
        if (srvSelect) {
            var current = srvSelect.value;
            srvSelect.innerHTML = '<option value="">未分组</option>' +
                state.groups.map(function (g) {
                    return '<option value="' + esc(g.id) + '">' + esc(g.name) + '</option>';
                }).join('');
            if (current && srvSelect.querySelector('option[value="' + current.replace(/"/g, '\\"') + '"]')) {
                srvSelect.value = current;
            }
        }

        var cmdSelect = $('ssh-cmd-group');
        if (cmdSelect) {
            var currentCmd = cmdSelect.value;
            cmdSelect.innerHTML = '<option value="">未分组</option>' +
                state.commandGroups.map(function (g) {
                    return '<option value="' + esc(g.id) + '">' + esc(g.name) + '</option>';
                }).join('');
            if (currentCmd && cmdSelect.querySelector('option[value="' + currentCmd.replace(/"/g, '\\"') + '"]')) {
                cmdSelect.value = currentCmd;
            }
        }
    }

    // ======================================================================
    // 服务器 CRUD
    // ======================================================================

    function openServerModal(server, presetGroupId) {
        editingServerId = server ? server.id : null;
        $('ssh-server-modal-title').textContent = server ? '编辑服务器' : '添加服务器';
        $('ssh-srv-name').value = server ? server.name : '';
        $('ssh-srv-host').value = server ? server.host : '';
        $('ssh-srv-port').value = server ? (server.port || '22') : '22';
        $('ssh-srv-user').value = server ? (server.username || '') : 'root';
        $('ssh-srv-pass').value = server ? (server.password || '') : '';
        $('ssh-srv-pass').type = 'password';
        $('btn-ssh-srv-eye').innerHTML = '<i class="fa-regular fa-eye"></i>';
        $('ssh-srv-note').value = server ? (server.note || '') : '';

        renderGroupSelects();
        var groupValue = server ? server.groupId : (presetGroupId || '');
        $('ssh-srv-group').value = groupValue || '';

        openModal('ssh-server-modal');
        setTimeout(function () { $('ssh-srv-name').focus(); }, 60);
    }

    function saveServer() {
        var name = $('ssh-srv-name').value.trim();
        var host = $('ssh-srv-host').value.trim();
        var port = parseInt($('ssh-srv-port').value, 10);
        var username = $('ssh-srv-user').value.trim() || 'root';
        var password = $('ssh-srv-pass').value;
        var groupId = $('ssh-srv-group').value || '';
        var note = $('ssh-srv-note').value.trim();

        if (!host) {
            toast('请填写主机地址或 IP', 'error');
            $('ssh-srv-host').focus();
            return;
        }
        if (!port || port < 1 || port > 65535) {
            toast('端口需在 1 - 65535 之间', 'error');
            $('ssh-srv-port').focus();
            return;
        }

        var payload = {
            name: name || host,
            host: host,
            port: String(port),
            username: username,
            password: password,
            groupId: groupId,
            note: note
        };

        if (editingServerId) {
            var server = getServer(editingServerId);
            if (!server) return;
            Object.assign(server, payload);
            toast('服务器已更新', 'success');
        } else {
            payload.id = uid('srv');
            payload.os = '';
            state.servers.push(payload);
            toast('服务器已添加', 'success');
        }

        saveState(true);
        renderServers();
        closeModal('ssh-server-modal');
        editingServerId = null;
    }

    function deleteServer(server) {
        confirmDialog({
            message: '删除服务器「' + server.name + '」？相关终端会话会被关闭。',
            type: 'danger'
        }).then(function (ok) {
            if (!ok) return;
            state.servers = state.servers.filter(function (s) { return s.id !== server.id; });
            sessions.filter(function (s) { return s.serverId === server.id; })
                .slice()
                .forEach(function (s) { closeSession(s.id, true); });
            saveState(true);
            renderServers();
            toast('已删除服务器', 'success');
        });
    }

    function deleteGroup(group) {
        var count = state.servers.filter(function (s) { return s.groupId === group.id; }).length;
        confirmDialog({
            message: '删除分组「' + group.name + '」？' + (count ? '组内 ' + count + ' 台服务器会移到「未分组」。' : ''),
            type: 'danger'
        }).then(function (ok) {
            if (!ok) return;
            state.groups = state.groups.filter(function (g) { return g.id !== group.id; });
            state.servers.forEach(function (s) {
                if (s.groupId === group.id) s.groupId = '';
            });
            delete ui.collapsed[group.id];
            saveState(true);
            saveUi();
            renderServers();
            renderGroupSelects();
            toast('分组已删除', 'success');
        });
    }

    function addServerGroup() {
        openPrompt({
            title: '新建服务器分组',
            label: '分组名称',
            placeholder: '例如：生产环境 / 客户 A',
            validator: function (value) {
                var dup = state.groups.some(function (g) { return g.name === value; });
                if (dup) {
                    toast('已存在同名分组', 'error');
                    return false;
                }
                return true;
            },
            onConfirm: function (value) {
                state.groups.push({ id: uid('grp'), name: value });
                saveState(true);
                renderServers();
                renderGroupSelects();
                toast('分组已创建', 'success');
            }
        });
    }

    // ======================================================================
    // 常用命令 CRUD
    // ======================================================================

    function openCommandModal(command, presetGroupId) {
        editingCommandId = command ? command.id : null;
        $('ssh-cmd-modal-title').textContent = command ? '编辑常用命令' : '添加常用命令';
        $('ssh-cmd-name').value = command ? command.name : '';
        $('ssh-cmd-text').value = command ? command.cmd : '';

        renderGroupSelects();
        $('ssh-cmd-group').value = (command ? command.groupId : presetGroupId) || '';

        openModal('ssh-cmd-modal');
        setTimeout(function () { $('ssh-cmd-name').focus(); }, 60);
    }

    function saveCommand() {
        var name = $('ssh-cmd-name').value.trim();
        var cmd = $('ssh-cmd-text').value.trim();
        var groupId = $('ssh-cmd-group').value || '';

        if (!cmd) {
            toast('请填写要执行的命令', 'error');
            $('ssh-cmd-text').focus();
            return;
        }

        if (editingCommandId) {
            var command = getCommand(editingCommandId);
            if (!command) return;
            command.name = name || cmd.split(/\r?\n/)[0];
            command.cmd = cmd;
            command.groupId = groupId;
            toast('命令已更新', 'success');
        } else {
            state.commands.push({
                id: uid('cmd'),
                name: name || cmd.split(/\r?\n/)[0],
                cmd: cmd,
                groupId: groupId
            });
            toast('命令已添加', 'success');
        }

        saveState(true);
        renderCommands();
        closeModal('ssh-cmd-modal');
        editingCommandId = null;
    }

    function deleteCommand(command) {
        confirmDialog({
            message: '删除常用命令「' + command.name + '」？',
            type: 'danger'
        }).then(function (ok) {
            if (!ok) return;
            state.commands = state.commands.filter(function (c) { return c.id !== command.id; });
            saveState(true);
            renderCommands();
            toast('命令已删除', 'success');
        });
    }

    function addCommandGroup() {
        openPrompt({
            title: '新建命令分组',
            label: '分组名称',
            placeholder: '例如：数据库 / 运维巡检',
            validator: function (value) {
                var dup = state.commandGroups.some(function (g) { return g.name === value; });
                if (dup) {
                    toast('已存在同名分组', 'error');
                    return false;
                }
                return true;
            },
            onConfirm: function (value) {
                state.commandGroups.push({ id: uid('cg'), name: value });
                saveState(true);
                renderCommands();
                renderGroupSelects();
                toast('命令分组已创建', 'success');
            }
        });
    }

    function deleteCommandGroup(group) {
        var count = state.commands.filter(function (c) { return c.groupId === group.id; }).length;
        confirmDialog({
            message: '删除命令分组「' + group.name + '」？' + (count ? '组内 ' + count + ' 条命令会移到「未分组」。' : ''),
            type: 'danger'
        }).then(function (ok) {
            if (!ok) return;
            state.commandGroups = state.commandGroups.filter(function (g) { return g.id !== group.id; });
            state.commands.forEach(function (c) {
                if (c.groupId === group.id) c.groupId = '';
            });
            delete ui.cmdCollapsed[group.id];
            saveState(true);
            saveUi();
            renderCommands();
            renderGroupSelects();
            toast('命令分组已删除', 'success');
        });
    }

    // ======================================================================
    // 同步侧边栏「服务器管理」中的 SSH 服务器
    // ======================================================================

    function managementGroupId(src, categories) {
        if (!src.categoryId) return '';
        var category = categories.filter(function (item) {
            return String(item.id) === String(src.categoryId);
        })[0];
        if (!category || !category.name) return '';
        var name = String(category.name).trim();
        var group = state.groups.filter(function (item) { return item.name === name; })[0];
        if (!group) {
            group = { id: uid('grp'), name: name };
            state.groups.push(group);
        }
        return group.id;
    }

    function managementServerIdentity(server) {
        return [
            String(server.ip || server.host || '').trim().toLowerCase(),
            String(server.port || '22'),
            String(server.username || 'root')
        ].join('\u0000');
    }

    function findLegacyManagementMatch(src, host, claimed) {
        var candidates = state.servers.filter(function (server) {
            return !server.managedServerId && !claimed[server.id];
        });
        var identity = managementServerIdentity(src);
        var exact = candidates.filter(function (server) {
            return [String(server.host || '').trim().toLowerCase(), String(server.port || '22'), String(server.username || 'root')].join('\u0000') === identity;
        });
        if (exact.length === 1) return exact[0];
        if (exact.length > 1) return null;

        var sourceName = String(src.title || host).trim();
        var byName = candidates.filter(function (server) { return String(server.name || '').trim() === sourceName; });
        if (byName.length === 1) return byName[0];
        if (byName.length > 1) return null;

        var byHost = candidates.filter(function (server) {
            return String(server.host || '').trim().toLowerCase() === host.toLowerCase();
        });
        return byHost.length === 1 ? byHost[0] : null;
    }

    function syncServersFromManagement() {
        var button = $('btn-ssh-sync');
        if (button && button.disabled) return;
        if (button) button.disabled = true;

        storageGet(['meow_servers', 'meow_server_categories']).then(function (data) {
            var source = Array.isArray(data.meow_servers) ? data.meow_servers : [];
            var categories = Array.isArray(data.meow_server_categories) ? data.meow_server_categories : [];
            var sshServers = source.filter(function (server) {
                if (!server) return false;
                var protocol = String(server.protocol || 'ssh').toLowerCase();
                return protocol === 'ssh' && String(server.ip || server.host || '').trim();
            });

            if (!sshServers.length) {
                toast('「服务器管理」里没有可同步的 SSH 服务器', 'error');
                return;
            }

            var updated = 0;
            var added = 0;
            var unchanged = 0;
            var skipped = 0;
            var ambiguous = 0;
            var claimed = {};

            sshServers.forEach(function (src) {
                var sourceId = src.id == null ? '' : String(src.id);
                var host = String(src.ip || src.host || '').trim();
                var server = null;

                if (sourceId) {
                    var linked = state.servers.filter(function (item) {
                        return String(item.managedServerId || '') === sourceId;
                    });
                    if (linked.length === 1 && !claimed[linked[0].id]) server = linked[0];
                    else if (linked.length > 1) {
                        ambiguous++;
                        return;
                    }
                }

                if (!server) server = findLegacyManagementMatch(src, host, claimed);

                var groupId = managementGroupId(src, categories);
                var values = {
                    name: String(src.title || host),
                    host: host,
                    port: String(src.port || '22'),
                    username: String(src.username || 'root'),
                    password: String(src.password || ''),
                    note: String(src.note || ''),
                    os: String(src.os || ''),
                    groupId: groupId
                };

                if (server) {
                    var changed = false;
                    Object.keys(values).forEach(function (key) {
                        if (server[key] !== values[key]) {
                            server[key] = values[key];
                            changed = true;
                        }
                    });
                    if (sourceId && server.managedServerId !== sourceId) {
                        server.managedServerId = sourceId;
                        changed = true;
                    }
                    claimed[server.id] = true;
                    if (changed) updated++;
                    else unchanged++;
                    return;
                }

                // 避免给已存在但无法唯一对应的连接再造一条重复项。
                var duplicate = state.servers.some(function (item) {
                    return managementServerIdentity(item) === managementServerIdentity(src);
                });
                if (duplicate) {
                    skipped++;
                    ambiguous++;
                    return;
                }

                state.servers.push(Object.assign({
                    id: uid('srv'),
                    managedServerId: sourceId
                }, values));
                added++;
            });

            if (updated || added) {
                saveState(true);
                renderServers();
                renderGroupSelects();
                toast('同步完成：更新 ' + updated + ' 台，新增 ' + added + ' 台' +
                    (ambiguous ? '，跳过 ' + ambiguous + ' 条无法安全对应的记录' : ''), 'success');
            } else if (ambiguous || skipped) {
                toast('没有可安全同步的记录，已跳过 ' + (ambiguous || skipped) + ' 条重复或无法对应项', 'info');
            } else {
                toast('服务器信息已是最新，共 ' + unchanged + ' 台', 'success');
            }
        }).catch(function (error) {
            console.error('Meow: sync servers failed', error);
            toast('同步服务器管理失败，请稍后重试', 'error');
        }).then(function () {
            if (button) button.disabled = false;
        });
    }

    // ======================================================================
    // 从 Xshell「快速命令」(QuickButton Files) 导入
    // ======================================================================

    function openXshellImport() {
        openModal('ssh-xshell-modal');
    }

    function pickXshellFolder() {
        var input = $('xshell-folder-input');
        if (input) input.click();
    }

    function pickXshellFiles() {
        var input = $('xshell-files-input');
        if (input) input.click();
    }

    function readXshellFile(file) {
        return new Promise(function (resolve, reject) {
            if (file && typeof file.arrayBuffer === 'function') {
                file.arrayBuffer().then(function (buffer) {
                    resolve(decodeXshellBuffer(buffer));
                }, reject);
                return;
            }
            var reader = new FileReader();
            reader.onload = function () { resolve(decodeXshellBuffer(reader.result)); };
            reader.onerror = function () { reject(reader.error || new Error('读取文件失败')); };
            reader.readAsArrayBuffer(file);
        });
    }

    function decodeXshellBuffer(buffer) {
        var bytes = new Uint8Array(buffer);
        var encoding = 'utf-8';
        var offset = 0;

        if (bytes[0] === 0xff && bytes[1] === 0xfe) {
            encoding = 'utf-16le';
            offset = 2;
        } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
            encoding = 'utf-16be';
            offset = 2;
        } else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
            offset = 3;
        } else {
            var zeros = 0;
            var end = Math.min(bytes.length, 512);
            for (var i = 0; i < end; i++) if (bytes[i] === 0) zeros++;
            if (zeros > 64) encoding = 'utf-16le';
        }

        try {
            return new TextDecoder(encoding).decode(bytes.subarray(offset));
        } catch (err) {
            return new TextDecoder('utf-8').decode(bytes.subarray(offset));
        }
    }

    function normalizeXshellAction(value) {
        return String(value || '')
            // Xshell 把换行保存为 \r\n；部分版本会保存成 \\r\\n。
            .replace(/\\\\r\\\\n/g, '\n')
            .replace(/\\\\n/g, '\n')
            .replace(/\\\\r/g, '\n')
            .replace(/\\r\\n/g, '\n')
            .replace(/\\n/g, '\n')
            .replace(/\\r/g, '\n')
            .replace(/\r\n?/g, '\n')
            .trim();
    }

    function parseXshellQuickButtons(text) {
        var rows = {};
        var lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);

        lines.forEach(function (line) {
            var pos = line.indexOf('=');
            if (pos < 0) return;
            var key = line.slice(0, pos).trim();
            var match = /^Button_(\d+)_(Name|Action)$/i.exec(key);
            if (!match) return;
            var index = parseInt(match[1], 10);
            if (!rows[index]) rows[index] = {};
            rows[index][match[2].toLowerCase()] = line.slice(pos + 1);
        });

        return Object.keys(rows).map(function (key) { return parseInt(key, 10); })
            .sort(function (a, b) { return a - b; })
            .map(function (index) { return rows[index]; })
            .filter(function (row) { return row && String(row.action || '').trim(); })
            .map(function (row) {
                var action = normalizeXshellAction(row.action);
                var name = String(row.name || '').replace(/\r?\n/g, ' ').trim();
                return {
                    name: name || action.split('\n')[0].trim() || 'Xshell 命令',
                    action: action
                };
            });
    }

    function xshellGroupName(file) {
        var relative = String((file && (file.webkitRelativePath || file.relativePath)) || '').replace(/\\/g, '/');
        var all = relative.split('/').filter(Boolean);
        if (!all.length || all.length === 1) return 'Xshell 快速命令';

        var dirs = all.slice(0, -1);
        var quickIndex = -1;
        for (var i = 0; i < dirs.length; i++) {
            if (/^QuickButton Files$/i.test(dirs[i])) {
                quickIndex = i;
                break;
            }
        }
        if (quickIndex >= 0) dirs = dirs.slice(quickIndex + 1);

        if (!dirs.length) {
            var root = all[0];
            if (root && !/^(QuickButton Files|Xshell|Documents|NetSarang Computer)$/i.test(root)) {
                return root;
            }
            return 'Xshell 快速命令';
        }
        return dirs.join(' / ');
    }

    function handleXshellFiles(fileList) {
        var files = [];
        Array.prototype.forEach.call(fileList || [], function (file) {
            if (file && /\.qbl$/i.test(file.name || '')) files.push(file);
        });

        if (!files.length) {
            toast('请选择 Xshell 的 QuickButton Files 文件夹或 .qbl 文件', 'error');
            return;
        }

        toast('正在读取 Xshell 快速命令…');
        Promise.all(files.map(function (file) {
            return readXshellFile(file).then(function (text) {
                return { file: file, entries: parseXshellQuickButtons(text) };
            }).catch(function () {
                return null;
            });
        })).then(function (results) {
            var parsed = results.filter(function (item) { return item && item.entries.length; });
            if (!parsed.length) {
                toast('没有在所选文件中找到可导入的快速命令', 'error');
                return;
            }
            importXshellCommands(parsed);
        }).catch(function (err) {
            toast('读取 Xshell 文件失败：' + (err && err.message ? err.message : '未知错误'), 'error');
        });
    }

    function importXshellCommands(parsed) {
        var groupIds = {};
        var groupCountBefore = state.commandGroups.length;
        state.commandGroups.forEach(function (group) { groupIds[group.name] = group.id; });

        var existing = {};
        state.commands.forEach(function (command) {
            var cmd = normalizeXshellAction(command.cmd);
            existing[(command.groupId || '') + '\u0000' + cmd] = true;
        });

        var before = state.commands.length;
        var skipped = 0;

        parsed.forEach(function (item) {
            var groupName = xshellGroupName(item.file);
            var groupId = '';

            item.entries.forEach(function (entry) {
                var action = normalizeXshellAction(entry.action);
                if (!action) return;

                if (!groupId) {
                    if (!groupIds[groupName]) {
                        var group = { id: uid('cg'), name: groupName || 'Xshell 快速命令' };
                        state.commandGroups.push(group);
                        groupIds[group.name] = group.id;
                    }
                    groupId = groupIds[groupName];
                }

                var key = groupId + '\u0000' + action;
                if (existing[key]) {
                    skipped++;
                    return;
                }

                state.commands.push({
                    id: uid('cmd'),
                    name: String(entry.name || action.split('\n')[0] || 'Xshell 命令').slice(0, 80),
                    cmd: action,
                    groupId: groupId
                });
                existing[key] = true;
            });
        });

        var added = state.commands.length - before;
        var groupsAdded = state.commandGroups.length - groupCountBefore;

        if (!added) {
            toast('没有新增命令' + (skipped ? '（' + skipped + ' 条已存在）' : ''), 'error');
            return;
        }

        saveState(true);
        renderCommands();
        renderGroupSelects();
        closeModal('ssh-xshell-modal');
        toast('已从 Xshell 导入 ' + added + ' 条命令' +
            (groupsAdded ? '，新建 ' + groupsAdded + ' 个分组' : '') +
            (skipped ? '，跳过 ' + skipped + ' 条重复项' : ''), 'success');
    }

    // ======================================================================
    // 连接
    // ======================================================================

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
        if (session === getActiveSession()) updateStatusBar();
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

    function closeSession(id, silent) {
        var index = -1;
        for (var i = 0; i < sessions.length; i++) {
            if (sessions[i].id === id) {
                index = i;
                break;
            }
        }
        if (index === -1) return;

        var session = sessions[index];
        if (session.real) session.real.dispose();
        session.creds = null;
        sessions.splice(index, 1);

        if (activeSessionId === id) {
            activeSessionId = sessions.length
                ? sessions[Math.min(index, sessions.length - 1)].id
                : null;
        }

        renderSessionTabs();
        renderTerminal(false);
        renderServers();
        syncFileBrowsers();
        if (!silent) toast('会话已关闭');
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
    // 远程文件（上传 / 下载 / 在线编辑 / 多窗口 / 传输队列）
    // ======================================================================

    var FILE_EDIT_LIMIT = 4 * 1024 * 1024;      // 与桥接端 read 上限一致
    var FILE_UPLOAD_LIMIT = 256 * 1024 * 1024;
    var FILE_DOWNLOAD_LIMIT = 200 * 1024 * 1024;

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
        '<div class="files-breadcrumb"></div>',
        '<div class="files-context-menu hidden" role="menu" aria-label="远程文件操作">',
        '  <button type="button" class="files-context-item files-context-newfile" role="menuitem"><i class="fa-solid fa-file-circle-plus"></i><span>新建文件</span></button>',
        '  <button type="button" class="files-context-item files-context-newdir" role="menuitem"><i class="fa-solid fa-folder-plus"></i><span>新建文件夹</span></button>',
        '  <div class="files-context-separator"></div>',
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

    var fileBrowsers = [];
    var files = null;               // 停靠面板实例（沿用旧名字）
    var fileWindowSeq = 0;
    var fileWindowZ = 60;
    var fileTransferSeq = 0;
    var fileClipboard = null;
    var activeFileDrag = null;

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

    function updateFileContextMenu(browser) {
        if (!browser || !browser.els.contextMenu) return;
        var selectedCount = selectedFileEntries(browser).length;
        var session = browserSession(browser);
        var sourceSession = fileClipboard && findSession(fileClipboard.sessionId);
        var canPaste = !!(fileClipboard && fileClipboard.items.length && sourceSession &&
            sourceSession.status === 'connected' && session && browser.path);
        var copy = browser.els.contextCopy;
        var cut = browser.els.contextCut;
        var paste = browser.els.contextPaste;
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
        if (remove) {
            remove.disabled = !selectedCount || !session;
            remove.querySelector('span').textContent = '删除' + (selectedCount ? ' (' + selectedCount + ')' : '');
        }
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
            return targetSession.real.sftpRemove(targetPath).catch(function () {}).then(function () { throw err; });
        });
    }

    function refreshFileBrowsersForPaths(sessionId, paths) {
        fileBrowsers.slice().forEach(function (browser) {
            if (browser.disposed || browser.sessionId !== sessionId || !browser.path) return;
            var affected = paths.some(function (path) {
                return browser.path === filePathParent(path) || browser.path === path;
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
                        return sourceSession.real.sftpRemove(item.path).catch(function (err) {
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

    function deleteSelectedFileEntries(browser) {
        var session = browserSession(browser);
        var selected = selectedFileEntries(browser);
        if (!session || !selected.length) return;
        var targets = selected.map(function (entry) {
            return { name: entry.name, path: filePathJoin(browser.path, entry.name), type: entry.type };
        }).filter(function (item) { return item.path !== '/' && validateRemoteEntryName(item.name); });
        if (!targets.length) return;

        var dirs = targets.filter(function (item) { return item.type === 'dir'; }).length;
        confirmDialog({
            title: '删除选中的远程项目',
            message: '确定删除 ' + targets.length + ' 项吗？' +
                (dirs ? '其中 ' + dirs + ' 个目录会连同全部内容递归删除。' : '') + '此操作不可撤销。',
            type: 'danger',
            confirmText: '删除'
        }).then(function (ok) {
            if (!ok) return;
            var succeeded = [];
            var failures = [];
            var chain = Promise.resolve();
            targets.forEach(function (item) {
                chain = chain.then(function () {
                    return session.real.sftpRemove(item.path).then(function () {
                        succeeded.push(item);
                    }).catch(function (err) {
                        failures.push({ item: item, message: err && err.message || '未知错误' });
                    });
                });
            });
            chain.then(function () {
                if (fileEditor.kind === 'remote' && fileEditor.sessionId === session.id && succeeded.some(function (item) {
                    return fileEditor.path === item.path || remotePathContains(item.path, fileEditor.path);
                })) {
                    closeModal('ssh-file-editor-modal');
                    resetEditor();
                }
                refreshFileBrowsersForPaths(session.id, targets.map(function (item) { return item.path; }));
                if (failures.length) toast('已删除 ' + succeeded.length + ' 项，失败 ' + failures.length + ' 项：' + failures[0].message, 'error');
                else toast('已删除 ' + succeeded.length + ' 项', 'success');
            });
        });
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
            contextMenu: body.querySelector('.files-context-menu'),
            contextNewFile: body.querySelector('.files-context-newfile'),
            contextNewDir: body.querySelector('.files-context-newdir'),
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
            syncTerminal: body.querySelector('.files-act-sync-terminal'),
            newWindow: body.querySelector('.files-act-window'),
            refresh: body.querySelector('.files-act-refresh'),
            up: body.querySelector('.files-act-up'),
            close: body.querySelector('.files-act-close')
        };
        if (browser.els.contextMenu) document.body.appendChild(browser.els.contextMenu);
        if (browser.els.list) {
            browser.els.list.title = 'Ctrl/⌘ 点击多选，Shift 点击范围选择；拖动空白处框选，按住 Alt 可从项目上开始框选；' +
                '拖动选中项可移动；右键可新建 / 复制 / 移动 / 删除';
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

    function bindFileBrowser(browser) {
        var els = browser.els;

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
            els.list.addEventListener('mousedown', function (e) {
                var rowTarget = e.target.closest ? e.target.closest('.file-row') : null;
                if (e.button !== 0 || (e.target.closest && e.target.closest('button')) || (rowTarget && !e.altKey)) return;
                var rect = els.list.getBoundingClientRect();
                var startX = e.clientX;
                var startY = e.clientY;
                var moved = false;
                var base = e.ctrlKey || e.metaKey ? browser.selectedNames.slice() : [];
                var marquee = document.createElement('div');
                marquee.className = 'files-marquee';
                els.list.appendChild(marquee);

                function onMove(moveEvent) {
                    var dx = moveEvent.clientX - startX;
                    var dy = moveEvent.clientY - startY;
                    if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
                    var left = Math.min(startX, moveEvent.clientX);
                    var top = Math.min(startY, moveEvent.clientY);
                    var width = Math.abs(dx);
                    var height = Math.abs(dy);
                    marquee.style.left = (left - rect.left + els.list.scrollLeft) + 'px';
                    marquee.style.top = (top - rect.top + els.list.scrollTop) + 'px';
                    marquee.style.width = width + 'px';
                    marquee.style.height = height + 'px';
                    if (!moved) return;

                    var names = base.slice();
                    var boxLeft = Math.min(startX, moveEvent.clientX);
                    var boxRight = Math.max(startX, moveEvent.clientX);
                    var boxTop = Math.min(startY, moveEvent.clientY);
                    var boxBottom = Math.max(startY, moveEvent.clientY);
                    Array.prototype.forEach.call(els.list.querySelectorAll('.file-row'), function (row) {
                        var rowRect = row.getBoundingClientRect();
                        if (rowRect.right >= boxLeft && rowRect.left <= boxRight &&
                            rowRect.bottom >= boxTop && rowRect.top <= boxBottom) names.push(row.dataset.name);
                    });
                    setFileSelection(browser, names, names.length ? names[names.length - 1] : browser.selectionAnchor);
                }

                function onUp() {
                    document.removeEventListener('mousemove', onMove);
                    document.removeEventListener('mouseup', onUp);
                    if (marquee.parentNode) marquee.parentNode.removeChild(marquee);
                    if (!moved && !e.ctrlKey && !e.metaKey) setFileSelection(browser, [], '');
                }

                document.addEventListener('mousemove', onMove);
                document.addEventListener('mouseup', onUp);
                e.preventDefault();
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

    function setBrowserStatus(browser, text, isError) {
        var el = browser.els.status;
        if (!el) return;
        el.textContent = text || '—';
        el.title = text || '';
        el.classList.toggle('error', !!isError);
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
    }

    function renderBreadcrumb(browser) {
        var wrap = browser.els.breadcrumb;
        if (!wrap) return;
        wrap.innerHTML = '';
        var path = browser.path || '';
        if (!path) return;

        var parts = path.split('/').filter(Boolean);
        var root = document.createElement('button');
        root.type = 'button';
        root.className = 'files-crumb' + (parts.length ? '' : ' current');
        root.textContent = '/';
        root.addEventListener('click', function () { loadBrowserDir(browser, '/'); });
        wrap.appendChild(root);

        var built = '';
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
            btn.addEventListener('click', function () { loadBrowserDir(browser, target); });
            wrap.appendChild(btn);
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
    }

    function loadBrowserDir(browser, path, options) {
        options = options || {};
        if (!browser || browser.disposed) return;
        hideFileContextMenu(browser);

        var session = browserSession(browser);
        if (!session) {
            browser.seq += 1;
            browser.loading = false;
            renderFilesPlaceholder(browser, browser.docked
                ? '连接服务器后可浏览远程文件'
                : '会话已断开，请重新连接');
            return;
        }

        var seq = ++browser.seq;
        browser.loading = true;
        if (!options.quiet) setBrowserStatus(browser, '正在读取目录…', false);

        var raw = String(path == null ? '' : path);
        if (raw.charAt(0) !== '/') raw = raw.trim();
        var start = (raw && raw.charAt(0) === '/')
            ? Promise.resolve(raw)
            : session.real.sftpRealpath(raw || '.');

        start.then(function (resolved) {
            if (seq !== browser.seq) return null;
            return session.real.sftpList(resolved);
        }).then(function (result) {
            if (!result || seq !== browser.seq || browser.disposed) return;
            browser.loading = false;
            browser.path = result.path || '';
            browser.sessionId = session.id;
            browser.entries = result.entries || [];
            browser.selected = '';
            browser.selectedNames = [];
            browser.selectionAnchor = '';
            renderFiles(browser);
        }).catch(function (err) {
            if (seq !== browser.seq) return;
            browser.loading = false;
            var message = String(err && err.message || '读取目录失败');
            setBrowserStatus(browser, message, true);
            if (options.fromCwd && raw !== '/') {
                loadBrowserDir(browser, '/', { noFallback: true, quiet: true });
                return;
            }
            if (!options.noFallback) toast('读取远程目录失败：' + message, 'error');
        });
    }

    function syncFileBrowser(browser, force) {
        if (!browser || browser.disposed) return;
        if (browser.docked && !browser.open) return;

        var session = browserSession(browser);
        if (!session) {
            renderFilesPlaceholder(browser, browser.docked
                ? '连接服务器后可浏览远程文件'
                : '会话已断开，请重新连接');
            return;
        }

        renderBrowserTitle(browser);

        if (browser.docked) {
            if (browser.sessionId !== session.id) {
                browser.entries = [];
                browser.path = '';
                browser.selected = '';
                browser.selectedNames = [];
                browser.selectionAnchor = '';
                browser.sessionId = session.id;
                loadBrowserDir(browser, session.cwd || '.', { fromCwd: true });
                return;
            }
            if (!browser.path) {
                loadBrowserDir(browser, session.cwd || '.', { fromCwd: true });
                return;
            }
        } else if (!browser.path) {
            loadBrowserDir(browser, session.cwd || '.', { fromCwd: true });
            return;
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
    }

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
        Array.prototype.forEach.call(localState.els.list.querySelectorAll('.local-file-row'), function (row) {
            var selected = localState.selectedNames.indexOf(row.dataset.name) >= 0;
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
            (entry.type === 'dir' ? '\n双击进入' : '\n双击编辑');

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
                'Ctrl/⌘ 点击多选，Shift 点击范围选择；拖动文件或文件夹到「远程文件」即可上传';
        }
        if (localState.els.head) {
            localState.els.head.title = '拖动标题栏可停靠到上 / 下 / 左 / 右边缘';
        }

        bindLocalBrowser();
        updateLocalHiddenButton();
        updateLocalFavoriteButton();
        renderLocalPlaceholder('打开面板读取本地文件', false);
    }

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
            browser.disposed = true;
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
        else if (action === 'delete') deleteFileEntry(browser, entry);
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
        var text = $('file-editor-text');
        if (text) text.value = '';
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
            $('file-editor-text').value = text;
            var saveButton = $('btn-file-editor-save');
            if (saveButton) saveButton.textContent = '保存到服务器';
            updateEditorState('已保存', '');
            setBrowserStatus(browser, '已打开 ' + entry.name + '（' + formatBytes(file.size) + '）', false);

            openModal('ssh-file-editor-modal');
            setTimeout(function () { $('file-editor-text').focus(); }, 60);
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
            $('file-editor-text').value = text;
            var saveButton = $('btn-file-editor-save');
            if (saveButton) saveButton.textContent = '保存到本机';
            updateEditorState('已保存', '');
            setLocalStatus('已打开 ' + entry.name + '（' + formatBytes(result.size) + '）', false);

            openModal('ssh-file-editor-modal');
            setTimeout(function () { $('file-editor-text').focus(); }, 60);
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

    function transferPercent(transfer) {
        if (transfer.status === 'done') return 100;
        if (!transfer.size) return transfer.status === 'active' ? 4 : 0;
        var percent = Math.round(transfer.loaded / transfer.size * 100);
        return Math.max(0, Math.min(100, percent));
    }

    function sampleTransferSpeed(transfer, done) {
        var now = Date.now();
        if (!transfer.lastAt) {
            transfer.lastAt = now;
            transfer.lastLoaded = done;
            return;
        }
        var seconds = (now - transfer.lastAt) / 1000;
        if (seconds < 0.3) return;
        var instant = Math.max(0, (done - transfer.lastLoaded) / seconds);
        transfer.speed = transfer.speed > 0
            ? transfer.speed * 0.65 + instant * 0.35
            : instant;
        transfer.lastAt = now;
        transfer.lastLoaded = done;
    }

    function transferMetaText(transfer) {
        if (transfer.status === 'active') {
            var speed = formatSpeed(transfer.speed);
            return transferPercent(transfer) + '%' + (speed ? ' · ' + speed : '');
        }
        if (transfer.status === 'paused') return '已暂停 · ' + transferPercent(transfer) + '%';
        if (transfer.status === 'queued') return '等待中';
        if (transfer.status === 'checking') return '检查中…';
        if (transfer.status === 'reading') return '读取中…';
        if (transfer.status === 'scanning') return '扫描中…';
        if (transfer.status === 'cancelling') return '取消中…';
        if (transfer.status === 'done') return '已完成';
        if (transfer.status === 'cancelled') return '已取消';
        if (transfer.status === 'error') return '失败';
        return '';
    }

    function transferDetailText(transfer) {
        var parts = [];
        if (transfer.size) {
            parts.push(formatBytes(transfer.loaded) + ' / ' + formatBytes(transfer.size));
        } else if (transfer.loaded) {
            parts.push(formatBytes(transfer.loaded));
        }
        if (transfer.status === 'active' && transfer.speed > 0 && transfer.size > transfer.loaded) {
            var eta = formatEta((transfer.size - transfer.loaded) / transfer.speed);
            if (eta) parts.push('剩余 ' + eta);
        }
        if (transfer.kind === 'local-upload' && transfer.filesTotal) {
            parts.push(transfer.filesDone + '/' + transfer.filesTotal + ' 个文件');
        }
        if (transfer.kind === 'local-upload' && transfer.current && transfer.status === 'active') {
            parts.push(transfer.current);
        }
        if (transfer.message) parts.push(transfer.message);
        return parts.join(' · ') || '—';
    }

    function buildTransferRow(browser, transfer) {
        var row = document.createElement('div');
        row.className = 'files-transfer ' + transfer.status +
            (browser.selectedTransfer === transfer.id ? ' selected' : '');
        row.dataset.id = transfer.id;
        row.title = transfer.target || transfer.name;
        row.tabIndex = 0;
        row.setAttribute('role', 'listitem');
        row.setAttribute('aria-label', transfer.name + '，' + transferMetaText(transfer));

        var top = document.createElement('div');
        top.className = 'files-transfer-top';

        var icon = document.createElement('i');
        var iconClass = transfer.kind === 'download'
            ? 'fa-solid fa-arrow-down-to-line'
            : transfer.status === 'done' ? 'fa-solid fa-circle-check'
                : transfer.status === 'error' ? 'fa-solid fa-triangle-exclamation'
                    : transfer.status === 'cancelled' ? 'fa-regular fa-circle-xmark'
                        : transfer.status === 'paused' ? 'fa-regular fa-pause'
                            : 'fa-solid fa-arrow-up-from-bracket';
        icon.className = iconClass + ' files-transfer-icon';
        top.appendChild(icon);

        var name = document.createElement('span');
        name.className = 'files-transfer-name';
        name.textContent = transfer.name;
        top.appendChild(name);

        var meta = document.createElement('span');
        meta.className = 'files-transfer-meta';
        meta.textContent = transferMetaText(transfer);
        top.appendChild(meta);
        row.appendChild(top);

        var bar = document.createElement('div');
        bar.className = 'files-transfer-bar';
        var fill = document.createElement('i');
        fill.style.width = transferPercent(transfer) + '%';
        bar.appendChild(fill);
        row.appendChild(bar);

        var sub = document.createElement('div');
        sub.className = 'files-transfer-sub';
        var detail = document.createElement('span');
        detail.className = 'files-transfer-detail';
        detail.textContent = transferDetailText(transfer);
        sub.appendChild(detail);

        var acts = document.createElement('span');
        acts.className = 'files-transfer-acts';

        if (transfer.kind === 'upload' && (transfer.status === 'active' || transfer.status === 'paused')) {
            var pauseBtn = document.createElement('button');
            pauseBtn.type = 'button';
            pauseBtn.className = 'files-transfer-act';
            pauseBtn.title = transfer.status === 'paused' ? '继续上传' : '暂停上传';
            pauseBtn.setAttribute('aria-label', pauseBtn.title);
            pauseBtn.innerHTML = '<i class="fa-regular ' +
                (transfer.status === 'paused' ? 'fa-play' : 'fa-pause') + '"></i>';
            pauseBtn.addEventListener('click', function (e) {
                e.stopPropagation();
                pauseTransfer(browser, transfer, transfer.status === 'paused');
            });
            acts.appendChild(pauseBtn);
        }

        if (isUploadTransfer(transfer) && isPendingTransfer(transfer)) {
            var cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'files-transfer-act danger';
            cancelBtn.title = '取消上传';
            cancelBtn.setAttribute('aria-label', '取消上传');
            cancelBtn.innerHTML = '<i class="fa-regular fa-circle-xmark"></i>';
            cancelBtn.addEventListener('click', function (e) {
                e.stopPropagation();
                cancelTransfer(browser, transfer);
            });
            acts.appendChild(cancelBtn);
        }

        if (acts.children.length) sub.appendChild(acts);
        row.appendChild(sub);

        row.addEventListener('click', function () {
            browser.selectedTransfer = transfer.id;
            renderTransfers(browser);
        });
        row.addEventListener('keydown', function (e) {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            browser.selectedTransfer = transfer.id;
            renderTransfers(browser);
        });

        return row;
    }

    function selectedTransfer(browser) {
        for (var i = 0; i < browser.transfers.length; i++) {
            if (browser.transfers[i].id === browser.selectedTransfer) return browser.transfers[i];
        }
        return null;
    }

    function renderTransfers(browser) {
        if (!browser || browser.disposed) return;
        var els = browser.els;
        if (!els.transfers || !els.transferList) return;

        var items = browser.transfers;
        els.transfers.classList.toggle('hidden', !items.length);
        if (els.transferCount) els.transferCount.textContent = String(items.length);

        var scroll = els.transferList.scrollTop;
        els.transferList.innerHTML = '';
        items.forEach(function (transfer) {
            els.transferList.appendChild(buildTransferRow(browser, transfer));
        });
        els.transferList.scrollTop = scroll;

        var selected = selectedTransfer(browser);
        if (els.transferPause) {
            var pausable = !!selected && selected.kind === 'upload' &&
                (selected.status === 'active' || selected.status === 'paused');
            els.transferPause.disabled = !pausable;
            els.transferPause.innerHTML = '<i class="fa-regular ' +
                (selected && selected.status === 'paused' ? 'fa-play' : 'fa-pause') + '"></i>';
            els.transferPause.title = selected && selected.status === 'paused'
                ? '继续选中的上传' : '暂停选中的上传';
        }
        if (els.transferCancel) {
            els.transferCancel.disabled = !selected || !isUploadTransfer(selected) ||
                !isPendingTransfer(selected);
        }
        if (els.transferClear) {
            els.transferClear.disabled = !items.some(function (transfer) {
                return !isPendingTransfer(transfer);
            });
        }
    }

    function scheduleTransferRender(browser) {
        if (browser.renderTimer) return;
        browser.renderTimer = setTimeout(function () {
            browser.renderTimer = null;
            if (browser.disposed) return;
            renderTransfers(browser);
        }, 100);
    }

    function finishTransfer(transfer, status, message) {
        transfer.status = status;
        transfer.message = message || '';
        transfer.speed = 0;
        transfer.control = null;
    }

    function noteUploadResult(browser, transfer, status) {
        if (transfer.noted) return;
        transfer.noted = true;
        var stats = browser.uploadStats;
        if (!stats) return;
        if (transfer.kind === 'local-upload' && transfer.isDir) stats.hasDir = true;
        if (status === 'done') stats.ok += 1;
        else if (status !== 'cancelled') stats.fail += 1;

        var pending = browser.transfers.some(function (item) {
            return isUploadTransfer(item) && isPendingTransfer(item);
        });
        if (pending) return;

        browser.uploadStats = null;
        if (stats.fail) {
            toast('上传完成：成功 ' + stats.ok + ' 个，失败 ' + stats.fail + ' 个', 'error');
        } else if (stats.ok) {
            toast('已上传 ' + stats.ok + (stats.hasDir ? ' 项' : ' 个文件'), 'success');
        }
    }

    function pauseTransfer(browser, transfer, resume) {
        if (!transfer) return;
        if (transfer.kind !== 'upload') return;
        if (resume) {
            if (transfer.status !== 'paused') return;
            if (transfer.control && transfer.control.resume) {
                transfer.control.resume();
                transfer.status = 'active';
                transfer.lastAt = 0;
                transfer.lastLoaded = transfer.loaded;
                renderTransfers(browser);
                return;
            }
            transfer.status = 'queued';
            renderTransfers(browser);
            pumpUploads(browser);
            return;
        }
        if (transfer.status !== 'active') {
            toast('只能暂停正在上传的文件', 'info');
            return;
        }
        if (!transfer.control || !transfer.control.pause) {
            toast('该任务暂不支持暂停', 'info');
            return;
        }
        transfer.control.pause();
        transfer.status = 'paused';
        transfer.speed = 0;
        renderTransfers(browser);
    }

    function cancelTransfer(browser, transfer, silent) {
        if (!transfer || !isPendingTransfer(transfer)) return;
        if (!isUploadTransfer(transfer)) {
            if (!silent) toast('下载任务只能等待完成', 'info');
            return;
        }
        transfer.cancelled = true;

        if (transfer.control && transfer.control.cancel) {
            transfer.control.cancel();
        }

        if (transfer.kind === 'local-upload' && transfer.status !== 'queued') {
            transfer.status = 'cancelling';
        } else if (transfer.status === 'active' || transfer.status === 'paused') {
            transfer.status = 'cancelling';
        } else {
            finishTransfer(transfer, 'cancelled', '');
            noteUploadResult(browser, transfer, 'cancelled');
            if (!browser.disposed) renderTransfers(browser);
        }

        if (!silent) toast('已取消 ' + transfer.name, 'info');
    }

    function toggleSelectedTransfer(browser) {
        var transfer = selectedTransfer(browser);
        if (!transfer) {
            toast('请先选择要暂停或继续的上传任务', 'info');
            return;
        }
        if (transfer.kind === 'local-upload') {
            toast('本地文件上传不支持暂停，可用右侧的取消按钮停止', 'info');
            return;
        }
        if (transfer.kind !== 'upload') {
            toast('下载任务不支持暂停', 'info');
            return;
        }
        if (transfer.status === 'active') pauseTransfer(browser, transfer, false);
        else if (transfer.status === 'paused') pauseTransfer(browser, transfer, true);
        else if (transfer.status === 'queued') toast('该文件还在排队，可以直接取消', 'info');
        else toast('该任务已经结束', 'info');
    }

    function refreshBrowserDir(browser, dir) {
        if (!browser || browser.disposed || browser.path !== dir) return;
        if (browser.refreshTimer) clearTimeout(browser.refreshTimer);
        browser.refreshTimer = setTimeout(function () {
            browser.refreshTimer = null;
            if (browser.disposed || browser.path !== dir) return;
            loadBrowserDir(browser, dir, { noFallback: true, quiet: true });
        }, 260);
    }

    // ------------------------------------------------------------ 上传

    function pickUpload(browser) {
        if (!browserSession(browser)) {
            toast('请先连接服务器', 'error');
            return;
        }
        if (!browser.path) {
            toast('请先打开一个远程目录', 'error');
            return;
        }
        if (!browser.els.uploadInput) return;
        browser.els.uploadInput.value = '';
        browser.els.uploadInput.click();
    }

    function readLocalFile(file) {
        if (file && typeof file.arrayBuffer === 'function') {
            return file.arrayBuffer().then(function (buffer) {
                return new Uint8Array(buffer);
            });
        }
        return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onload = function () { resolve(new Uint8Array(reader.result)); };
            reader.onerror = function () { reject(reader.error || new Error('读取本地文件失败')); };
            reader.readAsArrayBuffer(file);
        });
    }

    function uploadFiles(browser, fileList) {
        if (!browser) browser = files;
        var session = browserSession(browser);
        if (!session) {
            toast('请先连接服务器', 'error');
            return;
        }
        if (!browser.path) {
            toast('请先打开一个远程目录', 'error');
            return;
        }

        var list = Array.prototype.slice.call(fileList || []);
        if (!list.length) return;

        var dir = browser.path;
        var created = [];

        list.forEach(function (file) {
            fileTransferSeq += 1;
            var transfer = {
                id: 'ft' + fileTransferSeq,
                kind: 'upload',
                name: file.name,
                file: file,
                size: file.size,
                loaded: 0,
                dir: dir,
                target: filePathJoin(dir, file.name),
                sessionId: session.id,
                status: 'queued',
                speed: 0,
                message: '',
                control: null,
                cancelled: false,
                noted: false,
                lastAt: 0,
                lastLoaded: 0,
                startedAt: 0
            };
            browser.transfers.push(transfer);
            created.push(transfer);
        });

        if (!browser.uploadStats) browser.uploadStats = { ok: 0, fail: 0 };
        browser.selectedTransfer = created[0].id;
        renderTransfers(browser);
        pumpUploads(browser);
    }

    function uploadLocalItems(browser, items, targetDir) {
        if (!browser || !items || !items.length) return;
        var session = browserSession(browser);
        if (!session) {
            toast('请先连接服务器', 'error');
            return;
        }
        if (!targetDir) {
            toast('请先打开一个远程目录', 'error');
            return;
        }

        var list = items.filter(function (item) {
            return item && item.path && item.name;
        });
        if (!list.length) return;
        var hasDirs = list.some(function (item) { return item.type === 'dir'; });
        var dirCount = list.filter(function (item) { return item.type === 'dir'; }).length;

        var proceed = function (overwrite) {
            if (browser.disposed) return;
            enqueueLocalUploads(browser, list, targetDir, overwrite, session);
        };

        // 拖放时先看目标目录已有内容：同名文件询问覆盖，同名文件夹询问合并，
        // 类型不同（文件 vs 文件夹）直接拒绝，避免上传到一半才失败。
        session.real.sftpList(targetDir).then(function (result) {
            var existing = result && Array.isArray(result.entries) ? result.entries : [];
            var conflicts = [];
            var mismatch = null;
            list.forEach(function (item) {
                var remote = existing.filter(function (entry) { return entry.name === item.name; })[0];
                if (!remote) return;
                if ((remote.type === 'dir') !== (item.type === 'dir')) {
                    mismatch = item.name;
                    return;
                }
                conflicts.push(item.name);
            });

            if (mismatch) {
                toast('远程已存在同名但类型不同的项目：' + mismatch, 'error');
                return;
            }

            var conflictText = conflicts.length
                ? '目标目录已有同名项目：' + conflicts.slice(0, 4).join('、') +
                    (conflicts.length > 4 ? ' 等 ' + conflicts.length + ' 项' : '') +
                    '。继续会覆盖同名文件' + (hasDirs ? '，并合并同名文件夹' : '') + '。'
                : '';

            if (conflicts.length || hasDirs) {
                var message = conflicts.length
                    ? conflictText
                    : '将上传 ' + dirCount + ' 个文件夹' +
                        (list.length > dirCount ? '和 ' + (list.length - dirCount) + ' 个文件' : '') +
                        '，文件夹会递归上传全部内容，文件较多时可能需要一些时间。';
                confirmDialog({
                    title: '上传到远程',
                    message: message,
                    type: 'warning',
                    confirmText: conflicts.length ? '覆盖并上传' : '开始上传',
                    cancelText: '取消'
                }).then(function (ok) {
                    if (ok) proceed(conflicts.length > 0);
                });
                return;
            }
            proceed(false);
        }).catch(function () {
            // 列目录失败（例如目标已不存在）交给桥接报更准确的错误。
            proceed(false);
        });
    }

    function enqueueLocalUploads(browser, items, targetDir, overwrite, session) {
        session = session || browserSession(browser);
        if (!session) {
            toast('请先连接服务器', 'error');
            return;
        }
        var created = [];
        items.forEach(function (item) {
            fileTransferSeq += 1;
            var transfer = {
                id: 'ft' + fileTransferSeq,
                kind: 'local-upload',
                name: item.name,
                localPath: item.path,
                isDir: item.type === 'dir',
                size: item.size || 0,
                loaded: 0,
                dir: targetDir,
                target: filePathJoin(targetDir, item.name),
                sessionId: session.id,
                status: 'queued',
                speed: 0,
                message: '',
                control: null,
                cancelled: false,
                noted: false,
                overwrite: !!overwrite,
                current: '',
                filesTotal: 0,
                filesDone: 0,
                lastAt: 0,
                lastLoaded: 0,
                startedAt: 0
            };
            browser.transfers.push(transfer);
            created.push(transfer);
        });
        if (!created.length) return;

        if (!browser.uploadStats) browser.uploadStats = { ok: 0, fail: 0 };
        browser.selectedTransfer = created[0].id;
        renderTransfers(browser);
        pumpUploads(browser);
    }

    function processLocalUpload(browser, transfer) {
        var session = findSession(transfer.sessionId);
        if (!session || session.status !== 'connected' || !session.real) {
            finishTransfer(transfer, 'error', '会话已断开');
            noteUploadResult(browser, transfer, 'error');
            renderTransfers(browser);
            return Promise.resolve();
        }

        transfer.status = 'checking';
        transfer.message = '';
        transfer.startedAt = Date.now();
        renderTransfers(browser);

        var task;
        try {
            task = session.real.sftpUploadLocal(transfer.localPath, transfer.dir, {
                overwrite: !!transfer.overwrite,
                onProgress: function (info) {
                    if (!info) return;
                    if (info.phase === 'scanning') {
                        if (transfer.status !== 'scanning' && transfer.status !== 'cancelling') {
                            transfer.status = 'scanning';
                        }
                        if (info.total) transfer.size = info.total;
                        if (info.files) transfer.filesTotal = info.files;
                    } else if (transfer.status !== 'cancelling') {
                        if (transfer.status !== 'active') {
                            transfer.status = 'active';
                            transfer.lastAt = 0;
                            transfer.lastLoaded = transfer.loaded;
                        }
                        transfer.loaded = info.written || 0;
                        if (info.total) transfer.size = info.total;
                        transfer.filesTotal = info.files || transfer.filesTotal || 0;
                        transfer.filesDone = info.doneFiles || 0;
                        transfer.current = info.current || '';
                        sampleTransferSpeed(transfer, transfer.loaded);
                    }
                    scheduleTransferRender(browser);
                }
            });
        } catch (err) {
            finishTransfer(transfer, 'error', err && err.message || '上传失败');
            noteUploadResult(browser, transfer, 'error');
            renderTransfers(browser);
            return Promise.resolve();
        }
        transfer.control = task;

        return task.promise.then(function (result) {
            if (transfer.cancelled) throw new Error('__cancelled__');
            if (result && result.bytes) {
                transfer.loaded = result.bytes;
                transfer.size = result.bytes;
            }
            finishTransfer(transfer, 'done', '');
            noteUploadResult(browser, transfer, 'done');
            renderTransfers(browser);
            refreshBrowserDir(browser, transfer.dir);
            if (result && result.skipped) {
                toast('已上传 ' + transfer.name + '，跳过 ' + result.skipped + ' 个符号链接', 'info');
            }
        }).catch(function (err) {
            var cancelled = transfer.cancelled || (err && (err.cancelled || err.message === '__cancelled__'));
            if (cancelled) {
                finishTransfer(transfer, 'cancelled', '');
                noteUploadResult(browser, transfer, 'cancelled');
            } else {
                finishTransfer(transfer, 'error', err && err.message || '上传失败');
                noteUploadResult(browser, transfer, 'error');
            }
            renderTransfers(browser);
        });
    }

    function pumpUploads(browser) {
        if (!browser || browser.disposed || browser.uploadActive) return;

        var next = null;
        for (var i = 0; i < browser.transfers.length; i++) {
            var transfer = browser.transfers[i];
            if (isUploadTransfer(transfer) && transfer.status === 'queued') {
                next = transfer;
                break;
            }
        }
        if (!next) return;

        browser.uploadActive = true;
        processUpload(browser, next).then(function () {
            browser.uploadActive = false;
            if (browser.disposed) return;
            setTimeout(function () { pumpUploads(browser); }, 40);
        });
    }

    function processUpload(browser, transfer) {
        if (transfer.kind === 'local-upload') return processLocalUpload(browser, transfer);

        var session = findSession(transfer.sessionId);
        if (!session || session.status !== 'connected' || !session.real) {
            finishTransfer(transfer, 'error', '会话已断开');
            noteUploadResult(browser, transfer, 'error');
            renderTransfers(browser);
            return Promise.resolve();
        }

        if (transfer.size > FILE_UPLOAD_LIMIT) {
            finishTransfer(transfer, 'error', '超过 ' + formatBytes(FILE_UPLOAD_LIMIT));
            noteUploadResult(browser, transfer, 'error');
            renderTransfers(browser);
            return Promise.resolve();
        }

        transfer.status = 'checking';
        transfer.message = '';
        renderTransfers(browser);

        return session.real.sftpStat(transfer.target).catch(function () {
            return null;
        }).then(function (stats) {
            if (transfer.cancelled) throw new Error('__cancelled__');
            if (stats && stats.type === 'dir') throw new Error('远程已存在同名目录');
            if (stats && stats.type !== 'dir') {
                return confirmDialog({
                    title: '覆盖远程文件',
                    message: '远程已存在 ' + transfer.target + '，是否覆盖？',
                    type: 'warning',
                    confirmText: '覆盖'
                }).then(function (ok) {
                    if (!ok) throw new Error('__skip__');
                });
            }
            return null;
        }).then(function () {
            if (transfer.cancelled) throw new Error('__cancelled__');
            transfer.status = 'reading';
            renderTransfers(browser);
            return readLocalFile(transfer.file);
        }).then(function (bytes) {
            if (transfer.cancelled) throw new Error('__cancelled__');
            if (!bytes.length && transfer.size) throw new Error('读取到的内容为空');

            transfer.status = 'active';
            transfer.startedAt = Date.now();
            transfer.lastAt = 0;
            transfer.lastLoaded = 0;
            transfer.speed = 0;
            renderTransfers(browser);

            var task = session.real.sftpWrite(transfer.target, bytes, function (done, total) {
                if (transfer.status !== 'active' && transfer.status !== 'paused') return;
                transfer.loaded = done;
                if (total && total !== transfer.size) transfer.size = total;
                if (transfer.status === 'active') sampleTransferSpeed(transfer, done);
                scheduleTransferRender(browser);
            });
            transfer.control = task;

            return task.then(function () {
                if (transfer.cancelled) throw new Error('__cancelled__');
                transfer.loaded = transfer.size || bytes.length;
                finishTransfer(transfer, 'done', '');
                noteUploadResult(browser, transfer, 'done');
                renderTransfers(browser);
                refreshBrowserDir(browser, transfer.dir);
            }).catch(function (err) {
                if (transfer.cancelled) {
                    finishTransfer(transfer, 'cancelled', '');
                    noteUploadResult(browser, transfer, 'cancelled');
                } else {
                    finishTransfer(transfer, 'error', err && err.message || '上传失败');
                    noteUploadResult(browser, transfer, 'error');
                }
                renderTransfers(browser);
            });
        }).catch(function (err) {
            if (transfer.cancelled || (err && err.message === '__skip__')) {
                finishTransfer(transfer, 'cancelled', err && err.message === '__skip__' ? '已跳过' : '');
                noteUploadResult(browser, transfer, 'cancelled');
            } else {
                finishTransfer(transfer, 'error', err && err.message || '上传失败');
                noteUploadResult(browser, transfer, 'error');
            }
            renderTransfers(browser);
        });
    }

    // ------------------------------------------------------------ 下载

    function saveLocalFile(name, bytes) {
        var blob = new Blob([bytes], { type: 'application/octet-stream' });
        var url = URL.createObjectURL(blob);
        var link = document.createElement('a');
        link.href = url;
        link.download = name || 'download';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    }

    function downloadFileEntry(browser, entry) {
        var session = browserSession(browser);
        if (!session) {
            toast('请先连接服务器', 'error');
            return;
        }
        if (entry.size > FILE_DOWNLOAD_LIMIT) {
            toast('文件超过 ' + formatBytes(FILE_DOWNLOAD_LIMIT) + '，请使用命令行工具下载', 'error');
            return;
        }

        var target = filePathJoin(browser.path, entry.name);
        fileTransferSeq += 1;
        var transfer = {
            id: 'ft' + fileTransferSeq,
            kind: 'download',
            name: entry.name,
            size: entry.size,
            loaded: 0,
            dir: browser.path,
            target: target,
            sessionId: session.id,
            status: 'active',
            speed: 0,
            message: '',
            control: null,
            cancelled: false,
            noted: false,
            lastAt: 0,
            lastLoaded: 0,
            startedAt: Date.now()
        };
        browser.transfers.push(transfer);
        browser.selectedTransfer = transfer.id;
        renderTransfers(browser);

        session.real.sftpDownload(target, function (done, total) {
            transfer.loaded = done;
            if (total) transfer.size = total;
            sampleTransferSpeed(transfer, done);
            scheduleTransferRender(browser);
        }).then(function (file) {
            transfer.loaded = transfer.size || file.size;
            finishTransfer(transfer, 'done', '');
            renderTransfers(browser);
            setBrowserStatus(browser, '已下载 ' + entry.name + '（' + formatBytes(file.size) + '）', false);
            saveLocalFile(entry.name, file.bytes);
            toast('已开始下载 ' + entry.name, 'success');
        }).catch(function (err) {
            finishTransfer(transfer, 'error', err && err.message || '下载失败');
            renderTransfers(browser);
            setBrowserStatus(browser, err && err.message || '下载失败', true);
            toast('下载失败：' + (err && err.message || '未知错误'), 'error');
        });
    }

    // ------------------------------------------------------------ 新建 / 改名 / 删除

    function newRemoteFile(browser) {
        var session = browserSession(browser);
        if (!session || !browser.path) {
            toast('请先连接服务器并打开远程目录', 'error');
            return;
        }

        openPrompt({
            title: '新建文件',
            label: '文件名',
            placeholder: '例如 notes.md',
            validator: function (value) {
                if (value.indexOf('/') !== -1) {
                    toast('文件名不能包含斜杠', 'error');
                    return false;
                }
                if (browser.entries.some(function (entry) { return entry.name === value; })) {
                    toast('同名文件或目录已存在', 'error');
                    return false;
                }
                return true;
            },
            onConfirm: function (name) {
                var target = filePathJoin(browser.path, name);
                session.real.sftpWrite(target, new Uint8Array(0)).then(function () {
                    toast('已创建 ' + name, 'success');
                    loadBrowserDir(browser, browser.path, { noFallback: true });
                    openEditor(browser, { name: name, type: 'file', size: 0 });
                }).catch(function (err) {
                    toast('创建文件失败：' + (err.message || '未知错误'), 'error');
                });
            }
        });
    }

    function newRemoteDir(browser) {
        var session = browserSession(browser);
        if (!session || !browser.path) {
            toast('请先连接服务器并打开远程目录', 'error');
            return;
        }

        openPrompt({
            title: '新建文件夹',
            label: '文件夹名称',
            placeholder: '例如 logs',
            validator: function (value) {
                if (value.indexOf('/') !== -1) {
                    toast('名称不能包含斜杠', 'error');
                    return false;
                }
                if (browser.entries.some(function (entry) { return entry.name === value; })) {
                    toast('同名文件或目录已存在', 'error');
                    return false;
                }
                return true;
            },
            onConfirm: function (name) {
                var target = filePathJoin(browser.path, name);
                session.real.sftpMkdir(target).then(function () {
                    toast('已创建文件夹 ' + name, 'success');
                    loadBrowserDir(browser, browser.path, { noFallback: true });
                }).catch(function (err) {
                    toast('创建文件夹失败：' + (err.message || '未知错误'), 'error');
                });
            }
        });
    }

    function renameFileEntry(browser, entry) {
        var session = browserSession(browser);
        if (!session) {
            toast('请先连接服务器', 'error');
            return;
        }

        openPrompt({
            title: '重命名',
            label: '新名称',
            value: entry.name,
            validator: function (value) {
                if (value.indexOf('/') !== -1) {
                    toast('名称不能包含斜杠', 'error');
                    return false;
                }
                if (value !== entry.name && browser.entries.some(function (item) { return item.name === value; })) {
                    toast('同名文件或目录已存在', 'error');
                    return false;
                }
                return true;
            },
            onConfirm: function (name) {
                if (name === entry.name) return;
                var from = filePathJoin(browser.path, entry.name);
                var to = filePathJoin(browser.path, name);
                session.real.sftpRename(from, to).then(function () {
                    toast('已重命名为 ' + name, 'success');
                    if (fileEditor.kind === 'remote' && fileEditor.path === from) {
                        fileEditor.path = to;
                        fileEditor.name = name;
                        $('file-editor-name').textContent = name;
                        $('file-editor-path').textContent = to;
                        $('file-editor-path').title = to;
                    }
                    loadBrowserDir(browser, browser.path, { noFallback: true });
                }).catch(function (err) {
                    toast('重命名失败：' + (err.message || '未知错误'), 'error');
                });
            }
        });
    }

    function deleteFileEntry(browser, entry) {
        var session = browserSession(browser);
        if (!session) {
            toast('请先连接服务器', 'error');
            return;
        }

        var target = filePathJoin(browser.path, entry.name);
        var isDir = entry.type === 'dir';

        confirmDialog({
            title: isDir ? '删除远程目录' : '删除远程文件',
            message: '确定删除 ' + target + ' 吗？' +
                (isDir ? '目录及其所有内容会被递归删除，' : '') + '此操作不可撤销。',
            type: 'danger',
            confirmText: '删除'
        }).then(function (ok) {
            if (!ok) return;
            setBrowserStatus(browser, '正在删除 ' + entry.name + '…', false);
            session.real.sftpRemove(target).then(function () {
                toast('已删除 ' + entry.name, 'success');
                if (fileEditor.kind === 'remote' && fileEditor.path === target) {
                    closeModal('ssh-file-editor-modal');
                    resetEditor();
                }
                loadBrowserDir(browser, browser.path, { noFallback: true });
            }).catch(function (err) {
                setBrowserStatus(browser, err.message || '删除失败', true);
                toast('删除失败：' + (err.message || '未知错误'), 'error');
            });
        });
    }

    // ======================================================================
    // 真实 SSH 桥接设置
    // ======================================================================

    function updateBridgeIndicator(message) {
        var dot = els.bridgeDot;
        var row = els.bridgeStatusRow;
        var text = els.bridgeStatusText;
        var status = bridge.status || 'unknown';

        if (dot) {
            dot.className = 'bridge-dot' +
                (status === 'online' ? ' online' :
                    status === 'offline' ? ' offline' :
                        status === 'checking' ? ' checking' : '');
            dot.title = status === 'online' ? '桥接在线' :
                status === 'offline' ? '桥接离线' : '桥接未检测';
        }

        if (row) {
            row.className = 'bridge-status-row' +
                (status === 'online' ? ' online' :
                    status === 'offline' ? ' offline' :
                        status === 'checking' ? ' checking' : '');
        }

        if (text) {
            if (message) text.textContent = message;
            else if (status === 'online') text.textContent = '桥接在线 · ' + bridge.url;
            else if (status === 'checking') text.textContent = '正在检测桥接…';
            else if (status === 'offline') text.textContent = '桥接离线，请先运行 ssh-bridge\\start.bat';
            else if (!bridge.token) text.textContent = '尚未配置访问令牌';
            else text.textContent = '尚未检测'; 
        }
    }

    function openBridgeModal() {
        var url = $('ssh-bridge-url');
        var token = $('ssh-bridge-token');
        if (url) url.value = bridge.url || 'ws://127.0.0.1:8765';
        if (token) {
            token.value = bridge.token || '';
            token.type = 'password';
        }
        var eye = $('btn-ssh-bridge-eye');
        if (eye) eye.innerHTML = '<i class="fa-regular fa-eye"></i>';
        updateBridgeIndicator();
        openModal('ssh-bridge-modal');
        setTimeout(function () {
            if (token) token.focus();
        }, 60);
        if (bridge.token) refreshBridgeStatus();
    }

    function refreshBridgeStatus() {
        if (!bridge.token) {
            bridge.status = 'unconfigured';
            updateBridgeIndicator();
            return;
        }
        if (!(window.MeowSshReal && window.MeowSshReal.probe)) {
            bridge.status = 'offline';
            updateBridgeIndicator('真实终端组件未加载');
            return;
        }

        bridge.status = 'checking';
        updateBridgeIndicator();
        window.MeowSshReal.probe(bridge.url, bridge.token, 2500).then(function () {
            bridge.status = 'online';
            updateBridgeIndicator();
        }).catch(function (err) {
            bridge.status = 'offline';
            updateBridgeIndicator(err && err.message ? err.message : undefined);
        });
    }

    function saveBridgeConfig() {
        var url = String(($('ssh-bridge-url') || {}).value || '').trim();
        var token = String(($('ssh-bridge-token') || {}).value || '').trim();
        var button = $('btn-ssh-bridge-save');

        if (!url) {
            toast('请填写桥接地址', 'error');
            return;
        }
        if (!token) {
            toast('请填写访问令牌', 'error');
            return;
        }
        if (!(window.MeowSshReal && window.MeowSshReal.probe)) {
            toast('真实终端组件未加载，请刷新页面', 'error');
            return;
        }

        try {
            window.MeowSshReal.buildWsUrl(url, token);
        } catch (err) {
            toast(err.message, 'error');
            return;
        }

        if (button) button.disabled = true;
        bridge.status = 'checking';
        updateBridgeIndicator('正在测试桥接…');

        window.MeowSshReal.probe(url, token, 3500).then(function () {
            bridge.url = url;
            bridge.token = token;
            bridge.status = 'online';
            saveBridge();
            resetLocalBridge();
            updateBridgeIndicator();
            toast('桥接连接成功，已保存', 'success');
            setTimeout(function () { closeModal('ssh-bridge-modal'); }, 350);
        }).catch(function (err) {
            bridge.status = 'offline';
            updateBridgeIndicator(err && err.message ? err.message : undefined);
            toast('桥接连接失败：' + (err && err.message ? err.message : '未知错误'), 'error');
        }).then(function () {
            if (button) button.disabled = false;
        });
    }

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
            localFavorites: normalizeLocalFavorites(savedUi.localFavorites)
        };
    }

    function init() {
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
})();
