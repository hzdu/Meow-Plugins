// sp-qr.js - 二维码公共工具（网页截图识别、框选区域、本地生成）
// 侧边栏「2FA验证」与「工具箱 - 二维码」共用
// 依赖：js/vendor/jsQR.js（解码）、js/vendor/qrcode.js（生成）

// ===== 扫描当前网页上的二维码 =====
// 页面上的二维码可能是 <img>、<canvas>、SVG 甚至 CSS 绘制，
// 直接读取元素会遇到跨域污染画布的问题，所以统一截取当前标签页可见区域，
// 再用本地 jsQR（js/vendor/jsQR.js）解码。二维码需要完整出现在可见区域内。
async function captureVisibleTabForQR() {
    if (typeof chrome === 'undefined' || !chrome.tabs || !chrome.tabs.captureVisibleTab) {
        throw new Error('capture-unavailable');
    }

    let windowId;
    try {
        // 侧边栏所在窗口不一定是最后聚焦窗口，优先用 getCurrent
        const currentWindow = await chrome.windows.getCurrent();
        if (currentWindow && typeof currentWindow.id === 'number') windowId = currentWindow.id;
    } catch (err) {
        // 忽略，退回默认窗口
    }

    let dataUrl;
    try {
        dataUrl = windowId === undefined
            ? await chrome.tabs.captureVisibleTab({ format: 'png' })
            : await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
    } catch (err) {
        // 指定窗口失败时退回默认窗口再试一次
        if (windowId === undefined) throw err;
        dataUrl = await chrome.tabs.captureVisibleTab({ format: 'png' });
    }

    if (!dataUrl) throw new Error('empty-capture');
    return dataUrl;
}

// 注入到当前网页：全屏遮罩上拖动框选二维码区域，返回 CSS 像素矩形；Esc 或取消返回 null。
// 注意：此函数会被 chrome.scripting.executeScript 序列化后注入页面，不能引用外部变量。
function selectQRRegionInPage(hintText) {
    return new Promise((resolve) => {
        const prevCleanup = window.__meowQRRegionSelectCleanup;
        if (typeof prevCleanup === 'function') {
            try { prevCleanup(); } catch (_) {}
        }

        const host = document.createElement('div');
        host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; display: block;';
        const shadow = host.attachShadow({ mode: 'open' });

        const style = document.createElement('style');
        style.textContent = [
            '.overlay { position: fixed; inset: 0; cursor: crosshair; touch-action: none; user-select: none; -webkit-user-select: none; background: transparent; }',
            '.box { position: fixed; left: 0; top: 0; width: 0; height: 0; box-sizing: border-box; border: 0 solid transparent; box-shadow: 0 0 0 9999px rgba(15, 23, 42, 0.45); pointer-events: none; }',
            '.box.active { border: 2px solid #818cf8; border-radius: 2px; box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.9), 0 0 0 9999px rgba(15, 23, 42, 0.45); }',
            '.hint { position: fixed; top: 16px; left: 50%; transform: translateX(-50%); max-width: calc(100vw - 32px); box-sizing: border-box; padding: 8px 14px; border-radius: 999px; background: rgba(15, 23, 42, 0.9); color: #fff; font: 13px/1.4 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; box-shadow: 0 6px 20px rgba(15, 23, 42, 0.28); }',
            '.size { position: fixed; display: none; padding: 2px 6px; border-radius: 4px; background: rgba(15, 23, 42, 0.9); color: #fff; font: 11px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; pointer-events: none; white-space: nowrap; }'
        ].join('\n');
        shadow.appendChild(style);

        const overlay = document.createElement('div');
        overlay.className = 'overlay';
        const box = document.createElement('div');
        box.className = 'box';
        const hint = document.createElement('div');
        hint.className = 'hint';
        hint.textContent = hintText || '';
        const sizeLabel = document.createElement('div');
        sizeLabel.className = 'size';
        shadow.append(overlay, box, hint, sizeLabel);

        document.documentElement.appendChild(host);

        let startX = 0;
        let startY = 0;
        let dragging = false;
        let finished = false;

        function updateBox(x, y, w, h) {
            box.style.left = x + 'px';
            box.style.top = y + 'px';
            box.style.width = w + 'px';
            box.style.height = h + 'px';
            box.classList.add('active');
            sizeLabel.style.display = 'block';
            sizeLabel.textContent = Math.round(w) + ' × ' + Math.round(h);
            const labelTop = y > 26 ? y - 24 : Math.min(window.innerHeight - 22, y + h + 6);
            sizeLabel.style.left = Math.max(4, Math.min(window.innerWidth - 80, x)) + 'px';
            sizeLabel.style.top = labelTop + 'px';
        }

        function onPointerDown(e) {
            if (e.button !== undefined && e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            dragging = true;
            startX = e.clientX;
            startY = e.clientY;
            try { overlay.setPointerCapture(e.pointerId); } catch (_) {}
            updateBox(startX, startY, 0, 0);
        }

        function onPointerMove(e) {
            if (!dragging) return;
            e.preventDefault();
            e.stopPropagation();
            const x1 = Math.max(0, Math.min(window.innerWidth, e.clientX));
            const y1 = Math.max(0, Math.min(window.innerHeight, e.clientY));
            updateBox(Math.min(startX, x1), Math.min(startY, y1), Math.abs(x1 - startX), Math.abs(y1 - startY));
        }

        function onPointerUp(e) {
            if (!dragging) return;
            e.preventDefault();
            e.stopPropagation();
            dragging = false;
            const x1 = Math.max(0, Math.min(window.innerWidth, e.clientX));
            const y1 = Math.max(0, Math.min(window.innerHeight, e.clientY));
            const x = Math.min(startX, x1);
            const y = Math.min(startY, y1);
            const w = Math.abs(x1 - startX);
            const h = Math.abs(y1 - startY);
            if (w < 8 || h < 8) {
                finish(null);
                return;
            }
            finish({ x, y, width: w, height: h, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight });
        }

        function onPointerCancel() {
            if (!dragging) return;
            dragging = false;
            finish(null);
        }

        function onLostCapture() {
            if (!dragging) return;
            dragging = false;
            finish(null);
        }

        function onKeyDown(e) {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                finish(null);
            }
        }

        function onContextMenu(e) {
            e.preventDefault();
            e.stopPropagation();
        }

        function cleanup() {
            window.removeEventListener('keydown', onKeyDown, true);
            overlay.removeEventListener('pointerdown', onPointerDown);
            overlay.removeEventListener('pointermove', onPointerMove);
            overlay.removeEventListener('pointerup', onPointerUp);
            overlay.removeEventListener('pointercancel', onPointerCancel);
            overlay.removeEventListener('lostpointercapture', onLostCapture);
            overlay.removeEventListener('contextmenu', onContextMenu);
            if (host.parentNode) host.parentNode.removeChild(host);
            if (window.__meowQRRegionSelectCleanup === cleanup) delete window.__meowQRRegionSelectCleanup;
        }

        function finish(value) {
            if (finished) return;
            finished = true;
            cleanup();
            // 等遮罩真正从画面上消失后再让侧边栏截图，避免把遮罩拍进去
            requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => resolve(value), 50)));
        }

        window.__meowQRRegionSelectCleanup = cleanup;
        window.addEventListener('keydown', onKeyDown, true);
        overlay.addEventListener('pointerdown', onPointerDown);
        overlay.addEventListener('pointermove', onPointerMove);
        overlay.addEventListener('pointerup', onPointerUp);
        overlay.addEventListener('pointercancel', onPointerCancel);
        overlay.addEventListener('lostpointercapture', onLostCapture);
        overlay.addEventListener('contextmenu', onContextMenu);
    });
}

// 在当前标签页进入框选模式，返回 { x, y, width, height, viewportWidth, viewportHeight } 或 null（取消）
async function promptQRRegionSelection(hintText) {
    if (typeof chrome === 'undefined' || !chrome.tabs || !chrome.scripting || !chrome.scripting.executeScript) {
        throw new Error('selection-unavailable');
    }
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    if (!tab || typeof tab.id !== 'number') throw new Error('no-active-tab');

    const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: selectQRRegionInPage,
        args: [hintText || '']
    });
    return results && results[0] ? results[0].result : null;
}

function decodeQRFromDataUrl(dataUrl, region) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
            try {
                const naturalWidth = img.naturalWidth || img.width;
                const naturalHeight = img.naturalHeight || img.height;
                if (!naturalWidth || !naturalHeight) {
                    resolve(null);
                    return;
                }
                if (typeof jsQR !== 'function') {
                    reject(new Error('jsQR-missing'));
                    return;
                }

                const canvas = document.createElement('canvas');
                let ctx;

                if (region) {
                    // 框选区域：按截图与视口的比例换算成图片像素，只裁出该区域并补一圈白边作为静区
                    const scaleX = naturalWidth / Math.max(1, region.viewportWidth);
                    const scaleY = naturalHeight / Math.max(1, region.viewportHeight);
                    let sx = Math.round(region.x * scaleX);
                    let sy = Math.round(region.y * scaleY);
                    let sw = Math.round(region.width * scaleX);
                    let sh = Math.round(region.height * scaleY);
                    sx = Math.max(0, Math.min(naturalWidth - 1, sx));
                    sy = Math.max(0, Math.min(naturalHeight - 1, sy));
                    sw = Math.max(1, Math.min(naturalWidth - sx, sw));
                    sh = Math.max(1, Math.min(naturalHeight - sy, sh));

                    const pad = Math.max(16, Math.round(Math.max(sw, sh) * 0.08));
                    canvas.width = sw + pad * 2;
                    canvas.height = sh + pad * 2;
                    ctx = canvas.getContext('2d', { willReadFrequently: true });
                    if (!ctx) {
                        resolve(null);
                        return;
                    }
                    ctx.fillStyle = '#ffffff';
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                    ctx.drawImage(img, sx, sy, sw, sh, pad, pad, sw, sh);
                } else {
                    // 整页自动识别：超大截图先等比缩到 2200px 内，兼顾识别率和耗时
                    const scale = Math.min(1, 2200 / Math.max(naturalWidth, naturalHeight));
                    const width = Math.max(1, Math.round(naturalWidth * scale));
                    const height = Math.max(1, Math.round(naturalHeight * scale));
                    canvas.width = width;
                    canvas.height = height;
                    ctx = canvas.getContext('2d', { willReadFrequently: true });
                    if (!ctx) {
                        resolve(null);
                        return;
                    }
                    ctx.drawImage(img, 0, 0, width, height);
                }

                const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
                resolve(jsQR(pixels.data, canvas.width, canvas.height, { inversionAttempts: 'attemptBoth' }));
            } catch (err) {
                reject(err);
            }
        };
        img.onerror = () => reject(new Error('image-decode-failed'));
        img.src = dataUrl;
    });
}

// ===== 本地生成二维码 =====
// 用 qrcode-generator（js/vendor/qrcode.js）把字符串画到 canvas 上。
// 返回 { size, modules }；内容过长等无法生成的情况会抛出错误。
function renderQRCodeToCanvas(canvas, text, options) {
    if (!canvas) throw new Error('canvas-missing');
    if (typeof qrcode !== 'function') throw new Error('qrcode-lib-missing');

    // 库默认按单字节截断，中文会乱码；切到库内置的 UTF-8 编码
    if (qrcode.stringToBytesFuncs && qrcode.stringToBytesFuncs['UTF-8']) {
        qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
    }

    const opts = options || {};
    const qr = qrcode(0, opts.errorCorrectionLevel || 'M');
    qr.addData(String(text), 'Byte');
    qr.make();

    const count = qr.getModuleCount();
    const margin = 4;
    const targetSize = opts.size || 320;
    const cell = Math.max(2, Math.floor(targetSize / (count + margin * 2)));
    const size = (count + margin * 2) * cell;

    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas-ctx-missing');

    ctx.fillStyle = opts.lightColor || '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = opts.darkColor || '#000000';
    for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
            if (qr.isDark(r, c)) {
                ctx.fillRect((c + margin) * cell, (r + margin) * cell, cell, cell);
            }
        }
    }

    return { size: size, modules: count };
}
