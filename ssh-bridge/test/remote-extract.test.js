'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PassThrough } = require('node:stream');
const { test } = require('node:test');
const { extractRemoteArchive } = require('../remote-extract');

// 用本机 sh 模拟 SSH 的 exec 通道。每个用例独享临时目录。
function fixture(t) {
    const tmp = fs.realpathSync(os.tmpdir());
    const root = fs.mkdtempSync(path.join(tmp, 'meow-extract-test-'));
    t.after(() => {
        assert.equal(fs.realpathSync(root), root);
        assert.equal(path.dirname(root), tmp);
        fs.rmSync(root, { recursive: true, force: true });
    });
    const run = (cmd, args, input) => spawnSync(cmd, args, {
        cwd: root, input, encoding: 'utf8', timeout: 20000, windowsHide: true
    });
    const dir = run('sh', ['-c', 'pwd -P']).stdout.trim();
    assert.ok(dir.endsWith('/' + path.basename(root)));
    const file = (name) => path.join(root, name);
    const client = {
        exec(command, cb) {
            const stream = new PassThrough();
            stream.stderr = new PassThrough();
            stream.end = (input) => {
                assert.equal(input.split('\n')[1], dir + '/plugin.zip');
                assert.ok([dir, dir + '/new'].includes(input.split('\n')[2]));
                fs.writeFileSync(file('run.sh'), 'umask 022\nexport PATH="$PWD/bin:$PATH"\n' + command);
                const result = run('sh', ['run.sh'], input);
                stream.emit('data', result.stdout);
                stream.stderr.end(result.stderr);
                stream.emit('close', result.status);
            };
            cb(null, stream);
        }
    };
    return { file, run, extract: (fresh) => extractRemoteArchive(client, dir + '/plugin.zip',
        fresh ? dir + '/new' : dir, !fresh) };
}

const shell = spawnSync('sh', ['-c', 'command -v stat && command -v unzip'], { windowsHide: true });
const skip = shell.status === 0 ? false : '需要 sh、unzip 和 stat';

test('直接解压多层插件，保留旧文件、隐藏文件和空目录，同路径取最后一份', { skip }, async (t) => {
    const { file, run, extract } = fixture(t);
    // Python 只用来生成带重复成员的测试 ZIP。
    const archive = run(process.platform === 'win32' ? 'python' : 'python3', ['-c', `
import zipfile
with zipfile.ZipFile("plugin.zip", "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("plugin/vendor/autoload.php", "old")
    z.writestr("plugin/vendor/autoload.php", "updated")
    z.writestr("plugin/.htaccess", "hidden")
    z.writestr("plugin/sub dir/.empty", "")
    z.writestr("plugin/empty/", "")
`]);
    if (archive.error && archive.error.code === 'ENOENT') return t.skip('生成测试 ZIP 需要 Python 3');
    assert.equal(archive.status, 0, archive.stderr);
    fs.mkdirSync(file('plugin/vendor'), { recursive: true });
    fs.writeFileSync(file('plugin/vendor/autoload.php'), 'existing');
    fs.writeFileSync(file('plugin/keep'), 'keep');
    assert.equal(await extract(false), 3);
    assert.equal(await extract(true), 3);
    for (const prefix of ['plugin/', 'new/plugin/']) {
        assert.equal(fs.readFileSync(file(prefix + 'vendor/autoload.php'), 'utf8'), 'updated');
        assert.equal(fs.readFileSync(file(prefix + '.htaccess'), 'utf8'), 'hidden');
        assert.equal(fs.statSync(file(prefix + 'sub dir/.empty')).size, 0);
        assert.ok(fs.statSync(file(prefix + 'empty')).isDirectory());
    }
    assert.equal(fs.readFileSync(file('plugin/keep'), 'utf8'), 'keep');
    assert.ok(fs.existsSync(file('plugin.zip')));
});

test('unzip 返回成功但文件缺失、路径错误或长度不符时，不覆盖原文件', { skip }, async (t) => {
    const { file, extract } = fixture(t);
    fs.mkdirSync(file('bin'));
    fs.writeFileSync(file('plugin.zip'), '');
    fs.writeFileSync(file('main.php'), 'original');
    for (const extra of ['', 'printf xyz > "$4/other.php"', 'printf x > "$4/dep.php"']) {
        fs.writeFileSync(file('bin/unzip'), `#!/bin/sh
case "$1" in
    -l) echo "4  2026-01-01 12:00   main.php"
        echo "3  2026-01-01 12:00   dep.php" ;;
    -Z) exit 0 ;;
    -qo) umask > "$PWD/mask"
         printf main > "$4/main.php"
         ${extra}
         exit 0 ;;
esac
`, { mode: 0o755 });
        await assert.rejects(extract(false), /ZIP 解压结果不完整/);
        assert.match(fs.readFileSync(file('mask'), 'utf8').trim(), /^0*22$/);
        assert.equal(fs.readFileSync(file('main.php'), 'utf8'), 'original');
        assert.equal(fs.readdirSync(file('.')).some((name) => name.startsWith('.meow-extract-')), false);
    }
});
