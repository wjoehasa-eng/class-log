#!/usr/bin/env python3
"""실제 수업일지 시트(로컬에만 있는 gog JSON)로 파서를 검증한다. 실데이터는 저장소에 저장하지 않는다.

사용 예:
  python3 tests/parser_real_test.py \
    --sample "26.12(4주)=_tmp/cl_tab4_40.json" \
    --sample "26.12(3주)=_tmp/cl_26.12(3주).json" \
    --expect _tmp/expect.json

gog JSON 은 `gog --readonly sheets get <시트ID> "'탭'!A1:M25"` 출력(또는 그 파일)이다.
"""
import argparse, json, os, sys, threading, functools, http.server, socketserver, re

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from playwright.sync_api import sync_playwright  # noqa: E402


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def load_gog_values(path):
    s = open(path, encoding='utf-8').read()
    i = s.find('{"ok"')
    if i < 0:
        i = s.find('{')
    obj, _ = json.JSONDecoder().raw_decode(s[i:])
    # gog 봉투: {"ok":true,"data":{"range":...,"values":[...]}}  또는  {"data":{"values":...}}
    for cand in (obj.get('data', {}), obj.get('result', {}), obj):
        if isinstance(cand, dict) and isinstance(cand.get('values'), list):
            return cand['values']
    raise ValueError('values 배열을 찾지 못했습니다: ' + path)


def local_check(vals, tab):
    """시트 값에 대한 일반 불변식 (탭별 기대값 없이도 항상 성립해야 함)."""
    assert len(vals) >= 10, (tab, '행이 너무 적음', len(vals))
    # 날짜 행이 있어야 한다
    assert isinstance(vals[1], list) and len(vals[1]) >= 6, (tab, '날짜 행 없음')
    return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--sample', action='append', default=[], help='탭명=로컬 gog JSON 경로')
    ap.add_argument('--expect', default='', help='탭별 상세 기대값 JSON (로컬 전용)')
    ap.add_argument('--port', type=int, default=8913)
    args = ap.parse_args()
    if not args.sample:
        print('--sample 이 없습니다.')
        return 2

    samples = []
    for sp in args.sample:
        tab, path = sp.split('=', 1)
        vals = load_gog_values(path)
        local_check(vals, tab)
        samples.append((tab, vals))
    expect = {}
    if args.expect:
        expect = json.load(open(args.expect, encoding='utf-8'))

    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(('127.0.0.1', args.port), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    failures = []
    checks = 0

    def ok(cond, msg):
        nonlocal checks
        checks += 1
        if not cond:
            failures.append(msg)

    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page()
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.goto(f'http://127.0.0.1:{args.port}/index.html')
        pg.wait_for_timeout(500)

        # ── 합성 단위 테스트 ──
        unit = pg.evaluate("""() => {
          const C = window.ClassLog;
          const links = C.extractLinks('a https://indischool.example/x b https://youtu.be/abc c https://demo.github.io/game/ d https://blog.example.com/p e https://example.com/q');
          const prep = C.extractPrep('인쇄 테스트\\n일반 줄\\n준비물: 가위\\n★ 중요\\n출력물\\nhttps://example.com/print');
          const prepNew = C.extractPrep('일반 메모\\n태블릿 챙기기\\n하이러닝  업로드 완료\\n받아쓰기 검사');
          const grid25 = Array.from({length: 25}, () => new Array(13).fill(''));
          grid25[16][11] = '순'; grid25[16][12] = '과목';
          grid25[18][11] = '1'; grid25[18][12] = '국어';
          grid25[19][11] = '2'; grid25[19][12] = '수학';
          grid25[19][6] = '20행 아이디어 메모';   // G20
          grid25[20][10] = 'K열 21행 아이디어';   // K21
          const scrapsNew = C.parseScraps('모의', grid25).map(s => ({row: s.row, colName: s.colName, title: s.title}));
          const noisy = C.cleanScrapNoise('링크삽입 기능\\n메모삽입 기능\\n조건부 서식');
          const t4 = C.buildTextInfo('한 줄\\n두 줄\\n세 줄\\n네 줄');
          const t3 = C.buildTextInfo('한 줄\\n두 줄\\n세 줄');
          return {
            linkTypes: links.map(l => l.type),
            prep: prep,
            prepNew: prepNew,
            scrapsNew: scrapsNew,
            noisy: noisy,
            t4: {isLong: t4.isLong, preview: t4.preview.length, more: t4.more},
            t3: {isLong: t3.isLong, preview: t3.preview.length, more: t3.more, lines: t3.lines.length},
            d1: C.parseDateCell('2026. 12. 21'), d2: C.parseDateCell('2026-12-21')
          };
        }""")
        ok(unit['linkTypes'] == ['indischool', 'youtube', 'game', 'blog', 'link'], f"링크 분류 실패: {unit['linkTypes']}")
        ok(len(unit['prep']) == 4 and '일반 줄' not in unit['prep'], f"준비물 추출 실패: {unit['prep']}")
        ok(unit['prep'][0] == '인쇄 테스트' and unit['prep'][1] == '준비물: 가위' and unit['prep'][2] == '★ 중요', f"준비물 순서/내용: {unit['prep']}")
        ok(len(unit['prepNew']) == 3 and '태블릿 챙기기' in unit['prepNew'] and '하이러닝 업로드 완료' in unit['prepNew'] and '받아쓰기 검사' in unit['prepNew'] and all('일반 메모' not in x for x in unit['prepNew']), f"준비물 키워드 확장(태블릿/하이러닝 업로드/검사): {unit['prepNew']}")
        sn = unit['scrapsNew']
        ok(any(s['row'] == 20 and s['colName'] == 'G' and s['title'] == '20행 아이디어 메모' for s in sn), f"스크랩 25행 확대(G20): {sn}")
        ok(any(s['row'] == 21 and s['colName'] == 'K' for s in sn), f"스크랩 25행 확대(K21): {sn}")
        ok(not any(s['row'] >= 17 and s['colName'] in ('L', 'M') for s in sn), f"L·M열 순/과목 목록은 스크랩에서 제외: {sn}")
        ok(unit['noisy'] == '', f"스크랩 잡음 제거 실패: {unit['noisy']!r}")
        ok(unit['t4']['isLong'] and unit['t4']['preview'] == 2 and unit['t4']['more'], f"긴 글 접기(4줄) 실패: {unit['t4']}")
        ok((not unit['t3']['isLong']) and unit['t3']['lines'] == 3 and unit['t3']['more'], f"3줄 처리 실패: {unit['t3']}")
        ok(unit['d1']['iso'] == '2026-12-21' and unit['d2']['iso'] == '2026-12-21', f"날짜 파싱 실패: {unit['d1']} {unit['d2']}")

        # ── 실제 탭 파싱 ──
        for tab, vals in samples:
            wk = pg.evaluate("""([tab, vals]) => {
              const wk = window.ClassLog.parseWeek(tab, vals);
              const cells = [];
              wk.periods.forEach(en => en.cells.forEach(c => {
                if (!c.empty) cells.push({day:c.day, period:en.num, subject:c.subject, base:c.base, lines:c.lines, preview:c.preview,
                  raw:c.raw, links:c.links, prep:c.prep, isLong:c.isLong, more:c.more});
              }));
              return {
                dates: wk.dates.map(d => ({iso:d.iso, flag:d.flag, dow:d.dow, md:d.md, m:d.m, d:d.d})),
                entries: wk.entries.map(e => e.type === 'lunch' ? {type:'lunch', label:e.label, time:e.time} : {type:'period', label:e.label, num:e.num, time:e.time, row:e.row}),
                prep: wk.prep.map(p => ({text:p.text, day:p.day, period:p.period, subject:p.subject})),
                scraps: wk.scraps.map(s => ({row:s.row, col:s.col, colName:s.colName, title:s.title, lines:s.lines, raw:s.raw, links:s.links, isLong:s.isLong})),
                cells: cells, rangeLabel: wk.rangeLabel
              };
            }""", [tab, vals])
            ok(not errors, f"{tab}: 페이지 에러 {errors}")
            ok(len(wk['dates']) == 5 and all(d['iso'] for d in wk['dates']), f"{tab}: 날짜 5개 파싱 실패 {wk['dates']}")
            ok(all(d['m'] and d['d'] for d in wk['dates']), f"{tab}: 날짜 m/d 없음")
            ok([e['label'] for e in wk['entries']][:1] == ['1교시'], f"{tab}: 첫 교시 헤더 실패")
            ok(any(e['type'] == 'lunch' for e in wk['entries']), f"{tab}: 점심시간 행 없음")
            period_labels = [e['label'] for e in wk['entries'] if e['type'] == 'period']
            ok(period_labels == [f'{i}교시' for i in range(1, len(period_labels) + 1)], f"{tab}: 교시 순서 {period_labels}")
            for e in wk['entries']:
                if e['type'] == 'period' and e['time']:
                    ok(bool(re.match(r'^\d{2}:\d{2}–\d{2}:\d{2}$', e['time'])), f"{tab}: 시간 형식 {e}")
            ok(len(wk['cells']) > 0, f"{tab}: 수업 카드가 하나도 없음")
            for c in wk['cells']:
                tag = f"{tab} p{c['period']} d{c['day']} {c['subject']}"
                ok(len(c['preview']) <= 2, f"{tag}: 미리보기 2줄 초과")
                re_long = (len(c['lines']) >= 4) or (len(''.join(c['lines']).replace(' ', '')) >= 180)
                ok(c['isLong'] == re_long, f"{tag}: 긴 글 판정 불일치 lines={len(c['lines'])}")
                for l in c['links']:
                    ok(l['url'].startswith('http') and l['type'] in ('indischool', 'youtube', 'game', 'blog', 'link'), f"{tag}: 링크 {l}")
                    ok(l['url'][-1] not in '.,;:)]', f"{tag}: 링크 끝 구두점 {l['url']}")
                for pr in c['prep']:
                    ok(bool(re.search(r'인쇄|출력|준비물|★|태블릿|하이러닝\s*업로드|검사', pr)), f"{tag}: 준비물 키워드 아님 {pr}")
                    ok('http' not in pr, f"{tag}: 준비물에 URL 남음 {pr}")
                    ok(len(pr) <= 82, f"{tag}: 준비물 너무 김 {len(pr)}")
            for pr in wk['prep']:
                ok(bool(re.search(r'인쇄|출력|준비물|★|태블릿|하이러닝\s*업로드|검사', pr['text'])), f"{tab}: 주간 준비물 키워드 아님 {pr['text']}")
                ok(0 <= pr['day'] < 5 and pr['period'] >= 1, f"{tab}: 준비물 위치 {pr}")
            for s in wk['scraps']:
                tag = f"{tab} 스크랩 {s['colName']}{s['row']}"
                ok(3 <= s['row'] <= 25, f"{tag}: 행 범위 밖")
                ok(s['col'] >= 6, f"{tag}: 열 범위 밖")
                ok(s['title'].strip() not in ('순', '과목'), f"{tag}: 과목 목록이 스크랩으로 들어옴")
                ok(not re.search(r'링크삽입 기능|메모삽입 기능|조건부 서식', s['raw']), f"{tag}: 템플릿 잡음 남음")
                ok(len(s['title']) <= 46, f"{tag}: 제목 김 {s['title']}")

            # 상세 기대값 (있으면)
            ex = expect.get(tab)
            if ex:
                ok([d['iso'] for d in wk['dates']] == ex['dates'], f"{tab}: dates {[d['iso'] for d in wk['dates']]}")
                ok([d['flag'] for d in wk['dates']] == ex['flags'], f"{tab}: flags {[d['flag'] for d in wk['dates']]}")
                ok([e['label'] for e in wk['entries']] == ex['entries'], f"{tab}: entries {[e['label'] for e in wk['entries']]}")
                if 'prepCount' in ex:
                    ok(len(wk['prep']) == ex['prepCount'], f"{tab}: prepCount {len(wk['prep'])} != {ex['prepCount']} {[p['text'] for p in wk['prep']]}")
                for inc in ex.get('prepIncludes', []):
                    ok(any(inc in p['text'] for p in wk['prep']), f"{tab}: 준비물에 '{inc}' 없음")
                if 'scrapCount' in ex:
                    ok(len(wk['scraps']) == ex['scrapCount'], f"{tab}: scrapCount {len(wk['scraps'])} != {ex['scrapCount']} {[s['colName']+str(s['row']) for s in wk['scraps']]}")
                if 'scrapCols' in ex:
                    ok(sorted(set(s['colName'] for s in wk['scraps'])) == sorted(ex['scrapCols']), f"{tab}: scrapCols {sorted(set(s['colName'] for s in wk['scraps']))}")
                for tinc in ex.get('scrapTitlesInclude', []):
                    ok(any(tinc in s['title'] for s in wk['scraps']), f"{tab}: 스크랩 제목에 '{tinc}' 없음")
                for sc in ex.get('scrapChecks', []):
                    s = next((x for x in wk['scraps'] if x['colName'] == sc['col'] and x['row'] == sc['row']), None)
                    ok(s is not None, f"{tab}: 스크랩 {sc['col']}{sc['row']} 없음")
                    if s:
                        if 'isLong' in sc: ok(s['isLong'] == sc['isLong'], f"{tab}: 스크랩 {sc['col']}{sc['row']} isLong {s['isLong']}")
                        if 'linkTypes' in sc:
                            lt = [l['type'] for l in s['links']]
                            for want in sc['linkTypes']:
                                ok(want in lt, f"{tab}: 스크랩 {sc['col']}{sc['row']} 링크 {want} 없음 {lt}")
                        if 'minLines' in sc: ok(len(s['lines']) >= sc['minLines'], f"{tab}: 스크랩 {sc['col']}{sc['row']} lines {len(s['lines'])}")
                for cc in ex.get('cellChecks', []):
                    c = next((x for x in wk['cells'] if x['day'] == cc['day'] and x['period'] == cc['period']), None)
                    tag = f"{tab} p{cc['period']} d{cc['day']}"
                    ok(c is not None, f"{tag}: 셀 없음")
                    if not c: continue
                    if 'subject' in cc: ok(c['subject'] == cc['subject'], f"{tag}: subject {c['subject']}")
                    if 'base' in cc: ok(c['base'] == cc['base'], f"{tag}: base {c['base']}")
                    if 'linesMin' in cc: ok(len(c['lines']) >= cc['linesMin'], f"{tag}: lines {len(c['lines'])} < {cc['linesMin']}")
                    if 'lines' in cc: ok(len(c['lines']) == cc['lines'], f"{tag}: lines {len(c['lines'])} != {cc['lines']}")
                    if 'isLong' in cc: ok(c['isLong'] == cc['isLong'], f"{tag}: isLong {c['isLong']}")
                    if 'more' in cc: ok(c['more'] == cc['more'], f"{tag}: more {c['more']}")
                    if 'linkTypes' in cc:
                        lt = [l['type'] for l in c['links']]
                        ok(sorted(lt) == sorted(cc['linkTypes']), f"{tag}: linkTypes {lt} != {cc['linkTypes']}")
                    if 'prepIncludes' in cc:
                        ok(any(cc['prepIncludes'] in p for p in c['prep']), f"{tag}: prep {c['prep']}")
                    if 'line0Includes' in cc:
                        ok(c['lines'] and cc['line0Includes'] in c['lines'][0], f"{tag}: line0 {c['lines'][:1]}")
            print(f"[parsed] {tab}: dates={wk['dates'][0]['iso']}~{wk['dates'][-1]['iso']} periods={len(period_labels)} cards={len(wk['cells'])} prep={len(wk['prep'])} scraps={len(wk['scraps'])}")
        b.close()
    httpd.shutdown()

    if failures:
        print(f"\nFAILED {len(failures)}/{checks}:")
        for f in failures[:40]:
            print('  ✗', f)
        return 1
    print(f"\nOK — {checks}개 검증 통과")
    return 0


if __name__ == '__main__':
    sys.exit(main())
