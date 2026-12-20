#!/usr/bin/env python3
"""apps-script/Code.gs 를 브라우저 샌드박스에서 가짜 Google 서비스로 실행해 검증한다.

검증: ping / tabs / week(탭 1개만 읽기) / tab 생략 시 오늘 주간 탭 선택 / bundle 캐시 / onEdit·Drive 수정시각 rev 갱신 / JSONP / 오류 처리.
"""
import json, os, sys, threading, functools, http.server, socketserver
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
WORKSPACE = os.path.dirname(os.path.dirname(ROOT))


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


MOCK_JS = r"""
(code) => {
  const calls = [];
  const store = {};
  const cache = {};
  let driveTs = Date.UTC(2026, 11, 1, 0, 0, 0);

  function mkGrid(dates, note, scrap) {
    const g = [];
    g.push(['', 'FALSE', 'FALSE', 'FALSE', 'FALSE', 'FALSE']);
    g.push(['', dates[0], dates[1], dates[2], dates[3], dates[4], '', '링크삽입 기능\n메모삽입 기능']);
    g.push(['1교시\n\n09:00\nㅣ\n09:40', '국어', '수학', '', '', '']);
    g.push(['', note, '', '', '', '', '', scrap]);
    g.push(['점심시간\n\n13:00\nㅣ\n13:50', '점심시간']);
    g.push(['2교시\n\n13:50\nㅣ\n14:30', '창체', '', '', '', '']);
    g.push(['', '창체 활동', '', '', '', '']);
    return g;
  }
  const sheets = {
    '26.12(5주)': mkGrid(['2026. 12. 28', '2026. 12. 29', '2026. 12. 30', '2026. 12. 31', '2027. 1. 1'], '다음 주 수업', '다음 주 스크랩'),
    '26.12(4주)': mkGrid(['2026. 12. 21', '2026. 12. 22', '2026. 12. 23', '2026. 12. 24', '2026. 12. 25'], '이번 주 수업', '이번 주 스크랩'),
    '26.12(3주)': mkGrid(['2026. 12. 14', '2026. 12. 15', '2026. 12. 16', '2026. 12. 17', '2026. 12. 18'], '지난 주 수업', '지난 주 스크랩'),
    '놀이수집': [['놀이명', '링크', '출처'], ['모의 놀이', 'https://play.example/mock', '모의 출처']],
    '휴일목록': [['날짜', '요일', '공휴일 명칭']]
  };
  const sheetObjs = Object.keys(sheets).map(n => ({
    getName: () => n,
    getRange: (a1) => ({ getValues: () => { calls.push({ sheet: n, a1: a1 }); return sheets[n]; } })
  }));
  let sheetUrl = 'https://docs.google.com/spreadsheets/d/mock-sheet-id/edit#gid=0';
  const ss = {
    getId: () => 'mock-spreadsheet',
    getUrl: () => sheetUrl,
    getSheets: () => sheetObjs,
    getSheetByName: (n) => sheetObjs.find(s => s.getName() === n) || null
  };
  const SpreadsheetApp = { getActiveSpreadsheet: () => ss };
  const DriveApp = { getFileById: () => ({ getLastUpdated: () => new Date(driveTs) }) };
  const PropertiesService = { getScriptProperties: () => ({
    getProperty: k => (k in store ? store[k] : null),
    setProperty: (k, v) => { store[k] = String(v); },
    delete: k => { delete store[k]; }
  }) };
  const CacheService = { getScriptCache: () => ({
    get: k => (k in cache ? cache[k] : null),
    put: (k, v, ttl) => { cache[k] = String(v); },
    getAll: keys => { const o = {}; keys.forEach(k => { if (k in cache) o[k] = cache[k]; }); return o; }
  }) };
  const ContentService = {
    MimeType: { JSON: 'JSON', JAVASCRIPT: 'JAVASCRIPT' },
    createTextOutput: text => ({ _text: text, _mime: null, setMimeType(m) { this._mime = m; return this; } })
  };
  const Utilities = { formatDate: (d) => new Date(d).toISOString().slice(0, 10) };
  const ScriptApp = { getProjectTriggers: () => [], newTrigger: () => ({ forSpreadsheet: () => ({ onEdit: () => ({ create: () => {} }) }) }) };

  const api = new Function('SpreadsheetApp', 'DriveApp', 'PropertiesService', 'CacheService', 'ContentService', 'Utilities', 'ScriptApp',
    code + '\n; return { doGet, onEdit, handle_, CFG };')(SpreadsheetApp, DriveApp, PropertiesService, CacheService, ContentService, Utilities, ScriptApp);

  const out = { checks: {}, calls: calls };
  const origNow = Date.now;
  // 2026-12-21 03:00 KST = 2026-12-20 18:00 UTC (onEdit 때는 시계를 조금 진행시킨다)
  let fakeNow = Date.UTC(2026, 11, 20, 18, 0, 0);
  Date.now = () => fakeNow;

  // 1) ping — sheetUrl 은 실행 중인 시트에서 동적으로 온다 (코드에 하드코딩 없음)
  let r = api.doGet({ parameter: { action: 'ping' } });
  let j = JSON.parse(r._text);
  out.checks.ping = { ok: j.ok, rev: j.rev, mime: r._mime, sheetUrl: j.sheetUrl };
  const rev1 = j.rev;
  const firstUrl = j.sheetUrl;
  sheetUrl = 'https://docs.google.com/spreadsheets/d/another-mock-id/edit';
  r = api.doGet({ parameter: { action: 'ping' } });
  j = JSON.parse(r._text);
  out.checks.pingSheetDynamic = { first: firstUrl, second: j.sheetUrl, changed: firstUrl !== j.sheetUrl };
  out.checks.codeHasUrlLiteral = /docs\.google\.com\/spreadsheets/.test(code);
  sheetUrl = firstUrl;

  // 2) tabs
  r = api.doGet({ parameter: { action: 'tabs' } });
  j = JSON.parse(r._text);
  out.checks.tabs = { ok: j.ok, weekly: j.weekly.map(w => w.name), specials: j.specials, playTab: j.playTab };

  // 3) week explicit tab: 탭 1개만 읽는다
  calls.length = 0;
  r = api.doGet({ parameter: { action: 'week', tab: '26.12(4주)' } });
  j = JSON.parse(r._text);
  out.checks.week = { ok: j.ok, tab: j.tab, rows: j.values.length, firstTitle: j.values[2][0], calls: calls.slice(), mime: r._mime };

  // 3b) 같은 탭 다시 → 캐시 히트(읽기 0회)
  calls.length = 0;
  r = api.doGet({ parameter: { action: 'week', tab: '26.12(4주)' } });
  out.checks.weekCachedCalls = calls.length;

  // 4) tab 생략 → 오늘(12/21)을 품은 26.12(4주), 5주는 건너뛴다
  calls.length = 0;
  r = api.doGet({ parameter: { action: 'week' } });
  j = JSON.parse(r._text);
  out.checks.weekAuto = { ok: j.ok, tab: j.tab, calls: calls.slice() };

  // 5) bundle limit=2 → 최신 2주 + play, 이후 all 캐시 재사용
  r = api.doGet({ parameter: { action: 'bundle', limit: '2' } });
  j = JSON.parse(r._text);
  out.checks.bundle2 = { ok: j.ok, total: j.total, included: j.included, weeks: j.weeks.map(w => w.tab), play: j.play };
  calls.length = 0;
  r = api.doGet({ parameter: { action: 'bundle', limit: 'all' } });
  j = JSON.parse(r._text);
  out.checks.bundleAll = { ok: j.ok, total: j.total, included: j.included, weeks: j.weeks.map(w => w.tab), calls: calls.slice() };

  // 6) JSONP
  r = api.doGet({ parameter: { action: 'ping', callback: 'cb_test' } });
  out.checks.jsonp = { mime: r._mime, starts: r._text.slice(0, 8), ends: r._text.slice(-2) };
  r = api.doGet({ parameter: { action: 'ping', callback: 'alert(1)//' } });
  out.checks.jsonpBadCb = { mime: r._mime, isJson: r._text.startsWith('{') };

  // 7) unknown action
  r = api.doGet({ parameter: { action: 'nope' } });
  j = JSON.parse(r._text);
  out.checks.unknown = { ok: j.ok, error: j.error };

  // 8) special
  r = api.doGet({ parameter: { action: 'special', tab: '놀이수집' } });
  j = JSON.parse(r._text);
  out.checks.special = { ok: j.ok, tab: j.tab, rows: j.values.length };
  r = api.doGet({ parameter: { action: 'special', tab: '26.12(4주)' } });
  j = JSON.parse(r._text);
  out.checks.specialReject = { ok: j.ok, error: j.error };

  // 9) onEdit → rev 변경 → 새 키로 다시 읽기
  fakeNow += 5000;
  api.onEdit({});
  r = api.doGet({ parameter: { action: 'ping' } });
  j = JSON.parse(r._text);
  const rev2 = j.rev;
  calls.length = 0;
  r = api.doGet({ parameter: { action: 'week', tab: '26.12(4주)' } });
  out.checks.afterEdit = { revChanged: rev1 !== rev2, reads: calls.length };

  // 10) Drive 수정시각만 바뀜 → ping 이 rev 갱신
  driveTs = Date.UTC(2026, 11, 20, 19, 0, 0);
  r = api.doGet({ parameter: { action: 'ping' } });
  j = JSON.parse(r._text);
  out.checks.driveBump = { revChanged: j.rev !== rev2, rev: j.rev };
  r = api.doGet({ parameter: { action: 'ping' } });
  j = JSON.parse(r._text);
  out.checks.driveStable = { same: j.rev === out.checks.driveBump.rev };

  Date.now = origNow;
  return out;
}
"""


def main():
    code = open(os.path.join(ROOT, 'apps-script', 'Code.gs'), encoding='utf-8').read()
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(('127.0.0.1', 8935), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    failures = []

    def ok(cond, msg):
        if not cond:
            failures.append(msg)

    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto('http://127.0.0.1:8935/index.html')
        pg.wait_for_timeout(300)
        res = pg.evaluate(MOCK_JS, code)
        b.close()
    httpd.shutdown()
    c = res['checks']
    print(json.dumps(c, ensure_ascii=False, indent=1))
    ok(not errs, '샌드박스 에러: ' + str(errs))
    ok(c['ping']['ok'] and c['ping']['mime'] == 'JSON', 'ping 응답')
    ok(c['ping']['sheetUrl'] == 'https://docs.google.com/spreadsheets/d/mock-sheet-id/edit#gid=0', 'ping sheetUrl 동적 반환 ' + str(c['ping'].get('sheetUrl')))
    ok(c['pingSheetDynamic']['changed'] and c['pingSheetDynamic']['second'].endswith('/edit'), 'sheetUrl 은 실행 시점 값 ' + str(c['pingSheetDynamic']))
    ok(not c['codeHasUrlLiteral'], 'Code.gs 에 시트 URL 하드코딩 없음')
    ok(c['tabs']['ok'] and c['tabs']['weekly'] == ['26.12(5주)', '26.12(4주)', '26.12(3주)'], 'tabs 최신순 정렬 ' + str(c['tabs']['weekly']))
    ok('놀이수집' in c['tabs']['specials'] and c['tabs']['playTab'] == '놀이수집', 'tabs specials/playTab')
    ok(c['week']['ok'] and c['week']['tab'] == '26.12(4주)' and c['week']['rows'] == 7, 'week 응답')
    ok(len(c['week']['calls']) == 1 and c['week']['calls'][0]['sheet'] == '26.12(4주)' and c['week']['calls'][0]['a1'] == 'A1:M25', 'week 는 탭 1개 A1:M25 만 읽는다 ' + str(c['week']['calls']))
    ok(c['weekCachedCalls'] == 0, 'week 캐시 히트 ' + str(c['weekCachedCalls']))
    ok(c['weekAuto']['ok'] and c['weekAuto']['tab'] == '26.12(4주)', 'tab 생략 시 오늘 주간 탭 ' + str(c['weekAuto']['tab']))
    ok(c['bundle2']['ok'] and c['bundle2']['included'] == 2 and c['bundle2']['weeks'] == ['26.12(5주)', '26.12(4주)'] and len(c['bundle2']['play']) == 1, 'bundle limit=2')
    ok(c['bundleAll']['ok'] and c['bundleAll']['included'] == 3 and all(x['sheet'] == '26.12(3주)' for x in c['bundleAll']['calls']), 'bundle all 은 캐시된 주를 다시 읽지 않는다 ' + str(c['bundleAll']['calls']))
    ok(c['jsonp']['mime'] == 'JAVASCRIPT' and c['jsonp']['starts'] == 'cb_test(' and c['jsonp']['ends'] == ');', 'JSONP 응답')
    ok(c['jsonpBadCb']['isJson'], '잘못된 callback 은 JSON 으로')
    ok(c['unknown']['ok'] is False and c['unknown']['error'] == 'unknown_action', 'unknown action')
    ok(c['special']['ok'] and c['special']['tab'] == '놀이수집', 'special 응답')
    ok(c['specialReject']['ok'] is False, 'special 은 비주간 탭만')
    ok(c['afterEdit']['revChanged'] and c['afterEdit']['reads'] == 1, 'onEdit 후 rev 변경·재읽기 ' + str(c['afterEdit']))
    ok(c['driveBump']['revChanged'], 'Drive 수정시각으로 rev 갱신')
    ok(c['driveStable']['same'], 'rev 안정')

    if failures:
        print(f'\nFAILED {len(failures)}:')
        for f in failures:
            print('  ✗', f)
        return 1
    print('\nOK — Code.gs 샌드박스 검증 통과')
    return 0


if __name__ == '__main__':
    sys.exit(main())
