export interface QcsRoom {
  origin: string
  id: number
}

export function qcsRoom(ref: string): QcsRoom | null {
  if (!URL.canParse(ref)) return null
  const url = new URL(ref)
  const id = Number(url.pathname.slice(1))
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash ||
      !/^\/[1-9]\d*$/.test(url.pathname) || !Number.isSafeInteger(id)) return null
  return { origin: url.origin, id }
}

interface User {
  id: number
  username: string
  avatar: string
}

interface Revision {
  id: number
  editDate: string | null
}

interface Message extends Revision {
  createUserId: number
  createDate: string
  text: string
  module: string | null
  edited: boolean
  values: Record<string, unknown>
}

interface Page {
  content: { id: number; name: string }[]
  message: Message[]
  replies: Message[]
  user: User[]
  versions?: Revision[]
}

function value(field: unknown): string {
  return typeof field === 'string' || typeof field === 'number' ? String(field) : ''
}

export interface QcsPost extends Revision {
  createUserId: number
  username: string
  name: string
  src: string
  pixel: boolean
  text: string
  edited: boolean
  ts: number
  lang: string
  replyId: number
  automated: boolean
}

function post(message: Message, users: Map<number, User>, origin: string): QcsPost {
  const { id, createUserId, values, editDate, edited } = message
  const user = users.get(createUserId)
  const username = user?.username || `User ${createUserId}`
  const name = message.module || value(values.n ?? values.b).slice(0, 50).replace(/\s+/g, ' ').trim() || username
  const avatar = value(values.a) || user?.avatar
  const pixel = Boolean(values.apx)
  const src = avatar && avatar !== '0' && /^[\w-]+$/.test(avatar)
    ? `${origin}/api/File/raw/${avatar}${pixel ? '' : '?size=80&crop=true'}` : ''
  const text = message.module
    ? message.text.replace(/%(\d+)%/g, (match, uid) => users.get(Number(uid))?.username ?? match)
    : message.text
  return {
    id, createUserId, username, name, src, pixel, text, edited, editDate, automated: !!message.module,
    ts: Date.parse(message.createDate), lang: value(values.m), replyId: Number(value(values.replyingTo)),
  }
}

export interface QcsHistory {
  name: string
  messages: QcsPost[]
  byId: ReadonlyMap<number, QcsPost>
  more: boolean
}

export class QcsError extends Error {
  constructor(message: string, readonly unavailable = false, readonly retryAfter = 0) {
    super(message)
  }
}

const pageSize = 50
const checkSize = 200
const fields = 'id,contentId,createUserId,createDate,editDate,edited,module,text,values,uidsInText'
const inRoom = 'contentId IN @content.id AND !notdeleted()'

export class QcsFeed {
  private history?: QcsHistory
  private oldest = 0
  private newest = 0
  private tracked: number[] = []
  private offset = 0

  constructor(private room: QcsRoom, private token: string, private signal: AbortSignal) {}

  private async post(path: string, payload: unknown) {
    const headers = new Headers({ 'Content-Type': 'application/json' })
    if (this.token) headers.set('Authorization', `Bearer ${this.token}`)
    const response = await fetch(`${this.room.origin}/api/${path}`, {
      method: 'POST', headers, body: JSON.stringify(payload),
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(20_000)]),
    })
    if (response.status === 401 || response.status === 403) {
      throw new QcsError(this.token ? 'Access denied. Check your token and room permissions.' : 'Add a token to read this room.', true)
    }
    if (!response.ok) {
      throw new QcsError(`ContentAPI returned HTTP ${response.status}.`, false, Number(response.headers.get('retry-after')) * 1000)
    }
    return response
  }

  async send(text: string, markup: string) {
    const response = await this.post('Write/message', { contentId: this.room.id, text, values: { m: markup } })
    const message = await response.json()
    if (!message?.id || message.contentId !== this.room.id) throw new QcsError('The room did not confirm delivery.')
  }

  private async request(filter: string, values: Record<string, unknown>, order: string, limit: number, tracked?: number[]): Promise<Page> {
    const requests = [
      { type: 'content', fields: 'id,name', query: 'id = @room AND !notdeleted()' },
      { type: 'message', fields, query: inRoom + filter, order, limit },
      { name: 'replies', type: 'message', fields, query: `${inRoom} AND id IN @message.values.replyingTo AND id NOT IN @message.id` },
      { type: 'user', fields: 'id,username,avatar', query: 'id IN @message.createUserId OR id IN @replies.createUserId OR id IN @message.uidsInText OR id IN @replies.uidsInText' },
    ]
    if (tracked?.length) {
      requests.push({ name: 'versions', type: 'message', fields: 'id,contentId,editDate', query: `${inRoom} AND id IN @tracked` })
      values.tracked = tracked
    }
    const response = await this.post('request', { values: { room: this.room.id, ...values }, requests })
    const page: Page = (await response.json()).objects
    if (!Array.isArray(page?.content) || !Array.isArray(page?.message) || !Array.isArray(page?.user) ||
        !Array.isArray(page?.replies) || (tracked?.length && !Array.isArray(page.versions))) {
      throw new QcsError('Unexpected response. Check the ContentAPI server.')
    }
    if (!page.content.length) throw new QcsError('Room not found or private. Check the room ID and access token.', true)
    return page
  }

  async read(older: boolean) {
    const previous = this.history
    const forward = Boolean(previous) && !older
    const tracked = forward ? this.tracked.slice(this.offset, this.offset + checkSize) : undefined
    const page = await this.request(
      !previous ? '' : older ? ' AND id < @cursor' : ' AND id > @cursor',
      { cursor: older ? this.oldest : this.newest }, forward ? 'id' : 'id_desc', pageSize + 1, tracked,
    )
    const overflow = page.message.length > pageSize
    if (overflow) page.message.pop()
    if (!forward) page.message.reverse()

    // Rotate through loaded posts and quoted parents; only fetch bodies again when their revision changes.
    const changed: number[] = []
    const removed: number[] = []
    if (tracked?.length && page.versions) {
      const versions = new Map(page.versions.map(row => [row.id, row.editDate]))
      for (const id of tracked) {
        if (!versions.has(id)) removed.push(id)
        else if (versions.get(id) !== previous?.byId.get(id)?.editDate) changed.push(id)
      }
    }
    const edits = changed.length ? await this.request(' AND id IN @changed', { changed }, 'id', changed.length) : null
    if (tracked) this.offset = this.offset + tracked.length >= this.tracked.length ? 0 : this.offset + tracked.length
    const name = page.content[0].name
    if (previous && forward && !page.message.length && !removed.length && !edits && name === previous.name) {
      return { history: previous, catchingUp: false }
    }

    const byId = new Map(previous?.byId)
    for (const id of removed) byId.delete(id)
    for (const id of changed) byId.delete(id)
    for (const batch of [page, edits]) {
      if (!batch) continue
      const users = new Map(batch.user.map(user => [user.id, user]))
      for (const row of batch.replies) byId.set(row.id, post(row, users, this.room.origin))
      for (const row of batch.message) byId.set(row.id, post(row, users, this.room.origin))
    }
    if (page.message.length) {
      if (!this.oldest || older) this.oldest = page.message[0].id
      if (!older) this.newest = page.message.at(-1)!.id
    }
    const messages = Array.from(byId.values())
      .filter(row => row.id >= this.oldest && row.id <= this.newest)
      .sort((a, b) => a.id - b.id)
    this.tracked = Array.from(byId.keys())
    this.history = { name, messages, byId, more: forward && previous ? previous.more : overflow }
    return { history: this.history, catchingUp: forward && overflow }
  }
}
