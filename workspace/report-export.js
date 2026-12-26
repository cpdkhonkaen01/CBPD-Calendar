const workspaceExport = (() => {
  const utf8 = new TextEncoder();
  const xml = value => String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function download(blob, filename) {
    const address = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = address;
    anchor.download = filename;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(address), 10000);
  }

  function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (const byte of bytes) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xEDB88320 : 0);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function zip(entries) {
    const local = [], central = [];
    let offset = 0, directorySize = 0;
    for (const [path, text] of entries) {
      const name = utf8.encode(path), body = utf8.encode(text), checksum = crc32(body);
      const localHeader = new ArrayBuffer(30), directory = new ArrayBuffer(46);
      const l = new DataView(localHeader), c = new DataView(directory);
      l.setUint32(0, 0x04034b50, true);
      l.setUint16(4, 20, true);
      l.setUint16(12, 33, true);
      l.setUint32(14, checksum, true);
      l.setUint32(18, body.length, true);
      l.setUint32(22, body.length, true);
      l.setUint16(26, name.length, true);
      c.setUint32(0, 0x02014b50, true);
      c.setUint16(4, 20, true);
      c.setUint16(6, 20, true);
      c.setUint16(14, 33, true);
      c.setUint32(16, checksum, true);
      c.setUint32(20, body.length, true);
      c.setUint32(24, body.length, true);
      c.setUint16(28, name.length, true);
      c.setUint32(42, offset, true);
      local.push(localHeader, name, body);
      central.push(directory, name);
      offset += localHeader.byteLength + name.length + body.length;
      directorySize += directory.byteLength + name.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, directorySize, true);
    end.setUint32(16, offset, true);
    return new Blob([...local, ...central, end.buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  function excel(rows, title) {
    const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
    const docRelationship = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const sheet = '<worksheet xmlns="' + ns + '"><sheetData>' + rows.map((row, i) =>
      '<row r="' + (i + 1) + '">' + row.map(value => typeof value === 'number' && Number.isFinite(value)
        ? '<c><v>' + value + '</v></c>' : '<c t="inlineStr"><is><t xml:space="preserve">' + xml(value) + '</t></is></c>'
      ).join('') + '</row>').join('') + '</sheetData></worksheet>';
    const entries = [
      ['[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
      ['_rels/.rels', '<Relationships xmlns="' + relationships + '"><Relationship Id="rId1" Type="' + docRelationship +
        '/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
      ['xl/workbook.xml', '<workbook xmlns="' + ns + '" xmlns:r="' + docRelationship +
        '"><sheets><sheet name="รายงาน" sheetId="1" r:id="rId1"/></sheets></workbook>'],
      ['xl/_rels/workbook.xml.rels', '<Relationships xmlns="' + relationships + '"><Relationship Id="rId1" Type="' + docRelationship +
        '/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
      ['xl/worksheets/sheet1.xml', sheet],
    ].map(([name, part]) => [name, header + part]);
    download(zip(entries), title + '.xlsx');
  }

  function png(rows, title) {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    const ctx = canvas.getContext('2d');
    const wrap = (text, width) => {
      const words = Array.from(new Intl.Segmenter('th', { granularity: 'word' }).segment(text), part => part.segment);
      const lines = [];
      let current = '';
      for (const word of words) {
        if (current && ctx.measureText(current + word).width > width) { lines.push(current); current = ''; }
        current += word;
      }
      lines.push(current);
      return lines;
    };
    ctx.font = '24px Tahoma, sans-serif';
    const lines = rows.flatMap(row => wrap(row.map(value => String(value ?? '')).join('   ·   '), 1100));
    canvas.height = Math.max(240, 110 + lines.length * 38);
    ctx.fillStyle = '#f0f7f4';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#075d47';
    ctx.fillRect(0, 0, canvas.width, 55);
    ctx.fillStyle = '#17382f';
    ctx.font = '24px Tahoma, sans-serif';
    for (const [index, line] of lines.entries()) ctx.fillText(line, 42, 93 + index * 38, 1116);
    canvas.toBlob(blob => { if (blob) download(blob, title + '.png'); }, 'image/png');
  }

  function pdf(panel) {
    document.body.classList.add('print-workspace-report');
    panel.classList.add('print-target');
    try { window.print(); }
    finally {
      document.body.classList.remove('print-workspace-report');
      panel.classList.remove('print-target');
    }
  }

  return { excel, png, pdf };
})();
