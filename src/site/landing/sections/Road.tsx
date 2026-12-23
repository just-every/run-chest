import { sectionCopy } from '../copy'
import { FileTile, Icon } from '../art/icons'
import { keep } from '../Prose'
import { Section } from '../Section'
import './road.css'

/** The nine dock photos on Luis's phone (public/site/dock/, cleaned from page-05 by 12ui); three carry captions. */
const photos: [string, string?][] = [['loading-dock', 'IMG_4471.HEIC'], ['shipping-label', 'IMG_4472.HEIC'], ['damaged-carton'], ['clipboard'], ['forklift'], ['warehouse-racks'], ['pallet-jack'], ['packing-material', 'IMG_4478.HEIC'], ['pallet-row']]

const folderRows: { name: string; kind: 'folder' | 'image' | 'doc'; note?: string; menu?: boolean }[] = [
  { name: 'Legal', kind: 'folder', menu: true },
  { name: 'Tax', kind: 'folder', note: 'Oct 2' },
  { name: 'Invoices', kind: 'folder', note: 'Oct 2' },
  { name: 'Delivery photos', kind: 'image', note: '45 photos' },
  { name: 'Contract.docx', kind: 'doc', note: 'v5' },
]

function Photo({ name, caption }: { name: string; caption?: string }) {
  return (
    <span className="dock-photo">
      <picture>
        <source type="image/avif" srcSet={`/site/dock/${name}-200.avif 200w, /site/dock/${name}-400.avif 400w`} sizes="(max-width: 760px) 30vw, 110px" />
        <img src={`/site/dock/${name}-200.webp`} srcSet={`/site/dock/${name}-200.webp 200w, /site/dock/${name}-400.webp 400w`} sizes="(max-width: 760px) 30vw, 110px" alt="" width="200" height="278" loading="lazy" decoding="async" />
      </picture>
      {caption ? <span className="f11 dock-caption">{caption}</span> : null}
    </span>
  )
}

/**
 * page-05: Luis offline on a flight and at the dock, all in the browser: Chest's address, the Sync repair card with
 * the last run's conflict settled, the supplier's folder, and the phone's photo upload.
 */
export function Road() {
  return (
    <Section id="road" copy={sectionCopy.road} layout="left" className="road">
      <figure className="road-art" aria-label="On Fri, Oct 9, in the browser, Sync repair shows Luis's laptop, which syncs the Acme Supply folder: Contract.docx was edited offline on the flight, Dana changed it too, both copies were kept and Luis chose v5. Vendors / Acme Supply lists Legal, Tax, Invoices, Delivery photos and Contract.docx. His phone shows Delivery photos: 45 of 48 uploaded, 3 waiting.">
        <div className="address" aria-hidden="true">
          <img src="/brand/mark.svg" alt="" width="22" height="22" /><span className="f15 mid">chest.yourcompany.com</span>
        </div>
        <div className="card repair">
          <p className="pop-row"><Icon name="checkCircle" className="ico pop-ok" /><span className="f15"><b>Luis’s laptop</b><span className="then"><span className="sep">{keep(' · ')}</span>Acme Supply folder</span></span></p>
          <p className="pop-row"><FileTile kind="doc" className="tile-xs" /><span className="f15"><b>Contract.docx</b><span className="then"><span className="sep">{keep(' · ')}</span>edited offline on the flight</span></span></p>
          <p className="pop-row pop-conflict"><span className="pop-alert" aria-hidden="true">!</span><span className="f15">Conflict: Dana changed it too</span></p>
          <p className="pop-row"><Icon name="checkCircle" className="ico pop-ok" /><span className="f15"><b>Kept both</b>{keep(' · Luis chose v5')}</span></p>
          <p className="pop-foot dim"><span className="f13">{keep('Last sync 7:42 PM · up to date')}</span></p>
        </div>
        <div className="card files">
          <div className="files-bar"><span className="term-dots" aria-hidden="true"><i /><i /><i /></span><Icon name="chevronLeft" className="ico files-nav" /><b className="f15 ink">Acme Supply</b></div>
          <div className="files-body">
            <div className="files-side">
              <span className="f14 mid">My files</span>
              <span className="f14 mid">Shared with me</span>
              <span className="f14 mid">Recent</span>
              <span className="f12 dim files-label">Team spaces</span>
              <span className="f14 files-space">Vendors</span>
            </div>
            <ul className="files-list">
              {folderRows.map(row => (
                <li key={row.name} className={row.menu ? 'is-selected' : undefined}>
                  <span className="files-row">
                    <FileTile kind={row.kind} className="tile-xs" />
                    <span className="f14 ink grow">{row.name}</span>
                    {row.note ? <span className="f13 dim">{keep(row.note)}</span> : null}
                  </span>
                  {row.menu ? <span className="files-menu"><span className="f13 is-hot">Share</span><span className="f13">Rename</span><span className="f13">Move</span></span> : null}
                </li>
              ))}
            </ul>
          </div>
        </div>
        <svg className="road-arrow" viewBox="0 0 90 60" aria-hidden="true"><path d="M4 18C28 2 64 4 80 40" /><path d="M70 34l10 9 5-13" /></svg>
        <div className="phone">
          <div className="phone-screen">
            <p className="phone-status" aria-hidden="true"><span className="f14 ink">4:18</span><span className="island" /><span className="phone-icons"><span className="bars" /><Icon name="wifi" /><span className="battery" /></span></p>
            <Icon name="chevronLeft" className="ico phone-back" />
            <p className="phone-title">Delivery photos</p>
            <div className="dock-grid">{photos.map(([name, caption]) => <Photo key={name} name={name} caption={caption} />)}</div>
            <span className="phone-progress" aria-hidden="true"><i /></span>
            <p className="f14 mid phone-note">{keep('45 of 48 uploaded · 3 waiting')}</p>
          </div>
        </div>
      </figure>
    </Section>
  )
}
