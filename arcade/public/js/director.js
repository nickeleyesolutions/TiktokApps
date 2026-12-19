// /director page: live status, TikTok connection, record/replay, and the
// shared control panel. Open it on your phone while the stage runs in OBS.
import { buildPanel } from './panel.js';
import { DEFAULT_WEIGHTS } from './shared/defaults.js';
import { deepMerge, clone } from './shared/objpath.js';
import { SHOWS, SHOW_IDS, showLinks, switchConfirmText } from './shared/shows.js';

const $ = (id) => document.getElementById(id);
const key = new URLSearchParams(location.search).get('key') || '';
const socket = window.io({ query: { role: 'director', key } });
let weights = clone(DEFAULT_WEIGHTS);

const api = {
  weights: () => weights,
  patch: (path, value) => socket.emit('weights:patch', { path, value }),
  mock: (m) => socket.emit('mock', m),
  cmd: (c) => socket.emit('cmd', c),
  chaos: (lvl) => socket.emit('chaos', lvl),
  assets: () => fetch('/api/assets').then((r) => r.json()).catch(() => []),
  resetWeights: () => socket.emit('weights:reset'),
};
const panel = buildPanel($('panel'), api);

socket.on('connect', () => {
  $('conn').textContent = 'connected';
  $('conn').className = 'pill ok';
});
let denied = false;
socket.on('disconnect', () => {
  if (denied) return; // keep the "wrong key" message
  $('conn').textContent = 'offline';
  $('conn').className = 'pill bad';
});
socket.on('denied', () => {
  denied = true;
  socket.io.opts.reconnection = false;
  $('conn').textContent = 'wrong or missing key: open /director?key=YOURKEY';
  $('conn').className = 'pill bad';
});
socket.on('weights', (w) => {
  weights = deepMerge(clone(DEFAULT_WEIGHTS), w);
  panel.refresh(weights);
  $('gPortrait').value = weights.gate.portrait || '';
  $('cPortrait').value = (weights.gateClassic && weights.gateClassic.portrait) || '';
  $('gTrack').value = (weights.audio && weights.audio.soundtrack) || '';
});

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function teamHtml(t, color) {
  const pct = Math.max(0, Math.min(100, (t.hp / t.max) * 100));
  const flags = [t.staggered ? 'STAGGER' : '', t.limitReady ? 'LIMIT' : '', t.gate ? `GATE ${t.gate}s (tier ${t.gateTier})` : ''].filter(Boolean).join(' ');
  return `<b style="color:${color}">${esc(t.name)}</b> ${t.wins ? '&#9733;' + t.wins : ''}
    <div class="bar"><i style="width:${pct}%;background:${color}"></i></div>
    HP ${t.hp.toLocaleString()} &middot; units ${t.units}${t.reserve ? '+' + t.reserve : ''} (npc ${t.npc})<br>
    stg ${t.stagger} &middot; lmt ${t.limit} &middot; mana ${t.mana}<br>
    H${t.stacks.haste} B${t.stacks.bravery} G${t.stacks.barrage} ${flags ? '<span style="color:#ffd34a">' + flags + '</span>' : ''}`;
}

socket.on('status', (s) => {
  $('tA').innerHTML = teamHtml(s.A, '#3ae4ff');
  $('tB').innerHTML = teamHtml(s.B, '#ff3d5e');
  $('meta').textContent = `D${s.dimension || 1} (${s.energy || 0} energy)${s.rift && s.rift.phase ? ' | rift ' + s.rift.type + ' ' + s.rift.phase + ' ' + s.rift.A + '/' + s.rift.B + ' of ' + s.rift.goal : s.rift ? ' | next rift ' + s.rift.next + 's' : ''} | round ${s.round} ${s.phase}${s.cine ? ' [' + s.cine + ']' : ''} | ${s.fps} fps @ ${s.res} | post ${s.post ? 'on' : 'off'} | sound ${s.audio ? 'on' : 'off (click the stage once)'} | seekers ${s.proj} | particles ${s.parts}${s.perf ? ' | cpu ' + s.perf.total + ' ms (battle ' + s.perf.world + ', hud ' + s.perf.hud + ')' : ''}${s.quality ? ' | auto-quality ' + s.quality : ''}${s.happyHour ? ' | happy hour ' + s.happyHour + 's' : ''}${s.boss ? ' | boss ' + s.boss.hp : ''}${s.crowd && s.crowd.poll ? ' | vote ' + s.crowd.poll.t + 's ' + s.crowd.poll.opts.map((o) => o[0] + ' ' + o[1]).join(', ') : ''}${s.crowd ? ' | goals ' + s.crowd.goals.map((g) => g[0] + ' ' + g[1] + '/' + g[2]).join(', ') : ''}`;
});

// ---------------------------------------------------------- show switcher
let bcastStatus = 'off';
let pickedShow = null;
const showBtns = {};
for (const id of SHOW_IDS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = SHOWS[id].label;
  b.onclick = () => {
    if (id === pickedShow) return;
    if (!socket.connected) {
      $('showMeta').textContent = 'Not connected, try again';
      return;
    }
    const q = switchConfirmText(bcastStatus, id);
    if (q && !confirm(q)) return;
    socket.emit('show:set', { show: id });
  };
  $('showBtns').appendChild(b);
  showBtns[id] = b;
}
socket.on('show', (m) => {
  pickedShow = m && SHOWS[m.show] ? m.show : null;
  for (const id of SHOW_IDS) showBtns[id].classList.toggle('on', id === pickedShow);
  $('showMeta').textContent = pickedShow ? `On the stream: ${SHOWS[pickedShow].label}` : 'show unknown';
});
function copyLink(url, btn, field) {
  const done = () => {
    btn.textContent = 'Copied';
    setTimeout(() => (btn.textContent = 'Copy'), 2000);
  };
  const fallback = () => {
    field.select();
    try {
      if (document.execCommand('copy')) return done();
    } catch {}
    btn.textContent = 'Select and copy';
    setTimeout(() => (btn.textContent = 'Copy'), 2000);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, fallback);
  else fallback();
}
for (const l of showLinks(location.origin)) {
  const row = document.createElement('div');
  row.className = 'linkrow';
  const lbl = document.createElement('span');
  lbl.className = 'lbl';
  lbl.textContent = l.label;
  const url = document.createElement('span');
  url.className = 'url';
  url.textContent = l.url;
  const field = document.createElement('input');
  field.type = 'text';
  field.readOnly = true;
  field.value = l.url;
  field.setAttribute('aria-hidden', 'true');
  field.tabIndex = -1;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Copy';
  btn.onclick = () => copyLink(l.url, btn, field);
  row.append(lbl, url, field, btn);
  $('showLinks').appendChild(row);
}

// ---------------------------------------------------------- ascension time (/gate)
let lastGate = null;
let lastGateAt = 0;
const clock = (t) => `${Math.floor((Number(t) || 0) / 60)}:${String((Number(t) || 0) % 60).padStart(2, '0')}`;
function renderGate() {
  const g = lastGate;
  if (!g) return;
  const lit = Array.isArray(g.lit) ? g.lit : [];
  const col = (k) => lit.map((l) => l[k]).join('/');
  const last = g.last;
  const helpers = last && Array.isArray(last.helpers) && last.helpers.length ? ` (${last.helpers.join(', ')})` : '';
  const parts = [
    `round ${g.round}`,
    `${g.phase} ${clock(g.t)}`,
    `lit ${col('gate') || '-'}`,
    `charge ${col('charge') || '-'}`,
    `fighters ${col('fighters') || '-'}`,
    `leader ${g.leader || '-'}`,
    last ? `last: gate ${last.gate} \u2192 ${String(last.dest || '').toUpperCase()}${helpers}` : 'last: none yet',
    `${g.fps} fps @ ${g.res}${g.perf ? ' cpu ' + g.perf.total + ' ms' : ''}`,
    `seen ${Math.round((Date.now() - lastGateAt) / 1000)}s ago`,
  ];
  if (g.sync) parts.push(`SYNC ${g.sync}`);
  if (g.audio === false) parts.push('sound off (click the stage once)');
  $('gateMeta').textContent = parts.join(' \u00b7 ');
}
socket.on('gate', (g) => {
  lastGate = g;
  lastGateAt = Date.now();
  renderGate();
});
setInterval(renderGate, 1000);
// up to 3 gate numbers 1-13, deduped (the same rule as the owner command !light)
function parseGates(text) {
  const out = [];
  for (const a of String(text).split(/[\s,]+/)) {
    const n = Number(a);
    if (Number.isInteger(n) && n >= 1 && n <= 13 && !out.includes(n)) out.push(n);
    if (out.length === 3) break;
  }
  return out;
}
$('gPick').onclick = () => {
  const first = lastGate && Array.isArray(lastGate.lit) && lastGate.lit[0];
  api.mock({ kind: 'chat', text: String((first && first.gate) || 7) });
};
$('gLikes').onclick = () => api.mock({ kind: 'likes', n: 500 });
$('gShare').onclick = () => api.mock({ kind: 'share' });
$('gRose').onclick = () => api.mock({ kind: 'gift', gift: 'rose', n: 1 });
$('gGalaxy').onclick = () => api.mock({ kind: 'gift', gift: 'galaxy', n: 1 });
$('gLion').onclick = () => api.mock({ kind: 'gift', gift: 'lion', n: 1 });
$('gRound').onclick = () => api.cmd({ type: 'gate:round' });
$('gEnd').onclick = () => api.cmd({ type: 'gate:end' });
$('gSkip').onclick = () => api.cmd({ type: 'gate:skip' });
$('gClear').onclick = () => confirm('Remove everyone from all crews?') && api.cmd({ type: 'gate:clear' });
$('gLightBtn').onclick = () => {
  const gates = parseGates($('gLight').value);
  if (gates.length) api.cmd({ type: 'gate:light', gates });
};
$('gTimeBtn').onclick = () => {
  const t = $('gTime').value.trim().toUpperCase().slice(0, 32);
  if (!t) return;
  api.patch('gate.timeMessage', t);
  api.cmd({ type: 'gate:time', text: t });
};
$('gTitleBtn').onclick = () => {
  const t = $('gTitle').value.trim().toUpperCase().slice(0, 22);
  if (t) api.patch('gate.title', t);
};
function isAudioFile(f) {
  return /\.(mp3|m4a|aac|ogg|oga|wav)$/i.test(f);
}
function loadGatePortraits() {
  api.assets().then((list) => {
    const tr = $('gTrack');
    while (tr.options.length > 1) tr.remove(1);
    for (const f of list.filter(isAudioFile)) {
      const o = document.createElement('option');
      o.value = f;
      o.textContent = `Soundtrack: ${f}`;
      tr.appendChild(o);
    }
    tr.value = (weights.audio && weights.audio.soundtrack) || '';
    const sel = $('gPortrait');
    while (sel.options.length > 1) sel.remove(1);
    for (const f of list.filter((x) => /\.(png|jpe?g|webp|gif)$/i.test(x))) {
      const o = document.createElement('option');
      o.value = f;
      o.textContent = `Guardian hologram: ${f}`;
      sel.appendChild(o);
    }
    sel.value = (weights.gate && weights.gate.portrait) || '';
    const cs = $('cPortrait');
    while (cs.options.length > 1) cs.remove(1);
    for (const f of list.filter((x) => /\.(png|jpe?g|webp|gif)$/i.test(x))) {
      const o = document.createElement('option');
      o.value = f;
      o.textContent = `Guardian hologram: ${f}`;
      cs.appendChild(o);
    }
    cs.value = (weights.gateClassic && weights.gateClassic.portrait) || '';
  });
}
$('gPortrait').onchange = () => api.patch('gate.portrait', $('gPortrait').value);
$('gTrack').onchange = () => api.patch('audio.soundtrack', $('gTrack').value);
loadGatePortraits();

// ---------------------------------------------------------- ascension classic (/gate-classic)
socket.on('classic', (g) => {
  const phase = g.phase === 'boarding' ? `gate ${g.gate} ${g.dest} departs in ${g.t}s` : `${g.phase} gate ${g.gate} ${g.dest}`;
  $('classicMeta').textContent = `${phase} | line ${g.line} | portal ${g.strength}% ${g.tier} (${g.capacity} seats) | crossed ${g.traveled}${g.sync ? ' | SYNC ' + g.sync : ''}${g.charter ? ' | charter gate ' + g.charter : ''} | ${g.fps} fps @ ${g.res}${g.perf ? ' | cpu ' + g.perf.total + ' ms' : ''} | sound ${g.audio ? 'on' : 'off (click the stage once)'}${g.front && g.front.length ? ' | next: ' + g.front.slice(0, 3).join(', ') : ''}`;
});
$('cPick').onclick = () => api.mock({ kind: 'chat', text: '7' });
$('cRose').onclick = () => api.mock({ kind: 'gift', gift: 'rose', n: 1 });
$('cGalaxy').onclick = () => api.mock({ kind: 'gift', gift: 'galaxy', n: 1 });
$('cLion').onclick = () => api.mock({ kind: 'gift', gift: 'lion', n: 1 });
$('cLikes').onclick = () => api.mock({ kind: 'likes', n: 500 });
$('cDepart').onclick = () => api.cmd({ type: 'classic:depart' });
$('cClear').onclick = () => confirm('Remove everyone from the boarding line?') && api.cmd({ type: 'classic:clear' });
$('cTimeBtn').onclick = () => {
  const t = $('cTime').value.trim().toUpperCase().slice(0, 32);
  if (!t) return;
  api.patch('gateClassic.timeMessage', t);
  api.cmd({ type: 'classic:time', text: t });
};
$('cTitleBtn').onclick = () => {
  const t = $('cTitle').value.trim().toUpperCase().slice(0, 22);
  if (t) api.patch('gateClassic.title', t);
};
$('cPortrait').onchange = () => api.patch('gateClassic.portrait', $('cPortrait').value);

socket.on('bridge', (b) => {
  const extra = b.error ? ` | ${b.error}` : '';
  $('bridge').textContent = `${b.status}${b.username ? ' @' + b.username : ''}${b.roomId ? ' room ' + b.roomId : ''}${b.retryInMs ? ' | retry in ' + Math.round(b.retryInMs / 1000) + 's' : ''}${extra}`;
  if (b.username && !$('user').value) $('user').value = b.username;
});
$('connect').onclick = () => socket.emit('bridge:connect', $('user').value);

socket.on('broadcast', (b) => {
  bcastStatus = b.status;
  $('bcast').style.display = b.available ? 'block' : 'none';
  if (!b.available) return;
  const since = b.since && b.status !== 'off' ? ` | ${Math.round((Date.now() - b.since) / 60000)} min` : '';
  $('bStatus').textContent = `${b.status}${b.res ? ' ' + b.res : ''}${b.fps ? ' | ' + b.fps + ' fps' : ''}${b.bitrate ? ' | ' + b.bitrate : ''}${b.speed ? ' | speed ' + b.speed : ''}${since}${b.error ? ' | ' + b.error : ''}`;
  $('bStatus').style.color = b.status === 'live' ? '#7dff9a' : b.status === 'off' ? '' : '#ffd34a';
});
$('bStart').onclick = () => {
  socket.emit('broadcast:start', { url: $('bUrl').value, key: $('bKey').value, res: $('bRes').value });
  $('bKey').value = '';
};
$('bStop').onclick = () => confirm('Stop the stream?') && socket.emit('broadcast:stop');
$('disconnect').onclick = () => socket.emit('bridge:disconnect');

socket.on('recordings', (r) => {
  const sel = $('recList');
  const cur = sel.value;
  sel.innerHTML = r.list.length ? r.list.map((f) => `<option value="${esc(f.name)}">${esc(f.name)} (${Math.round(f.size / 1024)} KB)</option>`).join('') : '<option value="">no recordings yet</option>';
  if (cur) sel.value = cur;
  $('recMeta').textContent = `${r.recording ? 'RECORDING to ' + r.file : 'not recording'}${r.replaying ? ' | replaying' : ''}`;
});
$('recStart').onclick = () => socket.emit('record:start');
$('recStop').onclick = () => socket.emit('record:stop');
$('replay').onclick = () => socket.emit('replay:play', { name: $('recList').value, speed: Number($('recSpeed').value) });
$('replayStop').onclick = () => socket.emit('replay:stop');

const feed = $('feed');
socket.on('feed', (f) => {
  if (f.quiet) return;
  const d = document.createElement('div');
  d.textContent = `[${f.source}] ${f.text}`;
  if (f.big) d.className = 'big';
  feed.prepend(d);
  while (feed.childNodes.length > 120) feed.lastChild.remove();
});

socket.on('code:changed', (file) => {
  $('codeMsg').textContent = `Code changed: ${file}`;
  $('code').classList.add('show');
});
$('codeBtn').onclick = () => {
  socket.emit('cmd', { type: 'hotReload' });
  $('code').classList.remove('show');
};

async function uploadFile(f, meta) {
  if (!f) {
    meta.textContent = 'Choose a file first.';
    return null;
  }
  meta.textContent = `Uploading ${f.name} (${Math.round(f.size / 1024 / 1024 * 10) / 10} MB)...`;
  try {
    const r = await fetch(`/api/upload?key=${encodeURIComponent(key)}&name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || r.status);
    panel.loadAssets();
    loadGatePortraits();
    return d.name;
  } catch (e) {
    meta.textContent = `Upload failed: ${e.message}`;
    return null;
  }
}
$('upBtn').onclick = async () => {
  const name = await uploadFile($('upFile').files[0], $('upMeta'));
  if (name) $('upMeta').textContent = `Uploaded ${name}. Pick it under Look > Soundtrack (or Backdrop), or as the Ascension Time guardian hologram.`;
};
// Ascension Time card: upload and use in one step
$('gUpBtn').onclick = async () => {
  const name = await uploadFile($('gUpFile').files[0], $('gUpMeta'));
  if (!name) return;
  if (isAudioFile(name)) {
    api.patch('audio.soundtrack', name);
    $('gUpMeta').textContent = `Uploaded ${name}. Now playing as the soundtrack.`;
  } else {
    api.patch('gate.portrait', name);
    $('gUpMeta').textContent = `Uploaded ${name}. Now showing as the guardian hologram.`;
  }
};
// Ascension Classic card: upload and use in one step
$('cUpBtn').onclick = async () => {
  const name = await uploadFile($('cUpFile').files[0], $('cUpMeta'));
  if (!name) return;
  if (isAudioFile(name)) {
    api.patch('audio.soundtrack', name);
    $('cUpMeta').textContent = `Uploaded ${name}. Now playing as the soundtrack.`;
  } else {
    api.patch('gateClassic.portrait', name);
    $('cUpMeta').textContent = `Uploaded ${name}. Now showing as the guardian hologram.`;
  }
};

socket.on('chatbot', (c) => {
  if (c.suggestion) $('botMsg').textContent = c.suggestion;
  const bot = c.configured ? `chat bot: ${c.status}${c.sent ? ' | posted ' + c.sent : ''}${c.error ? ' | ' + c.error : ''}` : 'chat bot: not set up on the server (copy and paste works without it)';
  $('botStatus').textContent = bot;
});
$('botCopy').onclick = async () => {
  const t = $('botMsg').textContent;
  try {
    await navigator.clipboard.writeText(t);
    $('botCopy').textContent = 'Copied';
  } catch {
    const r = document.createRange();
    r.selectNodeContents($('botMsg'));
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    $('botCopy').textContent = 'Selected: copy it';
  }
  setTimeout(() => ($('botCopy').textContent = 'Copy message'), 1500);
};
$('botNext').onclick = () => socket.emit('chatbot:next');
