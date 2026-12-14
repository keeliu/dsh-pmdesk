/*! page-annotator runtime v1.1 — self-contained, Shadow-DOM isolated, zero-intrusion annotator */
(function () {
  'use strict';
  if (window.__ANNO_RUNTIME_LOADED__) return;
  window.__ANNO_RUNTIME_LOADED__ = true;

  var VERSION = '1.1';
  var JSON_ID = '__ANNOTATIONS__';
  var HOST_ID = '__anno_host__';
  var LS_PREFIX = 'pageannot:';
  var LS_MODE = 'pageannot:panelmode';
  var LS_GEO = 'pageannot:panelgeo';
  var DOCK_WIDTH = 380;
  var DOCK_SHIFT = 400;

  var CATS = [
    { k: 'text', t: '文案' },
    { k: 'typography', t: '字体排版' },
    { k: 'color', t: '颜色' },
    { k: 'layout', t: '布局间距' },
    { k: 'interaction', t: '交互逻辑' },
    { k: 'function', t: '功能逻辑' },
    { k: 'other', t: '其他' }
  ];

  var root = document.documentElement;
  var S = {
    schemaVersion: '1.0',
    pageId: pageId(),
    sourceMode: sourceMode(),
    generatedAt: new Date().toISOString(),
    annotations: []
  };

  var UI = {};
  var picking = false;
  var hovered = null;
  var editState = null;
  var prevCursor = '';
  var flashTimer = null;

  var panelMode = 'dock';
  var geo = null;
  var shiftSaved = false;
  var prevMarginRight = '';

  /* ---------------- helpers ---------------- */
  function pageId() {
    try {
      var e = root && root.getAttribute('data-anno-page-id');
      if (e) return e;
      var p = (location.pathname || '').split('/').pop() || 'page';
      return p.replace(/\.html?$/i, '') || 'page';
    } catch (e) { return 'page'; }
  }
  function sourceMode() {
    try { return (root && root.getAttribute('data-anno-source-mode')) || 'unknown'; }
    catch (e) { return 'unknown'; }
  }
  function now() { return new Date().toISOString(); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function cssEsc(s) {
    try { return CSS.escape(String(s)); }
    catch (e) { return String(s).replace(/[^a-zA-Z0-9_-]/g, function (ch) { return '\\' + ch; }); }
  }
  function catLabel(k) {
    for (var i = 0; i < CATS.length; i++) { if (CATS[i].k === k) return CATS[i].t; }
    return k || '其他';
  }
  function tryLS(fn) { try { return fn(); } catch (e) { return null; } }

  /* ---------------- prefs ---------------- */
  function loadPrefs() {
    var m = tryLS(function () { return localStorage.getItem(LS_MODE); });
    if (m === 'float' || m === 'dock') panelMode = m;
    var g = tryLS(function () { return localStorage.getItem(LS_GEO); });
    if (g) { try { geo = JSON.parse(g); } catch (e) { geo = null; } }
  }
  function savePrefs() {
    tryLS(function () { localStorage.setItem(LS_MODE, panelMode); });
    if (geo) tryLS(function () { localStorage.setItem(LS_GEO, JSON.stringify(geo)); });
  }

  /* ---------------- persistence ---------------- */
  function load() {
    var data = null;
    var blk = document.getElementById(JSON_ID);
    if (blk && blk.textContent && blk.textContent.trim()) {
      try { data = JSON.parse(blk.textContent); } catch (e) { data = null; }
    }
    if (!data || !data.annotations) {
      var raw = tryLS(function () { return localStorage.getItem(LS_PREFIX + pageId()); });
      if (raw) { try { data = JSON.parse(raw); } catch (e) {} }
    }
    if (data && data.annotations) {
      S = data;
      S.schemaVersion = S.schemaVersion || '1.0';
      S.pageId = S.pageId || pageId();
      S.sourceMode = S.sourceMode || sourceMode();
      S.annotations = S.annotations || [];
    }
  }
  function persist(silent) {
    S.generatedAt = now();
    var json = JSON.stringify(S, null, 2);
    var blk = document.getElementById(JSON_ID);
    if (!blk) {
      blk = document.createElement('script');
      blk.type = 'application/json';
      blk.id = JSON_ID;
      (document.body || root).appendChild(blk);
    }
    blk.textContent = json.replace(/<\//g, '<\\/');
    tryLS(function () { localStorage.setItem(LS_PREFIX + pageId(), json); });
    try { window.dispatchEvent(new CustomEvent('pageannot:change', { detail: JSON.parse(json) })); } catch (e) {}
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'pageannot:change', state: JSON.parse(json) }, '*');
      }
    } catch (e) {}
    if (!silent) updateBadge();
  }

  /* ---------------- element targeting ---------------- */
  function computeSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + cssEsc(el.id);
    var parts = [];
    var cur = el;
    while (cur && cur.nodeType === 1 && cur !== root) {
      if (cur.id) { parts.unshift('#' + cssEsc(cur.id)); break; }
      var tag = cur.tagName.toLowerCase();
      var idx = 1, sib = cur;
      while ((sib = sib.previousElementSibling)) { if (sib.tagName === cur.tagName) idx++; }
      parts.unshift(tag + ':nth-of-type(' + idx + ')');
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }
  function fingerprintOf(el) {
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      classes: Array.prototype.slice.call(el.classList || []).slice(0, 8),
      text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60),
      children: el.children ? el.children.length : 0
    };
  }
  function humanLabel(el) {
    if (!el || el.nodeType !== 1) return '';
    var s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    else if (el.classList && el.classList.length) s += '.' + el.classList[0];
    var txt = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24);
    if (txt) s += ' “' + txt + '”';
    return s;
  }
  function shortTag(el) {
    var s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    else if (el.classList && el.classList.length) s += '.' + el.classList[0];
    return s;
  }
  function ensureAnnoId(el) {
    var id = el.getAttribute('data-anno-id');
    if (id) return id;
    id = 'a' + Math.random().toString(36).slice(2, 9);
    try { el.setAttribute('data-anno-id', id); } catch (e) {}
    return id;
  }
  function buildTarget(el) {
    return {
      annoId: ensureAnnoId(el),
      selector: computeSelector(el),
      label: humanLabel(el),
      fingerprint: fingerprintOf(el)
    };
  }
  function findByFingerprint(fp) {
    if (!fp || !fp.tag) return null;
    var cands = Array.prototype.slice.call(document.getElementsByTagName(fp.tag));
    var best = null, bestScore = -1;
    for (var i = 0; i < cands.length; i++) {
      var el = cands[i], score = 0;
      if (fp.id && el.id === fp.id) score += 5;
      if (fp.classes) {
        for (var j = 0; j < fp.classes.length; j++) {
          if (el.classList && el.classList.contains(fp.classes[j])) score += 2;
        }
      }
      var txt = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      if (fp.text && txt === fp.text) score += 3;
      else if (fp.text && fp.text.length > 3 && txt.indexOf(fp.text.slice(0, 10)) === 0) score += 1;
      if ((el.children ? el.children.length : 0) === fp.children) score += 1;
      if (score > bestScore) { bestScore = score; best = el; }
    }
    return bestScore >= 2 ? best : null;
  }
  function resolveTarget(t) {
    if (!t) return null;
    if (t.annoId) {
      var e1 = document.querySelector('[data-anno-id="' + cssEsc(t.annoId) + '"]');
      if (e1) return e1;
    }
    if (t.selector) {
      try { var e2 = document.querySelector(t.selector); if (e2) return e2; } catch (e) {}
    }
    return findByFingerprint(t.fingerprint);
  }
  function ancestorChain(el) {
    var chain = [];
    var cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.body) {
      chain.unshift(cur);
      cur = cur.parentElement;
    }
    if (cur === document.body) chain.unshift(cur);
    if (chain.length > 12) chain = chain.slice(chain.length - 12);
    return chain;
  }

  /* ---------------- highlight ---------------- */
  function drawHighlight(el) {
    if (!UI.hl) return;
    if (!el) { UI.hl.style.display = 'none'; return; }
    var r = el.getBoundingClientRect();
    UI.hl.style.display = 'block';
    UI.hl.style.left = r.left + 'px';
    UI.hl.style.top = r.top + 'px';
    UI.hl.style.width = r.width + 'px';
    UI.hl.style.height = r.height + 'px';
  }
  function flash(el) {
    if (el && el.scrollIntoView) { try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { el.scrollIntoView(); } }
    setTimeout(function () {
      drawHighlight(el);
      clearTimeout(flashTimer);
      flashTimer = setTimeout(function () { if (!picking) drawHighlight(null); }, 1400);
    }, 260);
  }

  /* ---------------- picking ---------------- */
  function isOurUI(e) {
    try {
      var path = e.composedPath ? e.composedPath() : [e.target];
      for (var i = 0; i < path.length; i++) { if (path[i] === UI.host) return true; }
    } catch (err) {}
    return false;
  }
  function realTarget(e) {
    if (isOurUI(e)) return null;
    var el = null;
    try { el = (e.composedPath ? e.composedPath() : [e.target])[0]; } catch (err) {}
    if (!(el && el.nodeType === 1)) el = document.elementFromPoint(e.clientX, e.clientY);
    if (!(el && el.nodeType === 1)) return null;
    if (el === root || el === document.body) return null;
    return el;
  }
  function startPicking() {
    if (picking) return;
    picking = true;
    UI.launcher.classList.add('active');
    UI.pickBtn.classList.add('on');
    UI.pickBtn.textContent = '选择中…(Esc)';
    prevCursor = document.body.style.cursor;
    document.body.style.cursor = 'crosshair';
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll, true);
  }
  function stopPicking() {
    if (!picking) return;
    picking = false;
    hovered = null;
    UI.launcher.classList.remove('active');
    UI.pickBtn.classList.remove('on');
    UI.pickBtn.textContent = '标注模式';
    document.body.style.cursor = prevCursor || '';
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onScroll, true);
    drawHighlight(null);
  }
  function onMove(e) {
    if (!picking) return;
    var el = realTarget(e);
    if (el === hovered) return;
    hovered = el;
    drawHighlight(el);
  }
  function onScroll() { if (picking && hovered) drawHighlight(hovered); }
  function onClick(e) {
    if (!picking) return;
    if (isOurUI(e)) return;
    var el = realTarget(e);
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    stopPicking();
    openEditorFor(el);
  }

  /* ---------------- editor ---------------- */
  function renderCrumb(el) {
    if (!UI.crumb) return;
    UI.crumb.innerHTML = '';
    if (!el || !el.isConnected) { UI.crumb.style.display = 'none'; return; }
    var chain = ancestorChain(el);
    for (var i = 0; i < chain.length; i++) {
      var node = chain[i];
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'crk' + (node === el ? ' cur' : '');
      chip.textContent = shortTag(node);
      chip.title = humanLabel(node);
      (function (n) {
        chip.addEventListener('click', function (ev) { ev.stopPropagation(); retarget(n); });
      })(node);
      UI.crumb.appendChild(chip);
      if (i < chain.length - 1) {
        var sep = document.createElement('span');
        sep.className = 'crsep';
        sep.textContent = '›';
        UI.crumb.appendChild(sep);
      }
    }
    UI.crumb.style.display = 'flex';
  }
  function retarget(el) {
    if (!editState || !el) return;
    editState.targetEl = el;
    UI.targetLabel.textContent = '目标：' + humanLabel(el);
    UI.targetLabel.classList.add('has');
    renderCrumb(el);
    flash(el);
  }
  function openEditorFor(el) {
    editState = { targetEl: el, editingId: null };
    if (!UI.panel.classList.contains('open')) togglePanel(true);
    UI.targetLabel.textContent = '目标：' + humanLabel(el);
    UI.targetLabel.classList.add('has');
    renderCrumb(el);
    UI.fCat.value = 'text';
    UI.fComment.value = '';
    UI.fSuggest.value = '';
    UI.fPrio.value = 'P1';
    UI.err.textContent = '';
    UI.saveBtn.textContent = '保存标注';
    flash(el);
    setTimeout(function () { try { UI.fComment.focus(); } catch (e) {} }, 120);
  }
  function openEditorForExisting(anno) {
    var el = resolveTarget(anno.target);
    editState = { targetEl: el, editingId: anno.id };
    if (!UI.panel.classList.contains('open')) togglePanel(true);
    UI.targetLabel.textContent = '目标：' + (anno.target && (anno.target.label || anno.target.selector) || '（未知元素）');
    UI.targetLabel.classList.add('has');
    if (el) renderCrumb(el); else { UI.crumb.innerHTML = ''; UI.crumb.style.display = 'none'; }
    UI.fCat.value = anno.category || 'other';
    UI.fComment.value = anno.comment || '';
    UI.fSuggest.value = anno.suggestedChange || '';
    UI.fPrio.value = anno.priority || 'P1';
    UI.err.textContent = '';
    UI.saveBtn.textContent = '更新标注';
    if (el) flash(el);
  }
  function clearEditor() {
    editState = null;
    UI.targetLabel.textContent = '未选择元素 · 点击『标注模式』后点选页面元素，可在层级中切换选中范围';
    UI.targetLabel.classList.remove('has');
    if (UI.crumb) { UI.crumb.innerHTML = ''; UI.crumb.style.display = 'none'; }
    UI.err.textContent = '';
  }
  function findById(id) {
    for (var i = 0; i < S.annotations.length; i++) { if (S.annotations[i].id === id) return S.annotations[i]; }
    return null;
  }
  function nextId() {
    var max = 0;
    for (var i = 0; i < S.annotations.length; i++) {
      var m = /ANNO-(\d+)/.exec(S.annotations[i].id || '');
      if (m) max = Math.max(max, parseInt(m[1], 10));
    }
    var n = max + 1;
    return 'ANNO-' + (n < 10 ? '0' + n : n);
  }
  function saveEditor() {
    var comment = (UI.fComment.value || '').trim();
    if (!comment) { UI.err.textContent = '请填写标注描述'; return; }
    if (!editState) { UI.err.textContent = '请先点选一个页面元素'; return; }
    var cat = UI.fCat.value;
    var sug = (UI.fSuggest.value || '').trim();
    var prio = UI.fPrio.value;

    if (editState.editingId) {
      var a = findById(editState.editingId);
      if (a) {
        a.category = cat; a.comment = comment; a.suggestedChange = sug; a.priority = prio; a.updatedAt = now();
        if (editState.targetEl) a.target = buildTarget(editState.targetEl);
      }
    } else if (editState.targetEl) {
      S.annotations.push({
        id: nextId(), category: cat, target: buildTarget(editState.targetEl),
        comment: comment, suggestedChange: sug, priority: prio,
        status: 'open', createdAt: now()
      });
    }
    persist();
    renderList();
    clearEditor();
    toast('已保存');
  }

  /* ---------------- panel mode / geometry ---------------- */
  function setDockShift(on) {
    if (on) {
      if (!shiftSaved) { prevMarginRight = document.body.style.marginRight; shiftSaved = true; }
      document.body.style.marginRight = DOCK_SHIFT + 'px';
    } else if (shiftSaved) {
      document.body.style.marginRight = prevMarginRight;
      shiftSaved = false;
    }
  }
  function defaultGeo() {
    var w = 400;
    var h = Math.min(Math.max(520, window.innerHeight - 96), window.innerHeight - 24);
    return { left: Math.max(20, window.innerWidth - w - 40), top: 48, width: w, height: h };
  }
  function applyGeo() {
    if (!geo) geo = defaultGeo();
    var w = Math.min(geo.width, window.innerWidth - 20);
    var h = Math.min(geo.height, window.innerHeight - 20);
    var l = Math.max(0, Math.min(geo.left, window.innerWidth - 120));
    var t = Math.max(0, Math.min(geo.top, window.innerHeight - 60));
    UI.panel.style.left = l + 'px';
    UI.panel.style.top = t + 'px';
    UI.panel.style.width = w + 'px';
    UI.panel.style.height = h + 'px';
  }
  function applyMode() {
    var float = panelMode === 'float';
    var open = UI.panel.classList.contains('open');
    UI.panel.classList.toggle('float', float);
    UI.panel.classList.toggle('dock', !float);
    if (UI.modeBtn) UI.modeBtn.textContent = float ? '停靠' : '浮动';
    if (UI.resizer) UI.resizer.style.display = float ? 'block' : 'none';
    if (float) {
      setDockShift(false);
      applyGeo();
    } else {
      UI.panel.style.left = '';
      UI.panel.style.top = '';
      UI.panel.style.width = '';
      UI.panel.style.height = '';
      if (open) setDockShift(true); else setDockShift(false);
    }
  }
  function persistGeo() {
    if (panelMode !== 'float') return;
    var r = UI.panel.getBoundingClientRect();
    geo = { left: r.left, top: r.top, width: r.width, height: r.height };
    savePrefs();
  }
  function toggleMode() {
    if (panelMode === 'float') {
      panelMode = 'dock';
    } else {
      var r = UI.panel.getBoundingClientRect();
      if (UI.panel.classList.contains('open') && r.width) geo = { left: r.left, top: r.top, width: r.width, height: r.height };
      panelMode = 'float';
    }
    savePrefs();
    applyMode();
  }

  /* ---------------- export ---------------- */
  function download(filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'application/octet-stream' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 200);
  }
  function exportJson() {
    persist(true);
    download(S.pageId + '.annotations.json', JSON.stringify(S, null, 2), 'application/json');
    toast('已导出 JSON');
  }
  function buildAnnotatedHtml() {
    persist(true);
    var clone = root.cloneNode(true);
    var h = clone.querySelector('#' + HOST_ID);
    if (h && h.parentNode) h.parentNode.removeChild(h);
    var blk = clone.querySelector('#' + JSON_ID);
    if (blk) { blk.textContent = JSON.stringify(S, null, 2).replace(/<\//g, '<\\/'); }
    // 还原可能被"停靠左移"改动的 body 行内边距
    var bodyEl = clone.querySelector('body');
    if (bodyEl) bodyEl.style.marginRight = prevMarginRight || '';
    return '<!DOCTYPE html>\n' + clone.outerHTML;
  }
  function exportHtml() {
    var html = buildAnnotatedHtml();
    download(S.pageId + '.annotated.html', html, 'text/html');
    toast('已导出带标注页面');
  }
  function saveToFile() {
    if (!window.showSaveFilePicker) { toast('当前浏览器不支持写文件，请用“导出带标注 HTML”'); return; }
    var html = buildAnnotatedHtml();
    window.showSaveFilePicker({
      suggestedName: S.pageId + '.annotated.html',
      types: [{ description: 'HTML', accept: { 'text/html': ['.html'] } }]
    }).then(function (handle) { return handle.createWritable(); })
      .then(function (w) { return w.write(html).then(function () { return w.close(); }); })
      .then(function () { toast('已写入文件'); })
      .catch(function (err) { if (err && err.name !== 'AbortError') toast('写入失败：' + err.message); });
  }

  /* ---------------- list ---------------- */
  function renderList() {
    if (!UI.list) return;
    var arr = S.annotations;
    if (!arr.length) {
      UI.list.innerHTML = '<div class="empty">还没有标注。点击『标注模式』，再点选页面里的元素即可添加。</div>';
      if (UI.cnt) UI.cnt.textContent = '0';
      updateBadge();
      return;
    }
    var html = '';
    for (var i = 0; i < arr.length; i++) {
      var a = arr[i];
      html += '<div class="item" data-id="' + esc(a.id) + '">' +
        '<div class="ih"><span class="chip c-' + esc(a.category) + '">' + esc(catLabel(a.category)) + '</span>' +
        '<span class="pid">' + esc(a.id) + '</span>' +
        '<span class="prio p-' + esc(a.priority || 'P1') + '">' + esc(a.priority || 'P1') + '</span></div>' +
        '<div class="tg">' + esc(a.target && (a.target.label || a.target.selector) || '') + '</div>' +
        '<div class="cm">' + esc(a.comment) + '</div>' +
        (a.suggestedChange ? '<div class="sg">建议：' + esc(a.suggestedChange) + '</div>' : '') +
        '<div class="ia"><button data-act="locate" data-id="' + esc(a.id) + '">定位</button>' +
        '<button data-act="edit" data-id="' + esc(a.id) + '">编辑</button>' +
        '<button data-act="del" data-id="' + esc(a.id) + '">删除</button></div>' +
        '</div>';
    }
    UI.list.innerHTML = html;
    if (UI.cnt) UI.cnt.textContent = String(arr.length);
    updateBadge();
  }
  function updateBadge() {
    if (UI.badge) {
      UI.badge.textContent = String(S.annotations.length);
      UI.badge.style.display = S.annotations.length ? 'flex' : 'none';
    }
    if (UI.cnt) UI.cnt.textContent = String(S.annotations.length);
  }
  function toast(msg) {
    if (!UI.toast) return;
    UI.toast.textContent = msg;
    UI.toast.classList.add('show');
    clearTimeout(UI._toastT);
    UI._toastT = setTimeout(function () { UI.toast.classList.remove('show'); }, 1600);
  }
  function togglePanel(force) {
    var open = typeof force === 'boolean' ? force : !UI.panel.classList.contains('open');
    UI.panel.classList.toggle('open', open);
    if (UI.launcher) UI.launcher.style.display = open ? 'none' : 'flex';
    if (open) { renderList(); applyMode(); }
    else { setDockShift(false); }
  }

  /* ---------------- styles ---------------- */
  var STYLE = [
    ':host{all:initial}',
    '*,*::before,*::after{box-sizing:border-box}',
    '.launcher{position:fixed;right:22px;bottom:22px;width:52px;height:52px;border-radius:14px;background:#0F1638;border:1px solid rgba(0,245,212,.55);color:#00F5D4;display:flex;align-items:center;justify-content:center;cursor:pointer;pointer-events:auto;box-shadow:0 8px 26px rgba(0,0,0,.45);transition:transform .15s,background .15s;z-index:10}',
    '.launcher:hover{transform:translateY(-2px)}',
    '.launcher.active{background:#00F5D4;color:#04071A}',
    '.badge{position:absolute;top:-6px;right:-6px;min-width:18px;height:18px;padding:0 4px;border-radius:9px;background:#FF2E97;color:#fff;font:700 11px/18px -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;text-align:center;display:none}',
    '.panel{position:fixed;right:18px;top:18px;width:380px;max-height:calc(100vh - 36px);background:#0A0E27;color:#E8ECFF;border:1px solid rgba(0,245,212,.3);border-radius:14px;display:none;flex-direction:column;pointer-events:auto;box-shadow:0 16px 50px rgba(0,0,0,.55);overflow:hidden;z-index:11;font:13px/1.55 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}',
    '.panel.open{display:flex}',
    '.panel.dock{top:18px;right:18px;bottom:18px;height:auto;max-height:none;width:380px}',
    '.panel.float{right:auto;bottom:auto;max-height:none}',
    '.panel.float .ph{cursor:move}',
    '.ph{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid rgba(0,245,212,.16);background:rgba(0,245,212,.05);flex:0 0 auto}',
    '.ph .pt{font-weight:800;font-size:14px;letter-spacing:.4px}',
    '.ph .pt b{color:#00F5D4}',
    '.ph-btns{display:flex;gap:8px;align-items:center}',
    '.editor{padding:12px 14px;flex:0 0 auto;border-bottom:1px solid rgba(0,245,212,.14)}',
    '.target{font-size:12px;color:#8E96C9;background:rgba(255,255,255,.03);border:1px dashed rgba(142,150,201,.35);border-radius:8px;padding:8px 10px;margin-bottom:8px;word-break:break-all}',
    '.target.has{color:#00F5D4;border-color:rgba(0,245,212,.4)}',
    '.crumb{display:none;flex-wrap:wrap;gap:4px;align-items:center;margin:0 0 8px}',
    '.crk{background:rgba(58,134,255,.12);color:#9FC0FF;border:1px solid rgba(58,134,255,.28);border-radius:6px;padding:1px 7px;font:11px/1.6 "JetBrains Mono",Consolas,monospace;cursor:pointer}',
    '.crk:hover{border-color:#3A86FF;color:#CFE0FF}',
    '.crk.cur{background:rgba(0,245,212,.16);color:#00F5D4;border-color:rgba(0,245,212,.45);font-weight:700}',
    '.crsep{color:#3A4370;font-size:10px}',
    'label.fl{display:block;font-size:12px;color:#8E96C9;margin:9px 0 4px}',
    'label.fl .req{color:#FF2E97}',
    'select,textarea,input{width:100%;background:#0F1638;color:#E8ECFF;border:1px solid rgba(142,150,201,.3);border-radius:8px;padding:8px 10px;font:13px/1.5 inherit;outline:none}',
    'select:focus,textarea:focus,input:focus{border-color:#00F5D4}',
    'textarea{resize:vertical;min-height:54px;max-height:120px;overflow:auto}',
    '.row{display:flex;align-items:center;gap:8px;margin-top:10px}',
    '.row .spacer{flex:1}',
    '.btn{background:#152052;color:#C9D2FF;border:1px solid rgba(142,150,201,.35);border-radius:8px;padding:7px 12px;font:600 12px/1 inherit;cursor:pointer;transition:all .15s;white-space:nowrap}',
    '.btn:hover{border-color:#00F5D4;color:#fff}',
    '.btn.ok{background:linear-gradient(135deg,#00F5D4,#B14AED);color:#04071A;border:none}',
    '.btn.mini{padding:5px 9px;font-size:11px}',
    '.btn.on{background:#00F5D4;color:#04071A;border-color:#00F5D4}',
    '.btn.x{width:28px;padding:5px 0;text-align:center}',
    '.err{color:#FF6B8A;font-size:12px;margin-top:8px;min-height:14px}',
    '.listsec{flex:1 1 auto;display:flex;flex-direction:column;min-height:0}',
    '.list-head{display:flex;align-items:center;gap:8px;padding:10px 14px 6px;font-weight:700;font-size:12.5px;color:#C9D2FF;flex:0 0 auto}',
    '.list-head span{background:rgba(0,245,212,.14);color:#00F5D4;border-radius:8px;padding:1px 8px;font-size:11px}',
    '.list{overflow-y:auto;overflow-x:hidden;flex:1 1 auto;min-height:0;padding:0 14px 12px;display:flex;flex-direction:column;gap:8px}',
    '.empty{color:#5A6094;font-size:12.5px;padding:10px 2px;line-height:1.6}',
    '.item{background:#0F1638;border:1px solid rgba(142,150,201,.18);border-radius:10px;padding:10px 11px}',
    '.ih{display:flex;align-items:center;gap:6px;margin-bottom:5px}',
    '.chip{font-size:10.5px;font-weight:700;border-radius:6px;padding:1px 7px;background:rgba(58,134,255,.16);color:#7FB0FF}',
    '.chip.c-typography{background:rgba(177,74,237,.18);color:#D49BFF}',
    '.chip.c-color{background:rgba(255,46,151,.16);color:#FF7DBE}',
    '.chip.c-layout{background:rgba(92,224,130,.16);color:#8DEBAF}',
    '.chip.c-interaction{background:rgba(255,231,76,.16);color:#FFE74C}',
    '.chip.c-function{background:rgba(255,107,53,.16);color:#FF9A6B}',
    '.pid{font:11px/1 "JetBrains Mono",Consolas,monospace;color:#5A6094}',
    '.prio{margin-left:auto;font:700 10.5px/1 "JetBrains Mono",monospace;padding:2px 6px;border-radius:5px}',
    '.prio.p-P0{background:rgba(255,46,151,.18);color:#FF7DBE}',
    '.prio.p-P1{background:rgba(255,231,76,.16);color:#FFE74C}',
    '.prio.p-P2{background:rgba(142,150,201,.16);color:#AEB6E0}',
    '.tg{font-size:11.5px;color:#8E96C9;margin-bottom:4px;word-break:break-all}',
    '.cm{font-size:12.5px;color:#E8ECFF;white-space:pre-wrap;word-break:break-word}',
    '.sg{font-size:11.5px;color:#00F5D4;margin-top:4px;word-break:break-word}',
    '.ia{display:flex;gap:8px;margin-top:8px}',
    '.ia button{background:none;border:none;color:#8E96C9;font:600 11.5px/1 inherit;cursor:pointer;padding:2px 0}',
    '.ia button:hover{color:#00F5D4}',
    '.ia button[data-act="del"]:hover{color:#FF6B8A}',
    '.foot{display:flex;gap:8px;padding:12px 14px;border-top:1px solid rgba(0,245,212,.16);background:rgba(0,0,0,.2);flex:0 0 auto}',
    '.foot .btn{flex:1;text-align:center}',
    '.hl{position:fixed;pointer-events:none;display:none;border:2px solid #00F5D4;background:rgba(0,245,212,.12);border-radius:4px;z-index:9;box-shadow:0 0 0 2px rgba(0,245,212,.25)}',
    '.resizer{position:absolute;right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize;display:none;background:linear-gradient(135deg,transparent 52%,rgba(0,245,212,.55) 52%);border-bottom-right-radius:13px}',
    '.toast{position:fixed;right:22px;bottom:86px;background:#00F5D4;color:#04071A;font:700 12px/1 inherit;padding:9px 14px;border-radius:8px;opacity:0;transform:translateY(6px);transition:all .2s;pointer-events:none;z-index:12}',
    '.toast.show{opacity:1;transform:translateY(0)}',
    '.list::-webkit-scrollbar,textarea::-webkit-scrollbar{width:8px;height:8px}',
    '.list::-webkit-scrollbar-track,textarea::-webkit-scrollbar-track{background:transparent}',
    '.list::-webkit-scrollbar-thumb,textarea::-webkit-scrollbar-thumb{background:rgba(0,245,212,.22);border-radius:8px;border:2px solid transparent;background-clip:padding-box}',
    '.list::-webkit-scrollbar-thumb:hover,textarea::-webkit-scrollbar-thumb:hover{background:rgba(0,245,212,.42);background-clip:padding-box}'
  ].join('\n');

  var MARKUP = [
    '<div class="hl" id="hl"></div>',
    '<div class="launcher" id="launcher" title="页面标注">',
    '  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>',
    '  <span class="badge" id="badge">0</span>',
    '</div>',
    '<div class="panel" id="panel">',
    '  <div class="ph"><span class="pt">页面<b>标注</b></span><div class="ph-btns">',
    '    <button class="btn mini" id="pickBtn">标注模式</button>',
    '    <button class="btn mini" id="modeBtn" title="切换 停靠 / 浮动">浮动</button>',
    '    <button class="btn mini x" id="closeBtn">×</button>',
    '  </div></div>',
    '  <div class="editor" id="editor">',
    '    <div class="target" id="targetLabel">未选择元素 · 点击『标注模式』后点选页面元素，可在层级中切换选中范围</div>',
    '    <div class="crumb" id="crumb"></div>',
    '    <label class="fl">标注类型</label>',
    '    <select id="fCat">',
    '      <option value="text">文案</option>',
    '      <option value="typography">字体排版</option>',
    '      <option value="color">颜色</option>',
    '      <option value="layout">布局间距</option>',
    '      <option value="interaction">交互逻辑</option>',
    '      <option value="function">功能逻辑</option>',
    '      <option value="other">其他</option>',
    '    </select>',
    '    <label class="fl">标注描述 <span class="req">*</span></label>',
    '    <textarea id="fComment" placeholder="例如：这个标题字号太大，改为 24px，字重 600"></textarea>',
    '    <label class="fl">建议改法（可选）</label>',
    '    <input id="fSuggest" placeholder="例如：font-size:24px; font-weight:600" />',
    '    <div class="row">',
    '      <label class="fl" style="margin:0">优先级</label>',
    '      <select id="fPrio" style="width:76px"><option>P0</option><option selected>P1</option><option>P2</option></select>',
    '      <div class="spacer"></div>',
    '      <button class="btn ok" id="saveBtn">保存标注</button>',
    '    </div>',
    '    <div class="err" id="err"></div>',
    '  </div>',
    '  <div class="listsec">',
    '    <div class="list-head">标注列表 <span id="cnt">0</span></div>',
    '    <div class="list" id="list"></div>',
    '  </div>',
    '  <div class="foot">',
    '    <button class="btn" id="exportJson">导出 JSON</button>',
    '    <button class="btn" id="exportHtml">导出带标注 HTML</button>',
    '  </div>',
    '  <div class="resizer" id="resizer" title="拖动调整大小"></div>',
    '</div>',
    '<div class="toast" id="toast"></div>'
  ].join('\n');

  function buildUI() {
    var host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('data-anno-ui', '1');
    // 关键样式带上 !important，避免被页面自身的 div/body 通配样式改写；
    // 挂到 <html> 而不是 <body>，绕开 body 上的 transform / zoom / flex 等布局影响
    host.style.cssText = 'position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;display:block!important;';
    var shadow = host.attachShadow({ mode: 'open' });
    var styleEl = document.createElement('style');
    styleEl.textContent = STYLE;
    shadow.appendChild(styleEl);
    var wrap = document.createElement('div');
    wrap.innerHTML = MARKUP;
    shadow.appendChild(wrap);
    (document.documentElement || document.body || root).appendChild(host);

    UI.host = host;
    UI.shadow = shadow;
    UI.hl = shadow.getElementById('hl');
    UI.launcher = shadow.getElementById('launcher');
    UI.badge = shadow.getElementById('badge');
    UI.panel = shadow.getElementById('panel');
    UI.pickBtn = shadow.getElementById('pickBtn');
    UI.modeBtn = shadow.getElementById('modeBtn');
    UI.closeBtn = shadow.getElementById('closeBtn');
    UI.targetLabel = shadow.getElementById('targetLabel');
    UI.crumb = shadow.getElementById('crumb');
    UI.fCat = shadow.getElementById('fCat');
    UI.fComment = shadow.getElementById('fComment');
    UI.fSuggest = shadow.getElementById('fSuggest');
    UI.fPrio = shadow.getElementById('fPrio');
    UI.saveBtn = shadow.getElementById('saveBtn');
    UI.err = shadow.getElementById('err');
    UI.list = shadow.getElementById('list');
    UI.cnt = shadow.getElementById('cnt');
    UI.toast = shadow.getElementById('toast');
    UI.resizer = shadow.getElementById('resizer');

    UI.launcher.addEventListener('click', function () { togglePanel(); });
    UI.closeBtn.addEventListener('click', function () { stopPicking(); togglePanel(false); });
    UI.pickBtn.addEventListener('click', function () { picking ? stopPicking() : startPicking(); });
    UI.modeBtn.addEventListener('click', toggleMode);
    UI.saveBtn.addEventListener('click', saveEditor);
    shadow.getElementById('exportJson').addEventListener('click', exportJson);
    shadow.getElementById('exportHtml').addEventListener('click', exportHtml);

    UI.list.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button[data-act]') : null;
      if (!b) return;
      var id = b.getAttribute('data-id');
      var act = b.getAttribute('data-act');
      var a = findById(id);
      if (!a) return;
      if (act === 'locate') { var el = resolveTarget(a.target); if (el) flash(el); else toast('未能在当前页面定位该元素'); }
      else if (act === 'edit') { openEditorForExisting(a); }
      else if (act === 'del') {
        S.annotations = S.annotations.filter(function (x) { return x.id !== id; });
        persist(); renderList();
        if (editState && editState.editingId === id) clearEditor();
        toast('已删除 ' + id);
      }
    });

    // 浮动模式：拖动
    UI.panel.addEventListener('mousedown', function (e) {
      if (panelMode !== 'float') return;
      var t = e.target;
      if (!t.closest || !t.closest('.ph') || t.closest('button')) return;
      e.preventDefault();
      var r = UI.panel.getBoundingClientRect();
      var sx = e.clientX, sy = e.clientY, sl = r.left, st = r.top;
      function mv(ev) {
        var nl = Math.max(0, Math.min(window.innerWidth - 120, sl + (ev.clientX - sx)));
        var nt = Math.max(0, Math.min(window.innerHeight - 50, st + (ev.clientY - sy)));
        UI.panel.style.left = nl + 'px'; UI.panel.style.top = nt + 'px';
      }
      function up() { document.removeEventListener('mousemove', mv, true); document.removeEventListener('mouseup', up, true); persistGeo(); }
      document.addEventListener('mousemove', mv, true);
      document.addEventListener('mouseup', up, true);
    });

    // 浮动模式：调整大小
    UI.resizer.addEventListener('mousedown', function (e) {
      if (panelMode !== 'float') return;
      e.preventDefault(); e.stopPropagation();
      var r = UI.panel.getBoundingClientRect();
      var sx = e.clientX, sy = e.clientY, sw = r.width, sh = r.height;
      function mv(ev) {
        var w = Math.max(330, sw + (ev.clientX - sx));
        var h = Math.max(360, sh + (ev.clientY - sy));
        UI.panel.style.width = w + 'px'; UI.panel.style.height = h + 'px';
      }
      function up() { document.removeEventListener('mousemove', mv, true); document.removeEventListener('mouseup', up, true); persistGeo(); }
      document.addEventListener('mousemove', mv, true);
      document.addEventListener('mouseup', up, true);
    });

    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { stopPicking(); } }, true);
  }

  /* ---------------- boot ---------------- */
  function boot() {
    if (!document.body) { document.addEventListener('DOMContentLoaded', boot); return; }
    try {
      load();
      loadPrefs();
      buildUI();
      applyMode();
      renderList();
      updateBadge();
      clearEditor();
    } catch (e) {
      // 初始化失败时安静退出，绝不打断宿主页面自身的脚本与交互
      try { console.warn('[page-annotator] 初始化失败：', e); } catch (err) {}
      return;
    }
    window.__anno = {
      version: VERSION,
      getAll: function () { return JSON.parse(JSON.stringify(S.annotations)); },
      getState: function () { return JSON.parse(JSON.stringify(S)); },
      export: exportJson,
      clear: function () { S.annotations = []; persist(); renderList(); clearEditor(); toast('已清空'); },
      open: function () { togglePanel(true); },
      close: function () { stopPicking(); togglePanel(false); },
      setMode: function (m) { panelMode = (m === 'float') ? 'float' : 'dock'; savePrefs(); applyMode(); },
      getMode: function () { return panelMode; }
    };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
