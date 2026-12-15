/* ESC/POS printer commands, copied from the KLF Dispatch app (same printers, same behaviour).
 * Used for the 80mm weft yarn slip. Every builder returns { bytes: Uint8Array, preview: string }.
 */
(function (global) {
  'use strict';

  // Thermal printers only know plain ASCII in their default code page.
  function ascii(s) {
    return String(s == null ? '' : s)
      .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
      .replace(/[–—]/g, '-').replace(/•/g, '*').replace(/×/g, 'x')
      .replace(/[\t\r\n]+/g, ' ')
      .replace(/[^\x20-\x7E]/g, '');
  }

  // ---- Logo: a black/white bitmap made once from logo.png ----
  // logo = { w, h, rows: Uint8Array (row-major, MSB first, 1 = black) }
  const logos = {};
  function setLogo(kind, bmp) { logos[kind] = bmp; }
  function makeBitmap(img, widthDots, threshold, thicken) {
    const w = Math.max(8, Math.round(widthDots / 8) * 8);
    const h = Math.max(1, Math.round((img.naturalHeight || img.height) * w / (img.naturalWidth || img.width)));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h);
    const px = g.getImageData(0, 0, w, h).data;
    const bpr = w / 8, rows = new Uint8Array(bpr * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      if (px[i + 3] > 100 && lum < (threshold || 150)) rows[y * bpr + (x >> 3)] |= (0x80 >> (x & 7));
    }
    // bolder: grow every black dot by one dot right and down so thin logo lines print solid
    for (let t = 0; t < (thicken || 0); t++) {
      const src = rows.slice();
      const on = (x, y) => x >= 0 && y >= 0 && (src[y * bpr + (x >> 3)] & (0x80 >> (x & 7)));
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
        if (on(x - 1, y) || on(x, y - 1) || on(x - 1, y - 1)) rows[y * bpr + (x >> 3)] |= (0x80 >> (x & 7));
    }
    return { w, h, rows };
  }
  // Loads the logo picture and prepares slip + sticker versions. Safe to call when there is no logo.
  function loadLogo(src) {
    return new Promise((resolve) => {
      if (typeof Image === 'undefined') return resolve(false);
      const img = new Image();
      img.onload = () => {
        try { setLogo('slip', makeBitmap(img, 112, 170, 2)); setLogo('label', makeBitmap(img, 48)); resolve(true); }
        catch (e) { resolve(false); }
      };
      img.onerror = () => resolve(false);
      img.src = src;
    });
  }

  // Long address splits after its last comma, e.g. '..., Erumapalayam (PO),' / 'Salem - 636015'
  function headerLines(h, cols) {
    h = ascii(h).trim();
    const i = h.lastIndexOf(', ');
    if (h.length <= cols || i < 0 || i + 1 > cols) return wrap(h, cols);
    return wrap(h.slice(0, i + 1), cols).concat(wrap(h.slice(i + 2), cols));
  }

  function fmt(n, d) { return (Number(n) || 0).toFixed(d == null ? 2 : d); }

  function wrap(text, width) {
    const words = ascii(text).split(' ');
    const lines = [];
    let cur = '';
    for (const w of words) {
      if (!w) continue;
      if ((cur + (cur ? ' ' : '') + w).length <= width) cur += (cur ? ' ' : '') + w;
      else {
        if (cur) lines.push(cur);
        let rest = w;
        while (rest.length > width) { lines.push(rest.slice(0, width)); rest = rest.slice(width); }
        cur = rest;
      }
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [''];
  }

  // ---------------- ESC/POS ----------------
  class EscPos {
    constructor(cols) { this.cols = cols || 48; this.buf = []; this.prev = []; this.raw(0x1b, 0x40); }
    raw(...b) { for (const x of b) this.buf.push(x & 0xff); return this; }
    str(s) { const a = ascii(s); for (let i = 0; i < a.length; i++) this.buf.push(a.charCodeAt(i)); return this; }
    align(a) { return this.raw(0x1b, 0x61, a === 'center' ? 1 : a === 'right' ? 2 : 0); }
    bold(on) { return this.raw(0x1b, 0x45, on ? 1 : 0); }
    dark(on) { return this.raw(0x1b, 0x47, on ? 1 : 0); }
    size(w, h) { return this.raw(0x1d, 0x21, ((w - 1) << 4) | (h - 1)); }
    invert(on) { return this.raw(0x1d, 0x42, on ? 1 : 0); }
    // one printed line; size multiplies character width
    line(text, opt) {
      opt = opt || {};
      const w = opt.w || 1, h = opt.h || 1;
      this.align(opt.align || 'left').bold(!!opt.bold).dark(!!opt.dark).size(w, h).invert(!!opt.invert);
      this.str(text).raw(0x0a);
      this.invert(false).size(1, 1).bold(false).dark(false).align('left');
      const width = Math.floor(this.cols / w);
      const t = ascii(text);
      const pad = opt.align === 'center' ? Math.max(0, Math.floor((width - t.length) / 2)) :
                  opt.align === 'right' ? Math.max(0, width - t.length) : 0;
      this.prev.push((w > 1 ? '' : '') + ' '.repeat(pad * w) + (w > 1 ? t.split('').join(' ') : t));
      return this;
    }
    lr(left, right, opt) {
      opt = opt || {};
      const w = opt.w || 1;
      const width = Math.floor(this.cols / w);
      const l = ascii(left), r = ascii(right);
      if (l.length + r.length + 1 <= width) return this.line(l + ' '.repeat(width - l.length - r.length) + r, opt);
      // label on its own line, value wrapped and right-aligned
      this.line(l, opt);
      for (const part of wrap(r, width)) this.line(part, Object.assign({}, opt, { align: 'right' }));
      return this;
    }
    rule(ch) { return this.line((ch || '-').repeat(this.cols)); }
    feed(n) { this.raw(0x1b, 0x64, n || 1); for (let i = 0; i < (n || 1); i++) this.prev.push(''); return this; }
    qr(data, size) {
      const d = ascii(data);
      const len = d.length + 3;
      this.align('center');
      this.raw(0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00);      // model 2
      this.raw(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, size || 6);        // module size
      this.raw(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31);             // error level M
      this.raw(0x1d, 0x28, 0x6b, len & 0xff, (len >> 8) & 0xff, 0x31, 0x50, 0x30); this.str(d);
      this.raw(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30);             // print
      this.raw(0x0a).align('left');
      this.prev.push('[ QR: ' + d + ' ]');
      return this;
    }
    image(bmp) {
      if (!bmp) return this;
      const bpr = bmp.w / 8;
      this.align('center');
      this.raw(0x1d, 0x76, 0x30, 0x00, bpr & 0xff, (bpr >> 8) & 0xff, bmp.h & 0xff, (bmp.h >> 8) & 0xff);
      for (let i = 0; i < bmp.rows.length; i++) this.buf.push(bmp.rows[i]);
      this.raw(0x0a).align('left');
      this.prev.push('[ LOGO ]');
      return this;
    }
    cut() { this.raw(0x1d, 0x56, 0x42, 0x00); this.prev.push('-- cut --'); return this; }
    result() { return { bytes: new Uint8Array(this.buf), preview: this.prev.join('\n') }; }
  }

  function testSlip(cols) {
    const p = new EscPos(cols || 48);
    p.line('KLF WEAVERS - TEST', { align: 'center', bold: true, w: 2, h: 2 });
    p.rule('=');
    p.line('Slip printer is connected.', { align: 'center' });
    p.line('1234567890'.repeat(5).slice(0, p.cols));
    p.cut();
    return p.result();
  }
  function toBase64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  global.Printers = { EscPos, headerLines, testSlip, toBase64, ascii, wrap, loadLogo, logo: () => logos.slip };
})(typeof window !== 'undefined' ? window : globalThis);
