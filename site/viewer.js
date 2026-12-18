(function () {
  var $ = function (id) { return document.getElementById(id); };
  var PAGE = 100;
  var data = null, view = [], page = 0;

  var ACTION = { remove_follower: 'Remove follower', unfollow: 'Unfollow', block: 'Block', follow: 'Follow', unblock: 'Unblock' };
  var fmt = function (t) { return t ? new Date(t).toLocaleString() : '-'; };

  function el(tag, text, cls) {
    var e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }

  function extract(text, name) {
    var json;
    if (/^\s*[{[]/.test(text)) {
      json = JSON.parse(text);
    } else {
      var doc = new DOMParser().parseFromString(text, 'text/html');
      var node = doc.getElementById('icn-data');
      if (!node) throw new Error('This file has no embedded report data (icn-data). Open a report exported by Insta Clean NoBS.');
      json = JSON.parse(node.textContent);
    }
    if (json && json.journal && !json.items) json = json.journal;
    if (!json || json.app !== 'insta-clean-nobs' || !Array.isArray(json.items)) {
      throw new Error(name + ' is not an Insta Clean NoBS report or backup.');
    }
    json.runs = Array.isArray(json.runs) ? json.runs : [];
    return json;
  }

  function showError(msg) {
    var e = $('error');
    e.textContent = msg;
    e.hidden = !msg;
    if (msg) $('out').hidden = true;
  }

  function load(file) {
    if (!file) return;
    var r = new FileReader();
    r.onerror = function () { showError('Could not read ' + file.name + '.'); };
    r.onload = function () {
      try {
        data = extract(String(r.result), file.name);
        showError('');
        render();
      } catch (err) {
        showError(err && err.message ? err.message : 'Could not parse the file.');
      }
    };
    r.readAsText(file);
  }

  function count(items, s) { return items.filter(function (i) { return i.status === s; }).length; }

  function render() {
    var items = data.items, runs = data.runs;
    $('out').hidden = false;
    $('meta').textContent = 'Exported ' + fmt(data.exportedAt) + (data.viewer ? ' for @' + data.viewer : '') + ', app version ' + data.version + '.';

    var stats = $('stats');
    stats.textContent = '';
    [['Accounts', items.length], ['Done', count(items, 'done')], ['Failed', count(items, 'failed')], ['Skipped or cancelled', count(items, 'skipped') + count(items, 'cancelled')]]
      .forEach(function (s) {
        var d = el('div', null, 'stat');
        d.appendChild(el('b', s[1].toLocaleString()));
        d.appendChild(el('span', s[0]));
        stats.appendChild(d);
      });

    var rl = $('runs'), fr = $('frun');
    rl.textContent = '';
    fr.length = 1;
    runs.forEach(function (run) {
      var d = el('div', null, 'run');
      d.appendChild(el('b', (run.isUndo ? 'Undo: ' : '') + (ACTION[run.type] || run.type) + (run.dryRun ? ' (dry run)' : '')));
      d.appendChild(el('span', run.done + ' done'));
      d.appendChild(el('span', run.failed + ' failed'));
      d.appendChild(el('span', run.skipped + ' skipped'));
      d.appendChild(el('span', run.status + (run.finishedAt ? ', finished ' + fmt(run.finishedAt) : ', created ' + fmt(run.createdAt))));
      rl.appendChild(d);
      var o = el('option', (run.isUndo ? 'Undo ' : '') + (ACTION[run.type] || run.type) + ' - ' + fmt(run.createdAt));
      o.value = run.id;
      fr.appendChild(o);
    });
    if (!runs.length) rl.appendChild(el('p', 'No runs in this file.'));

    var fs = $('fstatus');
    fs.length = 1;
    items.map(function (i) { return i.status; })
      .filter(function (v, i, a) { return a.indexOf(v) === i; }).sort()
      .forEach(function (s) { var o = el('option', s); o.value = s; fs.appendChild(o); });
    $('q').value = '';
    page = 0;
    filter();
  }

  function filter() {
    var q = $('q').value.trim().toLowerCase().replace(/^@/, '');
    var s = $('fstatus').value, r = $('frun').value;
    view = data.items
      .filter(function (i) { return (!s || i.status === s) && (!r || i.runId === r) && (!q || String(i.username).toLowerCase().indexOf(q) !== -1); })
      .sort(function (a, b) { return a.runId === b.runId ? a.seq - b.seq : 0; });
    page = Math.min(page, Math.max(0, Math.ceil(view.length / PAGE) - 1));
    draw();
  }

  function draw() {
    var body = $('rows');
    body.textContent = '';
    view.slice(page * PAGE, page * PAGE + PAGE).forEach(function (i) {
      var tr = document.createElement('tr');
      var td = el('td');
      var a = el('a', '@' + i.username);
      a.href = 'https://www.instagram.com/' + encodeURIComponent(i.username) + '/';
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      td.appendChild(a);
      tr.appendChild(td);
      tr.appendChild(el('td', ACTION[i.type] || i.type));
      var st = el('td');
      st.appendChild(el('span', i.status, 'st ' + i.status));
      tr.appendChild(st);
      tr.appendChild(el('td', fmt(i.doneAt)));
      tr.appendChild(el('td', i.verified === true ? 'verified' : i.verified === false ? 'did not stick' : '-'));
      tr.appendChild(el('td', (i.undoneBy ? 'undone. ' : '') + (i.error || ''), 'err'));
      body.appendChild(tr);
    });
    var pages = Math.max(1, Math.ceil(view.length / PAGE));
    $('pginfo').textContent = view.length.toLocaleString() + ' accounts, page ' + (page + 1) + ' of ' + pages;
    $('prev').disabled = page === 0;
    $('next').disabled = page >= pages - 1;
  }

  $('file').addEventListener('change', function (e) { load(e.target.files[0]); });
  ['dragover', 'dragenter'].forEach(function (n) { $('drop').addEventListener(n, function (e) { e.preventDefault(); $('drop').classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (n) { $('drop').addEventListener(n, function () { $('drop').classList.remove('over'); }); });
  $('drop').addEventListener('drop', function (e) { e.preventDefault(); load(e.dataTransfer.files[0]); });
  $('q').addEventListener('input', function () { page = 0; filter(); });
  $('fstatus').addEventListener('change', function () { page = 0; filter(); });
  $('frun').addEventListener('change', function () { page = 0; filter(); });
  $('prev').addEventListener('click', function () { page--; draw(); });
  $('next').addEventListener('click', function () { page++; draw(); });
})();
