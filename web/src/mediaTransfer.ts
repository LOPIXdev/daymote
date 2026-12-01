import { LocalMediaError, manifest, mediaFailure, mediaHttp, type MediaDraft, type MediaInput, type MediaJobStatus, type MediaStatus } from './mediaProtocol.ts'
import { mediaStore, type MediaJob } from './mediaStore.ts'
import { readSession, type Session } from './session.ts'

const transferLock = 'daymote.media.transfer'
const stagingLock = 'daymote.media.stage'
const batchSize = 2

/** Foreground, session-scoped media transport. Subscribe and read snapshot for per-item state. */
export class MediaTransfer {
  private lifetime?: AbortController
  private running?: Promise<void>
  private rerun = false
  private timer?: number
  private backoff = 2000
  private current?: { id: string, controller: AbortController }
  private progress?: { memory: string, asset: string, sent: number }
  private listeners = new Set<() => void>()

  constructor(private readonly session: Session, private readonly report: (error: unknown) => void,
    private readonly finalized: () => void) {}

  private isActive() {
    const active = readSession()
    return active?.generation === this.session.generation && active.owner === this.session.owner && active.csrf === this.session.csrf
  }
  private checkScope() {
    if (!this.isActive()) throw new DOMException('The session changed.', 'AbortError')
  }

  private changed() { this.listeners.forEach(listener => listener()) }

  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async snapshot() {
    this.checkScope()
    const { jobs, lastSynced } = await mediaStore.list(this.session.owner)
    this.checkScope()
    const progress = this.progress
    return { jobs: jobs.map(({ status, memory }): MediaJobStatus => {
      if (!this.current || this.current.id !== status.id) {
        // An interrupted process can leave a persisted uploading state.
        if (status.state !== 'uploading') return { ...status, memory }
        return { ...status, memory, state: 'pending', assets: status.assets.map(asset => asset.state === 'uploading'
          ? { ...asset, state: 'pending' as const, sent: 0 } : asset) }
      }
      return { ...status, memory, assets: status.assets.map(asset => progress?.memory === status.id && progress.asset === asset.id
        && asset.state === 'uploading' ? { ...asset, sent: progress.sent } : asset) }
    }), lastSynced }
  }

  async stage(draft: MediaDraft, files: readonly MediaInput[]): Promise<MediaStatus> {
    this.checkScope()
    const identity = { ...draft }
    const inputs = files.map(file => ({ ...file }))
    const job = await this.locks().request(stagingLock, async () => {
      this.checkScope()
      const memory = await manifest(identity, inputs)
      this.checkScope()
      return mediaStore.add(this.session.owner, memory, inputs)
    })
    if (this.isActive()) { this.changed(); this.resume() }
    return job.status
  }

  start() {
    if (this.lifetime) return () => this.stop()
    const lifetime = new AbortController()
    this.lifetime = lifetime
    const options = { signal: lifetime.signal }
    const suspend = () => {
      window.clearTimeout(this.timer)
      this.current?.controller.abort()
    }
    const foreground = () => document.hidden ? suspend() : this.resume()
    window.addEventListener('online', this.resume, options)
    window.addEventListener('offline', suspend, options)
    window.addEventListener('pagehide', suspend, options)
    window.addEventListener('pageshow', foreground, options)
    window.addEventListener('focus', foreground, options)
    window.addEventListener('storage', () => { if (!this.isActive()) this.stop() }, options)
    document.addEventListener('visibilitychange', foreground, options)
    this.resume()
    return () => this.stop()
  }

  stop() {
    this.lifetime?.abort()
    this.lifetime = undefined
    this.current?.controller.abort()
    window.clearTimeout(this.timer)
  }

  async retry(id?: string) {
    await this.mutate(id, 'retry')
    this.backoff = 2000
    this.resume()
  }

  async cancel(id: string) { await this.mutate(id, 'cancel') }

  /** Explicit local discard. A memory already received by the server is unaffected. */
  async discard(id: string) { await this.mutate(id, 'discard') }

  private async mutate(id: string | undefined, action: 'retry' | 'cancel' | 'discard') {
    this.checkScope()
    if (id && this.current?.id === id && action !== 'retry') this.current.controller.abort()
    await this.locks().request(transferLock, async () => {
      this.checkScope()
      const { jobs } = await mediaStore.list(this.session.owner)
      for (const job of jobs.filter(job => id === undefined || job.memory.id === id
        || (action === 'retry' && job.status.state === 'auth_paused'))) {
        if (action === 'discard') await mediaStore.remove(job.owner, job.memory.id)
        else if (action === 'cancel' && job.status.state !== 'blocked') await this.update(job, 'cancelled', 'cancelled')
        else if (['auth_paused', 'retryable'].includes(job.status.state) || (id && job.status.state === 'cancelled')) {
          await this.update(job, 'pending')
        }
      }
    })
    this.changed()
  }

  private locks() {
    if (!navigator.locks) throw new LocalMediaError('This browser cannot coordinate local media transfers.')
    return navigator.locks
  }

  private resume = () => {
    const signal = this.lifetime?.signal
    if (!signal || signal.aborted || !this.isActive() || document.hidden || !navigator.onLine) return
    window.clearTimeout(this.timer)
    if (this.running) { this.rerun = true; return }
    if (!navigator.locks) return
    this.running = this.locks().request(transferLock, { signal }, async () => {
      if (!signal.aborted) await this.drain(signal)
    }).then(() => {}).catch(error => { if (!signal.aborted && this.isActive()) this.report(error) }).finally(() => {
      this.running = undefined
      if (this.rerun) { this.rerun = false; this.resume() }
    })
  }

  private async drain(signal: AbortSignal) {
    const { jobs } = await mediaStore.list(this.session.owner)
    if (jobs.some(job => job.status.state === 'auth_paused' && job.authGeneration === this.session.generation)) return
    const eligible = jobs.filter(job => !['blocked', 'cancelled'].includes(job.status.state))
    const ordered = eligible.sort((a, b) => Number(a.status.state === 'retryable') - Number(b.status.state === 'retryable')
      || (a.attempted ?? 0) - (b.attempted ?? 0))
    let retry = ordered.length > batchSize
    for (const job of ordered.slice(0, batchSize)) {
      if (signal.aborted || !this.isActive() || document.hidden || !navigator.onLine) return
      const controller = new AbortController()
      this.current = { id: job.memory.id, controller }
      try {
        const state = await this.deliver(job, controller.signal)
        if (state === 'auth_paused') return
        retry ||= state === 'retryable'
      } finally {
        this.current = undefined
        this.progress = undefined
        this.changed()
      }
    }
    if (retry && !signal.aborted && this.isActive() && !document.hidden && navigator.onLine) {
      const fresh = ordered.slice(batchSize).some(job => job.status.state !== 'retryable')
      this.timer = window.setTimeout(this.resume, fresh ? 0 : this.backoff)
      if (!fresh) this.backoff = Math.min(this.backoff * 2, 60000)
    } else this.backoff = 2000
  }

  private async update(job: MediaJob, state: MediaStatus['state'], reason?: string, failedAsset?: string) {
    job.authGeneration = state === 'auth_paused' ? this.session.generation : undefined
    job.status = { ...job.status, state, reason, assets: job.status.assets.map(asset =>
      asset.state === 'uploaded' ? asset : { ...asset, state: failedAsset && failedAsset !== asset.id ? 'pending' : state, sent: 0 }) }
    await mediaStore.update(job)
    this.changed()
  }

  private async deliver(job: MediaJob, signal: AbortSignal): Promise<MediaStatus['state']> {
    const { memory, owner } = job
    const check = () => {
      signal.throwIfAborted()
      this.checkScope()
    }
    let failedAsset: string | undefined
    try {
      check()
      job.attempted = Date.now()
      const { uploaded, readyReaderRecord } = await mediaHttp.declare(this.session.csrf, memory, signal)
      check()
      job.status = { ...job.status, state: 'uploading', reason: undefined, assets: job.status.assets.map(asset =>
        uploaded.has(asset.id) || (readyReaderRecord && asset.state === 'uploaded')
          ? { ...asset, state: 'uploaded', sent: asset.total } : { ...asset, state: 'pending', sent: 0 }) }
      await mediaStore.update(job)
      this.changed()
      for (const asset of memory.assets) {
        if (readyReaderRecord || uploaded.has(asset.id)) continue
        failedAsset = asset.id
        check()
        const blob = await mediaStore.blob(job, asset.id)
        if (!blob) throw new LocalMediaError('The saved attachment is unavailable.')
        job.status.assets = job.status.assets.map(item => item.id === asset.id ? { ...item, state: 'uploading', sent: null } : item)
        await mediaStore.update(job)
        this.changed()
        check()
        await mediaHttp.upload(this.session.csrf, memory, asset, blob, signal, sent => {
          this.progress = { memory: memory.id, asset: asset.id, sent }
          this.changed()
        })
        check()
        this.progress = undefined
        job.status.assets = job.status.assets.map(item => item.id === asset.id ? { ...item, state: 'uploaded', sent: item.total } : item)
        await mediaStore.update(job)
        this.changed()
      }
      failedAsset = undefined
      check()
      await mediaHttp.finalize(this.session.csrf, memory, signal)
      check()
      await mediaStore.remove(owner, memory.id, { ...job.status, state: 'synced', assets: job.status.assets.map(asset =>
        ({ ...asset, state: 'synced', sent: asset.total })) })
    } catch (error) {
      if (signal.aborted || !this.isActive()) return 'pending'
      const { state, reason } = mediaFailure(error)
      await this.update(job, state, reason, failedAsset)
      if (state === 'auth_paused') this.report(error)
      return state
    }
    this.finalized()
    return 'synced'
  }
}
