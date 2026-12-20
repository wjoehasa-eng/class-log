# 수업일지 — 자동 정돈 웹앱 (class-log)

구글 스프레드시트 수업일지(`2026_수업일지`)의 **양식을 한 글자도 바꾸지 않고** 그대로 읽어,
교실에서 바로 켜 쓰는 토스 스타일 수업일지 뷰어입니다.

- 시트의 주간 탭(`YY.M(N주)`) → 요일×교시 카드, 링크 버튼, 준비물·인쇄 체크리스트, 긴 글 접기
- 데스크톱 5열 주간 보드는 교시(1~6교시)·점심시간 슬롯마다 한 행을 써서 5개 요일의 같은 교시 가로선을 맞춥니다(기록 없는 칸은 연한 빈 슬롯, 휴일 열은 `휴일 · 기록 없음` 열 전체 표시)
- 지금 수업 중인 교시·점심시간은 카드에 `진행 중` 배지와 진행률 바로 표시
- 헤더의 `구글 시트 원본 열기` 버튼 — `#s=` 연결 시 `ping` 응답의 시트 주소로 자동 활성화
- 오른쪽 스크랩(G~M열, 3~25행)과 `놀이수집` 탭 → 아이디어 보관함
- 모든 주간 탭 로컬 인덱스 → 0.01초 통합 검색
- Apps Script `Code.gs` 백엔드 + Stale-While-Revalidate + 10초 실시간 자동 반영
- PWA(manifest·service worker·아이콘) · `#s=<웹앱 주소>` 자동 연결

## 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` · `styles.css` · `app.js` | 웹앱 본체 (바닐라 JS, 빌드 도구 없음) |
| `apps-script/Code.gs` | 시트에 붙여넣는 Apps Script 백엔드 |
| `manifest.webmanifest` · `sw.js` · `icon-192.png` · `icon-512.png` | PWA |
| `tests/e2e.py` | Playwright E2E (데모 데스크톱·모바일 + 모의 Apps Script 실시간 연결) |
| `tests/parser_real_test.py` | 실제 시트 값으로 파서 검증 (실데이터는 저장소에 두지 않음) |
| `tests/code_gs_test.py` | `Code.gs` 를 가짜 Google 서비스 샌드박스에서 검증 |
| `tools/check_pii.py` | 개인정보·금지어 0건 검사 (금지어는 파일/환경변수로 전달) |
| `tools/build_single.py` | 미리보기용 단일 HTML 합본 생성 |
| `tools/make_icons.py` | 아이콘 생성 스크립트 |

## 빠른 미리보기

`index.html` 을 열면 **100% 가상의 데모 데이터** 3주가 바로 보입니다(연결 전 기본 모드).
파일 하나로 보고 싶으면 `tools/build_single.py` 가 만드는 `downloads/class-log-draft.html` (최신 합본은 `--out ../../downloads/class-log-v2-latest.html`) 을 열면 됩니다.

## 실제 시트 연결

1. 수업일지 스프레드시트 → **확장 프로그램 → Apps Script**
2. 새 프로젝트를 만들고 **프로젝트 이름을 먼저 `class-log` 로 정한다**
3. `apps-script/Code.gs` 전체를 붙여넣고 저장 (시트 ID·주소는 파일에 적지 않습니다 — 열려 있는 시트를 그대로 씁니다)
4. **배포 → 새 배포 → 유형 "웹 앱"**
   - 다음 사용자로 실행: **나**
   - 액세스 권한: **모든 사용자**
5. 나온 `/exec` 주소를 앱 **⚙ 설정**에 붙여넣고 `연결하고 확인`, 또는 주소 끝에 `#s=<주소>` 를 붙여 엽니다.
6. (선택) 편집 즉시 반영을 더 단단히 하려면 Apps Script 함수 목록에서 `installEditTrigger` 를 한 번 실행합니다.

연결 주소는 그 기기의 `localStorage` 에만 저장됩니다.

### Apps Script 엔드포인트

| 요청 | 응답 |
| --- | --- |
| `?action=ping` | `{ok, version, rev, sheetUrl, t}` — 10초 실시간 체크용 초경량 + 실행 중인 시트 주소 동적 반환 |
| `?action=tabs` | 주간 탭 목록(최신순) + 비주간 탭 이름 + `playTab` |
| `?action=week&tab=YY.M(N주)` | 해당 탭 **1개만** `A1:M25` 읽어 `values` 반환 (`tab` 생략 시 오늘 주간 또는 최신 주간 자동) |
| `?action=bundle&limit=12\|all` | 검색용 주간 탭 묶음 + `놀이수집` 행 |
| `?action=special&tab=놀이수집` | 비주간 탭 원본 값 |

모든 응답은 `callback=함수명` 을 붙이면 JSONP 로 돌아갑니다. 프론트는 `fetch` → 실패 시 JSONP 폴백.

## 빠르게 반영되는 구조

- `week` 는 탭 1개(`A1:M25`)만 읽습니다. `CacheService`(600초)에 탭별로 캐시합니다.
- 모든 캐시 키에 `rev` 가 들어갑니다. `onEdit` 간단 트리거 또는 `ping` 이 Drive 수정시각을 보고 `rev` 를 갱신하면 옛 캐시는 즉시 무시됩니다.
- 프론트는 켜자마자 `localStorage` 캐시로 0초 만에 화면을 그리고, 뒤에서 `ping → tabs → week` 만 다시 받습니다(SWR).
- `⚡ 실시간 자동 반영` 이 켜져 있으면 10초마다 `ping` 만 호출하고, `rev` 가 바뀐 경우에만 현재 탭을 다시 받습니다.
- 검색 인덱스는 최초 1회 `bundle&limit=all` 을 백그라운드로 받아 `localStorage` 에 저장합니다. 검색은 그 뒤 전부 로컬에서 처리합니다.

## 시트 파서 규칙 (양식 변경 없음)

- Row 1 `B:F`: 체크박스(`TRUE` → 휴일 배지) / Row 2 `B:F`: 날짜 / `H2:I2` 템플릿 문구(`링크삽입 기능` 등)는 스크랩에서 제외
- Row 3~: **A열 텍스트(`N교시`, `점심`)를 기준으로 동적 매칭**. 교시 헤더 행 바로 아래 행을 내용 행으로 읽고, 점심 행은 내용 행이 없어도 됩니다(탭마다 행 위치가 달라도 동작).
- 과목 뱃지는 `과학(담)` → `과학` 처럼 괄호를 떼어 색을 고릅니다.
- 본문: `https://…` 자동 추출 → `인디스쿨 · 유튜브 · 웹게임 · 블로그 · 링크` 버튼으로 분리. 줄이 4줄 이상이거나 180자가 넘으면 `원문 전체 보기` 로 접습니다.
- 준비물: `인쇄 · 출력 · 준비물 · ★ · 태블릿 · 하이러닝 업로드 · 검사` 가 들어간 줄만 추출해 체크리스트로 만들고 체크 상태는 기기에 저장합니다.
- 스크랩: 행 3~25, **G~M열**(G열도 아이디어 메모로 쓰이는 탭이 있어 포함). L·M열의 `순/과목` 목록(17행~)과 템플릿 문구는 제외.
- `놀이수집` 탭: `놀이명 | 링크 | 출처` → 아이디어 보관함 카드.
- 상세 모달: 같은 과목의 직전 주 마지막 수업 메모 1줄을 자동 매칭합니다.

## 보안 · 개인정보

- 시트는 **읽기만** 합니다. 쓰기 API 가 없습니다.
- 저장소 코드에는 시트 ID·실제 `/exec` 주소·학교명·실명·학생 이름·실데이터가 0바이트입니다. 데모 데이터와 링크(`*.example`)는 전부 가상입니다.
- `tools/check_pii.py` 로 구조적 패턴(시트 ID·배포 URL·전화·이메일)과 금지어 목록을 검사합니다. 금지어는 저장소에 적지 말고 파일/환경변수로 넘깁니다.

```bash
python3 tools/check_pii.py
python3 tools/check_pii.py --forbidden-file /path/to/tokens.txt --extra ../../downloads/class-log-draft.html
```

## 검증

```bash
# 1) E2E — 데모(1280×800 · 390×844) + 모의 Apps Script(실시간 연결·10초 반영)
python3 tests/e2e.py
# 2) 실제 시트 파서 검증 — gog 로 받은 JSON 은 저장소 밖(로컬)에만 둡니다
python3 tests/parser_real_test.py --sample "26.12(4주)=/path/cl_4.json" --sample "26.12(3주)=/path/cl_3.json" --expect /path/expect.json
# 3) Code.gs 샌드박스 검증
python3 tests/code_gs_test.py
```

## 배포 (GitHub Pages)

- 저장소: `https://github.com/wjoehasa-eng/class-log` (Public)
- 라이브: `https://wjoehasa-eng.github.io/class-log/`
- `sh deploy.sh` — `main`을 올리고 `gh-pages` 내용을 `main`과 똑같이 맞춰 올립니다 (Pages 게시: `gh-pages` /).

## 수업일지 시트 연결 (시트마다 한 번)

1. `2026_수업일지` 시트 → **확장 프로그램 → Apps Script** → 새 프로젝트 이름을 먼저 `class-log` 로 정하고 `apps-script/Code.gs` 전체를 붙여넣기
2. **배포 → 새 배포 → 웹 앱** (실행: 나 · 액세스: 모든 사용자) → `/exec` 주소 복사
3. 앱 주소 뒤에 `#s=</exec 주소>` 를 붙여 열면 `ping` 응답의 `sheetUrl` 로 **구글 시트 원본 열기** 버튼이 자동으로 켜집니다. 폰 홈 화면에 설치하거나 `나만의 포털`에 등록해 쓰면 됩니다.
