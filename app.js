/* 수업일지 자동 정돈 웹앱 — v1.1.1
 * 시트는 읽기만 한다. 시트 구조(A1:M25 · 교시 2행 페어 · G~M 스크랩 · 놀이수집)를 그대로 파싱한다.
 */
(function () {
  'use strict';

  var VERSION = '1.1.1';
  var DOW = ['월', '화', '수', '목', '금'];
  var DOW_FULL = ['월요일', '화요일', '수요일', '목요일', '금요일'];
  var LS = {
    settings: 'classlog.v1.settings',
    checks: 'classlog.v1.checks',
    cache: 'classlog.v1.cache',
    recent: 'classlog.v1.recent'
  };
  var QUICK_WORDS = ['분수', '인쇄', '준비물', '놀이', '평가'];
  var URL_RE = /https?:\/\/[^\s<>"'()\[\]{}]+/g;

  /* ───────────────────────── 기본 유틸 ───────────────────────── */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
    });
  }

  function loadLS(key, def) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : def;
    } catch (e) { return def; }
  }

  function saveLS(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch (e) { return false; }
  }

  function hashStr(str) {
    var h = 5381;
    for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  function ymd(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function parseISO(iso) {
    var p = String(iso || '').split('-').map(Number);
    return new Date(p[0], (p[1] || 1) - 1, p[2] || 1);
  }
  function addDays(d, n) { var x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; }
  function mondayOf(d) {
    var x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    var dow = x.getDay();
    x.setDate(x.getDate() - (dow === 0 ? 6 : dow - 1));
    return x;
  }
  function weekOrdinal(monday) {
    var first = new Date(monday.getFullYear(), monday.getMonth(), 1);
    var w = Math.floor((monday.getDate() + first.getDay() - 1) / 7) + 1;
    return Math.max(1, Math.min(5, w));
  }
  function tabNameFor(monday) {
    var yy = String(monday.getFullYear()).slice(2);
    return yy + '.' + (monday.getMonth() + 1) + '(' + weekOrdinal(monday) + '주)';
  }
  function dotDate(d) { return d.getFullYear() + '. ' + (d.getMonth() + 1) + '. ' + d.getDate(); }
  function toMin(hhmm) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    return m ? (+m[1] * 60 + +m[2]) : -1;
  }
  function nowMinutes() { var n = new Date(); return n.getHours() * 60 + n.getMinutes(); }
  function activeSlotInfo(iso, start, end) {
    if (!iso || iso !== state.todayIso) return null;
    var s = toMin(start), e = toMin(end);
    if (s < 0 || e <= s) return null;
    var cur = nowMinutes();
    if (cur < s || cur >= e) return null;
    return { active: true, pct: Math.min(100, Math.max(0, Math.round(((cur - s) / (e - s)) * 100))) };
  }

  function timeAgo(ts) {
    if (!ts) return '—';
    var s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (s < 1) return '방금 전';
    if (s < 60) return s + '초 전';
    var m = Math.floor(s / 60);
    if (m < 60) return m + '분 전';
    var h = Math.floor(m / 60);
    if (h < 24) return h + '시간 전';
    return Math.floor(h / 24) + '일 전';
  }

  function classifyTab(name) {
    var m = /^(\d{2})\.(\d{1,2})\((\d+)주\)/.exec(String(name || '').trim());
    if (!m) return null;
    var y = 2000 + Number(m[1]), mo = Number(m[2]), w = Number(m[3]);
    return { y: y, mo: mo, w: w, key: y * 10000 + mo * 100 + w };
  }

  /* ───────────────────────── 시트 파서 ───────────────────────── */

  function normalizeRaw(v) {
    if (v == null) return '';
    return String(v).replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ')
      .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function trimUrl(u) { return String(u).replace(/[.,;:!?'")\]}»…]+$/, ''); }

  function extractUrls(text) {
    var s = String(text || ''), out = [], seen = {}, m;
    URL_RE.lastIndex = 0;
    while ((m = URL_RE.exec(s))) {
      var u = trimUrl(m[0]);
      if (!u || seen[u]) continue;
      seen[u] = 1; out.push(u);
    }
    return out;
  }

  function classifyLink(url) {
    var host = '';
    try { host = new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) {}
    var low = (host + ' ' + url).toLowerCase();
    if (low.indexOf('indischool') >= 0) return { type: 'indischool', label: '인디스쿨' };
    if (/youtu\.?be|youtube/.test(host)) return { type: 'youtube', label: '유튜브' };
    if (/github\.io|workers\.dev|netlify\.app|vercel\.app|pages\.dev|itch\.io|glitch\.me|replit\./.test(host) ||
        /(^|\.)play\.|(^|\.)game\./.test(host) ||
        /[?&]scene=|play\/game|\/game\/|\/play\//.test(low)) return { type: 'game', label: '웹게임' };
    if (/blog|tistory|brunch/.test(host)) return { type: 'blog', label: '블로그' };
    return { type: 'link', label: '링크' };
  }

  function extractLinks(text) {
    return extractUrls(text).map(function (url) {
      var c = classifyLink(url), host = '';
      try { host = new URL(url).hostname.replace(/^www\./, ''); } catch (e) {}
      return { url: url, type: c.type, label: c.label, host: host };
    });
  }

  function stripUrls(line) {
    return String(line).replace(URL_RE, ' ').replace(/\s{2,}/g, ' ')
      .replace(/^[\s\-–—•·:>]+/, '').replace(/[:：\s]+$/, '').trim();
  }

  function cleanLines(raw) {
    var lines = normalizeRaw(raw).split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
    var out = [];
    lines.forEach(function (ln) {
      var t = stripUrls(ln).replace(/\s+/g, ' ').trim();
      if (t) out.push(t);
    });
    return out;
  }

  function buildTextInfo(raw) {
    var text = normalizeRaw(raw);
    var lines = cleanLines(text);
    var bodyText = lines.join('\n');
    var isLong = lines.length >= 4 || bodyText.replace(/\s/g, '').length >= 180;
    return { raw: text, lines: lines, preview: lines.slice(0, 2), bodyText: bodyText, isLong: isLong, more: lines.length > 2 };
  }

  function extractPrep(raw) {
    var out = [], seen = {};
    var lines = normalizeRaw(raw).split('\n');
    lines.forEach(function (ln) {
      ln = ln.trim();
      if (!ln || !/인쇄|출력|준비물|★|태블릿|하이러닝\s*업로드|검사/.test(ln)) return;
      var s = stripUrls(ln).replace(/\s+/g, ' ').trim();
      s = s.replace(/^[\(\[\{]\s*/, '').replace(/\s*[\)\]\}]$/, '').trim();
      if (!s) return;
      if (s.length > 80) s = s.slice(0, 78).trim() + '…';
      if (seen[s]) return;
      seen[s] = 1; out.push(s);
    });
    return out;
  }

  function parseDateCell(v) {
    if (v == null || v === '') return null;
    var y, m, d;
    if (typeof v === 'number' && v > 20000) {
      var dt0 = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000);
      y = dt0.getUTCFullYear(); m = dt0.getUTCMonth() + 1; d = dt0.getUTCDate();
    } else {
      var mm = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(String(v));
      if (!mm) return null;
      y = +mm[1]; m = +mm[2]; d = +mm[3];
    }
    var dt = new Date(y, m - 1, d);
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return { iso: y + '-' + pad(m) + '-' + pad(d), y: y, m: m, d: d, md: m + '.' + d, md2: pad(m) + '.' + pad(d), label: y + '. ' + m + '. ' + d, wd: dt.getDay() };
  }

  function extractTimes(a) {
    var ms = String(a || '').match(/\d{1,2}:\d{2}/g) || [];
    var pad = function (t) { var p = t.split(':'); return String(+p[0]).padStart(2, '0') + ':' + p[1]; };
    if (ms.length >= 2) { var s = pad(ms[0]), e = pad(ms[1]); return { start: s, end: e, label: s + '–' + e }; }
    return { start: '', end: '', label: '' };
  }

  function subjectBase(s) {
    var t = String(s || '').trim();
    if (!t) return '';
    var bare = t.replace(/\(.*?\)/g, '').replace(/\s+/g, '');
    var known = ['국어', '수학', '사회', '과학', '도덕', '음악', '미술', '체육', '영어', '실과', '창체'];
    for (var i = 0; i < known.length; i++) if (bare.indexOf(known[i]) === 0) return known[i];
    if (bare === '과목없음') return '기타';
    return bare || '기타';
  }

  function cleanCell(v) { return normalizeRaw(v).replace(/\n+/g, ' ').trim(); }

  function buildLesson(tab, date, period, subject, raw) {
    var info = buildTextInfo(raw);
    var links = extractLinks(info.raw);
    var prep = extractPrep(info.raw);
    var s = String(subject || '').trim();
    var empty = !info.raw;
    return {
      day: date ? date.day : 0, iso: date ? date.iso : '', md: date ? date.md : '', md2: date ? date.md2 : '',
      dow: date ? date.dow : '', dowFull: date ? date.dowFull : '',
      period: period.num, periodLabel: period.label, time: period.time, start: period.start || '', end: period.end || '',
      subject: s, base: subjectBase(s) || (s ? '기타' : ''),
      raw: info.raw, lines: info.lines, preview: info.preview,
      links: links, prep: prep, isLong: info.isLong, more: info.more, empty: empty,
      search: [s, info.raw, links.map(function (l) { return l.url; }).join(' ')].join(' ').toLowerCase()
    };
  }

  function cleanScrapNoise(raw) {
    var lines = normalizeRaw(raw).split('\n');
    var kept = lines.filter(function (l) { return !/^\s*(링크삽입 기능|메모삽입 기능|조건부 서식)\s*$/.test(l); });
    return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function parseScraps(tab, grid) {
    var out = [];
    var maxR = Math.min(grid.length, 25);
    // L·M열의 '순/과목' 목록(보통 17행~)은 스크랩이 아니다 → 그 아래에서는 G~K열만 본다
    var listStart = maxR;
    for (var lr = 2; lr < maxR; lr++) {
      var lrow = grid[lr] || [];
      if (String(lrow[11] == null ? '' : lrow[11]).trim() === '순' && String(lrow[12] == null ? '' : lrow[12]).trim() === '과목') { listStart = lr; break; }
    }
    for (var r = 2; r < maxR; r++) {
      var row = grid[r] || [];
      for (var c = 6; c <= 12; c++) { // G ~ M
        if (r >= listStart && c >= 11) continue; // 순/과목 목록 열(L·M) 제외
        var raw = cleanScrapNoise(row[c]);
        if (!raw) continue;
        var info = buildTextInfo(raw);
        if (!info.lines.length) continue;
        if (info.lines.length === 1 && /^(순|과목)$/.test(info.lines[0])) continue;
        var links = extractLinks(raw);
        var first = info.lines[0].replace(/^#+\s*/, '').replace(/^[\-•·]\s*/, '');
        var title = first.length > 42 ? first.slice(0, 41).trim() + '…' : first;
        if (!title) title = links.length ? links[0].label : '메모';
        out.push({
          id: tab + '|s|' + (r + 1) + '|' + c, kind: 'scrap', tab: tab, row: r + 1, col: c, colName: String.fromCharCode(65 + c),
          raw: raw, title: title, lines: info.lines, preview: info.preview, bodyText: info.bodyText,
          isLong: info.isLong, more: info.more, links: links, search: (title + ' ' + raw).toLowerCase()
        });
      }
    }
    return out;
  }

  function parseWeek(tab, values) {
    var grid = Array.isArray(values) ? values : [];
    var dateRow = grid[1] || [], flagRow = grid[0] || [];
    var dates = [];
    for (var d = 0; d < 5; d++) {
      var p = parseDateCell(dateRow[1 + d]);
      var fv = flagRow[1 + d];
      var flag = fv === true || String(fv).toUpperCase() === 'TRUE';
      var base = { day: d, dow: DOW[d], dowFull: DOW_FULL[d], iso: '', md: '', md2: '', label: '', m: 0, d: 0, flag: flag };
      if (p) { base.iso = p.iso; base.md = p.md; base.md2 = p.md2; base.label = p.label; base.m = p.m; base.d = p.d; }
      dates.push(base);
    }
    var entries = [], i = 2, guard = 0;
    while (i < grid.length && guard++ < 80) {
      var row = grid[i] || [];
      var a = normalizeRaw(row[0]);
      if (a === '순') break;
      var pm = /^(\d+)\s*교시/.exec(a);
      if (pm) {
        var num = +pm[1];
        var tm = extractTimes(a);
        var contentRow = null;
        if (i + 1 < grid.length) {
          var a2 = normalizeRaw((grid[i + 1] || [])[0]);
          if (!/교시|점심/.test(a2)) contentRow = grid[i + 1] || [];
        }
        var cells = [];
        for (var k = 0; k < 5; k++) {
          var subject = cleanCell(row[1 + k]);
          var rawCell = contentRow ? contentRow[1 + k] : '';
          cells.push(buildLesson(tab, dates[k], { num: num, label: num + '교시', time: tm.label, start: tm.start, end: tm.end }, subject, rawCell));
        }
        entries.push({ type: 'period', num: num, label: num + '교시', time: tm.label, start: tm.start, end: tm.end, row: i + 1, cells: cells });
        i += contentRow ? 2 : 1;
        continue;
      }
      if (/점심/.test(a)) {
        var tl = extractTimes(a);
        entries.push({ type: 'lunch', label: '점심시간', time: tl.label, start: tl.start, end: tl.end, row: i + 1 });
        i++; continue;
      }
      i++;
    }
    var prep = [];
    entries.forEach(function (en) {
      if (en.type !== 'period') return;
      en.cells.forEach(function (c) {
        c.prep.forEach(function (t) {
          prep.push({
            id: hashStr([tab, c.day, en.num, t].join('|')), tab: tab, day: c.day, iso: c.iso, md: c.md, md2: c.md2,
            dow: c.dow, dowFull: c.dowFull, period: en.num, periodLabel: en.label, subject: c.subject, text: t
          });
        });
      });
    });
    var scraps = parseScraps(tab, grid);
    var startIso = (dates.filter(function (x) { return x.iso; })[0] || {}).iso || '';
    var endIso = (dates.filter(function (x) { return x.iso; }).slice(-1)[0] || {}).iso || '';
    var rangeLabel = (dates[0].md && dates[4].md) ? dates[0].md + '–' + dates[4].md : '';
    return {
      tab: tab, meta: classifyTab(tab), dates: dates, entries: entries, prep: prep, scraps: scraps,
      startIso: startIso, endIso: endIso, rangeLabel: rangeLabel,
      periods: entries.filter(function (e) { return e.type === 'period'; })
    };
  }

  function parsePlay(values) {
    var out = [], grid = Array.isArray(values) ? values : [];
    for (var r = 0; r < grid.length; r++) {
      var row = grid[r] || [];
      var name = String(row[0] == null ? '' : row[0]).replace(/\s+/g, ' ').trim();
      if (!name) continue;
      if (r === 0 && /놀이명/.test(name)) continue;
      var linkRaw = String(row[1] == null ? '' : row[1]).trim();
      var source = String(row[2] == null ? '' : row[2]).trim();
      var links = extractLinks(linkRaw);
      out.push({
        id: 'play|' + r + '|' + hashStr(name), kind: 'play', name: name, linkRaw: linkRaw, links: links, source: source,
        raw: [name, linkRaw, source ? '출처: ' + source : ''].filter(Boolean).join('\n'),
        title: name, lines: [], search: (name + ' ' + linkRaw + ' ' + source).toLowerCase()
      });
    }
    return out;
  }

  /* ───────────────────────── 데모 데이터 (전부 가상) ───────────────────────── */

  function gridFromSpec(spec) {
    var grid = [];
    var r0 = new Array(13).fill('');
    for (var d = 0; d < 5; d++) r0[1 + d] = (spec.flags && spec.flags[d]) ? 'TRUE' : 'FALSE';
    grid.push(r0);
    var r1 = new Array(13).fill('');
    for (var k = 0; k < 5; k++) r1[1 + k] = dotDate(spec.dates[k]);
    r1[7] = '링크삽입 기능\n메모삽입 기능';
    r1[8] = '조건부 서식';
    grid.push(r1);
    spec.entries.forEach(function (en) {
      if (en.type === 'lunch') {
        var lr = new Array(13).fill('');
        lr[0] = '점심시간\n\n' + en.start + '\nㅣ\n' + en.end; lr[1] = '점심시간';
        grid.push(lr); return;
      }
      var h = new Array(13).fill('');
      var c = new Array(13).fill('');
      h[0] = en.num + '교시\n\n' + en.start + '\nㅣ\n' + en.end;
      for (var j = 0; j < 5; j++) { h[1 + j] = (en.subjects && en.subjects[j]) || ''; c[1 + j] = (en.notes && en.notes[j]) || ''; }
      grid.push(h); grid.push(c);
    });
    while (grid.length < 16) grid.push(new Array(13).fill(''));
    (spec.scraps || []).forEach(function (s) {
      while (grid.length < s.r) grid.push(new Array(13).fill(''));
      grid[s.r - 1][s.c] = s.v;
    });
    return grid.slice(0, 16);
  }

  function periodsFromTuple(rows) {
    // rows: [num, start, end, subjects[5], notes[5]]
    return rows.map(function (r) { return { type: 'period', num: r[0], start: r[1], end: r[2], subjects: r[3], notes: r[4] }; });
  }

  var DEMO_PLAY = [
    ['손바닥 신호 릴레이', 'https://play.example/game/clap-relay', '놀이연구소'],
    ['그림 제목 맞히기', 'https://indischool.example/boards/play/11', '놀이연구소'],
    ['겨울 단어 스피드 퀴즈', 'https://example.com/guide/word-quiz', '교실 놀이백과'],
    ['가나다 순 줄 서기', 'https://youtube.example/watch?v=demo-play2', '교실 놀이백과']
  ];

  function demoSpecs() {
    var lunch = { type: 'lunch', start: '13:00', end: '13:50' };
    var w0 = {
      flags: [false, false, false, false, true],
      entries: periodsFromTuple([
        [1, '09:00', '09:40',
          ['국어', '수학', '사회', '과학', ''],
          ['겨울 단원 첫 차시\n\n시 낭독으로 시작하기\n\n(인쇄하기)\n\n준비물: 색연필, 학습지 1장\nhttps://indischool.example/boards/lesson/101',
           '분수의 덧셈 복습\n\n모둠별 계산 릴레이\nhttps://play.example/game/fraction-race',
           '지역의 문제와 해결 방안\n\n마을 신문 만들기',
           '★★ 준비물: 자석 2개, 클립\n\n자석의 성질 실험\nhttps://youtube.example/watch?v=demo-sci', '']],
        [2, '09:50', '10:30',
          ['수학', '미술', '영어', '국어', ''],
          ['분수 덧셈 탐구\n\n통분이 필요한 경우\n\n준비물: 분수 타일\nhttps://example.com/guide/fractions',
           '#그림책 수업 #겨울 풍경\n\n1. 신문지 찢어 모자이크 만들기\n2. 흰색과 파란색만 사용하기\n3. 친구 작품에 한 줄 응원 남기기\n\n준비물: 도화지, 가위, 풀\n\nhttps://blog.example.com/post/winter-mosaic\nhttps://indischool.example/boards/art/202',
           'Do you like winter?\n\n동영상 시청\nhttps://youtube.example/watch?v=demo-eng',
           '시의 감각적 표현 찾기\n\n인쇄-학습지 3번', '']],
        [3, '10:40', '11:20',
          ['체육', '과학', '국어', '수학', ''],
          ['강당 체육\n\n팀 발야구\n\n(인쇄: 규칙판 1장)',
           '물의 상태 변화\n\n준비물: 비커, 얼음',
           '인물의 마음 추측하기\nhttps://indischool.example/boards/lang/303',
           '분수의 뺄셈\n\n★ 평가 문항 미리 챙기기', '']],
        [4, '11:30', '12:10',
          ['음악', '수학', '과학', '미술', ''],
          ['겨울 노래 배우기\nhttps://youtube.example/watch?v=demo-music',
           '분수 계산 놀이\nhttps://play.example/game/fraction-pair',
           '물의 상태 변화 실험\n\n출력: 실험 순서 카드',
           '겨울 풍경 모자이크 마무리', '']],
        [5, '12:20', '13:00',
          ['미술', '도덕', '창체', '실과', ''],
          ['#겨울 전시 준비\n\n1. 작품 설명 카드 쓰기\n2. 교실 복도에 작품 걸기\n3. 친구 작품에 한 줄 응원 남기기\n\n준비물: 이름표, 테이프\n\n자세한 순서는 https://indischool.example/boards/art/404 참고',
           '감사하는 마음 나누기\n\n감사 편지 쓰기',
           '학급 회의\n\n안건: 겨울 방학 계획 나누기',
           '생활 계획표 만들기\nhttps://example.com/guide/plan', '']],
        [6, '13:50', '14:30',
          ['창체', '국어', '영어', '국어', ''],
          ['자리 정리 및 사물함 정돈',
           '독서 토의\n\n좋아하는 시 소개하기',
           'Winter song\nhttps://youtube.example/watch?v=demo-eng2',
           '겨울 단원 마무리\n\n인쇄(마무리 활동지)', '']]
      ]),
      scraps: [
        { r: 4, c: 7, v: '겨울 시 낭독 자료\n\nhttps://indischool.example/boards/lang/909' },
        { r: 6, c: 8, v: '방학식 행사 아이디어\n\nhttps://example.com/guide/winter-party' },
        { r: 8, c: 7, v: '#그림책 #겨울\n\n1. 눈 내리는 교실 배경 만들기\n2. 인물 얼굴 합성하기\n3. 겨울 소품 오려 붙이기\n\n링크: https://youtube.example/watch?v=demo-idea1' },
        { r: 10, c: 9, v: '수학 게임 추천\nhttps://play.example/game/fraction-pizza' },
        { r: 12, c: 6, v: '겨울 전시 도안 모음\nhttps://blog.example.com/post/exhibition-tip' },
        { r: 15, c: 7, v: '미술 자료 사이트\nhttps://example.com/art-link' }
      ]
    };
    // 점심 행을 5교시 뒤에 끼워 넣는다
    w0.entries = w0.entries.slice(0, 5).concat([lunch], w0.entries.slice(5));

    var w1 = {
      flags: [false, false, false, false, false],
      entries: periodsFromTuple([
        [1, '09:00', '09:40',
          ['국어', '수학', '사회', '과학', '음악'],
          ['시의 운율 느끼기\n\n시 한 편 함께 읽기', '분수 곱셈 복습\n\n계산 순서 확인', '지역의 문화유산\n\n조사 계획 세우기', '자석과 나침반\n\n실험 안전 약속', '겨울 노래 듣기']],
        [2, '09:50', '10:30',
          ['수학', '국어', '체육', '도덕', '국어'],
          ['분수 곱셈 탐구\n\n면적 모델로 나타내기\n\n준비물: 분수 타일', '인물의 마음 추측하기\nhttps://indischool.example/boards/lang/288', '겨울 실내 체육\n\n리듬 줄넘기\nhttps://youtube.example/watch?v=demo-jump', '감사 편지 쓰기', '독서 토의']],
        [3, '10:40', '11:20',
          ['과학', '미술', '국어', '수학', '창체'],
          ['증발과 응결\n\n준비물: 비커', '겨울 풍경 모자이크 시작\n\n(인쇄: 도안 1장)', '시의 감각적 표현 찾기', '분수 곱셈 마무리\n\n★ 평가 문항 챙기기', '학급 회의']],
        [4, '11:30', '12:10',
          ['미술', '음악', '수학', '국어', ''],
          ['눈사람 콜라주\n\nhttps://blog.example.com/post/snowman', '겨울 노래 배우기', '분수 계산 놀이\nhttps://play.example/game/fraction-pizza', '인물의 마음 추측하기', '']],
        [5, '12:20', '13:00',
          ['국어', '체육', '영어', '미술', ''],
          ['독서 토의', '팀 발야구', 'Do you like winter?', '겨울 풍경 모자이크 마무리\n\n인쇄: 감상 활동지', '']],
        [6, '13:50', '14:30',
          ['음악', '국어', '사회', '과학', ''],
          ['겨울 노래 듣기', '시의 감각적 표현 찾기', '지역의 문제와 해결 방안', '물의 상태 변화\n\n준비물: 얼음', '']]
      ]),
      scraps: [
        { r: 4, c: 7, v: '교실 전시 아이디어\nhttps://indischool.example/boards/art/180' },
        { r: 8, c: 8, v: '겨울 그림책 목록\n\nhttps://example.com/guide/winter-books' },
        { r: 12, c: 7, v: '수학 보드게임 추천\nhttps://play.example/game/fraction-board' }
      ]
    };
    w1.entries = w1.entries.slice(0, 5).concat([lunch], w1.entries.slice(5));

    var w2 = {
      flags: [false, false, false, false, false],
      entries: periodsFromTuple([
        [1, '09:00', '09:40',
          ['수학', '국어', '과학', '사회', '창체'],
          ['분수와 소수의 관계\n\n소수로 고치기', '글의 구조 파악하기', '증발과 응결\n\n준비물: 비커', '우리 지역의 문화유산', '학급 봉사 활동']],
        [2, '09:50', '10:30',
          ['국어', '수학', '국어', '과학', ''],
          ['시의 감각적 표현 찾기', '분수와 소수 정리\n\n★ 단원 평가 준비', '인물의 마음 추측하기', '물의 상태 변화 실험\n\n출력: 실험 순서 카드', '']],
        [3, '10:40', '11:20',
          ['사회', '체육', '수학', '국어', ''],
          ['우리 지역의 문제', '겨울 실내 체육', '분수 계산 놀이', '시 한 편 함께 읽기', '']],
        [4, '11:30', '12:10',
          ['과학', '미술', '음악', '영어', ''],
          ['자석의 성질\n\n준비물: 자석 2개', '눈사람 콜라주', '겨울 노래 듣기', 'Do you like winter?', '']],
        [5, '12:20', '13:00',
          ['미술', '음악', '체육', '수학', ''],
          ['겨울 풍경 모자이크 시작', '겨울 노래 배우기', '팀 발야구', '분수 덧셈 복습\n\n(인쇄하기)', '']],
        [6, '13:50', '14:30',
          ['창체', '국어', '과학', '국어', ''],
          ['학급 회의', '독서 토의', '증발과 응결 실험', '겨울 단원 첫 차시', '']]
      ]),
      scraps: [
        { r: 6, c: 7, v: '겨울 환경 꾸미기\nhttps://example.com/guide/classroom-deco' }
      ]
    };
    w2.entries = w2.entries.slice(0, 5).concat([lunch], w2.entries.slice(5));
    return { offsets: [0, -1, -2], specs: [w0, w1, w2] };
  }

  function buildDemoData() {
    var now = new Date();
    var thisMon = mondayOf(now);
    var defs = demoSpecs();
    var weeks = defs.offsets.map(function (off, idx) {
      var mon = addDays(thisMon, off * 7);
      var dates = [];
      for (var i = 0; i < 5; i++) dates.push(addDays(mon, i));
      var tab = tabNameFor(mon);
      var spec = Object.assign({}, defs.specs[idx], { dates: dates });
      return { tab: tab, values: gridFromSpec(spec) };
    });
    return { weeks: weeks, play: DEMO_PLAY, todayIso: ymd(now) };
  }

  /* ───────────────────────── 상태 ───────────────────────── */

  var state = {
    view: 'week',
    settings: { url: '', sheetUrl: '', live: true },
    live: true,
    todayIso: ymd(new Date()),
    tabs: null,
    weeks: {},
    plays: [],
    weekTab: null,
    week: null,
    selectedDay: 0,
    prepScope: 'today',
    ideaFilter: 'all',
    ideaLimit: 24,
    searchQuery: '',
    searchShown: 40,
    lastSync: 0,
    rev: null,
    connError: null,
    bundle: { loaded: false, rev: null, total: 0, included: 0, at: 0 },
    checks: {},
    recentSearches: [],
    loading: false,
    _index: null,
    _bundleLoading: false
  };

  function getSettings() {
    var s = loadLS(LS.settings, {});
    return { url: typeof s.url === 'string' ? s.url : '', sheetUrl: typeof s.sheetUrl === 'string' ? s.sheetUrl : '', live: s.live !== false };
  }
  function saveSettings() { saveLS(LS.settings, state.settings); }

  function hasUrl() { return !!(state.settings && state.settings.url); }

  /* ───────────────────────── API (fetch → JSONP 폴백) ───────────────────────── */

  function apiUrl(base, action, params) {
    var u = base;
    u += (u.indexOf('?') >= 0 ? '&' : '?') + 'action=' + encodeURIComponent(action);
    for (var k in (params || {})) {
      if (params[k] == null || params[k] === '') continue;
      u += '&' + encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
    }
    return u + '&_=' + Date.now();
  }

  function fetchJson(url, timeoutMs) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, timeoutMs || 8000);
    return fetch(url, { method: 'GET', redirect: 'follow', cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then(function (txt) { return JSON.parse(txt); })
      .finally(function () { clearTimeout(timer); });
  }

  function jsonp(url, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var cb = '__cljsonp_' + Math.random().toString(36).slice(2);
      var s = document.createElement('script');
      var done = false;
      function cleanup() {
        clearTimeout(timer);
        try { delete window[cb]; } catch (e) { window[cb] = undefined; }
        if (s.parentNode) s.parentNode.removeChild(s);
      }
      var timer = setTimeout(function () {
        if (done) return; done = true; cleanup(); reject(new Error('timeout'));
      }, timeoutMs || 10000);
      window[cb] = function (data) { if (done) return; done = true; cleanup(); resolve(data); };
      s.onerror = function () { if (done) return; done = true; cleanup(); reject(new Error('network')); };
      s.src = url + '&callback=' + cb;
      document.head.appendChild(s);
    });
  }

  function apiRaw(base, action, params, opts) {
    opts = opts || {};
    var url = apiUrl(base, action, params);
    var timeout = opts.timeout || 8000;
    if (opts.jsonp) return jsonp(url, timeout);
    return fetchJson(url, timeout).then(function (data) {
      if (data && typeof data === 'object') return data;
      throw new Error('bad_response');
    }).catch(function () {
      return jsonp(url, timeout);
    });
  }

  function api(action, params, opts) {
    if (!hasUrl()) return Promise.reject(new Error('no_url'));
    return apiRaw(state.settings.url, action, params, opts);
  }

  /* ───────────────────────── 탭/주 데이터 로직 ───────────────────────── */

  function normalizeTabs(raw) {
    var weekly = (Array.isArray(raw && raw.weekly) ? raw.weekly : []).filter(function (x) { return x && x.name; }).map(function (x) {
      var c = classifyTab(x.name) || { key: x.key || 0, y: x.y || 0, mo: x.m || 0, w: x.w || 0 };
      return { name: x.name, y: c.y, m: c.mo, w: c.w, key: c.key };
    });
    weekly.sort(function (a, b) { return b.key - a.key; });
    var specials = (raw && raw.specials) || [];
    return { weekly: weekly, specials: specials, playTab: (raw && raw.playTab) || (specials.indexOf('놀이수집') >= 0 ? '놀이수집' : null) };
  }

  function initDemo() {
    var d = buildDemoData();
    var weekly = d.weeks.map(function (w) {
      var c = classifyTab(w.tab) || { key: 0, y: 0, mo: 0, w: 0 };
      return { name: w.tab, y: c.y, m: c.mo, w: c.w, key: c.key };
    }).sort(function (a, b) { return b.key - a.key; });
    state.tabs = { weekly: weekly, specials: ['놀이수집'], playTab: '놀이수집' };
    state.weeks = {};
    d.weeks.forEach(function (w) { state.weeks[w.tab] = parseWeek(w.tab, w.values); });
    state.plays = parsePlay(d.play);
    var cov = weekly.filter(function (w) {
      var p = state.weeks[w.name];
      return p && p.dates.some(function (x) { return x.iso === state.todayIso; });
    })[0];
    var tab = cov ? cov.name : weekly[0].name;
    state.weekTab = tab;
    state.week = state.weeks[tab];
    state.rev = 'demo';
    state.connError = null;
    state.bundle = { loaded: true, rev: 'demo', total: weekly.length, included: weekly.length, at: Date.now() };
    state.lastSync = Date.now();
    state._index = null;
    state._lastTodayTab = null;
  }

  function cacheLoadFor(url) {
    var cache = loadLS(LS.cache, null);
    if (!cache || cache.url !== url) return false;
    state.tabs = cache.tabs || null;
    state.weeks = cache.weeks || {};
    state.plays = Array.isArray(cache.play) ? cache.play : [];
    state.rev = cache.rev || null;
    state.bundle = cache.bundle || { loaded: false, rev: null, total: 0, included: 0, at: 0 };
    state.lastSync = cache.syncAt || 0;
    state._index = null;
    return true;
  }

  function persistCache() {
    if (!hasUrl()) return;
    var payload = {
      url: state.settings.url, rev: state.rev, tabs: state.tabs, weeks: state.weeks,
      play: state.plays, syncAt: state.lastSync, bundle: state.bundle
    };
    if (saveLS(LS.cache, payload)) return;
    // 저장 공간이 부족하면 최근 주간 탭 24개만 남겨 다시 시도
    try {
      var keep = {}, names = state.tabs ? state.tabs.weekly.slice(0, 24).map(function (w) { return w.name; }) : [];
      names.forEach(function (n) { if (state.weeks[n]) keep[n] = state.weeks[n]; });
      payload.weeks = keep;
      saveLS(LS.cache, payload);
    } catch (e) {}
  }

  function pickCachedTodayTab() {
    var weekly = (state.tabs && state.tabs.weekly) || [];
    for (var i = 0; i < weekly.length; i++) {
      var p = state.weeks[weekly[i].name];
      if (p && p.dates.some(function (x) { return x.iso === state.todayIso; })) return weekly[i].name;
    }
    for (var j = 0; j < weekly.length; j++) if (state.weeks[weekly[j].name]) return weekly[j].name;
    var ks = Object.keys(state.weeks);
    return ks.length ? ks[0] : null;
  }

  function applyWeekResponse(w) {
    var parsed = parseWeek(w.tab, w.values || []);
    state.weeks[w.tab] = parsed;
    state.weekTab = w.tab;
    state.week = parsed;
    if (w.rev) state.rev = w.rev;
    state._index = null;
  }

  function chooseTodayTab() {
    var weekly = (state.tabs && state.tabs.weekly) || [];
    if (!weekly.length) return Promise.resolve(state.weekTab);
    var today = state.todayIso;
    function covers(wk) { return wk && wk.dates.some(function (d) { return d.iso === today; }); }
    for (var i = 0; i < weekly.length; i++) {
      if (state.weeks[weekly[i].name] && covers(state.weeks[weekly[i].name])) return Promise.resolve(weekly[i].name);
    }
    if (!hasUrl()) return Promise.resolve(state.weekTab || weekly[0].name);
    var chain = Promise.resolve(null);
    weekly.slice(0, 3).forEach(function (w) {
      chain = chain.then(function (found) {
        if (found) return found;
        if (state.weeks[w.name]) return null;
        return api('week', { tab: w.name }, { timeout: 8000 }).then(function (res) {
          if (res && res.ok) {
            var p = parseWeek(res.tab, res.values || []);
            state.weeks[res.tab] = p;
            if (p.rev) state.rev = p.rev;
            if (covers(p)) return res.tab;
          }
          return null;
        }).catch(function () { return null; });
      });
    });
    return chain.then(function (found) {
      if (found) return found;
      var best = null, bestD = Infinity, t0 = parseISO(today).getTime();
      weekly.forEach(function (w) {
        var p = state.weeks[w.name];
        if (!p || !p.startIso) return;
        var d = Math.abs(parseISO(p.startIso).getTime() - t0);
        if (d < bestD) { bestD = d; best = w.name; }
      });
      return best || weekly[0].name;
    });
  }

  function refreshDemo() {
    state.lastSync = Date.now();
    state.connError = null;
    updateHeader();
    render();
    toast('데모 데이터는 항상 최신이에요');
  }

  function refreshLive(opts) {
    opts = opts || {};
    if (!hasUrl()) { refreshDemo(); return Promise.resolve(); }
    setRefreshBusy(true);
    return api('ping', null, { timeout: 5000 }).then(function (ping) {
      if (!ping || !ping.ok) throw new Error((ping && (ping.message || ping.error)) || 'ping 실패');
      var revChanged = ping.rev && state.rev && ping.rev !== state.rev;
      state.rev = ping.rev || state.rev;
      if (ping.sheetUrl && !state.settings.sheetUrl) { state.settings.sheetUrl = ping.sheetUrl; saveSettings(); }
      return api('tabs', null, { timeout: 7000 }).catch(function () {
        if (state.tabs) return null;
        throw new Error('탭 목록을 받지 못했어요');
      }).then(function (tb) {
        if (tb && tb.ok) state.tabs = normalizeTabs(tb);
        if (!state.tabs || !state.tabs.weekly.length) throw new Error('주간 탭이 없어요');
        var needPick = !state.weekTab || !state.week || opts.initial;
        return (needPick ? chooseTodayTab() : Promise.resolve(state.weekTab)).then(function (target) {
          target = target || state.weekTab || state.tabs.weekly[0].name;
          return api('week', { tab: target }, { timeout: 8000 }).then(function (w) {
            if (!w || !w.ok) throw new Error((w && (w.message || w.error)) || '주간 탭을 읽지 못했어요');
            applyWeekResponse(w);
            if (revChanged) state.bundle = Object.assign({}, state.bundle, { rev: null, loaded: false });
            state.lastSync = Date.now();
            state.connError = null;
            persistCache();
            render();
            updateHeader();
            ensureBundle();
          });
        });
      });
    }).catch(function (err) {
      state.connError = String((err && err.message) || err);
      toast('연결에 실패했어요. 설정(⚙)에서 주소를 확인해 주세요.');
      updateHeader();
      if (!state.week) render();
    }).finally(function () {
      setRefreshBusy(false);
    });
  }

  function ingestBundle(res, final) {
    var ws = (res && res.weeks) || [];
    ws.forEach(function (w) {
      if (w && w.tab && Array.isArray(w.values)) state.weeks[w.tab] = parseWeek(w.tab, w.values);
    });
    if (res && Array.isArray(res.play)) state.plays = parsePlay(res.play);
    state.bundle = {
      loaded: !!final, rev: (res && res.rev) || state.rev, total: (res && res.total) || ws.length,
      included: (res && res.included) || ws.length, at: Date.now()
    };
    state._index = null;
    updateHeader();
    if (state.view === 'ideas') renderIdeas();
    else if (state.view === 'search') renderSearchResults();
  }

  function ensureBundle() {
    if (!hasUrl()) return Promise.resolve();
    if (state._bundleLoading) return Promise.resolve();
    if (state.bundle && state.bundle.loaded && state.bundle.rev === state.rev) return Promise.resolve();
    if (!state.tabs || !state.tabs.weekly.length) return Promise.resolve();
    state._bundleLoading = true;
    var total = state.tabs.weekly.length;
    var chain = Promise.resolve();
    if (total > 12) {
      chain = api('bundle', { limit: 12 }, { timeout: 30000 }).then(function (part) {
        if (part && part.ok) ingestBundle(part, false);
      }).catch(function () {});
    }
    return chain.then(function () {
      return api('bundle', { limit: 'all' }, { timeout: 120000 });
    }).then(function (all) {
      if (all && all.ok) ingestBundle(all, true);
    }).catch(function (err) {
      state._bundleErr = String((err && err.message) || err);
      if (state.view === 'search') renderSearchResults();
    }).finally(function () {
      state._bundleLoading = false;
      persistCache();
    });
  }

  var _lastTickAt = 0;
  function liveTick() {
    if (!hasUrl() || !state.live || document.visibilityState !== 'visible') return;
    if (Date.now() - _lastTickAt < 9000) return;
    _lastTickAt = Date.now();
    api('ping', null, { timeout: 4000 }).then(function (ping) {
      if (!ping || !ping.ok) return;
      if (ping.rev && ping.rev !== state.rev) {
        state.rev = ping.rev;
        return api('tabs', null, { timeout: 6000 }).then(function (tb) {
          if (tb && tb.ok) state.tabs = normalizeTabs(tb);
        }).catch(function () {}).then(function () {
          return api('week', { tab: state.weekTab || '' }, { timeout: 8000 });
        }).then(function (w) {
          if (w && w.ok) {
            applyWeekResponse(w);
            state.lastSync = Date.now();
            state.connError = null;
            state.bundle = Object.assign({}, state.bundle, { rev: null, loaded: false });
            persistCache();
            render();
            toast('새 내용을 반영했어요');
            ensureBundle();
          }
        });
      } else {
        state.lastSync = Date.now();
        updateSyncUI();
      }
    }).catch(function () {});
  }

  /* ───────────────────────── 헤더·공통 UI ───────────────────────── */

  function updateHeader() {
    var sub = $('#subTitle');
    if (sub) {
      if (state.week) {
        var t = state.week.tab + (state.week.rangeLabel ? ' · ' + state.week.rangeLabel : '');
        sub.textContent = t;
      } else if (hasUrl()) sub.textContent = '시트에 연결하는 중…';
      else sub.textContent = '불러오는 중…';
    }
    var chip = $('#modeChip');
    if (chip) {
      if (hasUrl()) {
        chip.textContent = state.connError ? '연결 오류' : '실시간 연결';
        chip.classList.toggle('live', !state.connError);
        chip.classList.toggle('err', !!state.connError);
      } else {
        chip.textContent = '데모 데이터';
        chip.classList.remove('live', 'err');
      }
    }
    var live = $('#liveToggle');
    if (live) {
      live.checked = !!state.live;
      live.disabled = !hasUrl();
      var wrap = $('#liveToggleWrap');
      if (wrap) {
        wrap.classList.toggle('disabled', !hasUrl());
        wrap.title = hasUrl() ? '10초마다 현재 주간 탭만 가볍게 확인합니다' : '데모에서는 실시간 자동 반영이 꺼져 있어요';
      }
    }
    var openSheet = $('#openSheetBtn');
    if (openSheet) {
      var hasSheet = !!(state.settings && state.settings.sheetUrl);
      openSheet.classList.toggle('is-unset', !hasSheet);
      openSheet.title = hasSheet ? '구글 시트 원본 열기' : '구글 시트 원본 열기 (설정에서 주소 입력)';
    }
    updateSyncUI();
  }

  function updateSyncUI() {
    var pill = $('#syncPill'), txt = $('#syncText');
    if (!pill || !txt) return;
    txt.textContent = state.lastSync ? timeAgo(state.lastSync) : '—';
    pill.classList.toggle('off', !hasUrl());
    pill.classList.toggle('stale', !!state.connError || (hasUrl() && !state.live));
    var chip = $('#modeChip');
    if (chip && hasUrl()) {
      chip.textContent = state.connError ? '연결 오류' : '실시간 연결';
      chip.classList.toggle('live', !state.connError);
      chip.classList.toggle('err', !!state.connError);
    }
  }

  function setRefreshBusy(on) {
    var btn = $('#refreshBtn');
    if (btn) btn.classList.toggle('spin', !!on);
    state.loading = !!on;
  }

  var _toastTimer = null;
  function toast(msg) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(_toastTimer);
    _toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2200);
  }

  /* ───────────────────────── 시트(모달) ───────────────────────── */

  function openSheet(title, html) {
    $('#sheetTitle').textContent = title;
    $('#sheetBody').innerHTML = html;
    $('#sheetBody').scrollTop = 0;
    var ov = $('#overlay');
    ov.hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeSheet() {
    $('#overlay').hidden = true;
    document.body.style.overflow = '';
  }

  /* ───────────────────────── 이번 주 뷰 ───────────────────────── */

  function badgeHTML(subject, base) {
    return '<span class="badge s-' + esc(base || '기타') + '">' + esc(subject || '메모') + '</span>';
  }

  function linkBtnHTML(l) {
    return '<a class="link-btn lk-' + esc(l.type) + '" href="' + esc(l.url) + '" target="_blank" rel="noopener noreferrer" title="' + esc(l.url) + '">' +
      esc(l.label) + ' <span class="arr">↗</span></a>';
  }

  function lessonCardHTML(cell, tab) {
    if (!cell || cell.empty) return '';
    var links = cell.links || [];
    var previewHTML = '';
    if (cell.preview && cell.preview.length) {
      previewHTML = '<div class="l-preview' + (cell.more ? ' clamp' : '') + '">' +
        cell.preview.map(function (l) { return '<p>' + esc(l) + '</p>'; }).join('') + '</div>';
    } else if (cell.raw && !links.length) {
      previewHTML = '<div class="l-preview"><p>' + esc(cell.raw.slice(0, 90)) + '</p></div>';
    } else if (!cell.raw && !links.length) {
      previewHTML = '<div class="l-preview"><p>메모 없음</p></div>';
    }
    var linkHTML = links.length ? '<div class="l-links">' + links.map(linkBtnHTML).join('') + '</div>' : '';
    var moreHTML = '';
    if (cell.isLong || cell.more) {
      moreHTML = '<button class="more-btn" type="button" data-detail="' + esc(tab + '|' + cell.day + '|' + cell.period) + '">' +
        (cell.isLong ? '원문 전체 보기' : '더 보기') + ' <span class="tri">▾</span></button>';
    }
    var liveNow = activeSlotInfo(cell.iso, cell.start, cell.end);
    var nowBadge = liveNow ? '<span class="now-pill"><i class="now-dot"></i>진행 중</span>' : '';
    var nowBar = liveNow ? '<div class="now-bar" aria-hidden="true"><i class="now-bar-fill" style="width:' + liveNow.pct + '%"></i></div>' : '';
    return '<article class="lesson-card clickable' + (!cell.lines.length ? ' is-empty-note' : '') + (liveNow ? ' now' : '') + '" tabindex="0" role="button" ' +
      'data-detail="' + esc(tab + '|' + cell.day + '|' + cell.period) + '" aria-label="' + esc((cell.subject || '메모') + ' ' + cell.periodLabel + ' 자세히 보기') + '">' +
      '<div class="l-top"><span class="period">' + esc(cell.periodLabel) + '</span>' +
      (cell.time ? '<span class="time">' + esc(cell.time) + '</span>' : '') +
      badgeHTML(cell.subject || '메모', cell.base) + nowBadge + '</div>' +
      previewHTML + linkHTML + moreHTML + nowBar + '</article>';
  }

  /* 데스크톱 5열 주간 보드 — 시간표 슬롯(교시·점심시간)마다 한 행(row)을 만들고
     다섯 요일의 같은 슬롯을 CSS Grid의 같은 행에 나란히 놓아 가로선을 맞춘다.
     기록이 없는 칸은 연한 빈 슬롯(.slot-empty), 기록이 아예 없는 요일(휴일 등)은
     그 열 전체를 덮는 .col-empty 로 두어 아래 교시가 위로 당겨지지 않게 한다. */
  function boardHTML(wk) {
    var todayIso = state.todayIso;
    var dayHasAny = wk.dates.map(function (d, i) {
      return wk.entries.some(function (en) { return en.type === 'period' && en.cells[i] && !en.cells[i].empty; });
    });
    // 실제로 그릴 슬롯 행: 어느 요일엔가 기록이 있는 교시 + (뒤에 교시가 남아 있을 때만) 점심시간
    var rows = [];
    wk.entries.forEach(function (en, idx) {
      if (en.type === 'lunch') {
        var hasLater = wk.entries.slice(idx + 1).some(function (x) {
          return x.type === 'period' && x.cells.some(function (c, i) { return dayHasAny[i] && c && !c.empty; });
        });
        if (hasLater) rows.push(en);
      } else if (en.cells.some(function (c, i) { return dayHasAny[i] && c && !c.empty; })) {
        rows.push(en);
      }
    });
    var span = Math.max(1, rows.length);
    var parts = [];
    wk.dates.forEach(function (d, i) {
      var isToday = d.iso === todayIso;
      var pins = '';
      if (isToday) pins += '<span class="pin">오늘</span>';
      if (d.flag) pins += '<span class="pin hol">휴일</span>';
      parts.push('<div class="col-head' + (isToday ? ' today' : '') + '" data-col="' + i + '" style="grid-column:' + (i + 1) + ';grid-row:1">' +
        '<span class="dow">' + esc(d.dow) + '</span><span class="date">' + esc(d.md || '') + '</span>' + pins + '</div>');
      if (!dayHasAny[i]) {
        parts.push('<div class="col-empty" data-col="' + i + '" style="grid-column:' + (i + 1) + ';grid-row:2 / span ' + span + '">' +
          (d.flag ? '휴일 · 기록 없음' : '수업 기록 없음') + '</div>');
      }
    });
    rows.forEach(function (en, ri) {
      var r = ri + 2;
      if (en.type === 'lunch') {
        wk.dates.forEach(function (d, i) {
          if (!dayHasAny[i]) return;
          var lunchNow = activeSlotInfo(d.iso, en.start, en.end);
          parts.push('<div class="lunch-row lunch-slot' + (lunchNow ? ' now' : '') + '" data-col="' + i + '" data-slot="lunch" style="grid-column:' + (i + 1) + ';grid-row:' + r + '">점심시간' + (en.time ? ' ' + esc(en.time) : '') + (lunchNow ? ' · 진행 중' : '') + '</div>');
        });
        return;
      }
      wk.dates.forEach(function (d, i) {
        if (!dayHasAny[i]) return;
        var cell = en.cells[i];
        var pos = 'grid-column:' + (i + 1) + ';grid-row:' + r;
        if (cell && !cell.empty) {
          parts.push('<div class="slot' + (d.iso === todayIso ? ' today' : '') + '" data-col="' + i + '" data-slot="' + en.num + '" style="' + pos + '">' + lessonCardHTML(cell, wk.tab) + '</div>');
        } else {
          parts.push('<div class="slot slot-empty" data-col="' + i + '" data-slot="' + en.num + '" style="' + pos + '" aria-hidden="true"><span class="slot-empty-label">' + esc(en.label) + '</span></div>');
        }
      });
    });
    return '<div class="board">' + parts.join('') + '</div>';
  }

  function dayEntriesHTML(wk, dayIdx) {
    var hasAny = wk.entries.some(function (en) { return en.type === 'period' && en.cells[dayIdx] && !en.cells[dayIdx].empty; });
    if (!hasAny) {
      var flag = wk.dates[dayIdx] && wk.dates[dayIdx].flag;
      return '<div class="col-empty">' + (flag ? '휴일 · 기록 없음' : '수업 기록 없음') + '</div>';
    }
    function hasLessonAfter(startIdx) {
      for (var k = startIdx + 1; k < wk.entries.length; k++) {
        var en = wk.entries[k];
        if (en.type === 'period' && en.cells[dayIdx] && !en.cells[dayIdx].empty) return true;
      }
      return false;
    }
    var parts = [];
    wk.entries.forEach(function (en, idx) {
      if (en.type === 'lunch') {
        if (hasLessonAfter(idx)) {
          var lunchNow = activeSlotInfo((wk.dates[dayIdx] || {}).iso, en.start, en.end);
          parts.push('<div class="lunch-row' + (lunchNow ? ' now' : '') + '">점심시간' + (en.time ? ' ' + esc(en.time) : '') + (lunchNow ? ' · 진행 중' : '') + '</div>');
        }
        return;
      }
      var html = lessonCardHTML(en.cells[dayIdx], wk.tab);
      if (html) parts.push(html);
    });
    return parts.join('');
  }

  function weekPrepInfo() {
    var wk = state.week;
    var todayIdx = wk.dates.findIndex(function (d) { return d.iso === state.todayIso; });
    var scope = state.prepScope;
    if (scope === 'today' && todayIdx < 0) scope = 'week';
    var items = wk.prep.filter(function (p) { return scope === 'week' || p.day === todayIdx; });
    items.sort(function (a, b) { return (a.day - b.day) || (a.period - b.period); });
    return { scope: scope, todayIdx: todayIdx, items: items };
  }

  function todayCardHTML(wk) {
    var info = weekPrepInfo();
    var todayIdx = info.todayIdx;
    var scope = info.scope;
    var items = info.items;
    var remain = items.filter(function (it) { return !state.checks[it.id]; }).length;
    var kicker, title, metaFn;
    if (scope === 'today') {
      var d = wk.dates[todayIdx] || {};
      kicker = '오늘 · ' + (d.m ? d.m + '월 ' + d.d + '일 ' : '') + (d.dowFull || DOW_FULL[todayIdx] || '');
      title = '오늘 챙길 것';
      metaFn = function (p) { return p.periodLabel + (p.subject ? ' · ' + p.subject : ''); };
    } else {
      kicker = '이번 주 · ' + (wk.rangeLabel || wk.tab);
      title = '이번 주 챙길 것';
      metaFn = function (p) { return (p.dow || '') + ' ' + p.period + '교시' + (p.subject ? ' · ' + p.subject : ''); };
    }
    var todayBtn = '<button type="button" data-scope="today" class="' + (scope === 'today' ? 'on' : '') + '"' + (todayIdx < 0 ? ' disabled' : '') + '>오늘</button>';
    var weekBtn = '<button type="button" data-scope="week" class="' + (scope === 'week' ? 'on' : '') + '">이번 주</button>';
    var list = items.length ? '<div class="check-list">' + items.map(function (it) {
      var on = !!state.checks[it.id];
      return '<button type="button" class="check-item' + (on ? ' on' : '') + '" data-check="' + esc(it.id) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
        '<span class="check-box"><svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>' +
        '<span class="check-text">' + esc(it.text) + '</span>' +
        '<span class="check-meta">' + esc(metaFn(it)) + '</span></button>';
    }).join('') + '</div>' :
      '<div class="tc-empty"><span aria-hidden="true">✓</span> ' + (scope === 'today' ? '오늘은 따로 챙길 준비물이나 인쇄가 없어요' : '이번 주에는 따로 챙길 준비물이나 인쇄가 없어요') + '</div>';

    return '<section class="today-card" aria-label="챙길 것">' +
      '<div class="tc-head"><div><div class="tc-kicker">' + esc(kicker) + '</div>' +
      '<h2 class="tc-title">' + esc(title) + ' <span class="tc-count' + (remain === 0 ? ' zero' : '') + '" title="남은 항목">' + remain + '</span></h2></div>' +
      '<div class="seg">' + todayBtn + weekBtn + '</div></div>' + list + '</section>';
  }

  function renderWeek() {
    var el = $('#view-week');
    var wk = state.week;
    if (!wk) {
      el.innerHTML = '<div class="day-empty">' + (hasUrl() ? '주간 탭을 불러오는 중…' : '표시할 주간 탭이 없어요') + '</div>';
      return;
    }
    state.selectedDay = Math.max(0, Math.min(4, state.selectedDay || 0));
    var todayIso = state.todayIso;
    var todayIdx = wk.dates.findIndex(function (d) { return d.iso === todayIso; });
    if (state._lastTodayTab !== wk.tab) {
      state.selectedDay = todayIdx >= 0 ? todayIdx : 0;
      state._lastTodayTab = wk.tab;
    }
    var weekly = (state.tabs && state.tabs.weekly) || [];
    var idx = weekly.findIndex(function (w) { return w.name === wk.tab; });
    var newer = idx > 0 ? weekly[idx - 1] : null;
    var older = idx >= 0 && idx < weekly.length - 1 ? weekly[idx + 1] : null;

    var bar = '<div class="weekbar">' +
      '<button type="button" class="wk-nav" data-week="older" aria-label="이전 주" title="이전 주"' + (older ? '' : ' disabled') + '>' +
      '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M14.5 5.5 8 12l6.5 6.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
      '<button type="button" class="week-title" data-act="pick-week" aria-label="주간 탭 고르기"><strong>' + esc(wk.tab) + '</strong>' +
      '<span>' + esc(wk.rangeLabel || '') + '</span><i class="chev">▾</i></button>' +
      '<button type="button" class="wk-nav" data-week="newer" aria-label="다음 주" title="다음 주"' + (newer ? '' : ' disabled') + '>' +
      '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9.5 5.5 16 12l-6.5 6.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
      (todayIdx < 0 ? '<button type="button" class="today-jump" data-act="jump-today">오늘</button>' : '') +
      '</div>';

    var todayCard = todayCardHTML(wk);

    var dayTabs = '<div class="day-tabs" role="tablist" aria-label="요일">' + wk.dates.map(function (d, i) {
      var cls = 'day-tab' + (i === state.selectedDay ? ' on' : '');
      return '<button type="button" role="tab" aria-selected="' + (i === state.selectedDay ? 'true' : 'false') + '" class="' + cls + '" data-day="' + i + '">' +
        (d.iso === todayIso ? '<span class="dt-today">오늘</span>' : '') +
        '<span class="dt-dow">' + esc(d.dow) + '</span><span class="dt-date">' + esc(d.md || '') + '</span>' +
        (d.flag ? '<span class="dt-hol">휴일</span>' : '') + '</button>';
    }).join('') + '</div>';

    var board = boardHTML(wk);

    var sel = wk.dates[state.selectedDay] || {};
    var dayCaption = '<div class="day-caption">' + esc((sel.md ? (sel.m + '월 ' + sel.d + '일 ') : '') + (sel.dowFull || '')) +
      (sel.iso === todayIso ? '<span class="dc-today">오늘</span>' : '') + (sel.flag ? '<span class="dc-hol">휴일</span>' : '') + '</div>';
    var dayList = '<div class="day-list">' + dayCaption + dayEntriesHTML(wk, state.selectedDay) + '</div>';

    el.innerHTML = bar + todayCard + dayTabs + dayList + board;
  }

  function toggleCheck(btn) {
    var id = btn.getAttribute('data-check');
    if (!id) return;
    if (state.checks[id]) delete state.checks[id]; else state.checks[id] = true;
    saveLS(LS.checks, state.checks);
    var on = !!state.checks[id];
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    var card = btn.closest('.today-card');
    if (card) {
      var badge = card.querySelector('.tc-count');
      if (badge) {
        var remain = card.querySelectorAll('.check-item:not(.on)').length;
        badge.textContent = String(remain);
        badge.classList.toggle('zero', remain === 0);
      }
    }
  }

  function stepWeek(dir) {
    var weekly = (state.tabs && state.tabs.weekly) || [];
    var idx = weekly.findIndex(function (w) { return w.name === state.weekTab; });
    if (idx < 0) return;
    var t = dir === 'newer' ? weekly[idx - 1] : weekly[idx + 1];
    if (t) selectWeekTab(t.name);
  }

  function selectWeekTab(tab) {
    if (!tab || tab === state.weekTab) return Promise.resolve();
    if (state.weeks[tab]) {
      state.weekTab = tab; state.week = state.weeks[tab]; state._lastTodayTab = null;
      render(); updateHeader();
      return Promise.resolve();
    }
    if (!hasUrl()) return Promise.resolve();
    setRefreshBusy(true);
    return api('week', { tab: tab }, { timeout: 8000 }).then(function (w) {
      if (!w || !w.ok) throw new Error('탭을 읽지 못했어요');
      applyWeekResponse(w);
      state.lastSync = Date.now();
      state._lastTodayTab = null;
      persistCache(); render(); updateHeader();
    }).catch(function () {
      toast('그 주간 탭을 불러오지 못했어요');
    }).finally(function () { setRefreshBusy(false); });
  }

  function jumpToday() {
    chooseTodayTab().then(function (tab) {
      if (tab) {
        if (state.weeks[tab]) {
          state.weekTab = tab; state.week = state.weeks[tab]; state._lastTodayTab = null;
          render(); updateHeader();
        } else selectWeekTab(tab);
      }
    });
  }

  function openWeekPicker() {
    var weekly = (state.tabs && state.tabs.weekly) || [];
    if (!weekly.length) { toast('주간 탭 목록이 없어요'); return; }
    var html = '<div class="weeklist">' + weekly.map(function (w) {
      var p = state.weeks[w.name];
      var sub = p && p.rangeLabel ? p.rangeLabel : '';
      if (p && p.dates.some(function (d) { return d.iso === state.todayIso; })) sub = '이번 주' + (sub ? ' · ' + sub : '');
      return '<button type="button" class="weeklist-item' + (w.name === state.weekTab ? ' on' : '') + '" data-weekpick="' + esc(w.name) + '">' +
        '<span class="wl-name">' + esc(w.name) + '</span><span class="wl-sub">' + esc(sub) + '</span></button>';
    }).join('') + '</div>';
    openSheet('주간 탭 고르기 (' + weekly.length + '주)', html);
  }

  /* ───────────────────────── 상세 모달 · 직전 진도 ───────────────────────── */

  function findPrevLesson(tab, base) {
    if (!base) return null;
    var weekly = (state.tabs && state.tabs.weekly) || [];
    var names = weekly.map(function (w) { return w.name; });
    var idx = names.indexOf(tab);
    var older = idx >= 0 ? names.slice(idx + 1) : [];
    for (var i = 0; i < older.length; i++) {
      var wk = state.weeks[older[i]];
      if (!wk) continue;
      var cand = null;
      wk.entries.forEach(function (en) {
        if (en.type !== 'period') return;
        en.cells.forEach(function (c, di) {
          if (c && !c.empty && c.base === base && c.lines.length) {
            var d = wk.dates[di] || {};
            cand = { tab: older[i], md: d.md || '', dow: d.dow || '', periodLabel: en.label, line: (c.lines[0] || '').slice(0, 120) };
          }
        });
      });
      if (cand) return cand;
    }
    return null;
  }

  function openDetail(tab, day, period) {
    var wk = state.weeks[tab] || (state.week && state.week.tab === tab ? state.week : null);
    if (!wk) return;
    var entry = null;
    for (var i = 0; i < wk.entries.length; i++) {
      if (wk.entries[i].type === 'period' && wk.entries[i].num === period) { entry = wk.entries[i]; break; }
    }
    if (!entry) return;
    var cell = entry.cells[day];
    if (!cell || cell.empty) return;
    var date = wk.dates[day] || {};
    state._copyPayload = cell.raw || '';
    var prev = findPrevLesson(tab, cell.base);
    var prevHTML;
    if (prev) {
      prevHTML = '<div class="prev-box"><div class="pv-k"><span>' + esc(prev.tab) + '</span><span>' + esc(prev.md + ' ' + prev.dow) + '</span><span>' + esc(prev.periodLabel) + '</span></div>' +
        '<div class="pv-v">' + esc(prev.line) + '</div></div>';
    } else {
      var msg = state.bundle && state.bundle.loaded ? '이전 주에 같은 과목 기록이 없어요.' : '이전 주 기록을 불러오는 중이에요.';
      prevHTML = '<div class="prev-box empty"><div class="pv-k">' + (state.bundle && state.bundle.loaded ? '이전 기록 없음' : '불러오는 중') + '</div><div class="pv-v">' + msg + '</div></div>';
    }
    var html = '<div class="detail-meta">' + badgeHTML(cell.subject || '메모', cell.base) +
      '<span class="r-chip">' + esc(tab) + '</span><span class="r-chip">' + esc((date.md || '') + ' ' + (date.dow || '')) + '</span>' +
      '<span class="r-chip">' + esc(entry.label + (entry.time ? ' ' + entry.time : '')) + '</span></div>' +
      (cell.raw ? '<div class="detail-text">' + esc(cell.raw) + '</div>' : '<div class="detail-text">메모가 없어요.</div>') +
      (cell.links.length ? '<div class="detail-links">' + cell.links.map(linkBtnHTML).join('') + '</div>' : '') +
      (cell.prep.length ? '<div class="detail-section"><h3>챙길 것</h3><div class="prep-box">' +
        cell.prep.map(function (t) { return '<div class="prep-line">' + esc(t) + '</div>'; }).join('') + '</div></div>' : '') +
      '<div class="detail-section"><h3>직전 같은 과목 진도</h3>' + prevHTML + '</div>' +
      '<div class="detail-section"><button type="button" class="link-text-btn" data-act="copy-modal">📋 메모 전체 복사</button></div>';
    openSheet((cell.subject || '수업 메모') + ' · ' + entry.label, html);
  }

  function copyModal() {
    var text = state._copyPayload || '';
    if (!text) { toast('복사할 내용이 없어요'); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('복사했어요'); }).catch(function () { fallbackCopy(text); });
    } else fallbackCopy(text);
  }
  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
      toast('복사했어요');
    } catch (e) { toast('복사하지 못했어요'); }
  }

  /* ───────────────────────── 아이디어 보관함 ───────────────────────── */

  function collectIdeas() {
    var weekly = (state.tabs && state.tabs.weekly) || [];
    var order = weekly.map(function (w) { return w.name; });
    Object.keys(state.weeks).forEach(function (t) { if (order.indexOf(t) < 0) order.push(t); });
    var current = [], past = [];
    order.forEach(function (tab) {
      var wk = state.weeks[tab];
      if (!wk) return;
      wk.scraps.forEach(function (s) {
        if (tab === state.weekTab) current.push(s); else past.push(s);
      });
    });
    var plays = state.plays || [];
    return { current: current, past: past, plays: plays };
  }

  function ideaCardHTML(it) {
    var isPlay = it.kind === 'play';
    var src;
    if (isPlay) {
      src = '<span class="src-chip play">놀이수집</span>' + (it.source ? '<span class="src-chip">' + esc(it.source) + '</span>' : '');
    } else {
      src = '<span class="src-chip ' + (it.tab === state.weekTab ? 'week' : 'more') + '">' + esc(it.tab) + (it.tab === state.weekTab ? ' · 이번 주' : '') + '</span>' +
        '<span class="src-chip">스크랩 ' + esc(it.colName + it.row) + '</span>';
    }
    var title = isPlay ? it.name : it.title;
    var extra = isPlay ? [] : (it.lines || []).slice(1, 3);
    var key = isPlay ? ('play|' + it.id) : ('scrap|' + it.tab + '|' + it.row + '|' + it.col);
    var links = it.links || [];
    return '<article class="idea-card" tabindex="0" role="button" data-idea="' + esc(key) + '">' +
      '<div class="idea-top">' + src + '</div>' +
      '<h3 class="idea-title">' + esc(title) + '</h3>' +
      (extra.length ? '<div class="idea-text">' + extra.map(function (l) { return '<p>' + esc(l) + '</p>'; }).join('') + '</div>' : '') +
      (links.length ? '<div class="idea-foot">' + links.map(linkBtnHTML).join('') + '</div>' : '') +
      '</article>';
  }

  function renderIdeas() {
    var el = $('#view-ideas');
    var all = collectIdeas();
    var f = state.ideaFilter;
    var list;
    if (f === 'week') list = all.current;
    else if (f === 'past') list = all.past;
    else if (f === 'play') list = all.plays;
    else list = all.current.concat(all.past, all.plays);
    var chips = [
      ['all', '전체', all.current.length + all.past.length + all.plays.length],
      ['week', '이번 주 스크랩', all.current.length],
      ['past', '지난 스크랩', all.past.length],
      ['play', '놀이수집', all.plays.length]
    ];
    var head = '<div class="view-head"><h2>아이디어 보관함</h2><p>시트 오른쪽 스크랩(G~M열)과 놀이수집 탭을 모았어요</p></div>';
    var chipHTML = '<div class="chips">' + chips.map(function (c) {
      return '<button type="button" class="chip' + (f === c[0] ? ' on' : '') + '" data-chip="' + c[0] + '">' + esc(c[1]) + '<span class="n">' + c[2] + '</span></button>';
    }).join('') + '</div>';
    var body;
    if (!list.length) {
      body = '<div class="ideas-empty">아직 모은 아이디어가 없어요.<br>시트 오른쪽(G~M열)이나 놀이수집 탭에 적어 두면 여기에 모여요.' +
        (state._bundleLoading ? '<br><br>주간 스크랩을 불러오는 중이에요…' : '') + '</div>';
    } else {
      var shown = list.slice(0, state.ideaLimit);
      body = '<div class="idea-grid">' + shown.map(ideaCardHTML).join('') + '</div>' +
        (list.length > shown.length ? '<button type="button" class="load-more" data-act="ideas-more">더 보기 (' + (list.length - shown.length) + '개)</button>' : '');
    }
    el.innerHTML = head + chipHTML + body;
  }

  function openIdeaKey(key) {
    if (!key) return;
    var parts = key.split('|');
    if (parts[0] === 'play') {
      var pid = parts.slice(1).join('|');
      var p = (state.plays || []).filter(function (x) { return x.id === pid; })[0];
      if (p) openIdeaItem(p);
      return;
    }
    if (parts[0] === 'scrap') {
      var tab = parts[1], row = +parts[2], col = +parts[3];
      var wk = state.weeks[tab];
      if (!wk) return;
      var s = wk.scraps.filter(function (x) { return x.row === row && x.col === col; })[0];
      if (s) openIdeaItem(s);
    }
  }

  function openIdeaItem(it) {
    var isPlay = it.kind === 'play';
    var title = isPlay ? it.name : it.title;
    var kicker = isPlay ? ('놀이수집' + (it.source ? ' · ' + it.source : '')) : (it.tab + ' · 스크랩 ' + it.colName + it.row);
    var bodyText = isPlay ? it.raw : it.raw;
    state._copyPayload = bodyText;
    var html = '<div class="detail-meta"><span class="r-chip ' + (isPlay ? 'kind-play' : 'kind-scrap') + '">' + (isPlay ? '놀이수집' : '아이디어 스크랩') + '</span>' +
      '<span class="r-chip">' + esc(kicker) + '</span></div>' +
      '<div class="detail-text">' + esc(bodyText) + '</div>' +
      ((it.links && it.links.length) ? '<div class="detail-links">' + it.links.map(linkBtnHTML).join('') + '</div>' : '') +
      '<div class="detail-section"><button type="button" class="link-text-btn" data-act="copy-modal">📋 전체 복사</button></div>';
    openSheet(title, html);
  }

  /* ───────────────────────── 검색 ───────────────────────── */

  function getSearchIndex() {
    if (state._index) return state._index;
    var weekly = (state.tabs && state.tabs.weekly) || [];
    var keys = [];
    weekly.forEach(function (w) { if (state.weeks[w.name]) keys.push(w.name); });
    Object.keys(state.weeks).forEach(function (t) { if (keys.indexOf(t) < 0) keys.push(t); });
    var items = [];
    keys.forEach(function (tab, order) {
      var wk = state.weeks[tab];
      if (!wk) return;
      wk.entries.forEach(function (en) {
        if (en.type !== 'period') return;
        en.cells.forEach(function (c, di) {
          if (!c || c.empty) return;
          var d = wk.dates[di] || {};
          items.push({
            kind: 'lesson', tab: tab, order: order, day: di, period: en.num, periodLabel: en.label, time: en.time,
            dateMD: d.md || '', dow: d.dow || DOW[di], subject: c.subject, base: c.base, text: c.raw,
            lines: c.lines, links: c.links,
            hay: (tab + ' ' + (d.md || '') + ' ' + (d.dow || DOW[di]) + ' ' + en.label + ' ' + c.search).toLowerCase()
          });
        });
      });
      wk.scraps.forEach(function (s) {
        items.push({
          kind: 'scrap', tab: tab, order: order, scrap: s, subject: '', base: '', text: s.raw, lines: s.lines, links: s.links,
          hay: (tab + ' ' + s.search).toLowerCase()
        });
      });
    });
    (state.plays || []).forEach(function (p) {
      items.push({ kind: 'play', tab: '놀이수집', order: 99999, play: p, subject: '', base: '', text: p.raw, lines: [p.name], links: p.links, hay: p.search });
    });
    state._index = { items: items, weekCount: keys.length, builtAt: Date.now() };
    return state._index;
  }

  function highlightText(text, tokens) {
    var toks = tokens.filter(Boolean).map(function (t) { return t.toLowerCase(); });
    if (!toks.length) return esc(text);
    var lower = String(text).toLowerCase();
    var out = '', i = 0, guard = 0;
    while (i < text.length && guard++ < 500) {
      var best = -1, bl = 0;
      for (var k = 0; k < toks.length; k++) {
        var p = lower.indexOf(toks[k], i);
        if (p >= 0 && (best < 0 || p < best)) { best = p; bl = toks[k].length; }
      }
      if (best < 0) { out += esc(text.slice(i)); break; }
      out += esc(text.slice(i, best)) + '<mark>' + esc(text.slice(best, best + bl)) + '</mark>';
      i = best + bl;
    }
    return out;
  }

  function snippetWithMark(text, tokens, radius) {
    radius = radius || 52;
    var flat = String(text || '').replace(/\s+/g, ' ').trim();
    if (!flat) return '';
    var lower = flat.toLowerCase(), pos = -1;
    tokens.forEach(function (t) { var p = lower.indexOf(t); if (p >= 0 && (pos < 0 || p < pos)) pos = p; });
    if (pos < 0) {
      var s0 = flat.slice(0, radius * 2);
      return highlightText(s0, tokens) + (flat.length > radius * 2 ? '…' : '');
    }
    var start = Math.max(0, pos - radius);
    var end = Math.min(flat.length, pos + Math.round(radius * 1.8));
    var s = (start > 0 ? '… ' : '') + flat.slice(start, end) + (end < flat.length ? ' …' : '');
    return highlightText(s, tokens);
  }

  function tokenize(q) {
    return String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  }

  function scoreItem(it, tokens) {
    var score = 0;
    var subj = String(it.subject || '').toLowerCase();
    var text = String(it.text || '').toLowerCase();
    var tab = String(it.tab || '').toLowerCase();
    var linkUrls = (it.links || []).map(function (l) { return l.url.toLowerCase(); }).join(' ');
    tokens.forEach(function (t) {
      if (subj && subj.indexOf(t) >= 0) score += 6;
      if (text.indexOf(t) >= 0) score += 3;
      if (tab.indexOf(t) >= 0) score += 2;
      if (linkUrls.indexOf(t) >= 0) score += 2;
      score += 1;
    });
    if (it.kind === 'lesson') score += 1;
    return score;
  }

  function runSearch(q) {
    var tokens = tokenize(q);
    var idx = getSearchIndex();
    var t0 = performance.now();
    var results = idx.items.filter(function (it) {
      for (var i = 0; i < tokens.length; i++) if (it.hay.indexOf(tokens[i]) < 0) return false;
      return true;
    });
    results.sort(function (a, b) {
      var sa = scoreItem(a, tokens), sb = scoreItem(b, tokens);
      if (sb !== sa) return sb - sa;
      if (a.order !== b.order) return a.order - b.order;
      return ((a.day || 0) - (b.day || 0)) || ((a.period || 0) - (b.period || 0));
    });
    var ms = performance.now() - t0;
    return { results: results, tokens: tokens, ms: ms };
  }

  function indexNote() {
    var idx = getSearchIndex();
    if (state._bundleLoading) return '인덱스 불러오는 중…';
    if (state.bundle && state.bundle.loaded) return '전체 ' + (state.bundle.included || idx.weekCount) + '주 인덱스';
    return '최근 ' + idx.weekCount + '주 인덱스';
  }

  function ensureSearchSkeleton() {
    var el = $('#view-search');
    if (el.getAttribute('data-ready') === '1') return;
    el.setAttribute('data-ready', '1');
    el.innerHTML = '<div class="search-wrap">' +
      '<div class="search-box">' +
      '<svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="m16 16 4.5 4.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>' +
      '<input id="searchInput" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" spellcheck="false" placeholder="과목·활동·링크·교구 검색 (예: 분수, 인쇄, 놀이)" aria-label="통합 검색">' +
      '<button class="search-clear" type="button" id="searchClear" aria-label="검색어 지우기" hidden>✕</button>' +
      '</div>' +
      '<div class="search-meta" id="searchMeta"></div>' +
      '<div id="searchBody"></div>' +
      '</div>';
    var input = $('#searchInput');
    input.addEventListener('input', function () {
      state.searchQuery = input.value;
      state.searchShown = 40;
      renderSearchResults();
      var qv = input.value.trim();
      clearTimeout(state._recTimer);
      if (qv.length >= 2) {
        state._recTimer = setTimeout(function () { addRecentSearch(qv); }, 1000);
      }
    });
    $('#searchClear').addEventListener('click', function () {
      input.value = ''; state.searchQuery = ''; state.searchShown = 40;
      renderSearchResults(); input.focus();
    });
  }

  function addRecentSearch(q) {
    var list = state.recentSearches || [];
    var lower = q.toLowerCase();
    list = list.filter(function (x) { return String(x).toLowerCase() !== lower; });
    list.unshift(q);
    state.recentSearches = list.slice(0, 8);
    saveLS(LS.recent, state.recentSearches);
  }

  function resultHTML(it, tokens) {
    var isLesson = it.kind === 'lesson';
    var chips = [];
    if (isLesson) {
      chips.push('<span class="r-chip">' + esc(it.tab) + '</span>');
      if (it.dateMD) chips.push('<span class="r-chip">' + esc(it.dateMD + ' ' + it.dow) + '</span>');
      chips.push('<span class="r-chip">' + esc(it.periodLabel + (it.time ? ' ' + it.time : '')) + '</span>');
      if (it.subject) chips.push(badgeHTML(it.subject, it.base));
    } else if (it.kind === 'scrap') {
      chips.push('<span class="r-chip kind-scrap">스크랩</span><span class="r-chip">' + esc(it.tab) + '</span>');
    } else {
      chips.push('<span class="r-chip kind-play">놀이수집</span>' + (it.play.source ? '<span class="r-chip">' + esc(it.play.source) + '</span>' : ''));
    }
    var lineText;
    if (isLesson) lineText = (it.lines && it.lines.length) ? it.lines.join(' · ') : ((it.links && it.links[0]) ? it.links[0].url : '');
    else if (it.kind === 'play') lineText = (it.play.name + (it.play.linkRaw ? ' — ' + it.play.linkRaw : ''));
    else lineText = it.text;
    var snip = snippetWithMark(lineText, tokens, 52);
    var links = (it.links || []).slice(0, 4).map(linkBtnHTML).join('');
    var foot;
    if (isLesson) {
      var dkey = esc(it.tab + '|' + it.day + '|' + it.period);
      foot = '<button type="button" class="link-text-btn" data-goto="' + dkey + '">이 주 보기 →</button>' +
        '<button type="button" class="link-text-btn muted" data-detail="' + dkey + '">원문 보기</button>';
    } else if (it.kind === 'scrap') {
      var skey = esc('scrap|' + it.tab + '|' + it.scrap.row + '|' + it.scrap.col);
      foot = '<button type="button" class="link-text-btn" data-idea="' + skey + '">아이디어에서 보기 →</button>';
    } else {
      foot = '<button type="button" class="link-text-btn" data-idea="' + esc('play|' + it.play.id) + '">아이디어에서 보기 →</button>';
    }
    return '<article class="result">' +
      '<div class="r-top">' + chips.join('') + '</div>' +
      (snip ? '<div class="r-snippet">' + snip + '</div>' : '') +
      (links ? '<div class="l-links">' + links + '</div>' : '') +
      '<div class="r-foot">' + foot + '</div></article>';
  }

  function renderSearchResults() {
    ensureSearchSkeleton();
    var meta = $('#searchMeta'), body = $('#searchBody'), input = $('#searchInput'), clearBtn = $('#searchClear');
    if (!meta || !body) return;
    if (input && input.value !== state.searchQuery) input.value = state.searchQuery;
    if (clearBtn) clearBtn.hidden = !state.searchQuery;
    var q = String(state.searchQuery || '').trim();
    var idx = getSearchIndex();

    if (!q) {
      meta.innerHTML = '<span>검색 범위 ' + idx.weekCount + '주 · ' + idx.items.length + '개 항목</span><span><b>' + esc(indexNote()) + '</b></span>';
      var panel = '';
      if (!idx.items.length) {
        panel = '<div class="results-empty">검색 인덱스를 준비하는 중이에요…<br>잠시 뒤 다시 열어보세요.</div>';
      } else {
        panel = '<div class="q-panel"><h3>빠른 검색</h3><div class="q-chips">' +
          QUICK_WORDS.map(function (w) { return '<button type="button" class="chip" data-q="' + esc(w) + '">' + esc(w) + '</button>'; }).join('') +
          '</div></div>';
        if (state.recentSearches && state.recentSearches.length) {
          panel += '<div class="q-panel" style="margin-top:10px"><h3>최근 검색어</h3><div class="q-chips">' +
            state.recentSearches.map(function (w) { return '<button type="button" class="chip" data-q="' + esc(w) + '">' + esc(w) + '</button>'; }).join('') +
            '</div></div>';
        }
        panel += '<div class="results-empty" style="padding-top:22px">과목·활동·교구·링크 주소 어디에 있어도 찾아요.<br>모든 주간 탭을 이 기기에서 0.01초 만에 검색해요.</div>';
      }
      body.innerHTML = panel;
      return;
    }

    var res = runSearch(q);
    var secText = Math.max(0.01, res.ms / 1000).toFixed(2) + '초';
    meta.innerHTML = '<span><b>' + secText + '</b> 로컬 즉시 검색 · ' + res.results.length + '건</span><span>' + esc(indexNote()) + '</span>';
    if (!res.results.length) {
      body.innerHTML = '<div class="results-empty">‘' + esc(q) + '’에 대한 결과가 없어요.<br>다른 낱말이나 더 짧은 낱말로 찾아보세요.</div>';
      return;
    }
    var shown = res.results.slice(0, state.searchShown || 40);
    body.innerHTML = '<div class="results">' + shown.map(function (it) { return resultHTML(it, res.tokens); }).join('') + '</div>' +
      (res.results.length > shown.length ? '<button type="button" class="load-more" data-act="search-more">결과 더 보기 (' + Math.min(40, res.results.length - shown.length) + '개)</button>' : '');
  }

  function gotoLesson(tab, day, period) {
    var wk = state.weeks[tab];
    if (!wk) { toast('그 주의 기록을 불러오지 못했어요'); return; }
    state.weekTab = tab; state.week = wk; state.selectedDay = day; state._lastTodayTab = tab;
    state.view = 'week';
    render();
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
  }

  /* ───────────────────────── 설정 모달 ───────────────────────── */

  function normalizeUrlInput(raw) {
    var s = String(raw || '').trim().replace(/^['"]|['"]$/g, '');
    var m = /[#?&]s=([^&]+)/.exec(s);
    if (m) { try { s = decodeURIComponent(m[1]); } catch (e) { s = m[1]; } }
    return s.trim();
  }

  function openSettings(focusId) {
    var url = state.settings.url || '';
    var sheetUrl = state.settings.sheetUrl || '';
    var html = '<div class="field"><label for="gasUrl">Apps Script 웹 앱 주소 (/exec)</label>' +
      '<input id="gasUrl" type="url" inputmode="url" spellcheck="false" autocomplete="off" placeholder="https://script.google.com/macros/s/…/exec" value="' + esc(url) + '"></div>' +
      '<div class="field"><label for="sheetUrl">구글 시트 원본 주소 (선택 · 바로 열기용)</label>' +
      '<input id="sheetUrl" type="url" inputmode="url" spellcheck="false" autocomplete="off" placeholder="https://docs.google.com/spreadsheets/d/…" value="' + esc(sheetUrl) + '"></div>' +
      '<div class="btn-row"><button type="button" class="btn-primary" id="settingsSave">저장하고 연결 확인</button>' +
      '<button type="button" class="btn-ghost" id="settingsDemo">' + (url ? '연결 해제하고 데모 보기' : '데모 데이터로 보기') + '</button></div>' +
      '<div class="conn-status" id="connStatus"></div>' +
      '<div class="settings-note"><b>연결 방법</b><br>' +
      '1. 수업일지 시트 → <b>확장 프로그램 → Apps Script</b> → 새 프로젝트 이름을 <code>class-log</code> 로 정하고 <code>Code.gs</code> 전체를 붙여넣기<br>' +
      '2. <b>배포 → 새 배포 → 웹 앱</b> · 실행: 나 · 액세스: 모든 사용자 → <code>/exec</code> 주소 복사<br>' +
      '3. 위 칸에 붙여넣고 <b>저장하고 연결 확인</b>. 주소는 이 기기에만 저장돼요.<br>' +
      '주소 끝에 <code>#s=주소</code> 를 붙여 열거나, 시트를 고치면 10초 안에 자동 반영돼요.</div>' +
      '<div class="settings-meta"><span>수업일지 v' + VERSION + ' · ' + (url ? '실시간 연결' : '데모 모드') + '</span><span>' + (state.tabs && state.tabs.weekly ? state.tabs.weekly.length + '주간 탭' : '') + '</span></div>';
    openSheet('연결 설정', html);
    $('#settingsSave').addEventListener('click', function () { saveAndConnect($('#gasUrl').value, $('#sheetUrl').value); });
    $('#settingsDemo').addEventListener('click', disconnectToDemo);
    ['#gasUrl', '#sheetUrl'].forEach(function (sel) {
      $(sel).addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); saveAndConnect($('#gasUrl').value, $('#sheetUrl').value); }
      });
    });
    if (focusId) {
      var fEl = $(focusId);
      if (fEl) setTimeout(function () { fEl.focus(); }, 60);
    }
  }

  function saveAndConnect(rawGas, rawSheet) {
    var sheetUrl = String(rawSheet || '').trim().replace(/^['"]|['"]$/g, '');
    if (sheetUrl && !/^https:\/\/docs\.google\.com\/spreadsheets\//.test(sheetUrl)) {
      setConn('err', '구글 시트 주소 형식이 올바르지 않아요.\ndocs.google.com/spreadsheets/… 로 시작하는 주소를 넣어 주세요.');
      return;
    }
    state.settings.sheetUrl = sheetUrl;
    saveSettings();
    updateHeader();
    var gasTrim = String(rawGas || '').trim();
    if (!gasTrim) {
      setConn('ok', sheetUrl ? '구글 시트 원본 주소를 저장했어요. 상단 시트 버튼으로 바로 열 수 있어요.' : '구글 시트 원본 주소를 비웠어요.');
      toast(sheetUrl ? '시트 주소를 저장했어요' : '시트 주소를 지웠어요');
      setTimeout(function () { if (!$('#overlay').hidden) closeSheet(); }, 650);
      return;
    }
    connectUrl(gasTrim);
  }

  function openOriginalSheet() {
    var s = state.settings && state.settings.sheetUrl;
    if (s) {
      window.open(s, '_blank', 'noopener,noreferrer');
      return;
    }
    openSettings('#sheetUrl');
    toast('설정에서 구글 시트 원본 주소를 먼저 넣어 주세요');
  }

  function setConn(type, msg) {
    var el = $('#connStatus');
    if (!el) return;
    el.className = 'conn-status show ' + type;
    el.textContent = msg;
  }

  function resetForUrl(url, forceLive) {
    state.settings.url = url;
    if (forceLive) state.settings.live = true;
    saveSettings();
    state.live = state.settings.live !== false;
    state.tabs = null; state.weeks = {}; state.plays = [];
    state.week = null; state.weekTab = null; state.rev = null;
    state.bundle = { loaded: false, rev: null, total: 0, included: 0, at: 0 };
    state.connError = null; state._index = null; state.lastSync = 0; state._lastTodayTab = null;
    cacheLoadFor(url);
    var tab = pickCachedTodayTab();
    if (tab) { state.weekTab = tab; state.week = state.weeks[tab]; }
  }

  function connectUrl(raw) {
    var url = normalizeUrlInput(raw);
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) {
      setConn('err', '주소 형식이 올바르지 않아요.\nscript.google.com/macros/s/…/exec 로 끝나는 웹 앱 주소를 넣어 주세요.');
      return;
    }
    setConn('work', '연결 확인 중…');
    var t0 = performance.now();
    apiRaw(url, 'ping', null, { timeout: 7000 }).then(function (ping) {
      if (!ping || !ping.ok) throw new Error((ping && (ping.message || ping.error)) || '응답이 올바르지 않아요');
      var ms = Math.round(performance.now() - t0);
      var same = url === state.settings.url;
      resetForUrl(url, true);
      var live = $('#liveToggle'); if (live) live.checked = true;
      setConn('ok', '연결됐어요 · 응답 ' + ms + 'ms · 버전 ' + (ping.version || '-') + (same && state.week ? '\n저장된 캐시로 바로 보여주고 있어요' : ''));
      toast('연결됐어요');
      render(); updateHeader();
      setTimeout(function () { if (!$('#overlay').hidden) closeSheet(); }, 650);
      refreshLive({ initial: true });
    }).catch(function (err) {
      setConn('err', '연결하지 못했어요: ' + ((err && err.message) || err) + '\n주소와 배포 권한(액세스: 모든 사용자)을 확인해 주세요.');
    });
  }

  function disconnectToDemo() {
    state.settings.url = '';
    saveSettings();
    state.live = state.settings.live !== false;
    state.connError = null;
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    initDemo();
    closeSheet();
    render();
    updateHeader();
    toast('데모 데이터로 보는 중이에요');
  }

  /* ───────────────────────── 화면 전환 · 렌더 ───────────────────────── */

  function setView(view) {
    if (view !== 'week' && view !== 'ideas' && view !== 'search') return;
    state.view = view;
    render();
  }

  function render() {
    $$('.nav-btn').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-view') === state.view); });
    $$('.view').forEach(function (v) { v.classList.toggle('on', v.id === 'view-' + state.view); });
    updateHeader();
    if (state.view === 'week') renderWeek();
    else if (state.view === 'ideas') renderIdeas();
    else if (state.view === 'search') { ensureSearchSkeleton(); renderSearchResults(); }
  }

  /* ───────────────────────── 이벤트 ───────────────────────── */

  function onClick(e) {
    if (e.target.closest('[data-close]')) { closeSheet(); return; }
    var nav = e.target.closest('[data-view]');
    if (nav) { setView(nav.getAttribute('data-view')); return; }
    if (e.target.closest('#openSheetBtn')) { openOriginalSheet(); return; }
    if (e.target.closest('#refreshBtn')) { manualRefresh(); return; }
    if (e.target.closest('#settingsBtn')) { openSettings(); return; }
    if (e.target.closest('a')) return; // 링크는 기본 동작

    var check = e.target.closest('[data-check]');
    if (check) { toggleCheck(check); return; }
    var scope = e.target.closest('[data-scope]');
    if (scope) { state.prepScope = scope.getAttribute('data-scope'); renderWeek(); return; }
    var dayBtn = e.target.closest('[data-day]');
    if (dayBtn) { state.selectedDay = +dayBtn.getAttribute('data-day'); renderWeek(); return; }
    var wkBtn = e.target.closest('[data-week]');
    if (wkBtn) { stepWeek(wkBtn.getAttribute('data-week')); return; }
    if (e.target.closest('[data-act="pick-week"]')) { openWeekPicker(); return; }
    if (e.target.closest('[data-act="jump-today"]')) { jumpToday(); return; }

    var wp = e.target.closest('[data-weekpick]');
    if (wp) { var wt = wp.getAttribute('data-weekpick'); closeSheet(); selectWeekTab(wt); return; }

    var detail = e.target.closest('[data-detail]');
    if (detail) {
      var dp = detail.getAttribute('data-detail').split('|');
      openDetail(dp[0], +dp[1], +dp[2]);
      return;
    }
    var idea = e.target.closest('[data-idea]');
    if (idea) { openIdeaKey(idea.getAttribute('data-idea')); return; }

    var chip = e.target.closest('[data-chip]');
    if (chip) { state.ideaFilter = chip.getAttribute('data-chip'); state.ideaLimit = 24; renderIdeas(); return; }
    if (e.target.closest('[data-act="ideas-more"]')) { state.ideaLimit += 24; renderIdeas(); return; }

    var goto = e.target.closest('[data-goto]');
    if (goto) { var gp = goto.getAttribute('data-goto').split('|'); gotoLesson(gp[0], +gp[1], +gp[2]); return; }

    if (e.target.closest('[data-act="copy-modal"]')) { copyModal(); return; }
    if (e.target.closest('[data-act="clear-recent"]')) { state.recentSearches = []; saveLS(LS.recent, []); renderSearchResults(); return; }
    if (e.target.closest('[data-act="search-more"]')) { state.searchShown += 40; renderSearchResults(); return; }
    if (e.target.closest('[data-act="reindex"]')) { state.bundle = { loaded: false, rev: null }; state._index = null; ensureBundle(); renderSearchResults(); return; }

    var qchip = e.target.closest('[data-q]');
    if (qchip) {
      var qv = qchip.getAttribute('data-q');
      state.searchQuery = qv; state.searchShown = 40;
      ensureSearchSkeleton();
      var inp = $('#searchInput'); if (inp) { inp.value = qv; inp.focus(); }
      addRecentSearch(qv);
      renderSearchResults();
      return;
    }
  }

  function onChange(e) {
    if (e.target && e.target.id === 'liveToggle') {
      state.live = !!e.target.checked;
      state.settings.live = state.live;
      saveSettings();
      updateHeader();
      if (state.live && hasUrl()) { _lastTickAt = 0; liveTick(); toast('10초마다 새 내용을 확인할게요'); }
      else if (hasUrl()) toast('실시간 자동 반영을 껐어요');
    }
  }

  function onKey(e) {
    if (e.key === 'Escape' && !$('#overlay').hidden) { closeSheet(); return; }
    if ((e.key === 'Enter' || e.key === ' ') && e.target && e.target.matches) {
      if (e.target.matches('.lesson-card[data-detail]')) {
        e.preventDefault();
        var dp = e.target.getAttribute('data-detail').split('|');
        openDetail(dp[0], +dp[1], +dp[2]);
      } else if (e.target.matches('.idea-card[data-idea]')) {
        e.preventDefault();
        openIdeaKey(e.target.getAttribute('data-idea'));
      }
    }
  }

  function manualRefresh() {
    if (!hasUrl()) { refreshDemo(); return; }
    var btn = $('#refreshBtn');
    if (btn) btn.classList.add('spin');
    refreshLive({ manual: true }).then(function () { toast('새로 불러왔어요'); })
      .finally(function () { setTimeout(function () { if (btn) btn.classList.remove('spin'); }, 350); });
  }

  function applyHashUrl() {
    var s = '';
    var m = /#s=([^&]+)/.exec(location.hash || '');
    if (m) { try { s = decodeURIComponent(m[1]); } catch (e) { s = m[1]; } }
    if (!s) {
      try { s = new URLSearchParams(location.search).get('s') || ''; } catch (e) {}
    }
    s = String(s || '').trim();
    if (s && /^https:\/\//.test(s) && s !== state.settings.url) {
      resetForUrl(s, true);
      return true;
    }
    return false;
  }

  function bindEvents() {
    document.addEventListener('click', onClick);
    document.addEventListener('change', onChange);
    document.addEventListener('keydown', onKey);
    window.addEventListener('hashchange', function () {
      if (applyHashUrl()) { render(); refreshLive({ initial: true }); }
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && hasUrl() && state.live) liveTick();
    });
  }

  /* ───────────────────────── 부팅 ───────────────────────── */

  function boot() {
    state.settings = getSettings();
    state.live = state.settings.live !== false;
    state.todayIso = ymd(new Date());
    state.checks = loadLS(LS.checks, {}) || {};
    state.recentSearches = loadLS(LS.recent, []) || [];

    var hashApplied = applyHashUrl();
    if (!hashApplied && state.settings.url) resetForUrl(state.settings.url, false);
    if (!state.settings.url) initDemo();
    bindEvents();
    render();

    if (hasUrl()) refreshLive({ initial: true });
    else { state.lastSync = Date.now(); updateSyncUI(); }

    var lastMinuteMark = ymd(new Date()) + '|' + nowMinutes();
    setInterval(function () {
      updateSyncUI();
      var todayNow = ymd(new Date());
      var mark = todayNow + '|' + nowMinutes();
      if (mark !== lastMinuteMark) {
        lastMinuteMark = mark;
        state.todayIso = todayNow;
        if (state.view === 'week' && $('#overlay').hidden) renderWeek();
      }
    }, 1000);
    setInterval(liveTick, 10000);

    if (!window.__CLASSLOG_SINGLE__ && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('./sw.js').catch(function () {});
      });
    }
  }

  /* 테스트용 노출 (파서 단위 검증) */
  window.ClassLog = {
    version: VERSION,
    parseWeek: parseWeek, parsePlay: parsePlay, parseScraps: parseScraps, extractLinks: extractLinks,
    extractPrep: extractPrep, cleanScrapNoise: cleanScrapNoise, buildTextInfo: buildTextInfo,
    classifyLink: classifyLink, parseDateCell: parseDateCell, normalizeRaw: normalizeRaw,
    buildDemoData: buildDemoData, tabNameFor: tabNameFor, mondayOf: mondayOf,
    getState: function () { return state; },
    render: render, setView: setView, selectWeekTab: selectWeekTab, openDetail: openDetail
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
