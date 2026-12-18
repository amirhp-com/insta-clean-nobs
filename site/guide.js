(function () {
  var panels = Array.prototype.slice.call(document.querySelectorAll('.gpanel'));
  var tabs = Array.prototype.slice.call(document.querySelectorAll('.tabs [role=tab]'));
  var state = {};
  var current = null;

  panels.forEach(function (p) {
    var steps = p.querySelectorAll('.stepper > li');
    var n = steps.length;
    var prog = document.createElement('div');
    prog.className = 'progress';
    prog.innerHTML = '<span class="lbl"></span><div class="bar" role="progressbar" aria-valuemin="1" aria-valuemax="' + n + '"><i></i></div>';
    p.querySelector('.stepper').before(prog);
    var pager = document.createElement('div');
    pager.className = 'pager';
    pager.innerHTML =
      '<button type="button" class="btn" data-dir="-1"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 10H4M9 5l-5 5 5 5"/></svg>Back</button>' +
      '<button type="button" class="btn primary" data-dir="1">Next<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10h12M11 5l5 5-5 5"/></svg></button>';
    p.querySelector('.stepper').after(pager);
    pager.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (b) go(p.id, state[p.id] + Number(b.dataset.dir), true);
    });
    p.addEventListener('keydown', function (e) {
      if (e.target.closest('input, textarea, select')) return;
      if (e.key === 'ArrowRight') go(p.id, state[p.id] + 1, true);
      if (e.key === 'ArrowLeft') go(p.id, state[p.id] - 1, true);
    });
    state[p.id] = 1;
  });

  function go(id, n, push) {
    var p = document.getElementById(id);
    if (!p) return;
    var count = Number(p.dataset.count);
    n = Math.max(1, Math.min(count, n || 1));
    state[id] = n;
    if (current !== id) {
      current = id;
      panels.forEach(function (x) { x.hidden = x.id !== id; });
      tabs.forEach(function (t) {
        var on = t.dataset.tab === id;
        t.setAttribute('aria-selected', on ? 'true' : 'false');
        t.tabIndex = on ? 0 : -1;
      });
    }
    p.querySelectorAll('.stepper > li').forEach(function (li, i) { li.hidden = i + 1 !== n; });
    p.querySelector('.progress .lbl').textContent = 'Step ' + n + ' of ' + count;
    var bar = p.querySelector('.progress .bar');
    bar.setAttribute('aria-valuenow', n);
    bar.setAttribute('aria-label', 'Step ' + n + ' of ' + count);
    bar.firstChild.style.width = (n / count * 100) + '%';
    var back = p.querySelector('[data-dir="-1"]'), next = p.querySelector('[data-dir="1"]');
    back.disabled = n === 1;
    back.setAttribute('aria-disabled', n === 1);
    next.disabled = n === count;
    next.setAttribute('aria-disabled', n === count);
    if (push) history.replaceState(null, '', '#' + id + '-' + n);
  }

  function fromHash() {
    var m = /^#([a-z]+)(?:-(\d+))?$/.exec(location.hash);
    if (m && document.getElementById(m[1]) && document.getElementById(m[1]).classList.contains('gpanel')) {
      go(m[1], Number(m[2] || 1), false);
      return true;
    }
    return false;
  }

  function detect() {
    var ua = navigator.userAgent || '';
    if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
    if (/Android/.test(ua)) return 'android';
    return 'desktop';
  }

  tabs.forEach(function (t, i) {
    t.addEventListener('click', function () { go(t.dataset.tab, 1, true); });
    t.addEventListener('keydown', function (e) {
      var k = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!k) return;
      var nt = tabs[(i + k + tabs.length) % tabs.length];
      nt.focus();
      go(nt.dataset.tab, 1, true);
    });
  });
  window.addEventListener('hashchange', fromHash);
  if (!fromHash()) go(detect(), 1, false);
})();
