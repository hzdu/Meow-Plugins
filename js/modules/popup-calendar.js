// popup-calendar.js - 日历逻辑 + Tooltip + 待办事项
// 此文件由 popup.js 拆分而来，请勿手动修改源文件 popup.js

// === 日历逻辑 ===
let pickerBaseYear = new Date().getFullYear();

// 切换查看月份后，把选中日期同步到新月份（保留「日」，超出该月天数则取该月最后一天）。
// 账本写入用 selectedDateKey、左侧汇总统计用 currMonth，两者必须同月，否则账单会记进旧月份，
// 当前月的期初/期末/收支看起来就「不随账本计算」。
const syncSelectedDateToViewedMonth = () => {
    const parts = selectedDateKey.split('-');
    const prevDay = parseInt(parts[2], 10) || 1;
    const lastDay = new Date(currYear, currMonth + 1, 0).getDate();
    selectedDateKey = `${currYear}-${currMonth + 1}-${Math.min(prevDay, lastDay)}`;
};

// 选中日期变化后，让右侧任务/账本列表与选中态跟着切到新日期
const refreshPanelsForSelectedDate = () => {
    if (typeof loadAndRenderTaskList === 'function') loadAndRenderTaskList(selectedDateKey);
    if (typeof loadAndRenderFinanceList === 'function') loadAndRenderFinanceList(selectedDateKey);
    if (typeof checkAndHighlightTabs === 'function') checkAndHighlightTabs(selectedDateKey);
};

const renderYearGrid = () => {
    yearGrid.innerHTML = "";
    const startY = pickerBaseYear;
    const endY = startY + 11;
    document.getElementById("picker-year-range").textContent = `${startY} - ${endY}`;
    for (let y = startY; y <= endY; y++) {
        const div = document.createElement("div");
        div.className = `picker-item ${y === currYear ? 'active' : ''}`;
        div.textContent = y;
        div.onclick = () => {
            currYear = y;
            syncSelectedDateToViewedMonth();
            renderYearGrid();
            renderMonthGrid();
            renderCalendar();
            refreshPanelsForSelectedDate();
        };
        yearGrid.appendChild(div);
    }
};

const renderMonthGrid = () => {
    monthGrid.innerHTML = "";
    for (let m = 0; m < 12; m++) {
        const div = document.createElement("div");
        div.className = `picker-item ${m === currMonth ? 'active' : ''}`;
        div.textContent = (m + 1) + meowI18n.t('month_suffix');
        div.onclick = () => {
            currMonth = m;
            date = new Date(currYear, currMonth, 1);
            syncSelectedDateToViewedMonth();
            renderCalendar();
            refreshPanelsForSelectedDate();
            togglePicker(false);
        };
        monthGrid.appendChild(div);
    }
};

const togglePicker = (show) => {
    if (show) {
        datePickerPanel.classList.remove("hidden");
        pickerBaseYear = Math.floor(currYear / 12) * 12; 
        renderYearGrid();
        renderMonthGrid();
    } else {
        datePickerPanel.classList.add("hidden");
    }
};

dateHeaderBtn.addEventListener("click", () => togglePicker(datePickerPanel.classList.contains("hidden")));
prevYearsBtn.addEventListener("click", () => { pickerBaseYear -= 12; renderYearGrid(); });
nextYearsBtn.addEventListener("click", () => { pickerBaseYear += 12; renderYearGrid(); });
let _lastMonthNavFocus = 0;
const handleMonthNav = (dir) => {
    const now = Date.now();
    if (now - _lastMonthNavFocus < 150) return; // Debounce
    _lastMonthNavFocus = now;

    if (dir === -1) {
        currMonth--;
        if (currMonth < 0) { currMonth = 11; currYear--; }
    } else {
        currMonth++;
        if (currMonth > 11) { currMonth = 0; currYear++; }
    }
    syncSelectedDateToViewedMonth();
    renderCalendar();
    refreshPanelsForSelectedDate();
};

prevIcon.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); handleMonthNav(-1); });
nextIcon.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); handleMonthNav(1); });
todayBtn.addEventListener("click", () => { date = new Date(); currYear=date.getFullYear(); currMonth=date.getMonth(); selectedDateKey=`${currYear}-${currMonth+1}-${date.getDate()}`; renderApp(); });

// === 期初余额来源：自动继承上月期末 / 手动指定 ===
// 存储约定：
//   fin_bal_YYYY-M       手动指定的期初余额（仅 manual 时生效）
//   fin_bal_mode_YYYY-M  'auto' | 'manual'；无 mode 时有 fin_bal_ 值视为 manual，否则 auto
const _financeMonthIdx = (y, m) => y * 12 + (m - 1);

const _getBalanceMode = (allData, y, m) => {
    const mode = allData[`fin_bal_mode_${y}-${m}`];
    if (mode === 'auto' || mode === 'manual') return mode;
    return Object.prototype.hasOwnProperty.call(allData, `fin_bal_${y}-${m}`) ? 'manual' : 'auto';
};

// 某月收支净额（存款、期初划入、从存款划入的借款属于内部划转，不计入）
const _getMonthNet = (allData, y, m) => {
    let net = 0;
    const prefix = `fin_${y}-${m}-`;
    Object.keys(allData).forEach(key => {
        if (!key.startsWith(prefix)) return;
        const records = allData[key];
        if (!Array.isArray(records)) return;
        records.forEach(item => {
            if (!item) return;
            const val = parseFloat(item.amount) || 0;
            if (item.type === 'loan') {
                if (!item.fromDepositId) net += val;
            } else if (item.type === 'income') {
                net += val;
            } else if (item.type === 'deposit' || item.type === 'opening') {
                /* 存款、期初划入不计入收支 */
            } else {
                net -= val;
            }
        });
    });
    return net;
};

// 期初划入记录（type=opening）：计入期初余额，不计入收支，删除记录即退回存款
const _getOpeningTransferInfo = (allData, y, m) => {
    const monthKey = `${y}-${m}`;
    const prefix = `fin_${monthKey}-`;
    let total = 0, record = null, storageKey = null;
    Object.keys(allData).forEach(key => {
        if (!key.startsWith(prefix)) return;
        const records = allData[key];
        if (!Array.isArray(records)) return;
        records.forEach(item => {
            if (!item || item.type !== 'opening') return;
            if (item.balanceMonth && item.balanceMonth !== monthKey) return;
            total += parseFloat(item.amount) || 0;
            if (!record) { record = item; storageKey = key; }
        });
    });
    return { total: Math.round(total * 100) / 100, record: record, storageKey: storageKey };
};

// 划入记录落在今天；编辑历史月份时落在该月 1 号
const _getOpeningRecordStorageKey = (y, m) => {
    const now = new Date();
    if (now.getFullYear() === y && now.getMonth() + 1 === m) return `fin_${y}-${m}-${now.getDate()}`;
    return `fin_${y}-${m}-1`;
};

// 最早有财务数据的月份，用作回溯下界，避免无数据时无限递归
const _getEarliestFinanceMonthIdx = (allData) => {
    let min = Infinity;
    Object.keys(allData).forEach(key => {
        const matched = /^fin_(\d{4})-(\d{1,2})-\d{1,2}$/.exec(key)
            || /^fin_(?:balance|bal|end)(?:_mode|_val)?_(\d{4})-(\d{1,2})$/.exec(key);
        if (!matched) return;
        const idx = _financeMonthIdx(parseInt(matched[1], 10), parseInt(matched[2], 10));
        if (idx < min) min = idx;
    });
    return min;
};

// === 本月收支余额 / 期末余额：手动指定的存储约定 ===
//   fin_balance_mode_YYYY-M / fin_balance_val_YYYY-M  本月余值（可为负）
//   fin_end_mode_YYYY-M     / fin_end_val_YYYY-M      期末余额（可为负）
// 手动值会延续：下月期初继承「上月实际显示的期末」。
const _balanceModeKey = (y, m) => `fin_balance_mode_${y}-${m}`;
const _balanceValKey = (y, m) => `fin_balance_val_${y}-${m}`;
const _endModeKey = (y, m) => `fin_end_mode_${y}-${m}`;
const _endValKey = (y, m) => `fin_end_val_${y}-${m}`;

const getMonthBalanceInfo = (allData, y, m, autoBalance) => {
    const mode = allData[_balanceModeKey(y, m)] === 'manual' ? 'manual' : 'auto';
    let value = autoBalance;
    if (mode === 'manual') {
        const raw = allData[_balanceValKey(y, m)];
        const parsed = parseFloat(raw);
        if (isFinite(parsed)) value = parsed;
    }
    return { mode, value: Math.round(value * 100) / 100 };
};

const getMonthEndInfo = (allData, y, m, autoEnd) => {
    const mode = allData[_endModeKey(y, m)] === 'manual' ? 'manual' : 'auto';
    let value = autoEnd;
    if (mode === 'manual') {
        const raw = allData[_endValKey(y, m)];
        const parsed = parseFloat(raw);
        if (isFinite(parsed)) value = parsed;
    }
    return { mode, value: Math.round(value * 100) / 100 };
};

// 计算某月期初余额：手动指定优先，否则继承上月「实际显示的期末」。
// 上月期末 = 上月期初 + 上月最终余值（含手动余），再按手动期末覆盖，
// 保证手动校准能连续传递到下月期初，而不是被账目硬算值覆盖。
const _resolveBeginBalance = (allData, y, m, memo, floor) => {
    const idx = _financeMonthIdx(y, m);
    if (memo.has(idx)) return memo.get(idx);
    if (!isFinite(floor) || idx < floor) return 0;

    let value;
    if (_getBalanceMode(allData, y, m) === 'manual') {
        value = parseFloat(allData[`fin_bal_${y}-${m}`]) || 0;
    } else {
        const py = m === 1 ? y - 1 : y;
        const pm = m === 1 ? 12 : m - 1;
        const netKey = `n${_financeMonthIdx(py, pm)}`;
        let prevNet = memo.get(netKey);
        if (prevNet === undefined) {
            prevNet = _getMonthNet(allData, py, pm);
            memo.set(netKey, prevNet);
        }
        const prevBegin = _resolveBeginBalance(allData, py, pm, memo, floor);
        // 上月最终余值（可能手动指定）→ 上月实际期末（可能手动指定）
        const prevFinalBalance = getMonthBalanceInfo(allData, py, pm, prevNet).value;
        value = getMonthEndInfo(allData, py, pm, prevBegin + prevFinalBalance).value;
    }
    // 期初划入记录累加到期初余额（删除记录后自然回落）
    value = Math.round((value + _getOpeningTransferInfo(allData, y, m).total) * 100) / 100;
    memo.set(idx, value);
    return value;
};

const getMonthBeginInfo = (allData, y, m) => {
    const floor = _getEarliestFinanceMonthIdx(allData);
    return {
        mode: _getBalanceMode(allData, y, m),
        value: _resolveBeginBalance(allData, y, m, new Map(), floor)
    };
};

let _monthBalanceMode = 'auto';
const updateBalanceSourceUI = (mode) => {
    _monthBalanceMode = mode;
    const badge = document.getElementById('month-balance-badge');
    const editBtn = document.getElementById('edit-balance-btn');
    if (!badge) return;
    const isAuto = mode === 'auto';
    // 圆点常显：绿色=自动，红色=手动；手动时点红点即恢复按账目计算（已取代链断图标）
    badge.classList.remove('hidden');
    badge.classList.toggle('mode-manual', !isAuto);
    badge.title = meowI18n.t(isAuto ? 'month_balance_auto_tip' : 'month_balance_manual_tip');
    if (editBtn) editBtn.title = meowI18n.t(isAuto ? 'month_balance_edit_auto_tip' : 'month_balance_edit_manual_tip');
};

let _endSourceMode = 'auto';
const updateEndSourceUI = (mode) => {
    _endSourceMode = mode;
    const badge = document.getElementById('month-end-badge');
    const editBtn = document.getElementById('edit-end-btn');
    if (!badge) return;
    const isAuto = mode === 'auto';
    // 圆点常显：绿色=自动，红色=手动；手动时点红点即恢复自动（已取代链断图标）
    badge.classList.remove('hidden');
    badge.classList.toggle('mode-manual', !isAuto);
    badge.title = meowI18n.t(isAuto ? 'month_end_auto_tip' : 'month_end_manual_tip');
    if (editBtn) editBtn.title = meowI18n.t(isAuto ? 'month_end_edit_auto_tip' : 'month_end_edit_manual_tip');
};

let _beginSourceMode = 'auto';
const updateBeginSourceUI = (mode) => {
    _beginSourceMode = mode;
    const badge = document.getElementById('month-begin-badge');
    const editBtn = document.getElementById('edit-begin-btn');
    if (!badge) return;
    const isAuto = mode === 'auto';
    // 圆点常显：绿色=自动，红色=手动；手动时点红点即恢复自动（已取代链断图标）
    badge.classList.remove('hidden');
    badge.classList.toggle('mode-manual', !isAuto);
    badge.title = meowI18n.t(isAuto ? 'month_begin_auto_tip' : 'month_begin_manual_tip');
    if (editBtn) editBtn.title = meowI18n.t(isAuto ? 'month_begin_edit_auto_tip' : 'month_begin_edit_manual_tip');
};

const renderCalendar = async () => {
    hideCalendarTooltip(); // 隐藏可能残留的 Tooltip
    const allData = await new Promise(r => chrome.storage.sync.get(null, items => r(items || {})));
    calendarAllData = allData; // 缓存供 Tooltip 使用
    let firstDayofMonth = new Date(currYear, currMonth, 1).getDay();
    let lastDateofMonth = new Date(currYear, currMonth + 1, 0).getDate();
    let lastDayofMonth = new Date(currYear, currMonth, lastDateofMonth).getDay();
    let lastDateofLastMonth = new Date(currYear, currMonth, 0).getDate();
    let liTag = "";
    
    let monthTotalIncome = 0;
    let monthTotalExpense = 0;
    const beginInfo = getMonthBeginInfo(allData, currYear, currMonth + 1);
    const beginBalance = beginInfo.value;

    for (let i = firstDayofMonth; i > 0; i--) liTag += `<div class="inactive">${lastDateofLastMonth - i + 1}</div>`;

    for (let i = 1; i <= lastDateofMonth; i++) {
        let dateKey = `${currYear}-${currMonth + 1}-${i}`;
        let activeClass = dateKey === selectedDateKey ? "active" : "";
        let noteData = allData[dateKey]; 
        let markClass = "";
        let countHtml = "";
        if (Array.isArray(noteData) && noteData.length > 0) {
            const hasUnfinished = noteData.some(t => !t.done);
            markClass = hasUnfinished ? "has-unfinished" : "all-finished";
            countHtml = `<span class="task-count" data-tip-type="todo">${noteData.length}</span>`;
        }
        let finHtml = "";
        const finKey = `fin_${dateKey}`;
        const finData = allData[finKey];
        if (Array.isArray(finData) && finData.length > 0) {
            let dayInc = 0, dayExp = 0;
            finData.forEach(item => {
                const val = parseFloat(item.amount) || 0;
                if (item.type === 'loan') {
                    // 借款从固定资产划入时不计入收支（内部划转），外部借款计入收入
                    if (!item.fromDepositId) { dayInc += val; monthTotalIncome += val; }
                } else if (item.type === 'income') { dayInc += val; monthTotalIncome += val; } 
                else if (item.type === 'deposit' || item.type === 'opening') { /* 存款/期初划入不计入收支 */ }
                else { dayExp += val; monthTotalExpense += val; }
            });
            let finClass = "";
            if (dayInc > dayExp) finClass = "fin-tag-green"; 
            else if (dayInc < dayExp) finClass = "fin-tag-red"; 
            else finClass = "fin-tag-orange"; 
            finHtml = `<span class="fin-tag ${finClass}" data-tip-type="finance">¥</span>`;
        }
        const currentY = currYear;
        const currentM = String(currMonth + 1).padStart(2, '0');
        const currentD = String(i).padStart(2, '0');
        const formattedDate = `${currentY}-${currentM}-${currentD}`;
        
        const hasCountdown = myCountdowns.some(c => c.date === formattedDate);
        
        let smokingHtml = "";
        const smokingKey = `smoking_records_${dateKey}`;
        const smokingData = allData[smokingKey];
        if (Array.isArray(smokingData) && smokingData.length > 0) {
            smokingHtml = `<span class="smoking-tag" data-tip-type="smoking">
                <span class="material-icons">smoke_free</span>
                <span class="count">${smokingData.length}</span>
            </span>`;
        }
        
        let cdHtml = "";
        if (hasCountdown) {
            cdHtml = `<span class="material-icons countdown-tag" data-tip-type="countdown">flag</span>`;
        }

        // 财务规划：每月重复任务在对应日期显示角标
        let peRecurHtml = "";
        if (Array.isArray(preExpensesList) && preExpensesList.some(item => {
            if (!item.recurring) return false;
            const effectiveDay = getEffectiveRecurDay(item, currYear, currMonth);
            return effectiveDay === i;
        })) {
            peRecurHtml = `<span class="pe-recur-tag" data-tip-type="prexpense"><span class="material-icons">repeat</span></span>`;
        }

        liTag += `<div class="${activeClass} ${markClass}" data-date="${dateKey}"><span class="day-number">${i}</span>${countHtml}${finHtml}${smokingHtml}${cdHtml}${peRecurHtml}</div>`;
    }
    for (let i = lastDayofMonth; i < 6; i++) liTag += `<div class="inactive">${i - lastDayofMonth + 1}</div>`;
    
    // 多语言日期标题
    if (meowI18n.lang === 'en') {
        const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
        currentDateText.innerText = `${monthNames[currMonth]} ${currYear}`;
    } else {
        currentDateText.innerText = `${currYear}${meowI18n.t('year_suffix')} ${currMonth + 1}${meowI18n.t('month_suffix')}`;
    }

    daysTag.innerHTML = liTag;
    monthBeginVal.innerText = beginBalance.toFixed(2);
    monthBeginVal.title = beginBalance.toFixed(2);
    document.getElementById('month-total-income').innerText = monthTotalIncome.toFixed(2);
    document.getElementById('month-total-expense').innerText = monthTotalExpense.toFixed(2);
    const autoBalance = monthTotalIncome - monthTotalExpense;
    const balanceInfo = getMonthBalanceInfo(allData, currYear, currMonth + 1, autoBalance);
    const monthBalance = balanceInfo.value;
    document.getElementById('month-total-balance').innerText = monthBalance.toFixed(2);
    // 期末余额：自动 = 期初 + 本月余额（含手动余值）；手动则直接显示指定值
    const autoEndBalance = beginBalance + monthBalance;
    const endInfo = getMonthEndInfo(allData, currYear, currMonth + 1, autoEndBalance);
    monthEndVal.innerText = endInfo.value.toFixed(2);
    monthEndVal.title = endInfo.value.toFixed(2);
    updateBeginSourceUI(beginInfo.mode);
    updateBalanceSourceUI(balanceInfo.mode);
    updateEndSourceUI(endInfo.mode);
    addClickEventToDays();
};

const addClickEventToDays = () => {
    document.querySelectorAll(".calendar-days div:not(.inactive)").forEach(day => {
        day.addEventListener("click", async () => {
            selectedDateKey = day.getAttribute("data-date");
            renderCalendar(); loadAndRenderTaskList(selectedDateKey); loadAndRenderFinanceList(selectedDateKey); renderHabitsView(); checkAndHighlightTabs(selectedDateKey);
            await loadSmokingData(); renderSmokingView();
        });
        day.addEventListener("dblclick", async () => {
            const dateKey = day.getAttribute("data-date");
            if (dateKey) await openDateDetail(dateKey);
        });
        // 财务账本拖拽放置
        day.addEventListener("dragover", (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            day.classList.add("drag-over-fin");
        });
        day.addEventListener("dragleave", () => {
            day.classList.remove("drag-over-fin");
        });
        day.addEventListener("drop", async (e) => {
            e.preventDefault();
            e.stopPropagation();
            day.classList.remove("drag-over-fin");
            const targetDateKey = day.getAttribute("data-date");
            if (!targetDateKey) return;
            try {
                const data = JSON.parse(e.dataTransfer.getData("text/plain"));
                const { index: srcIndex, dateKey: srcDateKey } = data;
                if (srcDateKey === targetDateKey) return; // 同一日期，无需移动
                
                // 从源日期中移除该条目
                const srcData = await getStorageData(`fin_${srcDateKey}`);
                const srcList = Array.isArray(srcData) ? srcData : [];
                if (srcIndex < 0 || srcIndex >= srcList.length) return;
                const [movedItem] = srcList.splice(srcIndex, 1);

                // 期初划入记录跟着落到新月份，保证它计入的是所在月份的期初余额
                if (movedItem && movedItem.type === 'opening') {
                    const [ty, tm] = targetDateKey.split('-');
                    movedItem.balanceMonth = `${ty}-${parseInt(tm, 10)}`;
                }
                
                // 移动账本项时，同步更新关联中的 dateKey
                if (movedItem && movedItem.id) {
                    let linksChanged = false;
                    finLinks.forEach(l => {
                        if (l.from.id === movedItem.id && l.from.dateKey === srcDateKey) { l.from.dateKey = targetDateKey; linksChanged = true; }
                        if (l.to.id === movedItem.id && l.to.dateKey === srcDateKey) { l.to.dateKey = targetDateKey; linksChanged = true; }
                    });
                    if (linksChanged) saveFinLinks();
                }
                
                // 保存源日期数据
                if (srcList.length > 0) chrome.storage.sync.set({ [`fin_${srcDateKey}`]: srcList });
                else chrome.storage.sync.remove(`fin_${srcDateKey}`);
                
                // 添加到目标日期
                const targetData = await getStorageData(`fin_${targetDateKey}`);
                const targetList = Array.isArray(targetData) ? targetData : [];
                targetList.push(movedItem);
                chrome.storage.sync.set({ [`fin_${targetDateKey}`]: targetList }, () => {
                    // 刷新视图
                    renderCalendar();
                    checkAndHighlightTabs(selectedDateKey);
                    if (selectedDateKey === srcDateKey || selectedDateKey === targetDateKey) {
                        loadAndRenderFinanceList(selectedDateKey);
                        renderFinanceView();
                    }
                    showToast(`已移动到 ${targetDateKey}`);
                });
            } catch (err) {
                // 忽略非财务拖拽
            }
        });

        // === 日历图标 Tooltip & 点击切换面板 ===
        // 图标类型 → Tab 名称映射
        const tipTypeToTab = {
            'todo': 'todo',
            'finance': 'finance',
            'smoking': 'smoking',
            'countdown': 'countdowns',
            'prexpense': 'pre-expenses'
        };

        day.querySelectorAll('[data-tip-type]').forEach(icon => {
            let hoverTimer = null;
            icon.addEventListener('mouseenter', (e) => {
                const tipType = icon.getAttribute('data-tip-type');
                const dateKey = day.getAttribute('data-date');
                hoverTimer = setTimeout(() => {
                    const rect = icon.getBoundingClientRect();
                    showCalendarTooltip(tipType, dateKey, rect);
                }, 200);
            });
            icon.addEventListener('mouseleave', () => {
                if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
                hideCalendarTooltip();
            });
            icon.addEventListener('click', (e) => {
                e.stopPropagation(); // 阻止冒泡到日期格的 click
                hideCalendarTooltip();

                // 先选中该日期
                const dateKey = day.getAttribute('data-date');
                if (dateKey && dateKey !== selectedDateKey) {
                    selectedDateKey = dateKey;
                    renderCalendar();
                    loadAndRenderTaskList(selectedDateKey);
                    loadAndRenderFinanceList(selectedDateKey);
                    renderHabitsView();
                    checkAndHighlightTabs(selectedDateKey);
                    loadSmokingData().then(renderSmokingView);
                }

                // 切换到对应 Tab
                const tipType = icon.getAttribute('data-tip-type');
                const tabName = tipTypeToTab[tipType];
                if (tabName) {
                    const tabBtn = document.querySelector(`.tab-btn[data-tab="${tabName}"]`);
                    if (tabBtn) tabBtn.click();
                }
            });
        });
    });
};

// === 日历图标 Tooltip 功能 ===
let calendarTooltipEl = null;

const ensureCalendarTooltipEl = () => {
    if (calendarTooltipEl) return calendarTooltipEl;
    calendarTooltipEl = document.createElement('div');
    calendarTooltipEl.className = 'cal-day-tooltip';
    document.body.appendChild(calendarTooltipEl);
    return calendarTooltipEl;
};

const buildTooltipContent = (tipType, dateKey) => {
    const data = calendarAllData;
    const [y, m, d] = dateKey.split('-');
    let html = '';

    if (tipType === 'todo') {
        const tasks = data[dateKey];
        const taskList = Array.isArray(tasks) ? tasks : [];
        const doneCount = taskList.filter(t => t.done).length;
        const todoCount = taskList.length - doneCount;

        html += `<div class="ct-header" style="color:#7c3aed;"><span class="material-icons">check_circle</span>待办事项</div>`;
        html += `<div class="ct-summary"><span>共 ${taskList.length} 项</span><span style="color:#22c55e;">已完成 ${doneCount}</span><span style="color:#ef4444;">待办 ${todoCount}</span></div>`;
        if (taskList.length > 0) {
            html += '<div class="ct-list">';
            taskList.forEach(t => {
                html += `<div class="ct-item ${t.done ? 'done' : ''}">`;
                html += `<span class="material-icons ct-check">${t.done ? 'check_box' : 'check_box_outline_blank'}</span>`;
                html += `<span class="ct-text">${escapeHtml(t.text)}</span>`;
                html += '</div>';
            });
            html += '</div>';
        }
    } else if (tipType === 'finance') {
        const finData = data[`fin_${dateKey}`];
        const finList = Array.isArray(finData) ? finData : [];
        let totalInc = 0, totalExp = 0;
        finList.forEach(item => {
            const val = parseFloat(item.amount) || 0;
            if (item.type === 'income') totalInc += val;
            else if (item.type === 'deposit' || item.type === 'opening') { /* 存款/期初划入不计入收支 */ }
            else totalExp += val;
        });
        let dayBalance = totalInc - totalExp;

        html += `<div class="ct-header" style="color:#f59e0b;"><span class="material-icons">account_balance_wallet</span>财务账本</div>`;
        html += `<div class="ct-summary"><span style="color:#10b981;">收 +${totalInc.toFixed(2)}</span><span style="color:#ef4444;">支 -${totalExp.toFixed(2)}</span><span style="color:#6b7280;">余 ${dayBalance.toFixed(2)}</span></div>`;
        if (finList.length > 0) {
            html += '<div class="ct-list">';
            finList.forEach(item => {
                const val = parseFloat(item.amount) || 0;
                const isInc = item.type === 'income';
                const isDep = item.type === 'deposit' || item.type === 'opening';
                const valClass = isInc ? 'inc' : isDep ? 'dep' : 'exp';
                html += `<div class="ct-item">`;
                html += `<span class="ct-text">${escapeHtml(getFinItemTitle(item, '无备注'))}</span>`;
                html += `<span class="ct-amount ${valClass}">${getFinAmountSign(item.type)}${val.toFixed(2)}</span>`;
                html += '</div>';
            });
            html += '</div>';
        }
    } else if (tipType === 'smoking') {
        const smokingData = data[`smoking_records_${dateKey}`];
        const records = Array.isArray(smokingData) ? smokingData : [];
        const goal = data[`smoking_goal_${dateKey}`] || data['smoking_goal'] || 0;

        html += `<div class="ct-header" style="color:#f97316;"><span class="material-icons">smoke_free</span>戒烟记录</div>`;
        html += `<div class="ct-summary"><span>已吸 ${records.length} 支</span><span>目标 ${goal} 支</span><span style="color:${records.length > goal ? '#ef4444' : '#22c55e'};">剩余 ${Math.max(0, goal - records.length)} 支</span></div>`;
        if (records.length > 0) {
            html += '<div class="ct-list">';
            records.forEach((r, i) => {
                html += `<div class="ct-item">`;
                html += `<span class="ct-num">${i + 1}</span>`;
                html += `<span class="ct-text">${r.time}</span>`;
                if (i > 0) {
                    const interval = calculateInterval(records[i - 1].time, r.time);
                    html += `<span class="ct-tag">+${formatInterval(interval)}</span>`;
                }
                html += '</div>';
            });
            html += '</div>';
        }
    } else if (tipType === 'countdown') {
        const currentM = String(currMonth + 1).padStart(2, '0');
        const currentD = String(d).padStart(2, '0');
        const formattedDate = `${currYear}-${currentM}-${currentD}`;
        const countdowns = myCountdowns.filter(c => c.date === formattedDate);

        html += `<div class="ct-header" style="color:#8b5cf6;"><span class="material-icons">flag</span>倒数日</div>`;
        if (countdowns.length > 0) {
            html += '<div class="ct-list">';
            const today = new Date(); today.setHours(0, 0, 0, 0);
            countdowns.forEach(cd => {
                const [cy, cm, cday] = cd.date.split('-').map(Number);
                const targetDate = new Date(cy, cm - 1, cday);
                const diffDays = Math.round((targetDate - today) / (1000 * 60 * 60 * 24));
                let diffText = '';
                let tagClass = '';
                if (diffDays === 0) { diffText = '今天'; tagClass = 'urgent'; }
                else if (diffDays > 0) { diffText = `还有 ${diffDays} 天`; tagClass = diffDays <= 3 ? 'urgent' : ''; }
                else { diffText = `已过 ${Math.abs(diffDays)} 天`; tagClass = 'past'; }

                html += `<div class="ct-item">`;
                html += `<span class="ct-text">${escapeHtml(cd.title)}</span>`;
                html += `<span class="ct-tag ${tagClass}">${diffText}</span>`;
                html += '</div>';
            });
            html += '</div>';
        }
    } else if (tipType === 'prexpense') {
        const dayNum = parseInt(d);
        const peItems = preExpensesList.filter(item => {
            if (!item.recurring || item.enabled === false) return false;
            const effectiveDay = getEffectiveRecurDay(item, currYear, currMonth);
            return effectiveDay === dayNum;
        });

        html += `<div class="ct-header" style="color:#6366f1;"><span class="material-icons">repeat</span>财务规划</div>`;
        html += `<div class="ct-summary"><span>每月${dayNum}号</span><span>${peItems.length} 项</span></div>`;
        if (peItems.length > 0) {
            html += '<div class="ct-list">';
            peItems.forEach(item => {
                const val = parseFloat(item.amount) || 0;
                const typeLabel = item.type === 'income' ? '收入' : item.type === 'necessary' ? '必要' : '非必要';
                const isInc = item.type === 'income';
                html += `<div class="ct-item">`;
                html += `<span class="ct-text">${escapeHtml(item.name)}</span>`;
                html += `<span class="ct-tag">${typeLabel}</span>`;
                html += `<span class="ct-amount ${isInc ? 'inc' : 'exp'}">${isInc ? '+' : '-'}${val.toFixed(2)}</span>`;
                html += '</div>';
            });
            html += '</div>';
        }
    }

    return html;
};

const showCalendarTooltip = (tipType, dateKey, rect) => {
    const tooltip = ensureCalendarTooltipEl();
    tooltip.innerHTML = buildTooltipContent(tipType, dateKey);
    tooltip.style.display = 'block';
    tooltip.classList.add('show');

    // 智能定位：始终显示在下方
    const tooltipRect = tooltip.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = rect.left + rect.width / 2 - tooltipRect.width / 2;
    let top = rect.bottom + 8;

    // 水平边界检查
    if (left < 8) left = 8;
    if (left + tooltipRect.width > vw - 8) left = vw - tooltipRect.width - 8;

    // 垂直边界检查：下方不够则向上推
    if (top + tooltipRect.height > vh - 8) top = Math.max(8, rect.top - tooltipRect.height - 8);

    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
};

const hideCalendarTooltip = () => {
    if (calendarTooltipEl) {
        calendarTooltipEl.classList.remove('show');
        calendarTooltipEl.style.display = 'none';
    }
};

editBeginBtn.addEventListener("click", async () => {
    const isAuto = _beginSourceMode === 'auto';
    const monthKey = `${currYear}-${currMonth + 1}`;
    const balanceKey = `fin_bal_${monthKey}`;
    const legacySrcKey = `fin_bal_src_${monthKey}`;
    const allData = await new Promise(r => chrome.storage.sync.get(null, items => r(items || {})));
    const legacySrc = (allData[legacySrcKey] && typeof allData[legacySrcKey] === 'object') ? allData[legacySrcKey] : null;
    const openingInfo = _getOpeningTransferInfo(allData, currYear, currMonth + 1);
    const existingRecord = openingInfo.record;
    const existingTransfer = existingRecord
        ? (parseFloat(existingRecord.amount) || 0)
        : (legacySrc ? (parseFloat(legacySrc.amount) || 0) : 0);
    const existingDepositId = existingRecord
        ? (existingRecord.fromDepositId || '')
        : (legacySrc ? (legacySrc.depositId || '') : '');
    const currentTotal = parseFloat(document.getElementById("month-begin-val").innerText) || 0;
    // 输入框里填的是「原有期初余额」，已划入的部分不重复计入
    const baseVal = Math.round((currentTotal - existingTransfer) * 100) / 100;

    // 固定资产中的存款账户可作为期初余额的来源
    const deposits = typeof getDepositAssets === 'function' ? getDepositAssets() : [];
    const fields = [{ type: 'text', name: 'amount', label: meowI18n.t('month_begin_amount_label'), placeholder: '0.00', defaultValue: baseVal.toFixed(2) }];
    if (deposits.length > 0) {
        const depositOptions = [{ value: '', label: meowI18n.t('fin_from_deposit_none') }].concat(deposits.map(a => ({
            value: a.id,
            label: `${a.name} · ${typeof formatDepositBalance === 'function' ? formatDepositBalance(a.amount) : (parseFloat(a.amount) || 0).toFixed(2)}`
        })));
        fields.push({
            type: 'select',
            name: 'depositId',
            label: meowI18n.t('month_begin_from_deposit'),
            options: depositOptions,
            defaultValue: existingDepositId,
            hint: meowI18n.t('month_begin_deposit_hint')
        });
        fields.push({
            type: 'text',
            name: 'transferAmount',
            label: meowI18n.t('month_begin_deposit_amount'),
            placeholder: '0.00',
            defaultValue: existingTransfer ? existingTransfer.toFixed(2) : '',
            hint: (values) => {
                const base = parseFloat(values.amount);
                if (!isFinite(base)) return '';
                const add = values.depositId ? (parseFloat(values.transferAmount) || 0) : 0;
                const total = Math.round((base + add) * 100) / 100;
                return meowI18n.t('month_begin_total_hint', { total: total.toFixed(2) });
            }
        });
    }

    const result = await showFormDialog({
        title: meowI18n.t(isAuto ? 'month_begin_switch_manual' : 'month_begin_set_title'),
        fields: fields,
        confirmText: meowI18n.t('dialog_confirm'),
        cancelText: meowI18n.t('dialog_cancel')
    });
    if (result === null) return;

    const newBase = parseFloat(result.amount);
    if (isNaN(newBase)) return;

    const depositId = result.depositId || '';
    const transferAmount = depositId ? (parseFloat(result.transferAmount) || 0) : 0;
    let pickedAsset = null;

    if (depositId) {
        if (!(transferAmount > 0)) {
            if (typeof showToast === 'function') showToast(meowI18n.t('month_begin_deposit_invalid'));
            return;
        }
        pickedAsset = typeof getDepositAssetById === 'function' ? getDepositAssetById(depositId) : null;
        if (!pickedAsset) {
            if (typeof showToast === 'function') showToast(meowI18n.t('fin_msg_deposit_missing'));
            return;
        }
        // 同一账户再次编辑时，上次划出的额度先算回可用余额再校验
        const refundable = (existingDepositId && existingDepositId === depositId) ? existingTransfer : 0;
        const available = Math.round(((parseFloat(pickedAsset.amount) || 0) + refundable) * 100) / 100;
        if (transferAmount > available) {
            if (typeof showToast === 'function') showToast(`${meowI18n.t('fin_msg_deposit_insufficient')} · ${typeof formatDepositBalance === 'function' ? formatDepositBalance(available) : available}`);
            return;
        }
    }

    // 退回旧划入金额（账本记录或旧版来源记录）
    if (existingRecord && existingRecord.fromDepositId && typeof adjustDepositAmount === 'function') {
        adjustDepositAmount(existingRecord.fromDepositId, parseFloat(existingRecord.depositDeducted) || existingTransfer || 0);
    } else if (!existingRecord && legacySrc && legacySrc.depositId && typeof adjustDepositAmount === 'function') {
        adjustDepositAmount(legacySrc.depositId, parseFloat(legacySrc.amount) || 0);
    }

    // 划入记录写入当天账本（编辑历史月份时写在 1 号），删除记录即可退回存款
    const recordStorageKey = (existingRecord && openingInfo.storageKey)
        ? openingInfo.storageKey
        : _getOpeningRecordStorageKey(currYear, currMonth + 1);
    const existingList = Array.isArray(allData[recordStorageKey]) ? allData[recordStorageKey] : [];
    let list = existingList.filter(item => !(existingRecord && item === existingRecord));

    if (transferAmount > 0) {
        list = list.concat([{
            id: (existingRecord && existingRecord.id) || (typeof genFinId === 'function' ? genFinId() : 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)),
            type: 'opening',
            amount: transferAmount,
            note: meowI18n.t('month_begin_opening_note', { name: pickedAsset.name }),
            fromDepositId: depositId,
            fromDepositName: pickedAsset.name,
            depositDeducted: transferAmount,
            balanceMonth: monthKey
        }]);
    }

    const data = {};
    data[balanceKey] = newBase;
    data[`fin_bal_mode_${monthKey}`] = 'manual';
    if (list.length > 0) data[recordStorageKey] = list;
    await new Promise(resolve => chrome.storage.sync.set(data, resolve));
    if (list.length === 0) await new Promise(resolve => chrome.storage.sync.remove(recordStorageKey, resolve));

    if (legacySrc) chrome.storage.sync.remove(legacySrcKey);
    if (transferAmount > 0 && typeof adjustDepositAmount === 'function') adjustDepositAmount(depositId, -transferAmount);

    renderCalendar();
    if (typeof loadAndRenderFinanceList === 'function') loadAndRenderFinanceList(selectedDateKey);
    if (typeof showToast === 'function') {
        showToast(transferAmount > 0
            ? meowI18n.t('month_begin_from_deposit_done', { name: pickedAsset.name, amount: (typeof formatDepositBalance === 'function' ? formatDepositBalance(transferAmount) : transferAmount.toFixed(2)) })
            : meowI18n.t('month_begin_manual_done'));
    }
});

// 手动模式下点红点即恢复继承上月期末（划入记录保留，删除记录才会退回存款）
const beginBadge = document.getElementById('month-begin-badge');
if (beginBadge) {
    beginBadge.addEventListener('click', async () => {
        if (_beginSourceMode !== 'manual') return; // 仅手动(红点)时可点，绿点(自动)不响应
        const monthKey = `${currYear}-${currMonth + 1}`;
        const ok = await showConfirmDialog({
            title: meowI18n.t('month_begin_restore_title'),
            message: meowI18n.t('month_begin_restore_msg'),
            type: 'info',
            confirmText: meowI18n.t('month_begin_restore_confirm'),
            cancelText: meowI18n.t('dialog_cancel')
        });
        if (!ok) return;

        await new Promise(resolve => chrome.storage.sync.set({ [`fin_bal_mode_${monthKey}`]: 'auto' }, resolve));
        chrome.storage.sync.remove(`fin_bal_src_${monthKey}`);
        renderCalendar();
        if (typeof showToast === 'function') showToast(meowI18n.t('month_begin_restore_done'));
    });
}

// 本月余额：点编辑图标改为手动指定
const editBalanceBtn = document.getElementById('edit-balance-btn');
if (editBalanceBtn) {
    editBalanceBtn.addEventListener('click', async () => {
        const monthKey = `${currYear}-${currMonth + 1}`;
        const isAuto = _monthBalanceMode === 'auto';
        const currentVal = parseFloat(document.getElementById('month-total-balance').innerText) || 0;
        const result = await showFormDialog({
            title: meowI18n.t(isAuto ? 'month_balance_set_title' : 'month_balance_edit_manual_tip'),
            fields: [{
                type: 'text',
                name: 'amount',
                label: meowI18n.t('month_balance_amount_label'),
                placeholder: '0.00',
                defaultValue: currentVal.toFixed(2),
                hint: meowI18n.t('month_balance_amount_hint')
            }],
            confirmText: meowI18n.t('dialog_confirm'),
            cancelText: meowI18n.t('dialog_cancel')
        });
        if (result === null) return;
        const numVal = parseFloat(result.amount);
        if (!isFinite(numVal)) return;
        await new Promise(resolve => chrome.storage.sync.set({
            [_balanceValKey(currYear, currMonth + 1)]: Math.round(numVal * 100) / 100,
            [_balanceModeKey(currYear, currMonth + 1)]: 'manual'
        }, resolve));
        renderCalendar();
        if (typeof showToast === 'function') showToast(meowI18n.t('month_balance_done'));
    });
}

// 本月余额：手动模式下点红点即恢复按账目计算
const balanceBadge = document.getElementById('month-balance-badge');
if (balanceBadge) {
    balanceBadge.addEventListener('click', async () => {
        if (_monthBalanceMode !== 'manual') return; // 仅手动(红点)时可点，绿点(自动)不响应
        const ok = await showConfirmDialog({
            title: meowI18n.t('month_balance_recalc_title'),
            message: meowI18n.t('month_balance_recalc_msg'),
            type: 'info',
            confirmText: meowI18n.t('month_balance_recalc_confirm'),
            cancelText: meowI18n.t('dialog_cancel')
        });
        if (!ok) return;
        await new Promise(resolve => chrome.storage.sync.remove([
            _balanceModeKey(currYear, currMonth + 1),
            _balanceValKey(currYear, currMonth + 1)
        ], resolve));
        renderCalendar();
        if (typeof showToast === 'function') showToast(meowI18n.t('month_balance_recalc_done'));
    });
}

// 期末余额：点编辑图标改为手动指定
const editEndBtn = document.getElementById('edit-end-btn');
if (editEndBtn) {
    editEndBtn.addEventListener('click', async () => {
        const isAuto = _endSourceMode === 'auto';
        const currentVal = parseFloat(document.getElementById('month-end-val').innerText) || 0;
        const result = await showFormDialog({
            title: meowI18n.t(isAuto ? 'month_end_set_title' : 'month_end_edit_manual_tip'),
            fields: [{
                type: 'text',
                name: 'amount',
                label: meowI18n.t('month_end_amount_label'),
                placeholder: '0.00',
                defaultValue: currentVal.toFixed(2),
                hint: meowI18n.t('month_end_amount_hint')
            }],
            confirmText: meowI18n.t('dialog_confirm'),
            cancelText: meowI18n.t('dialog_cancel')
        });
        if (result === null) return;
        const numVal = parseFloat(result.amount);
        if (!isFinite(numVal)) return;
        await new Promise(resolve => chrome.storage.sync.set({
            [_endValKey(currYear, currMonth + 1)]: Math.round(numVal * 100) / 100,
            [_endModeKey(currYear, currMonth + 1)]: 'manual'
        }, resolve));
        renderCalendar();
        if (typeof showToast === 'function') showToast(meowI18n.t('month_end_done'));
    });
}

// 期末余额：手动模式下点红点即恢复按 期初 + 本月余额 自动计算
const endBadge = document.getElementById('month-end-badge');
if (endBadge) {
    endBadge.addEventListener('click', async () => {
        if (_endSourceMode !== 'manual') return; // 仅手动(红点)时可点，绿点(自动)不响应
        const ok = await showConfirmDialog({
            title: meowI18n.t('month_end_recalc_title'),
            message: meowI18n.t('month_end_recalc_msg'),
            type: 'info',
            confirmText: meowI18n.t('month_end_recalc_confirm'),
            cancelText: meowI18n.t('dialog_cancel')
        });
        if (!ok) return;
        await new Promise(resolve => chrome.storage.sync.remove([
            _endModeKey(currYear, currMonth + 1),
            _endValKey(currYear, currMonth + 1)
        ], resolve));
        renderCalendar();
        if (typeof showToast === 'function') showToast(meowI18n.t('month_end_recalc_done'));
    });
}

// 语言切换刷新按钮提示；账本数据变化时兜底重算左侧汇总
// saveFinanceData 等入口已主动 renderCalendar，这里覆盖财务规划自动入账、关联转账等
// 未主动刷新的写入路径，保证期初/期末/收支始终跟随账本。
if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    let _calRefreshTimer = null;
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'sync') return;
        if (changes.meow_locale) {
            updateBeginSourceUI(_beginSourceMode);
            updateBalanceSourceUI(_monthBalanceMode);
            updateEndSourceUI(_endSourceMode);
        }
        const finChanged = Object.keys(changes).some(k => k.startsWith('fin_') || k === 'meow_pre_expenses');
        if (finChanged) {
            clearTimeout(_calRefreshTimer);
            _calRefreshTimer = setTimeout(() => renderCalendar(), 50);
        }
    });
}

// === 待办事项 ===
const loadAndRenderTaskList = async (dateKey) => {
    const [y, m, d] = dateKey.split('-');
    if (selectedDateDisplay) { selectedDateDisplay.innerText = `${m}月${d}日`; } 
    let data = await getStorageData(dateKey);
    currentTaskList = Array.isArray(data) ? data : [];
    renderListView();
};

const renderListView = () => {
    todoList.innerHTML = "";
    const total = currentTaskList.length;
    const doneCount = currentTaskList.filter(t => t.done).length;
    const todoCount = total - doneCount;
    
    // 更新统计数字
    const statAll = document.getElementById('stat-all');
    if (statAll) statAll.innerText = total;
    statDone.innerText = doneCount;
    statTodo.innerText = todoCount;
    
    // 根据过滤条件筛选
    let filteredList = currentTaskList;
    if (todoFilter === 'todo') {
        filteredList = currentTaskList.filter(t => !t.done);
    } else if (todoFilter === 'done') {
        filteredList = currentTaskList.filter(t => t.done);
    }
    
    if (filteredList.length === 0) {
        emptyStateTodo.classList.remove("hidden");
    } else {
        emptyStateTodo.classList.add("hidden");
        filteredList.forEach((task) => {
            // 找到原始索引
            const index = currentTaskList.indexOf(task);
            const li = document.createElement("li");
            li.className = `todo-item ${task.done ? 'completed' : ''}`;
            li.innerHTML = `<div class="todo-left"><input type="checkbox" class="todo-checkbox" ${task.done ? 'checked' : ''}><span class="todo-text">${escapeHtml(task.text)}</span></div><div style="display:flex;"><span class="material-icons edit-btn">edit</span><span class="material-icons delete-btn">close</span></div>`;
            li.querySelector(".todo-left").addEventListener("click", (e) => { if (e.target.tagName !== 'INPUT') { currentTaskList[index].done = !currentTaskList[index].done; saveTaskData(); } });
            li.querySelector(".todo-checkbox").addEventListener("change", () => { currentTaskList[index].done = !currentTaskList[index].done; saveTaskData(); });
            li.querySelector(".delete-btn").addEventListener("click", (e) => { e.stopPropagation(); currentTaskList.splice(index, 1); saveTaskData(); });
            li.querySelector(".edit-btn").addEventListener("click", (e) => {
                e.stopPropagation();
                const input = document.createElement("input"); input.type = "text"; input.value = task.text; input.className = "todo-edit-input";
                li.querySelector(".todo-left").replaceChild(input, li.querySelector(".todo-text")); input.focus();
                const save = () => { if(input.value.trim()){currentTaskList[index].text=input.value.trim(); saveTaskData();} else renderListView(); };
                input.addEventListener("keypress", (ev) => { if (ev.key === "Enter") save(); }); input.addEventListener("blur", save); input.addEventListener("click", (ev) => ev.stopPropagation());
            });
            todoList.appendChild(li);
        });
    }
};

const saveTaskData = () => {
    renderListView();
    if (currentTaskList.length > 0) { let data = {}; data[selectedDateKey] = currentTaskList; chrome.storage.sync.set(data, () => { renderCalendar(); checkAndHighlightTabs(selectedDateKey); }); }
    else chrome.storage.sync.remove(selectedDateKey, () => { renderCalendar(); checkAndHighlightTabs(selectedDateKey); });
};

// === 待办历史记录 ===
const loadTodoHistory = async () => {
    const data = await getStorageData('meow_todo_history');
    todoHistory = Array.isArray(data) ? data : [];

    // 如果历史为空，从现有待办事项中预填充
    if (todoHistory.length === 0) {
        try {
            const allData = await new Promise(r => chrome.storage.sync.get(null, r));
            const todoTexts = new Set();
            Object.keys(allData).forEach(key => {
                // 跳过非日期键（财务、配置等）
                if (key.startsWith('fin_') || key.startsWith('meow_') || key.startsWith('fa_') || key.startsWith('batch_')) return;
                const items = allData[key];
                if (Array.isArray(items)) {
                    items.forEach(item => {
                        if (item && typeof item.text === 'string' && typeof item.done === 'boolean') {
                            const trimmed = item.text.trim();
                            if (trimmed) todoTexts.add(trimmed);
                        }
                    });
                }
            });
            if (todoTexts.size > 0) {
                todoHistory = Array.from(todoTexts).slice(0, 10);
                chrome.storage.sync.set({ 'meow_todo_history': todoHistory });
            }
        } catch (e) {
            // 预填充失败不影响正常使用
        }
    }
};

// 获取过滤后的候选项
const getFilteredTodos = () => {
    const input = newTaskInput.value.trim().toLowerCase();
    if (!input) return todoHistory.slice();
    return todoHistory.filter(n => n.toLowerCase().includes(input));
};

// 渲染下拉列表
const renderTodoDropdown = (todos) => {
    if (!todoDropdown) return;
    todoDropdown.innerHTML = '';
    if (todos.length === 0) {
        hideTodoDropdown();
        return;
    }
    todos.forEach((todo, i) => {
        const item = document.createElement('div');
        item.className = 'todo-dropdown-item';
        if (i === todoActiveIndex) item.classList.add('active');
        item.textContent = todo;
        item.addEventListener('mousedown', (e) => {
            e.preventDefault(); // 防止 input 失焦
            newTaskInput.value = todo;
            hideTodoDropdown();
            newTaskInput.focus();
        });
        todoDropdown.appendChild(item);
    });
    todoDropdown.classList.remove('hidden');
};

const hideTodoDropdown = () => {
    if (todoDropdown) todoDropdown.classList.add('hidden');
    todoActiveIndex = -1;
};

const updateTodoActiveItem = () => {
    if (!todoDropdown) return;
    const items = todoDropdown.querySelectorAll('.todo-dropdown-item');
    items.forEach((item, i) => {
        item.classList.toggle('active', i === todoActiveIndex);
    });
    // 滚动到可视区域
    if (todoActiveIndex >= 0 && items[todoActiveIndex]) {
        items[todoActiveIndex].scrollIntoView({ block: 'nearest' });
    }
};

const updateTodoHistory = (text) => {
    const trimmed = (text || '').trim();
    if (!trimmed) return;
    // 去重：先移除已有的相同项，再放到最前面
    todoHistory = todoHistory.filter(n => n !== trimmed);
    todoHistory.unshift(trimmed);
    // 只保留最近 10 条
    if (todoHistory.length > 10) todoHistory = todoHistory.slice(0, 10);
    chrome.storage.sync.set({ 'meow_todo_history': todoHistory });
};

