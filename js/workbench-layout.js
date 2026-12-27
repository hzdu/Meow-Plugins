/* workbench-layout.js — 三栏布局与面板切换
   此文件由 workbench.js 拆分而来，保持原有选择器与加载顺序。
*/

// ==========================================
// Three Column Layout - Resizable Panels
// ==========================================

const LAYOUT_STORAGE_KEY = 'meow_workbench_layout';
const LEGACY_LAYOUT_STORAGE_KEY = 'big_calendar_layout';
// Legacy layout key from old big-calendar version; kept for migration of saved layouts.
const DEFAULT_LEFT_WIDTH = 250;
const DEFAULT_RIGHT_WIDTH = 250;
const MIN_PANEL_WIDTH = 150;
const MAX_PANEL_WIDTH = 400;

function initLayout() {
    const panelLeft = document.getElementById('panel-left');
    const panelRight = document.getElementById('panel-right');
    const resizerLeft = document.getElementById('resizer-left');
    const resizerRight = document.getElementById('resizer-right');
    
    // 新版页面已改为扁平式 TAB 布局，没有旧的左右面板；
    // 保留这段逻辑只为兼容旧版页面结构，缺失时直接跳过。
    if (!panelLeft || !panelRight || !resizerLeft || !resizerRight) {
        return;
    }
    
    // Load saved layout from storage
    chrome.storage.sync.get([LAYOUT_STORAGE_KEY, LEGACY_LAYOUT_STORAGE_KEY], (result) => {
        const layout = result[LAYOUT_STORAGE_KEY] || result[LEGACY_LAYOUT_STORAGE_KEY] || {};
        const leftWidth = layout.leftWidth || DEFAULT_LEFT_WIDTH;
        const rightWidth = layout.rightWidth || DEFAULT_RIGHT_WIDTH;
        
        panelLeft.style.width = leftWidth + 'px';
        panelRight.style.width = rightWidth + 'px';
        
        // Restore collapse state
        if (layout.rightCollapsed) {
            setRightPanelCollapsed(true, false);
        }
        if (layout.leftCollapsed) {
            setLeftPanelCollapsed(true, false);
        }
        
        // Restore active panels
        if (layout.activeLeftPanel && leftPanelConfig[layout.activeLeftPanel]) {
            switchToLeftPanel(layout.activeLeftPanel);
        }
        if (layout.activeRightPanel && rightPanelConfig[layout.activeRightPanel]) {
            switchToRightPanel(layout.activeRightPanel);
        }
    });
    
    // Setup resizer events
    setupResizer(resizerLeft, panelLeft, 'left');
    setupResizer(resizerRight, panelRight, 'right');
    
    // Toggle Buttons Right
    const btnCollapseRight = document.getElementById('btn-collapse-right');
    const btnExpandRight = document.getElementById('btn-expand-right');
    
    if (btnCollapseRight) {
        btnCollapseRight.addEventListener('click', () => setRightPanelCollapsed(true));
    }
    if (btnExpandRight) {
        btnExpandRight.addEventListener('click', () => setRightPanelCollapsed(false));
    }

    // Toggle Buttons Left - Click to collapse
    const btnCollapseLeft = document.getElementById('btn-collapse-left');
    if (btnCollapseLeft) {
        btnCollapseLeft.addEventListener('click', () => setLeftPanelCollapsed(true));
    }
    
    // Setup Icon Sidebar Interactions
    setupIconSidebar();
}

// Panel Mapping for Left Icon Sidebar
const leftPanelConfig = {
    'todo': { icon: 'assignment', title: '待办事项' },
    'notes': { icon: 'description', title: '笔记' },
    'bookmark': { icon: 'bookmark', title: '收藏' },
    'settings': { icon: 'settings', title: '设置' }
};

// Panel Mapping for Right Icon Sidebar
const rightPanelConfig = {
    'details': { icon: 'info', title: '详情' },
    'finance': { icon: 'account_balance_wallet', title: '财务' },
    'stats': { icon: 'bar_chart', title: '统计' },
    'help': { icon: 'help_outline', title: '帮助' }
};

let currentLeftPanel = 'todo';
let currentRightPanel = 'details';
let isLeftPanelExpanded = true;
let isRightPanelExpanded = true;

function setupIconSidebar() {
    // Left Sidebar Icons
    const leftSidebarIcons = document.querySelectorAll('#icon-sidebar .sidebar-icon');
    leftSidebarIcons.forEach(icon => {
        icon.addEventListener('click', () => {
            const panelId = icon.dataset.panel;
            
            if (panelId === currentLeftPanel) {
                toggleLeftPanel();
            } else {
                switchToLeftPanel(panelId);
                if (!isLeftPanelExpanded) {
                    setLeftPanelCollapsed(false, false);
                }
            }
        });
    });
    
    // Right Sidebar Icons
    const rightSidebarIcons = document.querySelectorAll('#icon-sidebar-right .sidebar-icon');
    rightSidebarIcons.forEach(icon => {
        icon.addEventListener('click', () => {
            const panelId = icon.dataset.panel;
            
            if (panelId === currentRightPanel) {
                toggleRightPanel();
            } else {
                switchToRightPanel(panelId);
                if (!isRightPanelExpanded) {
                    setRightPanelCollapsed(false, false);
                }
            }
        });
    });
}

function switchToLeftPanel(panelId) {
    currentLeftPanel = panelId;
    
    // Update icon active states (left sidebar only)
    document.querySelectorAll('#icon-sidebar .sidebar-icon').forEach(icon => {
        icon.classList.remove('active');
        if (icon.dataset.panel === panelId) {
            icon.classList.add('active');
        }
    });
    
    // Update panel header
    const config = leftPanelConfig[panelId];
    if (config) {
        const panelIcon = document.getElementById('panel-left-icon');
        const panelTitle = document.getElementById('panel-left-title');
        if (panelIcon) panelIcon.textContent = config.icon;
        if (panelTitle) panelTitle.textContent = config.title;
    }
    
    // Show corresponding section (left panel only)
    document.querySelectorAll('#panel-left .panel-section').forEach(section => {
        section.classList.add('hidden');
    });
    const targetSection = document.getElementById(`section-${panelId}`);
    if (targetSection) {
        targetSection.classList.remove('hidden');
    }
    
    saveLayout();
}

function switchToRightPanel(panelId) {
    currentRightPanel = panelId;
    
    // Update icon active states (right sidebar only)
    document.querySelectorAll('#icon-sidebar-right .sidebar-icon').forEach(icon => {
        icon.classList.remove('active');
        if (icon.dataset.panel === panelId) {
            icon.classList.add('active');
        }
    });
    
    // Update panel header
    const config = rightPanelConfig[panelId];
    if (config) {
        const panelIcon = document.getElementById('panel-right-icon');
        const panelTitle = document.getElementById('panel-right-title');
        if (panelIcon) panelIcon.textContent = config.icon;
        if (panelTitle) panelTitle.textContent = config.title;
    }
    
    // Show corresponding section (right panel only)
    document.querySelectorAll('#panel-right .panel-section').forEach(section => {
        section.classList.add('hidden');
    });
    const targetSection = document.getElementById(`section-${panelId}`);
    if (targetSection) {
        targetSection.classList.remove('hidden');
    }
    
    saveLayout();
}

function toggleLeftPanel() {
    setLeftPanelCollapsed(isLeftPanelExpanded);
}

function toggleRightPanel() {
    setRightPanelCollapsed(isRightPanelExpanded);
}

function setRightPanelCollapsed(collapsed, save = true) {
    const panelRight = document.getElementById('panel-right');
    const resizerRight = document.getElementById('resizer-right');
    
    if (!panelRight || !resizerRight) return;
    
    isRightPanelExpanded = !collapsed;
    
    if (collapsed) {
        panelRight.classList.add('collapsed');
        resizerRight.style.display = 'none';
    } else {
        panelRight.classList.remove('collapsed');
        resizerRight.style.display = 'block';
    }
    
    if (save) saveLayout();
}

function setLeftPanelCollapsed(collapsed, save = true) {
    const panelLeft = document.getElementById('panel-left');
    const resizerLeft = document.getElementById('resizer-left');
    
    if (!panelLeft || !resizerLeft) return;
    
    isLeftPanelExpanded = !collapsed;
    
    if (collapsed) {
        panelLeft.classList.add('collapsed');
        resizerLeft.style.display = 'none';
    } else {
        panelLeft.classList.remove('collapsed');
        resizerLeft.style.display = 'block';
    }
    
    if (save) saveLayout();
}

function setupResizer(resizer, panel, side) {
    let isResizing = false;
    let startX = 0;
    let startWidth = 0;
    
    resizer.addEventListener('mousedown', (e) => {
        isResizing = true;
        startX = e.clientX;
        startWidth = panel.offsetWidth;
        resizer.classList.add('resizing');
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
        e.preventDefault();
    });
    
    document.addEventListener('mousemove', (e) => {
        if (!isResizing) return;
        
        let diff = e.clientX - startX;
        // For right panel, drag direction is reversed
        if (side === 'right') {
            diff = -diff;
        }
        
        let newWidth = startWidth + diff;
        
        // Clamp to min/max
        newWidth = Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, newWidth));
        
        panel.style.width = newWidth + 'px';
    });
    
    document.addEventListener('mouseup', () => {
        if (isResizing) {
            isResizing = false;
            resizer.classList.remove('resizing');
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
            
            // Save layout to storage
            saveLayout();
        }
    });
}

function saveLayout() {
    const panelLeft = document.getElementById('panel-left');
    const panelRight = document.getElementById('panel-right');
    
    if (!panelLeft || !panelRight) return;
    
    const isRightCollapsed = panelRight.classList.contains('collapsed');
    const isLeftCollapsed = panelLeft.classList.contains('collapsed');
    
    // If collapsed, use style.width, otherwise offsetWidth
    const rightW = isRightCollapsed ? 
                   (parseInt(panelRight.style.width) || DEFAULT_RIGHT_WIDTH) : 
                   panelRight.offsetWidth;
                   
    const leftW = isLeftCollapsed ? 
                   (parseInt(panelLeft.style.width) || DEFAULT_LEFT_WIDTH) : 
                   panelLeft.offsetWidth;
    
    const layout = {
        leftWidth: leftW,
        rightWidth: rightW,
        rightCollapsed: isRightCollapsed,
        leftCollapsed: isLeftCollapsed,
        activeLeftPanel: currentLeftPanel,
        activeRightPanel: currentRightPanel
    };
    
    chrome.storage.sync.set({ [LAYOUT_STORAGE_KEY]: layout }, () => {
        // console.log('Layout saved:', layout);
    });
}

// Finance Details Logic
