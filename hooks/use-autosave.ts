"use client"

import { useEffect, useRef } from "react"

export interface Version {
  title: string
  content: string
}

/** A save goes out one second after the last change. */
const SAVE_DELAY = 1000
/** Changes from other devices wait until nothing was typed for two seconds. */
const QUIET_TIME = 2000
/** Browsers finish sending at most 64 KB once a page is closed, for all requests together. */
const MAX_AFTER_CLOSE = 60_000

let bytesAfterClose = 0
const unfinished = new Map<string, Promise<void>>()

/**
 * Waits for a save that is still on its way, so a doc that is opened again right after
 * leaving it is not read from before that save.
 */
export function savesFinished(url: string): Promise<void> {
  return unfinished.get(url) ?? Promise.resolve()
}

const isSame = (a: Version, b: Version) => a.title === b.title && a.content === b.content

interface Callbacks {
  onStart: () => void
  /** The server answered, also when it did not accept the save. */
  onAnswer: () => void
  /** Everything typed here is on the server. */
  onSaved: () => void
}

/**
 * Saves one doc or note, and only that one: it is made for its address and left with it.
 * It knows what the server has, and sends something only when the user changed that.
 */
export class Autosave {
  /** The text on screen. */
  private current: Version | null = null
  /** What the server confirmed it has, as the editor writes it. */
  private confirmed: Version | null = null
  /** The same, exactly as the server has it. */
  private onServer: Version | null = null
  private sending: Version[] = []
  private lastSent = 0
  private lastConfirmed = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private sendsAgain = false
  private sentAfterClose = true
  private changedAt = 0
  /** Counts what the user and saves changed: a version read before that is an old one. */
  changes = 0
  private isLeft = false
  private extra: Record<string, unknown> = {}

  constructor(private url: string, private callbacks: Callbacks) {}

  /** The server's version is on screen. `extra` is sent along with every save. */
  loaded(version: Version, extra = this.extra) {
    this.stopTimer()
    this.sendsAgain = false
    this.extra = extra
    this.onServer = { ...version }
    this.confirmed = { ...version }
    this.current = { ...version }
  }

  /** The user changed something. */
  edited(change: Partial<Version>) {
    if (!this.current || this.isLeft) return
    this.current = { ...this.current, ...change }
    this.changedAt = Date.now()
    this.changes++
    this.stopTimer()
    this.timer = setTimeout(() => this.save(), SAVE_DELAY)
  }

  /**
   * The editor changed the content by itself, such as an empty last line it adds. That is
   * still the same content, wherever it is known.
   */
  tidied(content: string) {
    if (!this.current) return
    const before = this.current.content
    for (const version of [this.current, this.confirmed, ...this.sending]) {
      if (version && version.content === before) version.content = content
    }
  }

  /** Whether the server has exactly this. */
  has(version: Version) {
    return this.onServer !== null && isSame(this.onServer, version)
  }

  /** Something typed here is not confirmed by the server, also after a save that failed. */
  get hasUnsaved() {
    return this.current !== null && this.confirmed !== null && !isSame(this.current, this.confirmed)
  }

  /**
   * How long until a version from the server may replace the text, or null while it may not:
   * it is not loaded, or not saved.
   */
  get quietIn(): number | null {
    if (!this.current || this.hasUnsaved || this.sending.length > 0) return null
    return Math.max(0, this.changedAt + QUIET_TIME - Date.now())
  }

  save() {
    this.stopTimer()
    if (this.sending.length > 0) {
      // One at a time, so an older text never arrives after a newer one.
      this.sendsAgain = true
    } else if (this.hasUnsaved) {
      this.send(this.current!)
    }
  }

  /** The page shows something else now: what is not saved yet goes out, and nothing after it. */
  leave() {
    this.save()
    this.isLeft = true
  }

  /**
   * The browser tab closes or reloads. Returns false when the text is too long to be sent
   * after that, so the user has to be asked to wait.
   */
  close(): boolean {
    this.stopTimer()
    const isOnItsWay = this.sending.some((version) => isSame(version, this.current!))
    if (this.hasUnsaved && !isOnItsWay) {
      // There is no time to wait for an earlier save.
      this.send(this.current!)
    }
    return this.sending.length === 0 || this.sentAfterClose
  }

  private send(version: Version): Promise<void> {
    const { url } = this
    const sent = { ...version }
    const raw = { ...version }
    const number = ++this.lastSent
    const body = JSON.stringify({ ...sent, ...this.extra })
    const bytes = new TextEncoder().encode(body).length
    const keepalive = bytesAfterClose + bytes <= MAX_AFTER_CLOSE
    this.sentAfterClose = keepalive
    this.sending.push(sent)
    this.sendsAgain = false
    if (keepalive) bytesAfterClose += bytes
    this.callbacks.onStart()

    const request: Promise<void> = fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body, keepalive })
      .then((res) => {
        if (res.ok) {
          // (Saves sent while the page was closing may be answered in another order.)
          if (number > this.lastConfirmed) {
            this.lastConfirmed = number
            this.changes++
            this.confirmed = sent
            this.onServer = raw
          }
        } else {
          console.error(`Save FAILED for ${url}: HTTP ${res.status}`)
        }
        this.callbacks.onAnswer()
      })
      .catch((error) => console.error(`Save FAILED for ${url}:`, error))
      .then((): Promise<void> | void => {
        if (keepalive) bytesAfterClose -= bytes
        this.sending = this.sending.filter((other) => other !== sent)
        if (this.sendsAgain && this.sending.length === 0) {
          this.sendsAgain = false
          if (this.hasUnsaved) return this.send(this.current!)
        }
        if (unfinished.get(url) === request) unfinished.delete(url)
        if (this.quietIn !== null) this.callbacks.onSaved()
      })
    unfinished.set(url, request)
    return request
  }

  private stopTimer() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}

/**
 * The autosave of the doc or note at an address. It is left, with everything saved, when the
 * page goes away or shows another one, and sends what it has when the tab is hidden or closed.
 */
export function useAutosave(url: string, callbacks: Callbacks) {
  const autosave = useRef<Autosave | null>(null)
  const latest = useRef(callbacks)
  latest.current = callbacks

  useEffect(() => {
    let isShown = true
    const saver = new Autosave(url, {
      onStart: () => { if (isShown) latest.current.onStart() },
      onAnswer: () => { if (isShown) latest.current.onAnswer() },
      onSaved: () => { if (isShown) latest.current.onSaved() },
    })
    autosave.current = saver

    const onVisibility = () => { if (document.visibilityState === "hidden") saver.save() }
    const onPageHide = () => { saver.close() }
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      // Long docs: the browser asks whether to leave, which gives the save time to finish.
      if (!saver.close()) {
        event.preventDefault()
        event.returnValue = ""
      }
    }
    document.addEventListener("visibilitychange", onVisibility)
    window.addEventListener("pagehide", onPageHide)
    window.addEventListener("beforeunload", onBeforeUnload)
    return () => {
      document.removeEventListener("visibilitychange", onVisibility)
      window.removeEventListener("pagehide", onPageHide)
      window.removeEventListener("beforeunload", onBeforeUnload)
      saver.leave()
      isShown = false
      if (autosave.current === saver) autosave.current = null
    }
  }, [url])

  return autosave
}
