import type { AccordionItem } from '@/components/ui/Accordion'
import Reveal from '@/components/fx/Reveal'
import Accordion from '@/components/ui/Accordion'
import { Container } from '@/components/ui/Panel'

const ITEMS: Array<AccordionItem> = [
  {
    q: 'What is address poisoning?',
    a: 'An attacker sends you a tiny payment from an address that copies the first and last characters of someone you pay. It lands in your history, and the next time you copy from it, you may send real money to the attacker instead.',
  },
  {
    q: 'Does Doppel ever touch my keys?',
    a: 'No. The check sees public data: your address, the recipient and an optional memo. The wallet guard runs in your browser before signing and can only refuse a payment, never create or sign one.',
  },
  {
    q: 'Is this mainnet or testnet?',
    a: 'The threat feed indexes the Stellar public network. The on-chain registry and the smart account policy are deployed on testnet for now, and the try-it page uses them. There is no mainnet registry yet.',
  },
  {
    q: 'What happens on a false positive?',
    a: 'A match on the last four characters alone is a WARN, and you can continue. The odds of an unrelated address sharing your contact\u2019s last four are about one in a million per pair. A BLOCK needs both ends to match, or a second signal like the address having sent you dust.',
  },
  {
    q: 'How is this different from an address book or allowlist?',
    a: 'An allowlist blocks every new recipient. Doppel stays out of the way and only steps in when a recipient imitates an address you already used, or is a known poisoner.',
  },
  {
    q: 'Where does the evidence come from?',
    a: 'Every flagged event links to the transactions on Stellar Expert. Loss figures are rebuilt from raw ledger files in the public Stellar data lake, so you can recheck them yourself.',
  },
]

export default function Faq() {
  return (
    <section className="py-24 md:py-32" aria-labelledby="faq-title">
      <Container className="grid gap-10 md:grid-cols-[1fr_1.6fr] md:gap-20">
        <Reveal
          as="h2"
          className="t-h2 md:sticky md:top-28 md:self-start"
          text="Questions people ask first"
        />
        <div id="faq-title" className="sr-only">
          Frequently asked questions
        </div>
        <Accordion items={ITEMS} />
      </Container>
    </section>
  )
}
