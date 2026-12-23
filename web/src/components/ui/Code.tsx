import { Fragment } from 'react'
import CopyButton from '@/components/ui/CopyButton'

const TOKEN =
  /(\/\/.*|#.*)|('[^']*'|"[^"]*")|\b(import|from|const|new|await|stellar)\b/g

/** Tiny highlighter: comments, strings, keywords. Enough for three short snippets, no dependency. */
function highlight(line: string) {
  const out: Array<React.ReactNode> = []
  let last = 0
  for (const m of line.matchAll(TOKEN)) {
    const at = m.index
    if (at > last) out.push(line.slice(last, at))
    const cls = m[1]
      ? 'text-fg-4 italic'
      : m[2]
        ? 'text-go'
        : 'text-accent-text'
    out.push(
      <span key={at} className={cls}>
        {m[0]}
      </span>,
    )
    last = at + m[0].length
  }
  if (last < line.length) out.push(line.slice(last))
  return out
}

export default function Code({ code, file }: { code: string; file: string }) {
  const lines = code.split('\n')
  return (
    <figure className="overflow-hidden rounded-[20px] bg-[rgb(20_8_36/0.7)] ring-1 ring-line">
      <figcaption className="flex items-center justify-between border-b border-line py-1.5 pr-2 pl-4 text-[13px] text-fg-3">
        <span className="flex items-center gap-2">
          <span aria-hidden className="flex gap-1.5">
            <i className="size-2.5 rounded-full bg-line-strong" />
            <i className="size-2.5 rounded-full bg-line-strong" />
            <i className="size-2.5 rounded-full bg-line-strong" />
          </span>
          <span className="ml-2 font-mono">{file}</span>
        </span>
        <CopyButton value={code} label="Copy code" />
      </figcaption>
      <pre className="overflow-x-auto p-5 text-[13px] leading-[1.75] text-fg-1">
        <code>
          {lines.map((l, i) => (
            <Fragment key={i}>
              {highlight(l)}
              {i < lines.length - 1 ? '\n' : null}
            </Fragment>
          ))}
        </code>
      </pre>
    </figure>
  )
}
