// ssh-real.js — 真实 SSH 终端（xterm.js + 本地 WebSocket 桥接）
// 浏览器扩展不能直接建立 SSH TCP 连接；本文件只负责终端渲染和桥接协议。

(function () {
    'use strict';

    if (!window.Terminal) {
        console.warn('Meow: xterm.js 未加载，真实 SSH 终端不可用');
        return;
    }

    function base64ToBytes(base64) {
        var binary = atob(base64 || '');
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    }

    function bytesToBase64(bytes) {
        var chunk = 0x8000;
        var parts = [];
        for (var i = 0; i < bytes.length; i += chunk) {
            var slice = bytes.subarray(i, Math.min(i + chunk, bytes.length));
            parts.push(String.fromCharCode.apply(null, slice));
        }
        return btoa(parts.join(''));
    }

    function concatBytes(parts, total) {
        var size = total;
        if (typeof size !== 'number' || !(size >= 0)) {
            size = 0;
            for (var i = 0; i < parts.length; i++) size += parts[i].length;
        }
        var out = new Uint8Array(size);
        var offset = 0;
        for (var j = 0; j < parts.length; j++) {
            out.set(parts[j], offset);
            offset += parts[j].length;
        }
        return out.subarray(0, offset);
    }

    // 分片大小要与桥接端的 HTTP 消息上限匹配：192KB 原文 base64 后约 256KB。
    var SFTP_CHUNK_BYTES = 192 * 1024;

    function buildWsUrl(base, token) {
        var url;
        try {
            url = new URL(String(base || '').trim());
        } catch (e) {
            throw new Error('桥接地址格式无效');
        }
        if (url.protocol === 'http:') url.protocol = 'ws:';
        else if (url.protocol === 'https:') url.protocol = 'wss:';
        else if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
            throw new Error('桥接地址必须以 ws:// 或 wss:// 开头');
        }
        if (!url.pathname || url.pathname === '/') url.pathname = '/ws';
        url.searchParams.set('token', token || '');
        return url.toString();
    }

    // 终端目录来源的优先级：OSC 7 最可靠，其次是 shell 提示符，最后是窗口标题。
    // 有些服务器（例如 CyberPanel）只在登录时设置一次标题，之后 cd 不会更新标题，
    // 因此不能让标题覆盖从提示符解析出的目录。
    function cwdSourceRank(source) {
        if (source === 'osc7') return 3;
        if (source === 'prompt') return 2;
        if (source === 'title') return 1;
        return 0;
    }

    function normalizeCwd(value) {
        var text = String(value == null ? '' : value).replace(/[\r\n]/g, '').trim();
        if (!text || text.length > 4096) return '';
        if (text.charAt(0) === '~' || text.charAt(0) === '/') return text;
        if (/^[A-Za-z]:[\\/]/.test(text)) return text;
        return '';
    }

    function cwdFromOsc7(data) {
        var text = String(data || '');
        var match = /^file:\/\/[^\/]*(\/.*)$/.exec(text);
        if (!match) return '';
        var value = match[1];
        try { value = decodeURIComponent(value); } catch (e) { /* keep raw */ }
        return normalizeCwd(value);
    }

    function cwdFromTitle(title) {
        var text = String(title || '').trim();
        if (!text) return '';
        var colon = text.lastIndexOf(':');
        var candidate = (colon >= 0 ? text.slice(colon + 1) : text).trim();
        candidate = candidate
            .replace(/\s+\([^)]*\)\s*$/, '')
            .replace(/\s+-\s+.*$/, '')
            .replace(/[#$%*]+\s*$/, '')
            .trim();
        return normalizeCwd(candidate);
    }

    function cwdFromPrompt(text) {
        text = String(text || '').trim();
        // 只有包含 user@host 的典型 shell 提示符才解析，避免把普通输出误认为是目录。
        if (text.indexOf('@') === -1) return '';

        var end = /[#$%\u276f\u279c](?=\s|$)/.exec(text);
        if (!end) return '';

        var prefix = text.slice(0, end.index).replace(/[\])}]+\s*$/, '').trim();
        var colon = prefix.lastIndexOf(':');
        if (colon >= 0) {
            var candidate = prefix.slice(colon + 1).trim();
            candidate = candidate
                .replace(/\s+\([^)]*\)\s*$/, '')
                .replace(/\s+-\s+.*$/, '')
                .replace(/[\])}]+$/, '')
                .trim();
            var fromColon = normalizeCwd(candidate);
            if (fromColon) return fromColon;
        }

        var parts = prefix.split(/\s+/);
        for (var i = parts.length - 1; i >= 0; i--) {
            var token = parts[i]
                .replace(/^[\[({]+/, '')
                .replace(/[\])}]+$/, '');
            var value = normalizeCwd(token);
            if (value) return value;
        }
        return '';
    }

    // xterm 默认把按下位置四舍五入到最近的字符中心。鼠标落在字符右半边时，
    // 选区起点会跳到下一个字符，复制长命令时就会少掉首字符。这里在拖选结束后
    // 根据真实按下/松开位置重新计算一次选区，确保首尾字符都被包含；不改变
    // xterm 的鼠标上报和普通单击行为。
    function installSelectionCorrection(term) {
        if (!term || !term.element) return null;
        var screen = term.element.querySelector('.xterm-screen');
        if (!screen) return null;
        var drag = null;
        var applyTimer = null;

        function pointToCell(event, isEnd) {
            var render = term._core && term._core._renderService;
            var dims = render && render.dimensions && render.dimensions.css;
            var cell = dims && dims.cell;
            if (!cell || !(cell.width > 0) || !(cell.height > 0)) return null;
            var rect = screen.getBoundingClientRect();
            var style = window.getComputedStyle(screen);
            var padLeft = parseFloat(style.paddingLeft) || 0;
            var padTop = parseFloat(style.paddingTop) || 0;
            var maxCol = isEnd ? term.cols : term.cols - 1;
            var rawCol = Math.floor((event.clientX - rect.left - padLeft + 0.5) / cell.width);
            var rawRow = Math.floor((event.clientY - rect.top - padTop + 0.5) / cell.height);
            var viewportY = term.buffer && term.buffer.active ? (term.buffer.active.viewportY || 0) : 0;
            return {
                col: Math.min(Math.max(rawCol, 0), maxCol),
                row: Math.min(Math.max(rawRow, 0), term.rows - 1) + viewportY
            };
        }

        function removeDocumentListeners() {
            document.removeEventListener('mousemove', onMove, true);
            document.removeEventListener('mouseup', onUp, true);
        }

        function onMove(event) {
            if (!drag) return;
            var point = pointToCell(event, true);
            if (point) {
                drag.moved = true;
                drag.end = point;
            }
        }

        function onUp(event) {
            if (!drag) return;
            var current = drag;
            drag = null;
            removeDocumentListeners();
            var point = pointToCell(event, true);
            if (point) current.end = point;
            if (!current.moved) return;
            var viewportY = term.buffer && term.buffer.active ? (term.buffer.active.viewportY || 0) : 0;
            // 拖动触发自动滚动时不覆盖 xterm 已经选中的跨屏范围。
            if (viewportY !== current.viewportY) return;
            var rect = screen.getBoundingClientRect();
            if (event.clientY < rect.top || event.clientY > rect.bottom) return;
            applyTimer = setTimeout(function () {
                applyTimer = null;
                var a = current.start;
                var b = current.end;
                var forward = b.row > a.row || (b.row === a.row && b.col >= a.col);
                var start = forward ? a : b;
                var end = forward ? b : a;
                var endCol = Math.min(end.col + 1, term.cols);
                var length = (end.row - start.row) * term.cols + (endCol - start.col);
                if (length > 0) term.select(start.col, start.row, length);
            }, 0);
        }

        function onDown(event) {
            if (event.button !== 0 || event.detail !== 1 || event.shiftKey || event.altKey) {
                drag = null;
                return;
            }
            if (term.modes && term.modes.mouseTrackingMode !== 'none') {
                drag = null;
                return;
            }
            if (applyTimer) {
                clearTimeout(applyTimer);
                applyTimer = null;
            }
            var point = pointToCell(event, false);
            if (!point) {
                drag = null;
                return;
            }
            var viewportY = term.buffer && term.buffer.active ? (term.buffer.active.viewportY || 0) : 0;
            drag = { start: point, end: point, moved: false, viewportY: viewportY };
            document.addEventListener('mousemove', onMove, true);
            document.addEventListener('mouseup', onUp, true);
        }

        screen.addEventListener('mousedown', onDown, false);

        return {
            dispose: function () {
                screen.removeEventListener('mousedown', onDown, false);
                drag = null;
                removeDocumentListeners();
                if (applyTimer) {
                    clearTimeout(applyTimer);
                    applyTimer = null;
                }
            }
        };
    }

    function probe(url, token, timeoutMs) {
        return new Promise(function (resolve, reject) {
            var ws;
            var done = false;
            var timer = setTimeout(function () {
                finish(false, '连接桥接超时，请确认 bridge.js 正在运行');
            }, timeoutMs || 2500);

            function finish(ok, message) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                try {
                    if (ws) ws.close();
                } catch (e) { /* ignore */ }
                if (ok) resolve(true);
                else reject(new Error(message || '无法连接桥接'));
            }

            try {
                ws = new WebSocket(buildWsUrl(url, token));
            } catch (err) {
                finish(false, err.message);
                return;
            }

            ws.onopen = function () { finish(true); };
            ws.onerror = function () { finish(false, '桥接未启动、地址错误或令牌不正确'); };
            ws.onclose = function (event) {
                if (done) return;
                finish(false, event && event.code === 1006
                    ? '桥接未启动、地址错误或令牌不正确'
                    : '桥接拒绝连接');
            };
        });
    }

    function createSession(container, options) {
        options = options || {};
        var wrapper = document.createElement('div');
        wrapper.className = 'real-term-instance';
        container.appendChild(wrapper);

        var term = new window.Terminal({
            cursorBlink: true,
            cursorStyle: 'bar',
            fontFamily: '"Cascadia Mono", "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace',
            fontSize: 12.5,
            lineHeight: 1.3,
            letterSpacing: 0,
            scrollback: 6000,
            convertEol: false,
            allowProposedApi: true,
            theme: {
                background: '#0a0e16',
                foreground: '#dbe4ff',
                cursor: '#a78bfa',
                cursorAccent: '#0a0e16',
                selectionBackground: 'rgba(129, 140, 248, 0.35)',
                black: '#1b2233',
                red: '#fb7185',
                green: '#4ade80',
                yellow: '#fbbf24',
                blue: '#60a5fa',
                magenta: '#c084fc',
                cyan: '#22d3ee',
                white: '#dbe4ff',
                brightBlack: '#64748b',
                brightRed: '#fda4af',
                brightGreen: '#86efac',
                brightYellow: '#fde68a',
                brightBlue: '#93c5fd',
                brightMagenta: '#d8b4fe',
                brightCyan: '#67e8f9',
                brightWhite: '#f8fafc'
            }
        });

        var fitAddon = null;
        if (window.FitAddon && window.FitAddon.FitAddon) {
            fitAddon = new window.FitAddon.FitAddon();
            term.loadAddon(fitAddon);
        }

        term.open(wrapper);
        if (term.element) term.element.classList.add('meow-xterm');
        var selectionFix = installSelectionCorrection(term);

        var ws = null;
        var sessionId = options.id || ('real_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7));
        var disposed = false;
        var connected = false;
        var intentionallyClosed = false;
        var closeNotified = false;
        var pendingError = null;
        var connectTimer = null;
        var cwd = '';
        var cwdSource = '';
        var cwdScanTimer = null;
        var cwdOscHandler = null;
        var cwdTitleListener = null;
        var cwdWriteListener = null;

        var sftpSeq = 0;
        var sftpRequests = new Map();
        var sftpStreams = new Map();
        var localUploads = new Map();

        function nextSftpId() {
            sftpSeq += 1;
            return 'sf' + sftpSeq.toString(36) + Math.random().toString(36).slice(2, 6);
        }

        function nextSftpToken() {
            return 'tk' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        }

        function settleSftp(reason) {
            var err = new Error(reason || 'SSH 会话已断开。');
            sftpRequests.forEach(function (entry) {
                clearTimeout(entry.timer);
                try { entry.reject(err); } catch (e) { /* ignore */ }
            });
            sftpRequests.clear();
            sftpStreams.forEach(function (entry) {
                clearTimeout(entry.timer);
                try { if (entry.onError) entry.onError({ message: err.message }); } catch (e) { /* ignore */ }
            });
            sftpStreams.clear();
            localUploads.forEach(function (entry) {
                if (entry.reject) entry.reject(new Error(reason || 'SSH 会话已断开。'));
            });
            localUploads.clear();
        }

        function sftpRequest(payload, timeoutMs) {
            return new Promise(function (resolve, reject) {
                if (!connected) {
                    reject(new Error('SSH 会话未连接。'));
                    return;
                }
                var reqId = nextSftpId();
                var timer = setTimeout(function () {
                    sftpRequests.delete(reqId);
                    var removing = payload.op === 'delete' || payload.op === 'delete-dir';
                    reject(new Error(removing ? '删除超时，请刷新目录确认结果。' : '远程文件操作超时，请重试。'));
                }, timeoutMs || 30000);
                sftpRequests.set(reqId, { resolve: resolve, reject: reject, timer: timer });

                var message = { type: 'sftp', id: sessionId, reqId: reqId };
                Object.keys(payload || {}).forEach(function (key) {
                    message[key] = payload[key];
                });
                if (!sendJson(message)) {
                    clearTimeout(timer);
                    sftpRequests.delete(reqId);
                    reject(new Error('桥接连接已断开。'));
                }
            });
        }

        function sftpAbort(token) {
            sendJson({ type: 'sftp', id: sessionId, reqId: nextSftpId(), op: 'put-abort', token: token });
        }

        function setCwd(next, source) {
            var value = normalizeCwd(next);
            if (!value) return;
            var rank = cwdSourceRank(source);
            var currentRank = cwdSourceRank(cwdSource);
            if (rank < currentRank) return;
            if (value === cwd) {
                if (rank > currentRank) cwdSource = source;
                return;
            }
            cwd = value;
            cwdSource = source;
            if (options.onCwd) {
                try { options.onCwd(cwd, source); } catch (e) { /* ignore */ }
            }
        }

        function scanPromptCwd() {
            if (disposed || !connected) return;
            try {
                var buffer = term.buffer.active;
                if (!buffer || (buffer.type && buffer.type !== 'normal')) return;
                var line = buffer.getLine(buffer.baseY + buffer.cursorY);
                if (!line) return;
                var value = cwdFromPrompt(line.translateToString(true));
                if (value) setCwd(value, 'prompt');
            } catch (e) { /* terminal not ready */ }
        }

        function scheduleCwdScan() {
            if (disposed || cwdScanTimer) return;
            cwdScanTimer = setTimeout(function () {
                cwdScanTimer = null;
                scanPromptCwd();
            }, 60);
        }

        if (term.parser && typeof term.parser.registerOscHandler === 'function') {
            try {
                cwdOscHandler = term.parser.registerOscHandler(7, function (data) {
                    var value = cwdFromOsc7(data);
                    if (value) setCwd(value, 'osc7');
                    return true;
                });
            } catch (e) { /* optional API */ }
        }

        if (typeof term.onTitleChange === 'function') {
            cwdTitleListener = term.onTitleChange(function (title) {
                var value = cwdFromTitle(title);
                if (value) setCwd(value, 'title');
            });
        }

        if (typeof term.onWriteParsed === 'function') {
            cwdWriteListener = term.onWriteParsed(scheduleCwdScan);
        }

        function isOpen() {
            return ws && ws.readyState === WebSocket.OPEN;
        }

        function sendJson(payload) {
            if (!isOpen()) return false;
            try {
                ws.send(JSON.stringify(payload));
                return true;
            } catch (e) {
                return false;
            }
        }

        function sendResize() {
            if (!connected) return;
            sendJson({ type: 'resize', id: sessionId, cols: term.cols, rows: term.rows });
        }

        function clearConnectTimer() {
            if (connectTimer) {
                clearTimeout(connectTimer);
                connectTimer = null;
            }
        }

        function fit() {
            if (!fitAddon || disposed) return;
            if (!wrapper.clientWidth || !wrapper.clientHeight) return;
            try {
                fitAddon.fit();
                sendResize();
            } catch (e) { /* hidden or not measurable */ }
        }

        function writeNotice(text, color) {
            var esc = color || '33';
            term.write('\r\n\x1b[' + esc + 'm' + String(text).replace(/\r?\n/g, '\r\n') + '\x1b[0m\r\n');
        }

        term.onData(function (data) {
            if (!connected) return;
            sendJson({ type: 'input', id: sessionId, data: data });
        });

        function legacyCopyTerminalText(text) {
            var area = document.createElement('textarea');
            area.value = text;
            area.setAttribute('readonly', '');
            area.style.position = 'fixed';
            area.style.left = '-9999px';
            area.style.top = '0';
            document.body.appendChild(area);
            area.select();
            area.setSelectionRange(0, area.value.length);
            var copied = false;
            try { copied = document.execCommand('copy'); } catch (e) { /* clipboard unavailable */ }
            if (area.parentNode) area.parentNode.removeChild(area);
            return copied;
        }

        function copyTerminalSelection() {
            var selection = term.getSelection();
            if (!selection) return;
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                try {
                    Promise.resolve(navigator.clipboard.writeText(selection)).catch(function () {
                        legacyCopyTerminalText(selection);
                    });
                    return;
                } catch (e) { /* try the legacy clipboard API */ }
            }
            legacyCopyTerminalText(selection);
        }

        function pasteClipboardText() {
            if (!connected || !navigator.clipboard || typeof navigator.clipboard.readText !== 'function') return;
            try {
                Promise.resolve(navigator.clipboard.readText()).then(function (text) {
                    if (!disposed && connected && text) term.paste(text);
                }).catch(function () { /* clipboard read may be denied by the browser */ });
            } catch (e) { /* clipboard read may be unavailable */ }
        }

        function handleTerminalKeyEvent(event) {
            if (!event || event.type !== 'keydown') return true;
            if (event.key !== 'Insert' && event.code !== 'Insert' && event.keyCode !== 45) return true;

            var plainModifiers = !event.altKey && !event.metaKey;
            if (event.ctrlKey && !event.shiftKey && plainModifiers) {
                if (event.preventDefault) event.preventDefault();
                if (!event.repeat) copyTerminalSelection();
                return false;
            }
            if (event.shiftKey && !event.ctrlKey && plainModifiers) {
                if (event.preventDefault) event.preventDefault();
                if (!event.repeat) pasteClipboardText();
                return false;
            }
            return true;
        }

        if (typeof term.attachCustomKeyEventHandler === 'function') {
            term.attachCustomKeyEventHandler(handleTerminalKeyEvent);
        } else if (term.element) {
            term.element.addEventListener('keydown', function (event) {
                if (handleTerminalKeyEvent(event) === false) {
                    event.preventDefault();
                    event.stopPropagation();
                }
            }, true);
        }

        term.onResize(function () {
            sendResize();
        });

        var resizeObserver = null;
        if (window.ResizeObserver) {
            resizeObserver = new ResizeObserver(function () {
                if (wrapper.classList.contains('active')) fit();
            });
            resizeObserver.observe(wrapper);
        }

        function connect(config) {
            if (disposed) return;
            var url;
            try {
                url = buildWsUrl(config.url, config.token);
            } catch (err) {
                if (options.onError) options.onError(err.message);
                return;
            }

            closeNotified = false;
            pendingError = null;
            if (options.onStatus) options.onStatus('connecting');

            if (connectTimer) clearTimeout(connectTimer);
            connectTimer = setTimeout(function () {
                if (disposed || connected || pendingError) return;
                pendingError = '无法建立到本地 SSH 桥接的连接。请确认 bridge.js 正在运行，且当前页面不是以 file:// 直接打开。';
                if (options.onStatus) options.onStatus('error');
                writeNotice(pendingError, '31');
                if (options.onError) options.onError(pendingError);
                try { if (ws) ws.close(); } catch (e) { /* ignore */ }
            }, 12000);
            try {
                ws = new WebSocket(url);
            } catch (err) {
                if (options.onError) options.onError(err.message);
                return;
            }

            ws.onopen = function () {
                sendJson({
                    type: 'connect',
                    id: sessionId,
                    host: config.host,
                    port: config.port,
                    username: config.username,
                    password: config.password,
                    cols: term.cols || 80,
                    rows: term.rows || 24
                });
            };

            ws.onmessage = function (event) {
                var msg;
                try {
                    msg = JSON.parse(event.data);
                } catch (e) {
                    return;
                }
                if (!msg || msg.id && msg.id !== sessionId) return;

                if (msg.type === 'ready') {
                    if (disposed) return;
                    if (connectTimer) clearTimeout(connectTimer);
                    connected = true;
                    if (options.onStatus) options.onStatus('connected');
                    if (options.onReady) options.onReady();
                    setTimeout(function () {
                        fit();
                        focus();
                        scanPromptCwd();
                    }, 30);
                } else if (msg.type === 'data') {
                    if (disposed) return;
                    try {
                        term.write(base64ToBytes(msg.data));
                    } catch (e) {
                        term.write(String(msg.data || ''));
                    }
                } else if (msg.type === 'hostkey') {
                    if (options.onHostKey) options.onHostKey(msg);
                } else if (msg.type === 'sftp-ok') {
                    var request = sftpRequests.get(msg.reqId);
                    if (!request) return;
                    clearTimeout(request.timer);
                    sftpRequests.delete(msg.reqId);
                    request.resolve(msg);
                } else if (msg.type === 'sftp-error') {
                    var failed = sftpRequests.get(msg.reqId);
                    if (failed) {
                        clearTimeout(failed.timer);
                        sftpRequests.delete(msg.reqId);
                        failed.reject(new Error(msg.message || '远程文件操作失败。'));
                        return;
                    }
                    var stream = sftpStreams.get(msg.token);
                    if (stream) {
                        sftpStreams.delete(msg.token);
                        clearTimeout(stream.timer);
                        if (stream.onError) stream.onError(msg);
                    }
                } else if (msg.type === 'sftp-chunk') {
                    var target = sftpStreams.get(msg.token);
                    if (target && target.onChunk) target.onChunk(msg);
                } else if (msg.type === 'local-upload-progress') {
                    var localUpload = localUploads.get(msg.token);
                    if (localUpload && localUpload.onProgress) {
                        try { localUpload.onProgress(msg); } catch (e) { /* ignore */ }
                    }
                } else if (msg.type === 'local-upload-done') {
                    var finishedUpload = localUploads.get(msg.token);
                    if (!finishedUpload) return;
                    finishedUpload.resolve({
                        target: msg.target,
                        files: msg.files,
                        bytes: msg.bytes,
                        skipped: msg.skipped
                    });
                } else if (msg.type === 'local-upload-error') {
                    var failedUpload = localUploads.get(msg.token);
                    if (!failedUpload) return;
                    var uploadError = new Error(msg.message || '本地文件上传失败。');
                    uploadError.cancelled = !!msg.cancelled;
                    failedUpload.reject(uploadError);
                } else if (msg.type === 'error') {
                    pendingError = msg.message || 'SSH 连接失败';
                    clearConnectTimer();
                    if (options.onStatus) options.onStatus('error');
                    writeNotice(pendingError, '31');
                    if (options.onError) options.onError(pendingError);
                } else if (msg.type === 'closed') {
                    connected = false;
                    clearConnectTimer();
                    settleSftp('SSH 会话已断开。');
                    if (intentionallyClosed || closeNotified) return;
                    closeNotified = true;
                    if (options.onStatus) options.onStatus('closed');
                    writeNotice('SSH 会话已断开。', '33');
                    if (options.onClose) options.onClose();
                }
            };

            ws.onerror = function () {
                if (disposed || intentionallyClosed) return;
                if (connectTimer) clearTimeout(connectTimer);
                if (!pendingError) {
                    pendingError = '无法连接本地 SSH 桥接，请确认 bridge.js 正在运行，地址和令牌正确。';
                    if (options.onStatus) options.onStatus('error');
                    writeNotice(pendingError, '31');
                    if (options.onError) options.onError(pendingError);
                }
            };

            ws.onclose = function (event) {
                connected = false;
                clearConnectTimer();
                settleSftp('桥接连接已断开。');
                if (disposed || intentionallyClosed || closeNotified) return;
                if (options.onStatus) options.onStatus('closed');
                if (event && event.code !== 1000 && !pendingError) {
                    pendingError = '桥接连接已断开（code ' + event.code + '）。';
                    writeNotice(pendingError, '31');
                    if (options.onError) options.onError(pendingError);
                } else {
                    closeNotified = true;
                    if (options.onClose) options.onClose();
                }
            };
        }

        function setActive(active) {
            wrapper.classList.toggle('active', !!active);
            if (active) {
                setTimeout(fit, 20);
            }
        }

        function send(text) {
            if (!connected || !text) return;
            sendJson({ type: 'input', id: sessionId, data: String(text) });
        }

        function sendLine(text) {
            send(String(text || '').replace(/\r?\n/g, '\r') + '\r');
        }

        function paste(text) {
            if (!connected) return;
            term.paste(String(text || ''));
            focus();
        }

        // ==================================================================
        // SFTP：远程文件浏览 / 上传 / 下载 / 在线编辑
        // ==================================================================

        function sftpRealpath(path) {
            var value = String(path == null ? '' : path).trim();
            // '~' 是 shell 语法，SFTP 服务端不会展开；先解析登录目录再拼接。
            if (!value || value === '~' || value.indexOf('~/') === 0) {
                var rest = value.indexOf('~/') === 0 ? value.slice(2) : '';
                return sftpRequest({ op: 'realpath', path: '.' }, 15000).then(function (msg) {
                    var home = msg.path || '/';
                    if (!rest) return home;
                    return home.replace(/\/+$/, '') + '/' + rest;
                });
            }
            return sftpRequest({ op: 'realpath', path: value }, 15000).then(function (msg) {
                return msg.path || value;
            });
        }

        function sftpList(path) {
            return sftpRequest({ op: 'list', path: path }, 20000).then(function (msg) {
                return { path: msg.path || path, entries: msg.entries || [] };
            });
        }

        function sftpStat(path) {
            return sftpRequest({ op: 'stat', path: path }, 15000).then(function (msg) {
                return {
                    path: msg.path || path,
                    size: msg.size || 0,
                    mtime: msg.mtime || 0,
                    type: msg.type || 'file'
                };
            });
        }

        function sftpRead(path, maxBytes) {
            return sftpRequest({ op: 'read', path: path, maxBytes: maxBytes || 0 }, 60000).then(function (msg) {
                var bytes = base64ToBytes(msg.data);
                return {
                    path: msg.path || path,
                    bytes: bytes,
                    size: typeof msg.size === 'number' ? msg.size : bytes.length,
                    mtime: msg.mtime || 0
                };
            });
        }

        // 返回的 Promise 额外带有 pause()/resume()/cancel()/progress()，
        // 供上传队列实现单文件暂停、继续与取消。
        function sftpWrite(path, bytes, onProgress, exclusive) {
            var data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
            var total = data.length;
            var token = nextSftpToken();
            var offset = 0;
            var paused = false;
            var cancelled = false;
            var waiters = [];

            function releaseWaiters() {
                var list = waiters;
                waiters = [];
                for (var i = 0; i < list.length; i++) {
                    try { list[i](); } catch (e) { /* ignore */ }
                }
            }

            function checkpoint() {
                if (cancelled) return Promise.reject(new Error('__cancelled__'));
                if (!paused) return Promise.resolve();
                return new Promise(function (resolve) {
                    waiters.push(resolve);
                }).then(checkpoint);
            }

            function sendChunk() {
                if (cancelled) return Promise.reject(new Error('__cancelled__'));
                if (offset >= total) return Promise.resolve();
                return checkpoint().then(function () {
                    if (cancelled) throw new Error('__cancelled__');
                    if (offset >= total) return null;
                    var end = Math.min(offset + SFTP_CHUNK_BYTES, total);
                    var payload = { op: 'put-chunk', token: token, data: bytesToBase64(data.subarray(offset, end)) };
                    offset = end;
                    return sftpRequest(payload, 60000).then(function () {
                        if (onProgress) {
                            try { onProgress(offset, total); } catch (e) { /* ignore */ }
                        }
                        return sendChunk();
                    });
                });
            }

            var task = sftpRequest({ op: 'put-start', token: token, path: path, size: total, exclusive: !!exclusive }, 30000)
                .then(sendChunk)
                .then(function () {
                    if (cancelled) throw new Error('__cancelled__');
                    return sftpRequest({ op: 'put-end', token: token }, 180000);
                })
                .then(function (msg) {
                    return { path: msg.path || path, size: total };
                })
                .catch(function (err) {
                    if (!cancelled) sftpAbort(token);
                    throw err;
                });

            task.pause = function () {
                if (cancelled || paused) return false;
                paused = true;
                return true;
            };
            task.resume = function () {
                if (cancelled || !paused) return false;
                paused = false;
                releaseWaiters();
                return true;
            };
            task.cancel = function () {
                if (cancelled) return false;
                cancelled = true;
                releaseWaiters();
                sftpAbort(token);
                return true;
            };
            task.progress = function () {
                return { loaded: offset, total: total };
            };
            return task;
        }

        function sftpWriteExclusive(path, bytes, onProgress) {
            return sftpWrite(path, bytes, onProgress, true);
        }

        // 本地文件 → 远程目录：由桥接直接读取本地文件并流式写入 SFTP，
        // 大文件不需要先塞进浏览器内存。onProgress 会收到扫描 / 复制阶段。
        function sftpUploadLocal(localPath, remoteDir, options) {
            options = options || {};
            var token = nextSftpToken();
            var task = {
                token: token,
                cancelled: false,
                settled: false,
                onProgress: typeof options.onProgress === 'function' ? options.onProgress : null,
                meta: null
            };

            task.promise = new Promise(function (resolve, reject) {
                task.resolve = function (value) {
                    if (task.settled) return;
                    task.settled = true;
                    localUploads.delete(token);
                    resolve(value);
                };
                task.reject = function (err) {
                    if (task.settled) return;
                    task.settled = true;
                    localUploads.delete(token);
                    reject(err);
                };

                if (!connected) {
                    task.reject(new Error('SSH 会话未连接。'));
                    return;
                }

                sftpRequest({
                    op: 'put-local',
                    token: token,
                    path: localPath,
                    target: remoteDir,
                    overwrite: !!options.overwrite
                }, 20000).then(function (msg) {
                    if (task.cancelled) {
                        sendJson({
                            type: 'sftp',
                            id: sessionId,
                            reqId: nextSftpId(),
                            op: 'put-local-cancel',
                            token: token
                        });
                        task.reject(new Error('__cancelled__'));
                        return;
                    }
                    task.meta = msg;
                    localUploads.set(token, task);
                    if (task.onProgress) {
                        try {
                            task.onProgress({
                                phase: 'scanning',
                                written: 0,
                                total: 0,
                                files: 0,
                                doneFiles: 0,
                                current: ''
                            });
                        } catch (e) { /* ignore */ }
                    }
                }).catch(function (err) {
                    var message = String(err && err.message || '本地文件上传失败。');
                    if (/超时/.test(message)) {
                        message = '桥接没有响应本地文件上传，请更新并重启 SSH 桥接后重试。';
                        sendJson({
                            type: 'sftp',
                            id: sessionId,
                            reqId: nextSftpId(),
                            op: 'put-local-cancel',
                            token: token
                        });
                    }
                    task.reject(new Error(message));
                });
            });

            task.cancel = function () {
                if (task.settled || task.cancelled) return;
                task.cancelled = true;
                sendJson({
                    type: 'sftp',
                    id: sessionId,
                    reqId: nextSftpId(),
                    op: 'put-local-cancel',
                    token: token
                });
            };

            return task;
        }

        function sftpDownload(path, onProgress, maxBytes) {
            var token = nextSftpToken();

            return new Promise(function (resolve, reject) {
                var chunks = [];
                var received = 0;
                var total = 0;
                var timer = null;
                var done = false;

                function cleanup() {
                    done = true;
                    if (timer) clearTimeout(timer);
                    sftpStreams.delete(token);
                }

                function fail(message) {
                    if (done) return;
                    cleanup();
                    reject(new Error(message || '下载失败。'));
                }

                function arm() {
                    if (timer) clearTimeout(timer);
                    timer = setTimeout(function () {
                        fail('下载超时，请检查网络后重试。');
                    }, 60000);
                }

                sftpStreams.set(token, {
                    onChunk: function (msg) {
                        if (done) return;
                        arm();
                        var bytes = base64ToBytes(msg.data);
                        chunks.push(bytes);
                        received += bytes.length;
                        if (onProgress) {
                            try { onProgress(received, total); } catch (e) { /* ignore */ }
                        }
                        sendJson({ type: 'sftp', id: sessionId, reqId: nextSftpId(), op: 'get-ack', token: token });
                        if (msg.last) {
                            cleanup();
                            resolve({ path: path, bytes: concatBytes(chunks, received), size: received });
                        }
                    },
                    onError: function (msg) {
                        fail(msg && msg.message);
                    }
                });

                arm();
                sftpRequest({ op: 'get-start', token: token, path: path, maxBytes: maxBytes || 0 }, 30000).then(function (msg) {
                    if (done) return;
                    total = msg.size || 0;
                    if (onProgress) {
                        try { onProgress(0, total); } catch (e) { /* ignore */ }
                    }
                    if (!total) {
                        cleanup();
                        resolve({ path: path, bytes: new Uint8Array(0), size: 0 });
                        return;
                    }
                    arm();
                }).catch(function (err) {
                    fail(err && err.message);
                });
            });
        }

        function sftpMkdir(path) {
            return sftpRequest({ op: 'mkdir', path: path }, 20000).then(function (msg) {
                return msg.path || path;
            });
        }

        function sftpRename(from, to) {
            return sftpRequest({ op: 'rename', path: from, target: to }, 20000).then(function (msg) {
                return msg.path || to;
            });
        }

        function sftpCopy(from, to) {
            return sftpRequest({ op: 'copy', path: from, target: to }, 600000).then(function (msg) {
                return {
                    path: msg.path || to,
                    size: typeof msg.size === 'number' ? msg.size : 0
                };
            });
        }

        function sftpExtract(path, name) {
            var direct = name === undefined;
            return sftpRequest({ op: 'extract', path: path, direct: direct, overwrite: direct, name: name }, 610000).then(function (msg) {
                return { path: msg.path, fileCount: msg.fileCount };
            }).catch(function (err) {
                if (/不支持的远程文件操作.*extract/.test(err.message) ||
                    (direct && /解压文件夹名称无效或过长|请重新解压并选择「否，新建文件夹」/.test(err.message))) {
                    throw new Error('请更新并重启 SSH 桥接，桌面版请使用新版 MeowSshBridge.exe。');
                }
                throw err;
            });
        }

        function sftpRemove(path, type) {
            var dir = type === 'dir';
            var op = dir ? 'delete-dir' : 'delete';
            return sftpRequest({ op: op, path: path, fileOnly: !!type && !dir }, dir ? 640000 : 40000).then(function (msg) {
                return msg.path || path;
            }).catch(function (err) {
                if (/不支持的远程文件操作.*delete-dir/.test(err.message)) {
                    throw new Error('请更新并重启 SSH 桥接，桌面版请使用新版 MeowSshBridge.exe。');
                }
                throw err;
            });
        }

        function clear() {
            term.clear();
        }

        function focus() {
            try { term.focus(); } catch (e) { /* ignore */ }
        }

        function dispose() {
            if (disposed) return;
            disposed = true;
            intentionallyClosed = true;
            connected = false;
            clearConnectTimer();
            settleSftp('SSH 会话已关闭。');
            if (cwdScanTimer) {
                clearTimeout(cwdScanTimer);
                cwdScanTimer = null;
            }
            if (cwdOscHandler) {
                try { cwdOscHandler.dispose(); } catch (e) { /* ignore */ }
                cwdOscHandler = null;
            }
            if (cwdTitleListener) {
                try { cwdTitleListener.dispose(); } catch (e) { /* ignore */ }
                cwdTitleListener = null;
            }
            if (cwdWriteListener) {
                try { cwdWriteListener.dispose(); } catch (e) { /* ignore */ }
                cwdWriteListener = null;
            }
            if (selectionFix) {
                try { selectionFix.dispose(); } catch (e) { /* ignore */ }
                selectionFix = null;
            }
            try {
                if (ws && ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: 'disconnect', id: sessionId }));
                }
            } catch (e) { /* ignore */ }
            try { if (ws) ws.close(); } catch (e) { /* ignore */ }
            if (resizeObserver) {
                try { resizeObserver.disconnect(); } catch (e) { /* ignore */ }
            }
            try { term.dispose(); } catch (e) { /* ignore */ }
            if (wrapper.parentNode) wrapper.parentNode.removeChild(wrapper);
        }

        return {
            id: sessionId,
            term: term,
            wrapper: wrapper,
            connect: connect,
            setActive: setActive,
            fit: fit,
            focus: focus,
            send: send,
            sendLine: sendLine,
            paste: paste,
            clear: clear,
            getCwd: function () { return cwd; },
            sftpRealpath: sftpRealpath,
            sftpList: sftpList,
            sftpStat: sftpStat,
            sftpRead: sftpRead,
            sftpWrite: sftpWrite,
            sftpWriteExclusive: sftpWriteExclusive,
            sftpUploadLocal: sftpUploadLocal,
            sftpDownload: sftpDownload,
            sftpMkdir: sftpMkdir,
            sftpRename: sftpRename,
            sftpCopy: sftpCopy,
            sftpExtract: sftpExtract,
            sftpRemove: sftpRemove,
            writeNotice: writeNotice,
            dispose: dispose,
            isConnected: function () { return connected; }
        };
    }

    window.MeowSshReal = {
        createSession: createSession,
        probe: probe,
        buildWsUrl: buildWsUrl,
        isSupported: function () {
            return !!(window.Terminal && window.FitAddon && window.FitAddon.FitAddon);
        }
    };
})();
