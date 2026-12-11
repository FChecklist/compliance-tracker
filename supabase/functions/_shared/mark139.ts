// The Devanagari number 139 (owner ruling 2 Dec 2026, dpdp 0.2.3): a static,
// decorative mark on every e-mail the platform sends, once, with no Latin "139" beside it.
//
// PLACEMENT (owner rule in GATES.md, S-B2 11 Dec 2026): the mark sits at the TOP of every
// outbound e-mail, the same place it sits at the top of every web page. A reader sees it
// first, and a mail client that trims the bottom of a long message cannot cut it off.
// Before S-B2 these helpers put it at the bottom; that is why the names below changed meaning.
//
// Applied where mail leaves (resendPayload, the inbound replies, the auth mail), so no template
// can forget it. Both helpers are idempotent: a body that already carries the mark is returned
// unchanged, so a retry cannot stack two marks.
export const MARK_139 = "१३९" // १३९

export const MARK_139_HTML =
  `<div class="mark139" lang="hi" aria-hidden="true" style="text-align:center;font-size:12px;color:#94A3B8;margin:12px 0 4px;">${MARK_139}</div>`

/** The text part, with the mark on its first line, then a blank line (once). */
export function withMark139Text(text: string): string {
  // Plain-English: if the mark is already the first line, do nothing, so a retry cannot add a second one.
  const t = (text ?? "").replace(/\s+$/, "")
  if (t.startsWith(`${MARK_139}\n`)) return t + "\n"
  return `${MARK_139}\n\n${t}\n`
}

/** The HTML part, with the mark as the FIRST child of <body> (once). A fragment with no <body> gets it in front. */
export function withMark139Html(html: string): string {
  // An empty body stays empty: there is nothing to mark.
  if (!html) return html
  // Already marked? Return it unchanged, so a retry cannot stack two marks.
  if (html.includes('class="mark139"')) return html
  // A full HTML document: put the mark right after the <body> tag, so a reader meets it first.
  const open = /<body\b[^>]*>/i.exec(html)
  if (open && open.index !== undefined) {
    const at = open.index + open[0].length
    return html.slice(0, at) + MARK_139_HTML + html.slice(at)
  }
  // A fragment with no <body> tag: the mark goes in front of the content.
  return MARK_139_HTML + html
}

/** Kept for the sign-in (auth) mail hook, which was written against this name in 0.2.4. Same behaviour as withMark139Html. */
export function withMark139HtmlAtTop(html: string): string {
  return withMark139Html(html)
}
