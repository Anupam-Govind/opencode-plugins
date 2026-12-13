// prompt-time — shows when each user prompt was sent, in the top-left corner of its message block.
//
// The TUI plugin API has no per-message slot, so this finds the host's user-message blocks in the
// renderable tree and writes the time into their (otherwise blank) top padding row:
//
//   ┃ 14:32:05                 <- was an empty padding line
//   ┃ why wireshark is needed?
//
// Relies on undocumented host internals (OpenCode 2.5.x): a user block is a box with a left border,
// containing a box with paddingTop 1 whose first child is a text element holding exactly the message
// text. If an upgrade changes that, timestamps silently stop appearing — nothing else is affected.
import { Plugin } from "@opencode/plugin/tui"
import { TextRenderable } from "@opentui/core"

const MARK = Symbol.for("local.prompt-time")
const TICK_MS = 600

const pad = (value: number) => String(value).padStart(2, "0")
function format(ms: number) {
  const date = new Date(ms)
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  const now = new Date()
  if (date.toDateString() === now.toDateString()) return time
  const day = date.toLocaleDateString(undefined, { day: "numeric", month: "short" })
  return date.getFullYear() === now.getFullYear() ? `${day}, ${time}` : `${day} ${date.getFullYear()}, ${time}`
}

const isText = (node: any) => typeof node?.plainText === "string" && !node.editBuffer && !node[MARK]

export default Plugin.define({
  id: "local.prompt-time",
  setup(context) {
    const injected = new Set<any>() // our stamp renderables, for cleanup

    const stamp = (block: any, created: number) => {
      const label = format(created)
      const existing = block.getChildren().find((child: any) => child[MARK])
      if (existing) {
        if (existing.__label !== label) {
          existing.content = label
          existing.__label = label
        }
        return
      }
      const text = new TextRenderable(context.renderer as any, {
        content: label,
        fg: context.theme.text.muted,
      }) as any
      text[MARK] = true
      text.__label = label
      block.add(text, 0)
      block.paddingTop = 0 // the stamp takes the blank top row, so the block keeps its height
      injected.add(text)
    }

    const tick = () => {
      const route = context.ui.router.current()
      if (route.type !== "session") return
      const users = (context.data.session.message.list(route.sessionID) ?? [])
        .filter((message: any) => message.type === "user" && typeof message.text === "string")
        .toSorted((a: any, b: any) => (a.time?.created ?? 0) - (b.time?.created ?? 0))
      if (users.length === 0) return

      // texts -> queue of creation times, consumed in on-screen order to handle repeated prompts
      const byText = new Map<string, number[]>()
      for (const message of users) {
        const list = byText.get(message.text) ?? []
        list.push(message.time.created)
        byText.set(message.text, list)
      }

      // pre-order walk (children in display order)
      const stack: any[] = [context.renderer.root]
      while (stack.length) {
        const node = stack.pop()
        if (!node || node.isDestroyed) continue
        const children = node.getChildren?.() ?? []
        if (isText(node)) {
          const queue = byText.get(node.plainText)
          const block = node.parent
          const outer = block?.parent
          if (queue?.length && block && outer && outer.border !== undefined && outer.border !== false) {
            const siblings = block.getChildren()
            const first = siblings.find((child: any) => !child[MARK])
            if (first === node) stamp(block, queue.shift()!)
          }
        }
        for (let index = children.length - 1; index >= 0; index--) stack.push(children[index])
      }

      for (const text of injected) if (text.isDestroyed) injected.delete(text)
    }

    const timer = setInterval(tick, TICK_MS)
    tick()

    return () => {
      clearInterval(timer)
      for (const text of injected) {
        if (text.isDestroyed) continue
        const block = text.parent
        block?.remove(text)
        if (block && !block.isDestroyed) block.paddingTop = 1
        text.destroy?.()
      }
      injected.clear()
    }
  },
})
