// The input of a show_ui call, checked before the (lazy) renderer is loaded. The operator has already parsed the code against the
// library when the call was accepted; this only makes sure there is something to draw.
export type UiSpec = { title: string; code: string }

export function parseUi(input: unknown): UiSpec | null {
  if (!input || typeof input !== 'object') return null
  const { title, code } = input as Record<string, unknown>
  if (typeof code !== 'string' || !code.trim() || code.length > 12_000) return null
  return { title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 80) : 'Page', code }
}
