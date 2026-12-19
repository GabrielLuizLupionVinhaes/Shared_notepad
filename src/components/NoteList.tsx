import { useMemo, type ReactNode } from 'react'
import {
  ArrowLeft,
  CheckSquare,
  FileText,
  Lock,
  Monitor,
  Pencil,
  Pin,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Users,
} from 'lucide-react'
import { useApp, useIsMobile, useNow, useStore } from '../state/hooks'
import { canCreateNote, canEditIn, isReadOnlyOffline, personName, type AppState } from '../state/store'
import { fold, isSharedNotebook, notebookDocId, sortNotes, type NoteEntry, type NotebookMeta } from '../lib/model'
import type { DrawingThumb } from '../lib/drawing'
import { relativeTime } from '../lib/time'
import { deviceWord, onlyHere } from '../lib/words'
import { Spinner } from './ui'

export function sharingText(app: AppState, nb: NotebookMeta): string {
  if (nb.local) return onlyHere(app.platform)
  if (nb.sharedWith === 'all') return 'Para todos'
  const others = (nb.sharedWith ?? []).filter((id) => id !== nb.createdBy)
  const ownerName = personName(app, nb.createdBy, '')
  if (others.length === 0) return ownerName === 'Você' || !ownerName ? 'Só você' : `Só ${ownerName}`
  // Os outros pelo nome; "você" por último e minúsculo, como se fala: "Ana e você".
  const meId = app.info?.me?.personId
  const ids = [nb.createdBy, ...others]
  const names = ids.filter((id) => !meId || id !== meId).map((id) => personName(app, id, '?'))
  if (meId && ids.includes(meId)) names.push('você')
  return `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`
}

export function SharingIcon({ nb, size = 13 }: { nb: NotebookMeta; size?: number }) {
  const app = useApp()
  if (nb.local) return <Monitor size={size} aria-label={onlyHere(app.platform)} />
  if (nb.sharedWith !== 'all' && (nb.sharedWith ?? []).filter((id) => id !== nb.createdBy).length === 0) {
    return <Lock size={size} aria-label="Particular" />
  }
  return <Users size={size} aria-label="Compartilhado" />
}

/** Coluna de notas do PC (no celular, as notas ficam na tela inicial). */
export function NoteList() {
  const app = useApp()

  if (app.query.trim()) return <SearchResults />
  if (app.view.kind === 'trash') return <TrashList />

  const view = app.view
  const nb = view.kind === 'notebook' ? (app.notebooks.find((n) => n.docId === view.id) ?? null) : null
  return <NotebookNotes nb={nb} />
}

/** Notas vivas de um bloco (ou de todos), em ordem, e o mapa para achar o bloco de cada nota. */
export function useListNotes(nb: NotebookMeta | null) {
  const app = useApp()
  const notes = useMemo(
    () =>
      sortNotes(
        app.notes.filter(
          (n) => n.trashedAt === null && (!nb || (n.notebookId === nb.id && n.local === nb.local)),
        ),
      ),
    [app.notes, nb],
  )
  const nbById = useMemo(() => new Map(app.notebooks.map((b) => [`${b.local ? 'l' : ''}${b.id}`, b])), [app.notebooks])
  return { notes, nbById }
}

/** Seções "Fixadas" e "Outras". Com `nbById`, cada cartão mostra o nome do bloco. */
export function NotesSections({ notes, nbById }: { notes: NoteEntry[]; nbById: Map<string, NotebookMeta> | null }) {
  const now = useNow()
  const pinned = notes.filter((n) => n.pinned)
  const others = notes.filter((n) => !n.pinned)
  const nbOf = (n: NoteEntry) => nbById?.get(`${n.local ? 'l' : ''}${n.notebookId}`) ?? null
  return (
    <>
      {pinned.length > 0 && others.length > 0 && <div className="list-section">Fixadas</div>}
      {pinned.map((n) => (
        <NoteCard key={n.docId} n={n} now={now} nb={nbOf(n)} />
      ))}
      {pinned.length > 0 && others.length > 0 && <div className="list-section">Outras</div>}
      {others.map((n) => (
        <NoteCard key={n.docId} n={n} now={now} nb={nbOf(n)} />
      ))}
    </>
  )
}

function NotebookNotes({ nb }: { nb: NotebookMeta | null }) {
  const app = useApp()
  const store = useStore()
  const { notes, nbById } = useListNotes(nb)
  const canCreate = canCreateNote(app)
  const readOnly = isReadOnlyOffline(app)

  // "+ Nova nota" abre a escolha entre nota e lista de tarefas, com o bloco já preenchido.
  const newNote = () => store.openDialog({ kind: 'newNote' })

  return (
    <section className="note-list">
      <header className="pane-header">
        <div className="pane-title">
          <h2>
            {nb && <span className={`nb-dot c-${nb.color}`} />}
            {nb ? nb.name : 'Todas as notas'}
          </h2>
          <p className="pane-sub">
            {nb ? (
              <>
                <SharingIcon nb={nb} /> {sharingText(app, nb)}
              </>
            ) : (
              `${notes.length} ${notes.length === 1 ? 'nota' : 'notas'} em ${app.notebooks.length} ${app.notebooks.length === 1 ? 'bloco' : 'blocos'}`
            )}
          </p>
        </div>
        <div className="pane-actions">
          {nb && (
            <button
              type="button"
              className="btn small"
              disabled={!canEditIn(app, nb)}
              onClick={() => store.openDialog({ kind: 'notebook', docId: nb.docId })}
            >
              <Pencil size={14} /> Editar bloco
            </button>
          )}
          {canCreate && (
            <button type="button" className="btn small primary" onClick={newNote}>
              <Plus size={15} /> Nova nota
            </button>
          )}
        </div>
      </header>

      <div className="list-scroll">
        {app.loadingNotebooks && notes.length === 0 ? (
          <div className="empty">
            <Spinner /> Carregando…
          </div>
        ) : notes.length === 0 ? (
          <EmptyList nb={nb} canEdit={canCreate} readOnly={readOnly} onCreate={newNote} />
        ) : (
          <NotesSections notes={notes} nbById={nb ? null : nbById} />
        )}
      </div>
    </section>
  )
}

export function EmptyList(props: { nb: NotebookMeta | null; canEdit: boolean; readOnly: boolean; onCreate?: () => void }) {
  const app = useApp()
  if (props.readOnly && app.status.lastSyncAt === null) {
    return (
      <div className="empty">
        <p>Este {deviceWord(app.platform)} ainda não recebeu as notas do computador.</p>
        <p className="muted">Deixe o app aberto com internet e o Nosso Bloco aberto no computador.</p>
      </div>
    )
  }
  return (
    <div className="empty">
      <FileText size={30} strokeWidth={1.5} />
      <p>{props.nb ? 'Nenhuma nota neste bloco ainda.' : 'Nenhuma nota ainda.'}</p>
      {props.canEdit && props.onCreate && (
        <button type="button" className="btn primary" onClick={props.onCreate}>
          <Plus size={16} /> Criar nota
        </button>
      )}
    </div>
  )
}

export function NoteCard(props: { n: NoteEntry; now: number; nb?: NotebookMeta | null; snippet?: ReactNode; trash?: ReactNode }) {
  const { n, now, nb } = props
  const app = useApp()
  const store = useStore()
  const selected = app.selected === n.docId
  const who = personName(app, n.updatedById, n.updatedBy)
  // Nota pessoal: no lugar de quem editou (sempre você), o cartão diz que só você vê.
  const personal = nb ? !isSharedNotebook(nb) : false
  return (
    <div className={`note-card color-${n.color} ${selected ? 'selected' : ''}`}>
      <button type="button" className="note-card-main" onClick={() => store.selectNote(n.docId)}>
        <div className="note-card-title">
          {n.pinned && <Pin size={13} className="pin" aria-label="Fixada" />}
          <span>{n.title.trim() || 'Sem título'}</span>
        </div>
        {n.kind === 'drawing' ? (
          <div className="note-card-thumb">
            <ThumbView thumb={n.thumb} />
          </div>
        ) : (
          <div className="note-card-preview">{props.snippet ?? (n.preview || <span className="muted">Nota vazia</span>)}</div>
        )}
        <div className="note-card-meta">
          {nb && (
            <span className="chip">
              <span className={`nb-dot small c-${nb.color}`} />
              {nb.name}
            </span>
          )}
          <span className="when">
            {personal && nb ? (
              <span className="only-me">
                {nb.local ? <Monitor size={11} aria-hidden="true" /> : <Lock size={11} aria-hidden="true" />}
                {nb.local ? onlyHere(app.platform) : 'Só você'}
              </span>
            ) : who ? (
              `${who}`
            ) : null}
            {(personal || who) && ' · '}
            {relativeTime(n.updatedAt, now)}
          </span>
          {n.tasksTotal > 0 && (
            <span className={`tasks ${n.tasksDone === n.tasksTotal ? 'done' : ''}`} title={`${n.tasksDone} de ${n.tasksTotal} tarefas feitas`}>
              <CheckSquare size={12} /> {n.tasksDone}/{n.tasksTotal}
            </span>
          )}
        </div>
      </button>
      {props.trash}
    </div>
  )
}

/** Miniatura do desenho: só caminhos já validados ao ler (readThumb), como elementos React. */
function ThumbView({ thumb }: { thumb: DrawingThumb | null }) {
  if (!thumb || thumb.s.length === 0) return <span className="muted">Desenho vazio</span>
  return (
    <svg className="note-thumb" viewBox={`0 0 ${thumb.w} ${thumb.h}`} aria-hidden="true" focusable="false">
      {thumb.s.map((t, i) => (
        <path key={i} d={t.d} className={`thumb-line ink-${t.c}`} strokeWidth={t.w} opacity={t.o} />
      ))}
    </svg>
  )
}

export function TrashList() {
  const app = useApp()
  const store = useStore()
  const mobile = useIsMobile()
  const now = useNow()
  const notes = useMemo(
    () => app.notes.filter((n) => n.trashedAt !== null).sort((a, b) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0)),
    [app.notes],
  )
  const nbOf = (n: NoteEntry) => app.notebooks.find((b) => b.docId === notebookDocId(n.notebookId, n.local))
  const anyEditable = notes.some((n) => canEditIn(app, nbOf(n)))
  return (
    <section className="note-list">
      <header className="pane-header">
        {mobile && (
          <button type="button" className="icon-btn" onClick={() => store.back()} aria-label="Voltar">
            <ArrowLeft size={20} />
          </button>
        )}
        <div className="pane-title">
          <h2>Lixeira</h2>
          <p className="pane-sub">As notas ficam aqui por 30 dias.</p>
        </div>
        <div className="pane-actions">
          {notes.length > 0 && (
            <button
              type="button"
              className="btn small danger-outline"
              disabled={!anyEditable}
              onClick={() =>
                store.confirm({
                  title: 'Esvaziar a lixeira?',
                  body: `${notes.length} ${notes.length === 1 ? 'nota será apagada' : 'notas serão apagadas'} de vez, em todos os aparelhos que têm acesso. Não dá para desfazer.`,
                  confirmLabel: 'Esvaziar',
                  danger: true,
                  onConfirm: () => store.emptyTrash(),
                })
              }
            >
              Esvaziar
            </button>
          )}
        </div>
      </header>
      <div className="list-scroll">
        {notes.length === 0 ? (
          <div className="empty">
            <Trash2 size={30} strokeWidth={1.5} />
            <p>A lixeira está vazia.</p>
          </div>
        ) : (
          notes.map((n) => {
            const nb = nbOf(n)
            const editable = canEditIn(app, nb)
            return (
              <NoteCard
                key={n.docId}
                n={n}
                now={now}
                nb={nb}
                trash={
                  <div className="trash-actions">
                    <button type="button" className="btn small" disabled={!editable} onClick={() => store.restoreNote(n.docId)}>
                      <RotateCcw size={14} /> Restaurar
                    </button>
                    <button
                      type="button"
                      className="btn small danger-outline"
                      disabled={!editable}
                      onClick={() =>
                        store.confirm({
                          title: 'Apagar de vez?',
                          body: `"${n.title.trim() || 'Sem título'}" será apagada em todos os aparelhos. Não dá para desfazer.`,
                          confirmLabel: 'Apagar',
                          danger: true,
                          onConfirm: () => store.deleteForever([n.docId]),
                        })
                      }
                    >
                      Apagar
                    </button>
                  </div>
                }
              />
            )
          })
        )}
      </div>
    </section>
  )
}

/** Marca o trecho buscado (sem diferenciar acento e maiúsculas). */
export function highlight(text: string, query: string): ReactNode {
  const q = fold(query.trim())
  if (!q) return text
  const chars = [...text]
  let folded = ''
  const map: number[] = []
  chars.forEach((ch, i) => {
    const f = fold(ch)
    for (let k = 0; k < f.length; k++) map.push(i)
    folded += f
  })
  const out: ReactNode[] = []
  let last = 0
  let from = 0
  for (let guard = 0; guard < 20; guard++) {
    const at = folded.indexOf(q, from)
    if (at < 0) break
    const start = map[at]
    const end = map[at + q.length - 1] + 1
    if (start > last) out.push(chars.slice(last, start).join(''))
    out.push(<mark key={at}>{chars.slice(start, end).join('')}</mark>)
    last = end
    from = at + q.length
  }
  if (last < chars.length) out.push(chars.slice(last).join(''))
  return out
}

export function SearchResults() {
  const app = useApp()
  const now = useNow()
  const q = app.query.trim()
  const results = useMemo(() => {
    const fq = fold(q)
    const live = app.notes.filter((n) => n.trashedAt === null)
    const byDoc = new Map(live.map((n) => [n.docId, n]))
    const out = new Map<string, { n: NoteEntry; snippet: string | null; title: boolean }>()
    for (const n of live) {
      const t = fold(n.title).includes(fq)
      if (t || fold(n.preview).includes(fq)) out.set(n.docId, { n, snippet: null, title: t })
    }
    for (const h of app.hits) {
      const n = byDoc.get(h.doc)
      if (!n) continue
      const prev = out.get(h.doc)
      out.set(h.doc, { n, snippet: h.snippet, title: prev?.title ?? false })
    }
    return [...out.values()].sort((a, b) => Number(b.title) - Number(a.title) || b.n.updatedAt - a.n.updatedAt)
  }, [app.notes, app.hits, q])
  const nbOf = (n: NoteEntry) => app.notebooks.find((b) => b.docId === notebookDocId(n.notebookId, n.local))

  return (
    <section className="note-list">
      <header className="pane-header">
        <div className="pane-title">
          <h2>Busca</h2>
          <p className="pane-sub">
            {app.searching ? 'Procurando…' : `${results.length} ${results.length === 1 ? 'resultado' : 'resultados'} para "${q}"`}
          </p>
        </div>
      </header>
      <div className="list-scroll">
        {results.length === 0 && !app.searching ? (
          <div className="empty">
            <Search size={30} strokeWidth={1.5} />
            <p>Nada encontrado.</p>
          </div>
        ) : (
          results.map(({ n, snippet }) => (
            <NoteCard
              key={n.docId}
              n={n}
              now={now}
              nb={nbOf(n)}
              snippet={highlight(snippet ?? n.preview, q)}
            />
          ))
        )}
      </div>
    </section>
  )
}
