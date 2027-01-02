// AI 提示词配置文件
// 集中管理所有 AI 相关提示词，便于修改和维护

function getLinkedAmountPrefix(type) {
    if (type === 'pay_later') return '先用后付（不计收支）';
    return type === 'income' ? '+' : '-';
}

const AI_PROMPTS = {

    /**
     * 月度财务分析提示词
     * @param {number} year - 年份
     * @param {number} month - 月份 (0-11)
     * @param {Array} items - 收支数据数组 [{date, type, amount, note, id}]
     * @param {number} totalIncome - 总收入
     * @param {number} totalExpense - 总支出
     * @param {string} lang - 语言代码 (如 'zh-CN', 'en')
     * @param {Array} [assets] - 固定资产数组 [{name, type, quantity, payment, note}]
     * @param {Array} [links] - 账本关联数组 [{fromDate, fromNote, fromType, fromAmount, toDate, toNote, toType, toAmount}]
     * @returns {string} 完整的 prompt
     */
    financeSummary: (year, month, items, totalIncome, totalExpense, lang, assets, links) => {
        const langHint = (lang || '').startsWith('zh') ? '请用中文回答' : 'Please answer in English';
        let assetsText = '';
        if (Array.isArray(assets) && assets.length > 0) {
            const typeMap = { property: '房产', shop: '门店', vehicle: '车辆', other: '其他' };
            const payMap = { full: '全款', installment: '分期' };
            const usageMap = { 'self-use': '自用', 'rental': '出租' };
            assetsText = '\n\n【固定资产】\n' + assets.map((item, i) => {
                const note = item.note ? `（${item.note}）` : '';
                if (item.type === 'deposit') {
                    const amount = (parseFloat(item.amount) || 0).toFixed(2);
                    return `${i + 1}. 存款: ${item.name || ''} [余额¥${amount}]${note}`;
                }
                const typeLabel = typeMap[item.type] || '其他';
                const payLabel = payMap[item.payment] || '全款';
                const usageLabel = usageMap[item.usage] || '自用';
                const qty = parseInt(item.quantity) || 1;
                const rent = (item.usage === 'rental' && item.rent) ? ` [月租¥${parseFloat(item.rent).toFixed(2)}]` : '';
                return `${i + 1}. ${typeLabel}: ${item.name || ''} ×${qty} [${payLabel}] [${usageLabel}]${rent}${note}`;
            }).join('\n');
        }
        // 账本关联信息
        let linksText = '';
        if (Array.isArray(links) && links.length > 0) {
            linksText = '\n\n【账本关联】\n以下账目之间存在关联关系，请将关联的账目一起分析，说明它们之间的关联关系：\n' + links.map((l, i) => {
                const fromSign = getLinkedAmountPrefix(l.fromType);
                const toSign = getLinkedAmountPrefix(l.toType);
                return `${i + 1}. ${l.fromDate} ${l.fromNote} ${fromSign}¥${l.fromAmount.toFixed(2)} ↔ ${l.toDate} ${l.toNote} ${toSign}¥${l.toAmount.toFixed(2)}`;
            }).join('\n');
        }
        return `你是专业的财务分析师。以下是我 ${year}年${month + 1}月 的收支数据（JSON格式）。` +
            `请分析我的月度财务状况，包括：总收入、总支出、结余、消费特点、是否有异常支出，` +
            `并给出合理的财务建议。${langHint}\n\n数据：\`\`\`json\n${JSON.stringify(items, null, 2)}\n\`\`\`` +
            `\n\n月度汇总：总收入 ¥${totalIncome.toFixed(2)}，总支出 ¥${totalExpense.toFixed(2)}，结余 ¥${(totalIncome - totalExpense).toFixed(2)}。` +
            assetsText + linksText +
			`\n说明：** 不用告诉我你是谁，我不感兴趣\n`+
			`** 使用可爱、粘人的女朋友角度回答\n` + 
			`** 数据返回的格式清晰，排版易于阅读` +
            (linksText ? `\n** 存在关联的账目请一起分析，说明它们之间的关系` : '');
    }

};

/**
 * 日期详情 AI 总结提示词
 * @param {string} dateKey - 日期 YYYY-M-D
 * @param {Array} todos - 待办事项数组
 * @param {Array} financeItems - 财务记录数组 [{type, amount, note, id}]
 * @param {string} lang - 语言代码
 * @param {Array} [preExpenses] - 财务规划数组 [{name, amount, type, completed, recurring, recurDay, enabled}]
 * @param {Array} [assets] - 固定资产数组 [{name, type, quantity, payment, note}]
 * @param {Array} [countdowns] - 倒数日数组 [{title, date, completed}]
 * @param {Object} [finLinksMap] - 账本关联映射 {itemId: [{date, note, type, amount}]}
 * @returns {string} 完整的 prompt
 */
function dateDetailPrompt(dateKey, todos, financeItems, lang, preExpenses, assets, countdowns, finLinksMap) {
    const langHint = (lang || '').startsWith('zh') ? '请用中文回答' : 'Please answer in English';
    const parts = dateKey.split('-');
    const dateStr = `${parts[0]}年${parts[1]}月${parts[2]}日`;

    let todoText = '无';
    if (todos.length > 0) {
        todoText = todos.map((t, i) => {
            const name = typeof t === 'string' ? t : (t.text || t.content || '');
            const done = t.done || t.completed || false;
            return `${i + 1}. ${done ? '[已完成]' : '[未完成]'} ${name}`;
        }).join('\n');
    }

    let financeText = '无';
    if (financeItems.length > 0) {
        financeText = financeItems.map((item, i) => {
            const val = parseFloat(item.amount) || 0;
            const type = item.type === 'pay_later' ? '先用后付（不计收支）' : FIN_TYPE_NAMES[item.type] || '支出';
            // 附加账本关联信息
            let linkAnnotation = '';
            if (finLinksMap && item.id && finLinksMap[item.id]) {
                linkAnnotation = finLinksMap[item.id].map(l => {
                    const lSign = getLinkedAmountPrefix(l.type);
                    return `[关联→ ${l.date} ${l.note} ${lSign}¥${l.amount.toFixed(2)}]`;
                }).join(' ');
            }
            return `${i + 1}. ${type}: ${item.note || ''} ¥${val.toFixed(2)}${linkAnnotation ? ' ' + linkAnnotation : ''}`;
        }).join('\n');
    }

    let preExpenseText = '无';
    if (Array.isArray(preExpenses) && preExpenses.length > 0) {
        preExpenseText = preExpenses.map((item, i) => {
            const val = parseFloat(item.amount) || 0;
            const typeMap = { necessary: '必要支出', unnecessary: '非必要支出', income: '预期收入' };
            const typeLabel = typeMap[item.type] || '支出';
            // 重复任务的本月完成状态由 enabled 字段决定（与UI一致）：
            //   enabled !== false → 本月已完成
            //   enabled === false → 本月待完成
            // 非重复任务使用 completed 字段
            let status;
            if (item.recurring) {
                status = item.enabled !== false ? '[本月已完成]' : '[本月待完成]';
            } else {
                status = item.completed ? '[已完成]' : '[未完成]';
            }
            const completedDateStr = item.completed && item.completedDate ? `（完成于${item.completedDate}）` : '';
            const recur = item.recurring ? `（每月${item.recurDay || 1}号重复）` : '（单次）';
            return `${i + 1}. ${status} ${typeLabel}: ${item.name || ''} ¥${val.toFixed(2)}${recur}${completedDateStr}`;
        }).join('\n');
    }

    // 倒数日数据
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    let countdownText = '无';
    if (Array.isArray(countdowns) && countdowns.length > 0) {
        countdownText = countdowns.map((item, i) => {
            const title = item.title || '';
            const dateStr = item.date || '';
            const completed = item.completed ? '[已完成]' : '[未完成]';
            // 计算距离天数
            let daysLeft = '';
            if (dateStr) {
                const [y, m, d] = dateStr.split('-').map(Number);
                const targetDate = new Date(y, m - 1, d);
                const diff = Math.round((targetDate - today) / (1000 * 60 * 60 * 24));
                if (diff > 0) daysLeft = `（还有${diff}天）`;
                else if (diff === 0) daysLeft = `（今天）`;
                else daysLeft = `（已过${Math.abs(diff)}天）`;
            }
            return `${i + 1}. ${completed} ${title} ${dateStr}${daysLeft}`;
        }).join('\n');
    }

    let assetsText = '';
    if (Array.isArray(assets) && assets.length > 0) {
        const typeMap = { property: '房产', shop: '门店', vehicle: '车辆', other: '其他', deposit: '存款' };
        const payMap = { full: '全款', installment: '分期' };
        const usageMap = { 'self-use': '自用', 'rental': '出租' };
        assetsText = '\n\n【固定资产】\n' + assets.map((item, i) => {
            const note = item.note ? `（${item.note}）` : '';
            if (item.type === 'deposit') {
                const amount = (parseFloat(item.amount) || 0).toFixed(2);
                return `${i + 1}. 存款: ${item.name || ''} [余额¥${amount}]${note}`;
            }
            const typeLabel = typeMap[item.type] || '其他';
            const payLabel = payMap[item.payment] || '全款';
            const usageLabel = usageMap[item.usage] || '自用';
            const qty = parseInt(item.quantity) || 1;
            const rent = (item.usage === 'rental' && item.rent) ? ` [月租¥${parseFloat(item.rent).toFixed(2)}]` : '';
            return `${i + 1}. ${typeLabel}: ${item.name || ''} ×${qty} [${payLabel}] [${usageLabel}]${rent}${note}`;
        }).join('\n');
    }

    return `请分析 ${dateStr} 的日程和财务状况。${langHint}\n\n` +
        `【待办事项】\n${todoText}\n\n` +
        `【财务记录】\n${financeText}\n\n` +
        `【本月财务规划】\n${preExpenseText}\n\n` +
        `【倒数日】\n${countdownText}` +
        assetsText + `\n\n` +
        `请给出简要总结：当天任务完成情况、收支概况、本月财务规划执行情况、即将到来的倒数日提醒（含完成状态），以及简要建议。回答不要太长，控制在 200 字以内。\n` +
		`说明：** 数据返回的格式清晰，排版易于阅读\n` +
		`** 使用可爱、粘人的女朋友角度回答`;
}
