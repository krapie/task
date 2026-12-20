// Where a drawn page may send the owner: these exact hosts over https (no shortener, no wildcard subdomain), Google only for its maps.
// The operator refuses any other link when the model writes the page (apps/operator src/ui-tool.js, URL_HOSTS and linkAllowed):
// change the two together. This is the second check, at the click.
const HOSTS = ['www.google.com', 'maps.google.com', 'maps.app.goo.gl', 'map.naver.com', 'm.place.naver.com', 'place.map.kakao.com', 'kevinprk.com', 'task.kevinprk.com']

export function allowedLink(raw: unknown): URL | null {
  if (typeof raw !== 'string') return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' || u.username || u.password || !HOSTS.includes(u.hostname)) return null
    if (/(^|\.)google\.com$/.test(u.hostname) && !u.pathname.startsWith('/maps')) return null
    return u
  } catch {
    return null
  }
}

// What a click on a drawn button says to the assistant: the button's sentence, then the values the owner set and the context the
// page carried, as plain lines the model reads like any other message.
const has = (v: unknown) => v !== undefined && v !== null && !(typeof v === 'object' && Object.keys(v as object).length === 0)

// The renderer keeps form state as { form: { field: { value, componentType } } }: the model needs only { field: value }.
export function formValues(state: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [name, entry] of Object.entries(state ?? {})) {
    if (entry && typeof entry === 'object' && 'value' in entry) out[name] = (entry as { value: unknown }).value
    else if (entry && typeof entry === 'object') Object.assign(out, formValues(entry as Record<string, unknown>))
  }
  return out
}

export function clickMessage(text: string, context: unknown, form: Record<string, unknown> | undefined): string {
  const lines = [text.trim()]
  const values = formValues(form)
  if (has(values)) lines.push(`Form values: ${JSON.stringify(values)}`)
  if (has(context)) lines.push(`Context: ${typeof context === 'string' ? context : JSON.stringify(context)}`)
  return lines.join('\n').slice(0, 4000)
}
