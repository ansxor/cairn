import DOMPurify from 'dompurify'

type FormValues = Record<string, string | number | boolean | string[]>
type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement

function preparePictures(source: DocumentFragment) {
  for (const picture of source.querySelectorAll('img, svg')) {
    const alt = picture.getAttribute('alt') || picture.getAttribute('aria-label') || picture.querySelector('title')?.textContent
    if (picture.closest('label')) {
      picture.replaceWith(alt || '')
      continue
    }
    let src = picture.getAttribute('src') ?? ''
    if (picture.localName === 'svg') {
      const svg = DOMPurify.sanitize(picture, {
        USE_PROFILES: { svg: true }, FORBID_TAGS: ['style', 'image', 'use', 'a', 'foreignObject'],
        FORBID_ATTR: ['style', 'href', 'xlink:href'], RETURN_DOM_FRAGMENT: true,
      })
      if (!svg) {
        picture.replaceWith(alt || 'Image unavailable')
        continue
      }
      src = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`
    } else if (!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src)) {
      picture.replaceWith(alt || 'Image unavailable')
      continue
    }
    const image = source.ownerDocument.createElement('img')
    image.alt = alt || ''
    image.src = src
    picture.replaceWith(image)
  }
}

function cleanForm(html: string, prefix: string) {
  // Parse inertly: even an image or iframe discarded by the sanitizer must not initiate a request.
  const template = document.createElement('template')
  template.innerHTML = html
  const source = template.content
  const names = new Map<string, string>()
  const keys = new Map<string, string>()
  for (const control of source.querySelectorAll('input, select, textarea, card')) {
    const name = control.getAttribute('name')
    if (!name || (control.localName !== 'card' && control.closest('card'))) {
      control.remove()
      continue
    }
    if (control instanceof HTMLInputElement && ['button', 'reset', 'submit', 'file', 'image'].includes(control.type)) {
      control.remove()
      continue
    }
    let key = keys.get(name)
    if (!key) {
      key = `${prefix}-${names.size}`
      names.set(key, name)
      keys.set(name, key)
    }
    control.setAttribute('name', key)
  }
  for (const node of source.querySelectorAll('button')) node.remove()
  for (const node of source.querySelectorAll('[src]:not(img)')) node.removeAttribute('src')
  preparePictures(source)
  const fragment = DOMPurify.sanitize(source.querySelector('form') ?? source, {
    ALLOWED_TAGS: [
      'fieldset', 'legend', 'label', 'input', 'select', 'optgroup', 'option', 'textarea', 'booldeck', 'card',
      'p', 'br', 'hr', 'div', 'span', 'small', 'b', 'strong', 'i', 'em', 'del', 'code', 'pre', 'blockquote', 'img',
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
    ],
    ALLOWED_ATTR: [
      'name', 'type', 'value', 'checked', 'selected', 'multiple', 'disabled', 'required', 'placeholder', 'label',
      'min', 'max', 'minlength', 'maxlength', 'step', 'pattern', 'id', 'for', 'aria-label', 'alt', 'src', 'yes', 'no',
    ],
    ALLOW_ARIA_ATTR: false, ALLOW_DATA_ATTR: false, RETURN_DOM_FRAGMENT: true,
  })
  if (!fragment) return
  for (const node of fragment.querySelectorAll('[id]')) node.id = `${prefix}-${node.id}`
  for (const label of fragment.querySelectorAll<HTMLLabelElement>('label[for]')) label.htmlFor = `${prefix}-${label.htmlFor}`
  return { fragment, names }
}

function cardField(card: Element) {
  const deck = card.closest('booldeck')
  const row = document.createElement('div')
  row.className = 'verdict'
  const choices = ['no', 'yes', 'skip'].map(side => {
    const label = document.createElement('label')
    const choice = document.createElement('input')
    choice.type = 'radio'
    choice.name = card.getAttribute('name')!
    choice.checked = side === 'skip'
    const text = side === 'skip' ? 'Skip' : card.getAttribute(side) || deck?.getAttribute(side) || (side === 'yes' ? 'Yes' : 'No')
    label.append(choice, text)
    row.append(label)
    return choice
  })
  card.append(row)
  return () => choices[0].checked ? false : choices[1].checked ? true : undefined
}

function otherField(options: HTMLInputElement[]) {
  if (options.length < 2 || options.some(option => {
    const text = option.labels?.[0]?.textContent || option.getAttribute('aria-label') || option.value
    return /^other\b/i.test(text.trim())
  })) return
  const last = options[options.length - 1]
  const row = document.createElement('div')
  row.className = 'other'
  const label = document.createElement('label')
  const choice = document.createElement('input')
  choice.type = last.type
  choice.name = last.name
  const text = document.createElement('input')
  text.placeholder = 'Your answer'
  text.setAttribute('aria-label', 'Other answer')
  text.oninput = () => { choice.checked = true }
  choice.onchange = () => { if (choice.checked) text.focus() }
  label.append(choice, 'Other')
  row.append(label, text)
  const anchor = last.labels?.[0]
  const tail = anchor && (anchor.contains(last) || last.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING) ? anchor : last
  tail.after(row)
  return () => {
    const value = choice.checked ? text.value.trim() : ''
    text.setCustomValidity(choice.checked && !value ? 'Enter another answer.'
      : value && options.some(option => option.value === value) ? 'Choose that option above.' : '')
    return value
  }
}

function choiceField(options: HTMLInputElement[]) {
  const multiple = options[0].type === 'checkbox' && options.length > 1
  const enabled = options.filter(option => !option.matches(':disabled'))
  const required = enabled.some(option => option.required)
  for (const option of options) {
    option.required = false
    if (!option.labels?.length) {
      const label = document.createElement('label')
      const next = option.nextSibling
      option.before(label)
      label.append(option, next instanceof Text && next.data.trim() ? next : option.getAttribute('aria-label') || option.value)
    }
  }
  const other = enabled.length ? otherField(options) : undefined
  return () => {
    const selected = new Set(enabled.filter(option => option.checked).map(option => option.value))
    const custom = other?.()
    if (custom) selected.add(custom)
    enabled[0]?.setCustomValidity(required && !selected.size ? 'Choose at least one option.' : '')
    return multiple && enabled.length ? [...selected] : selected.values().next().value
  }
}

function readText(control: HTMLInputElement | HTMLTextAreaElement) {
  const value = control.value
  control.setCustomValidity(control.required && !value.trim() ? 'Please fill in this field.'
    : value && value.length < control.minLength ? `Enter at least ${control.minLength} characters.`
    : control.maxLength >= 0 && value.length > control.maxLength ? `Enter no more than ${control.maxLength} characters.` : '')
  if (control instanceof HTMLInputElement && (control.type === 'number' || control.type === 'range') && value) {
    return control.valueAsNumber
  }
  return value
}

export function mountQuestionForm(host: HTMLElement, html: string, prefix: string) {
  const clean = cleanForm(html, prefix)
  if (!clean) return
  const { fragment, names } = clean
  host.replaceChildren(fragment)
  const controls = host.querySelectorAll<Control>('input, select, textarea')
  const groups = new Map<string, HTMLInputElement[]>()
  const hidden = new Map<string, string>()
  const fields: { name: string; read: () => FormValues[string] | undefined }[] = []
  for (const control of controls) {
    const name = names.get(control.name)
    if (!name) continue
    if (control instanceof HTMLInputElement && (control.type === 'radio' || control.type === 'checkbox')) {
      const key = `${control.type}:${name}`
      const group = groups.get(key)
      if (group) group.push(control)
      else groups.set(key, [control])
      continue
    }
    if (control.matches(':disabled')) continue
    if (!control.labels?.length && !control.hasAttribute('aria-label')) control.setAttribute('aria-label', name)
    if (control instanceof HTMLSelectElement) {
      const multiple = control.multiple && control.options.length > 1
      fields.push({ name, read() {
        const selected = new Set(Array.from(control.selectedOptions).filter(option => !option.matches(':disabled')).map(option => option.value))
        control.setCustomValidity(control.required && !selected.size ? 'Choose an option.' : '')
        return multiple ? [...selected] : selected.values().next().value
      } })
    } else if (control.type === 'hidden') {
      hidden.set(name, control.value)
    } else {
      control.autocomplete = control.type === 'password' ? 'new-password' : 'off'
      if (control instanceof HTMLInputElement) {
        if (control.type === 'number' && !control.step) control.step = 'any'
        if (control.type === 'range') {
          const output = document.createElement('span')
          output.textContent = control.value
          control.oninput = () => { output.textContent = control.value }
          control.after(output)
        }
      }
      fields.push({ name, read: () => readText(control) })
    }
  }
  for (const group of groups.values()) {
    fields.push({ name: names.get(group[0].name)!, read: choiceField(group) })
  }
  for (const card of host.querySelectorAll('booldeck card[name]')) {
    const name = names.get(card.getAttribute('name')!)!
    if (!card.textContent?.trim() && !card.querySelector('img')) card.textContent = name
    fields.push({ name, read: cardField(card) })
  }
  return () => {
    const data: FormValues = Object.create(null)
    for (const [name, value] of hidden) data[name] = value
    for (const field of fields) {
      const value = field.read()
      if (value !== undefined) data[field.name] = value
    }
    return data
  }
}
