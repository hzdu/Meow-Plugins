// utils.js - popup.html / sidepanel.html / views 共用的转义与校验工具
// 这里放的是"渲染前必须有"的函数，任何一侧都能调用，避免出现平行实现。

function escapeHtml(text) {
    if (text == null) return '';
    return String(text)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

// 相对路径不带协议，在扩展页里只会 404 不会外联；带协议的只放行这几个，data: 只认图片
function isSafeHtmlUrl(value) {
    const s = String(value || '').trim().toLowerCase();
    if (s.startsWith('data:image/')) return true;
    if (!/^[a-z][a-z0-9+.-]*:/.test(s)) return true;
    return /^(https?:|mailto:|tel:|blob:)/.test(s);
}

const FIN_TYPE_NAMES = {
    income: '收入', expense: '支出', deposit: '存款', opening: '期初划入',
    loan: '借款', repay: '还款', pay_later: '先用后付'
};

function getFinTypeLabel(type) {
    const key = Object.hasOwn(FIN_TYPE_NAMES, type) ? type : 'expense';
    return typeof meowI18n !== 'undefined' ? meowI18n.t(key) : FIN_TYPE_NAMES[key];
}

// 这些记录本身不计收支。先用后付的实际扣款只由关联的支出记录入账。
function isNonCashFinType(type) {
    return type === 'deposit' || type === 'opening' || type === 'pay_later';
}

// 只检查直接相连的另一端，关联方向不限。编辑、删除或解除关联后无需同步状态字段。
function hasPayLaterPayment(item, links, getDayItems) {
    const amount = Number(item.amount);
    if (item.type !== 'pay_later' || !item.id || !Number.isFinite(amount) || amount <= 0) return false;
    return links.some(({ from, to }) => {
        const other = from.id === item.id ? to : to.id === item.id ? from : null;
        if (!other?.id) return false;
        const records = getDayItems(other.dateKey);
        return Array.isArray(records) && records.some(record =>
            record.id === other.id && record.type === 'expense' && Number(record.amount) === amount);
    });
}

// 普通收支以外的记录未填写备注时，直接用类型名当标题。
function getFinItemTitle(item, fallback) {
    if (!item) return fallback || '';
    if (item.note) return item.note;
    if (isNonCashFinType(item.type) || item.type === 'loan' || item.type === 'repay') {
        return getFinTypeLabel(item.type);
    }
    return fallback || '';
}

function getFinAmountSign(type) {
    if (type === 'pay_later') return '';
    return (type === 'expense' || type === 'repay') ? '-' : '+';
}

// 备份会上传到 WebDAV 或落成 JSON 文件。注册码的 API 配置（含 Token、地址、字段映射）
// 按需求随备份一起走，换机恢复后直接可用，不必重配。
// 只有"从各家授权服务器拉下来的客户数据缓存"剔除掉：它随时能重新读，
// 在备份里多留一份等于把客户隐私多复制一处。
const MEOW_BACKUP_DROP_KEYS = ['meow_regcode_api_cache'];

function scrubBackupLocal(localData) {
    const src = localData && typeof localData === 'object' ? localData : {};
    const out = Object.assign({}, src);
    MEOW_BACKUP_DROP_KEYS.forEach(k => { delete out[k]; });
    return out;
}

// 把 Base URL 补成 OpenAI 兼容的 chat/completions 完整地址。
// 末尾已带版本段（/v1、/v2、/v1beta…）时只补路径，否则按 /v1 补，
// 避免 https://host/v2 被拼成 https://host/v2/v1/chat/completions 而 404。
function resolveChatCompletionsUrl(baseUrl) {
    const trimmed = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!trimmed) return '';
    if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
    if (/\/v\d+[a-z0-9.]*$/i.test(trimmed)) return trimmed + '/chat/completions';
    return trimmed + '/v1/chat/completions';
}

// 统一旧 Provider/AI Setting 数据：历史报表协议字段映射到 Provider 的接口格式。
function normalizeAIProviderApiType(config) {
    if (config && config.apiType === 'anthropic') return 'anthropic';
    if (config && (config.apiType === 'openai-responses' || config.financeApiFormat === 'responses')) {
        return 'openai-responses';
    }
    return 'openai';
}
