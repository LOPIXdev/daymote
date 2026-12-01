export class ApiError extends Error {
  status: number
  detail: string

  constructor(status: number, detail: string) {
    super(detail)
    this.status = status
    this.detail = detail
  }
}

export function requiresLogin(error: unknown) {
  return error instanceof ApiError && (error.status === 401 || error.detail === 'invalid_csrf_token')
}

export function errorMessage(error: unknown) {
  if (requiresLogin(error)) return 'Sign in again to continue.'
  if (error instanceof ApiError && error.detail === 'origin_not_allowed') return 'This address is not configured for sign-in. Check the web origin.'
  if (error instanceof ApiError && error.status === 404) return 'This entry is no longer in your journal.'
  if (error instanceof ApiError && error.detail === 'revision_conflict') return 'This entry changed elsewhere. The timeline now shows the latest version.'
  return 'Could not reach or verify the service. Please try again.'
}

export async function request(path: string, method = 'GET', csrf?: string, body?: unknown, cancellation?: AbortSignal,
  timeoutMs = 15000) {
  const headers = new Headers()
  if (body !== undefined) headers.set('Content-Type', 'application/json')
  if (csrf) headers.set('X-CSRF-Token', csrf)
  const timeout = AbortSignal.timeout(timeoutMs)
  const response = await fetch('/api/v1' + path, {
    method, headers, body: JSON.stringify(body), credentials: 'same-origin', cache: 'no-store',
    redirect: 'error', signal: cancellation ? AbortSignal.any([timeout, cancellation]) : timeout,
  })
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new ApiError(response.status, data?.detail ?? 'request_failed')
  }
  return response
}

export type Login = { csrf: string, ownerId: string }

export async function login(credential: string): Promise<Login> {
  const response = await request('/auth/login', 'POST', undefined, { credential })
  const data = await response.json()
  if (typeof data?.csrf_token !== 'string' || !/^[0-9a-f]{64}$/.test(data.csrf_token)
    || typeof data.owner_id !== 'string' || !/^[0-9a-f]{32}$/.test(data.owner_id)) {
    throw new Error('Invalid login response')
  }
  return { csrf: data.csrf_token, ownerId: data.owner_id }
}

export async function logout(csrf: string) {
  const response = await request('/auth/logout', 'POST', csrf)
  if (response.status !== 204) throw new Error('Invalid logout response')
}
