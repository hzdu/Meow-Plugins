/* workbench-ssh.js — 核心状态、存储与多面板停靠布局
   工作台 SSH 功能模块，按 views/workbench.html 中的顺序加载。
*/

'use strict';

var view = document.getElementById('view-ssh');

var STORE_KEY = 'meow_ssh_workspace_v1';
var UI_KEY = 'meow_ssh_ui_v1';
var BRIDGE_KEY = 'meow_ssh_bridge_v1';

var PANEL_KEYS = ['servers', 'local', 'files', 'commands', 'notebooks'];
var SIDEBAR_VIEWS = PANEL_KEYS;
var PANEL_NAMES = { servers: '服务器', local: '本地文件', files: '远程文件', commands: '常用命令', notebooks: '记事本' };
var SIDEBAR_DOCKS = ['left', 'right', 'top', 'bottom'];
var DOCK_DEFAULT_SIZE = { left: 280, right: 280, top: 280, bottom: 280 };
var DOCK_MIN_SIZE = { left: 200, right: 200, top: 180, bottom: 180 };
var DOCK_MAX_SIZE = { left: 520, right: 520, top: 480, bottom: 480 };
var FLOAT_DEFAULT_SIZE = {
    servers: { width: 360, height: 520 },
    local: { width: 420, height: 560 },
    files: { width: 440, height: 560 },
    commands: { width: 380, height: 500 },
    notebooks: { width: 420, height: 520 }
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
        commands: { open: false, dock: 'left', floating: false, floatRect: null, grow: 1 },
        notebooks: { open: false, dock: 'left', floating: false, floatRect: null, grow: 1 }
    },
    dockOrder: { left: PANEL_KEYS.slice(), right: [], top: [], bottom: [] },
    dockSizes: { left: 280, right: 280, top: 280, bottom: 280 },
    sidebarCollapsed: false,
    localShowHidden: false,
    localFavorites: [],
    remoteFavorites: {}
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
    if (key === 'notebooks') return $('ssh-notebooks');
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
        if (!files.open) {
            if (files.autoLoad) cancelBrowserDirLoad(files);
            hideFileContextMenu(files);
            files.els.pathMenu.hidePopover();
        }
    }
    if (!isPanelVisible('local')) {
        hideLocalContextMenu();
        if (localFavoritesWindow.visible) closeLocalFavoritesWindow();
    }
    if (!isPanelVisible('files')) {
        var remoteFavoriteOwner = typeof fileBrowserById === 'function' &&
            typeof remoteFavoritesWindow !== 'undefined' && remoteFavoritesWindow.visible
            ? fileBrowserById(remoteFavoritesWindow.browserId) : null;
        if ((!remoteFavoriteOwner || remoteFavoriteOwner.docked) &&
            typeof closeRemoteFavoritesWindow === 'function') {
            closeRemoteFavoritesWindow();
        }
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
