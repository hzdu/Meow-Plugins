/* workbench.js — 日历核心
   工作台入口模块，负责日期状态、数据加载与日历渲染。
*/

// Validates dependencies
if (typeof meowI18n === 'undefined') {
    console.error("i18n not loaded");
}

let currentDate = new Date();
let currentYear = currentDate.getFullYear();
let currentMonth = currentDate.getMonth(); // 0-11
let today = new Date();

// DOM Elements
const displayYear = document.getElementById('display-year');
const displayMonth = document.getElementById('display-month');
const calendarGrid = document.getElementById('calendar-grid');
const btnPrevYear = document.getElementById('btn-prev-year');
const btnNextYear = document.getElementById('btn-next-year');
const btnPrevMonth = document.getElementById('btn-prev-month');
const btnNextMonth = document.getElementById('btn-next-month');
const btnToday = document.getElementById('btn-today');
const monthPlanText = document.getElementById('month-plan-text');
const btnClose = document.getElementById('btn-close');

// Data Cache
let allData = {};

// Initialization
document.addEventListener('DOMContentLoaded', async () => {
    // Init i18n
    if (window.meowI18n) {
        await meowI18n.init();
    }
    
    // Load Data
    await loadData();
    
    // Init Layout (three column)
    initLayout();
    
    // Render
    renderHeader();
    renderCalendar();
    
    // Listeners
    setupEventListeners();
});

async function loadData() {
    return new Promise((resolve) => {
        chrome.storage.sync.get(null, (items) => {
            allData = items || {};
            // Load month plan
            const planKey = `month_plan_${currentYear}-${currentMonth + 1}`;
            if (monthPlanText) {
                monthPlanText.textContent = allData[planKey] || "";
            }
            resolve();
        });
    });
}

function setupEventListeners() {
    btnPrevYear.addEventListener('click', () => changeDate(-12));
    btnNextYear.addEventListener('click', () => changeDate(12));
    btnPrevMonth.addEventListener('click', () => changeDate(-1));
    btnNextMonth.addEventListener('click', () => changeDate(1));
    
    btnToday.addEventListener('click', () => {
        currentDate = new Date();
        currentYear = currentDate.getFullYear();
        currentMonth = currentDate.getMonth();
        renderHeader();
        renderCalendar();
        loadMonthPlan();
    });

    if (monthPlanText) {
        monthPlanText.addEventListener('blur', () => {
            const planKey = `month_plan_${currentYear}-${currentMonth + 1}`;
            const val = monthPlanText.textContent;
            let update = {};
            update[planKey] = val;
            chrome.storage.sync.set(update, () => {
                allData[planKey] = val;
            });
        });
        
        // Prevent enter key from creating new div/br, just basic text
        monthPlanText.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                monthPlanText.blur();
            }
        });
    }

    if (btnClose) {
        btnClose.addEventListener('click', (e) => {
             e.preventDefault();
             window.close(); // Close the tab
        });
    }
}

function changeDate(monthOffset) {
    let targetDate = new Date(currentYear, currentMonth + monthOffset, 1);
    currentYear = targetDate.getFullYear();
    currentMonth = targetDate.getMonth();
    renderHeader();
    renderCalendar();
    loadMonthPlan();
}

function loadMonthPlan() {
    const planKey = `month_plan_${currentYear}-${currentMonth + 1}`;
    monthPlanText.textContent = allData[planKey] || "";
}

function renderHeader() {
    displayYear.textContent = currentYear;
    displayMonth.textContent = String(currentMonth + 1).padStart(2, '0');
}

function renderCalendar() {
    calendarGrid.innerHTML = "";
    
    const firstDay = new Date(currentYear, currentMonth, 1).getDay(); // 0 is Sunday
    const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
    
    // Previous Month padding
    const prevMonthDays = new Date(currentYear, currentMonth, 0).getDate();
    for (let i = 0; i < firstDay; i++) {
        const dayNum = prevMonthDays - firstDay + i + 1;
        const cell = createDayCell(dayNum, true);
        calendarGrid.appendChild(cell);
    }
    
    // Current Month
    for (let i = 1; i <= daysInMonth; i++) {
        const isToday = (i === today.getDate() && currentMonth === today.getMonth() && currentYear === today.getFullYear());
        const cell = createDayCell(i, false, isToday);
        calendarGrid.appendChild(cell);
    }
    
    // Next Month padding
    const totalCells = firstDay + daysInMonth;
    const remainingCells = 42 - totalCells; // 6 rows * 7 cols = 42
    for (let i = 1; i <= remainingCells; i++) {
        const cell = createDayCell(i, true);
        calendarGrid.appendChild(cell);
    }
}

function createDayCell(dayNum, isInactive, isToday = false) {
    const cell = document.createElement('div');
    cell.className = 'day-cell';
    if (isInactive) cell.classList.add('inactive');
    if (isToday) cell.classList.add('today');
    
    // Calculate date string for data lookup
    let cellYear = currentYear;
    let cellMonth = currentMonth;
    
    if (isInactive) {
        if (dayNum > 15) { // Previous month
            cellMonth--;
            if (cellMonth < 0) { cellMonth = 11; cellYear--; }
        } else { // Next month
            cellMonth++;
            if (cellMonth > 11) { cellMonth = 0; cellYear++; }
        }
    }
    
    // Handle date overflow/underflow logic correctly
    const dateObj = new Date(cellYear, cellMonth, dayNum);
    cellYear = dateObj.getFullYear();
    cellMonth = dateObj.getMonth();
    
    const dateKey = `${cellYear}-${cellMonth + 1}-${dayNum}`;
    const dayOfWeek = dateObj.getDay();
    if (dayOfWeek === 0 || dayOfWeek === 6) cell.classList.add('weekend');
    
    // Header
    const lunarInfo = getLunarInfo(cellYear, cellMonth, dayNum);
    const lunarClass = lunarInfo.isFestival ? 'lunar-date festival' : 'lunar-date';
    
    const header = document.createElement('div');
    header.className = 'day-header';
    header.innerHTML = `<span class="day-number">${dayNum}</span><span class="${lunarClass}">${lunarInfo.text}</span>`;
    cell.appendChild(header);
    
    // Content container
    const content = document.createElement('div');
    content.className = 'day-content';
    
    // 1. Finance Summary (Top of content)
    const finKey = `fin_${dateKey}`;
    const fins = allData[finKey];
    if (Array.isArray(fins) && fins.length > 0) {
        let dailyIncome = 0;
        let dailyExpense = 0;
        fins.forEach(f => {
            const val = parseFloat(f.amount) || 0;
            if (f.type === 'income') dailyIncome += val;
            else if (f.type === 'loan' && !f.fromDepositId) dailyIncome += val;
            else if (!isNonCashFinType(f.type)) dailyExpense += val;
        });
        
        if (dailyIncome > 0 || dailyExpense > 0 || fins.some(f => f.type === 'pay_later')) {
            const finSummary = document.createElement('div');
            finSummary.className = 'finance-summary';
            
            let html = '';
            if (dailyIncome > 0) {
                html += `<div class="fin-item fin-income"><i class="fa-solid fa-arrow-up"></i>收入 ${dailyIncome.toFixed(0)}</div>`;
            }
            if (dailyExpense > 0) {
                html += `<div class="fin-item fin-expense"><i class="fa-solid fa-arrow-down"></i>支出 ${dailyExpense.toFixed(0)}</div>`;
            }
            finSummary.innerHTML = html || '<div class="fin-item">先用后付</div>';
            
            // Click to show details
            finSummary.addEventListener('click', (e) => {
                e.stopPropagation();
                showFinanceDetails(dateKey);
            });
            
            content.appendChild(finSummary);
        }
    }
    
    // 2. Task List
    const tasks = allData[dateKey];
    if (Array.isArray(tasks) && tasks.length > 0) {
        const taskList = document.createElement('div');
        taskList.className = 'task-list';
        
        tasks.forEach((task, index) => {
            const item = document.createElement('div');
            item.className = `task-item ${task.done ? 'done' : ''}`;
            
            // Layout: Marker + Text + Action Icons (Edit, Delete)
            item.innerHTML = `
                <div class="task-marker"></div>
                <div class="task-text">${task.text}</div>
                <div class="task-actions">
                    <div class="btn-action edit" title="编辑"><i class="fa-regular fa-pen"></i></div>
                    <div class="btn-action delete" title="删除"><i class="fa-regular fa-trash-can"></i></div>
                </div>
            `;
            item.title = task.text;
            
            const btnEdit = item.querySelector('.btn-action.edit');
            const btnDelete = item.querySelector('.btn-action.delete');
            
            // Edit Click
            btnEdit.addEventListener('click', (e) => {
                e.stopPropagation();
                openEditModal(dateKey, index);
            });
            
            // Delete Click
            btnDelete.addEventListener('click', async (e) => {
                e.stopPropagation();
                if (await showConfirmDialog({ message: '确定要删除这个事项吗？', type: 'danger' })) {
                    deleteTask(dateKey, index);
                }
            });
            
            taskList.appendChild(item);
        });
        
        content.appendChild(taskList);
    }
    
    cell.appendChild(content);
    
    // Interaction
    cell.addEventListener('click', () => {
        // Placeholder for future interaction (e.g. open popup date)
        console.log("Selected", dateKey);
    });

    return cell;
}

// Simple Lunar date placeholder
// Lunar Info Helper
function getLunarInfo(y, m, d) {
    if (typeof Lunar === 'undefined' || typeof Solar === 'undefined') {
        return { text: '', isFestival: false };
    }

    try {
        const date = new Date(y, m, d);
        const lunar = Lunar.fromDate(date);
        const solar = Solar.fromDate(date);
        
        // Priority: Festivals > Solar Terms > Lunar Day
        
        // 1. Solar Festivals (e.g., New Year, Labor Day)
        const solarFestivals = solar.getFestivals();
        if (solarFestivals && solarFestivals.length > 0) {
            return { text: solarFestivals[0], isFestival: true };
        }
        
        // 2. Lunar Festivals (e.g., Spring Festival, Mid-Autumn)
        const lunarFestivals = lunar.getFestivals();
        if (lunarFestivals && lunarFestivals.length > 0) {
             return { text: lunarFestivals[0], isFestival: true };
        }
        
        // 3. Solar Terms (JieQi)
        const jieqi = lunar.getJieQi();
        if (jieqi) {
            return { text: jieqi, isFestival: true };
        }
        
        // 4. Lunar Day - Show full month + day format
        const lunarDay = lunar.getDayInChinese();
        const lunarMonth = lunar.getMonth(); // Get numeric month (negative for leap month)
        const monthNum = Math.abs(lunarMonth);
        const isLeap = lunarMonth < 0;
        
        // Special month names (traditional Chinese calendar names)
        const specialMonthNames = {
            1: '正月',
            11: '冬月',
            12: '腊月'
        };
        
        // Get month name
        let monthName;
        if (specialMonthNames[monthNum]) {
            monthName = (isLeap ? '闰' : '') + specialMonthNames[monthNum];
        } else {
            monthName = (isLeap ? '闰' : '') + lunar.getMonthInChinese() + '月';
        }
        
        // If it's the first day of month, show only Month name
        if (lunarDay === '初一') {
            return { text: monthName, isFestival: false };
        }
        
        // For other days, show full month + day (e.g., "冬月十二")
        return { text: monthName + lunarDay, isFestival: false };
        
    } catch (e) {
        console.error("Lunar calc error", e);
        return { text: '', isFestival: false };
    }
}

function deleteTask(dateKey, index) {
    if (allData[dateKey]) {
        allData[dateKey].splice(index, 1);
        const update = {};
        update[dateKey] = allData[dateKey];
        chrome.storage.sync.set(update, () => {
            renderCalendar();
        });
    }
}
