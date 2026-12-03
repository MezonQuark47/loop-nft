// A run of steps shown like a ledger tape: each line says what is happening
// now, what is done, and where it stopped.

import { useCallback, useState } from 'react'

export type StepState = 'todo' | 'run' | 'done' | 'fail'
export interface Step {
  label: string
  state: StepState
  note?: string
}

export function useSteps(labels: string[]) {
  const [steps, setSteps] = useState<Step[]>(labels.map((label) => ({ label, state: 'todo' })))
  const reset = useCallback((next?: string[]) => setSteps((next ?? labels).map((label) => ({ label, state: 'todo' }))), [labels])
  const set = useCallback((i: number, state: StepState, note?: string) => setSteps((s) => s.map((x, j) => (j === i ? { ...x, state, note } : x))), [])
  return { steps, set, reset }
}

export function StepTape({ steps }: { steps: Step[] }) {
  return (
    <ol className="tape">
      {steps.map((s, i) => (
        <li key={i} className={`tape-step is-${s.state}`}>
          <span className="tape-mark" aria-hidden="true">
            {s.state === 'done' ? '✓' : s.state === 'fail' ? '×' : s.state === 'run' ? '' : String(i + 1).padStart(2, '0')}
          </span>
          <span className="tape-label">{s.label}</span>
          {s.note && <span className="tape-note">{s.note}</span>}
        </li>
      ))}
    </ol>
  )
}
