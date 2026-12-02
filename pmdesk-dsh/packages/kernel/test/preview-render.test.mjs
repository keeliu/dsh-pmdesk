import test from 'node:test'
import assert from 'node:assert/strict'
import { zipSync, strToU8 } from 'fflate'
import { renderFilePreview, markdownToHtml } from '../src/server/services/preview-render.mjs'

const bufferOf = (text) => Buffer.from(text, 'utf8')

function zip(files) {
  const entries = {}
  for (const [name, text] of Object.entries(files)) entries[name] = strToU8(text)
  return Buffer.from(zipSync(entries))
}

test('markdown renders headings, lists and emphasis', () => {
  const html = markdownToHtml('# 标题\n\n- 甲\n- 乙\n\n**加粗** 与 `code`')
  assert.match(html, /<h1>标题<\/h1>/)
  assert.match(html, /<li>甲<\/li>/)
  assert.match(html, /<strong>加粗<\/strong>/)
  assert.match(html, /<code>code<\/code>/)
})

test('an HTML file is returned raw so its own styles survive', () => {
  const source = '<!doctype html><html><body><p>x</p></body></html>'
  const rendered = renderFilePreview({ name: 'a.html', ext: 'html', buffer: bufferOf(source) })
  assert.equal(rendered.kind, 'raw')
  assert.equal(Buffer.from(rendered.body).toString('utf8'), source)
})

test('markdown and CSV are wrapped in a preview page', () => {
  const md = renderFilePreview({ name: '需求.md', ext: 'md', buffer: bufferOf('# 需求\n') })
  assert.equal(md.kind, 'html')
  assert.match(md.body, /<h1>需求<\/h1>/)
  assert.match(md.body, /content-security-policy|需求/)
  const csv = renderFilePreview({ name: '清单.csv', ext: 'csv', buffer: bufferOf('姓名,部门\n张三,销售\n') })
  assert.match(csv.body, /<th>姓名<\/th>/)
  assert.match(csv.body, /<td>张三<\/td>/)
})

test('json is pretty printed and unknown binaries explain themselves', () => {
  const json = renderFilePreview({ name: 'x.json', ext: 'json', buffer: bufferOf('{"a":1}') })
  assert.match(json.body, /&quot;a&quot;|<code>/)
  const bin = renderFilePreview({ name: 'x.bin', ext: 'bin', buffer: bufferOf('abc') })
  assert.match(bin.body, /暂不支持在浏览器内预览/)
})

test('pdf and images are handed to the browser untouched', () => {
  const pdf = renderFilePreview({ name: 'a.pdf', ext: 'pdf', buffer: bufferOf('%PDF-1.4') })
  assert.equal(pdf.kind, 'raw')
  assert.match(pdf.mime, /application\/pdf/)
  const png = renderFilePreview({ name: 'a.png', ext: 'png', buffer: bufferOf('png') })
  assert.equal(png.kind, 'raw')
  assert.match(png.mime, /image\/png/)
})

test('a docx becomes headings, paragraphs, lists and tables', () => {
  const buffer = zip({
    'word/document.xml': `<?xml version="1.0"?><w:document><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>总览</w:t></w:r></w:p>
      <w:p><w:r><w:t>正文段落</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>列表项</w:t></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>字段</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>说明</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:t>姓名</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>客户名称</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    </w:body></w:document>`,
  })
  const rendered = renderFilePreview({ name: '说明书.docx', ext: 'docx', buffer })
  assert.match(rendered.body, /<h1>总览<\/h1>/)
  assert.match(rendered.body, /<p>正文段落<\/p>/)
  assert.match(rendered.body, /<li>列表项<\/li>/)
  assert.match(rendered.body, /<th>字段<\/th>/)
  assert.match(rendered.body, /<td>姓名<\/td>/)
})

test('a broken docx reports a conversion failure instead of a blank page', () => {
  assert.throws(
    () => renderFilePreview({ name: 'bad.docx', ext: 'docx', buffer: bufferOf('not a zip') }),
    /Word 文件解析失败|invalid|zip/i,
  )
})

test('an xlsx renders one table per sheet with a header row', () => {
  const buffer = zip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="客户清单" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>姓名</t></si><si><t>部门</t></si><si><t>张三</t></si></sst>',
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
      <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="inlineStr"><is><t>销售</t></is></c></row>
    </sheetData></worksheet>`,
  })
  const rendered = renderFilePreview({ name: '清单.xlsx', ext: 'xlsx', buffer })
  assert.match(rendered.body, /<h2>客户清单<\/h2>/)
  assert.match(rendered.body, /<th>姓名<\/th>/)
  assert.match(rendered.body, /<td>张三<\/td>/)
})
