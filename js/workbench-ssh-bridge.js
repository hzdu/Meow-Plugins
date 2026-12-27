/* workbench-ssh-bridge.js — SSH 桥接设置与状态
   工作台 SSH 功能模块，按 views/workbench.html 中的顺序加载。
*/

'use strict';

// ======================================================================
// 真实 SSH 桥接设置
// ======================================================================

function updateBridgeIndicator(message) {
    var dot = els.bridgeDot;
    var row = els.bridgeStatusRow;
    var text = els.bridgeStatusText;
    var status = bridge.status || 'unknown';

    if (dot) {
        dot.className = 'bridge-dot' +
            (status === 'online' ? ' online' :
                status === 'offline' ? ' offline' :
                    status === 'checking' ? ' checking' : '');
        dot.title = status === 'online' ? '桥接在线' :
            status === 'offline' ? '桥接离线' : '桥接未检测';
    }

    if (row) {
        row.className = 'bridge-status-row' +
            (status === 'online' ? ' online' :
                status === 'offline' ? ' offline' :
                    status === 'checking' ? ' checking' : '');
    }

    if (text) {
        if (message) text.textContent = message;
        else if (status === 'online') text.textContent = '桥接在线 · ' + bridge.url;
        else if (status === 'checking') text.textContent = '正在检测桥接…';
        else if (status === 'offline') text.textContent = '桥接离线，请先运行 ssh-bridge\\start.bat';
        else if (!bridge.token) text.textContent = '尚未配置访问令牌';
        else text.textContent = '尚未检测'; 
    }
}

function openBridgeModal() {
    var url = $('ssh-bridge-url');
    var token = $('ssh-bridge-token');
    if (url) url.value = bridge.url || 'ws://127.0.0.1:8765';
    if (token) {
        token.value = bridge.token || '';
        token.type = 'password';
    }
    var eye = $('btn-ssh-bridge-eye');
    if (eye) eye.innerHTML = '<i class="fa-regular fa-eye"></i>';
    updateBridgeIndicator();
    openModal('ssh-bridge-modal');
    setTimeout(function () {
        if (token) token.focus();
    }, 60);
    if (bridge.token) refreshBridgeStatus();
}

function refreshBridgeStatus() {
    if (!bridge.token) {
        bridge.status = 'unconfigured';
        updateBridgeIndicator();
        return;
    }
    if (!(window.MeowSshReal && window.MeowSshReal.probe)) {
        bridge.status = 'offline';
        updateBridgeIndicator('真实终端组件未加载');
        return;
    }

    bridge.status = 'checking';
    updateBridgeIndicator();
    window.MeowSshReal.probe(bridge.url, bridge.token, 2500).then(function () {
        bridge.status = 'online';
        updateBridgeIndicator();
    }).catch(function (err) {
        bridge.status = 'offline';
        updateBridgeIndicator(err && err.message ? err.message : undefined);
    });
}

function saveBridgeConfig() {
    var url = String(($('ssh-bridge-url') || {}).value || '').trim();
    var token = String(($('ssh-bridge-token') || {}).value || '').trim();
    var button = $('btn-ssh-bridge-save');

    if (!url) {
        toast('请填写桥接地址', 'error');
        return;
    }
    if (!token) {
        toast('请填写访问令牌', 'error');
        return;
    }
    if (!(window.MeowSshReal && window.MeowSshReal.probe)) {
        toast('真实终端组件未加载，请刷新页面', 'error');
        return;
    }

    try {
        window.MeowSshReal.buildWsUrl(url, token);
    } catch (err) {
        toast(err.message, 'error');
        return;
    }

    if (button) button.disabled = true;
    bridge.status = 'checking';
    updateBridgeIndicator('正在测试桥接…');

    window.MeowSshReal.probe(url, token, 3500).then(function () {
        bridge.url = url;
        bridge.token = token;
        bridge.status = 'online';
        saveBridge();
        resetLocalBridge();
        updateBridgeIndicator();
        toast('桥接连接成功，已保存', 'success');
        setTimeout(function () { closeModal('ssh-bridge-modal'); }, 350);
    }).catch(function (err) {
        bridge.status = 'offline';
        updateBridgeIndicator(err && err.message ? err.message : undefined);
        toast('桥接连接失败：' + (err && err.message ? err.message : '未知错误'), 'error');
    }).then(function () {
        if (button) button.disabled = false;
    });
}
