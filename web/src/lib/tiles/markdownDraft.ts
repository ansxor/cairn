import type { Page } from '../../../../packages/shared'
import { api } from '../store'

export class MarkdownDraft {
  private timer?: ReturnType<typeof setTimeout>
  private next?: () => string
  private writing = false

  constructor(
    private page: Page,
    private saved: (page: Page, pending: boolean) => void,
    private failed: (error: unknown) => void,
  ) {}

  change(read: () => string) {
    this.next = read
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), 550)
  }

  async flush() {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.writing || !this.next) return
    const read = this.next
    this.next = undefined
    this.writing = true
    try {
      const body = read()
      if (body !== this.page.body) {
        this.page = await api<Page>('/api/page', 'POST', {
          slug: this.page.slug,
          title: this.page.title,
          kind: 'markdown',
          body,
          expected_rev: this.page.rev,
          author: 'human',
        })
      }
    } catch (error) {
      this.next ??= read
      clearTimeout(this.timer)
      this.timer = undefined
      this.failed(error)
      return
    } finally {
      this.writing = false
    }
    this.saved(this.page, Boolean(this.next))
    if (this.next && !this.timer) await this.flush()
  }
}
