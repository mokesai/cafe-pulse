import { after } from 'next/server'

/**
 * Run work after the HTTP response is sent (Next.js after(); on Vercel it keeps the function
 * alive up to the route's maxDuration). Outside a request (scripts, tests) it just starts the
 * work. Errors are logged, never thrown into the request.
 */
export function runAfterResponse(label: string, work: () => Promise<unknown>) {
  const task = async () => {
    try {
      await work()
    } catch (err) {
      console.error(`[${label}] background work failed:`, err)
    }
  }
  try {
    after(task)
  } catch {
    void task()
  }
}
