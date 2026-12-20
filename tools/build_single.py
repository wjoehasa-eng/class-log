#!/usr/bin/env python3
"""index.html + styles.css + app.js 를 하나로 합쳐 미리보기용 단일 HTML 초안을 만든다.

  python3 tools/build_single.py
  → <workspace>/downloads/class-log-draft.html (데모 데이터 내장, 파일 하나로 열림)
  python3 tools/build_single.py --out ../../downloads/class-log-v2-latest.html
"""
import argparse, base64, os, re

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)                       # work/class-log
WORKSPACE = os.path.dirname(os.path.dirname(ROOT))


def build(out_path):
    html = open(os.path.join(ROOT, 'index.html'), encoding='utf-8').read()
    css = open(os.path.join(ROOT, 'styles.css'), encoding='utf-8').read()
    js = open(os.path.join(ROOT, 'app.js'), encoding='utf-8').read()
    icon_b64 = base64.b64encode(open(os.path.join(ROOT, 'icon-192.png'), 'rb').read()).decode('ascii')
    data_icon = 'data:image/png;base64,' + icon_b64

    # PWA 링크·외부 파일 참조를 인라인으로 바꾼다
    html = re.sub(r'<link rel="manifest"[^>]*>\s*', '', html)
    html = re.sub(r'<link rel="icon"[^>]*>', '<link rel="icon" type="image/png" href="' + data_icon + '">', html)
    html = re.sub(r'<link rel="apple-touch-icon"[^>]*>\s*', '', html)
    html = html.replace('src="icon-192.png"', 'src="' + data_icon + '"')
    assert '<link rel="stylesheet" href="styles.css' in html
    html = re.sub(r'<link rel="stylesheet" href="styles\.css[^"]*">',
                  lambda m: '<style>\n' + css + '\n</style>', html, count=1)
    assert '<script src="app.js' in html
    html = re.sub(r'<script src="app\.js[^"]*"></script>',
                  lambda m: '<script>\nwindow.__CLASSLOG_SINGLE__ = true;\n' + js.replace('</script>', '<\\/script>') + '\n</script>', html, count=1)

    vm = re.search(r"var VERSION = '([^']+)'", js)
    ver = vm.group(1) if vm else '1.0.0'
    note = ('<!-- 수업일지 자동 정돈 웹앱 · 단일 HTML 초안 (v' + ver + ')\n'
            '     모든 데이터는 100% 가상의 데모입니다. 실제 시트 연결은 index.html + Apps Script(Code.gs) 로 합니다. -->\n')
    html = html.replace('<!doctype html>', '<!doctype html>\n' + note, 1)

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    open(out_path, 'w', encoding='utf-8').write(html)
    # 남은 외부 참조 확인 (헤더의 link/script 태그만)
    head = html.split('<div id="app">', 1)[0]
    leftovers = re.findall(r'<link[^>]+href="(?!data:|#)([^"]+)"|<script[^>]+src="([^"]+)"', head)
    leftovers = [x for pair in leftovers for x in pair if x]
    print(f'saved {out_path} ({os.path.getsize(out_path):,} bytes)')
    print('external refs left:', leftovers or 'none')
    assert not leftovers, leftovers
    return out_path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=os.path.join(WORKSPACE, 'downloads', 'class-log-draft.html'))
    args = ap.parse_args()
    build(args.out)


if __name__ == '__main__':
    main()
