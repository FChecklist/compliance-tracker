// VERSION: 0.2.5 (S-B2 combined release, 11 Dec 2026)
// PROJECT: DPDP (VERIDIAN DPDP site, dpdp-app)
// CHANGE ID: CHG-DPDP-20261211-S-B2 (combined #2233 + #2234)
// DATE: 2026-12-11
// PURPOSE: tests for the 139 mark helper: the GATES rule 7 attributes, the mark first in every
// mail template, and idempotency (a retry or a second pass never doubles the mark).
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { MARK_139, MARK_139_HTML, withMark139Html, withMark139HtmlAtTop, withMark139Text } from "./mark139.ts"

// Every mail template in the repo. The auth magic-link template is a Go template, but the mark
// helper only looks at the HTML text, so it can be checked the same way as any other body.
const TEMPLATES = [
  ["the sign-in template (function copy)", new URL("../dpdp-auth-send-email/magic-link.html", import.meta.url)],
  ["the sign-in template (auth-templates copy)", new URL("../../auth-templates/magic-link.html", import.meta.url)],
] as const

// Plain-English: returns the text that comes right after the <body> tag (or the whole text if there is no body tag).
function afterBodyTag(html: string): string {
  const open = /<body\b[^>]*>/i.exec(html)
  return open ? html.slice(open.index + open[0].length) : html
}
// Plain-English: counts how many mark elements the text contains.
const countMarks = (s: string) => (s.match(/class="[^"]*\bmark139\b[^"]*"/g) ?? []).length

describe("GATES rule 7: the mark's attributes", () => {
  test("the mark is the Devanagari number 139 (U+0967 U+0969 U+096F), never Latin digits", () => {
    expect(MARK_139).toBe("१३९")
    expect([...MARK_139].map((c) => c.codePointAt(0)!.toString(16))).toEqual(["967", "969", "96f"])
  })
  test("the mark carries lang=hi, translate=no, class notranslate (with mark139), aria-hidden", () => {
    expect(MARK_139_HTML).toContain('lang="hi"')
    expect(MARK_139_HTML).toContain('translate="no"')
    expect(MARK_139_HTML).toMatch(/class="[^"]*\bnotranslate\b[^"]*"/)
    expect(MARK_139_HTML).toMatch(/class="[^"]*\bmark139\b[^"]*"/)
    expect(MARK_139_HTML).toContain('aria-hidden="true"')
    expect(MARK_139_HTML).toContain(`>${MARK_139}</div>`)
  })
  test("the mark is one element with no Latin 139 in it", () => {
    expect(MARK_139_HTML).not.toMatch(/>\s*139\s*</)
    expect(MARK_139_HTML.match(/<div/g)?.length).toBe(1)
  })
})

describe("the mark is first in every template", () => {
  for (const [name, url] of TEMPLATES) {
    test(`${name}: the mark is the first thing in the mail`, () => {
      const html = readFileSync(url, "utf8")
      const out = withMark139Html(html)
      // No <body> tag in these fragments, so the mark must be in front of everything.
      expect(out.startsWith(MARK_139_HTML)).toBe(true)
      expect(countMarks(out)).toBe(1)
    })
  }
  test("a full HTML document: the mark is the first child of <body>", () => {
    const out = withMark139Html("<!doctype html><html><head><title>x</title></head><body class=\"x\"><p>Hi</p></body></html>")
    expect(afterBodyTag(out).startsWith(MARK_139_HTML)).toBe(true)
    expect(countMarks(out)).toBe(1)
  })
  test("a fragment with no <body>: the mark goes in front", () => {
    expect(withMark139Html("<p>Hi</p>")).toBe(`${MARK_139_HTML}<p>Hi</p>`)
  })
  test("the text part: the mark is the first line, then a blank line", () => {
    expect(withMark139Text("Hello")).toBe(`${MARK_139}\n\nHello\n`)
  })
})

describe("idempotency: re-processing never doubles the mark", () => {
  const bodies = [
    "<p>plain fragment</p>",
    "<html><body><p>full doc</p></body></html>",
    `<html><body>${MARK_139_HTML}<p>already at top</p></body></html>`,
    // A mark left at the bottom (or in the wrong class order) is moved to the top, not doubled.
    `<html><body><p>bottom</p><div class="notranslate mark139" lang="hi" translate="no" aria-hidden="true">${MARK_139}</div></body></html>`,
  ]
  for (const b of bodies) {
    test(`html is stable on a second pass: ${b.slice(0, 40)}...`, () => {
      const once = withMark139Html(b)
      expect(withMark139Html(once)).toBe(once)
      expect(countMarks(once)).toBe(1)
      expect(afterBodyTag(once).startsWith(MARK_139_HTML) || once.startsWith(MARK_139_HTML)).toBe(true)
    })
  }
  test("a mark at the bottom and a second copy in the body: the result has ONE mark, first in <body>", () => {
    const body = `<html><body><p>Top</p><div class="mark139 notranslate" lang="hi" translate="no" aria-hidden="true">${MARK_139}</div><p>End</p>` +
      `<div class="mark139" lang="hi" aria-hidden="true">${MARK_139}</div></body></html>`
    const out = withMark139Html(body)
    expect(countMarks(out)).toBe(1)
    expect(out.split(MARK_139).length - 1).toBe(1)
    expect(afterBodyTag(out).startsWith(MARK_139_HTML)).toBe(true)
    expect(out).toContain("<p>End</p>")
  })
  test("the sign-in name gives the same answer as the main helper", () => {
    const x = "<html><body><p>Hi</p></body></html>"
    expect(withMark139HtmlAtTop(x)).toBe(withMark139Html(x))
  })
  test("an empty body stays empty", () => {
    expect(withMark139Html("")).toBe("")
    expect(withMark139HtmlAtTop("")).toBe("")
  })
  test("text: a text that already starts with the mark is not marked again", () => {
    const once = withMark139Text("Hello")
    expect(withMark139Text(once)).toBe(once)
  })
  test("text: a mark followed by a Windows line break (CRLF) is not doubled", () => {
    const crlf = `${MARK_139}\r\n\r\nHello\r\n`
    const out = withMark139Text(crlf)
    expect(out.split(MARK_139).length - 1).toBe(1)
  })
  test("text: a text that is only the mark is not doubled", () => {
    expect(withMark139Text(MARK_139)).toBe(`${MARK_139}\n`)
  })
  test("text: leading spaces before an existing mark do not hide it", () => {
    const out = withMark139Text(`   ${MARK_139}\n\nHello`)
    expect(out.split(MARK_139).length - 1).toBe(1)
  })
})
