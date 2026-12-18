// VERSION: 0.2.5 (S-B2 combined release, 11 Dec 2026)
// PROJECT: DPDP (VERIDIAN DPDP site, dpdp-app)
// CHANGE ID: CHG-DPDP-20261211-S-B2 (combined #2233 + #2234)
// DATE: 2026-12-11
// PURPOSE: the mark helper used by every outbound mail, so the mark is at the top of each mail once.
//
// The Devanagari number 139 (owner ruling 2 Dec 2026, dpdp 0.2.3): a static,
// decorative mark on every e-mail the platform sends, once, with no Latin "139" beside it.
//
// PLACEMENT (owner rule in GATES.md, S-B2 11 Dec 2026): the mark sits at the TOP of every
// outbound e-mail, the same place it sits at the top of every web page. A reader sees it
// first, and a mail client that trims the bottom of a long message cannot cut it off.
// Before S-B2 these helpers put it at the bottom; that is why the names below changed meaning.
//
// Applied where mail leaves (resendPayload, the inbound replies, the auth mail), so no template
// can forget it. Both helpers are idempotent: running them again on a body that already has the
// mark gives the same body back, with exactly one mark at the top, so a retry cannot stack two marks.
export const MARK_139 = "१३९" // १३९

// GATES rule 7 (owner): the mark is marked lang="hi", translate="no" and class="notranslate", so a
// browser translator or a mail client's translate feature leaves the Devanagari digits alone.
// The class list keeps "mark139" (the existing hook used by the tests) and adds "notranslate".
export const MARK_139_HTML =
  `<div class="mark139 notranslate" lang="hi" translate="no" aria-hidden="true" style="text-align:center;font-size:12px;color:#94A3B8;margin:12px 0 4px;">${MARK_139}</div>`

// Plain-English: this finds any mark element already sitting in an HTML body, wherever it is, so the
// helper can remove it and put exactly one copy back at the top. The mark's content is plain text
// (the digits only), so a simple pattern is enough.
const MARK_139_ELEMENT_RE = /<div\b[^>]*\bclass="[^"]*\bmark139\b[^"]*"[^>]*>[^<]*<\/div>/gi

/** The text part, with the mark on its first line, then a blank line (once). */
export function withMark139Text(text: string): string {
  // Plain-English: drop leading and trailing blank space first, so "mark, line break" is spotted
  // whatever the line-ending style (LF or CRLF) and whatever space came before it.
  const t = (text ?? "").replace(/^\s+/, "").replace(/\s+$/, "")
  // If the first line is already the mark, return the text as it is, so a retry cannot add a second one.
  // (This also covers a text that is only the mark, with no line break after it.)
  const firstLine = t.split(/\r?\n/, 1)[0].trim()
  if (firstLine === MARK_139) return t + "\n"
  return `${MARK_139}\n\n${t}\n`
}

/** The HTML part, with the mark as the FIRST child of <body> (once). A fragment with no <body> gets it in front. */
export function withMark139Html(html: string): string {
  // An empty body stays empty: there is nothing to mark.
  if (!html) return html
  // Plain-English: take out any mark already in the body (wherever it sits), then put one copy at the top.
  // Doing it this way means a body that already has the mark at the top comes back exactly the same,
  // and a body with the mark in the wrong place is moved to the top instead of left in the wrong place.
  const cleaned = html.replace(MARK_139_ELEMENT_RE, "")
  // A full HTML document: put the mark right after the <body> tag, so a reader meets it first.
  const open = /<body\b[^>]*>/i.exec(cleaned)
  if (open && open.index !== undefined) {
    const at = open.index + open[0].length
    return cleaned.slice(0, at) + MARK_139_HTML + cleaned.slice(at)
  }
  // A fragment with no <body> tag: the mark goes in front of the content.
  return MARK_139_HTML + cleaned
}

/** Kept for the sign-in (auth) mail hook, which was written against this name in 0.2.4. Same behaviour as withMark139Html. */
export function withMark139HtmlAtTop(html: string): string {
  return withMark139Html(html)
}
