// 核心模块单元测试：覆盖本地 TXT/EPUB 解析、书旗解析与安全校验、自定义 HTML 书源引擎及存储/Legado 转换
import AdmZip from 'adm-zip'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import iconv from 'iconv-lite'
import { decodeBytesAuto, parseLocalFile, splitTxtChapters } from '../src/localParser.js'
import {
  createShuqiSource,
  decodeShuqiFreeContent,
  parseShuqiChaptersHtml,
  parseShuqiSearchHtml,
  validateOfficialShuqiUrl,
} from '../src/shuqi.js'
import {
  applyContentReplacements,
  encodeKeyword,
  parseHtmlContent,
  parseHtmlSearchResults,
  parseHtmlToc,
} from '../src/sourceEngine.js'
import { convertLegadoSource, ReaderStorage, translateLegadoRule } from '../src/storage.js'
import type { BookSource } from '../src/types.js'

describe('localParser 本地解析器', () => {
  it('能正确识别 UTF-8 与 GB18030 编码并按中文章节标题切分', () => {
    const gbkBuf = iconv.encode('作者：测试作者\n\n第一章 初入江湖\n少年背剑出门。\n\n第二章 风起云涌\n山雨欲来。', 'gb18030')
    const decoded = decodeBytesAuto(gbkBuf)
    assert.ok(decoded.includes('第一章 初入江湖'))

    const chapters = splitTxtChapters(decoded)
    assert.equal(chapters.length, 2)
    assert.equal(chapters[0].title, '第一章 初入江湖')
    assert.equal(chapters[0].content, '少年背剑出门。')
    assert.equal(chapters[1].title, '第二章 风起云涌')
  })

  it('能解析本地 EPUB 电子书元数据与章节正文', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rwkk-epub-'))
    try {
      const epubPath = join(dir, 'sample.epub')
      const zip = new AdmZip()
      zip.addFile(
        'META-INF/container.xml',
        Buffer.from(
          `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
        ),
      )
      zip.addFile(
        'OEBPS/content.opf',
        Buffer.from(
          `<package><metadata><dc:title>测试古籍</dc:title><dc:creator>古人</dc:creator></metadata>
           <manifest><item id="c1" href="ch1.xhtml"/></manifest>
           <spine><itemref idref="c1"/></spine></package>`,
        ),
      )
      zip.addFile(
        'OEBPS/ch1.xhtml',
        Buffer.from(`<html><body><h1>第一回</h1><div><p>开篇第一段。</p><p>第二段内容。</p></div></body></html>`),
      )
      zip.writeZip(epubPath)

      const book = parseLocalFile(epubPath)
      assert.equal(book.title, '测试古籍')
      assert.equal(book.author, '古人')
      assert.equal(book.chapters.length, 1)
      assert.equal(book.chapters[0].title, '第一回')
      assert.equal(book.chapters[0].content, '开篇第一段。\n\n第二段内容。')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('能解析本地 TXT 文件并提取作者', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rwkk-txt-'))
    try {
      const txtPath = join(dir, '剑气.txt')
      writeFileSync(txtPath, '作者：云中客\n\n第1章 启程\n正文一。\n\n第2章 问道\n正文二。', 'utf8')
      const parsed = parseLocalFile(txtPath)
      assert.equal(parsed.title, '剑气')
      assert.equal(parsed.author, '云中客')
      assert.equal(parsed.chapters.length, 2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('shuqi 书旗解析与安全边界', () => {
  it('能解析搜索结果并过滤非法站外链接', () => {
    const html = `<div class="matchbook"><a class="bname" href="/book/12.html">青山</a>
      <div class="bauthor">作者：云川</div><a class="cover"><img src="//img-tailor.11222.cn/test.jpg"></a></div>
      <div class="searchlist-main"><ul>
      <li><a class="ellipsis" href="/book/12.html">青山</a></li>
      <li><a class="ellipsis" href="/book/38.html">见<i>青</i>山</a><p class="book-autor">作者：风</p></li>
      <li><a class="ellipsis" href="https://example.org/book/9.html">站外链接</a></li>
      </ul></div>`
    const result = parseShuqiSearchHtml(html, createShuqiSource(0), null)
    assert.equal(result.length, 2)
    assert.equal(result[0].author, '云川')
    assert.equal(result[0].coverUrl, 'https://img-tailor.11222.cn/test.jpg')
    assert.equal(result[1].title, '见青山')
    assert.equal(result[1].bookUrl, 'https://www.shuqi.com/book/38.html')
  })

  it('能识别目录顺序、VIP 章节并拦截非法外链', () => {
    const html = `<div class="chapterul">
      <a href="/reader?bid=123&amp;cid=321">1.第1章 开始</a>
      <a href="/reader?cid=321&amp;bid=123">1.重复</a>
      <a href="/reader?bid=124&amp;cid=111">其他书</a>
      <a href="/reader?bid=123&amp;cid=456">2.第2章 继续 <i class="vip-tag">VIP</i></a>
    </div>`
    const list = parseShuqiChaptersHtml(html, '123')
    assert.equal(list.length, 2)
    assert.equal(list[0].vip, false)
    assert.equal(list[1].title, '第2章 继续')
    assert.equal(list[1].vip, true)
    assert.equal(
      validateOfficialShuqiUrl(list[0].url),
      'https://t.shuqi.com/reader/123/?forceChapterId=321',
    )
    assert.throws(() => validateOfficialShuqiUrl('https://www.shuqi.com.evil.org/book/1.html'))
    assert.throws(() => validateOfficialShuqiUrl('file:///tmp/read'))
  })

  it('能正确解码书旗免费章节 ROT13+Base64 内容', () => {
    const plain = '第一段<br/>第二段'
    const b64 = Buffer.from(plain, 'utf8').toString('base64')
    const rot13 = b64.replace(/[A-Za-z]/g, (ch) => {
      const base = ch <= 'Z' ? 65 : 97
      return String.fromCharCode(((ch.charCodeAt(0) - base + 13) % 26) + base)
    })
    assert.equal(decodeShuqiFreeContent(rot13), '第一段\n\n第二段')
  })
})

describe('sourceEngine 与 ReaderStorage 兼容性', () => {
  it('能解析自定义 HTML 书源搜索、目录、正文与广告清理规则', () => {
    const source: BookSource = {
      id: 'test-html',
      name: '示例书源',
      sourceType: 'html',
      baseUrl: 'https://demo.example.com',
      enabled: true,
      groupName: '测试',
      charset: 'gbk',
      searchUrl: 'https://demo.example.com/s?q={{key}}',
      searchMethod: 'GET',
      searchBody: '',
      ruleSearchList: '.book-item',
      ruleSearchName: 'h3 a@text',
      ruleSearchAuthor: '.author@text',
      ruleSearchUrl: 'h3 a@href',
      ruleSearchCover: 'img@data-src||img@src',
      ruleSearchIntro: '.intro@text',
      ruleSearchLatest: '.latest@text',
      ruleTocUrl: '',
      ruleTocList: '#toc a',
      ruleTocTitle: '@text',
      ruleTocLink: '@href',
      ruleContent: '#content',
      ruleContentReplace: '请收藏本站.*',
      headersJson: '',
      createdAt: 1,
    }

    assert.equal(encodeKeyword('剑来', 'gbk'), '%BD%A3%C0%B4')

    const searchHtml = `<div class="book-item"><h3><a href="/b/1.html">雪中</a></h3><span class="author">烽火</span><img data-src="/c.jpg"/></div>`
    const books = parseHtmlSearchResults(searchHtml, source.baseUrl, source)
    assert.equal(books.length, 1)
    assert.equal(books[0].bookUrl, 'https://demo.example.com/b/1.html')
    assert.equal(books[0].coverUrl, 'https://demo.example.com/c.jpg')

    const tocHtml = `<div id="toc"><a href="/b/1/1.html">第一章</a><a href="/b/1/2.html">第二章</a></div>`
    const chapters = parseHtmlToc(tocHtml, 'https://demo.example.com/b/1.html', source)
    assert.equal(chapters.length, 2)
    assert.equal(chapters[1].url, 'https://demo.example.com/b/1/2.html')

    const contentHtml = `<div id="content"><p>风雪夜归人。</p><p>请收藏本站最新域名</p></div>`
    const content = parseHtmlContent(contentHtml, source)
    assert.equal(content, '风雪夜归人。')
    assert.equal(applyContentReplacements('正文\n广告词', '广告.*'), '正文')
  })

  it('能转换 Legado 书源规则并保持目录刷新缓存安全', () => {
    assert.equal(translateLegadoRule('class.item@tag.a.0@href'), '.item a@href')
    const converted = convertLegadoSource({
      bookSourceName: '测试阅读源',
      bookSourceUrl: 'https://legado.example.com',
      searchUrl: '/s,{"method":"POST","body":"k={{key}}","charset":"gbk"}',
      ruleSearch: { bookList: 'class.list', name: 'tag.a@text', bookUrl: 'tag.a@href' },
    })
    assert.ok(converted)
    assert.equal(converted.searchMethod, 'POST')
    assert.equal(converted.charset, 'gbk')
    assert.equal(converted.ruleSearchList, '.list')

    const dir = mkdtempSync(join(tmpdir(), 'rwkk-store-'))
    try {
      const storage = new ReaderStorage(dir)
      assert.ok(storage.listSources().some((s) => s.id === 'builtin-shuqi'))

      storage.upsertBook({
        id: 'b1',
        title: '测试书',
        author: '作者',
        coverUrl: '',
        intro: '',
        bookType: 'online',
        sourceId: 'builtin-shuqi',
        sourceName: '书旗小说',
        bookUrl: 'https://www.shuqi.com/book/1.html',
        localPath: '',
        currentChapterIndex: 0,
        currentChapterTitle: '',
        totalChapters: 0,
        scrollProgress: 0,
        lastReadAt: 1,
        createdAt: 1,
      })

      storage.saveChaptersMetadata('b1', [
        { index: 0, title: '甲', url: 'u1', vip: false },
        { index: 1, title: '乙', url: 'u2', vip: true },
      ])
      storage.saveChapterContent('b1', 0, 'u1', '缓存正文')
      assert.equal(storage.getCachedChapter('b1', 0)?.content, '缓存正文')

      // URL 变更或转为 VIP 时必须清空旧缓存，且清理多余旧章节
      storage.saveChaptersMetadata('b1', [{ index: 0, title: '甲', url: 'u1-new', vip: false }])
      assert.equal(storage.getCachedChapters('b1').length, 1)
      assert.equal(storage.getCachedChapter('b1', 0)?.content, null)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
