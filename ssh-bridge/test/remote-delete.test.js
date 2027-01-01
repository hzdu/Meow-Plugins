'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createBridge } = require('../bridge-core');

function remove(path, { mode = 0o040755, op = 'delete-dir', exec, unlink, fileOnly } = {}) {
    const bridge = createBridge();
    const session = {
        id: 'session',
        client: { exec },
        sftp: { lstat: (_, cb) => cb(null, { mode }), unlink }
    };
    return new Promise((resolve) => {
        bridge.send = (_, response) => resolve(response);
        bridge.handleSftp(null, session, { reqId: 'request', op, path, fileOnly });
    });
}

function commandResult(output, errors, code, calls = []) {
    return (command, cb) => {
        const stream = new EventEmitter();
        stream.stderr = new PassThrough();
        stream.end = (input) => {
            calls.push({ command, input });
            stream.emit('data', output);
            stream.stderr.end(errors);
            stream.emit('close', code);
        };
        cb(null, stream);
    };
}

test('目录只执行一次固定命令，特殊字符只出现在标准输入中', async () => {
    const path = "/tmp/- 中文 ' $() [abc] \\ ";
    const calls = [];
    const response = await remove(path, { exec: commandResult('meow-removed\n', '', 0, calls) });
    assert.equal(response.type, 'sftp-ok');
    assert.equal(response.path, path);
    assert.equal(calls.length, 1);
    assert.match(calls[0].command, /rm -rf -- "\$target"/);
    assert.ok(!calls[0].command.includes(path));
    assert.equal(calls[0].input, path + '\n');
});

test('拒绝无效目录、根目录及其变体，不执行命令', async () => {
    for (const path of ['', '/', '//', '/.', '/x/..', '/x/../y', '/x/', 'x', '/x\0y', '/x\ny', '/x\ry']) {
        const response = await remove(path);
        assert.equal(response.type, 'sftp-error');
        assert.match(response.message, /路径/);
    }
});

test('普通文件和链接只调用 unlink，目录和文件互换时拒绝删除', async () => {
    for (const mode of [0o100644, 0o120777]) {
        const removed = [];
        const response = await remove('/tmp/file', {
            mode, op: 'delete', fileOnly: true,
            unlink: (path, cb) => { removed.push(path); cb(); }
        });
        assert.equal(response.type, 'sftp-ok');
        assert.deepEqual(removed, ['/tmp/file']);
        assert.match((await remove('/tmp/file', { mode })).message, /目标类型已变更/);
    }
    assert.match((await remove('/tmp/dir', { op: 'delete', fileOnly: true })).message, /目标类型已变更/);
});

test('旧版 delete 也能在服务器删除目录，关闭通道时核对退出码和完成标记', async () => {
    const legacy = await remove('/tmp/dir', { op: 'delete', exec: commandResult('meow-removed\n', '', 0) });
    assert.equal(legacy.type, 'sftp-ok');
    for (const exec of [commandResult('', '', 0), commandResult('meow-removed\n', '', 1),
        commandResult('meow-removed\n', '', undefined), (_, cb) => cb(new Error('exec rejected'))]) {
        const response = await remove('/tmp/dir', { exec });
        assert.equal(response.type, 'sftp-error');
        assert.match(response.message, /命令执行权限/);
    }
    const denied = await remove('/tmp/dir', { exec: commandResult('', 'rm: Permission denied\n', 1) });
    assert.match(denied.message, /权限不足/);
});

test('请求超时后关闭通道，迟到的 exec 回调不会收到删除路径', async (t) => {
    let expire;
    t.mock.method(global, 'setTimeout', (fn) => { expire = fn; return {}; });
    let ready;
    let closed = 0;
    const stream = new EventEmitter();
    stream.stderr = new PassThrough();
    stream.close = () => { closed++; };
    const late = remove('/tmp/dir', { exec: (_, cb) => { ready = cb; } });
    expire();
    assert.match((await late).message, /删除超时/);
    ready(null, stream);
    assert.equal(closed, 1);

    stream.end = () => {};
    const stalled = remove('/tmp/dir', { exec: (_, cb) => cb(null, stream) });
    expire();
    assert.match((await stalled).message, /删除超时/);
    assert.equal(closed, 2);
});
