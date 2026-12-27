/* workbench-ssh-servers.js — 服务器、常用命令与导入同步
   工作台 SSH 功能模块，按 views/workbench.html 中的顺序加载。
*/

'use strict';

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
