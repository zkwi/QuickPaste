import { createSearchHighlighter } from './searchHighlight'

describe('search highlighter', () => {
  it('matches case-insensitively while preserving the original text', () => {
    const highlighter = createSearchHighlighter('ＴＡＵＲＩ security')

    expect(highlighter.segments('Tauri security model')).toEqual([
      { text: 'Tauri', matched: true },
      { text: ' ', matched: false },
      { text: 'security', matched: true },
      { text: ' model', matched: false },
    ])
  })

  it('maps compatibility expansions back to a complete source grapheme', () => {
    const highlighter = createSearchHighlighter('ffi')

    expect(highlighter.segments('oﬃce')).toEqual([
      { text: 'o', matched: false },
      { text: 'ﬃ', matched: true },
      { text: 'ce', matched: false },
    ])
  })

  it('merges overlapping terms into one visible highlight', () => {
    const highlighter = createSearchHighlighter('tauri aur')

    expect(highlighter.segments('Tauri')).toEqual([
      { text: 'Tauri', matched: true },
    ])
  })

  it('uses the same contextual case folding as clipboard filtering', () => {
    const highlighter = createSearchHighlighter('ΟΣ')

    expect(highlighter.segments('ΟΣ')).toEqual([
      { text: 'ΟΣ', matched: true },
    ])
  })

  it('centers a compact preview around a distant match', () => {
    const highlighter = createSearchHighlighter('needle')
    const content = `${'开头内容'.repeat(60)} needle ${'结尾内容'.repeat(60)}`
    const preview = highlighter.preview(content)

    expect(preview).toMatch(/^….*needle.*…$/)
    expect(preview.length).toBeLessThan(content.length)
    expect(highlighter.segments(preview).some((segment) => segment.matched)).toBe(true)
  })

  it('leaves text unchanged when the query has no visible literal match', () => {
    const highlighter = createSearchHighlighter('huiyi')

    expect(highlighter.segments('会议纪要')).toEqual([
      { text: '会议纪要', matched: false },
    ])
    expect(highlighter.preview('会议纪要')).toBe('会议纪要')
  })

  it('treats an empty query as a no-op', () => {
    const highlighter = createSearchHighlighter('   ')

    expect(highlighter.hasTerms).toBe(false)
    expect(highlighter.hasMatch('原始内容')).toBe(false)
    expect(highlighter.segments('原始内容')).toEqual([
      { text: '原始内容', matched: false },
    ])
    expect(highlighter.preview('原始内容')).toBe('原始内容')
  })

  it('reports literal matches via hasMatch without segment allocation', () => {
    const highlighter = createSearchHighlighter('ＴＡＵＲＩ ffi')

    expect(highlighter.hasMatch('Tauri desktop')).toBe(true)
    expect(highlighter.hasMatch('oﬃce suite')).toBe(true)
    expect(highlighter.hasMatch('completely unrelated')).toBe(false)
    expect(highlighter.hasMatch('')).toBe(false)
  })

  it('bounds preview scanning on very long text and keeps UTF-16 surrogate pairs intact', () => {
    const highlighter = createSearchHighlighter('TARGET')
    const prefix = '🚀🧪'.repeat(6_000)
    const suffix = '𠀀🎉'.repeat(6_000)
    const content = `${prefix} TARGET ${suffix}`
    const preview = highlighter.preview(content)

    expect(preview).toMatch(/^….*TARGET.*…$/)
    expect([...preview].length).toBeLessThanOrEqual(110)
    expect(highlighter.hasMatch(preview)).toBe(true)
    // Verify no lone/unpaired UTF-16 surrogate code units exist at slice edges.
    for (let index = 0; index < preview.length; index += 1) {
      const code = preview.charCodeAt(index)
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = preview.charCodeAt(index + 1)
        expect(next >= 0xdc00 && next <= 0xdfff).toBe(true)
        index += 1
      } else {
        expect(code >= 0xdc00 && code <= 0xdfff).toBe(false)
      }
    }
  })

  it('keeps end-anchored preview full width without leading truncation on short astral text', () => {
    const highlighter = createSearchHighlighter('end')
    const exact96Emoji = `${'😀'.repeat(93)}end`
    expect(highlighter.preview(exact96Emoji)).toBe(exact96Emoji)

    const long97Emoji = `${'😀'.repeat(94)}end`
    const preview = highlighter.preview(long97Emoji)
    expect(preview.startsWith('…')).toBe(true)
    expect(preview.endsWith('end')).toBe(true)
    expect(preview.endsWith('…')).toBe(false)
    expect([...preview].length).toBe(97)
  })
})
