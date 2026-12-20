#!/usr/bin/env python3
"""수업일지 웹앱 E2E — 데모(데스크톱·모바일) + Apps Script 모의 서버(실시간 연결·10초 반영).

실행: python3 tests/e2e.py
스크린샷 기본 경로: <workspace>/downloads/class_log_week.png, class_log_search.png
추가 QA 스크린샷: <workspace>/_tmp/classlog_shots/
"""
import argparse, json, os, sys, threading, functools, http.server, socketserver, time
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)                        # work/class-log
WORKSPACE = os.path.dirname(os.path.dirname(ROOT))  # /workspace


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve(directory, port):
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(('127.0.0.1', port), functools.partial(Quiet, directory=directory))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


# ───────────── 모의 Apps Script 데이터 ─────────────
def mock_week_values(dates, note):
    """실제 주간 탭과 같은 2행 페어 구조의 최소 모의 시트."""
    grid = []
    grid.append(['', 'FALSE', 'FALSE', 'FALSE', 'FALSE', 'FALSE'])
    grid.append(['', dates[0], dates[1], dates[2], dates[3], dates[4], '', '링크삽입 기능\n메모삽입 기능', '조건부 서식'])
    grid.append(['1교시\n\n09:00\nㅣ\n09:40', '국어', '수학', '', '', ''])
    row4 = ['', note + '\n(인쇄하기)\nhttps://indischool.example/mock', '모의 수학\nhttps://play.example/game/mock-game', '', '', '', '', '모의 스크랩 제목\n\nhttps://example.com/mock-scrap']
    grid.append(row4)
    grid.append(['2교시\n\n09:50\nㅣ\n10:30', '', '영어', '', '', ''])
    grid.append(['', '', 'English mock lesson', '', '', ''])
    grid.append(['점심시간\n\n13:00\nㅣ\n13:50', '점심시간'])
    grid.append(['3교시\n\n13:50\nㅣ\n14:30', '창체', '', '', '', ''])
    grid.append(['', '모의 창체 활동', '', '', '', ''])
    while len(grid) < 16:
        grid.append([])
    return grid


class MockServer:
    def __init__(self):
        self.rev = 'r1'
        self.sheet_url = 'https://docs.google.com/spreadsheets/d/mock-sheet-id/edit#gid=0'
        self.notes = {'26.12(4주)': '모의 수업 1교시', '26.12(5주)': '다음 주 모의 수업'}
        self.calls = []
        self.weekly = [
            {'name': '26.12(5주)', 'y': 2026, 'm': 12, 'w': 5, 'key': 20261205},
            {'name': '26.12(4주)', 'y': 2026, 'm': 12, 'w': 4, 'key': 20261204}
        ]
        self.weeks = {
            '26.12(5주)': mock_week_values(['2026. 12. 28', '2026. 12. 29', '2026. 12. 30', '2026. 12. 31', '2027. 1. 1'], self.notes['26.12(5주)']),
            '26.12(4주)': mock_week_values(['2026. 12. 21', '2026. 12. 22', '2026. 12. 23', '2026. 12. 24', '2026. 12. 25'], self.notes['26.12(4주)'])
        }

    def handle(self, route, request):
        u = urlparse(request.url)
        q = parse_qs(u.query)
        action = (q.get('action') or [''])[0]
        tab = (q.get('tab') or [''])[0]
        cb = (q.get('callback') or [''])[0]
        self.calls.append((action, tab))
        if action == 'ping':
            body = {'ok': True, 'version': '1.1.0', 'rev': self.rev, 'sheetUrl': self.sheet_url, 't': 1}
        elif action == 'tabs':
            body = {'ok': True, 'version': '1.1.0', 'rev': self.rev, 'weekly': self.weekly, 'specials': ['놀이수집'], 'playTab': '놀이수집', 't': 1}
        elif action == 'week':
            name = tab or '26.12(4주)'
            body = {'ok': True, 'version': '1.1.0', 'rev': self.rev, 'tab': name, 'values': self.weeks.get(name, []), 't': 1}
        elif action == 'bundle':
            lim = (q.get('limit') or ['12'])[0]
            names = [w['name'] for w in self.weekly]
            if lim != 'all':
                names = names[:int(lim or 12)]
            body = {'ok': True, 'version': '1.1.0', 'rev': self.rev, 'total': len(self.weekly), 'included': len(names),
                    'weeks': [{'tab': n, 'values': self.weeks[n]} for n in names],
                    'play': [['모의 놀이', 'https://play.example/mock-play', '모의 출처']], 't': 1}
        elif action == 'special':
            body = {'ok': True, 'rev': self.rev, 'tab': tab, 'values': [['놀이명', '링크', '출처'], ['모의 놀이', 'https://play.example/mock-play', '모의 출처']], 't': 1}
        else:
            body = {'ok': False, 'error': 'unknown_action', 'message': 'unknown'}
        text = json.dumps(body, ensure_ascii=False)
        if cb:
            route.fulfill(status=200, headers={'content-type': 'application/javascript; charset=utf-8', 'access-control-allow-origin': '*'}, body=cb + '(' + text + ');')
        else:
            route.fulfill(status=200, headers={'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'no-store'}, body=text)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=8923)
    ap.add_argument('--final-dir', default=os.path.join(WORKSPACE, 'downloads'))
    ap.add_argument('--shots-dir', default=os.path.join(WORKSPACE, '_tmp', 'classlog_shots'))
    args = ap.parse_args()
    os.makedirs(args.final_dir, exist_ok=True)
    os.makedirs(args.shots_dir, exist_ok=True)
    httpd = serve(ROOT, args.port)
    base = f'http://127.0.0.1:{args.port}/index.html'
    failures, checks = [], 0

    def ok(cond, msg):
        nonlocal checks
        checks += 1
        if not cond:
            failures.append(msg)
            print('  ✗', msg)

    with sync_playwright() as p:
        b = p.chromium.launch()

        # ───────────── 1) 데스크톱 데모 ─────────────
        print('▶ 데스크톱 데모 1280×800')
        ctx = b.new_context(viewport={'width': 1280, 'height': 800}, timezone_id='Asia/Seoul', locale='ko-KR')
        pg = ctx.new_page()
        # 2026-12-21(월) 09:15 KST 고정 → 오늘 1교시(09:00–09:40) '진행 중' 상태
        pg.clock.set_fixed_time('2026-12-21T09:15:00+09:00')
        errs = []
        pg.on('console', lambda m: errs.append(('console', m.text)) if m.type == 'error' else None)
        pg.on('pageerror', lambda e: errs.append(('pageerror', str(e))))
        pg.goto(base)
        pg.wait_for_selector('.board .lesson-card')
        pg.wait_for_timeout(400)
        ok('수업일지' in pg.title(), 'title')
        ok('12.21' in pg.inner_text('#subTitle') or '12.' in pg.inner_text('#subTitle'), 'subTitle 날짜: ' + pg.inner_text('#subTitle'))
        ok(pg.inner_text('#modeChip') == '데모 데이터', 'modeChip demo')
        ok(pg.eval_on_selector_all('.col', 'e=>e.length') == 5, '주간 보드 5칼럼')
        ok('오늘' in pg.inner_text('.col.today .col-head'), '오늘 칼럼 강조')
        ok(pg.inner_text('.today-card .tc-title').startswith('오늘 챙길 것'), '오늘 챙길 것 카드')
        check_n = pg.eval_on_selector_all('.check-item', 'e=>e.length')
        ok(check_n == 5, f'오늘 체크리스트 5개 (실제 {check_n})')
        ok(pg.eval_on_selector_all('.check-item .check-meta', 'els=>els.every(e=>e.innerText.trim().length>0)'), '체크리스트 메타')
        ok(pg.eval_on_selector_all('.board .link-btn', 'els=>els.length') >= 5, '링크 버튼 존재')
        ok(pg.eval_on_selector_all('.board .link-btn.lk-indischool', 'els=>els.length') >= 1, '인디스쿨 버튼')
        ok(pg.eval_on_selector_all('.board .link-btn.lk-youtube', 'els=>els.length') >= 1, '유튜브 버튼')
        ok(pg.eval_on_selector_all('.board .link-btn.lk-game', 'els=>els.length') >= 1, '웹게임 버튼')
        ok(pg.eval_on_selector_all('.more-btn', 'els=>els.filter(e=>e.innerText.includes("원문 전체 보기")).length') >= 1, '원문 전체 보기 버튼')
        ok(pg.eval_on_selector('.live-toggle input', 'e=>e.disabled') is True, '데모에서 실시간 토글 비활성')
        # v2: 현재 교시 '진행 중' 하이라이트 + 진행률 바
        ok(pg.eval_on_selector_all('.board .lesson-card.now', 'e=>e.length') == 1, '진행 중 카드 1개')
        ok('진행 중' in pg.inner_text('.board .lesson-card.now .now-pill'), '진행 중 배지')
        ok('국어' in pg.inner_text('.board .lesson-card.now') and '1교시' in pg.inner_text('.board .lesson-card.now'), '진행 중 카드 = 오늘 1교시 국어')
        ok(pg.eval_on_selector('.board .lesson-card.now .now-bar-fill', 'e=>e.style.width') == '38%', '09:15 → 1교시 진행률 38% (' + pg.eval_on_selector('.board .lesson-card.now .now-bar-fill', 'e=>e.style.width') + ')')
        ok(pg.eval_on_selector('#openSheetBtn', 'e=>e.classList.contains("is-unset")') is True, '데모: 시트 원본 버튼 흐림(is-unset)')
        # 스크린샷 (체크 전 상태)
        pg.screenshot(path=os.path.join(args.final_dir, 'class_log_week.png'))
        pg.screenshot(path=os.path.join(args.final_dir, 'class_log_v2_week.png'))
        pg.screenshot(path=os.path.join(args.shots_dir, 'desktop_week.png'))

        # 1초 타이머: 분이 바뀌면 카드 진행률·점심 강조가 저절로 갱신된다
        pg.clock.set_fixed_time('2026-12-21T09:20:00+09:00')
        pg.wait_for_timeout(1400)
        ok(pg.eval_on_selector('.board .lesson-card.now .now-bar-fill', 'e=>e.style.width') == '50%', '09:20 → 진행률 50% 자동 갱신')
        pg.clock.set_fixed_time('2026-12-21T13:20:00+09:00')
        pg.wait_for_timeout(1400)
        ok(pg.eval_on_selector_all('.board .lunch-row.now', 'e=>e.length') == 1 and '진행 중' in pg.inner_text('.board .lunch-row.now'), '13:20 → 점심시간 진행 중 표시')
        ok(pg.eval_on_selector_all('.board .lesson-card.now', 'e=>e.length') == 0, '점심시간엔 교시 카드 진행 중 없음')
        pg.clock.set_fixed_time('2026-12-21T09:15:00+09:00')
        pg.wait_for_timeout(1400)
        ok(pg.eval_on_selector('.board .lesson-card.now .now-bar-fill', 'e=>e.style.width') == '38%', '09:15 복귀 → 진행률 38%')

        # 체크리스트 토글 + localStorage 유지
        pg.click('.check-item >> nth=0')
        pg.wait_for_timeout(150)
        ok(pg.eval_on_selector('.check-item', 'e=>e.classList.contains("on")'), '체크리스트 클릭 → on')
        ok(pg.inner_text('.tc-count') == '4', '남은 개수 4 (' + pg.inner_text('.tc-count') + ')')
        pg.reload(); pg.wait_for_selector('.board .lesson-card')
        ok(pg.eval_on_selector('.check-item', 'e=>e.classList.contains("on")'), '체크리스트 새로고침 후 유지')
        pg.click('.check-item >> nth=0'); pg.wait_for_timeout(120)
        ok(pg.inner_text('.tc-count') == '5', '체크 해제 → 5')

        # 이번 주 / 오늘 토글
        pg.click('[data-scope="week"]'); pg.wait_for_timeout(150)
        ok(pg.inner_text('.tc-title').startswith('이번 주 챙길 것'), '이번 주 챙길 것 전환')
        ok(pg.eval_on_selector_all('.check-item', 'e=>e.length') > 5, '이번 주 항목이 더 많음')
        pg.click('[data-scope="today"]'); pg.wait_for_timeout(120)

        # 주 이동 + 주간 탭 고르기
        cur_sub = pg.inner_text('#subTitle')
        pg.click('[data-week="older"]'); pg.wait_for_timeout(400)
        prev_sub = pg.inner_text('#subTitle')
        ok(prev_sub != cur_sub, '이전 주 이동 ' + prev_sub)
        pg.click('[data-week="newer"]'); pg.wait_for_timeout(400)
        ok(pg.inner_text('#subTitle') == cur_sub, '다음 주 복귀')
        pg.click('[data-act="pick-week"]'); pg.wait_for_timeout(250)
        ok(pg.inner_text('#sheetTitle').startswith('주간 탭 고르기'), '주간 탭 고르기 시트')
        ok(pg.eval_on_selector_all('.weeklist-item', 'e=>e.length') == 3, '주간 탭 3개')
        ok(pg.eval_on_selector_all('.weeklist-item.on', 'e=>e.length') == 1, '현재 주 표시')
        pg.keyboard.press('Escape'); pg.wait_for_timeout(200)

        # 상세 모달 · 직전 진도
        pg.click('.col.today .more-btn >> nth=0'); pg.wait_for_timeout(250)
        ok('국어' in pg.inner_text('#sheetTitle') and '1교시' in pg.inner_text('#sheetTitle'), '상세 모달 제목 ' + pg.inner_text('#sheetTitle'))
        body_txt = pg.inner_text('#sheetBody')
        ok('겨울 단원 첫 차시' in body_txt and '인쇄하기' in body_txt, '상세 모달 본문/챙길 것')
        ok('직전 같은 과목 진도' in body_txt, '직전 같은 과목 진도 섹션')
        ok('시의 감각적 표현 찾기' in body_txt, '직전 주 진도 매칭 결과')
        pg.screenshot(path=os.path.join(args.shots_dir, 'desktop_detail.png'))
        pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
        ok(pg.eval_on_selector('#overlay', 'e=>e.hidden') is True, 'Escape 로 모달 닫기')

        # 아이디어 보관함
        pg.click('.nav-btn[data-view="ideas"]'); pg.wait_for_timeout(250)
        ok(pg.eval_on_selector_all('.idea-card', 'e=>e.length') == 14, '아이디어 카드 14개')
        ok(pg.eval_on_selector_all('.idea-card .link-btn', 'e=>e.length') >= 10, '아이디어 링크 버튼')
        pg.click('[data-chip="play"]'); pg.wait_for_timeout(200)
        ok(pg.eval_on_selector_all('.idea-card', 'e=>e.length') == 4, '놀이수집 필터 4개')
        pg.click('.idea-card >> nth=0'); pg.wait_for_timeout(250)
        ok('손바닥 신호 릴레이' in pg.inner_text('#sheetTitle'), '아이디어 상세 모달')
        ok('모의' not in pg.inner_text('#sheetBody') and 'https://play.example/game/clap-relay' in pg.inner_text('#sheetBody'), '아이디어 원문 링크')
        pg.keyboard.press('Escape'); pg.wait_for_timeout(150)
        pg.screenshot(path=os.path.join(args.shots_dir, 'desktop_ideas.png'))

        # 상단 구글 시트 원본 버튼 (데모: 주소 없음 → 설정의 시트 주소 칸으로 안내)
        pg.click('#openSheetBtn'); pg.wait_for_timeout(300)
        ok(pg.inner_text('#sheetTitle') == '연결 설정', '시트 버튼(데모) → 설정 모달')
        ok(pg.evaluate("document.activeElement && document.activeElement.id") == 'sheetUrl', '시트 주소 칸 자동 포커스')
        ok('원본 주소' in pg.inner_text('#toast'), '시트 주소 입력 안내 토스트')
        pg.keyboard.press('Escape'); pg.wait_for_timeout(200)

        # 설정 모달 (데모)
        pg.click('#settingsBtn'); pg.wait_for_timeout(200)
        ok(pg.inner_text('#sheetTitle') == '연결 설정', '설정 모달')
        ok(pg.eval_on_selector('#gasUrl', 'e=>e.value') == '', '설정 URL 비어 있음')
        ok(pg.eval_on_selector('#sheetUrl', 'e=>e.value') == '', '시트 URL 칸 존재·비어 있음')
        pg.fill('#sheetUrl', 'not-a-url'); pg.click('#settingsSave'); pg.wait_for_timeout(150)
        ok('구글 시트 주소 형식' in pg.inner_text('#connStatus'), '잘못된 시트 주소 오류 표시')
        pg.fill('#sheetUrl', ''); pg.fill('#gasUrl', 'abc'); pg.click('#settingsSave'); pg.wait_for_timeout(150)
        ok('주소 형식' in pg.inner_text('#connStatus'), '잘못된 주소 오류 표시')
        pg.click('#settingsDemo'); pg.wait_for_timeout(200)
        ok(pg.eval_on_selector('#overlay', 'e=>e.hidden') is True, '데모 보기 → 모달 닫힘')
        ok(pg.inner_text('#modeChip') == '데모 데이터', '데모 유지')

        # 검색 (데스크톱)
        pg.click('.nav-btn[data-view="search"]'); pg.wait_for_timeout(200)
        ok(pg.eval_on_selector('#searchInput', 'e=>e.tagName') == 'INPUT', '검색 입력')
        ok('빠른 검색' in pg.inner_text('#searchBody'), '검색 빈 상태 빠른 검색')
        pg.fill('#searchInput', '분수'); pg.wait_for_timeout(450)
        meta = pg.inner_text('#searchMeta')
        ok('0.01초' in meta and '12건' in meta, '검색 메타 ' + meta)
        ok(pg.eval_on_selector_all('.result', 'e=>e.length') == 12, '분수 결과 12건')
        ok(pg.eval_on_selector_all('.result mark', 'e=>e.length') >= 12, '검색 하이라이트')
        ok('분수 덧셈 탐구' in pg.inner_text('.result >> nth=0'), '검색 첫 결과')
        pg.screenshot(path=os.path.join(args.shots_dir, 'desktop_search.png'))
        pg.fill('#searchInput', '인쇄'); pg.wait_for_timeout(300)
        ok(pg.eval_on_selector_all('.result', 'e=>e.length') >= 3, '인쇄 검색 결과')
        pg.fill('#searchInput', 'zzzz없는말'); pg.wait_for_timeout(200)
        ok('결과가 없어요' in pg.inner_text('#searchBody'), '검색 결과 없음 상태')
        pg.fill('#searchInput', '분수'); pg.wait_for_timeout(300)
        first_goto = pg.get_attribute('.result >> nth=0 >> [data-goto]', 'data-goto')
        pg.click('.result >> nth=0 >> [data-goto]'); pg.wait_for_timeout(350)
        ok(pg.eval_on_selector('.nav-btn[data-view="week"]', 'e=>e.classList.contains("on")'), '이 주 보기 → 주간 뷰')
        ok(pg.eval_on_selector('#view-week', 'e=>e.classList.contains("on")'), '주간 뷰 표시')
        ok(first_goto and first_goto.split('|')[0] == pg.evaluate("ClassLog.getState().week.tab"), '이 주 보기 탭 일치')
        # 검색 상태 유지 확인
        pg.click('.nav-btn[data-view="search"]'); pg.wait_for_timeout(200)
        ok(pg.eval_on_selector_all('.result', 'e=>e.length') == 12, '검색어 유지')
        ok(not errs, '데스크톱 콘솔/페이지 에러: ' + str(errs))

        # PWA 파일
        pwa = pg.evaluate("""async () => {
          const out = {};
          for (const u of ['manifest.webmanifest','icon-192.png','icon-512.png','sw.js']) {
            const r = await fetch(u); out[u] = r.status;
          }
          const mf = await (await fetch('manifest.webmanifest')).json();
          out.icons = mf.icons.map(i => i.sizes);
          out.name = mf.name;
          return out;
        }""")
        ok(pwa['manifest.webmanifest'] == 200 and pwa['icon-192.png'] == 200 and pwa['icon-512.png'] == 200 and pwa['sw.js'] == 200, 'PWA 파일 200 ' + str(pwa))
        ok('192x192' in pwa['icons'] and '512x512' in pwa['icons'], 'manifest 아이콘 크기')
        pg.wait_for_function("navigator.serviceWorker && navigator.serviceWorker.getRegistrations().then(r => r.length > 0)", timeout=5000)
        ok(pg.evaluate("navigator.serviceWorker.getRegistrations().then(r=>r.length)") >= 1, '서비스워커 등록')
        ctx.close()

        # ───────────── 2) 모바일 데모 ─────────────
        print('▶ 모바일 데모 390×844')
        mctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True, timezone_id='Asia/Seoul', locale='ko-KR')
        mg = mctx.new_page()
        mg.clock.set_fixed_time('2026-12-21T09:15:00+09:00')
        merrs = []
        mg.on('console', lambda m: merrs.append(('console', m.text)) if m.type == 'error' else None)
        mg.on('pageerror', lambda e: merrs.append(('pageerror', str(e))))
        mg.goto(base)
        mg.wait_for_selector('.day-list .lesson-card')
        mg.wait_for_timeout(400)
        ok(mg.evaluate('[document.documentElement.scrollWidth, document.documentElement.clientWidth]')[0] <= 390, '모바일 가로 넘침 없음')
        ok(mg.eval_on_selector('.day-tabs', 'e=>getComputedStyle(e).display') != 'none', '요일 탭 표시')
        ok(mg.eval_on_selector('.board', 'e=>getComputedStyle(e).display') == 'none', '데스크톱 보드 숨김')
        ok(mg.eval_on_selector_all('.day-tab', 'e=>e.length') == 5, '요일 탭 5개')
        ok(mg.eval_on_selector_all('.day-tab .dt-today', 'e=>e.length') == 1, '요일 탭 오늘 표시')
        ok('12월 21일 월요일' in mg.inner_text('.day-caption'), '모바일 날짜 캡션 ' + mg.inner_text('.day-caption'))
        ok(mg.eval_on_selector_all('.day-list .lesson-card.now', 'e=>e.length') == 1 and '진행 중' in mg.inner_text('.day-list .lesson-card.now .now-pill'), '모바일 진행 중 카드')
        ok(mg.eval_on_selector('#openSheetBtn', 'e=>getComputedStyle(e).display') != 'none', '모바일 시트 버튼 표시')
        mon_cards = mg.eval_on_selector_all('.day-list .lesson-card', 'e=>e.length')
        mg.click('.day-tab[data-day="1"]'); mg.wait_for_timeout(250)
        tue_cards = mg.eval_on_selector_all('.day-list .lesson-card', 'e=>e.length')
        ok(mon_cards == 6 and tue_cards == 6, f'월 {mon_cards} / 화 {tue_cards} 카드')
        ok('수학' in mg.inner_text('.day-list .lesson-card >> nth=0'), '화요일 첫 카드 수학')
        mg.screenshot(path=os.path.join(args.shots_dir, 'mobile_day_tue.png'))
        mg.click('.day-tab[data-day="0"]'); mg.wait_for_timeout(200)
        mg.screenshot(path=os.path.join(args.shots_dir, 'mobile_week.png'))
        ok(mg.eval_on_selector('.nav-btn[data-view="week"]', 'e=>getComputedStyle(e).position') == 'static' or mg.eval_on_selector('.tabbar', 'e=>getComputedStyle(e).position') == 'fixed', '모바일 하단 탭바')

        # 모바일 상세 모달 (바텀시트)
        mg.click('.day-list .more-btn >> nth=0'); mg.wait_for_timeout(250)
        ok(mg.eval_on_selector('#overlay', 'e=>e.hidden') is False, '모바일 상세 모달 열림')
        ok('겨울 단원 첫 차시' in mg.inner_text('#sheetBody'), '모바일 모달 본문')
        mg.screenshot(path=os.path.join(args.shots_dir, 'mobile_detail.png'))
        mg.click('.sheet-close'); mg.wait_for_timeout(200)

        # 모바일 설정 모달
        mg.click('#settingsBtn'); mg.wait_for_timeout(200)
        ok(mg.inner_text('#sheetTitle') == '연결 설정', '모바일 설정 모달')
        ok(mg.evaluate('[document.documentElement.scrollWidth, document.documentElement.clientWidth]')[0] <= 390, '설정 모달 가로 넘침 없음')
        mg.click('.sheet-close'); mg.wait_for_timeout(150)

        # 모바일 검색 → 최종 스크린샷
        mg.click('.nav-btn[data-view="search"]'); mg.wait_for_timeout(200)
        mg.fill('#searchInput', '분수'); mg.wait_for_timeout(450)
        ok(mg.eval_on_selector_all('.result', 'e=>e.length') == 12, '모바일 검색 12건')
        ok('0.01초' in mg.inner_text('#searchMeta'), '모바일 검색 메타')
        ok(mg.eval_on_selector_all('.result mark', 'e=>e.length') >= 12, '모바일 검색 하이라이트')
        ok(mg.evaluate('[document.documentElement.scrollWidth, document.documentElement.clientWidth]')[0] <= 390, '검색 화면 가로 넘침 없음')
        ok(mg.eval_on_selector_all('.search-box button:not([hidden])', 'e=>e.length') == 1, '검색 지우기 버튼 하나만')
        mg.screenshot(path=os.path.join(args.final_dir, 'class_log_search.png'))
        mg.screenshot(path=os.path.join(args.shots_dir, 'mobile_search.png'))
        # 모바일 아이디어
        mg.click('.nav-btn[data-view="ideas"]'); mg.wait_for_timeout(250)
        ok(mg.eval_on_selector_all('.idea-card', 'e=>e.length') == 14, '모바일 아이디어 14개')
        ok(mg.evaluate('[document.documentElement.scrollWidth, document.documentElement.clientWidth]')[0] <= 390, '아이디어 가로 넘침 없음')
        ok(not merrs, '모바일 콘솔/페이지 에러: ' + str(merrs))
        mctx.close()

        # ───────────── 3) 실시간 연결 모의 서버 ─────────────
        print('▶ 모의 Apps Script 실시간 연결')
        mock = MockServer()
        lctx = b.new_context(viewport={'width': 1280, 'height': 800}, timezone_id='Asia/Seoul', locale='ko-KR')
        lctx.route('https://script.google.com/**', mock.handle)
        lctx.add_init_script("window.__opened = []; window.open = function (u) { window.__opened.push(u); return null; };")
        lg = lctx.new_page()
        lerrs = []
        lg.on('console', lambda m: lerrs.append(('console', m.text)) if m.type == 'error' else None)
        lg.on('pageerror', lambda e: lerrs.append(('pageerror', str(e))))
        mock_url = 'https://script.google.com/macros/s/MOCK_TEST_123/exec'
        lg.goto(base + '#s=' + mock_url)
        lg.wait_for_function("document.querySelector('#modeChip') && document.querySelector('#modeChip').innerText.includes('실시간')", timeout=8000)
        lg.wait_for_function("document.querySelector('#subTitle').innerText.indexOf('26.12(4주)') >= 0", timeout=8000)
        lg.wait_for_selector('.board .lesson-card')
        lg.wait_for_timeout(600)
        ok(lg.inner_text('#modeChip') == '실시간 연결', '모의 연결 모드칩')
        ok('26.12(4주)' in lg.inner_text('#subTitle'), '오늘 주간 탭 자동 선택(미래 5주 건너뜀): ' + lg.inner_text('#subTitle'))
        ok('모의 수업 1교시' in lg.inner_text('.board'), '모의 주간 데이터 렌더')
        ok(lg.eval_on_selector('.live-toggle input', 'e=>e.disabled') is False and lg.eval_on_selector('.live-toggle input', 'e=>e.checked') is True, '실시간 토글 켜짐')
        ok(lg.evaluate("ClassLog.getState().settings.url") == mock_url, '해시 #s= 자동 연결 저장')
        ok(lg.evaluate("ClassLog.getState().settings.sheetUrl") == mock.sheet_url, 'ping 의 sheetUrl 자동 저장')
        ok(lg.eval_on_selector('#openSheetBtn', 'e=>e.classList.contains("is-unset")') is False, '시트 버튼 활성화')
        ok(lg.get_attribute('#openSheetBtn', 'title') == '구글 시트 원본 열기', '시트 버튼 title 활성')
        lg.click('#openSheetBtn'); lg.wait_for_timeout(150)
        ok(lg.evaluate("window.__opened.slice(-1)[0]") == mock.sheet_url, '시트 버튼 → 시트 원본 새 창')
        ok(not lerrs, '시트 버튼 클릭 콘솔 에러 없음: ' + str(lerrs))
        actions = [c[0] for c in mock.calls]
        ok('ping' in actions and 'tabs' in actions and 'week' in actions and 'bundle' in actions, 'API action 호출 ' + str(actions[:12]))
        lg.wait_for_function("ClassLog.getState().bundle.loaded === true", timeout=5000)
        ok(lg.evaluate("Object.keys(ClassLog.getState().weeks).length") == 2, '번들 2주 파싱')
        ok(lg.evaluate("ClassLog.getState().plays.length") == 1, '놀이수집 파싱')
        # 검색: 모의 스크랩/플레이까지
        lg.click('.nav-btn[data-view="search"]'); lg.wait_for_timeout(200)
        lg.fill('#searchInput', '모의'); lg.wait_for_timeout(300)
        n_mock = lg.eval_on_selector_all('.result', 'e=>e.length')
        ok(n_mock >= 4, '모의 검색 결과 ' + str(n_mock))
        lg.click('.nav-btn[data-view="week"]'); lg.wait_for_timeout(200)

        # 10초 실시간 반영: rev 변경 + 내용 변경
        mock.rev = 'r2'
        mock.notes['26.12(4주)'] = '실시간 반영된 변경 수업'
        mock.weeks['26.12(4주)'] = mock_week_values(['2026. 12. 21', '2026. 12. 22', '2026. 12. 23', '2026. 12. 24', '2026. 12. 25'], mock.notes['26.12(4주)'])
        t0 = time.time()
        lg.wait_for_function("document.querySelector('#view-week').innerText.indexOf('실시간 반영된 변경 수업') >= 0", timeout=16000)
        elapsed = time.time() - t0
        ok(elapsed <= 14, f'10초 자동 반영 ({elapsed:.1f}초)')
        ok('실시간 반영된 변경 수업' in lg.inner_text('.board'), '자동 반영 내용 표시')
        ok(lg.evaluate("ClassLog.getState().rev") == 'r2', 'rev 갱신')

        # 즉시 새로고침 버튼
        before = len(mock.calls)
        lg.click('#refreshBtn'); lg.wait_for_timeout(900)
        ok(len(mock.calls) > before, '즉시 새로고침 API 호출')
        after = [c[0] for c in mock.calls[before:]]
        ok('ping' in after and 'week' in after, '새로고침 ping+week ' + str(after))

        # 설정에서 연결 해제(데모) → 다시 연결
        lg.click('#settingsBtn'); lg.wait_for_timeout(200)
        ok(lg.eval_on_selector('#gasUrl', 'e=>e.value') == mock_url, '설정에 연결 URL 표시')
        ok(lg.eval_on_selector('#sheetUrl', 'e=>e.value') == mock.sheet_url, '설정에 시트 주소 자동 표시')
        lg.click('#settingsDemo'); lg.wait_for_timeout(300)
        ok(lg.inner_text('#modeChip') == '데모 데이터', '연결 해제 → 데모')
        ok(lg.evaluate("ClassLog.getState().settings.url") == '', '연결 해제 저장')
        lg.click('#settingsBtn'); lg.wait_for_timeout(200)
        lg.fill('#gasUrl', mock_url)
        lg.click('#settingsSave'); lg.wait_for_timeout(1500)
        ok('연결됐어요' in lg.inner_text('#connStatus') or lg.eval_on_selector('#overlay', 'e=>e.hidden') is True, '설정에서 재연결')
        lg.wait_for_function("document.querySelector('#modeChip').innerText.includes('실시간')", timeout=8000)
        ok(lg.inner_text('#modeChip') == '실시간 연결', '재연결 후 실시간 모드')
        ok(lg.eval_on_selector('#overlay', 'e=>e.hidden') is True, '재연결 후 설정 모달 닫힘')
        ok(not lerrs, '모의 연결 콘솔 에러: ' + str(lerrs))
        lctx.close()
        b.close()

    httpd.shutdown()
    if failures:
        print(f'\nFAILED {len(failures)}/{checks}')
        return 1
    print(f'\nOK — {checks}개 E2E 검증 통과')
    return 0


if __name__ == '__main__':
    sys.exit(main())
