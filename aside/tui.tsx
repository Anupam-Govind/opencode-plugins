/** @jsxImportSource @opentui/solid */
// /aside — a persistent, tool-capable side conversation shown in a non-blocking overlay.
//
// /aside <question>  fork the current session (full history, so the provider prompt cache is reused),
//                    send the question to the fork and show it in a floating overlay.
// <leader>j          show / focus / hide the overlay        (/aside-toggle)
// /aside-list        reopen any previous aside               (asides are normal sessions, nothing is lost)
// /aside-tab         open the active aside as a regular tab (full transcript UI)
//
// Inside the overlay: enter send · shift+enter / ctrl+j newline · tab back to main prompt · esc hide
//                     ctrl+c interrupt (or clear input when idle) · pgup/pgdn scroll
//                     y/a/n answer a pending permission request
// While the overlay is focused, main-session shortcuts are paused (press tab to return).
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { SyntaxStyle } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"

type AsideRecord = {
  id: string
  parentID: string
  question: string
  forkedAt: number
}

type UIState = {
  visible: boolean
  focused: boolean
  activeID: string
}

const COPIED_ID = /^msg_[^_]+_\d+$/ // ids fork() gives to messages it copies from the parent

const oneLine = (value: string, max = 80) => {
  const flat = value.replace(/\s+/g, " ").trim()
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat
}

function toolSummary(name: string, input: Record<string, any> | undefined) {
  if (!input) return ""
  const pick =
    input.filePath ?? input.path ?? input.command ?? input.pattern ?? input.query ?? input.url ?? input.description
  if (typeof pick === "string") return oneLine(pick, 70)
  const json = JSON.stringify(input)
  return json && json !== "{}" ? oneLine(json, 70) : ""
}

export default Plugin.define({
  id: "local.aside",
  setup(context) {
    const [store, updateStore] = context.storage.store<{ items: AsideRecord[] }>("asides", {
      initial: { items: [] },
    })
    const [ui, setUI] = context.storage.memory<UIState>("ui", {
      initial: { visible: false, focused: false, activeID: "" },
    })
    // the input renderable does not survive a plugin reload, so never start "focused"
    setUI((draft) => {
      draft.focused = false
    })

    const style = SyntaxStyle.fromStyles(
      { default: { fg: context.theme.markdown?.text ?? context.theme.text.base } },
      context.renderer.nativeScene,
    )

    // ---- focus handling ------------------------------------------------------------------------
    let input: any
    let previousFocus: any
    let popMode: (() => void) | undefined

    // The host composer is an OpenTUI textarea tagged with traits.role === "prompt". It only re-focuses
    // itself when its own conditions change, so hand focus back to it explicitly.
    const findPrompt = () => {
      const stack: any[] = [context.renderer.root]
      while (stack.length) {
        const node = stack.pop()
        if (!node || node.isDestroyed) continue
        if (node !== input && node.traits?.role === "prompt" && node.focusable && node.visible !== false) return node
        for (const child of node.getChildren?.() ?? []) stack.push(child)
      }
      return undefined
    }

    const focusOverlay = () => {
      if (!ui.activeID) return
      const current = context.renderer.currentFocusedRenderable
      if (current && current !== input) previousFocus = current
      if (!popMode) popMode = context.keymap.mode.push("aside")
      graceUntil = Date.now() + 400
      setUI((draft) => {
        draft.visible = true
        draft.focused = true
      })
      // The host re-focuses its composer right after dialogs/commands finish, so claim focus a beat later.
      const grab = () => {
        if (ui.focused && input && !input.isDestroyed && !input.focused) input.focus()
      }
      queueMicrotask(grab)
      setTimeout(grab, 30)
      setTimeout(grab, 120)
      setTimeout(grab, 250)
    }

    // Track where keyboard focus really is. Clicking into the main composer (or anything else) must
    // release the aside, otherwise its keys (enter/tab/esc) and <leader>j act on stale state and a
    // follow-up typed "into the aside" lands in the main session.
    let graceUntil = 0 // ignore blurs while we are still fighting the host for focus
    const dialogOpen = () => context.keymap.mode.current() === "modal"
    const onInputFocused = () => {
      if (ui.focused) return
      if (!popMode) popMode = context.keymap.mode.push("aside")
      setUI((draft) => {
        draft.visible = true
        draft.focused = true
      })
    }
    const onInputBlurred = () => {
      setTimeout(() => {
        if (!ui.focused || !input || input.isDestroyed || input.focused) return
        if (Date.now() < graceUntil || dialogOpen()) return // focus comes back after the dialog closes
        popMode?.()
        popMode = undefined
        previousFocus = undefined
        setUI((draft) => {
          draft.focused = false
        })
      }, 0)
    }
    const attachInput = (value: any) => {
      input = value
      value?.on?.("focused", onInputFocused)
      value?.on?.("blurred", onInputBlurred)
    }

    const blurOverlay = () => {
      popMode?.()
      popMode = undefined
      setUI((draft) => {
        draft.focused = false
      })
      if (input && !input.isDestroyed) input.blur()
      const target = previousFocus && !previousFocus.isDestroyed ? previousFocus : findPrompt()
      target?.focus()
      previousFocus = undefined
    }

    const hideOverlay = () => {
      blurOverlay()
      setUI((draft) => {
        draft.visible = false
      })
    }

    const openAside = (id: string) => {
      setUI((draft) => {
        draft.activeID = id
      })
      void context.data.session.message.sync(id)
      void context.data.session.permission.sync(id)
      focusOverlay()
    }

    // ---- actions ---------------------------------------------------------------------------------
    const ask = async (raw?: string) => {
      const route = context.ui.router.current()
      if (route.type !== "session") {
        context.ui.toast.show({ message: "Open a session first", variant: "warning" })
        return
      }
      const question = raw?.trim() || (await context.ui.dialog.prompt({ title: "/aside", placeholder: "Ask anything" }))
      if (!question?.trim()) return
      try {
        const fork = await context.client.session.fork({ sessionID: route.sessionID })
        const forkedAt = Date.now()
        await context.client.session.update({ sessionID: fork.id, title: `aside: ${oneLine(question, 60)}` })
        await updateStore((draft) => {
          draft.items.unshift({ id: fork.id, parentID: route.sessionID, question: question.trim(), forkedAt })
        })
        openAside(fork.id)
        await context.client.session.prompt({ sessionID: fork.id, text: question.trim() })
        void context.data.session.message.sync(fork.id)
      } catch (error) {
        context.ui.toast.show({
          title: "/aside failed",
          message: error instanceof Error ? error.message : String(error),
          variant: "error",
        })
      }
    }

    const send = async (text: string) => {
      const id = ui.activeID
      if (!id || !text.trim()) return
      try {
        await context.client.session.prompt({ sessionID: id, text: text.trim() })
        void context.data.session.message.sync(id)
      } catch (error) {
        context.ui.toast.show({ message: error instanceof Error ? error.message : String(error), variant: "error" })
      }
    }

    const interrupt = () => {
      if (ui.activeID) void context.client.session.interrupt({ sessionID: ui.activeID }).catch(() => {})
    }

    const toggle = () => {
      if (!ui.activeID) {
        const latest = store.items[0]
        if (!latest) {
          context.ui.toast.show({ message: "No asides yet. Start one with /aside <question>", variant: "info" })
          return
        }
        openAside(latest.id)
        return
      }
      if (!ui.visible || !ui.focused || !input?.focused) return focusOverlay()
      hideOverlay()
    }

    const list = async () => {
      const route = context.ui.router.current()
      const parentID = route.type === "session" ? route.sessionID : undefined
      // drop asides whose session was deleted elsewhere (e.g. from /sessions)
      const gone = (
        await Promise.all(
          store.items.map((item) =>
            context.client.session.get({ sessionID: item.id }).then(
              () => undefined,
              () => item.id,
            ),
          ),
        )
      ).filter(Boolean)
      if (gone.length) {
        await updateStore((draft) => {
          draft.items = draft.items.filter((item) => !gone.includes(item.id))
        })
        if (gone.includes(ui.activeID)) {
          hideOverlay()
          setUI((draft) => {
            draft.activeID = ""
          })
        }
      }
      if (store.items.length === 0) {
        context.ui.toast.show({ message: "No asides yet. Start one with /aside <question>", variant: "info" })
        return
      }
      const picked = await context.ui.dialog.select({
        title: "Asides",
        current: ui.activeID || undefined,
        options: store.items.map((item) => ({
          title: oneLine(item.question, 70),
          value: item.id,
          description: new Date(item.forkedAt).toLocaleString(),
          category: item.parentID === parentID ? "This session" : "Other sessions",
        })),
        actions: [
          {
            bind: "ctrl+d",
            title: "forget",
            onTrigger: (value: string) => {
              void updateStore((draft) => {
                draft.items = draft.items.filter((item) => item.id !== value)
              })
            },
          },
        ],
      })
      if (picked) openAside(picked)
    }

    const popOut = () => {
      const id = ui.activeID
      if (!id) return
      hideOverlay()
      if (!context.ui.tabs.focus(id)) context.ui.router.navigate({ type: "session", sessionID: id })
    }

    // ---- commands --------------------------------------------------------------------------------
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "aside.ask",
          title: "Ask an aside (forked, tool-capable side conversation)",
          group: "Aside",
          palette: true,
          slash: { name: "aside", arguments: true },
          run: (value) => ask(value),
        },
        {
          id: "aside.toggle",
          title: "Show / focus / hide aside overlay",
          group: "Aside",
          bind: "<leader>j",
          palette: true,
          slash: { name: "aside-toggle" },
          run: () => toggle(),
        },
        {
          id: "aside.list",
          title: "List asides",
          group: "Aside",
          palette: true,
          slash: { name: "aside-list" },
          run: () => list(),
        },
        {
          id: "aside.tab",
          title: "Open aside in a tab",
          group: "Aside",
          palette: true,
          slash: { name: "aside-tab" },
          enabled: () => !!ui.activeID,
          run: () => popOut(),
        },
        {
          id: "aside.interrupt",
          title: "Interrupt aside",
          group: "Aside",
          palette: true,
          enabled: () => !!ui.activeID && context.data.session.status(ui.activeID) === "running",
          run: () => interrupt(),
        },
      ],
    }))

    // ---- live data -------------------------------------------------------------------------------
    const stopEvents = context.data.listen(({ details }) => {
      const id = ui.activeID
      if (!id) return
      const data: any = (details as any).data
      const sessionID = data?.sessionID ?? data?.request?.sessionID ?? data?.permission?.sessionID
      if (sessionID !== id) return
      if (details.type.startsWith("permission.")) void context.data.session.permission.sync(id)
      if (
        details.type === "session.execution.succeeded" ||
        details.type === "session.execution.failed" ||
        details.type === "session.execution.interrupted" ||
        details.type === "session.step.ended"
      )
        void context.data.session.message.sync(id)
    })

    // ---- overlay ---------------------------------------------------------------------------------
    function Overlay() {
      const ctx = usePlugin()
      const dims = useTerminalDimensions()
      let scroll: any

      const id = () => ui.activeID
      const record = () => store.items.find((item) => item.id === id())
      const session = () => (id() ? ctx.data.session.get(id()) : undefined)
      const running = () => (id() ? ctx.data.session.status(id()) === "running" : false)
      const permission = () => (id() ? (ctx.data.session.permission.list(id()) ?? [])[0] : undefined)

      const raw = () => (id() ? (ctx.data.session.message.list(id()) ?? []) : [])
      // A staged undo (/undo, ctrl+x u, Message Actions → Revert) hides messages from that point on;
      // sending the next prompt makes the deletion permanent. Mirror the host and warn about it.
      const revert = () => (id() ? ((ctx.data.session.get(id()) as any)?.revert as { messageID: string } | undefined) : undefined)
      const isReverted = (message: any, all: any[]) => {
        const point = revert()?.messageID
        if (!point) return false
        const anchor = all.find((item: any) => item.id === point)
        if (anchor?.time?.created !== undefined) return (message.time?.created ?? 0) >= anchor.time.created
        return message.id >= point
      }
      // While the host reloads an evicted list (e.g. right after a turn completes) it is briefly empty;
      // keep showing the previous messages so the view neither flickers nor loses its scroll position.
      let lastShown: { id: string; list: any[] } = { id: "", list: [] }
      const visible = createMemo(() => {
        if (!id()) return []
        const all = raw()
        if (all.length === 0 && lastShown.id === id() && lastShown.list.length > 0) return lastShown.list
        const forkedAt = record()?.forkedAt ?? 0
        const list = all
          .filter((message: any) => !COPIED_ID.test(message.id))
          .filter((message: any) => (message.time?.created ?? Infinity) >= forkedAt - 1000)
          .filter((message: any) => message.type === "user" || message.type === "assistant")
          .toSorted((a: any, b: any) => (a.time?.created ?? 0) - (b.time?.created ?? 0))
        lastShown = { id: id(), list }
        return list
      })
      const messages = createMemo(() => {
        const all = raw()
        return visible().filter((message: any) => !isReverted(message, all))
      })
      // count undone questions (each with its answer), not raw messages
      const revertedCount = createMemo(
        () =>
          visible().filter((message: any) => message.type === "user").length -
          messages().filter((message: any) => message.type === "user").length,
      )
      const restore = () => {
        if (!id() || !revert()) return
        void ctx.client.session.revert
          .clear({ sessionID: id() })
          .then(() => ctx.data.session.sync(id()))
          .catch((error: unknown) =>
            ctx.ui.toast.show({ message: error instanceof Error ? error.message : String(error), variant: "error" }),
          )
      }

      // The host evicts cached messages of sessions that are not on screen (e.g. after a main-session
      // turn); poll cheaply and re-sync whenever the aside's list comes back empty.
      const resync = () => {
        const value = id()
        if (!value || raw().length > 0) return
        ctx.data.session.message.invalidate(value)
        void ctx.data.session.message.sync(value)
      }
      const timer = setInterval(resync, 1500)
      onCleanup(() => clearInterval(timer))

      createEffect(
        on(id, (value) => {
          if (!value) return
          void ctx.data.session.message.sync(value)
          void ctx.data.session.permission.sync(value)
        }),
      )

      // Follow new output only while the reader is at the bottom (OpenTUI's stickyScroll props blank the
      // content here, so this is done by hand). Scrolling up — wheel or pgup — pauses following;
      // scrolling back to the bottom resumes it.
      const [following, setFollowing] = createSignal(true)
      let lastBottom = 0 // scrollTop right after our last auto-scroll
      let lastHeight = 0 // scrollHeight at the last check; shrinking content must not re-enable following
      const maxTop = () => Math.max(0, scroll.scrollHeight - (scroll.viewport?.height ?? 0))
      const syncFollowing = () => {
        if (!scroll || scroll.isDestroyed) return
        const height = scroll.scrollHeight
        const shrank = height < lastHeight
        lastHeight = height
        const top = scroll.scrollTop
        if (top < lastBottom - 1 && top < maxTop() - 1) setFollowing(false)
        else if (!shrank && top >= maxTop() - 1 && maxTop() > 0) setFollowing(true)
      }
      const toBottom = () => {
        if (!scroll || scroll.isDestroyed) return
        scroll.scrollTo(scroll.scrollHeight)
        lastBottom = scroll.scrollTop
        lastHeight = scroll.scrollHeight
        setFollowing(true)
      }
      createEffect(() => {
        const last = messages().at(-1) as any
        void JSON.stringify(last?.content ?? last?.text ?? "").length
        void permission()
        syncFollowing() // detect a wheel scroll that happened since the last update
        if (!following()) return
        queueMicrotask(toBottom)
      })
      const scrollPage = (direction: 1 | -1) => {
        if (!scroll || scroll.isDestroyed) return
        scroll.scrollBy(direction * Math.max(3, (scroll.viewport?.height ?? 12) - 2))
        if (direction > 0 && scroll.scrollTop >= maxTop() - 1) return toBottom()
        syncFollowing()
      }

      ctx.keymap.layer(() => ({
        mode: "aside",
        priority: 100,
        commands: [
          { bind: "escape", title: "Hide aside", group: "Aside", run: () => hideOverlay() },
          { bind: "tab", title: "Back to main prompt", group: "Aside", run: () => blurOverlay() },
          {
            // always handled here so it never falls through to the host's ctrl+c (exit)
            bind: "ctrl+c",
            title: "Interrupt aside / clear input",
            group: "Aside",
            run: () => {
              if (running()) return interrupt()
              if (input && !input.isDestroyed) input.setText?.("")
            },
          },
          { bind: "pageup", title: "Scroll up", group: "Aside", run: () => scrollPage(-1) },
          { bind: "pagedown", title: "Scroll down", group: "Aside", run: () => scrollPage(1) },
          { bind: "ctrl+end", title: "Jump to latest", group: "Aside", run: () => toBottom() },
          {
            bind: "ctrl+r",
            title: "Restore undone messages",
            group: "Aside",
            enabled: () => !!revert(),
            run: () => restore(),
          },
          {
            bind: "return",
            title: "Send",
            group: "Aside",
            enabled: () => !permission(),
            run: () => submit(),
          },
          {
            bind: "y",
            title: "Allow once",
            group: "Aside",
            enabled: () => !!permission(),
            run: () => reply("once"),
          },
          {
            bind: "a",
            title: "Allow always",
            group: "Aside",
            enabled: () => !!permission(),
            run: () => reply("always"),
          },
          {
            bind: "n",
            title: "Reject",
            group: "Aside",
            enabled: () => !!permission(),
            run: () => reply("reject"),
          },
        ],
      }))

      const submit = () => {
        if (!input || input.isDestroyed) return
        const text: string = input.plainText ?? ""
        if (!text.trim()) return
        input.setText?.("")
        void send(text)
      }

      const reply = (decision: "once" | "always" | "reject") => {
        const request = permission()
        if (!request) return
        void ctx.client.permission
          .reply({ sessionID: request.sessionID, requestID: request.id, decision })
          .then(() => ctx.data.session.permission.sync(request.sessionID))
          .catch((error: unknown) =>
            ctx.ui.toast.show({ message: error instanceof Error ? error.message : String(error), variant: "error" }),
          )
      }

      const width = () => Math.max(50, Math.min(110, Math.floor(dims().width * 0.5)))
      const height = () => Math.max(14, Math.floor(dims().height * 0.75))
      const borderColor = () => (ui.focused ? ctx.theme.text.base : ctx.theme.border.base)
      // Host dialogs (ctrl+p, /models, /aside-list…) render below plugin slots, so step aside while one is open.
      // When a dialog closes, the host re-focuses its composer; take focus back if the aside owned it.
      createEffect(
        on(dialogOpen, (open, wasOpen) => {
          if (open || !wasOpen || !ui.focused) return
          graceUntil = Date.now() + 400
          for (const delay of [10, 40, 120, 250])
            setTimeout(() => {
              if (ui.focused && input && !input.isDestroyed && !input.focused) input.focus()
            }, delay)
        }),
      )

      return (
        <box
          position="absolute"
          zIndex={1}
          visible={!dialogOpen()}
          top={1}
          right={2}
          width={width()}
          height={height()}
          flexDirection="column"
          border={true}
          borderStyle="rounded"
          borderColor={borderColor()}
          backgroundColor={ctx.theme.background.raised.base}
          title={` aside · ${oneLine(record()?.question ?? session()?.title ?? "", width() - 20)} `}
          onMouseDown={() => {
            if (!input?.focused) focusOverlay()
          }}
        >
          <scrollbox
            ref={(value: any) => (scroll = value)}
            flexGrow={1}
            paddingLeft={1}
            paddingRight={1}
            scrollbarOptions={{ visible: false }}
          >
            <For each={messages()}>
              {(message: any) => (
                <Show
                  when={message.type === "assistant"}
                  fallback={
                    <box paddingTop={1} paddingBottom={1}>
                      <text fg={ctx.theme.text.base}>
                        <b>› {message.text}</b>
                      </text>
                    </box>
                  }
                >
                  <For each={message.content ?? []}>
                    {(part: any) => (
                      <Show
                        when={part.type === "tool"}
                        fallback={
                          <Show when={part.type === "text" && part.text?.trim()}>
                            <markdown
                              content={part.text}
                              syntaxStyle={style}
                              conceal={true}
                              fg={ctx.theme.text.base}
                            />
                          </Show>
                        }
                      >
                        <text
                          fg={
                            part.state?.status === "error"
                              ? ctx.theme.text.feedback.error.base
                              : ctx.theme.text.muted
                          }
                        >
                          {part.state?.status === "completed" ? "✓" : part.state?.status === "error" ? "✗" : "◌"}{" "}
                          {part.name} {toolSummary(part.name, part.state?.input)}
                        </text>
                      </Show>
                    )}
                  </For>
                  <Show when={message.error}>
                    <text fg={ctx.theme.text.feedback.error.base}>✗ {message.error?.message}</text>
                  </Show>
                </Show>
              )}
            </For>
          </scrollbox>

          <Show when={revert()}>
            <box paddingLeft={1} paddingRight={1} flexShrink={0} backgroundColor={ctx.theme.background.raised.high}>
              <text fg={ctx.theme.text.feedback.warning?.base ?? ctx.theme.text.base}>
                △ {revertedCount() || "Some"} question{revertedCount() === 1 ? "" : "s"} undone here (/undo, ctrl+x u or
                Revert); sending a follow-up deletes {revertedCount() === 1 ? "it" : "them"} permanently
              </text>
              <text fg={ctx.theme.text.muted}>
                {ui.focused ? "ctrl+r restore" : "focus the aside (ctrl+x j), then ctrl+r to restore"}
              </text>
            </box>
          </Show>

          <Show when={permission()}>
            {(request: any) => (
              <box paddingLeft={1} paddingRight={1} flexShrink={0} backgroundColor={ctx.theme.background.raised.high}>
                <text fg={ctx.theme.text.feedback.warning?.base ?? ctx.theme.text.base}>
                  △ Permission: {request().action} {oneLine((request().resources ?? []).join(", "), width() - 20)}
                </text>
                <text fg={ctx.theme.text.muted}>
                  {ui.focused ? "y allow once · a allow always · n reject" : "focus the aside (ctrl+x j) to answer"}
                </text>
              </box>
            )}
          </Show>

          <box flexShrink={0} paddingLeft={1} paddingRight={1} flexDirection="row" gap={1}>
            <text fg={ctx.theme.text.muted}>{running() ? "◌" : "›"}</text>
            <textarea
              ref={attachInput}
              flexGrow={1}
              minHeight={1}
              maxHeight={5}
              placeholder={running() ? "working… (you can queue a follow-up)" : "Follow-up…"}
              placeholderColor={ctx.theme.text.muted}
              textColor={ctx.theme.text.base}
              focusedTextColor={ctx.theme.text.base}
              cursorColor={ctx.theme.text.base}
              onSubmit={() => submit()}
            />
          </box>
          <box flexShrink={0} paddingLeft={1}>
            <text fg={ctx.theme.text.muted}>
              {!following() ? "↓ new output below (pgdn / ctrl+end) · " : ""}
              {ui.focused
                ? "enter send · tab main · esc hide · ctrl+c stop · /aside-tab full view"
                : "ctrl+x j focus · /aside-list · /aside-tab"}
            </text>
          </box>
        </box>
      )
    }

    const stopSlot = context.ui.slot({
      append: "app",
      render: () => (
        <Show when={ui.visible && ui.activeID}>
          <Overlay />
        </Show>
      ),
    })

    return () => {
      popMode?.()
      stopEvents()
      stopSlot()
      void context.renderer.idle().then(() => style.destroy())
    }
  },
})
