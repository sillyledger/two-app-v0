'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useParams, useRouter } from 'next/navigation'
import Editor from '@/components/editor'
import DocTopbar from '@/components/doc-topbar'
import { useTabStore } from '@/hooks/use-tab-store'
import { CalendarDays, SignalLow, SignalMedium, SignalHigh, Minus, PanelRight, X, FileText, User, Clock, Plus, Check, Send, Trash2, Circle, CheckCircle2, Pencil, PanelLeftOpen, MoreVertical } from 'lucide-react'
import type { Doc } from '@/lib/db'
import { formatDate as formatDateI18n, getUserDatePrefs } from '@/lib/format-date'
import PusherJS, { type PresenceChannel } from 'pusher-js'
import { savesFinished, useAutosave } from '@/hooks/use-autosave'

interface Folder {
  id: string
  name: string
  path?: { id: string; name: string }[]
}

interface User {
  id: number
  email: string
  name: string
}

interface Label {
  id: number
  name: string
  color: string
}

interface ActivityEntry {
  type: 'created' | 'edited'
  timestamp: string
  label: string
}

interface Comment {
  id: number
  user_id: string
  user_name: string
  body: string
  created_at: string
}

interface Task {
  id: number
  title: string
  due_date: string | null
  doc_id: string
  doc_title: string
  completed: boolean
  created_at: string
  priority: string | null
}

const TASK_PRIORITY_COLORS: Record<string, string> = {
  high: '#e05252',
  medium: '#e09a52',
  low: '#52a0e0',
}

type Priority = 'low' | 'medium' | 'high' | null

const PRIORITIES: { value: Priority; label: string; icon: React.ReactNode; color: string }[] = [
  { value: null,     label: 'No priority', icon: <Minus size={12} />,        color: 'text-[var(--text-2)]' },
  { value: 'low',    label: 'Low',         icon: <SignalLow size={12} />,    color: 'text-[var(--text-2)]' },
  { value: 'medium', label: 'Medium',      icon: <SignalMedium size={12} />, color: 'text-[#d97706]' },
  { value: 'high',   label: 'High',        icon: <SignalHigh size={12} />,   color: 'text-[#dc2626]' },
]

const LABEL_COLORS = [
  '#888888', '#e05252', '#f5a623', '#f5e623', '#52e052',
  '#52b8e0', '#5271e0', '#a052e0', '#e052a0', '#52e0b8',
]

function getWordCount(content: string): number {
  const text = content.replace(/<[^>]*>/g, ' ').trim()
  if (!text) return 0
  return text.split(/\s+/).filter(Boolean).length
}

function getCharCount(content: string): number {
  return content.replace(/<[^>]*>/g, '').length
}

let hasMountedOnClient = false

function formatDate(dateStr: string) {
  if (!dateStr) return ''
  const date = new Date(dateStr)
  if (isNaN(date.getTime())) return ''
  const { timezone, dateFormat } = hasMountedOnClient
    ? getUserDatePrefs()
    : { timezone: 'UTC+0', dateFormat: 'MMM D, YYYY' }
  return formatDateI18n(date, dateFormat, timezone)
}

function formatDateTime(dateStr: string) {
  if (!dateStr) return ''
  const date = new Date(dateStr)
  if (isNaN(date.getTime())) return ''
  const { timezone, dateFormat } = hasMountedOnClient
    ? getUserDatePrefs()
    : { timezone: 'UTC+0', dateFormat: 'MMM D, YYYY' }
  return formatDateI18n(date, dateFormat, timezone) +
    ' · ' + date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

function timeAgo(dateStr: string): string {
  const date = new Date(dateStr)
  const now = new Date()
  const seconds = Math.floor((now.getTime() - date.getTime()) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'yesterday'
  if (days < 30) return `${days}d ago`
  return formatDate(dateStr)
}

function getInitials(name: string, email: string): string {
  if (name && name.trim()) {
    const parts = name.trim().split(' ')
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase()
    return parts[0][0].toUpperCase()
  }
  return email?.[0]?.toUpperCase() ?? '?'
}

export default function DocPage() {
  const params = useParams()
  const docId = Array.isArray(params.id) ? params.id[0] : (params.id as string)
  const router = useRouter()
  const { tabs, openTab, updateTabTitle, closeTab } = useTabStore()
  const [wideMode, setWideMode] = useState(false)
  const [splitViewActive, setSplitViewActive] = useState(false)
  const [detailOpen, setDetailOpen] = useState(false)
  const [doc, setDoc] = useState<Doc | null>(null)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving'>('saved')
  const [folder, setFolder] = useState<Folder | null>(null)
  const [isPublic, setIsPublic] = useState(false)
  const [isLoggedIn, setIsLoggedIn] = useState(false)
  const [authChecked, setAuthChecked] = useState(false)
  const [currentUser, setCurrentUser] = useState<User | null>(null)
  const [priority, setPriority] = useState<Priority>(null)
  const [priorityOpen, setPriorityOpen] = useState(false)
  const priorityRef = useRef<HTMLDivElement>(null)
  const [headerPriorityOpen, setHeaderPriorityOpen] = useState(false)
  const headerPriorityRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLTextAreaElement>(null)
  const editorFocusRef = useRef<(() => void) | null>(null)
  const [lastSaved, setLastSaved] = useState<string | null>(null)
  const [isFavorite, setIsFavorite] = useState(false)
  const [docLabels, setDocLabels] = useState<Label[]>([])
  const [allLabels, setAllLabels] = useState<Label[]>([])
  const [labelPickerOpen, setLabelPickerOpen] = useState(false)
  const [newLabelName, setNewLabelName] = useState('')
  const [newLabelColor, setNewLabelColor] = useState('#888888')
  const [creatingLabel, setCreatingLabel] = useState(false)
  const labelPickerRef = useRef<HTMLDivElement>(null)
  const [comments, setComments] = useState<Comment[]>([])
  const [commentBody, setCommentBody] = useState('')
  const [postingComment, setPostingComment] = useState(false)
  const commentInputRef = useRef<HTMLTextAreaElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const insertImageRef = useRef<((url: string) => void) | null>(null)

  const [editingLabelId, setEditingLabelId] = useState<number | null>(null)
  const [editingLabelName, setEditingLabelName] = useState('')
  const [editingLabelColor, setEditingLabelColor] = useState('')
  const [confirmDeleteLabelId, setConfirmDeleteLabelId] = useState<number | null>(null)

  const [tasks, setTasks] = useState<Task[]>([])
  const [addingTask, setAddingTask] = useState(false)
  const [newTaskTitle, setNewTaskTitle] = useState('')
  const [newTaskDueDate, setNewTaskDueDate] = useState('')
  const newTaskInputRef = useRef<HTMLInputElement>(null)
  const [hoveredTaskId, setHoveredTaskId] = useState<number | null>(null)
  const [newTaskPriority, setNewTaskPriority] = useState('medium')
  const [taskPriorityOpen, setTaskPriorityOpen] = useState(false)
  const taskPriorityRef = useRef<HTMLDivElement>(null)
  const [editingTaskId, setEditingTaskId] = useState<number | null>(null)
  const [openTaskMenuId, setOpenTaskMenuId] = useState<number | null>(null)
  const taskMenuRef = useRef<HTMLDivElement>(null)

  // The DB is the single source of truth for both loading and saving,
  // shared or private — identical path either way. A PUT with content
  // writes that content, no conditions. Two people editing at once = last
  // save wins; that's accepted. Only what the user changed is saved.
  const onSavedRef = useRef<() => void>(() => {})
  const autosave = useAutosave(`/api/docs/${docId}`, {
    onStart: () => setSaveStatus('saving'),
    onAnswer: () => {
      setSaveStatus('saved')
      setLastSaved(new Date().toISOString())
    },
    onSaved: () => onSavedRef.current(),
  })
  const remoteUpdateRef = useRef<((html: string, options?: { unlessComposing?: boolean }) => string | null) | null>(null)
  const isShowingRef = useRef(false)
  // Shows a version that did not come from typing here. Gives the content as the
  // editor writes it, or null when it could not be shown now.
  const showInEditor = (html: string, options?: { unlessComposing?: boolean }) => {
    if (!remoteUpdateRef.current) return html
    isShowingRef.current = true
    const shown = remoteUpdateRef.current(html, options)
    isShowingRef.current = false
    return shown
  }
  // Who else is currently viewing this doc — presence only, via a plain
  // Pusher presence channel. Never carries document content.
  const [presenceMembers, setPresenceMembers] = useState<{ id: string; name: string }[]>([])

  useEffect(() => { hasMountedOnClient = true }, [])

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (labelPickerRef.current && !labelPickerRef.current.contains(e.target as Node)) {
        setLabelPickerOpen(false)
        setCreatingLabel(false)
        setNewLabelName('')
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // An open delete-label confirm takes Escape first; the panel stays open
      if (confirmDeleteLabelId !== null) { setConfirmDeleteLabelId(null); return }
      if (detailOpen) setDetailOpen(false)
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [detailOpen, confirmDeleteLabelId])

  useEffect(() => {
    const saved = localStorage.getItem('doc-wide-mode')
    if (saved === 'true') setWideMode(true)
  }, [])

  const toggleWideMode = () => {
    setWideMode((v) => {
      localStorage.setItem('doc-wide-mode', String(!v))
      return !v
    })
  }

  // Keep the Split View button in sync with the layout's real split state
  useEffect(() => {
    setSplitViewActive(!!localStorage.getItem('split-target'))
    const onSplitState = (e: Event) => {
      setSplitViewActive((e as CustomEvent<{ active: boolean }>).detail.active)
    }
    window.addEventListener('split-view-state', onSplitState)
    return () => window.removeEventListener('split-view-state', onSplitState)
  }, [])

  const handleToggleSplitView = () => {
    setSplitViewActive(v => !v)
    window.dispatchEvent(new Event('toggle-split-view'))
  }

  const resizeTitle = () => {
    const el = titleRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = el.scrollHeight + 'px'
  }

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (priorityRef.current && !priorityRef.current.contains(e.target as Node)) setPriorityOpen(false)
      if (headerPriorityRef.current && !headerPriorityRef.current.contains(e.target as Node)) setHeaderPriorityOpen(false)
      if (taskPriorityRef.current && !taskPriorityRef.current.contains(e.target as Node)) setTaskPriorityOpen(false)
      if (taskMenuRef.current && !taskMenuRef.current.contains(e.target as Node)) setOpenTaskMenuId(null)
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  // ─── Auth + doc fetch in parallel ────────────────────────────────────────
  useEffect(() => {
    if (!docId) return
    // Another doc may be asked for before this one is here
    let isGone = false
    const saver = autosave.current
    setDoc(null)
    setTitle('')
    setContent('')

    console.time('[TWO] parallel fetch total')

    const authPromise = fetch('/api/auth/me').then(res => res.ok ? res.json() : null)
    const docPromise = savesFinished(`/api/docs/${docId}`).then(() => fetch(`/api/docs/${docId}`)).then(async res => ({ status: res.status, data: await res.json() }))

    Promise.all([authPromise, docPromise]).then(([authData, { status: docStatus, data: docData }]) => {
      console.timeEnd('[TWO] parallel fetch total')
      if (isGone) return

      if (authData?.user) {
        setIsLoggedIn(true)
        setCurrentUser(authData.user)
      } else {
        setIsLoggedIn(false)
      }
      setAuthChecked(true)

      if (docData?.error) {
        if (!authData?.user) {
          // Not logged in (or a stale session): show it as a visitor would
          if (docStatus === 404 || docStatus === 401) {
            router.replace(`/p/${docId}`)
          } else {
            router.push('/')
          }
          return
        }

        // Logged in: only go to the public page if the doc really is public.
        // Otherwise drop the stale tab and move to the next one.
        ;(async () => {
          try {
            const publicRes = await fetch(`/api/docs/public/${docId}`)
            if (publicRes.status === 200) {
              router.replace(`/p/${docId}`)
              return
            }
          } catch {}

          closeTab(docId)
          const raw = localStorage.getItem("two-open-tabs")
          const remaining: { id: string; type?: 'doc' | 'note' }[] = raw ? JSON.parse(raw) : []
          const newActiveRaw = localStorage.getItem("two-active-tab")
          const newActive: string | null = newActiveRaw ? JSON.parse(newActiveRaw) : null
          const target = (newActive ? remaining.find(t => t.id === newActive) : undefined) ?? remaining[remaining.length - 1]
          if (target) {
            router.replace(target.type === 'note' ? `/notes/${target.id}` : `/docs/${target.id}`)
          } else {
            router.replace('/')
          }
        })()
        return
      }

      const data: Doc = docData
      saver?.loaded({ title: data.title || '', content: data.content || '' }, { color: data.color ?? 'yellow' })
      onSavedRef.current()
      setDoc(data)
      setTitle(data.title || '')
      openTab(docId, data.title || 'Untitled')
      updateTabTitle(docId, data.title || 'Untitled')
      setContent(data.content || '')
      setIsPublic(data.is_public ?? false)
      setPriority((data.priority as Priority) ?? null)
      setLastSaved(data.updated_at ?? null)
      setIsFavorite(data.is_starred ?? false)
      if (data.folder_id && data.folder_name) {
        setFolder({ id: data.folder_id, name: data.folder_name, path: data.folder_path ?? [] })
      } else {
        setFolder(null)
      }

      if (authData?.user) {
        fetch('/api/labels').then(r => r.json()).then(d => { if (Array.isArray(d)) setAllLabels(d) })
        fetch(`/api/docs/${docId}/labels`).then(r => r.json()).then(d => { if (Array.isArray(d)) setDocLabels(d) })
        fetch(`/api/comments?docId=${docId}`).then(r => r.json()).then(d => { if (Array.isArray(d)) setComments(d) })
        fetch('/api/tasks').then(r => r.json()).then(d => {
          if (Array.isArray(d)) setTasks(d.filter((t: Task) => String(t.doc_id) === String(docId)))
        }).catch(() => {})
      }
    })

    return () => { isGone = true }
  }, [docId])

  // ─── Pusher: listen for updates from other devices ───────────────────────
  useEffect(() => {
    if (!docId || !isLoggedIn) return

    // The server may have something this page does not show yet
    let isBehind = false
    let isReading = false
    let isGone = false
    let timer: ReturnType<typeof setTimeout> | null = null

    // Reads the doc again. Something typed here is saved first (autosave then calls
    // this again), and never replaced while it is not.
    const receive = async () => {
      isBehind = true
      const saver = autosave.current
      const wait = saver?.quietIn ?? null
      if (!saver || wait === null || isReading || isGone) return
      if (timer) clearTimeout(timer)
      timer = null
      if (wait > 0) {
        timer = setTimeout(receive, wait)
        return
      }

      isReading = true
      isBehind = false
      const changes = saver.changes
      const data: Doc | null = await fetch(`/api/docs/${docId}`).then(res => res.json()).catch(() => null)
      isReading = false
      if (isGone) return
      if (!data || (data as any).error) {
        // No connection: with the next message, or when the tab is shown again
        isBehind = true
        return
      }
      // Typed or saved meanwhile: this version is from before that
      if (saver.changes !== changes) return receive()

      const version = { title: data.title || '', content: data.content || '' }
      if (!saver.has(version)) {
        // Same code path for every doc, shared or private: apply whatever
        // the server now has. Two people editing at once = last save
        // wins — that's accepted here.
        const shown = showInEditor(version.content, { unlessComposing: true })
        if (shown === null) {
          isBehind = true
          timer = setTimeout(receive, 1000)
          return
        }
        saver.loaded(version)
        saver.tidied(shown)
        setContent(shown)
        setTitle(version.title)
        updateTabTitle(docId, version.title || 'Untitled')
      }
      setLastSaved(data.updated_at ?? null)
      if (isBehind) receive()
    }
    onSavedRef.current = () => { if (isBehind) receive() }

    const pusher = new PusherJS(process.env.NEXT_PUBLIC_PUSHER_KEY!, {
      cluster: process.env.NEXT_PUBLIC_PUSHER_CLUSTER!,
    })

    const channel = pusher.subscribe(`doc-${docId}`)

    channel.bind('updated', receive)
    // Messages are not kept: what came before the first or while there was no
    // connection is read after connecting, and on coming back to the tab
    channel.bind('pusher:subscription_succeeded', receive)
    const onVisibility = () => { if (document.visibilityState === 'visible') receive() }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      isGone = true
      if (timer) clearTimeout(timer)
      onSavedRef.current = () => {}
      document.removeEventListener('visibilitychange', onVisibility)
      channel.unbind_all()
      pusher.unsubscribe(`doc-${docId}`)
      pusher.disconnect()
    }
  }, [docId, isLoggedIn])

  // ─── Pusher: presence only (who else is currently viewing this doc) ──────
  // A separate, minimal presence-channel subscription — no document content
  // ever flows through this, just membership. Only meaningful for shared
  // docs; private docs have no "who else is here" concept.
  useEffect(() => {
    const isSharedDoc = !!(doc as any)?.workspace_id
    if (!docId || !isLoggedIn || !isSharedDoc) {
      setPresenceMembers([])
      return
    }

    const pusher = new PusherJS(process.env.NEXT_PUBLIC_PUSHER_KEY!, {
      cluster: process.env.NEXT_PUBLIC_PUSHER_CLUSTER!,
      authEndpoint: '/api/pusher-auth',
    })
    const channel = pusher.subscribe(`presence-doc-${docId}`) as PresenceChannel

    const sync = () => {
      const members: { id: string; name: string }[] = []
      channel.members.each((member: { id: string; info: { name?: string } }) => {
        if (member.id === channel.members.myID) return
        members.push({ id: member.id, name: member.info?.name || 'Anonymous' })
      })
      setPresenceMembers(members)
    }

    channel.bind('pusher:subscription_succeeded', sync)
    channel.bind('pusher:member_added', sync)
    channel.bind('pusher:member_removed', sync)

    return () => {
      channel.unbind_all()
      pusher.unsubscribe(`presence-doc-${docId}`)
      pusher.disconnect()
      setPresenceMembers([])
    }
  }, [docId, isLoggedIn, !!(doc as any)?.workspace_id])

  useEffect(() => { resizeTitle() }, [title])

  const handlePriorityChange = async (value: Priority) => {
    setPriority(value)
    setPriorityOpen(false)
    setHeaderPriorityOpen(false)
    await fetch(`/api/docs/${docId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ priority: value }),
    })
  }

  const handleToggleLabel = async (label: Label) => {
    const isOn = docLabels.some(l => l.id === label.id)
    if (isOn) {
      await fetch(`/api/docs/${docId}/labels`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ labelId: label.id }) })
      setDocLabels(prev => prev.filter(l => l.id !== label.id))
    } else {
      await fetch(`/api/docs/${docId}/labels`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ labelId: label.id }) })
      setDocLabels(prev => [...prev, label])
    }
  }

  const handleCreateLabel = async () => {
    if (!newLabelName.trim()) return
    const res = await fetch('/api/labels', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: newLabelName.trim(), color: newLabelColor }) })
    const created = await res.json()
    setAllLabels(prev => [...prev, created])
    await fetch(`/api/docs/${docId}/labels`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ labelId: created.id }) })
    setDocLabels(prev => [...prev, created])
    setNewLabelName('')
    setNewLabelColor('#888888')
    setCreatingLabel(false)
  }

  const handleEditLabel = async (label: Label) => {
    if (!editingLabelName.trim()) return
    const res = await fetch(`/api/labels/${label.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: editingLabelName.trim(), color: editingLabelColor }),
    })
    const updated = await res.json()
    setAllLabels(prev => prev.map(l => l.id === label.id ? updated : l))
    setDocLabels(prev => prev.map(l => l.id === label.id ? updated : l))
    setEditingLabelId(null)
  }

  const handleDeleteLabel = async (labelId: number) => {
    await fetch(`/api/labels/${labelId}`, { method: 'DELETE' })
    setAllLabels(prev => prev.filter(l => l.id !== labelId))
    setDocLabels(prev => prev.filter(l => l.id !== labelId))
    setEditingLabelId(null)
  }

  const handlePostComment = async () => {
    if (!commentBody.trim() || postingComment) return
    setPostingComment(true)
    const res = await fetch('/api/comments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ docId, body: commentBody.trim(), userName: currentUser?.name || currentUser?.email || 'Anonymous' }),
    })
    const created = await res.json()
    setComments(prev => [...prev, created])
    setCommentBody('')
    setPostingComment(false)
  }

  const handleDeleteComment = async (commentId: number) => {
    await fetch('/api/comments', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ commentId }) })
    setComments(prev => prev.filter(c => c.id !== commentId))
  }

  const handleSaveTask = async () => {
    if (!newTaskTitle.trim()) return
    if (editingTaskId) {
      const res = await fetch('/api/tasks', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingTaskId,
          title: newTaskTitle.trim(),
          due_date: newTaskDueDate || null,
          doc_id: docId,
          doc_title: title || 'Untitled',
          priority: newTaskPriority,
        }),
      })
      const updated = await res.json()
      setTasks(prev => prev.map(t => (t.id === editingTaskId ? updated : t)))
      setEditingTaskId(null)
    } else {
      const res = await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: newTaskTitle.trim(),
          due_date: newTaskDueDate || null,
          doc_id: docId,
          doc_title: title || 'Untitled',
          priority: newTaskPriority,
        }),
      })
      const newTask = await res.json()
      setTasks(prev => [newTask, ...prev])
      setAddingTask(false)
    }
    setNewTaskTitle('')
    setNewTaskDueDate('')
    setNewTaskPriority('medium')
    setTaskPriorityOpen(false)
  }

  const openEditTask = (task: Task) => {
    setEditingTaskId(task.id)
    setNewTaskTitle(task.title)
    setNewTaskDueDate(task.due_date ? task.due_date.slice(0, 10) : '')
    setNewTaskPriority(task.priority || 'medium')
    setAddingTask(false)
    setTaskPriorityOpen(false)
  }

  const handleToggleTask = async (task: Task) => {
    const updated = { ...task, completed: !task.completed }
    setTasks(prev => prev.map(t => t.id === task.id ? updated : t))
    await fetch('/api/tasks', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: task.id, completed: updated.completed }),
    })
  }

  const handleDeleteTask = async (taskId: number) => {
    setTasks(prev => prev.filter(t => t.id !== taskId))
    await fetch('/api/tasks', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: taskId }),
    })
  }

  const handleNewDoc = async () => {
    const res = await fetch('/api/docs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Untitled', content: '', color: 'yellow', type: 'doc' }) })
    const newDoc = await res.json()
    router.push(`/docs/${newDoc.uuid}`)
  }

  const handleToggleFavorite = async () => {
    const newValue = !isFavorite
    const res = await fetch(`/api/docs/${docId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_starred: newValue }),
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      alert(err.error || 'Failed to update favorite.')
      return
    }
    setIsFavorite(newValue)
  }

  const handleMoved = async () => {
    const data = await fetch(`/api/docs/${docId}`).then(res => res.json()).catch(() => null)
    if (!data || data.error) return
    if (data.folder_id && data.folder_name) {
      setFolder({ id: data.folder_id, name: data.folder_name, path: data.folder_path ?? [] })
    } else {
      setFolder(null)
    }
    window.dispatchEvent(new Event('sb-refresh'))
  }

  const handleDelete = async () => {
    const res = await fetch(`/api/docs/${docId}`, { method: 'DELETE' })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      console.error('Delete failed:', err)
      alert('Delete failed: ' + (err.error || res.status))
      return
    }
    closeTab(docId)
    try { sessionStorage.removeItem('sb_docs') } catch {}
    window.dispatchEvent(new CustomEvent('sb-refresh', { detail: { uuid: docId } }))
    router.push('/')
  }

  const handleImageUpload = useCallback(async (file: File): Promise<string | null> => {
    if (file.size > 5 * 1024 * 1024) { alert('Image too large. Maximum 5MB.'); return null }
    const allowed = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']
    if (!allowed.includes(file.type)) { alert('Only JPEG, PNG, GIF and WebP allowed.'); return null }
    const formData = new FormData()
    formData.append('file', file)
    const res = await fetch('/api/upload', { method: 'POST', body: formData })
    const data = await res.json()
    if (data.url) return data.url
    alert(data.error || 'Upload failed')
    return null
  }, [])
  const wordCount = getWordCount(content)
  const charCount = getCharCount(content)
  const activePriority = PRIORITIES.find(p => p.value === priority) ?? PRIORITIES[0]

  const activityEntries: ActivityEntry[] = []
  if (doc) {
    const createdAt = doc.created_at
    const editedAt = lastSaved ?? doc.updated_at
    const isEdited = editedAt && createdAt && Math.abs(new Date(editedAt).getTime() - new Date(createdAt).getTime()) > 5000
    if (isEdited) activityEntries.push({ type: 'edited', timestamp: editedAt!, label: 'Last edited' })
    if (createdAt) activityEntries.push({ type: 'created', timestamp: createdAt, label: 'Created' })
  }

  if (!authChecked || !doc) return (
    <div className="flex-1 flex flex-col h-full min-w-0 overflow-hidden">
      {/* Topbar skeleton */}
      <div
        className="fixed top-0 right-0 z-20 flex items-center px-4 gap-3"
        style={{
          left: 'var(--sidebar-width, 240px)',
          height: '44px',
          borderBottom: '1px solid var(--border-subtle)',
          backgroundColor: 'var(--panel)',
        }}
      >
        <div className="h-3 w-32 rounded-md animate-pulse" style={{ backgroundColor: 'var(--surface-2)' }} />
        <div className="h-3 w-16 rounded-md animate-pulse" style={{ backgroundColor: 'var(--surface-2)' }} />
        <div className="ml-auto flex gap-2">
          <div className="h-6 w-6 rounded-md animate-pulse" style={{ backgroundColor: 'var(--surface-2)' }} />
          <div className="h-6 w-6 rounded-md animate-pulse" style={{ backgroundColor: 'var(--surface-2)' }} />
          <div className="h-6 w-6 rounded-md animate-pulse" style={{ backgroundColor: 'var(--surface-2)' }} />
        </div>
      </div>

      {/* Content skeleton */}
      <main className="flex-1 overflow-y-auto flex flex-col items-center" style={{ paddingTop: '80px' }}>
        <div className="mx-auto w-full px-16 pt-16 pb-32 max-w-[800px]">
          <div className="h-10 w-2/3 rounded-lg mb-6 animate-pulse" style={{ backgroundColor: 'var(--surface-2)' }} />
          <div className="flex gap-2 mb-10">
            <div className="h-5 w-24 rounded-md animate-pulse" style={{ backgroundColor: 'var(--surface-2)' }} />
            <div className="h-5 w-20 rounded-md animate-pulse" style={{ backgroundColor: 'var(--surface-2)' }} />
            <div className="h-5 w-16 rounded-md animate-pulse" style={{ backgroundColor: 'var(--surface-2)' }} />
          </div>
          <div className="flex flex-col gap-3">
            <div className="h-4 w-full rounded animate-pulse" style={{ backgroundColor: 'var(--surface-2)' }} />
            <div className="h-4 w-5/6 rounded animate-pulse" style={{ backgroundColor: 'var(--surface-2)' }} />
            <div className="h-4 w-full rounded animate-pulse" style={{ backgroundColor: 'var(--surface-2)' }} />
            <div className="h-4 w-4/6 rounded animate-pulse" style={{ backgroundColor: 'var(--surface-2)' }} />
            <div className="h-4 w-full rounded animate-pulse" style={{ backgroundColor: 'var(--surface-2)' }} />
            <div className="h-4 w-3/4 rounded animate-pulse" style={{ backgroundColor: 'var(--surface-2)' }} />
          </div>
        </div>
      </main>
    </div>
  )

  return (
      <>
        <input
          ref={imageInputRef}
          type="file"
          accept="image/jpeg,image/png,image/gif,image/webp"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0]
            if (file) {
              const url = await handleImageUpload(file)
              if (url && insertImageRef.current) {
                insertImageRef.current(url)
              }
            }
            e.target.value = ""
          }}
        />

        <div
          className="flex-1 flex flex-col h-full transition-all duration-300 ease-in-out min-w-0 overflow-hidden"
          style={{ marginRight: detailOpen ? '280px' : '0' }}
        >
          <DocTopbar
            docTitle={title}
            folder={folder}
            saveStatus={saveStatus}
            content={content}
            onDelete={isLoggedIn ? handleDelete : undefined}
            onMoved={handleMoved}
            docId={docId}
            isPublic={isPublic}
            wideMode={wideMode}
            onToggleWide={toggleWideMode}
            isFavorite={isFavorite}
            onToggleFavorite={isLoggedIn ? handleToggleFavorite : undefined}
            detailOpen={detailOpen}
            onToggleDetail={() => setDetailOpen(v => !v)}
            currentUserName={currentUser?.name || currentUser?.email || undefined}
            splitViewActive={splitViewActive}
            onToggleSplitView={handleToggleSplitView}
            presenceMembers={presenceMembers}
            onRestore={(newTitle, newContent) => {
              // The server has the restored version already. Something typed just
              // before may still arrive after it: then it is saved once more.
              const saver = autosave.current
              const isOnServer = saver?.quietIn != null
              const shown = showInEditor(newContent) ?? newContent
              if (isOnServer) saver?.loaded({ title: newTitle, content: newContent })
              else saver?.edited({ title: newTitle, content: newContent })
              saver?.tidied(shown)
              setTitle(newTitle)
              setContent(shown)
              updateTabTitle(docId, newTitle || 'Untitled')
            }}
          />

          <main className="flex-1 overflow-y-auto flex flex-col items-center" style={{ paddingTop: '80px' }}>
            <div className={`mx-auto w-full px-16 pt-16 pb-32 transition-all duration-200 ${wideMode ? 'max-w-[1200px]' : 'max-w-[800px]'}`}>
              <textarea
                ref={titleRef}
                value={title}
                onChange={(e) => { if (!isLoggedIn) return; setTitle(e.target.value); autosave.current?.edited({ title: e.target.value }); resizeTitle(); updateTabTitle(docId, e.target.value || 'Untitled') }}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); editorFocusRef.current?.() } }}
                placeholder="Untitled"
                rows={1}
                readOnly={!isLoggedIn}
                className="mb-5 block w-full resize-none overflow-hidden bg-transparent text-[2.375rem] font-bold leading-[1.2] tracking-tight text-foreground placeholder:text-muted-foreground/40 focus:outline-none"
              />

              <div className="mb-8 flex items-center gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--hover)] border border-[var(--border-subtle)] text-xs text-[var(--doc-chip-text)]">
                  <CalendarDays size={12} className="text-[var(--doc-chip-icon)]" />
                  <span>{formatDate(doc.created_at)}</span>
                </div>
                <span className="text-[var(--doc-sep)] select-none">·</span>
                {currentUser ? (
                  <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--hover)] border border-[var(--border-subtle)] text-xs text-[var(--doc-chip-text)]">
                    <span>{currentUser.name || currentUser.email}</span>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--hover)] border border-[var(--border-subtle)] text-xs text-[var(--doc-chip-dim)]">
                    <span>Unknown</span>
                  </div>
                )}
                <span className="text-[var(--doc-sep)] select-none">·</span>
                {isLoggedIn && (
                  <div className="relative" ref={headerPriorityRef}>
                    <button
                      onClick={() => setHeaderPriorityOpen((v) => !v)}
                      className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--hover)] border border-[var(--border-subtle)] text-xs text-[var(--doc-chip-text)] hover:bg-[var(--surface-2)] hover:text-[var(--doc-chip-text-hover)] transition-colors"
                    >
                      <span className={activePriority.color}>{activePriority.icon}</span>
                      <span>{activePriority.label}</span>
                    </button>
                    {headerPriorityOpen && (
                      <div className="absolute top-full mt-1.5 left-0 z-50 w-44 rounded-lg border border-[var(--border-subtle)] bg-[var(--menu-bg-2)] shadow-xl py-1">
                        {PRIORITIES.map((p) => (
                          <button key={String(p.value)} onClick={() => handlePriorityChange(p.value)}
                            className={`w-full flex items-center gap-2.5 px-3 py-1.5 text-xs transition-colors`}
                            style={{ color: priority === p.value ? 'var(--text-1)' : 'var(--text-2)' }}>
                            <span className={p.color}>{p.icon}</span>
                            <span>{p.label}</span>
                            {priority === p.value && <span className="ml-auto text-[var(--doc-chip-dim)]">✓</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {docLabels.length > 0 && (
                  <>
                    <span className="text-[var(--doc-sep)] select-none">·</span>
                    {docLabels.map(label => (
                      <div key={label.id} className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--hover)] border border-[var(--border-subtle)] text-xs text-[var(--doc-chip-text)]">
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: label.color }} />
                        <span>{label.name}</span>
                      </div>
                    ))}
                  </>
                )}
              </div>

              {doc !== null && (
                <Editor
                  content={content}
                  editable={isLoggedIn}
                  onChange={(newContent, byUser) => {
                    if (!isLoggedIn || isShowingRef.current) return
                    setContent(newContent)
                    if (byUser) autosave.current?.edited({ content: newContent })
                    else autosave.current?.tidied(newContent)
                  }}
                  onReady={(focusFn) => { editorFocusRef.current = focusFn }}
                  onImageUpload={handleImageUpload}
                  onInsertImageReady={(fn) => { insertImageRef.current = fn }}
                  onRemoteUpdate={(fn) => { remoteUpdateRef.current = fn }}
                />
              )}

              {wordCount > 0 && (
                <div className="mt-16 flex items-center gap-2 text-[11px] text-[var(--doc-hint)] select-none">
                  <span>{wordCount.toLocaleString()} {wordCount === 1 ? 'word' : 'words'}</span>
                  <span>·</span>
                  <span>{charCount.toLocaleString()} {charCount === 1 ? 'character' : 'characters'}</span>
                </div>
              )}
            </div>
          </main>
        </div>

        <div
          className={`fixed top-0 right-0 h-full w-[280px] flex flex-col z-30 transition-transform duration-300 ease-in-out ${detailOpen ? 'translate-x-0' : 'translate-x-full'}`}
          style={{ backgroundColor: 'var(--panel)', borderLeft: '1px solid var(--border-subtle)' }}
        >
          <div
            className="flex-1 overflow-y-auto flex flex-col gap-1"
            style={{ padding: '56px 16px 20px', color: 'var(--text-1)' }}
          >
            {isLoggedIn && (
              <>
                <div className="flex items-center justify-between mb-3">
                  <p className="text-[10px] font-medium uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>
                    Tasks {tasks.length > 0 && `· ${tasks.length}`}
                  </p>
                  <button
                    onClick={() => { setEditingTaskId(null); setAddingTask(true); setTimeout(() => newTaskInputRef.current?.focus(), 50) }}
                    className="flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] transition-colors"
                    style={{ color: 'var(--text-3)' }}
                    onMouseEnter={e => { e.currentTarget.style.backgroundColor = 'var(--surface-2)'; e.currentTarget.style.color = 'var(--text-2)' }}
                    onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; e.currentTarget.style.color = 'var(--text-3)' }}
                  >
                    <Plus size={11} />
                    Add
                  </button>
                </div>

                {addingTask && (
                  <div
                    className="rounded-lg p-2.5 mb-3 flex flex-col gap-2"
                    style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--border-subtle)' }}
                  >
                    <input
                      ref={newTaskInputRef}
                      value={newTaskTitle}
                      onChange={e => setNewTaskTitle(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') handleSaveTask()
                        if (e.key === 'Escape') { setAddingTask(false); setNewTaskTitle(''); setNewTaskDueDate(''); setNewTaskPriority('medium'); setTaskPriorityOpen(false) }
                      }}
                      placeholder="Task title..."
                      className="w-full bg-transparent text-[12px] focus:outline-none"
                      style={{ color: 'var(--text-1)' }}
                    />
                    <div className="flex gap-2">
                      <input
                        type="date"
                        value={newTaskDueDate}
                        onChange={e => setNewTaskDueDate(e.target.value)}
                        className="flex-1 min-w-0 rounded-md px-2 py-1 text-[11px] focus:outline-none"
                        style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border-subtle)', color: 'var(--text-2)', colorScheme: 'var(--color-scheme)' }}
                      />
                      <div className="relative flex-1 min-w-0" ref={taskPriorityRef}>
                        <button
                          type="button"
                          onClick={() => setTaskPriorityOpen(v => !v)}
                          className="w-full flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] transition-colors"
                          style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border-subtle)', color: 'var(--text-2)' }}
                        >
                          <span style={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: TASK_PRIORITY_COLORS[newTaskPriority], flexShrink: 0 }} />
                          <span style={{ textTransform: 'capitalize' }}>{newTaskPriority}</span>
                        </button>
                        {taskPriorityOpen && (
                          <div className="absolute top-full left-0 right-0 mt-1 z-20 rounded-md py-1" style={{ backgroundColor: 'var(--menu-bg)', border: '1px solid var(--border-subtle)', boxShadow: '0 8px 24px rgba(0,0,0,0.4)' }}>
                            {['low', 'medium', 'high'].map(p => (
                              <button
                                key={p}
                                type="button"
                                onClick={() => { setNewTaskPriority(p); setTaskPriorityOpen(false) }}
                                className="w-full flex items-center gap-2 px-2.5 py-1.5 text-[11px] transition-colors"
                                style={{ color: 'var(--text-2)' }}
                                onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--border-subtle)')}
                                onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                              >
                                <span style={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: TASK_PRIORITY_COLORS[p], flexShrink: 0 }} />
                                <span style={{ textTransform: 'capitalize' }}>{p}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex gap-2 justify-end">
                      <button
                        onClick={() => { setAddingTask(false); setNewTaskTitle(''); setNewTaskDueDate(''); setNewTaskPriority('medium'); setTaskPriorityOpen(false) }}
                        className="px-2 py-1 rounded-md text-[11px] transition-colors"
                        style={{ color: 'var(--text-3)' }}
                        onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-2)')}
                        onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-3)')}
                      >
                        Cancel
                      </button>
                      <button
                        onClick={handleSaveTask}
                        disabled={!newTaskTitle.trim()}
                        className="px-2 py-1 rounded-md text-[11px] font-medium transition-colors disabled:opacity-30"
                        style={{ backgroundColor: 'var(--surface)', color: 'var(--text-2)' }}
                        onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-1)')}
                        onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-2)')}
                      >
                        Add task
                      </button>
                    </div>
                  </div>
                )}

                {tasks.length === 0 && !addingTask && (
                  <p className="text-[11px] mb-3" style={{ color: 'var(--text-3)' }}>No tasks yet.</p>
                )}

                <div className="flex flex-col gap-0.5 mb-3">
                  {tasks.map(task => (
                    editingTaskId === task.id ? (
                    <div key={task.id} className="rounded-lg p-2.5 mb-0.5 flex flex-col gap-2" style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--border-subtle)' }}>
                      <input
                        value={newTaskTitle}
                        onChange={e => setNewTaskTitle(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') handleSaveTask()
                          if (e.key === 'Escape') { setEditingTaskId(null); setNewTaskTitle(''); setNewTaskDueDate(''); setNewTaskPriority('medium'); setTaskPriorityOpen(false) }
                        }}
                        placeholder="Task title..."
                        className="w-full bg-transparent text-[12px] focus:outline-none"
                        style={{ color: 'var(--text-1)' }}
                      />
                      <div className="flex gap-2">
                        <input
                          type="date"
                          value={newTaskDueDate}
                          onChange={e => setNewTaskDueDate(e.target.value)}
                          className="flex-1 min-w-0 rounded-md px-2 py-1 text-[11px] focus:outline-none"
                          style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border-subtle)', color: 'var(--text-2)', colorScheme: 'var(--color-scheme)' }}
                        />
                        <div className="relative flex-1 min-w-0" ref={taskPriorityRef}>
                          <button
                            type="button"
                            onClick={() => setTaskPriorityOpen(v => !v)}
                            className="w-full flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] transition-colors"
                            style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border-subtle)', color: 'var(--text-2)' }}
                          >
                            <span style={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: TASK_PRIORITY_COLORS[newTaskPriority], flexShrink: 0 }} />
                            <span style={{ textTransform: 'capitalize' }}>{newTaskPriority}</span>
                          </button>
                          {taskPriorityOpen && (
                            <div className="absolute top-full left-0 right-0 mt-1 z-20 rounded-md py-1" style={{ backgroundColor: 'var(--menu-bg)', border: '1px solid var(--border-subtle)', boxShadow: '0 8px 24px rgba(0,0,0,0.4)' }}>
                              {['low', 'medium', 'high'].map(p => (
                                <button
                                  key={p}
                                  type="button"
                                  onClick={() => { setNewTaskPriority(p); setTaskPriorityOpen(false) }}
                                  className="w-full flex items-center gap-2 px-2.5 py-1.5 text-[11px] transition-colors"
                                  style={{ color: 'var(--text-2)' }}
                                  onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--border-subtle)')}
                                  onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                                >
                                  <span style={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: TASK_PRIORITY_COLORS[p], flexShrink: 0 }} />
                                  <span style={{ textTransform: 'capitalize' }}>{p}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="flex gap-2 justify-end">
                        <button
                          onClick={() => { setEditingTaskId(null); setNewTaskTitle(''); setNewTaskDueDate(''); setNewTaskPriority('medium'); setTaskPriorityOpen(false) }}
                          className="px-2 py-1 rounded-md text-[11px] transition-colors"
                          style={{ color: 'var(--text-3)' }}
                          onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-2)')}
                          onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-3)')}
                        >
                          Cancel
                        </button>
                        <button
                          onClick={handleSaveTask}
                          disabled={!newTaskTitle.trim()}
                          className="px-2 py-1 rounded-md text-[11px] font-medium transition-colors disabled:opacity-30"
                          style={{ backgroundColor: 'var(--surface)', color: 'var(--text-2)' }}
                          onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-1)')}
                          onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-2)')}
                        >
                          Save
                        </button>
                      </div>
                    </div>
                    ) : (
                    <div
                      key={task.id}
                      className="flex items-start gap-2 py-1.5 px-1 rounded-md"
                      style={{ backgroundColor: hoveredTaskId === task.id ? 'var(--surface-2)' : 'transparent' }}
                      onMouseEnter={() => setHoveredTaskId(task.id)}
                      onMouseLeave={() => setHoveredTaskId(null)}
                    >
                      <button
                        onClick={() => handleToggleTask(task)}
                        className="mt-[1px] shrink-0"
                        style={{ color: 'var(--text-2)' }}
                      >
                        {task.completed ? <CheckCircle2 size={13} /> : <Circle size={13} />}
                      </button>
                      <div className="flex-1 min-w-0">
                        <span
                          style={{
                            display: 'block',
                            fontSize: '12px',
                            lineHeight: '1.4',
                            color: 'var(--text-1)',
                            textDecoration: task.completed ? 'line-through' : 'none',
                            opacity: task.completed ? 0.5 : 1,
                          }}
                        >
                          {task.title}
                        </span>
                        {(task.due_date || task.priority) && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '2px', flexWrap: 'wrap' }}>
                            {task.due_date && (
                              <span style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '10px', color: 'var(--text-3)' }}>
                                <CalendarDays size={9} />
                                {new Date(task.due_date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}
                              </span>
                            )}
                            {task.priority && (
                              <span style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '10px', color: 'var(--text-3)' }}>
                                <span style={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: TASK_PRIORITY_COLORS[task.priority] ?? 'var(--text-3)', flexShrink: 0 }} />
                                <span style={{ textTransform: 'capitalize' }}>{task.priority}</span>
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="relative shrink-0 mt-[1px]" ref={openTaskMenuId === task.id ? taskMenuRef : null}>
                        <button
                          onClick={() => setOpenTaskMenuId(openTaskMenuId === task.id ? null : task.id)}
                          style={{ color: hoveredTaskId === task.id || openTaskMenuId === task.id ? 'var(--text-3)' : 'transparent' }}
                          onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-1)')}
                          onMouseLeave={e => (e.currentTarget.style.color = hoveredTaskId === task.id || openTaskMenuId === task.id ? 'var(--text-3)' : 'transparent')}
                        >
                          <MoreVertical size={13} />
                        </button>
                        {openTaskMenuId === task.id && (
                          <div className="absolute right-0 top-5 w-32 rounded-lg shadow-xl z-30 overflow-hidden py-1" style={{ backgroundColor: 'var(--menu-bg)', border: '1px solid var(--border-subtle)' }}>
                            <button
                              onClick={() => { openEditTask(task); setOpenTaskMenuId(null) }}
                              className="w-full flex items-center gap-2 px-2.5 py-1.5 text-[11px] transition-colors"
                              style={{ color: 'var(--text-2)' }}
                              onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--border-subtle)')}
                              onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                            >
                              <Pencil size={11} style={{ color: 'var(--text-3)' }} /> Edit
                            </button>
                            <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                            <button
                              onClick={() => { handleDeleteTask(task.id); setOpenTaskMenuId(null) }}
                              className="w-full flex items-center gap-2 px-2.5 py-1.5 text-[11px] text-[var(--danger-text)] hover:text-[var(--danger-text-hover)] transition-colors"
                              onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--border-subtle)')}
                              onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                            >
                              <Trash2 size={11} /> Delete
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                    )
                  ))}
                </div>
                <div className="border-t mb-1" style={{ borderColor: 'var(--border-subtle)' }} />
              </>
            )}

            <p className="text-[10px] font-medium uppercase tracking-wider mb-2 mt-3" style={{ color: 'var(--text-3)' }}>Document</p>

            <DetailRow label="Created" icon={<CalendarDays size={12} />}>
              <span style={{ color: 'var(--text-1)' }}>{formatDate(doc.created_at)}</span>
            </DetailRow>
            <DetailRow label="Author" icon={<User size={12} />}>
              {currentUser ? (
                <div className="flex items-center gap-1.5">
                  <div className="w-4 h-4 rounded-full flex items-center justify-center text-[8px] font-medium" style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--border-subtle)', color: 'var(--text-2)' }}>
                    {getInitials(currentUser.name, currentUser.email)}
                  </div>
                  <span className="truncate" style={{ color: 'var(--text-1)' }}>{currentUser.name || currentUser.email}</span>
                </div>
              ) : (
                <span style={{ color: 'var(--text-3)' }}>Unknown</span>
              )}
            </DetailRow>
            <DetailRow label="Words" icon={<FileText size={12} />}>
              <span style={{ color: 'var(--text-1)' }}>{wordCount.toLocaleString()}</span>
            </DetailRow>
            <DetailRow label="Characters" icon={<Clock size={12} />}>
              <span style={{ color: 'var(--text-1)' }}>{charCount.toLocaleString()}</span>
            </DetailRow>

            <div className="my-3 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
            <p className="text-[10px] font-medium uppercase tracking-wider mb-2" style={{ color: 'var(--text-3)' }}>Properties</p>

            <div className="flex items-center justify-between py-1.5">
              <span className="text-xs flex items-center gap-2" style={{ color: 'var(--text-2)' }}>Priority</span>
              {isLoggedIn ? (
                <div className="relative" ref={priorityRef}>
                  <button
                    onClick={() => setPriorityOpen((v) => !v)}
                    className="flex items-center gap-1.5 px-2 py-1 rounded-md text-xs transition-colors"
                    style={{ color: 'var(--text-2)' }}
                    onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--surface-2)')}
                    onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                  >
                    <span className={activePriority.color}>{activePriority.icon}</span>
                    <span>{activePriority.label}</span>
                  </button>
                  {priorityOpen && (
                    <div className="absolute bottom-full right-0 mb-1 z-50 w-44 rounded-lg shadow-xl py-1" style={{ backgroundColor: 'var(--menu-bg-2)', border: '1px solid var(--border-subtle)' }}>
                      {PRIORITIES.map((p) => (
                        <button key={String(p.value)} onClick={() => handlePriorityChange(p.value)}
                          className="w-full flex items-center gap-2.5 px-3 py-1.5 text-xs transition-colors"
                          style={{ color: priority === p.value ? 'var(--text-1)' : 'var(--text-3)' }}
                          onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--border-subtle)')}
                          onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                        >
                          <span className={p.color}>{p.icon}</span>
                          <span>{p.label}</span>
                          {priority === p.value && <span className="ml-auto">✓</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <span className={`text-xs px-2 py-1 ${activePriority.color}`}>{activePriority.label}</span>
              )}
            </div>

            <div className="flex items-center justify-between py-1.5">
              <span className="text-xs" style={{ color: 'var(--text-2)' }}>Visibility</span>
              <span className="text-xs px-2 py-1" style={{ color: 'var(--text-2)' }}>{isPublic ? 'Public' : 'Private'}</span>
            </div>

            {isLoggedIn && (
              <>
                <div className="my-3 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                <p className="text-[10px] font-medium uppercase tracking-wider mb-2" style={{ color: 'var(--text-3)' }}>Labels</p>

                <div className="flex flex-col gap-0.5 mb-2">
                  {allLabels.map(label => {
                    const isOn = docLabels.some(l => l.id === label.id)
                    const isEditing = editingLabelId === label.id
                    return (
                      <div key={label.id}>
                        {isEditing ? (
                          <div
                            className="rounded-lg p-2 flex flex-col gap-2 mb-1"
                            style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--border-subtle)' }}
                          >
                            <input
                              autoFocus
                              value={editingLabelName}
                              onChange={e => setEditingLabelName(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') handleEditLabel(label)
                                if (e.key === 'Escape') setEditingLabelId(null)
                              }}
                              className="w-full bg-transparent text-[12px] focus:outline-none"
                              style={{ color: 'var(--text-1)' }}
                            />
                            <div className="flex flex-wrap gap-1">
                              {LABEL_COLORS.map(c => (
                                <button
                                  key={c}
                                  onClick={() => setEditingLabelColor(c)}
                                  className={`w-4 h-4 rounded-full transition-transform hover:scale-110 ${editingLabelColor === c ? 'ring-2 ring-offset-1' : ''}`}
                                  style={{ backgroundColor: c }}
                                />
                              ))}
                            </div>
                            <div className="flex items-center justify-between">
                              <button
                                onClick={() => setConfirmDeleteLabelId(label.id)}
                                className="text-[11px] transition-colors"
                                style={{ color: 'var(--doc-label-delete)' }}
                                onMouseEnter={e => (e.currentTarget.style.color = 'var(--danger)')}
                                onMouseLeave={e => (e.currentTarget.style.color = 'var(--doc-label-delete)')}
                              >
                                Delete label
                              </button>
                              <div className="flex gap-2">
                                <button
                                  onClick={() => setEditingLabelId(null)}
                                  className="px-2 py-1 rounded-md text-[11px] transition-colors"
                                  style={{ color: 'var(--text-3)' }}
                                  onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-2)')}
                                  onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-3)')}
                                >
                                  Cancel
                                </button>
                                <button
                                  onClick={() => handleEditLabel(label)}
                                  className="px-2 py-1 rounded-md text-[11px] font-medium transition-colors"
                                  style={{ backgroundColor: 'var(--surface)', color: 'var(--text-2)' }}
                                  onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-1)')}
                                  onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-2)')}
                                >
                                  Save
                                </button>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div
                            className="group flex items-center gap-2 py-1 px-1 rounded-md"
                            style={{ backgroundColor: 'transparent' }}
                            onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--surface-2)')}
                            onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                          >
                            <button
                              onClick={() => handleToggleLabel(label)}
                              className="flex items-center gap-1.5 flex-1 min-w-0"
                            >
                              <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: label.color }} />
                              <span className="text-[12px] truncate" style={{ color: isOn ? 'var(--text-1)' : 'var(--text-2)' }}>{label.name}</span>
                              {isOn && <Check size={10} className="shrink-0 ml-auto" style={{ color: 'var(--text-2)' }} />}
                            </button>
                            <button
                              onClick={() => {
                                setEditingLabelId(label.id)
                                setEditingLabelName(label.name)
                                setEditingLabelColor(label.color)
                              }}
                              className="opacity-0 group-hover:opacity-100 transition-opacity shrink-0 p-0.5 rounded"
                              style={{ color: 'var(--text-3)' }}
                              onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-1)')}
                              onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-3)')}
                            >
                              <Pencil size={10} />
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>

                {allLabels.length === 0 && (
                  <p className="text-[11px] mb-2" style={{ color: 'var(--text-3)' }}>No labels yet.</p>
                )}

                <div className="relative" ref={labelPickerRef}>
                  <button
                    onClick={() => { setLabelPickerOpen(v => !v); setCreatingLabel(false) }}
                    className="flex items-center gap-1.5 px-2 py-1 rounded-md text-xs transition-colors"
                    style={{ color: 'var(--text-3)' }}
                    onMouseEnter={e => { e.currentTarget.style.backgroundColor = 'var(--surface-2)'; e.currentTarget.style.color = 'var(--text-2)' }}
                    onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; e.currentTarget.style.color = 'var(--text-3)' }}
                  >
                    <Plus size={11} />
                    <span>Create label</span>
                  </button>
                  {labelPickerOpen && (
                    <div className="absolute bottom-full right-0 mb-1 z-50 w-52 rounded-lg shadow-xl py-1" style={{ backgroundColor: 'var(--menu-bg)', border: '1px solid var(--border-subtle)' }}>
                      <div className="px-3 py-2 flex flex-col gap-2">
                        <p className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>New label</p>
                        <input
                          autoFocus
                          value={newLabelName}
                          onChange={e => setNewLabelName(e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter') handleCreateLabel() }}
                          placeholder="Label name..."
                          className="w-full rounded-md px-2 py-1.5 text-xs focus:outline-none"
                          style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--border-subtle)', color: 'var(--text-1)' }}
                        />
                        <div className="flex flex-wrap gap-1.5">
                          {LABEL_COLORS.map(c => (
                            <button key={c} onClick={() => setNewLabelColor(c)}
                              className={`w-5 h-5 rounded-full transition-transform hover:scale-110 ${newLabelColor === c ? 'ring-2 ring-offset-1' : ''}`}
                              style={{ backgroundColor: c }}
                            />
                          ))}
                        </div>
                        <div className="flex gap-2 mt-1">
                          <button onClick={handleCreateLabel}
                            className="flex-1 px-2 py-1.5 rounded-md text-xs transition-colors"
                            style={{ backgroundColor: 'var(--surface-2)', color: 'var(--text-2)' }}
                            onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-1)')}
                            onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-2)')}
                          >Create</button>
                          <button onClick={() => { setLabelPickerOpen(false); setNewLabelName('') }}
                            className="px-2 py-1.5 rounded-md text-xs transition-colors"
                            style={{ color: 'var(--text-3)' }}
                            onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-2)')}
                            onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-3)')}
                          >Cancel</button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            {isLoggedIn && activityEntries.length > 0 && (
              <>
                <div className="my-3 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                <p className="text-[10px] font-medium uppercase tracking-wider mb-3" style={{ color: 'var(--text-3)' }}>Activity</p>
                <div className="flex flex-col gap-3">
                  {activityEntries.map((entry, i) => (
                    <div key={i} className="flex items-start gap-2.5">
                      <div className="flex flex-col items-center mt-0.5 shrink-0">
                        <div className={`w-1.5 h-1.5 rounded-full`} style={{ backgroundColor: entry.type === 'created' ? 'rgba(16,185,129,0.6)' : 'var(--surface-2)' }} />
                        {i < activityEntries.length - 1 && <div className="w-px h-5 mt-1" style={{ backgroundColor: 'var(--border-subtle)' }} />}
                      </div>
                      <div className="flex flex-col gap-0.5 min-w-0">
                        <div className="flex items-center gap-1.5">
                          {currentUser && (
                            <div className="w-3.5 h-3.5 rounded-full flex items-center justify-center text-[7px] font-medium shrink-0" style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--border-subtle)', color: 'var(--text-2)' }}>
                              {getInitials(currentUser.name, currentUser.email)}
                            </div>
                          )}
                          <span className="text-[11px]" style={{ color: 'var(--text-2)' }}>{currentUser?.name || currentUser?.email || 'You'}</span>
                          <span className="text-[11px]" style={{ color: 'var(--text-3)' }}>{entry.label.toLowerCase()}</span>
                        </div>
                        <span className="text-[10px] ml-5" style={{ color: 'var(--text-3)' }} title={formatDateTime(entry.timestamp)}>{timeAgo(entry.timestamp)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}

            {isLoggedIn && (
              <>
                <div className="my-3 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                <p className="text-[10px] font-medium uppercase tracking-wider mb-3" style={{ color: 'var(--text-3)' }}>
                  Comments {comments.length > 0 && `· ${comments.length}`}
                </p>
                <div className="flex flex-col gap-3 mb-3">
                  {comments.length === 0 && <p className="text-[11px]" style={{ color: 'var(--text-3)' }}>No comments yet.</p>}
                  {comments.map(comment => (
                    <div key={comment.id} className="flex items-start gap-2 group">
                      <div className="w-5 h-5 rounded-full flex items-center justify-center text-[8px] font-medium shrink-0 mt-0.5" style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--border-subtle)', color: 'var(--text-2)' }}>
                        {comment.user_name?.[0]?.toUpperCase() ?? '?'}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[11px] font-medium truncate" style={{ color: 'var(--text-1)' }}>{comment.user_name}</span>
                          <div className="flex items-center gap-1 shrink-0">
                            <span className="text-[10px]" style={{ color: 'var(--text-3)' }}>{timeAgo(comment.created_at)}</span>
                            {comment.user_id === String(currentUser?.id) && (
                              <button onClick={() => handleDeleteComment(comment.id)}
                                className="opacity-0 group-hover:opacity-100 transition-opacity hover:text-[var(--danger-text)] ml-1"
                                style={{ color: 'var(--text-3)' }}
                              >
                                <Trash2 size={10} />
                              </button>
                            )}
                          </div>
                        </div>
                        <p className="text-[12px] mt-0.5 leading-relaxed break-words" style={{ color: 'var(--text-2)', whiteSpace: 'pre-wrap' }}>{comment.body}</p>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex flex-col gap-2">
                  <textarea
                    ref={commentInputRef}
                    value={commentBody}
                    onChange={e => setCommentBody(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handlePostComment() } }}
                    placeholder="Add a comment..."
                    rows={2}
                    className="w-full rounded-lg px-3 py-2 text-[12px] focus:outline-none resize-none"
                    style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--border-subtle)', color: 'var(--text-1)' }}
                  />
                  <button onClick={handlePostComment} disabled={!commentBody.trim() || postingComment}
                    className="self-end flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-medium transition-colors disabled:opacity-30"
                    style={{ backgroundColor: 'var(--surface-2)', color: 'var(--text-2)' }}
                  >
                    <Send size={11} />
                    {postingComment ? 'Posting...' : 'Post'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Same pop-up as Trash's "Delete forever?". Portalled to body so the
            Details panel's transform doesn't trap the fixed overlay */}
        {confirmDeleteLabelId !== null && createPortal(
          <div className="fixed inset-0 flex items-center justify-center z-50" style={{ backgroundColor: "var(--overlay)", fontFamily: "'DM Sans', system-ui, sans-serif" }}>
            <div className="rounded-2xl p-6 w-80 shadow-2xl" style={{ backgroundColor: "var(--menu-bg)", border: "1px solid var(--border-subtle)" }}>
              <h2 className="font-semibold text-base mb-2" style={{ color: "var(--text-1)" }}>Delete label?</h2>
              <p className="text-sm mb-6" style={{ color: "var(--text-3)" }}>This label will be removed from all docs.</p>
              <div className="flex gap-2 justify-end">
                <button onClick={() => setConfirmDeleteLabelId(null)} className="px-4 py-2 text-sm" style={{ color: "var(--text-3)" }}>Cancel</button>
                <button onClick={() => { const id = confirmDeleteLabelId; setConfirmDeleteLabelId(null); handleDeleteLabel(id) }} className="px-4 py-2 text-sm rounded-lg bg-red-500/20 hover:bg-red-500/30 text-[var(--danger-text)]">Delete</button>
              </div>
            </div>
          </div>,
          document.body
        )}
      </>
  )
}

function DetailRow({ label, icon, children }: { label: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between py-1.5">
      <span className="text-xs flex items-center gap-2" style={{ color: 'var(--text-2)' }}>
        <span style={{ color: 'var(--text-3)' }}>{icon}</span>
        {label}
      </span>
      <div className="text-xs">{children}</div>
    </div>
  )
}
