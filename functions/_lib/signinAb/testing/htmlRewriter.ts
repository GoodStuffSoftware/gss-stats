// A stand-in for the Workers runtime's HTMLRewriter, which Node does not have. It supports only what the sign-in page
// uses: `.on('meta[name="X"]', { element(el) { el.setAttribute(name, value) } })` and `.transform(response)`. The real
// rewriter is exercised by `wrangler pages dev` (the local round trip); this keeps the wiring under test in Node.
type Handler = { element(el: { setAttribute(name: string, value: string): void }): void }

class FakeHtmlRewriter {
  private readonly rules: Array<{ meta: string; handler: Handler }> = []

  on(selector: string, handler: Handler): this {
    const match = /^meta\[name="([^"]+)"\]$/.exec(selector)
    if (match === null) throw new Error(`FakeHtmlRewriter supports only meta[name="..."], got ${selector}`)
    this.rules.push({ meta: match[1]!, handler })
    return this
  }

  transform(response: Response): Response {
    const rules = this.rules
    const text = response.text().then((html) =>
      html.replace(/<meta\s+name="([^"]+)"([^>]*)>/g, (whole, name: string, rest: string) => {
        const rule = rules.find((r) => r.meta === name)
        if (rule === undefined) return whole
        let content = /content="([^"]*)"/.exec(rest)?.[1] ?? ''
        rule.handler.element({ setAttribute: (attr, value) => { if (attr === 'content') content = value } })
        return `<meta name="${name}" content="${content}" />`
      }),
    )
    return new Response(
      new ReadableStream({
        async start(controller) {
          controller.enqueue(new TextEncoder().encode(await text))
          controller.close()
        },
      }),
      response,
    )
  }
}

export function installFakeHtmlRewriter(): void {
  ;(globalThis as unknown as { HTMLRewriter: unknown }).HTMLRewriter = FakeHtmlRewriter
}
