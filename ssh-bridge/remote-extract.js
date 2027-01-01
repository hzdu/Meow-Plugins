'use strict';

// 只执行固定的 sh 程序。格式和路径从标准输入逐行读取，文件名不会作为命令解析。
const EXTRACT_PROGRAM = String.raw`
set -eu
unset TAR_OPTIONS GZIP UNZIP UNZIPOPT ZIPINFO ZIPINFOOPT CDPATH GLOBIGNORE
IFS= read -r format
IFS= read -r archive
IFS= read -r target
IFS= read -r overwrite

fail() { printf '%s\n' "$1" >&2; exit 1; }
exists() { [ -e "$1" ] || [ -L "$1" ]; }
[ -f "$archive" ] && [ ! -L "$archive" ] || fail "请选择普通压缩文件。"
dir=$(dirname "$archive")
if [ "$target" != "$dir" ] && exists "$target"; then fail "目标名称已存在，请换一个名称。"; fi

# 只有临时目录需要私有权限。解压时沿用 SSH 会话的 umask，避免网站进程无法读取插件。
work=$(umask 077; mktemp -d "$dir/.meow-extract-XXXXXXXX")
trap 'cd /; rm -rf -- "$work"' EXIT
trap 'exit 1' HUP INT TERM
out="$work/files"
mkdir "$out"

if [ "$format" = zip ]; then
    command -v unzip >/dev/null || fail "服务器缺少 unzip，无法解压 ZIP 文件。"
    command -v stat >/dev/null || fail "服务器缺少 stat，无法核对 ZIP 解压结果。"
    unzip -l "$archive" > "$work/list" 2> "$work/warnings" || fail "ZIP 文件已损坏或无法读取。"
    # Info-ZIP 可在解压前识别链接，精简版 unzip 可能没有 -Z 选项。
    zipinfo=0
    if unzip -Z -l "$archive" > "$work/modes" 2>/dev/null; then
        zipinfo=1
        if grep -q '^[lbcps][rwx-]' "$work/modes"; then fail "压缩包包含链接或特殊文件。"; fi
    fi
else
    command -v tar >/dev/null || fail "服务器缺少 tar，无法解压 TAR 文件。"
    if [ "$format" = tar.gz ]; then
        tar -tzvf "$archive" > "$work/list" 2> "$work/warnings" || {
            command -v gzip >/dev/null || fail "服务器缺少 gzip，无法解压 TAR.GZ 文件。"
            fail "TAR.GZ 文件已损坏或无法读取。"
        }
    else
        tar -tvf "$archive" > "$work/list" 2> "$work/warnings" || fail "TAR 文件已损坏或无法读取。"
    fi
fi

# BusyBox 列目录时已移除越界前缀，只在标准错误中提示。
if grep -qi 'removing leading' "$work/warnings"; then
    fail "压缩包包含不安全的路径，已停止解压。"
fi

# 检查成员类型和路径，不还原链接、设备文件或越界路径。
awk -v fmt="$format" '
    fmt == "zip" && ($1 !~ /^[0-9]+$/ || NF < 4) { next }
    fmt != "zip" && !/^[-d]/ { print "压缩包包含链接或特殊文件。"; exit 1 }
    {
        gsub(/\\/, "/")
        if (/(^|[[:space:]])(\/|[A-Za-z]:\/)/ || /(^|[[:space:]\/])\.\.(\/|$)/) {
            print "压缩包包含不安全的路径，已停止解压。"
            exit 1
        }
    }
' "$work/list" >&2

# ZIP 内同一路径可能有多版，只在独立临时目录中让最后一版生效。
case "$format" in
    zip) unzip -qo "$archive" -d "$out" </dev/null || fail "ZIP 解压失败，请检查文件是否加密或损坏。" ;;
    tar.gz) tar -xzf "$archive" -C "$out" -ok --no-same-permissions ;;
    tar) tar -xf "$archive" -C "$out" -ok --no-same-permissions ;;
esac
chmod u+rwx "$out"
find "$out" ! -type f ! -type d -print -quit > "$work/special"
[ ! -s "$work/special" ] || fail "压缩包包含链接或特殊文件。"

# 先核对解压结果，再合并到目标，避免把缺文件或被截断的插件发布到网站。
if [ "$format" = zip ]; then
    (cd "$out" && find . -type f -exec stat -c "%s %n" {} +) > "$work/actual"
    count=$(awk -v zipinfo="$zipinfo" '
        NR == FNR {
            if ($1 !~ /^[0-9]+$/ || $3 !~ /^[0-9]+:[0-9]+/ || NF < 4) next
            size = $1
            # unzip -l 在时间和文件名之间留三个空格，保留文件名本身的空格。
            sub(/^[[:space:]]*[0-9]+[[:space:]]+[^ ]+[[:space:]]+[^ ]+   /, "")
            gsub(/\\/, "/")
            gsub(/\/+/, "/")
            gsub(/(^|\/)\.\//, "/")
            sub(/^\//, "")
            if ($0 != "" && $0 !~ /\/$/) expected[$0] = size
            next
        }
        {
            size = $1
            sub(/^[0-9]+ \.\//, "")
            actual[$0] = size
            sizes[size]++
            count++
        }
        END {
            for (name in expected) {
                bytes = expected[name]
                # 部分精简版 unzip 把非 ASCII 字符列为问号，此时仍核对各个长度的文件数。
                checkName = zipinfo || !index(name, "?")
                sizes[bytes]--
                if (sizes[bytes] < 0 || (checkName && (!(name in actual) || actual[name] != bytes))) {
                    print "ZIP 解压结果不完整，请检查文件「" name "」。" > "/dev/stderr"
                    exit 1
                }
                total++
            }
            if (count != total) {
                print "ZIP 解压后的文件数量与压缩包不一致。" > "/dev/stderr"
                exit 1
            }
            print count + 0
        }
    ' "$work/list" "$work/actual")
fi

# 新增项不覆盖检查之后才出现的目标，也不移入同名目录。
publish_new() {
    mv -nT "$1" "$2"
    if exists "$1"; then fail "目标名称已存在，请换一个名称。"; fi
}

# 在临时目录中逐层遍历，目标中尚不存在的目录可整棵移入。
merge_files() {
    for item in * .[!.]* ..?*; do
        [ -e "$item" ] || continue
        dest="$1/$item"
        if ! exists "$dest"; then
            if [ "$2" = apply ]; then publish_new "./$item" "$dest"; fi
        elif [ "$overwrite" != 1 ]; then
            fail "当前目录已存在「$item」，请更新扩展或解压到新文件夹。"
        elif [ -L "$dest" ]; then
            fail "目标是符号链接，无法覆盖「$dest」。"
        elif [ "$dest" -ef "$archive" ] || [ "$dest" -ef "$work" ]; then
            fail "不能覆盖原压缩包或解压临时目录「$dest」。"
        elif [ -d "$item" ] && [ -d "$dest" ]; then
            cd "./$item"
            merge_files "$dest" "$2"
            cd ..
        elif [ -f "$item" ] && [ -f "$dest" ]; then
            if [ "$2" = apply ]; then mv -fT "./$item" "$dest"; fi
        else
            fail "目标类型冲突，无法覆盖「$dest」。"
        fi
    done
}

if [ "$target" = "$dir" ]; then
    # 先检查整棵目录树，避免因深层的类型冲突而只更新一部分文件。
    cd "$out"
    merge_files "$dir" check
    merge_files "$dir" apply
    find . -type f -print -quit > "$work/remaining"
    [ ! -s "$work/remaining" ] || fail "部分文件未能合并，请检查目标目录。"
else
    publish_new "$out" "$target"
fi
if [ "$format" = zip ]; then printf 'files=%s\n' "$count"; fi
printf '%s\n' meow-extracted
`;

const EXTRACT_COMMAND = "sh -c '" + EXTRACT_PROGRAM.replace(/'/g, "'\\''") + "'";

function extractRemoteArchive(client, source, target, overwrite) {
    return new Promise((resolve, reject) => {
        const extension = /\.(zip|tar\.gz|tar)$/i.exec(source);
        if (!extension || /[\r\n]/.test(source + target)) {
            reject(new Error('压缩文件格式不支持或路径包含换行符。'));
            return;
        }
        client.exec(EXTRACT_COMMAND, (err, stream) => {
            if (err) return reject(err);
            let output = '';
            let errors = '';
            const timer = setTimeout(() => {
                reject(new Error('解压超时，请刷新目录检查结果。'));
                stream.close();
            }, 600000);
            stream.on('data', (chunk) => { output = (output + chunk).slice(-512); });
            stream.stderr.setEncoding('utf8');
            stream.stderr.on('data', (chunk) => { errors = (errors + chunk).slice(-1024); });
            stream.once('error', (error) => {
                clearTimeout(timer);
                reject(error);
            });
            stream.once('close', (code) => {
                clearTimeout(timer);
                if (code === 0 && output.trim().endsWith('meow-extracted')) {
                    const count = /files=(\d+)\s+meow-extracted\s*$/.exec(output);
                    return resolve(count ? Number(count[1]) : undefined);
                }
                reject(new Error(errors.trim().split('\n').pop() || '服务器未能完成解压，请检查 SSH 命令执行权限。'));
            });
            stream.end([extension[1].toLowerCase(), source, target, overwrite ? '1' : '0', ''].join('\n'));
        });
    });
}

module.exports = { extractRemoteArchive };
