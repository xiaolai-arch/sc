/** Extract selectable PDF text locally. Each page remains labelled in the note. */
export async function readPdfMaterial(file: File): Promise<string> {
  const pdfjs = await import('pdfjs-dist');
  const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const task = pdfjs.getDocument({ data: await file.arrayBuffer() });
  const document = await task.promise;
  try {
    if (document.numPages > 150) throw new Error('PDF 超过 150 页，请先拆分文件。');
    const pages: string[] = [];
    let total = 0;
    for (let pageNo = 1; pageNo <= document.numPages; pageNo++) {
      const page = await document.getPage(pageNo);
      const content = await page.getTextContent();
      const text = content.items.map((item) => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim();
      if (text) { total += text.length; if (total > 190_000) throw new Error('PDF 文本过长，请先拆分文件。'); }
      pages.push(`### 第 ${pageNo} 页\n\n${text || '（本页未提取到文字；图片或扫描页暂不支持识别。）'}`);
      page.cleanup();
    }
    if (total === 0) throw new Error('PDF 没有可提取的文字；扫描件暂不支持识别。');
    return pages.join('\n\n');
  } finally {
    await task.destroy();
  }
}
