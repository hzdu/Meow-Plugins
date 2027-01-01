// js/meow-confirm.js - iOS 风格确认对话框独立模块
// 用法: const ok = await showConfirmDialog({ message: '确定删除?', type: 'danger' });
// 选项: title, message, type('danger'|'warning'|'info'), confirmText, cancelText, defaultConfirm(false=Enter 走取消)
// 返回: true=确认, false=取消。启用 distinguishDismiss 时，Esc 和点击遮罩返回 null
// 键盘: ←/→ 或 Tab 切换选中按钮，Enter 执行选中按钮，Esc 取消

(function () {
    // 内部 HTML 转义，避免依赖外部
    function _escapeHtml(text) {
        if (text == null) return '';
        return String(text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    // 尝试从全局获取 i18n 文本，无则回退默认值
    function _t(key, fallback) {
        try {
            if (typeof meowI18n !== 'undefined' && meowI18n.t) {
                var val = meowI18n.t(key);
                if (val && val !== key) return val;
            }
        } catch (e) { /* ignore */ }
        return fallback;
    }

    // 默认值缓存（首次调用时解析一次）
    var _defaults = null;
    function _getDefaults() {
        if (_defaults) return _defaults;
        _defaults = {
            title: _t('dialog_title_delete', '删除确认'),
            confirm: _t('dialog_confirm', '确定'),
            cancel: _t('dialog_cancel', '取消')
        };
        return _defaults;
    }

    // 监听语言变化，清空缓存
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener(function (changes, area) {
            if (area === 'sync' && changes.meow_locale) {
                _defaults = null;
            }
        });
    }

    /**
     * 显示 iOS 风格确认对话框
     * @param {Object} options
     * @param {string} [options.title] - 标题
     * @param {string} [options.message] - 提示消息
     * @param {string} [options.type='danger'] - 类型: 'danger' | 'warning' | 'info'
     * @param {string} [options.confirmText] - 确认按钮文本
     * @param {string} [options.cancelText] - 取消按钮文本
     * @param {boolean} [options.defaultConfirm=true] - 传 false 时 Enter 落在"取消"上
     * @param {boolean} [options.distinguishDismiss=false] - 区分主动选择第二项和关闭弹窗
     * @returns {Promise<boolean|null>} true=确认, false=取消, null=仅关闭
     */
    function showConfirmDialog(options) {
        options = options || {};
        var type = options.type || 'danger';
        var d = _getDefaults();
        var title = options.title || d.title;
        var message = options.message || '';
        var confirmText = options.confirmText || d.confirm;
        var cancelText = options.cancelText || d.cancel;
        var dismissed = options.distinguishDismiss ? null : false;

        return new Promise(function (resolve) {
            var overlay = document.createElement('div');
            overlay.className = 'meow-confirm-overlay';

            overlay.innerHTML =
                '<div class="meow-confirm-dialog" role="alertdialog" aria-modal="true">' +
                '   <div class="meow-confirm-body">' +
                '       <div class="meow-confirm-title">' + _escapeHtml(title) + '</div>' +
                '       <div class="meow-confirm-message">' + _escapeHtml(message) + '</div>' +
                '   </div>' +
                '   <div class="meow-confirm-actions">' +
                '       <button class="meow-confirm-btn meow-confirm-btn-cancel" data-result="false">' + _escapeHtml(cancelText) + '</button>' +
                '       <button class="meow-confirm-btn meow-confirm-btn-confirm ' + type + '" data-result="true">' + _escapeHtml(confirmText) + '</button>' +
                '   </div>' +
                '</div>';

            document.body.appendChild(overlay);
            requestAnimationFrame(function () { overlay.classList.add('visible'); });

            var btns = Array.prototype.slice.call(overlay.querySelectorAll('.meow-confirm-btn'));
            // btns[0]=取消, btns[1]=确认；defaultConfirm:false 让 Enter 落在"取消"上
            var selected = (options.defaultConfirm === false) ? 0 : 1;

            function updateSelection() {
                btns.forEach(function (b, i) {
                    if (i === selected) b.classList.add('selected');
                    else b.classList.remove('selected');
                });
            }
            updateSelection();

            var resolved = false;
            function finish(result) {
                if (resolved) return;
                resolved = true;
                overlay.classList.remove('visible');
                document.removeEventListener('keydown', onKeydown);
                setTimeout(function () { overlay.remove(); }, 250);
                resolve(result);
            }

            // 按钮点击 & hover
            btns.forEach(function (b) {
                b.addEventListener('click', function () {
                    finish(b.dataset.result === 'true');
                });
                b.addEventListener('mouseenter', function () {
                    var idx = btns.indexOf(b);
                    if (idx !== selected) { selected = idx; updateSelection(); }
                });
            });

            // 点击遮罩层空白处关闭
            overlay.addEventListener('click', function (e) {
                if (e.target === overlay) finish(dismissed);
            });

            // 键盘导航
            function onKeydown(e) {
                if (e.key === 'Escape') { e.preventDefault(); finish(dismissed); }
                else if (e.key === 'Enter') { e.preventDefault(); finish(btns[selected].dataset.result === 'true'); }
                else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Tab') {
                    e.preventDefault();
                    selected = (selected + 1) % btns.length;
                    updateSelection();
                }
            }
            document.addEventListener('keydown', onKeydown);
        });
    }

    // 暴露到全局
    window.showConfirmDialog = showConfirmDialog;

    /**
     * 显示 iOS 风格输入对话框
     * @param {Object} options
     * @param {string} options.title - 标题
     * @param {string} [options.placeholder] - 输入框占位文本
     * @param {string} [options.defaultValue] - 默认值
     * @param {string} [options.confirmText] - 确认按钮文本
     * @param {string} [options.cancelText] - 取消按钮文本
     * @returns {Promise<string|null>} 输入值，取消则返回 null
     */
    function showPromptDialog(options) {
        options = options || {};
        var d = _getDefaults();
        var title = options.title || '输入';
        var placeholder = options.placeholder || '';
        var defaultValue = options.defaultValue || '';
        var confirmText = options.confirmText || '确定';
        var cancelText = options.cancelText || d.cancel;

        return new Promise(function (resolve) {
            var overlay = document.createElement('div');
            overlay.className = 'meow-confirm-overlay';

            overlay.innerHTML =
                '<div class="meow-confirm-dialog" role="dialog" aria-modal="true">' +
                '   <div class="meow-confirm-body">' +
                '       <div class="meow-confirm-title">' + _escapeHtml(title) + '</div>' +
                '       <div class="meow-prompt-input-wrap">' +
                '           <input type="text" class="meow-prompt-input" placeholder="' + _escapeHtml(placeholder) + '" value="' + _escapeHtml(defaultValue) + '">' +
                '       </div>' +
                '   </div>' +
                '   <div class="meow-confirm-actions">' +
                '       <button class="meow-confirm-btn meow-confirm-btn-cancel" data-result="false">' + _escapeHtml(cancelText) + '</button>' +
                '       <button class="meow-confirm-btn meow-confirm-btn-confirm info" data-result="true">' + _escapeHtml(confirmText) + '</button>' +
                '   </div>' +
                '</div>';

            document.body.appendChild(overlay);
            requestAnimationFrame(function () { overlay.classList.add('visible'); });

            var input = overlay.querySelector('.meow-prompt-input');
            var btns = Array.prototype.slice.call(overlay.querySelectorAll('.meow-confirm-btn'));
            var selected = 1;

            function updateSelection() {
                btns.forEach(function (b, i) {
                    if (i === selected) b.classList.add('selected');
                    else b.classList.remove('selected');
                });
            }
            updateSelection();

            // 聚焦并全选
            setTimeout(function () { input.focus(); input.select(); }, 100);

            var resolved = false;
            function finish(result) {
                if (resolved) return;
                resolved = true;
                overlay.classList.remove('visible');
                document.removeEventListener('keydown', onKeydown);
                setTimeout(function () { overlay.remove(); }, 250);
                resolve(result ? input.value.trim() || null : null);
            }

            btns.forEach(function (b) {
                b.addEventListener('click', function () {
                    finish(b.dataset.result === 'true');
                });
                b.addEventListener('mouseenter', function () {
                    var idx = btns.indexOf(b);
                    if (idx !== selected) { selected = idx; updateSelection(); }
                });
            });

            overlay.addEventListener('click', function (e) {
                if (e.target === overlay) finish(false);
            });

            // 输入框 Enter 确认
            input.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') { e.preventDefault(); finish(true); }
            });

            function onKeydown(e) {
                if (e.key === 'Escape') { e.preventDefault(); finish(false); }
                else if (e.key === 'Enter') { e.preventDefault(); finish(btns[selected].dataset.result === 'true'); }
                else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Tab') {
                    e.preventDefault();
                    selected = (selected + 1) % btns.length;
                    updateSelection();
                }
            }
            document.addEventListener('keydown', onKeydown);
        });
    }

    window.showPromptDialog = showPromptDialog;

    /**
     * 显示 iOS 风格表单对话框（文本 + 下拉）
     * @param {Object} options
     * @param {string} [options.title] - 标题
     * @param {string} [options.message] - 标题下的说明
     * @param {Array} options.fields - [{ type:'text'|'select', name, label, placeholder, defaultValue, options:[{value,label}], hint: 字符串或 (values)=>字符串 }]
     * @param {string} [options.confirmText]
     * @param {string} [options.cancelText]
     * @returns {Promise<Object|null>} 字段名到值的对象，取消返回 null
     */
    function showFormDialog(options) {
        options = options || {};
        var d = _getDefaults();
        var title = options.title || '输入';
        var message = options.message || '';
        var fields = options.fields || [];
        var confirmText = options.confirmText || d.confirm;
        var cancelText = options.cancelText || d.cancel;

        return new Promise(function (resolve) {
            var overlay = document.createElement('div');
            overlay.className = 'meow-confirm-overlay';

            var fieldsHtml = fields.map(function (f, i) {
                var id = 'meow-form-' + i;
                var defaultValue = f.defaultValue == null ? '' : f.defaultValue;
                var labelHtml = f.label ? '<label class="meow-form-label" for="' + id + '">' + _escapeHtml(f.label) + '</label>' : '';
                var controlHtml;
                if (f.type === 'select') {
                    var optsHtml = (f.options || []).map(function (o) {
                        var sel = String(o.value) === String(defaultValue) ? ' selected' : '';
                        return '<option value="' + _escapeHtml(o.value) + '"' + sel + '>' + _escapeHtml(o.label) + '</option>';
                    }).join('');
                    controlHtml = '<select class="meow-form-select" id="' + id + '" data-field="' + _escapeHtml(f.name) + '">' + optsHtml + '</select>';
                } else {
                    controlHtml = '<input type="text" class="meow-prompt-input" id="' + id + '" data-field="' + _escapeHtml(f.name) + '" placeholder="' + _escapeHtml(f.placeholder || '') + '" value="' + _escapeHtml(defaultValue) + '">';
                }
                var isDynamicHint = typeof f.hint === 'function';
                var hintHtml = f.hint ? '<div class="meow-form-hint"' + (isDynamicHint ? ' data-hint-index="' + i + '"' : '') + '>' + (isDynamicHint ? '' : _escapeHtml(f.hint)) + '</div>' : '';
                return '<div class="meow-form-field">' + labelHtml + controlHtml + hintHtml + '</div>';
            }).join('');

            overlay.innerHTML =
                '<div class="meow-confirm-dialog" role="dialog" aria-modal="true">' +
                '   <div class="meow-confirm-body">' +
                '       <div class="meow-confirm-title">' + _escapeHtml(title) + '</div>' +
                (message ? '       <div class="meow-confirm-message">' + _escapeHtml(message) + '</div>' : '') +
                '       <div class="meow-form-fields">' + fieldsHtml + '</div>' +
                '   </div>' +
                '   <div class="meow-confirm-actions">' +
                '       <button class="meow-confirm-btn meow-confirm-btn-cancel" data-result="false">' + _escapeHtml(cancelText) + '</button>' +
                '       <button class="meow-confirm-btn meow-confirm-btn-confirm info" data-result="true">' + _escapeHtml(confirmText) + '</button>' +
                '   </div>' +
                '</div>';

            document.body.appendChild(overlay);
            requestAnimationFrame(function () { overlay.classList.add('visible'); });

            var firstInput = overlay.querySelector('.meow-prompt-input');
            var btns = Array.prototype.slice.call(overlay.querySelectorAll('.meow-confirm-btn'));
            var selected = 1;

            function updateSelection() {
                btns.forEach(function (b, i) {
                    if (i === selected) b.classList.add('selected');
                    else b.classList.remove('selected');
                });
            }
            updateSelection();

            if (firstInput) setTimeout(function () { firstInput.focus(); firstInput.select(); }, 100);

            function collectValues() {
                var values = {};
                Array.prototype.slice.call(overlay.querySelectorAll('[data-field]')).forEach(function (el) {
                    var name = el.getAttribute('data-field');
                    values[name] = el.value != null ? String(el.value).trim() : '';
                });
                return values;
            }

            // 动态提示：hint 可以是随输入变化的函数
            var dynamicHints = Array.prototype.slice.call(overlay.querySelectorAll('[data-hint-index]')).map(function (el) {
                var f = fields[parseInt(el.getAttribute('data-hint-index'), 10)];
                return { el: el, fn: f && f.hint };
            });

            function refreshHints() {
                if (!dynamicHints.length) return;
                var values = collectValues();
                dynamicHints.forEach(function (h) {
                    var text = '';
                    try { text = (typeof h.fn === 'function' && h.fn(values)) || ''; } catch (e) { text = ''; }
                    h.el.textContent = text;
                });
            }

            overlay.addEventListener('input', refreshHints);
            overlay.addEventListener('change', refreshHints);
            refreshHints();

            var resolved = false;
            function finish(result) {
                if (resolved) return;
                resolved = true;
                overlay.classList.remove('visible');
                document.removeEventListener('keydown', onKeydown);
                setTimeout(function () { overlay.remove(); }, 250);
                resolve(result ? collectValues() : null);
            }

            btns.forEach(function (b) {
                b.addEventListener('click', function () {
                    finish(b.dataset.result === 'true');
                });
                b.addEventListener('mouseenter', function () {
                    var idx = btns.indexOf(b);
                    if (idx !== selected) { selected = idx; updateSelection(); }
                });
            });

            overlay.addEventListener('click', function (e) {
                if (e.target === overlay) finish(false);
            });

            Array.prototype.slice.call(overlay.querySelectorAll('.meow-prompt-input')).forEach(function (input) {
                input.addEventListener('keydown', function (e) {
                    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
                });
            });

            function onKeydown(e) {
                // 下拉框内部的上下/左右/Tab 交给原生控件处理
                if (e.target && e.target.tagName === 'SELECT' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Tab' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) return;
                if (e.key === 'Escape') { e.preventDefault(); finish(false); }
                else if (e.key === 'Enter') { e.preventDefault(); finish(true); }
                else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Tab') {
                    e.preventDefault();
                    selected = (selected + 1) % btns.length;
                    updateSelection();
                }
            }
            document.addEventListener('keydown', onKeydown);
        });
    }

    window.showFormDialog = showFormDialog;
})();
