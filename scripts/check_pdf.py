#!/usr/bin/env python3
# 检查走查产生的打印 PDF：尺寸上限、跨页表头重复、中文可读、敏感内容泄漏，并渲染页面 PNG。
# 用法: python check_pdf.py <out.json> <pdf> [pdf ...]
import sys, os, json, unicodedata, re

def main():
    out_json = sys.argv[1]
    pdfs = sys.argv[2:]
    try:
        import pymupdf as fitz  # 优先新版包名
    except Exception:
        import fitz  # type: ignore

    render_dir = os.path.join(os.path.dirname(out_json), 'pdf-pages')
    os.makedirs(render_dir, exist_ok=True)

    leak_patterns = [
        'LEAKCHECK_PRIVATE_9F3A', 'LEAKCHECK_EXTERNAL_7C21', 'LEAKCHECK_EMBED_4D88',
        'ext.example-lib.test', 'embed.example-lib.test', 'private-editor-notes',
        '馆员改稿备注', '外站报名', '内嵌直播',
    ]
    results = []
    for pdf in pdfs:
        rec = {'file': os.path.abspath(pdf), 'name': os.path.basename(pdf), 'bytes': os.path.getsize(pdf)}
        doc = fitz.open(pdf)
        rec['pageCount'] = doc.page_count
        pages = []
        full_norm = ''
        for i, page in enumerate(doc):
            raw = page.get_text()
            norm = unicodedata.normalize('NFKC', raw)
            full_norm += norm + '\n'
            png = os.path.join(render_dir, f"{os.path.splitext(os.path.basename(pdf))[0]}-p{i+1}.png")
            pix = page.get_pixmap(dpi=110)
            pix.save(png)
            pages.append({
                'page': i + 1,
                'chars': len(norm.strip()),
                'headerCodeCol': '事项码' in norm,
                'headerVenueCol': '到席位置' in norm,
                'headerTimeCol': '时间刻度' in norm,
                'render': os.path.relpath(png, os.path.dirname(out_json)),
            })
        rec['pages'] = pages
        rec['under2MiB'] = rec['bytes'] <= 2 * 1024 * 1024
        # 跨页标题可读性：每一页都应重复列标题（thead display:table-header-group）
        rec['headerRepeatedEveryPage'] = all(p['headerCodeCol'] and p['headerVenueCol'] and p['headerTimeCol'] for p in pages)
        rec['cjkReadable'] = ('接待' in full_norm and '到席位置' in full_norm and '交班回执' in full_norm)
        rec['receiptCodesFound'] = sorted(set(re.findall(r'HB-20261209-T[123]-V[12]', full_norm)))
        rec['leakHits'] = [p for p in leak_patterns if p in full_norm]
        rec['leakClean'] = len(rec['leakHits']) == 0
        results.append(rec)
        doc.close()

    summary = {
        'pdfCount': len(results),
        'allUnder2MiB': all(r['under2MiB'] for r in results),
        'allHeadersRepeated': all(r['headerRepeatedEveryPage'] for r in results),
        'allCjkReadable': all(r['cjkReadable'] for r in results),
        'allLeakClean': all(r['leakClean'] for r in results),
        'pdfs': results,
    }
    with open(out_json, 'w', encoding='utf-8') as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    print(json.dumps({k: v for k, v in summary.items() if k != 'pdfs'}, ensure_ascii=False, indent=2))
    for r in results:
        print(f"- {r['name']}: {r['bytes']}B, {r['pageCount']}页, 表头跨页={r['headerRepeatedEveryPage']}, 中文={r['cjkReadable']}, 泄漏={r['leakHits']}")

if __name__ == '__main__':
    main()
