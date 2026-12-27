/* workbench-ssh-transfers.js — 文件传输队列、上传与下载
   工作台 SSH 功能模块，按 views/workbench.html 中的顺序加载。
*/

'use strict';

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
            refreshFileBrowsersForPaths(session.id, [target]);
        }).catch(function (err) {
            setBrowserStatus(browser, err.message || '删除失败', true);
            toast('删除失败：' + (err.message || '未知错误'), 'error');
        });
    });
}
