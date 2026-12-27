import { createClientOnlyFn } from '@tanstack/react-start'
import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import type { RunState } from '@/lib/agent/runState'
import type * as RunnerLib from '@/lib/agent/runner.client'
import { initialRunState, runReducer } from '@/lib/agent/runState'

// Client only: the Start compiler drops this body on the server, so the runner never enters the SSR bundle.
const loadRunner = createClientOnlyFn(() => import('@/lib/agent/runner.client'))

export interface AgentRunner {
  state: RunState
  /** True while a run is active or still winding down after Cancel. */
  running: boolean
  run: () => void
  cancel: () => void
  reset: () => void
}

/** Runs the agent wallet demo in this tab. The runner loads on the first press of Run. */
export function useAgentRunner(): AgentRunner {
  const [state, dispatch] = useReducer(runReducer, undefined, initialRunState)
  const ctl = useRef<AbortController | null>(null)
  const busy = useRef(false)
  const [winding, setWinding] = useState(false)

  useEffect(() => () => ctl.current?.abort(), [])

  const run = useCallback(() => {
    if (busy.current) return
    busy.current = true
    const controller = new AbortController()
    ctl.current = controller
    dispatch({ type: 'start' })
    void (async () => {
      try {
        const lib: typeof RunnerLib = await loadRunner()
        await lib.runAgentDemo({ onEvent: dispatch, signal: controller.signal })
      } catch (e) {
        dispatch({
          type: 'error',
          stepId: 'preflight',
          code: 'UNEXPECTED_OUTCOME',
          message:
            e instanceof Error
              ? e.message.slice(0, 200)
              : 'The run could not start.',
        })
      } finally {
        busy.current = false
        setWinding(false)
      }
    })()
  }, [])

  const cancel = useCallback(() => {
    ctl.current?.abort()
    setWinding(busy.current)
    dispatch({ type: 'cancel' })
  }, [])

  const reset = useCallback(() => dispatch({ type: 'reset' }), [])

  return {
    state,
    running: state.phase === 'running' || winding,
    run,
    cancel,
    reset,
  }
}
