// Which tab of the assistant's browser a request is about (docs/apps/browser-agent.md, "Sessions"): the query parameter
// `session` of the browser routes, passed to the operator as X-Browser-Session. None = the browser's `main` tab. A value
// that is not a session id is refused: it must never fall back to another tab.
const SESSION_RE = /^(main|check|(conv|job|agent):[A-Za-z0-9-]{1,64})$/

export function browserSession(query) {
  const raw = query?.session
  if (raw === undefined || raw === '') return { session: null }
  return typeof raw === 'string' && SESSION_RE.test(raw) ? { session: raw } : { error: 'bad browser session' }
}
