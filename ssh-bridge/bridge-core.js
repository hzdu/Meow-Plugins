'use strict';

// Meow SSH Bridge 核心服务。
// 命令行入口（../bridge.js）和桌面托盘程序（./main.js）共用这一份实现，
// 保证两种启动方式对外暴露的 WebSocket 协议、令牌和主机指纹校验完全一致。
//
// 安全边界：
// - 只监听 127.0.0.1，不监听局域网地址
// - 必须携带启动时生成（或 MEOW_SSH_TOKEN 指定）的访问令牌
// - 首次连接某个 host:port 时记录主机公钥指纹（TOFU），之后指纹变化会拒绝连接
// - 密码只保存在内存中，不写日志、不落盘

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');
const { Client } = require('ssh2');

const MAX_SESSIONS_PER_SOCKET = 6;
const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;
const TOKEN_FILE_NAME = '.bridge-token';
const KNOWN_HOSTS_FILE_NAME = 'known_hosts.json';

// SFTP：一次传输的数据分片。base64 后约为 342KB，远低于 WebSocket 的 2MB 上限。
const SFTP_CHUNK_BYTES = 256 * 1024;
const SFTP_MAX_EDIT_BYTES = 4 * 1024 * 1024;
const SFTP_MAX_TRANSFER_BYTES = 512 * 1024 * 1024;
const SFTP_MAX_PUT_BYTES = 1024 * 1024 * 1024;

function clampInt(value, min, max, fallback) {
    const n = parseInt(value, 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
}

function safeEqual(a, b) {
    const left = Buffer.from(String(a));
    const right = Buffer.from(String(b));
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function fingerprint(key) {
    return 'SHA256:' + crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
}

function formatSize(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return value + ' B';
    if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
    if (value < 1024 * 1024 * 1024) return (value / 1024 / 1024).toFixed(1) + ' MB';
    return (value / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

// 只接受绝对路径，避免客户端用相对路径意外操作到登录目录之外的位置。
function remotePath(value) {
    const text = String(value == null ? '' : value);
    if (!text || text.length > 4096) return '';
    if (text.charAt(0) !== '/') return '';
    if (text.indexOf('\0') !== -1) return '';
    return text;
}

function joinRemote(dir, name) {
    return String(dir).replace(/\/+$/, '') + '/' + name;
}

function isDirMode(mode) {
    return (mode & 0o170000) === 0o040000;
}

function isLinkMode(mode) {
    return (mode & 0o170000) === 0o120000;
}

function friendlySftpError(err) {
    const message = String(err && err.message || err || '未知错误');
    if (/no such file|ENOENT/i.test(message)) return '目标不存在或已被删除。';
    if (/permission denied|EACCES|EPERM/i.test(message)) return '权限不足，当前账号无法操作该路径。';
    if (/not a directory/i.test(message)) return '目标不是目录。';
    if (/is a directory/i.test(message)) return '目标是一个目录。';
    if (/directory not empty/i.test(message)) return '目录不为空。';
    if (/no space left/i.test(message)) return '服务器磁盘空间不足。';
    if (/read-only|readonly file system/i.test(message)) return '远程文件系统为只读。';
    if (/Unable to start subsystem|sftp subsystem/i.test(message)) return '服务器未启用 SFTP 子系统，无法使用文件功能。';
    if (/failure|EOF/i.test(message)) return '远程文件操作失败：' + message;
    return message;
}

// 复用同一个 SFTP 通道；握手未完成时的并发调用排队等待。
function withSftp(session, cb) {
    if (!session || session.finished) {
        cb(new Error('SSH 会话已结束。'));
        return;
    }
    if (session.sftp) {
        cb(null, session.sftp);
        return;
    }
    if (!session.client) {
        cb(new Error('SSH 连接尚未就绪。'));
        return;
    }
    if (session.sftpPending) {
        session.sftpPending.push(cb);
        return;
    }

    const waiting = [cb];
    session.sftpPending = waiting;
    session.client.sftp((err, sftp) => {
        session.sftpPending = null;
        if (err) {
            waiting.forEach((fn) => fn(err));
            return;
        }
        if (session.finished) {
            try { sftp.end(); } catch (e) { /* ignore */ }
            waiting.forEach((fn) => fn(new Error('SSH 会话已结束。')));
            return;
        }
        session.sftp = sftp;
        sftp.on('close', () => {
            if (session.sftp === sftp) session.sftp = null;
        });
        waiting.forEach((fn) => fn(null, sftp));
    });
}

// 优先用 OpenSSH 的 posix-rename 覆盖目标；不支持时退回普通 rename。
function renameOver(sftp, from, to, cb) {
    const plain = () => {
        try {
            sftp.rename(from, to, cb);
        } catch (err) {
            cb(err);
        }
    };
    if (typeof sftp.ext_openssh_rename !== 'function') {
        plain();
        return;
    }
    try {
        sftp.ext_openssh_rename(from, to, (err) => {
            if (!err) {
                cb(null);
                return;
            }
            plain();
        });
    } catch (err) {
        plain();
    }
}

function removeRemoteTree(sftp, target, depth, cb) {
    if (depth > 16) {
        cb(new Error('目录层级过深，已停止递归删除。'));
        return;
    }
    sftp.lstat(target, (err, stats) => {
        if (err) {
            cb(err);
            return;
        }
        const mode = (stats && stats.mode) || 0;
        if (!isDirMode(mode)) {
            sftp.unlink(target, cb);
            return;
        }
        sftp.readdir(target, (errList, list) => {
            if (errList) {
                cb(errList);
                return;
            }
            const names = (list || []).map((item) => item.filename)
                .filter((name) => name !== '.' && name !== '..');
            let index = 0;
            const next = () => {
                if (index >= names.length) {
                    sftp.rmdir(target, cb);
                    return;
                }
                const child = joinRemote(target, names[index]);
                index += 1;
                removeRemoteTree(sftp, child, depth + 1, (errChild) => {
                    if (errChild) {
                        cb(errChild);
                        return;
                    }
                    next();
                });
            };
            next();
        });
    });
}

// 用 SFTP 的 exclusive-create 写目标，避免并发时覆盖另一个已有文件。
function copyRemoteFile(sftp, from, to, cb) {
    let settled = false;
    let sourceStream = null;
    let targetStream = null;
    let targetCreated = false;
    let copied = 0;
    let mode = 0o644;

    const cleanup = (done) => {
        try { if (sourceStream) sourceStream.destroy(); } catch (e) { /* ignore */ }
        try { if (targetStream) targetStream.destroy(); } catch (e) { /* ignore */ }
        if (!targetCreated) {
            done();
            return;
        }
        try {
            sftp.unlink(to, () => done());
        } catch (e) {
            done();
        }
    };

    const fail = (err) => {
        if (settled) return;
        settled = true;
        cleanup(() => cb(err || new Error('远程文件复制失败。')));
    };

    const finish = () => {
        if (settled) return;
        settled = true;
        cb(null, { path: to, size: copied });
    };

    try {
        sftp.lstat(from, (errStat, stats) => {
            if (settled) return;
            if (errStat) {
                fail(errStat);
                return;
            }
            const sourceMode = (stats && stats.mode) || 0;
            const kind = sourceMode & 0o170000;
            if (isLinkMode(sourceMode)) {
                fail(new Error('不支持复制符号链接，请选择普通文件。'));
                return;
            }
            if (isDirMode(sourceMode)) {
                fail(new Error('不支持复制目录，请选择普通文件。'));
                return;
            }
            if (kind !== 0o100000) {
                fail(new Error('只支持复制普通文件。'));
                return;
            }
            const size = Number(stats && stats.size) || 0;
            if (size > SFTP_MAX_TRANSFER_BYTES) {
                fail(new Error('文件过大（' + formatSize(size) + '），超过 ' +
                    formatSize(SFTP_MAX_TRANSFER_BYTES) + ' 复制上限。'));
                return;
            }
            mode = (sourceMode & 0o7777) || 0o644;

            sftp.lstat(to, (errTarget) => {
                if (settled) return;
                if (!errTarget) {
                    fail(new Error('目标名称已存在，请换一个名称。'));
                    return;
                }
                try {
                    targetStream = sftp.createWriteStream(to, { flags: 'wx', mode: mode });
                    targetStream.on('error', fail);
                    targetStream.on('finish', finish);
                    targetStream.once('open', () => {
                        targetCreated = true;
                        if (settled) {
                            cleanup(() => {});
                            return;
                        }
                        sourceStream = sftp.createReadStream(from);
                        sourceStream.on('data', (chunk) => {
                            copied += chunk.length;
                            if (copied > SFTP_MAX_TRANSFER_BYTES) {
                                fail(new Error('文件复制超过 ' + formatSize(SFTP_MAX_TRANSFER_BYTES) + ' 上限。'));
                            }
                        });
                        sourceStream.on('error', fail);
                        sourceStream.pipe(targetStream);
                    });
                } catch (errStream) {
                    fail(errStream);
                }
            });
        });
    } catch (err) {
        fail(err);
    }
}

function pumpDownload(bridge, ws, session, entry) {
    if (entry.finished || !entry.sftp) return;
    if (entry.pos >= entry.size) {
        finishDownload(bridge, ws, session, entry);
        return;
    }
    const length = Math.min(SFTP_CHUNK_BYTES, entry.size - entry.pos);
    const buffer = Buffer.alloc(length);
    try {
        entry.sftp.read(entry.handle, buffer, 0, length, entry.pos, (err, bytesRead) => {
            if (entry.finished) return;
            if (err) {
                failDownload(bridge, ws, session, entry, err);
                return;
            }
            if (!bytesRead) {
                finishDownload(bridge, ws, session, entry);
                return;
            }
            entry.pos += bytesRead;
            entry.pendingAck = true;
            bridge.send(ws, {
                type: 'sftp-chunk',
                id: session.id,
                token: entry.token,
                seq: entry.seq += 1,
                data: buffer.slice(0, bytesRead).toString('base64'),
                last: entry.pos >= entry.size
            });
        });
    } catch (err) {
        failDownload(bridge, ws, session, entry, err);
    }
}

function finishDownload(bridge, ws, session, entry) {
    if (entry.finished) return;
    entry.finished = true;
    if (session.gets.get(entry.token) === entry) session.gets.delete(entry.token);
    try { entry.sftp.close(entry.handle, () => {}); } catch (err) { /* ignore */ }
    bridge.send(ws, {
        type: 'sftp-ok',
        id: session.id,
        op: 'get',
        token: entry.token,
        final: true,
        size: entry.pos
    });
}

function failDownload(bridge, ws, session, entry, err) {
    if (entry.finished) return;
    entry.finished = true;
    if (session.gets.get(entry.token) === entry) session.gets.delete(entry.token);
    try { entry.sftp.close(entry.handle, () => {}); } catch (e) { /* ignore */ }
    bridge.send(ws, {
        type: 'sftp-error',
        id: session.id,
        op: 'get',
        token: entry.token,
        message: friendlySftpError(err)
    });
}

function friendlyError(err, session) {
    if (session && session.hostKeyMismatch) {
        return '主机公钥指纹与上次记录不一致，已拒绝连接。\n' +
            '期望: ' + session.hostKeyMismatch.expected + '\n' +
            '实际: ' + session.hostKeyMismatch.actual + '\n' +
            '如果服务器确实更换了密钥，请删除 known_hosts.json 中对应条目后重试。';
    }
    const message = String(err && err.message || err || '未知错误');
    const level = err && err.level;
    if (level === 'client-authentication' || /authentication/i.test(message)) {
        return 'SSH 认证失败，请检查用户名和密码。';
    }
    if (level === 'client-timeout' || /timed out/i.test(message)) {
        return '连接服务器超时，请检查地址、端口和网络。';
    }
    if (/ECONNREFUSED/i.test(message)) {
        return '服务器拒绝连接，请检查 SSH 端口是否开放。';
    }
    if (/ENOTFOUND|EAI_AGAIN/i.test(message)) {
        return '无法解析服务器地址，请检查主机名。';
    }
    if (/Host denied|verification failed/i.test(message)) {
        return '服务器主机密钥验证失败。';
    }
    return message;
}

function cleanupSession(session) {
    if (!session || session.finished) return;
    session.finished = true;
    if (session.timer) clearTimeout(session.timer);

    if (session.puts) {
        for (const entry of session.puts.values()) {
            entry.finished = true;
            try { entry.stream.destroy(); } catch (err) { /* ignore */ }
            // Exclusive uploads target the final path directly. Only unlink after
            // the SFTP open event confirms that this upload created the file.
            if (!entry.exclusive || entry.created) {
                try { entry.sftp.unlink(entry.tempPath, () => {}); } catch (err) { /* ignore */ }
            }
        }
        session.puts.clear();
    }
    if (session.gets) {
        for (const entry of session.gets.values()) {
            entry.finished = true;
            try { entry.sftp.close(entry.handle, () => {}); } catch (err) { /* ignore */ }
        }
        session.gets.clear();
    }
    if (session.sftp) {
        try { session.sftp.end(); } catch (err) { /* ignore */ }
        session.sftp = null;
    }

    try {
        if (session.stream) session.stream.end();
    } catch (err) { /* ignore */ }
    try {
        if (session.client) session.client.end();
    } catch (err) { /* ignore */ }
    // end() 在握手未完成时不一定会立即释放 socket；强制销毁，避免服务器
    // 留下半开连接或端口/连接数占用，导致下一次连接被拒绝。
    try {
        if (session.client) session.client.destroy();
    } catch (err) { /* ignore */ }
}

class SshBridge {
    constructor(options) {
        const opts = options || {};
        this.host = '127.0.0.1';
        this.port = clampInt(opts.port || process.env.MEOW_SSH_PORT || 8765, 1, 65535, 8765);
        this.dataDir = opts.dataDir || process.cwd();
        this.logFile = opts.logFile || null;
        this.onLog = typeof opts.onLog === 'function' ? opts.onLog : null;
        this.onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : null;

        this.tokenFile = path.join(this.dataDir, TOKEN_FILE_NAME);
        this.knownHostsFile = path.join(this.dataDir, KNOWN_HOSTS_FILE_NAME);

        this.token = null;
        this.knownHosts = {};
        this.httpServer = null;
        this.wss = null;
        this.listening = false;
        this.startedAt = null;
        this.sessions = 0;
        this.stopping = false;
    }

    get address() {
        return 'ws://' + this.host + ':' + this.port;
    }

    status() {
        return {
            listening: this.listening,
            host: this.host,
            port: this.port,
            address: this.address,
            token: this.token || '',
            tokenFile: this.tokenFile,
            knownHostsFile: this.knownHostsFile,
            dataDir: this.dataDir,
            sessions: this.sessions,
            startedAt: this.startedAt
        };
    }

    emitStatus() {
        if (!this.onStatus) return;
        try {
            this.onStatus(this.status());
        } catch (err) { /* ignore */ }
    }

    log(level, text) {
        const levelName = level || 'info';
        if (this.onLog) {
            try {
                this.onLog(levelName, text);
            } catch (err) { /* ignore */ }
        }
        if (this.logFile) {
            try {
                fs.appendFileSync(this.logFile, new Date().toISOString() + ' [' + levelName + '] ' + text + '\r\n');
            } catch (err) { /* ignore */ }
        }
    }

    ensureDataDir() {
        try {
            fs.mkdirSync(this.dataDir, { recursive: true });
        } catch (err) {
            this.log('warn', '无法创建数据目录 ' + this.dataDir + '：' + err.message);
        }
        if (!fs.existsSync(this.dataDir)) {
            this.log('warn', '数据目录不存在：' + this.dataDir);
        }
    }

    loadToken() {
        if (process.env.MEOW_SSH_TOKEN) return String(process.env.MEOW_SSH_TOKEN);
        try {
            const saved = fs.readFileSync(this.tokenFile, 'utf8').trim();
            if (saved) return saved;
        } catch (err) { /* create below */ }

        const token = crypto.randomBytes(24).toString('base64url');
        try {
            fs.writeFileSync(this.tokenFile, token + '\n', { mode: 0o600 });
        } catch (err) {
            this.log('warn', '无法保存令牌文件 ' + this.tokenFile + '：' + err.message);
        }
        return token;
    }

    loadKnownHosts() {
        let value = {};
        try {
            value = JSON.parse(fs.readFileSync(this.knownHostsFile, 'utf8'));
        } catch (err) {
            value = {};
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            this.log('error', 'known_hosts.json 格式错误，应为 JSON 对象');
            value = {};
        }
        this.knownHosts = value;
    }

    saveKnownHosts() {
        try {
            const tmp = this.knownHostsFile + '.tmp';
            fs.writeFileSync(tmp, JSON.stringify(this.knownHosts, null, 2), { mode: 0o600 });
            fs.renameSync(tmp, this.knownHostsFile);
        } catch (err) {
            this.log('warn', '无法保存 known_hosts.json：' + err.message);
        }
    }

    countSessions(delta) {
        this.sessions = Math.max(0, this.sessions + delta);
        this.emitStatus();
    }

    send(ws, payload) {
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(payload));
        }
    }

    createHttpServer() {
        const httpServer = http.createServer((req, res) => {
            if (req.method === 'GET' && req.url === '/health') {
                res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({
                    ok: true,
                    name: 'meow-ssh-bridge',
                    version: 1,
                    sessions: this.sessions
                }));
                return;
            }
            res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
            res.end('Not found');
        });
        return httpServer;
    }

    createWebSocketServer() {
        const wss = new WebSocketServer({
            noServer: true,
            maxPayload: MAX_MESSAGE_BYTES,
            perMessageDeflate: false
        });

        this.httpServer.on('upgrade', (req, socket, head) => {
            let url;
            try {
                url = new URL(req.url, 'http://127.0.0.1');
            } catch (err) {
                socket.destroy();
                return;
            }

            if (url.pathname !== '/ws' || !safeEqual(url.searchParams.get('token') || '', this.token)) {
                socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
                socket.destroy();
                return;
            }

            wss.handleUpgrade(req, socket, head, (ws) => {
                wss.emit('connection', ws, req);
            });
        });

        wss.on('connection', (ws) => this.handleConnection(ws));
        return wss;
    }

    handleConnection(ws) {
        const sessions = new Map();
        let alive = true;
        const self = this;

        ws.on('pong', () => { alive = true; });
        const heartbeat = setInterval(() => {
            if (!alive) {
                ws.terminate();
                return;
            }
            alive = false;
            try { ws.ping(); } catch (err) { /* ignore */ }
        }, 30000);

        ws.on('message', (raw) => {
            let msg;
            try {
                msg = JSON.parse(String(raw));
            } catch (err) {
                self.send(ws, { type: 'error', message: '桥接收到无效消息。' });
                return;
            }
            if (!msg || typeof msg !== 'object') return;

            if (msg.type === 'connect') {
                const id = String(msg.id || '');
                if (!id || sessions.has(id)) {
                    self.send(ws, { type: 'error', id, message: '会话 ID 无效或重复。' });
                    return;
                }
                if (sessions.size >= MAX_SESSIONS_PER_SOCKET) {
                    self.send(ws, { type: 'error', id, message: '同时打开的 SSH 会话过多（最多 6 个）。' });
                    return;
                }

                const host = String(msg.host || '').trim();
                const username = String(msg.username || '').trim();
                const password = String(msg.password == null ? '' : msg.password);
                const port = clampInt(msg.port, 1, 65535, 22);
                const cols = clampInt(msg.cols, 2, 500, 80);
                const rows = clampInt(msg.rows, 1, 200, 24);

                if (!host || !username || !password) {
                    self.send(ws, { type: 'error', id, message: '主机、用户名和密码不能为空。' });
                    return;
                }

                const hostId = host + ':' + port;
                self.log('info', '连接 ' + username + '@' + hostId);
                const session = {
                    id,
                    client: null,
                    stream: null,
                    host,
                    port,
                    username,
                    hostKey: null,
                    hostKeyMismatch: null,
                    finished: false,
                    timer: null,
                    sftp: null,
                    sftpPending: null,
                    puts: new Map(),
                    gets: new Map()
                };
                sessions.set(id, session);
                self.countSessions(1);

                const drop = () => {
                    if (sessions.delete(id)) self.countSessions(-1);
                };

                const client = new Client();
                session.client = client;

                client.on('ready', () => {
                    if (session.finished) return;
                    self.log('info', 'SSH 认证成功 ' + username + '@' + hostId);

                    if (session.hostKey) {
                        const isNewHostKey = !self.knownHosts[hostId];
                        if (isNewHostKey) {
                            self.knownHosts[hostId] = session.hostKey;
                            self.saveKnownHosts();
                            self.log('info', '记录主机指纹 ' + hostId + ' → ' + session.hostKey);
                        }
                        self.send(ws, {
                            type: 'hostkey',
                            id,
                            hostId,
                            fingerprint: session.hostKey,
                            isNew: isNewHostKey
                        });
                    }

                    client.shell({
                        term: 'xterm-256color',
                        cols: cols,
                        rows: rows,
                        width: 0,
                        height: 0
                    }, (err, stream) => {
                        if (err) {
                            self.send(ws, { type: 'error', id, message: friendlyError(err, session) });
                            cleanupSession(session);
                            drop();
                            return;
                        }
                        if (session.finished) {
                            try { stream.end(); } catch (e) { /* ignore */ }
                            return;
                        }

                        session.stream = stream;
                        self.send(ws, { type: 'ready', id });

                        stream.on('data', (chunk) => {
                            self.send(ws, { type: 'data', id, data: Buffer.from(chunk).toString('base64') });
                        });
                        stream.stderr.on('data', (chunk) => {
                            self.send(ws, { type: 'data', id, data: Buffer.from(chunk).toString('base64') });
                        });
                        stream.on('close', () => {
                            if (session.finished) return;
                            self.send(ws, { type: 'closed', id });
                            self.log('info', '会话结束 ' + username + '@' + hostId);
                            cleanupSession(session);
                            drop();
                        });
                    });
                });

                client.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => {
                    finish([password]);
                });

                client.on('error', (err) => {
                    self.log('error', '连接失败 ' + username + '@' + hostId + '：' + (err && err.message));
                    if (session.finished) return;
                    self.send(ws, { type: 'error', id, message: friendlyError(err, session) });
                    cleanupSession(session);
                    drop();
                });

                client.on('close', () => {
                    if (session.finished) return;
                    self.send(ws, { type: 'closed', id });
                    cleanupSession(session);
                    drop();
                });

                try {
                    client.connect({
                        host,
                        port,
                        username,
                        password,
                        readyTimeout: 25000,
                        keepaliveInterval: 15000,
                        keepaliveCountMax: 3,
                        tryKeyboard: true,
                        hostVerifier: (key) => {
                            const fp = fingerprint(key);
                            session.hostKey = fp;
                            const known = self.knownHosts[hostId];
                            if (known && known !== fp) {
                                session.hostKeyMismatch = { expected: known, actual: fp };
                                self.log('error', '主机指纹不一致 ' + hostId + '：期望 ' + known + '，实际 ' + fp);
                                return false;
                            }
                            return true;
                        }
                    });
                } catch (err) {
                    self.send(ws, { type: 'error', id, message: friendlyError(err, session) });
                    cleanupSession(session);
                    drop();
                }
                return;
            }

            if (msg.type === 'sftp') {
                const session = sessions.get(String(msg.id || ''));
                this.handleSftp(ws, session, msg);
                return;
            }

            if (msg.type === 'input') {
                const session = sessions.get(String(msg.id || ''));
                if (!session || !session.stream || session.finished) return;
                const data = typeof msg.data === 'string' ? msg.data : '';
                if (!data) return;
                try {
                    session.stream.write(data);
                } catch (err) {
                    self.send(ws, { type: 'error', id: session.id, message: '写入 SSH 终端失败: ' + err.message });
                }
                return;
            }

            if (msg.type === 'resize') {
                const session = sessions.get(String(msg.id || ''));
                if (!session || !session.stream || session.finished) return;
                const cols = clampInt(msg.cols, 2, 500, 80);
                const rows = clampInt(msg.rows, 1, 200, 24);
                try {
                    session.stream.setWindow(rows, cols, 0, 0);
                } catch (err) { /* ignore */ }
                return;
            }

            if (msg.type === 'disconnect') {
                const session = sessions.get(String(msg.id || ''));
                if (!session) return;
                cleanupSession(session);
                self.send(ws, { type: 'closed', id: session.id });
                if (sessions.delete(session.id)) self.countSessions(-1);
                return;
            }

            if (msg.type === 'ping') {
                self.send(ws, { type: 'pong', id: msg.id });
            }
        });

        const closeSocket = () => {
            clearInterval(heartbeat);
            for (const session of sessions.values()) cleanupSession(session);
            const count = sessions.size;
            sessions.clear();
            if (count) self.countSessions(-count);
        };

        ws.on('close', closeSocket);
        ws.on('error', closeSocket);
    }

    // SFTP 文件操作。所有响应都带 id（会话）和 reqId（请求），下载分片用 token 标识。
    handleSftp(ws, session, msg) {
        const self = this;
        const reqId = String(msg.reqId || '');
        const token = String(msg.token || reqId);
        const op = String(msg.op || '');

        const fail = (message) => self.send(ws, {
            type: 'sftp-error',
            id: session ? session.id : String(msg.id || ''),
            reqId,
            op,
            message: String(message || '远程文件操作失败。')
        });
        const okay = (extra) => self.send(ws, Object.assign({
            type: 'sftp-ok',
            id: session.id,
            reqId,
            op
        }, extra || {}));

        if (!session) {
            fail('SSH 会话不存在，请重新连接。');
            return;
        }
        if (session.finished) {
            fail('SSH 会话已结束。');
            return;
        }
        if (!reqId) {
            fail('缺少请求编号。');
            return;
        }

        if (op === 'realpath') {
            withSftp(session, (err, sftp) => {
                if (err) {
                    fail(friendlySftpError(err));
                    return;
                }
                sftp.realpath(String(msg.path || '.'), (errPath, resolved) => {
                    if (errPath) {
                        fail(friendlySftpError(errPath));
                        return;
                    }
                    okay({ path: resolved });
                });
            });
            return;
        }

        if (op === 'list') {
            const dir = remotePath(msg.path);
            if (!dir) {
                fail('目录路径无效，必须是绝对路径。');
                return;
            }
            withSftp(session, (err, sftp) => {
                if (err) {
                    fail(friendlySftpError(err));
                    return;
                }
                sftp.readdir(dir, (errList, list) => {
                    if (errList) {
                        fail(friendlySftpError(errList));
                        return;
                    }
                    const entries = [];
                    (list || []).forEach((item) => {
                        if (!item || item.filename === '.' || item.filename === '..') return;
                        const attrs = item.attrs || {};
                        const mode = attrs.mode || 0;
                        entries.push({
                            name: item.filename,
                            type: isDirMode(mode) ? 'dir' : (isLinkMode(mode) ? 'link' : 'file'),
                            size: attrs.size || 0,
                            mtime: (attrs.mtime || 0) * 1000,
                            mode: '0' + (mode & 0o777).toString(8)
                        });
                    });
                    entries.sort((a, b) => {
                        if (a.type === 'dir' && b.type !== 'dir') return -1;
                        if (b.type === 'dir' && a.type !== 'dir') return 1;
                        return a.name.localeCompare(b.name, 'zh-Hans-CN');
                    });
                    okay({ path: dir, entries });
                });
            });
            return;
        }

        if (op === 'stat') {
            const target = remotePath(msg.path);
            if (!target) {
                fail('路径无效，必须是绝对路径。');
                return;
            }
            withSftp(session, (err, sftp) => {
                if (err) {
                    fail(friendlySftpError(err));
                    return;
                }
                sftp.stat(target, (errStat, stats) => {
                    if (errStat) {
                        fail(friendlySftpError(errStat));
                        return;
                    }
                    const mode = (stats && stats.mode) || 0;
                    okay({
                        path: target,
                        size: (stats && stats.size) || 0,
                        mtime: ((stats && stats.mtime) || 0) * 1000,
                        type: isDirMode(mode) ? 'dir' : 'file'
                    });
                });
            });
            return;
        }

        if (op === 'read') {
            const target = remotePath(msg.path);
            if (!target) {
                fail('文件路径无效，必须是绝对路径。');
                return;
            }
            const limit = msg.maxBytes
                ? clampInt(msg.maxBytes, 1024, SFTP_MAX_EDIT_BYTES, SFTP_MAX_EDIT_BYTES)
                : SFTP_MAX_EDIT_BYTES;
            withSftp(session, (err, sftp) => {
                if (err) {
                    fail(friendlySftpError(err));
                    return;
                }
                sftp.stat(target, (errStat, stats) => {
                    if (errStat) {
                        fail(friendlySftpError(errStat));
                        return;
                    }
                    const mode = (stats && stats.mode) || 0;
                    if (isDirMode(mode)) {
                        fail('这是一个目录，不能作为文件打开。');
                        return;
                    }
                    const size = (stats && stats.size) || 0;
                    if (size > limit) {
                        fail('文件较大（' + formatSize(size) + '），超过在线编辑上限 ' + formatSize(limit) + '，请下载后用本地编辑器打开。');
                        return;
                    }
                    sftp.open(target, 'r', (errOpen, handle) => {
                        if (errOpen) {
                            fail(friendlySftpError(errOpen));
                            return;
                        }
                        const buffer = Buffer.alloc(size);
                        let offset = 0;

                        const finish = () => {
                            sftp.close(handle, () => {});
                            okay({
                                path: target,
                                size: offset,
                                mtime: ((stats && stats.mtime) || 0) * 1000,
                                data: buffer.slice(0, offset).toString('base64')
                            });
                        };

                        const next = () => {
                            if (offset >= size) {
                                finish();
                                return;
                            }
                            const length = Math.min(64 * 1024, size - offset);
                            sftp.read(handle, buffer, offset, length, offset, (errRead, bytesRead) => {
                                if (errRead) {
                                    sftp.close(handle, () => {});
                                    fail(friendlySftpError(errRead));
                                    return;
                                }
                                if (!bytesRead) {
                                    finish();
                                    return;
                                }
                                offset += bytesRead;
                                next();
                            });
                        };

                        next();
                    });
                });
            });
            return;
        }

        if (op === 'put-start') {
            const target = remotePath(msg.path);
            if (!target) {
                fail('上传路径无效，必须是绝对路径。');
                return;
            }
            if (session.puts.has(token)) {
                fail('上传会话重复，请重新上传。');
                return;
            }
            const expected = clampInt(msg.size, 0, SFTP_MAX_PUT_BYTES, 0);
            const exclusive = msg.exclusive === true;
            withSftp(session, (err, sftp) => {
                if (err) {
                    fail(friendlySftpError(err));
                    return;
                }
                const tempPath = exclusive ? target : target + '.meow-' + crypto.randomBytes(4).toString('hex') + '.tmp';
                const begin = (mode) => {
                    let stream;
                    try {
                        stream = sftp.createWriteStream(tempPath, { flags: exclusive ? 'wx' : 'w', mode: mode || 0o644 });
                    } catch (errStream) {
                        fail(friendlySftpError(errStream));
                        return;
                    }
                    const entry = {
                        token,
                        path: target,
                        tempPath,
                        sftp,
                        stream,
                        exclusive,
                        created: false,
                        written: 0,
                        expected,
                        finished: false
                    };
                    session.puts.set(token, entry);

                    entry.fail = (errWrite) => {
                        if (entry.finished) return;
                        entry.finished = true;
                        if (session.puts.get(token) === entry) session.puts.delete(token);
                        try { stream.destroy(); } catch (e) { /* ignore */ }
                        if (!exclusive || entry.created) {
                            try { sftp.unlink(tempPath, () => {}); } catch (e) { /* ignore */ }
                        }
                        fail(friendlySftpError(errWrite));
                    };
                    stream.on('error', entry.fail);
                    if (exclusive) {
                        stream.once('open', () => {
                            entry.created = true;
                            if (entry.finished) {
                                try { sftp.unlink(tempPath, () => {}); } catch (e) { /* ignore */ }
                                return;
                            }
                            okay({ token, written: 0 });
                        });
                    } else {
                        okay({ token, written: 0 });
                    }
                };

                if (exclusive) begin(0o644);
                else {
                    // 保留原文件权限，避免保存后权限被重置为 0644。
                    sftp.stat(target, (errStat, stats) => {
                        const mode = (!errStat && stats) ? ((stats.mode & 0o7777) || 0o644) : 0o644;
                        begin(mode);
                    });
                }
            });
            return;
        }

        if (op === 'put-chunk') {
            const entry = session.puts.get(token);
            if (!entry || entry.finished) {
                fail('上传会话已失效，请重新上传。');
                return;
            }
            let data;
            try {
                data = Buffer.from(String(msg.data || ''), 'base64');
            } catch (errData) {
                entry.fail(errData);
                return;
            }
            if (!data.length) {
                okay({ written: entry.written });
                return;
            }
            entry.written += data.length;
            if (entry.written > SFTP_MAX_PUT_BYTES) {
                entry.fail(new Error('上传文件超过 ' + formatSize(SFTP_MAX_PUT_BYTES) + ' 上限。'));
                return;
            }
            try {
                entry.stream.write(data, (errWrite) => {
                    if (errWrite) {
                        entry.fail(errWrite);
                        return;
                    }
                    okay({ written: entry.written });
                });
            } catch (errWrite) {
                entry.fail(errWrite);
            }
            return;
        }

        if (op === 'put-end') {
            const entry = session.puts.get(token);
            if (!entry || entry.finished) {
                fail('上传会话已失效，请重新上传。');
                return;
            }
            let settled = false;
            const finalize = () => {
                if (settled) return;
                settled = true;
                if (entry.finished) return;
                entry.finished = true;
                if (session.puts.get(token) === entry) session.puts.delete(token);
                const saved = (errRename) => {
                    if (errRename) {
                        if (!entry.exclusive || entry.created) {
                            try { entry.sftp.unlink(entry.tempPath, () => {}); } catch (e) { /* ignore */ }
                        }
                        fail('保存远程文件失败：' + friendlySftpError(errRename));
                        return;
                    }
                    self.log('info', '保存远程文件 ' + session.username + '@' + session.host + ':' + entry.path +
                        '（' + formatSize(entry.written) + '）');
                    okay({ path: entry.path, size: entry.written });
                };
                if (entry.exclusive) saved(null);
                else renameOver(entry.sftp, entry.tempPath, entry.path, saved);
            };
            entry.stream.once('close', finalize);
            entry.stream.once('error', (errEnd) => {
                if (settled || entry.finished) return;
                settled = true;
                entry.finished = true;
                if (session.puts.get(token) === entry) session.puts.delete(token);
                if (!entry.exclusive || entry.created) {
                    try { entry.sftp.unlink(entry.tempPath, () => {}); } catch (e) { /* ignore */ }
                }
                fail(friendlySftpError(errEnd));
            });
            try {
                entry.stream.end();
            } catch (errEnd) {
                entry.fail(errEnd);
            }
            return;
        }

        if (op === 'put-abort') {
            const entry = session.puts.get(token);
            if (!entry) return;
            entry.finished = true;
            session.puts.delete(token);
            try { entry.stream.destroy(); } catch (err) { /* ignore */ }
            if (!entry.exclusive || entry.created) {
                try { entry.sftp.unlink(entry.tempPath, () => {}); } catch (err) { /* ignore */ }
            }
            return;
        }

        if (op === 'get-start') {
            const target = remotePath(msg.path);
            if (!target) {
                fail('下载路径无效，必须是绝对路径。');
                return;
            }
            if (session.gets.has(token)) {
                fail('下载会话重复。');
                return;
            }
            withSftp(session, (err, sftp) => {
                if (err) {
                    fail(friendlySftpError(err));
                    return;
                }
                sftp.stat(target, (errStat, stats) => {
                    if (errStat) {
                        fail(friendlySftpError(errStat));
                        return;
                    }
                    const mode = (stats && stats.mode) || 0;
                    if (isDirMode(mode)) {
                        fail('不能直接下载目录，请在文件列表中选择具体文件。');
                        return;
                    }
                    const size = (stats && stats.size) || 0;
                    const maxBytes = msg.maxBytes
                        ? clampInt(msg.maxBytes, 1, SFTP_MAX_TRANSFER_BYTES, SFTP_MAX_TRANSFER_BYTES)
                        : SFTP_MAX_TRANSFER_BYTES;
                    if (size > maxBytes) {
                        fail('文件过大（' + formatSize(size) + '），超过 ' + formatSize(maxBytes) + ' 下载上限。');
                        return;
                    }
                    sftp.open(target, 'r', (errOpen, handle) => {
                        if (errOpen) {
                            fail(friendlySftpError(errOpen));
                            return;
                        }
                        const entry = {
                            token,
                            sftp,
                            handle,
                            path: target,
                            size,
                            pos: 0,
                            seq: 0,
                            pendingAck: false,
                            finished: false
                        };
                        session.gets.set(token, entry);
                        okay({
                            token,
                            size,
                            name: target.split('/').pop(),
                            mtime: ((stats && stats.mtime) || 0) * 1000
                        });
                        pumpDownload(self, ws, session, entry);
                    });
                });
            });
            return;
        }

        if (op === 'get-ack') {
            const entry = session.gets.get(token);
            if (!entry || entry.finished || !entry.pendingAck) return;
            entry.pendingAck = false;
            pumpDownload(self, ws, session, entry);
            return;
        }

        if (op === 'mkdir') {
            const target = remotePath(msg.path);
            if (!target) {
                fail('目录路径无效，必须是绝对路径。');
                return;
            }
            withSftp(session, (err, sftp) => {
                if (err) {
                    fail(friendlySftpError(err));
                    return;
                }
                sftp.mkdir(target, (errMkdir) => {
                    if (errMkdir) {
                        fail(friendlySftpError(errMkdir));
                        return;
                    }
                    self.log('info', '新建远程目录 ' + target);
                    okay({ path: target });
                });
            });
            return;
        }

        if (op === 'rename') {
            const from = remotePath(msg.path);
            const to = remotePath(msg.target);
            if (!from || !to) {
                fail('重命名路径无效，必须是绝对路径。');
                return;
            }
            if (from === '/' || to === '/') {
                fail('不能重命名根目录。');
                return;
            }
            withSftp(session, (err, sftp) => {
                if (err) {
                    fail(friendlySftpError(err));
                    return;
                }
                sftp.stat(to, (errStat) => {
                    if (!errStat) {
                        fail('目标名称已存在，请换一个名称。');
                        return;
                    }
                    sftp.rename(from, to, (errRename) => {
                        if (errRename) {
                            fail(friendlySftpError(errRename));
                            return;
                        }
                        self.log('info', '重命名远程文件 ' + from + ' → ' + to);
                        okay({ path: to });
                    });
                });
            });
            return;
        }

        if (op === 'copy') {
            const from = remotePath(msg.path);
            const to = remotePath(msg.target);
            if (!from || !to) {
                fail('复制路径无效，必须是绝对路径。');
                return;
            }
            if (from === '/' || to === '/') {
                fail('不能复制根目录。');
                return;
            }
            if (from === to) {
                fail('源文件和目标路径不能相同。');
                return;
            }
            withSftp(session, (err, sftp) => {
                if (err) {
                    fail(friendlySftpError(err));
                    return;
                }
                copyRemoteFile(sftp, from, to, (errCopy, result) => {
                    if (errCopy) {
                        fail(friendlySftpError(errCopy));
                        return;
                    }
                    self.log('info', '复制远程文件 ' + session.username + '@' + session.host + ':' + from +
                        ' → ' + to);
                    okay({ path: result.path, size: result.size });
                });
            });
            return;
        }

        if (op === 'delete') {
            const target = remotePath(msg.path);
            if (!target || target === '/') {
                fail('删除路径无效，不能删除根目录。');
                return;
            }
            withSftp(session, (err, sftp) => {
                if (err) {
                    fail(friendlySftpError(err));
                    return;
                }
                removeRemoteTree(sftp, target, 0, (errRemove) => {
                    if (errRemove) {
                        fail(friendlySftpError(errRemove));
                        return;
                    }
                    self.log('warn', '删除远程路径 ' + session.username + '@' + session.host + ':' + target);
                    okay({ path: target });
                });
            });
            return;
        }

        fail('不支持的远程文件操作：' + (op || '未知'));
    }

    // 端口被上一个实例短暂占用时重试，返回 Promise。
    async start() {
        this.ensureDataDir();
        this.stopping = false;
        this.token = this.loadToken();
        this.loadKnownHosts();

        this.httpServer = this.createHttpServer();
        this.wss = this.createWebSocketServer();

        let attempt = 0;
        const listen = () => new Promise((resolve, reject) => {
            const onListening = () => {
                this.httpServer.removeListener('error', onError);
                resolve();
            };
            const onError = (err) => {
                this.httpServer.removeListener('error', onError);
                this.httpServer.removeListener('listening', onListening);
                if (err && err.code === 'EADDRINUSE' && attempt < 10) {
                    attempt += 1;
                    this.log('warn', '端口 ' + this.port + ' 仍被上一个桥接实例占用，等待其退出（' + attempt + '/10）...');
                    setTimeout(() => listen().then(resolve, reject), 300);
                    return;
                }
                if (err && err.code === 'EADDRINUSE') {
                    const error = new Error('端口 ' + this.port + ' 已被占用，请关闭占用该端口的程序，或在上方改用其它端口。');
                    error.code = 'EADDRINUSE';
                    this.log('error', error.message);
                    reject(error);
                    return;
                }
                this.log('error', '启动失败：' + (err && err.message));
                reject(err);
            };

            // 显式管理两个监听器：重试时不会累积，避免 Node 报 MaxListenersExceededWarning。
            this.httpServer.once('error', onError);
            this.httpServer.once('listening', onListening);
            this.httpServer.listen(this.port, this.host);
        });

        await listen();

        this.listening = true;
        this.startedAt = Date.now();
        this.log('success', '桥接已启动，监听 ' + this.address);
        this.emitStatus();
        return this.status();
    }

    async stop() {
        if (this.stopping) return;
        this.stopping = true;
        this.listening = false;

        if (this.wss) {
            for (const client of this.wss.clients) {
                try { client.terminate(); } catch (err) { /* ignore */ }
            }
            try { this.wss.close(); } catch (err) { /* ignore */ }
            this.wss = null;
        }

        const httpServer = this.httpServer;
        this.httpServer = null;
        this.sessions = 0;

        if (httpServer) {
            if (typeof httpServer.closeAllConnections === 'function') {
                try { httpServer.closeAllConnections(); } catch (err) { /* ignore */ }
            }
            await new Promise((resolve) => {
                let done = false;
                const finish = () => {
                    if (done) return;
                    done = true;
                    resolve();
                };
                try {
                    httpServer.close(finish);
                } catch (err) {
                    finish();
                }
                // 不等待 WebSocket 关闭握手；尽快释放端口，避免紧接着重启时 EADDRINUSE。
                setTimeout(finish, 300);
            });
        }

        this.log('warn', '桥接已停止');
        this.emitStatus();
    }

    async restart(nextPort) {
        await this.stop();
        if (nextPort) this.port = clampInt(nextPort, 1, 65535, this.port);
        this.stopping = false;
        return this.start();
    }
}

module.exports = { SshBridge, createBridge: (options) => new SshBridge(options) };
