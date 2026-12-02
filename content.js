/* 职教网课助手 */
(function () {
  'use strict';
  if (window.__courseHelper) return;
  window.__courseHelper = true;

  var IS_TOP = (window.top === window);
  var CFG = { rate: 2, autoNext: false, autoPpt: false, running: false };
  var VERSION = chrome.runtime.getManifest().version;
  var state = { videos: 0, pptClicks: 0, msg: '待启动' };

  function log() {
    var a = ['[助手]'].concat([].slice.call(arguments));
    console.log.apply(console, a);
  }

  /* ---------- helpers ---------- */
  function deepQueryAll(sel, root) {
    root = root || document;
    var out = [];
    (function walk(node) {
      try {
        var found = node.querySelectorAll(sel);
        for (var i = 0; i < found.length; i++) out.push(found[i]);
      } catch (e) {}
      var all = node.querySelectorAll('*');
      for (var j = 0; j < all.length; j++) {
        if (all[j].shadowRoot) walk(all[j].shadowRoot);
      }
    })(root);
    return out;
  }

  function clsOf(el) {
    if (!el) return '';
    var c = el.className;
    if (c && c.baseVal !== undefined) c = c.baseVal;
    return (c + '').slice(0, 90);
  }

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    var st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
    return true;
  }

  function textOf(el) {
    return ((el.innerText || el.textContent || '') + '').replace(/\s+/g, ' ').trim();
  }

  function isDisabledEl(el) {
    return el.matches(':disabled') || !!el.closest('[disabled], [aria-disabled="true"], .disabled, .is-disabled') ||
      Array.from(el.classList).some(function (name) { return /(?:-|_)disabled$/i.test(name); }) ||
      window.getComputedStyle(el).pointerEvents === 'none';
  }

  function clickEl(el) {
    if (!el || typeof el.click !== 'function' || !el.isConnected || !isVisible(el) || isDisabledEl(el)) return false;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    el.click();
    return true;
  }

  /* ---------- video ---------- */
  function getVideos() {
    return deepQueryAll('video').filter(function (v) { return v && v.tagName === 'VIDEO'; });
  }

  function applyRate() {
    var vs = getVideos();
    state.videos = vs.length;
    vs.forEach(function (v) {
      try {
        if (Math.abs(v.playbackRate - CFG.rate) > 0.01) v.playbackRate = CFG.rate;
        if (v.defaultPlaybackRate !== CFG.rate) v.defaultPlaybackRate = CFG.rate;
        if (v.paused && !v.ended && CFG.running) {
          var p = v.play();
          if (p && p.catch) p.catch(function () {});
        }
      } catch (e) {}
    });
  }

  var hookedVideos = new WeakSet();

  function hookVideos() {
    getVideos().forEach(function (video) {
      if (hookedVideos.has(video)) return;
      hookedVideos.add(video);
      video.addEventListener('ended', function (event) {
        if (!event.isTrusted || !video.ended || !video.isConnected || !isVisible(video)) return;
        reportCompletion('video');
      }, true);
    });
  }

  /* ---------- pager (PPT / images) ---------- */
  var PAGER_CONTROLS = 'button,a,[role="button"],[aria-label],[title],input[type="button"],span,div';
  var NEXT_PAGE = /^(下一页|下一张|下一张幻灯片|next page|next slide)$/i;
  var PREVIOUS_PAGE = /^(上一页|上一张|上一张幻灯片|previous page|previous slide)$/i;
  var ACTION = 'button,a,[role="button"],input[type="button"],[tabindex]:not([tabindex="-1"])';

  function controlLabels(el) {
    return [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('value'), textOf(el)]
      .filter(Boolean).map(function (label) { return label.trim(); });
  }

  function findPageControl(pattern, root) {
    var matches = deepQueryAll(PAGER_CONTROLS, root).filter(function (el) {
      return isVisible(el) && controlLabels(el).some(function (label) { return pattern.test(label); });
    });
    var action = matches.map(function (el) { return el.closest(ACTION); }).find(isVisible);
    return action || matches.find(function (el) {
      return typeof el.click === 'function' && !matches.some(function (child) { return child !== el && el.contains(child); });
    }) || null;
  }

  function findPagerBtn(root) {
    return findPageControl(NEXT_PAGE, root);
  }

  function bigImgs() {
    return deepQueryAll('img').filter(function (im) {
      return isVisible(im) && im.getBoundingClientRect().width > 260;
    });
  }

  var PAGE_COUNT = /^(?:第\s*)?(\d+)\s*页?\s*(?:[\/／]|of|共)\s*(?:共\s*)?(\d+)\s*页?$/i;

  function validPageCount(current, total) {
    return Number.isInteger(current) && Number.isInteger(total) && current >= 1 && current <= total ?
      { current: current, total: total } : null;
  }

  function countFromText(text) {
    var match = PAGE_COUNT.exec(text.trim());
    return match && validPageCount(Number(match[1]), Number(match[2]));
  }

  function pageCounter(root) {
    // The MOOC viewer puts the page count in a text node between two buttons.
    for (var child = root.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== Node.TEXT_NODE) continue;
      var direct = countFromText(child.textContent);
      if (direct) return direct;
    }
    var labels = root.querySelectorAll('[data-page-number][data-total-pages],span,output,div,label');
    for (var i = 0; i < labels.length; i++) {
      var el = labels[i];
      if (!isVisible(el)) continue;
      var count = validPageCount(Number(el.getAttribute('data-page-number')), Number(el.getAttribute('data-total-pages'))) ||
        countFromText(textOf(el));
      if (count) return count;
    }
    return null;
  }

  function readPager(btn) {
    var scope = btn.parentNode;
    var counter = null;
    var previous = null;
    for (var depth = 0; scope && scope !== document && depth < 3; depth++, scope = scope.parentNode) {
      counter = counter || pageCounter(scope);
      previous = previous || findPageControl(PREVIOUS_PAGE, scope);
      if ((counter && previous) || scope === document.body) break;
    }
    var pageKey = counter ? counter.current + '/' + counter.total :
      bigImgs().map(function (im) { return im.currentSrc || im.src; }).join('|');
    return {
      btn: btn,
      counter: counter,
      disabled: isDisabledEl(btn),
      previousEnabled: !!previous && !isDisabledEl(previous),
      pageKey: pageKey
    };
  }

  var ppt = null;
  var PPT_TURN_DELAY_MS = 750;
  var PPT_END_DELAY_MS = 2000;
  var PPT_ACTIVE_POLL_MS = 250;

  function schedulePptTick() {
    if (CFG.autoNext || (CFG.running && CFG.autoPpt)) pptTick();
    else ppt = null;
    setTimeout(schedulePptTick, ppt ? PPT_ACTIVE_POLL_MS : 1000);
  }

  function pptTick() {
    var moocPager = IS_MOOC && document.querySelector('.ppt_Preview .office .fileBetton .page');
    var btn = findPagerBtn(moocPager || document);
    if (!btn || getVideos().some(function (video) { return isVisible(video) && !video.ended; })) {
      ppt = null;
      return;
    }
    var pager = readPager(btn);
    var now = Date.now();
    var resource = IS_MOOC ? document.querySelector(MOOC_ROW + '.active') : null;
    if (!ppt || ppt.url !== location.href || ppt.resource !== resource) {
      ppt = { url: location.href, resource: resource, pager: null, since: now, turned: false, sawEnabled: false, done: false };
    }
    var last = ppt.pager;
    if (!last || last.pageKey !== pager.pageKey || last.disabled !== pager.disabled) {
      ppt.since = now;
      ppt.turned = false;
      if (!last || last.pageKey !== pager.pageKey || !pager.disabled) ppt.done = false;
    }
    ppt.pager = pager;
    if (!pager.disabled) ppt.sawEnabled = true;
    var atEnd = pager.counter ? pager.counter.current === pager.counter.total :
      pager.disabled && pager.previousEnabled && ppt.sawEnabled;
    if (now - ppt.since < (atEnd ? PPT_END_DELAY_MS : PPT_TURN_DELAY_MS)) return;
    if (atEnd && CFG.autoNext && !ppt.done) {
      ppt.done = true;
      reportCompletion('ppt');
    }
    if (atEnd || pager.disabled || ppt.turned || !CFG.running || !CFG.autoPpt) return;
    ppt.turned = clickEl(btn);
    if (ppt.turned) {
      state.msg = 'PPT 翻页 ' + (++state.pptClicks);
      render();
    }
  }

  /* ---------- next section ---------- */
  var NEXT_LABEL = /^(下一节(?:课)?|下一章|下一讲|下一课|下一课时|下一知识点|下一任务|下一个?(?:课件|资源|视频))$/;
  var CATALOG_SELECTOR = '[role="treeitem"],[data-resource-id],[data-lesson-id],[class*="node"],[class*="Node"]';
  var CURRENT_SELECTOR = '[aria-current]:not([aria-current="false"]),[aria-selected="true"],.active,.is-active,.current,.is-current,.selected,.is-selected,[class*="node-active"],[class*="current-node"]';
  var CATALOG_SCOPE = '[role="tree"],[role="listbox"],.el-tree,.ant-tree,.catalog,.catalog-list,.chapter-list,.course-catalog';
  var MOOC_ROW = '.draggablebox .panelList > .node';
  var IS_MOOC = location.hostname === 'ai.icve.com.cn';

  function findNextControl() {
    var matches = deepQueryAll(ACTION + ',[aria-label],[title],span,div');
    for (var i = 0; i < matches.length; i++) {
      var el = matches[i];
      if (!controlLabels(el).some(function (label) { return NEXT_LABEL.test(label); })) continue;
      var control = el.closest(ACTION) || el;
      if (typeof control.click !== 'function' || !isVisible(control) || isDisabledEl(control)) continue;
      if (control === el && !el.matches(ACTION) && Array.from(el.children).some(function (child) {
        return controlLabels(child).some(function (label) { return NEXT_LABEL.test(label); });
      })) continue;
      return control;
    }
    return null;
  }

  function isCatalogRow(el) {
    return el.matches('[role="treeitem"],[data-resource-id],[data-lesson-id]') ||
      Array.from(el.classList).some(function (name) {
        return /^(?:[\w-]*[-_])?(?:tree)?node(?:[-_](?:item|row|active|current|selected|\d+))?$/i.test(name) || /^(?:course|lesson|catalog|resource)Node(?:Item)?$/.test(name);
      });
  }

  function readCatalog() {
    if (IS_MOOC) {
      var selected = Array.from(document.querySelectorAll(MOOC_ROW + '.active')).filter(isVisible);
      if (selected.length === 1) {
        var currentMoocRow = selected[0];
        // Individual panelList containers are consecutive groups in the course directory.
        var resources = Array.from(currentMoocRow.closest('.draggablebox').querySelectorAll('.panelList > .node'));
        return { current: currentMoocRow, next: resources[resources.indexOf(currentMoocRow) + 1] || null };
      }
    }
    var rows = deepQueryAll(CATALOG_SELECTOR).filter(function (el) { return isVisible(el) && isCatalogRow(el); });
    var leaves = rows.filter(function (row) {
      return !rows.some(function (child) { return child !== row && row.contains(child); });
    });
    var active = leaves.filter(function (row) {
      return row.matches(CURRENT_SELECTOR) || row.querySelector(CURRENT_SELECTOR);
    });
    if (active.length !== 1) return { current: null, next: null };
    var current = active[0];
    var scope = current.closest(CATALOG_SCOPE) || current.parentNode;
    var next = leaves[leaves.indexOf(current) + 1];
    return { current: current, next: next && (next.closest(CATALOG_SCOPE) || next.parentNode) === scope ? next : null };
  }

  function lessonContext() {
    var catalog = readCatalog();
    var row = catalog.current;
    var identity = row && (row.getAttribute('data-resource-id') || row.getAttribute('data-lesson-id') || row.id);
    var title = row && textOf(row.querySelector('.title') || row);
    var media = deepQueryAll('iframe[src],video').filter(isVisible);
    var mediaSource = media.length === 1 && (media[0].currentSrc || media[0].src);
    return { url: location.href, row: row, identity: identity, title: title, next: catalog.next, mediaSource: mediaSource };
  }

  function lessonChanged(before, after) {
    return before.url !== after.url || (!!before.identity && !!after.identity && before.identity !== after.identity) ||
      (!!before.row && !!after.row && before.row !== after.row &&
        (before.row.isConnected || before.title !== after.title)) ||
      (!!before.mediaSource && !!after.mediaSource && before.mediaSource !== after.mediaSource);
  }

  function catalogControl(row) {
    if (!row || isDisabledEl(row) || row.matches(ACTION)) return row;
    var actions = Array.from(row.querySelectorAll(ACTION)).filter(function (action) {
      return textOf(action) && isVisible(action) && !isDisabledEl(action);
    });
    return actions.length === 1 ? actions[0] : row;
  }

  var pendingNext = null;
  var lastNavigationAt = 0;

  function reportCompletion(reason) {
    if (reason !== 'manual' && !CFG.autoNext) return;
    var now = Date.now();
    if (IS_TOP) {
      requestNext(reason, now);
    } else {
      chrome.runtime.sendMessage({ type: 'courseHelperCompletion', reason: reason, completedAt: now }).catch(function () {});
    }
  }

  function requestNext(reason, completedAt) {
    if (reason !== 'manual' && (reason !== 'video' && reason !== 'ppt' || !CFG.autoNext)) return;
    var now = Date.now();
    if (!Number.isFinite(completedAt) || completedAt <= lastNavigationAt || now - completedAt > 4000 || pendingNext) return;
    pendingNext = { before: lessonContext(), startedAt: now, reason: reason, clickedAt: 0 };
    state.msg = reason === 'video' ? '视频已播完，正在查找下一项' :
      reason === 'ppt' ? '已到 PPT 末页，正在查找下一项' : '正在查找下一项';
    render();
    setTimeout(advanceLesson, reason === 'manual' ? 0 : 1500);
  }

  function finishNext(message) {
    pendingNext = null;
    state.msg = message;
    render();
  }

  function advanceLesson() {
    var request = pendingNext;
    var now = Date.now();
    var context = lessonContext();
    if (lessonChanged(request.before, context)) {
      lastNavigationAt = request.clickedAt || now;
      ppt = null;
      finishNext('已切换到下一项');
      return;
    }
    if (request.clickedAt) {
      if (now - request.clickedAt >= 6000) {
        finishNext('已点击下一项，页面未确认切换');
        return;
      }
    } else {
      if (request.reason !== 'manual' && !CFG.autoNext) {
        finishNext('自动下一节已关闭');
        return;
      }
      if (clickEl(findNextControl() || catalogControl(context.next))) {
        request.clickedAt = now;
        state.msg = '等待页面切换';
        render();
      } else if (now - request.startedAt >= 7000) {
        finishNext('未找到可用的下一项，请在课程目录中选择');
        return;
      }
    }
    setTimeout(advanceLesson, 300);
  }

  /* ---------- structure dump ---------- */
  function dumpStructure(silent) {
    var pager = findPagerBtn();
    var info = {
      url: location.href,
      title: document.title,
      hasPushState: !!(window.history && window.history.pushState),
      videos: getVideos().map(function (v) {
        return { src: (v.currentSrc || v.src || '').slice(0, 120), dur: Math.round(v.duration || 0), paused: v.paused };
      }),
      iframes: deepQueryAll('iframe').map(function (f) { return (f.src || '').slice(0, 120); }),
      bigImages: bigImgs().length,
      pager: pager ? { text: textOf(pager), cls: clsOf(pager), disabled: isDisabledEl(pager) } : null,
      buttons: deepQueryAll('button').filter(isVisible).slice(0, 60).map(function (b) {
        return { text: textOf(b).slice(0, 24), cls: clsOf(b), disabled: isDisabledEl(b) };
      }),
      links: deepQueryAll('a').filter(isVisible).slice(0, 50).map(function (a) {
        return { text: textOf(a).slice(0, 24), href: (a.getAttribute('href') || '').slice(0, 130), cls: clsOf(a) };
      }),
      listItems: deepQueryAll('li').filter(isVisible).slice(0, 70).map(function (li) {
        return { text: textOf(li).slice(0, 40), cls: clsOf(li) };
      }),
      actives: deepQueryAll('[class*="active"],[class*="current"]').filter(isVisible).slice(0, 15).map(function (e) {
        return { text: textOf(e).slice(0, 30), cls: clsOf(e) };
      }),
      leftSide: (function () {
        var out = [], seen = {};
        var nodes = deepQueryAll('a,li,div,span');
        for (var i = 0; i < nodes.length; i++) {
          var el = nodes[i];
          if (!isVisible(el)) continue;
          var r = el.getBoundingClientRect();
          if (r.left > 470 || r.width < 40 || r.width > 470 || r.height < 14 || r.height > 70) continue;
          var t = textOf(el);
          if (!t || t.length < 2 || t.length > 40) continue;
          var key = t + '|' + Math.round(r.top);
          if (seen[key]) continue;
          seen[key] = 1;
          out.push({ text: t, tag: el.tagName, cls: clsOf(el), x: Math.round(r.left), y: Math.round(r.top) });
          if (out.length >= 120) break;
        }
        return out;
      })()
    };
    var txt = JSON.stringify(info, null, 2);
    var blob = new Blob([txt], { type: 'application/json;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'icve-structure-v12-' + Date.now() + '.json';
    a.click();
    if (IS_TOP && !silent) {
      state.msg = '结构已导出';
      if (panel && panel.out) {
        panel.out.style.display = 'block';
        panel.out.value = txt;
      }
      render();
    }
  }

  /* ---------- panel ---------- */
  var panel = null;

  function buildPanel() {
    if (panel) return;
    var box = document.createElement('div');
    box.id = '__course_helper_panel';
    box.style.cssText = [
      'position:fixed', 'top:12px', 'right:12px', 'z-index:2147483647',
      'width:250px', 'background:#14161a', 'color:#e8eaed', 'border:1px solid #2f333a',
      'border-radius:10px', 'box-shadow:0 8px 28px rgba(0,0,0,.55)',
      'font:13px/1.5 "Microsoft YaHei",system-ui,sans-serif', 'padding:10px 12px',
      'user-select:none'
    ].join(';');

    var head = document.createElement('div');
    head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;cursor:move';
    head.innerHTML = '<b style="font-size:13px">网课助手 v' + VERSION + '</b>';
    var foldBtn = document.createElement('span');
    foldBtn.textContent = '—';
    foldBtn.style.cssText = 'cursor:pointer;opacity:.6;padding:0 4px';
    head.appendChild(foldBtn);

    var body = document.createElement('div');
    var status = document.createElement('div');
    status.style.cssText = 'font-size:12px;color:#8b93a1;margin-bottom:8px;min-height:18px';

    var rateRow = document.createElement('div');
    rateRow.style.cssText = 'display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;margin-bottom:6px';
    [1, 1.5, 2, 3, 4, 8, 12, 16].forEach(function (r) {
      var b = document.createElement('button');
      b.textContent = r + 'x';
      b.dataset.rate = r;
      b.style.cssText = 'padding:4px 0;border-radius:6px;border:1px solid #2f333a;background:#1e2127;color:#e8eaed;cursor:pointer;font-size:12px';
      b.onclick = function () { CFG.rate = r; state.msg = '倍速 ' + r + 'x'; applyRate(); saveCfg(); render(); };
      rateRow.appendChild(b);
    });

    function toggleBtn(key) {
      var b = document.createElement('button');
      b.style.cssText = 'width:100%;padding:5px 0;margin-bottom:5px;border-radius:6px;border:1px solid #2f333a;background:#1e2127;color:#e8eaed;cursor:pointer;font-size:12px';
      b.onclick = function () {
        CFG[key] = !CFG[key];
        if (key === 'running' && CFG.running) applyRate();
        saveCfg(); render();
      };
      return b;
    }

    var runBtn = toggleBtn('running');
    var nextBtn = toggleBtn('autoNext');
    var pptBtn = toggleBtn('autoPpt');

    var dBtn = document.createElement('button');
    dBtn.textContent = '导出结构';
    dBtn.style.cssText = 'width:100%;margin-top:4px;padding:5px 0;border-radius:6px;border:1px solid #2f333a;background:#1e2127;color:#e8eaed;cursor:pointer;font-size:12px';
    dBtn.onclick = function () { dumpStructure(); };

    var out = document.createElement('textarea');
    out.style.cssText = 'display:none;width:100%;height:120px;margin-top:6px;background:#0d0f12;color:#c9d1d9;border:1px solid #2f333a;border-radius:6px;font-size:11px;padding:6px;resize:vertical';
    out.readOnly = true;

    body.appendChild(status);
    body.appendChild(rateRow);
    body.appendChild(runBtn);
    body.appendChild(nextBtn);
    body.appendChild(pptBtn);
    body.appendChild(dBtn);
    body.appendChild(out);

    box.appendChild(head);
    box.appendChild(body);
    document.documentElement.appendChild(box);

    var dragging = false, ox = 0, oy = 0;
    head.addEventListener('mousedown', function (e) {
      if (e.target === foldBtn) return;
      dragging = true;
      ox = e.clientX - box.offsetLeft;
      oy = e.clientY - box.offsetTop;
      e.preventDefault();
    });
    document.addEventListener('mousemove', function (e) {
      if (!dragging) return;
      box.style.left = (e.clientX - ox) + 'px';
      box.style.top = (e.clientY - oy) + 'px';
      box.style.right = 'auto';
    });
    document.addEventListener('mouseup', function () { dragging = false; });

    var folded = false;
    foldBtn.onclick = function () {
      folded = !folded;
      body.style.display = folded ? 'none' : 'block';
      foldBtn.textContent = folded ? '+' : '—';
    };

    panel = { box: box, status: status, out: out, rateRow: rateRow, runBtn: runBtn, nextBtn: nextBtn, pptBtn: pptBtn };
    render();
  }

  function render() {
    if (!panel) return;
    panel.status.textContent = state.msg + (state.videos ? ' · 视频x' + state.videos : '') + ' · ' + CFG.rate + 'x';
    [].forEach.call(panel.rateRow.children, function (b) {
      var on = parseFloat(b.dataset.rate) === CFG.rate;
      b.style.background = on ? '#2d6cdf' : '#1e2127';
      b.style.borderColor = on ? '#2d6cdf' : '#2f333a';
    });
    function paint(btn, on, label) {
      btn.textContent = label + '：' + (on ? '开' : '关');
      btn.style.background = on ? '#1f3a5f' : '#1e2127';
      btn.style.borderColor = on ? '#2d6cdf' : '#2f333a';
    }
    paint(panel.runBtn, CFG.running, '运行中');
    paint(panel.nextBtn, CFG.autoNext, '自动下一节');
    paint(panel.pptBtn, CFG.autoPpt, 'PPT 自动翻页');
  }

  function saveCfg() {
    try { chrome.storage.local.set({ courseHelperCfg: { rate: CFG.rate, autoNext: CFG.autoNext, autoPpt: CFG.autoPpt, running: CFG.running } }); } catch (e) {}
  }

  function loadCfg(cb) {
    try {
      chrome.storage.local.get('courseHelperCfg', function (d) {
        if (d && d.courseHelperCfg) Object.assign(CFG, d.courseHelperCfg);
        cb();
      });
    } catch (e) { cb(); }
  }

  /* ---------- loop ---------- */
  function tick() {
    hookVideos();
    applyRate();
    if (IS_TOP) render();
  }

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local' || !changes.courseHelperCfg) return;
    var config = changes.courseHelperCfg.newValue || {};
    Object.assign(CFG, { rate: 2, autoNext: false, autoPpt: false, running: false }, config);
    render();
  });

  if (IS_TOP) {
    chrome.runtime.onMessage.addListener(function (message, sender) {
      if (sender.id !== chrome.runtime.id || !message || message.type !== 'courseHelperFrameCompletion') return;
      requestNext(message.reason, message.completedAt);
    });
  }

  loadCfg(function () {
    if (IS_TOP) {
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildPanel);
      else buildPanel();
    }
    setInterval(tick, 1000);
    setTimeout(tick, 300);
    setTimeout(schedulePptTick, 300);
  });

  document.addEventListener('keydown', function (e) {
    if (!e.altKey) return;
    if (e.repeat) return;
    if (e.key === '2') { CFG.rate = 2; applyRate(); saveCfg(); render(); }
    if (e.key === 'n' || e.key === 'N') { reportCompletion('manual'); }
    if (e.key === 'k' || e.key === 'K') { CFG.running = !CFG.running; saveCfg(); render(); }
  });

  log('injected v' + VERSION, 'top=', IS_TOP);
})();
