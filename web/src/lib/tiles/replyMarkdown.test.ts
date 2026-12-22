import { describe, expect, test } from 'bun:test'
import { replyBlocks } from './replyMarkdown'

describe('agent reply Markdown', () => {
  test('keeps TeX intact inside Markdown and across display lines', () => {
    const html = replyBlocks(String.raw`**Solve** $x_i * y_i$ or \(x < y\).
$$
\begin{aligned}
a &= 1 \\
-b &= 2
\end{aligned}
$$
Then \[x^2\] and #12.`).join('')
    expect(html).toContain('<strong>Solve</strong>')
    expect(html).toContain('math-inline>$x_i * y_i$</span>')
    expect(html).toContain('math-inline>\\(x &lt; y\\)</span>')
    expect(html).toContain('math-display>$$\n\\begin{aligned}')
    expect(html).toContain('-b &amp;= 2\n\\end{aligned}\n$$</span>')
    expect(html).toContain('math-display>\\[x^2\\]</span> and #12.')
  })

  test('prices, escapes, URLs and code stay literal beside formulas', () => {
    const html = replyBlocks([
      'Pay $5.00 or $10, $2-$4, \\$x\\$, `$v$` and [$k$](https://example.com/$v$).',
      'See https://example.com/foo?q=$x$ and $2+2=4$.',
      '```ts title',
      'const x = "$foo$ <b>"',
      '```',
    ].join('\n')).join('')
    expect(html.match(/math-inline/g)).toHaveLength(1)
    expect(html).toContain('math-inline>$2+2=4$</span>')
    expect(html).toContain('https://example.com/foo?q=$x$')
    expect(html).toContain('<code>$v$</code>')
    expect(html).toContain('language-ts">const x = &quot;$foo$ &lt;b&gt;&quot;</code>')
  })

  test('only closed formulas and explicit math fences typeset while streaming', () => {
    expect(replyBlocks('Answer: $x^2').join('')).toContain('Answer: $x^2')
    expect(replyBlocks('```math\nx^2').join('')).toContain('<pre><code')
    expect(replyBlocks('```math\nx^2\n```').join('')).toContain('math-display>\\[x^2\\]')
    const html = replyBlocks('[More][source]\n\n$x$\n\n[source]: https://example.com').join('')
    expect(html).toContain('<a href="https://example.com">More</a>')
  })

  test('does not turn supplied HTML into math markup or remote images', () => {
    const id = '0123456789abcdef'
    const html = replyBlocks(`<img onerror=run()>\n\n![pic](https://example.com/a.png) ![photo](art://${id}) [file](art://${id})`).join('')
    expect(html).toContain('&lt;img onerror=run()&gt;')
    expect(html).not.toContain('https://example.com')
    expect(html).toContain(`<img src="/api/assets/${id}"`)
    expect(html).toContain(`<a href="/api/assets/${id}" download="file">`)
  })
})
