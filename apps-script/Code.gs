/**
 * 수업일지 자동 정돈 웹앱 — Apps Script 백엔드 (v1.1.0)
 *
 * ── 시작하기
 *  1) 이 수업일지 스프레드시트에서 [확장 프로그램 → Apps Script]
 *  2) 새 프로젝트를 만들고, 프로젝트 이름을 먼저 "class-log" 로 정한다
 *  3) 이 파일 전체를 붙여넣고 저장한다 (시트 ID·주소는 여기 적지 않는다 — 열려 있는 이 시트를 그대로 쓴다)
 *  4) [배포 → 새 배포 → 유형 "웹 앱"]
 *       · 다음 사용자로 실행: 나
 *       · 액세스 권한: 모든 사용자
 *  5) 나온 /exec 주소를 웹앱 설정(⚙)에 붙여넣거나, 앱 주소 뒤에 #s=<주소> 로 연다
 *  6) (선택) 편집 즉시 반영을 더 확실히 하려면 함수 목록에서 installEditTrigger 를 한 번 실행한다
 *
 * ── 엔드포인트 (GET)
 *  ?action=ping                아주 가벼운 수정 버전 확인 + 열려 있는 시트 주소 동적 반환 (10초 실시간 체크용)
 *  ?action=tabs                주간 탭 목록(최신순) + 비주간 탭 이름
 *  ?action=week&tab=YY.M(N주)  탭 하나만 읽어 반환 (tab 생략 시 오늘 주간 또는 가장 최신 주간)
 *  ?action=bundle&limit=12|all 검색용 주간 탭 묶음 + 놀이수집 탭
 *  ?action=special&tab=놀이수집 비주간 탭 원본 값
 *  모든 응답은 callback=함수명 을 붙이면 JSONP 로 돌려준다.
 *
 * ── 빠르게 반영되는 원리
 *  · 시트를 수정하면 onEdit(간단 트리거) 또는 ping 이 Drive 수정시각을 보고 rev 를 갱신한다.
 *  · 모든 캐시 키에 rev 가 들어가므로 rev 가 바뀌면 옛 캐시는 즉시 무시되고 새로 읽는다.
 *  · week 는 탭 1개(A1:M25)만 읽는다. bundle 은 탭별 캐시(CacheService, 600초)를 재사용한다.
 */

var CFG = {
  VERSION: '1.1.0',
  CACHE_TTL: 600,
  WEEK_RANGE: 'A1:M25',
  PLAY_TAB: '놀이수집',
  SPECIAL_RANGE: 'A1:M200',
  MAX_BUNDLE: 200
};

/* ---------- 기본 ---------- */

function ss_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('이 스크립트는 수업일지 스프레드시트에 연결(확장 프로그램 → Apps Script)되어 있어야 합니다.');
  return ss;
}

function cache_() {
  return CacheService.getScriptCache();
}

function driveTs_() {
  return DriveApp.getFileById(ss_().getId()).getLastUpdated().getTime();
}

/** 열려 있는 시트의 원본 주소를 실행 시점에 동적으로 반환한다 (시트 주소를 코드에 적지 않는다) */
function sheetUrl_() {
  try {
    var url = ss_().getUrl();
    return url ? String(url) : '';
  } catch (err) {
    return '';
  }
}

/** 현재 수정 버전. onEdit 이나 Drive 수정시각이 바뀌면 새 값이 된다. */
function currentRev_() {
  var props = PropertiesService.getScriptProperties();
  var rev = props.getProperty('rev') || '';
  try {
    var ts = driveTs_();
    var known = Number(props.getProperty('driveTs') || 0);
    if (!known) {
      props.setProperty('driveTs', String(ts));
    } else if (ts > known) {
      props.setProperty('driveTs', String(ts));
      rev = String(ts);
      props.setProperty('rev', rev);
    }
  } catch (err) {
    // Drive 접근 권한이 없어도 onEdit 기반 버전은 그대로 동작한다.
  }
  if (!rev) {
    rev = String(Date.now());
    props.setProperty('rev', rev);
  }
  return rev;
}

/** 시트를 고치면 호출되는 간단 트리거 */
function onEdit(e) {
  try {
    var props = PropertiesService.getScriptProperties();
    props.setProperty('rev', String(Date.now()));
    props.delete('driveTs');
  } catch (err) {}
}

/** 편집 트리거를 설치형으로 한 번 더 단단히 건다 (선택, 한 번만 실행) */
function installEditTrigger() {
  var ss = ss_();
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].getHandlerFunction() === 'onEdit') return '이미 onEdit 트리거가 있습니다.';
  }
  ScriptApp.newTrigger('onEdit').forSpreadsheet(ss).onEdit().create();
  return 'onEdit 트리거를 설치했습니다. 이제 시트를 고치면 캐시가 즉시 비워집니다.';
}

function classifyTab_(name) {
  var m = /^(\d{2})\.(\d{1,2})\((\d+)주\)/.exec(String(name || '').trim());
  if (!m) return null;
  var y = 2000 + Number(m[1]), mo = Number(m[2]), w = Number(m[3]);
  return { name: String(name), y: y, m: mo, w: w, key: y * 10000 + mo * 100 + w };
}

/** 셀 값을 JSON 으로 가볍게: 행 끝 빈 칸·끝 빈 행을 덜어낸다 */
function compactValues_(values) {
  var out = [];
  for (var r = 0; r < values.length; r++) {
    var row = values[r] || [];
    var last = -1;
    for (var c = 0; c < Math.min(row.length, 13); c++) {
      var v = row[c];
      if (v !== null && v !== '' && v !== undefined) last = c;
    }
    if (last < 0) { out.push([]); continue; }
    var nr = [];
    for (var k = 0; k <= last; k++) {
      var val = row[k];
      if (val instanceof Date) val = Utilities.formatDate(val, 'Asia/Seoul', 'yyyy-MM-dd');
      nr.push(val === undefined ? null : val);
    }
    out.push(nr);
  }
  while (out.length && out[out.length - 1].length === 0) out.pop();
  return out;
}

function parseDay_(v) {
  if (v === null || v === '' || v === undefined) return null;
  if (v instanceof Date) return Date.UTC(v.getFullYear(), v.getMonth(), v.getDate());
  if (typeof v === 'number' && v > 20000) {
    return Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000;
  }
  var s = String(v).trim();
  var m = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(s);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function kstToday_() {
  var n = new Date(Date.now() + 9 * 3600 * 1000);
  return { y: n.getUTCFullYear(), m: n.getUTCMonth() + 1, d: n.getUTCDate() };
}

/* ---------- 탭 목록 ---------- */

function tabsInfo_() {
  var rev = currentRev_();
  var cache = cache_();
  var key = rev + '|tabs|' + CFG.VERSION;
  var hit = cache.get(key);
  if (hit) {
    try { return JSON.parse(hit); } catch (e) {}
  }
  var sheets = ss_().getSheets();
  var weekly = [], specials = [];
  for (var i = 0; i < sheets.length; i++) {
    var nm = sheets[i].getName();
    var c = classifyTab_(nm);
    if (c) weekly.push(c);
    else specials.push(nm);
  }
  weekly.sort(function (a, b) { return b.key - a.key; });
  var hasPlay = specials.indexOf(CFG.PLAY_TAB) >= 0;
  var out = {
    ok: true,
    version: CFG.VERSION,
    rev: rev,
    weekly: weekly,
    specials: specials,
    playTab: hasPlay ? CFG.PLAY_TAB : null,
    t: Date.now()
  };
  try { cache.put(key, JSON.stringify(out), CFG.CACHE_TTL); } catch (e) {}
  return out;
}

/* ---------- 주간 탭 1개 ---------- */

function loadWeek_(rev, tabName) {
  var cache = cache_();
  var key = rev + '|w|' + tabName;
  var hit = cache.get(key);
  if (hit) {
    try { return JSON.parse(hit); } catch (e) {}
  }
  var sh = ss_().getSheetByName(tabName);
  if (!sh) throw new Error('탭을 찾을 수 없습니다: ' + tabName);
  var values = sh.getRange(CFG.WEEK_RANGE).getValues();
  var obj = { values: compactValues_(values) };
  var s = JSON.stringify(obj);
  if (s.length < 95000) {
    try { cache.put(key, s, CFG.CACHE_TTL); } catch (e) {}
  }
  return obj;
}

/** tab 생략 시: 오늘 날짜를 품은 주간 탭 → 없으면 가장 최신 주간 탭 */
function pickTodayTab_(rev, weekly) {
  if (!weekly.length) return '';
  var td = kstToday_();
  var t = Date.UTC(td.y, td.m - 1, td.d);
  var cands = weekly.map(function (c) {
    var approx = Date.UTC(c.y, c.m - 1, 1 + (c.w - 1) * 7);
    return { name: c.name, d: Math.abs(t - approx) };
  }).sort(function (a, b) { return a.d - b.d; }).slice(0, 3);
  for (var i = 0; i < cands.length; i++) {
    try {
      var vals = loadWeek_(rev, cands[i].name).values;
      var dateRow = vals[1] || [];
      var lo = null, hi = null;
      for (var c = 1; c <= 5; c++) {
        var day = parseDay_(dateRow[c]);
        if (day == null) continue;
        if (lo == null || day < lo) lo = day;
        if (hi == null || day > hi) hi = day;
      }
      if (lo != null && t >= lo && t <= hi) return cands[i].name;
    } catch (e) {}
  }
  return weekly[0].name;
}

function weekInfo_(tabName) {
  var rev = currentRev_();
  var tabs = tabsInfo_();
  var weekly = tabs.weekly || [];
  if (!weekly.length) return { ok: false, error: 'no_weekly_tabs', message: '주간 탭이 없습니다.' };
  if (!tabName) tabName = pickTodayTab_(rev, weekly);
  if (!classifyTab_(tabName)) return { ok: false, error: 'not_weekly', message: '주간 탭이 아닙니다: ' + tabName };
  var w = loadWeek_(rev, tabName);
  return { ok: true, version: CFG.VERSION, rev: rev, tab: tabName, values: w.values, t: Date.now() };
}

/* ---------- 검색용 묶음 ---------- */

function loadPlay_(rev) {
  var cache = cache_();
  var key = rev + '|play';
  var hit = cache.get(key);
  if (hit) {
    try { return JSON.parse(hit); } catch (e) {}
  }
  var sh = ss_().getSheetByName(CFG.PLAY_TAB);
  if (!sh) return [];
  var values = sh.getRange('A1:F200').getValues();
  var out = [];
  for (var r = 0; r < values.length; r++) {
    var row = values[r] || [];
    var name = String(row[0] == null ? '' : row[0]).trim();
    var link = String(row[1] == null ? '' : row[1]).trim();
    var src = String(row[2] == null ? '' : row[2]).trim();
    if (!name || !link) continue;
    if (/^놀이명$/.test(name)) continue;
    out.push([name, link, src]);
  }
  var s = JSON.stringify(out);
  if (s.length < 95000) {
    try { cache.put(key, s, CFG.CACHE_TTL); } catch (e) {}
  }
  return out;
}

function bundleInfo_(limit) {
  var rev = currentRev_();
  var tabs = tabsInfo_();
  var weekly = tabs.weekly || [];
  var total = weekly.length;
  var n;
  if (String(limit) === 'all') n = total;
  else n = parseInt(limit, 10);
  if (!n || n < 1) n = 12;
  n = Math.min(n, total, CFG.MAX_BUNDLE);
  var names = weekly.slice(0, n).map(function (c) { return c.name; });

  var cache = cache_();
  var got = {};
  var keys = names.map(function (nm) { return rev + '|w|' + nm; });
  for (var off = 0; off < keys.length; off += 100) {
    var part = cache.getAll(keys.slice(off, off + 100));
    for (var k in part) got[k] = part[k];
  }
  var weeks = [];
  for (var i = 0; i < names.length; i++) {
    var key = rev + '|w|' + names[i];
    if (got[key]) {
      try {
        weeks.push({ tab: names[i], values: JSON.parse(got[key]).values });
        continue;
      } catch (e) {}
    }
    try {
      weeks.push({ tab: names[i], values: loadWeek_(rev, names[i]).values });
    } catch (e) {
      weeks.push({ tab: names[i], values: [], error: String(e && e.message || e) });
    }
  }
  var play = [];
  try { play = loadPlay_(rev); } catch (e) {}
  return {
    ok: true,
    version: CFG.VERSION,
    rev: rev,
    generatedAt: new Date().toISOString(),
    total: total,
    included: weeks.length,
    weeks: weeks,
    play: play,
    t: Date.now()
  };
}

/* ---------- 비주간 탭 ---------- */

function specialInfo_(tabName) {
  var rev = currentRev_();
  var tabs = tabsInfo_();
  var name = String(tabName || tabs.playTab || CFG.PLAY_TAB);
  if ((tabs.specials || []).indexOf(name) < 0) {
    return { ok: false, error: 'not_special', message: '비주간 탭이 아닙니다: ' + name };
  }
  var cache = cache_();
  var key = rev + '|sp|' + name;
  var hit = cache.get(key);
  if (hit) {
    try { return JSON.parse(hit); } catch (e) {}
  }
  var sh = ss_().getSheetByName(name);
  if (!sh) return { ok: false, error: 'tab_not_found', message: '탭을 찾을 수 없습니다: ' + name };
  var values = sh.getRange(CFG.SPECIAL_RANGE).getValues();
  var out = { ok: true, version: CFG.VERSION, rev: rev, tab: name, values: compactValues_(values), t: Date.now() };
  var s = JSON.stringify(out);
  if (s.length < 95000) {
    try { cache.put(key, s, CFG.CACHE_TTL); } catch (e) {}
  }
  return out;
}

/* ---------- 라우팅 ---------- */

function handle_(p) {
  var action = String((p && p.action) || 'ping');
  if (action === 'ping') {
    var rev = currentRev_();
    return { ok: true, version: CFG.VERSION, rev: rev, sheetUrl: sheetUrl_(), t: Date.now() };
  }
  if (action === 'tabs') return tabsInfo_();
  if (action === 'week') return weekInfo_(p.tab ? String(p.tab) : '');
  if (action === 'bundle') return bundleInfo_(p.limit ? String(p.limit) : '12');
  if (action === 'special') return specialInfo_(p.tab ? String(p.tab) : '');
  return { ok: false, error: 'unknown_action', message: '알 수 없는 action: ' + action };
}

function respond_(obj, callback) {
  var body = JSON.stringify(obj);
  if (callback && /^[A-Za-z_$][0-9A-Za-z_$]*$/.test(callback)) {
    return ContentService.createTextOutput(callback + '(' + body + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  var res;
  try {
    res = handle_(p);
  } catch (err) {
    res = { ok: false, error: 'server_error', message: String(err && err.message || err) };
  }
  res.t = res.t || Date.now();
  return respond_(res, p.callback || '');
}
