import { cnm } from '@/utils/style'

/** Duplicated track that slides half its width on loop. Pauses on hover and under reduced motion. */
export default function Marquee({
  items,
  className,
}: {
  items: Array<string>
  className?: string
}) {
  return (
    <div
      className={cnm(
        'group overflow-hidden [mask-image:linear-gradient(to_right,transparent,#000_12%,#000_88%,transparent)]',
        className,
      )}
    >
      <ul
        className="flex w-max gap-3 group-hover:[animation-play-state:paused]"
        style={{ animation: 'marquee 38s linear infinite' }}
      >
        {[...items, ...items].map((label, i) => (
          <li
            key={`${label}-${i}`}
            aria-hidden={i >= items.length}
            className="rounded-full bg-sunken px-5 py-2.5 text-[15px] whitespace-nowrap text-fg-2 ring-1 ring-line"
          >
            {label}
          </li>
        ))}
      </ul>
    </div>
  )
}
