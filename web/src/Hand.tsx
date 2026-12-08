/** Small hand-drawn marks for handwritten navigation: an ink arrow and a looping refresh arrow. */
export function HandArrow({ dir = 'left' }: { dir?: 'left' | 'right' }) {
  return <svg className="hand-mark hand-arrow" viewBox="0 0 60 28" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"
    style={dir === 'left' ? { transform: 'scaleX(-1)' } : undefined}>
    <path d="M4 16c9-6 20-8 34-5 7 1 11 2 17 3"/><path d="M45 4c5 4 9 7 12 10-4 3-8 6-13 9"/>
  </svg>
}

export function HandRefresh() {
  return <svg className="hand-mark hand-refresh" viewBox="0 0 40 36" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
    <path d="M33 14C31 7 25 3 18 4 10 5 4 11 5 19c1 8 8 13 16 12 6-1 10-5 12-10"/><path d="M34 4v11H23"/>
  </svg>
}
