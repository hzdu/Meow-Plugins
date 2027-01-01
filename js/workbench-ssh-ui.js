/* workbench-ssh-ui.js — 提示、确认框、弹窗与输入提示
   工作台 SSH 功能模块，按 views/workbench.html 中的顺序加载。
*/

'use strict';

function toast(message, type) {
    var stack = $('glass-toast-stack');
    if (!stack) return;

    var el = document.createElement('div');
    el.className = 'glass-toast' + (type ? ' ' + type : '');
    var icon = type === 'error' ? 'fa-circle-exclamation'
        : type === 'success' ? 'fa-circle-check' : 'fa-circle-info';
    el.innerHTML = '<i class="fa-regular ' + icon + '"></i><span>' + esc(message) + '</span>';
    stack.appendChild(el);

    setTimeout(function () {
        el.classList.add('leaving');
        setTimeout(function () {
            if (el.parentNode) el.parentNode.removeChild(el);
        }, 220);
    }, 2600);
}

function confirmDialog(options) {
    if (typeof window.showConfirmDialog === 'function') {
        try {
            return Promise.resolve(window.showConfirmDialog(options)).catch(function () {
                return options && options.distinguishDismiss ? null : false;
            });
        } catch (e) { /* fall through */ }
    }
    return Promise.resolve(window.confirm(options && options.message ? options.message : '确定继续？'));
}

function legacyCopyText(text) {
    return new Promise(function (resolve, reject) {
        var area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.left = '-9999px';
        area.style.top = '0';
        document.body.appendChild(area);
        area.select();
        area.setSelectionRange(0, area.value.length);
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { /* ignore */ }
        if (area.parentNode) area.parentNode.removeChild(area);
        if (ok) resolve();
        else reject(new Error('复制命令不可用'));
    });
}

function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            return navigator.clipboard.writeText(text).catch(function () {
                return legacyCopyText(text);
            });
        } catch (e) {
            return legacyCopyText(text);
        }
    }
    return legacyCopyText(text);
}

// ======================================================================
// 模态框
// ======================================================================

function openModal(id) {
    var modal = $(id);
    if (!modal) return;
    modal.classList.remove('hidden');
    void modal.offsetWidth;
    modal.classList.add('visible');
}

function closeModal(id) {
    var modal = $(id);
    if (!modal) return;
    modal.classList.remove('visible');
    setTimeout(function () {
        if (!modal.classList.contains('visible')) modal.classList.add('hidden');
    }, 200);
}

function bindModalDismiss(id) {
    var modal = $(id);
    if (!modal) return;
    modal.addEventListener('mousedown', function (e) {
        if (e.target === modal || e.target.classList.contains('modal-overlay')) {
            closeModal(id);
        }
    });
    Array.prototype.forEach.call(modal.querySelectorAll('[data-close]'), function (btn) {
        btn.addEventListener('click', function () { closeModal(id); });
    });
}

function openPrompt(options) {
    $('glass-prompt-title').textContent = options.title || '输入';
    $('glass-prompt-label').textContent = options.label || '名称';
    var input = $('glass-prompt-input');
    input.maxLength = options.maxLength || 40;
    input.value = options.value || '';
    input.placeholder = options.placeholder || '';
    var choice = $('glass-prompt-choice');
    $('glass-prompt-choice-field').classList.toggle('hidden', !options.choice);
    choice.replaceChildren();
    if (options.choice) {
        $('glass-prompt-choice-label').textContent = options.choice.label;
        options.choice.items.forEach(function (item) {
            choice.add(new Option(item.name, item.id));
        });
        choice.value = options.choice.value;
    }
    var hint = $('glass-prompt-hint');
    if (options.hint) {
        hint.textContent = options.hint;
        hint.classList.remove('hidden');
    } else {
        hint.textContent = '';
        hint.classList.add('hidden');
    }
    promptCallback = options.onConfirm || null;
    promptValidator = options.validator || null;
    openModal('glass-prompt-modal');
    setTimeout(function () {
        input.focus();
        input.select();
    }, 60);
}

function submitPrompt() {
    var value = $('glass-prompt-input').value.trim();
    if (!value) {
        toast('名称不能为空', 'error');
        return;
    }
    var choice = $('glass-prompt-choice').value;
    if (promptValidator && promptValidator(value, choice) === false) return;
    var callback = promptCallback;
    promptCallback = null;
    promptValidator = null;
    closeModal('glass-prompt-modal');
    if (callback) callback(value, choice);
}

// ======================================================================
