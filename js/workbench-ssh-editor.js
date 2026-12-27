/* workbench-ssh-editor.js — SSH 远程文件编辑器工具栏与编辑区视图 */

'use strict';

(function () {
    var editor = {
        text: null,
        highlight: null,
        workspace: null,
        lineNumbers: null,
        lineNumbersInner: null,
        search: null,
        searchCount: null,
        gotoLine: null,
        toolbar: null,
        showLines: true,
        wrap: true,
        htmlMatch: true,
        query: '',
        matches: [],
        currentMatch: -1,
        htmlTags: [],
        activeHtmlTagIndexes: [],
        activeHtmlTagRaf: 0,
        refreshRaf: 0,
        resizeObserver: null
    };

    function byId(id) {
        return document.getElementById(id);
    }

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    function findMatches(text, query) {
        var out = [];
        if (!query) return out;
        var source = String(text == null ? '' : text);
        var needle = String(query);
        var lowerSource = source.toLocaleLowerCase();
        var lowerNeedle = needle.toLocaleLowerCase();
        var from = 0;
        var index;
        while ((index = lowerSource.indexOf(lowerNeedle, from)) >= 0) {
            out.push({ start: index, end: index + needle.length });
            from = index + Math.max(needle.length, 1);
            if (out.length >= 2000) break;
        }
        return out;
    }

    function skipPhpBlock(source, start) {
        var end = source.indexOf('?>', start + 2);
        return end < 0 ? source.length : end + 2;
    }

    function findTagEnd(source, start) {
        var quote = '';
        for (var i = start + 1; i < source.length; i += 1) {
            var ch = source.charAt(i);
            if (source.slice(i, i + 2) === '<?') {
                i = skipPhpBlock(source, i) - 1;
                continue;
            }
            if (quote) {
                if (ch === quote) quote = '';
                if (ch === '\\') i += 1;
                continue;
            }
            if (ch === '"' || ch === "'") {
                quote = ch;
                continue;
            }
            if (ch === '>') return i + 1;
        }
        return -1;
    }

    function findRawTextClosingTag(source, start, name) {
        var lower = source.toLowerCase();
        var needle = '</' + name.toLowerCase();
        var quote = '';
        for (var i = start; i < source.length; i += 1) {
            var ch = source.charAt(i);
            if (quote) {
                if (ch === '\\') {
                    i += 1;
                    continue;
                }
                if (ch === quote) quote = '';
                continue;
            }
            if (ch === '"' || ch === "'" || (name === 'script' && ch === '`')) {
                quote = ch;
                continue;
            }
            if (lower.slice(i, i + needle.length) !== needle) continue;
            var boundary = source.charAt(i + needle.length);
            if (boundary && !/[\s>]/.test(boundary)) continue;
            return i;
        }
        return -1;
    }

    function findHtmlTags(text) {
        var source = String(text == null ? '' : text);
        var tags = [];
        var cursor = 0;
        var voidTags = /^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i;

        function pushTag(start, end, raw, nameMatch) {
            var name = nameMatch[2].toLowerCase();
            var closing = !!nameMatch[1];
            var selfClosing = /\/\s*>$/.test(raw) || voidTags.test(name);
            var tag = {
                start: start,
                end: end,
                name: name,
                closing: closing,
                selfClosing: selfClosing,
                comment: false,
                index: tags.length
            };
            tags.push(tag);
            return tag;
        }

        while (cursor < source.length) {
            var start = source.indexOf('<', cursor);
            if (start < 0) break;
            if (source.slice(start, start + 2) === '<?') {
                cursor = skipPhpBlock(source, start);
                continue;
            }
            if (source.slice(start, start + 4) === '<!--') {
                var commentEnd = source.indexOf('-->', start + 4);
                cursor = commentEnd < 0 ? source.length : commentEnd + 3;
                continue;
            }

            var prefix = source.slice(start);
            var nameMatch = /^<\s*(\/?)\s*([A-Za-z][\w:-]*)/.exec(prefix);
            if (!nameMatch) {
                cursor = start + 1;
                continue;
            }
            var end = findTagEnd(source, start);
            if (end < 0) break;
            var raw = source.slice(start, end);
            var tag = pushTag(start, end, raw, nameMatch);
            cursor = end;

            // CSS and JavaScript are raw-text blocks. Ignore markup-looking
            // strings inside them, then add only their real closing tag.
            if (!tag.closing && !tag.selfClosing && (tag.name === 'style' || tag.name === 'script')) {
                var closeStart = findRawTextClosingTag(source, end, tag.name);
                if (closeStart < 0) {
                    cursor = source.length;
                    continue;
                }
                var closeEnd = findTagEnd(source, closeStart);
                if (closeEnd < 0) {
                    cursor = source.length;
                    continue;
                }
                var closeRaw = source.slice(closeStart, closeEnd);
                var closeMatch = /^<\s*(\/?)\s*([A-Za-z][\w:-]*)/.exec(closeRaw);
                if (closeMatch) {
                    var closeTag = pushTag(closeStart, closeEnd, closeRaw, closeMatch);
                    tag.match = closeTag;
                    closeTag.match = tag;
                }
                cursor = closeEnd;
            }
        }

        var stack = [];
        tags.forEach(function (tag) {
            if (tag.comment || tag.selfClosing || tag.match) return;
            if (!tag.closing) {
                stack.push(tag);
                return;
            }
            // Pair only with the current open tag. Skipping over an unmatched
            // nested tag creates misleading matches in malformed/template code.
            var open = stack.length ? stack[stack.length - 1] : null;
            if (!open || open.name !== tag.name) return;
            stack.pop();
            open.match = tag;
            tag.match = open;
        });
        return tags;
    }

    function activeHtmlTag(tags, cursor) {
        var index = Number(cursor) || 0;
        var candidate = null;
        tags.forEach(function (tag) {
            // Tag ranges are half-open. At `previous.end === current.start`,
            // the caret belongs to the current tag instead of the previous one.
            if (index >= tag.start && index < tag.end) {
                if (!candidate || (tag.end - tag.start) < (candidate.end - candidate.start)) candidate = tag;
            }
        });
        if (candidate) return candidate;

        // A caret placed immediately after the final character of a tag can
        // report `end`. Keep that tag active only when another tag does not
        // begin at the same offset, so adjacent tags still favor the latter.
        tags.forEach(function (tag) {
            if (index !== tag.end || tags.some(function (next) { return next.start === index; })) return;
            if (!candidate || (tag.end - tag.start) < (candidate.end - candidate.start)) candidate = tag;
        });
        return candidate;
    }

    function scheduleActiveHtmlTags() {
        if (editor.activeHtmlTagRaf) return;
        editor.activeHtmlTagRaf = requestAnimationFrame(function () {
            editor.activeHtmlTagRaf = 0;
            updateActiveHtmlTags();
        });
    }

    function updateActiveHtmlTags() {
        if (!editor.highlight) return;
        var tags = editor.htmlTags || [];
        var active = editor.htmlMatch ? activeHtmlTag(tags, editor.text ? editor.text.selectionStart : 0) : null;
        var activeIndex = active ? active.index : -1;
        var matchedIndex = active && active.match ? active.match.index : -1;
        var nextIndexes = [];
        if (activeIndex >= 0) nextIndexes.push(activeIndex);
        if (matchedIndex >= 0 && matchedIndex !== activeIndex) nextIndexes.push(matchedIndex);
        if (nextIndexes.length === editor.activeHtmlTagIndexes.length &&
            nextIndexes.every(function (index, i) { return index === editor.activeHtmlTagIndexes[i]; })) return;

        editor.activeHtmlTagIndexes.forEach(function (index) {
            editor.highlight.querySelectorAll('[data-html-tag-index="' + String(index) + '"]').forEach(function (node) {
                node.classList.remove('active');
            });
        });
        nextIndexes.forEach(function (index) {
            editor.highlight.querySelectorAll('[data-html-tag-index="' + String(index) + '"]').forEach(function (node) {
                node.classList.add('active');
            });
        });
        editor.activeHtmlTagIndexes = nextIndexes;
    }

    function renderSearchText(value, baseOffset, query, currentMatch) {
        var source = String(value == null ? '' : value);
        if (!query) return escapeHtml(source);
        var lower = source.toLocaleLowerCase();
        var needle = String(query).toLocaleLowerCase();
        var result = '';
        var cursor = 0;
        var found;
        while ((found = lower.indexOf(needle, cursor)) >= 0) {
            if (found > cursor) result += escapeHtml(source.slice(cursor, found));
            var absolute = baseOffset + found;
            var isCurrent = editor.matches[currentMatch] && editor.matches[currentMatch].start === absolute;
            result += '<mark class="file-editor-search-hit' + (isCurrent ? ' current' : '') + '">' +
                escapeHtml(source.slice(found, found + needle.length)) + '</mark>';
            cursor = found + Math.max(needle.length, 1);
        }
        if (cursor < source.length) result += escapeHtml(source.slice(cursor));
        return result;
    }

    function renderBackdrop() {
        var text = editor.text ? editor.text.value : '';
        editor.matches = findMatches(text, editor.query);
        if (editor.currentMatch >= editor.matches.length) editor.currentMatch = editor.matches.length - 1;
        if (!editor.matches.length) editor.currentMatch = -1;

        var tags = editor.htmlMatch ? findHtmlTags(text) : [];
        editor.htmlTags = tags;
        var active = editor.htmlMatch ? activeHtmlTag(tags, editor.text ? editor.text.selectionStart : 0) : null;
        var activeMatch = active && active.match ? active.match : null;
        var lines = text.split('\n');
        // The line wrapper is intentionally added per source line. It gives the
        // gutter the same wrapping geometry as the textarea at every window width.
        var output = '';
        var offset = 0;
        var tagIndex = 0;
        lines.forEach(function (line, lineIndex) {
            var lineStart = offset;
            var lineEnd = lineStart + line.length;
            var lineHtml = '';
            var cursor = lineStart;
            while (tagIndex < tags.length && tags[tagIndex].end <= lineStart) tagIndex += 1;
            for (var tagCursor = tagIndex; tagCursor < tags.length; tagCursor += 1) {
                var tag = tags[tagCursor];
                if (tag.start >= lineEnd) break;
                if (tag.end <= lineStart) continue;
                var segmentStart = Math.max(tag.start, lineStart);
                var segmentEnd = Math.min(tag.end, lineEnd);
                if (segmentStart > cursor) lineHtml += renderSearchText(text.slice(cursor, segmentStart), cursor, editor.query, editor.currentMatch);
                var rawTag = text.slice(segmentStart, segmentEnd);
                var isActive = active === tag || activeMatch === tag;
                lineHtml += '<span class="file-editor-html-tag' + (isActive ? ' active' : '') +
                    '" data-html-tag-index="' + String(tag.index) + '">' +
                    renderSearchText(rawTag, segmentStart, editor.query, editor.currentMatch) + '</span>';
                cursor = Math.max(cursor, segmentEnd);
            }
            if (cursor < lineEnd) lineHtml += renderSearchText(text.slice(cursor, lineEnd), cursor, editor.query, editor.currentMatch);
            if (!line.length) lineHtml = '&nbsp;';
            output += '<span class="file-editor-highlight-line" data-line="' + (lineIndex + 1) + '">' + lineHtml + '</span>';
            offset = lineEnd + 1;
        });
        editor.highlight.innerHTML = output || '<span class="file-editor-highlight-line" data-line="1">&nbsp;</span>';
        editor.activeHtmlTagIndexes = [];
        if (active) {
            editor.activeHtmlTagIndexes.push(active.index);
            if (activeMatch && activeMatch.index !== active.index) editor.activeHtmlTagIndexes.push(activeMatch.index);
        }
        updateSearchCount();
        scheduleLineNumbers();
    }

    function updateSearchCount() {
        if (!editor.searchCount) return;
        if (!editor.query) {
            editor.searchCount.textContent = '';
            return;
        }
        editor.searchCount.textContent = editor.matches.length
            ? (String(editor.currentMatch + 1) + '/' + String(editor.matches.length))
            : '无匹配';
    }

    function scheduleLineNumbers() {
        if (editor.refreshRaf) return;
        editor.refreshRaf = requestAnimationFrame(function () {
            editor.refreshRaf = 0;
            renderLineNumbers();
        });
    }

    function renderLineNumbers() {
        if (!editor.lineNumbersInner || !editor.highlight) return;
        if (!editor.showLines) {
            editor.lineNumbersInner.innerHTML = '';
            return;
        }
        var lines = editor.highlight.querySelectorAll('.file-editor-highlight-line');
        var output = '';
        for (var i = 0; i < lines.length; i += 1) {
            var height = Math.max(1, Math.ceil(lines[i].getBoundingClientRect().height));
            output += '<span class="file-editor-line-number" style="height:' + height + 'px;line-height:' + height + 'px">' + (i + 1) + '</span>';
        }
        editor.lineNumbersInner.innerHTML = output || '<span class="file-editor-line-number" style="height:24px;line-height:24px">1</span>';
        editor.lineNumbersInner.style.transform = 'translateY(' + String(-(editor.text ? editor.text.scrollTop : 0)) + 'px)';
    }

    function syncScroll() {
        if (!editor.text || !editor.highlight) return;
        editor.highlight.scrollTop = editor.text.scrollTop;
        editor.highlight.scrollLeft = editor.text.scrollLeft;
        if (editor.lineNumbersInner) {
            editor.lineNumbersInner.style.transform = 'translateY(' + String(-editor.text.scrollTop) + 'px)';
        }
    }

    function setActive(button, active) {
        if (!button) return;
        button.classList.toggle('active', !!active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    function refreshButtons() {
        if (!editor.toolbar) return;
        setActive(editor.toolbar.querySelector('[data-editor-tool="line-numbers"]'), editor.showLines);
        setActive(editor.toolbar.querySelector('[data-editor-tool="wrap"]'), editor.wrap);
        setActive(editor.toolbar.querySelector('[data-editor-tool="html-match"]'), editor.htmlMatch);
        editor.workspace.classList.toggle('is-line-numbers', editor.showLines);
        editor.workspace.classList.toggle('is-wrapped', editor.wrap);
        if (editor.text) editor.text.setAttribute('wrap', editor.wrap ? 'soft' : 'off');
    }

    function refresh() {
        if (!editor.text || !editor.highlight) return;
        refreshButtons();
        renderBackdrop();
        syncScroll();
    }

    function setContent(value) {
        if (!editor.text) return;
        editor.text.value = String(value == null ? '' : value);
        editor.query = '';
        editor.currentMatch = -1;
        if (editor.search) editor.search.value = '';
        if (editor.gotoLine) editor.gotoLine.value = '';
        editor.showLines = true;
        editor.wrap = true;
        editor.htmlMatch = true;
        editor.text.scrollTop = 0;
        editor.text.scrollLeft = 0;
        refresh();
    }

    function moveToSelection() {
        if (!editor.text) return;
        editor.text.focus();
        // Browsers bring a textarea selection into view when it receives focus.
        // The fallback line estimate also handles an already focused textarea.
        var line = editor.text.value.slice(0, editor.text.selectionStart).split('\n').length - 1;
        var lineHeight = parseFloat(getComputedStyle(editor.text).lineHeight) || 20;
        var top = line * lineHeight;
        if (top < editor.text.scrollTop) editor.text.scrollTop = Math.max(0, top - lineHeight * 2);
        else if (top > editor.text.scrollTop + editor.text.clientHeight - lineHeight * 2) {
            editor.text.scrollTop = Math.max(0, top - editor.text.clientHeight + lineHeight * 3);
        }
        syncScroll();
    }

    function selectMatch(direction) {
        if (!editor.text || !editor.query) return;
        editor.matches = findMatches(editor.text.value, editor.query);
        if (!editor.matches.length) {
            editor.currentMatch = -1;
            renderBackdrop();
            return;
        }
        var next = -1;
        if (direction > 0) {
            if (editor.currentMatch >= 0 && editor.currentMatch < editor.matches.length) {
                next = (editor.currentMatch + 1) % editor.matches.length;
            } else {
                var current = editor.text.selectionStart;
                for (var i = 0; i < editor.matches.length; i += 1) {
                    if (editor.matches[i].start >= current) { next = i; break; }
                }
                if (next < 0) next = 0;
            }
        } else {
            if (editor.currentMatch >= 0 && editor.currentMatch < editor.matches.length) {
                next = (editor.currentMatch - 1 + editor.matches.length) % editor.matches.length;
            } else {
                var currentPrev = editor.text.selectionStart;
                for (var j = editor.matches.length - 1; j >= 0; j -= 1) {
                    if (editor.matches[j].start < currentPrev) { next = j; break; }
                }
                if (next < 0) next = editor.matches.length - 1;
            }
        }
        editor.currentMatch = next;
        var hit = editor.matches[next];
        editor.text.setSelectionRange(hit.start, hit.end);
        renderBackdrop();
        moveToSelection();
    }

    function gotoLine() {
        if (!editor.text) return;
        var requested = parseInt(editor.gotoLine && editor.gotoLine.value, 10);
        if (!isFinite(requested)) return;
        var lines = editor.text.value.split('\n');
        var line = Math.max(1, Math.min(lines.length, requested));
        var offset = 0;
        for (var i = 1; i < line; i += 1) offset += lines[i - 1].length + 1;
        editor.text.setSelectionRange(offset, offset);
        moveToSelection();
        renderBackdrop();
    }

    function handleTool(button) {
        if (!button) return;
        var action = button.getAttribute('data-editor-tool');
        if (action === 'line-numbers') editor.showLines = !editor.showLines;
        else if (action === 'wrap') editor.wrap = !editor.wrap;
        else if (action === 'html-match') editor.htmlMatch = !editor.htmlMatch;
        else if (action === 'search-next') { selectMatch(1); return; }
        else if (action === 'search-prev') { selectMatch(-1); return; }
        else if (action === 'goto-line') { gotoLine(); return; }
        refresh();
    }

    function init() {
        editor.text = byId('file-editor-text');
        editor.highlight = byId('file-editor-highlight');
        editor.workspace = byId('file-editor-workspace');
        editor.lineNumbers = byId('file-editor-line-numbers');
        editor.lineNumbersInner = byId('file-editor-line-numbers-inner');
        editor.search = byId('file-editor-search');
        editor.searchCount = byId('file-editor-search-count');
        editor.gotoLine = byId('file-editor-goto-line');
        editor.toolbar = byId('file-editor-toolbar');
        if (!editor.text || !editor.highlight || !editor.workspace || !editor.toolbar) return;

        editor.toolbar.addEventListener('click', function (event) {
            var button = event.target.closest('[data-editor-tool]');
            if (button) handleTool(button);
        });
        editor.text.addEventListener('input', function () {
            renderBackdrop();
        });
        editor.text.addEventListener('scroll', syncScroll);
        // 选区变化只切换已有标签的 active class，不重建高亮背板。
        // 重建 innerHTML 会让原生 textarea 的鼠标选区出现视觉错位，
        // 也可能在紧接着复制时读到错误的选区内容。
        editor.text.addEventListener('click', scheduleActiveHtmlTags);
        editor.text.addEventListener('keyup', scheduleActiveHtmlTags);
        editor.text.addEventListener('select', scheduleActiveHtmlTags);
        editor.text.addEventListener('mouseup', scheduleActiveHtmlTags);
        editor.text.addEventListener('copy', function (event) {
            if (!event.clipboardData) return;
            var start = Math.min(editor.text.selectionStart, editor.text.selectionEnd);
            var end = Math.max(editor.text.selectionStart, editor.text.selectionEnd);
            event.clipboardData.clearData();
            event.clipboardData.setData('text/plain', editor.text.value.slice(start, end));
            event.preventDefault();
        });

        if (editor.search) {
            editor.search.addEventListener('input', function () {
                editor.query = editor.search.value;
                editor.currentMatch = editor.matches.length ? 0 : -1;
                editor.matches = findMatches(editor.text.value, editor.query);
                if (editor.matches.length) editor.currentMatch = 0;
                renderBackdrop();
            });
            editor.search.addEventListener('keydown', function (event) {
                if (event.key === 'Enter') {
                    event.preventDefault();
                    selectMatch(event.shiftKey ? -1 : 1);
                } else if (event.key === 'Escape') {
                    editor.search.value = '';
                    editor.query = '';
                    editor.currentMatch = -1;
                    renderBackdrop();
                    editor.text.focus();
                }
            });
        }
        if (editor.gotoLine) {
            editor.gotoLine.addEventListener('keydown', function (event) {
                if (event.key === 'Enter') {
                    event.preventDefault();
                    gotoLine();
                }
            });
        }
        window.addEventListener('resize', function () { scheduleLineNumbers(); });
        if (window.ResizeObserver) {
            editor.resizeObserver = new ResizeObserver(function () { scheduleLineNumbers(); });
            editor.resizeObserver.observe(editor.workspace);
        }
        refresh();
    }

    window.sshFileEditorSetContent = setContent;
    window.sshFileEditorRefresh = refresh;
    window.sshFileEditorInit = init;

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
}());

