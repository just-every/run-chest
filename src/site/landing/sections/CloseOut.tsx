import { sectionCopy } from '../copy'
import { FileTile, Icon } from '../art/icons'
import { Avatar } from '../art/marks'
import { keep } from '../Prose'
import { Section } from '../Section'
import './close-out.css'

const reached: { name: string; sub: string; initial: string; tone: 'violet' | 'green' | 'peach' | 'blue' | 'amber'; fixed?: boolean }[] = [
  { name: 'Dana', sub: 'manager', initial: 'D', tone: 'violet' },
  { name: 'Luis', sub: 'contributor', initial: 'L', tone: 'green' },
  { name: 'Priya', sub: 'Acme Supply', initial: 'P', tone: 'peach' },
  { name: 'accounts@', sub: 'acme.example', initial: 'A', tone: 'blue' },
  { name: 'Warehouse', sub: 'Ops', initial: 'W', tone: 'amber', fixed: true },
]

const putRight = ['Warehouse had not confirmed · sent again', '2 links open to a former contractor · revoked']
const checked = ['Supplier link to Contract.docx · pinned to\u00a0v7', '3 invoices filed · 0 duplicates', '63 files · 0 public links']

/**
 * page-09: the close-out, in its own form: who confirmed the approved v7, the two exceptions put right, the folder's
 * state. On phones the title's folder and the banner's "no public links left" drop to their own line (.then), whole.
 */
export function CloseOut() {
  return (
    <Section id="close-out" copy={sectionCopy.closeOut} layout="center" className="close-out">
      <figure className="card close-card" aria-label="Close-out of Vendors / Acme Supply on Mon, Nov 30: Dana, Luis, Priya, accounts@acme.example and the warehouse each confirmed the approved Contract.docx v7. Two exceptions were put right: the warehouse had not confirmed and was sent it again, and 2 links open to a former contractor were revoked. The supplier link to Contract.docx is pinned to v7, 3 invoices are filed with 0 duplicates, and 63 files have 0 public links. Everyone confirmed v7, no public links left.">
        <p className="close-head"><Icon name="chestOutline" className="ico close-mark" /><b className="f26 ink">Close-out<span className="then"><span className="sep">{keep(' · ')}</span>{keep('Vendors / Acme\u00a0Supply')}</span></b></p>
        <div className="signed">
          <span className="signed-doc"><FileTile kind="doc" /><span className="stack"><b className="f17 ink">Contract.docx</b><span className="f14 mid">{keep('v7 · approved Oct\u00a028')}</span></span></span>
          <span className="signed-fan" aria-hidden="true" />
          <ul className="recipients">
            {reached.map(person => (
              <li key={person.name} className={person.fixed ? 'is-fixed' : undefined}>
                <Avatar initial={person.initial} tone={person.tone} />
                <b className="f15 ink">{person.name}</b>
                <span className="f13 dim">{person.sub}</span>
                <span className={`chip f13 ${person.fixed ? 'chip-amber' : 'chip-ok'}`}>confirmed</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="close-lists">
          <div>
            <p className="f13 list-label">Put right</p>
            <ul className="close-rows is-amber">{putRight.map(line => <li key={line}><Icon name="checkFill" className="ico" /><span className="f16">{keep(line)}</span></li>)}</ul>
          </div>
          <div>
            <p className="f13 list-label">Checked</p>
            <ul className="close-rows">{checked.map(line => <li key={line}><Icon name="checkFill" className="ico" /><span className="f16">{keep(line)}</span></li>)}</ul>
          </div>
        </div>
        <p className="close-done"><Icon name="checkFill" className="ico" /><b className="f20">Everyone confirmed v7<span className="then"><span className="sep">{keep(' · ')}</span>no public links left</span></b></p>
      </figure>
    </Section>
  )
}
