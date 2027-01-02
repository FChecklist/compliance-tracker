// The Devanagari number 139 (owner ruling 2 Dec 2026, dpdp 0.2.3): a static,
// decorative mark at the end of every e-mail the platform sends, once, with no
// Latin "139" beside it. Applied where mail leaves (resendPayload, the inbound
// replies, the auth mail), so no template can forget it. Both helpers are
// idempotent: a body that already ends with the mark is returned unchanged.
export const MARK_139 = "१३९" // १३९

export const MARK_139_HTML =
  `<div class="mark139" lang="hi" aria-hidden="true" style="text-align:center;font-size:12px;color:#94A3B8;margin:12px 0 4px;">${MARK_139}</div>`

/** The text part, ending with a blank line and the mark (once). */
export function withMark139Text(text: string): string {
  const t = (text ?? "").replace(/\s+$/, "")
  if (t.endsWith(MARK_139)) return t + "\n"
  return `${t}\n\n${MARK_139}\n`
}

/** The HTML part, ending with the mark element (once): just before </body> when the
 *  mail is a full document, so the markup stays valid; otherwise at the very end. */
export function withMark139Html(html: string): string {
  const h = html ?? ""
  if (h.includes('class="mark139"')) return h
  const i = h.toLowerCase().lastIndexOf("</body>")
  if (i >= 0) return h.slice(0, i) + MARK_139_HTML + h.slice(i)
  return h + MARK_139_HTML
}

/** Owner ruling (S-B2, 11 Dec 2026): the mark sits at the TOP of the mail, the same place it sits at the top of every
 *  web page, so a reader sees it first and a mail client that trims the bottom of a long message cannot cut it off.
 *  Used by the sign-in (auth) mail hook. The other mail senders above still use withMark139Html (bottom) until the owner
 *  decides whether they move to the top too. Same markup and same once-only rule as the bottom helper. */
export function withMark139HtmlAtTop(html: string): string {
  // An empty body stays empty: there is nothing to mark.
  if (!html) return html
  // Already marked? Return it unchanged, so a retry cannot stack two marks.
  if (html.includes('class="mark139"')) return html
  // If the mail is a full HTML document, put the mark as the first child of <body> so it is at the top.
  const open = /<body\b[^>]*>/i.exec(html)
  if (open && open.index !== undefined) {
    const at = open.index + open[0].length
    return html.slice(0, at) + MARK_139_HTML + html.slice(at)
  }
  // Otherwise (a fragment with no <body>), the mark goes in front of the content.
  return MARK_139_HTML + html
}
