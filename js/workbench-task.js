/* workbench-task.js — 事项编辑弹窗与拖拽
   此文件由 workbench.js 拆分而来，保持原有选择器与加载顺序。
*/

// Modal Logic
const editModal = document.getElementById('edit-task-modal');
const editInput = document.getElementById('task-edit-input');
const btnSaveEdit = document.getElementById('btn-save-edit');
const btnCancelEdit = document.getElementById('btn-cancel-edit');
const btnCloseModal = editModal ? editModal.querySelector('.close-modal') : null;

let currentEditDateKey = null;
let currentEditIndex = null;

function openEditModal(dateKey, index) {
    if (!editModal) return;
    currentEditDateKey = dateKey;
    currentEditIndex = index;
    
    const task = allData[dateKey][index];
    editInput.value = task.text;
    
    editModal.classList.add('visible');
    editModal.classList.remove('hidden');
    editInput.focus();
}

function closeEditModal() {
    if (!editModal) return;
    editModal.classList.remove('visible');
    setTimeout(() => {
        editModal.classList.add('hidden');
    }, 300);
}

if (btnSaveEdit) {
    btnSaveEdit.addEventListener('click', () => {
        const newVal = editInput.value.trim();
        if (newVal && currentEditDateKey && currentEditIndex !== null) {
            allData[currentEditDateKey][currentEditIndex].text = newVal;
            const update = {};
            update[currentEditDateKey] = allData[currentEditDateKey];
            chrome.storage.sync.set(update, () => {
                renderCalendar();
                closeEditModal();
            });
        }
    });
}


if (btnCancelEdit) {
    btnCancelEdit.addEventListener('click', closeEditModal);
}

if (btnCloseModal) {
    btnCloseModal.addEventListener('click', closeEditModal);
}

// Modal Drag Logic
let modalTranslateX = 0;
let modalTranslateY = 0;

function resetModalPosition() {
    modalTranslateX = 0;
    modalTranslateY = 0;
    const content = editModal.querySelector('.modal-content');
    if (content) {
        content.style.transform = '';
    }
}

// Enhance openEditModal to reset position
const originalOpen = openEditModal;
openEditModal = function(dateKey, index) {
    resetModalPosition();
    originalOpen(dateKey, index);
};

// Setup Drag Events
if (editModal) {
    const header = editModal.querySelector('.modal-header');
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
            startTranslateX = modalTranslateX;
            startTranslateY = modalTranslateY;
            document.body.style.userSelect = 'none'; // Prevent text selection
        });

        document.addEventListener('mousemove', (e) => {
            if (!isDragging) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            
            modalTranslateX = startTranslateX + dx;
            modalTranslateY = startTranslateY + dy;
            
            const content = editModal.querySelector('.modal-content');
            if (content) {
                content.style.transform = `translate(${modalTranslateX}px, ${modalTranslateY}px)`;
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

if (btnCancelEdit) btnCancelEdit.addEventListener('click', closeEditModal);
if (btnCloseModal) btnCloseModal.addEventListener('click', closeEditModal);

// Close on click outside
if (editModal) {
    editModal.addEventListener('click', (e) => {
        if (e.target === editModal || e.target.classList.contains('modal-overlay')) {
            closeEditModal();
        }
    });
}
