#!/usr/bin/env python3
"""Public 저장소에 개인정보·금지어가 0건인지 검사한다.

검사 스크립트 자체에는 실제 실명·시트 ID를 적지 않는다. 금지어는 파일/환경변수로 받는다.

사용 예:
  python3 tools/check_pii.py
  python3 tools/check_pii.py --forbidden-file _tmp/pii_tokens.txt --extra ../../downloads/class-log-draft.html

검사 항목
  · 구조적 패턴: 구글 스프레드시트 ID(긴 1… 토큰), 실제 배포된 Apps Script /exec 주소, 휴대폰 번호, 이메일
  · 금지어 목록(있으면): 한글 토큰은 앞뒤에 다른 한글이 붙지 않을 때만 잡는다(두 글자 이름이 다른 낱말 안에 우연히 들어간 경우를 걸러내기 위함)
"""
import argparse, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)               # work/class-log
TEXT_EXT = {'.html', '.htm', '.js', '.css', '.json', '.webmanifest', '.md', '.txt', '.gs', '.py', '.yml', '.yaml', '.csv'}
STRUCT = [
    ('spreadsheet-id', re.compile(r'(?<![A-Za-z0-9_-])1[A-Za-z0-9_-]{42,}(?![A-Za-z0-9_-])')),
    ('gas-exec-url', re.compile(r'script\.google\.com/macros/s/[A-Za-z0-9_-]{16,}')),
    ('phone-kr', re.compile(r'(?<!\d)01[016789][-.\s]?\d{3,4}[-.\s]?\d{4}(?!\d)')),
    ('email', re.compile(r'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}')),
]
# 문서·안내에 정상적으로 들어가는 자리표시 예외
ALLOW = [
    re.compile(r'script\.google\.com/macros/s/[A-Za-z0-9_-]{0,6}$'),  # 없음(형식상 안전장치)
]


def token_pattern(tok):
    tok = tok.strip()
    if not tok:
        return None
    if re.search(r'[가-힣]', tok):
        return re.compile(r'(?<![가-힣])' + re.escape(tok) + r'(?![가-힣])')
    return re.compile(re.escape(tok), re.I)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default=ROOT)
    ap.add_argument('--extra', action='append', default=[], help='추가로 검사할 파일 경로(워크스페이스 기준 또는 절대경로)')
    ap.add_argument('--forbidden-file', default='', help='한 줄에 하나씩 금지어')
    ap.add_argument('--forbidden', action='append', default=[], help='금지어 직접 지정')
    args = ap.parse_args()

    workspace = os.path.dirname(os.path.dirname(os.path.abspath(args.root)))
    files = []
    for dirpath, dirnames, filenames in os.walk(args.root):
        dirnames[:] = [d for d in dirnames if d not in ('.git', 'node_modules', '__pycache__')]
        for fn in filenames:
            if os.path.splitext(fn)[1].lower() in TEXT_EXT:
                files.append(os.path.join(dirpath, fn))
    for ex in args.extra:
        p = ex if os.path.isabs(ex) else os.path.join(workspace, ex)
        if os.path.exists(p):
            files.append(p)
        else:
            print(f'[warn] --extra 파일이 없습니다: {ex}')
    files.sort()

    tokens = list(args.forbidden)
    if args.forbidden_file and os.path.exists(args.forbidden_file):
        for line in open(args.forbidden_file, encoding='utf-8'):
            t = line.strip()
            if t and not t.startswith('#'):
                tokens.append(t)
    env = os.environ.get('CLASSLOG_FORBIDDEN', '')
    if env:
        tokens += [t.strip() for t in env.split(',') if t.strip()]
    token_pats = []
    seen = set()
    for t in tokens:
        if t in seen:
            continue
        seen.add(t)
        pat = token_pattern(t)
        if pat:
            token_pats.append((t, pat))

    hits = []
    for path in files:
        try:
            text = open(path, encoding='utf-8').read()
        except UnicodeDecodeError:
            continue
        rel = os.path.relpath(path, workspace)
        for lineno, line in enumerate(text.splitlines(), 1):
            # data:image/…;base64,… 는 긴 무작위 문자열이라 시트 ID 검사에서 뺀다
            scan = re.sub(r'data:image/[A-Za-z0-9.+-]+;base64,[A-Za-z0-9+/=]+', 'data:image;B64', line)
            for name, pat in STRUCT:
                for m in pat.finditer(scan):
                    if name == 'gas-exec-url' and any(a.search(m.group(0)) for a in ALLOW):
                        continue
                    hits.append((rel, lineno, name, m.group(0)[:60]))
            for tok, pat in token_pats:
                if pat.search(scan):
                    hits.append((rel, lineno, 'forbidden-token', tok))

    print(f'scanned {len(files)} files, {len(token_pats)} forbidden tokens, {len(STRUCT)} structural patterns')
    if hits:
        print(f'FAIL — {len(hits)} hits')
        for rel, ln, name, sample in hits[:80]:
            print(f'  {rel}:{ln} [{name}] {sample!r}')
        return 1
    print('OK — 0 hits (개인정보·금지어 없음)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
