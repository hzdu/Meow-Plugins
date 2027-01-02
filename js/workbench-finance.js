/* workbench-finance.js — 财务明细与编辑弹窗
   此文件由 workbench.js 拆分而来，保持原有选择器与加载顺序。
*/

function showFinanceDetails(dateKey) {
    const sheet = document.getElementById('fin-detail-sheet');
    const listContainer = document.querySelector('#panel-right .panel-content') ||
        (sheet ? sheet.querySelector('.fin-sheet-body') : null);
    if (!listContainer) return;

    if (sheet) {
        sheet.classList.add('open');
        sheet.setAttribute('aria-hidden', 'false');
    }
    
    // Auto expand right panel if collapsed
    const btnExpandRight = document.getElementById('btn-expand-right');
    const panelRight = document.getElementById('panel-right');
    if (panelRight && panelRight.style.display === 'none' && btnExpandRight) {
        setRightPanelCollapsed(false);
    }
    
    const finKey = `fin_${dateKey}`;
    const fins = allData[finKey] || [];
    
    // Header
    const dateObj = new Date(dateKey);
    const dateStr = `${dateObj.getMonth() + 1}月${dateObj.getDate()}日 财务明细`;
    
    let html = `
        <div class="fin-detail-date-header">${dateStr}</div>
        <div class="fin-detail-list">
    `;
    
    if (fins.length === 0) {
        html += `<div class="fin-empty-state">暂无收支记录</div>`;
    } else {
        fins.forEach((f, index) => {
            const amountClass = f.type === 'income' ? 'income' : isNonCashFinType(f.type) ? 'deposit' : 'expense';
            const sign = f.type === 'deposit' ? '-' : getFinAmountSign(f.type);
            let typeLabel = FIN_TYPE_NAMES[f.type] || '支出';
            if (f.type === 'pay_later') {
                const paid = hasPayLaterPayment(f, allData.meow_fin_links || [], day => allData[`fin_${day}`]);
                typeLabel += paid ? ' · 已扣款' : ' · 待扣款';
            }
            html += `
                <div class="fin-detail-item">
                    <div class="fin-detail-left">
                        <span class="fin-detail-amount ${amountClass}">${sign}${parseFloat(f.amount).toFixed(2)}</span>
                        <span class="fin-detail-note">${escapeHtml(f.note || '无备注')}</span>
                        <span class="fin-detail-note" style="font-size:10px;opacity:0.7">类型: ${typeLabel}</span>
                    </div>
                    <div class="fin-detail-actions">
                        <div class="btn-action edit" title="编辑" data-index="${index}"><i class="fa-regular fa-pen"></i></div>
                        <div class="btn-action delete" title="删除" data-index="${index}"><i class="fa-regular fa-trash-can"></i></div>
                    </div>
                </div>
            `;
        });
    }
    
    html += `</div>`;
    listContainer.innerHTML = html;
    
    // Bind events（图标在 <i> 内，取 currentTarget 的索引）
    const deleteBtns = listContainer.querySelectorAll('.btn-action.delete');
    deleteBtns.forEach(btn => {
        btn.addEventListener('click', (e) => {
            const index = parseInt(e.currentTarget.dataset.index);
            deleteFinanceItem(dateKey, index);
        });
    });
    
    const editBtns = listContainer.querySelectorAll('.btn-action.edit');
    editBtns.forEach(btn => {
        btn.addEventListener('click', (e) => {
            const index = parseInt(e.currentTarget.dataset.index);
            editFinanceItem(dateKey, index);
        });
    });
}

async function deleteFinanceItem(dateKey, index) {
    const finKey = `fin_${dateKey}`;
    if (allData[finKey]) {
        if (await showConfirmDialog({ message: '确定要删除这条收支记录吗？', type: 'danger' })) {
            allData[finKey].splice(index, 1);
            const update = {};
            update[finKey] = allData[finKey];
            chrome.storage.sync.set(update, () => {
                renderCalendar();
                showFinanceDetails(dateKey); // Refresh details
            });
        }
    }
}

const finEditModal = document.getElementById('edit-finance-modal');
const finEditAmount = document.getElementById('fin-edit-amount');
const finEditNote = document.getElementById('fin-edit-note');
const btnSaveFin = document.getElementById('btn-save-fin-edit');
const btnCancelFin = document.getElementById('btn-cancel-fin-edit');
const btnCloseFinModal = finEditModal ? finEditModal.querySelector('.close-modal') : null;

let currentFinDateKey = null;
let currentFinIndex = null;

function editFinanceItem(dateKey, index) {
    const finKey = `fin_${dateKey}`;
    const item = allData[finKey][index];
    if (!item) return;

    currentFinDateKey = dateKey;
    currentFinIndex = index;

    // Populate fields
    finEditAmount.value = item.amount;
    finEditNote.value = item.note || '';
    
    const radios = document.getElementsByName('fin-type');
    for (let r of radios) {
        r.checked = r.value === item.type;
    }

    if (finEditModal) {
        resetFinModalPosition();
        finEditModal.classList.add('visible');
        finEditModal.classList.remove('hidden');
    }
}

function closeFinModal() {
    if (!finEditModal) return;
    finEditModal.classList.remove('visible');
    setTimeout(() => {
        finEditModal.classList.add('hidden');
    }, 300);
}

if (btnCancelFin) btnCancelFin.addEventListener('click', closeFinModal);
if (btnCloseFinModal) btnCloseFinModal.addEventListener('click', closeFinModal);

if (btnSaveFin) {
    btnSaveFin.addEventListener('click', () => {
        const amountVal = parseFloat(finEditAmount.value);
        const noteVal = finEditNote.value.trim();

        if (isNaN(amountVal)) {
            alert('请输入有效金额');
            return;
        }

        const finKey = `fin_${currentFinDateKey}`;
        if (allData[finKey] && allData[finKey][currentFinIndex]) {
            const previous = allData[finKey][currentFinIndex];
            const typeVal = document.querySelector('input[name="fin-type"]:checked')?.value || previous.type;
            // 关联图谱按 ID 查找记录，编辑金额或备注后仍需保留关联。
            allData[finKey][currentFinIndex] = {
                ...(previous.type === typeVal ? previous : { id: previous.id, tags: previous.tags }),
                type: typeVal,
                amount: amountVal,
                note: noteVal
            };
            
            const update = {};
            update[finKey] = allData[finKey];
            chrome.storage.sync.set(update, () => {
                renderCalendar();
                showFinanceDetails(currentFinDateKey);
                closeFinModal();
            });
        }
    });
}

// 财务明细抽屉关闭
const finDetailSheet = document.getElementById('fin-detail-sheet');
const btnFinSheetClose = document.getElementById('btn-fin-sheet-close');
if (btnFinSheetClose && finDetailSheet) {
    btnFinSheetClose.addEventListener('click', () => {
        finDetailSheet.classList.remove('open');
        finDetailSheet.setAttribute('aria-hidden', 'true');
    });
}

// Finance Modal Drag Logic
let finModalTranslateX = 0;
let finModalTranslateY = 0;

function resetFinModalPosition() {
    finModalTranslateX = 0;
    finModalTranslateY = 0;
    const content = finEditModal ? finEditModal.querySelector('.modal-content') : null;
    if (content) {
        content.style.transform = '';
    }
}

if (finEditModal) {
    const header = finEditModal.querySelector('.modal-header');
    if (header) {
        let isDragging = false;
        let startX = 0;
        let startY = 0;
        let startTranslateX = 0;
        let startTranslateY = 0;

        header.addEventListener('mousedown', (e) => {
            isDragging = true;
            startX = e.clientX;
            startY = e.clientY;
            startTranslateX = finModalTranslateX;
            startTranslateY = finModalTranslateY;
            document.body.style.userSelect = 'none';
        });

        document.addEventListener('mousemove', (e) => {
            if (!isDragging) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            
            finModalTranslateX = startTranslateX + dx;
            finModalTranslateY = startTranslateY + dy;
            
            const content = finEditModal.querySelector('.modal-content');
            if (content) {
                content.style.transform = `translate(${finModalTranslateX}px, ${finModalTranslateY}px)`;
            }
        });

        document.addEventListener('mouseup', () => {
            if (isDragging) {
                isDragging = false;
                document.body.style.userSelect = '';
            }
        });
    }
}
