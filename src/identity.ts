import { branding, brandTheme } from './branding'
import type { EditionIdentity } from './base/identity'

export const identity: EditionIdentity = {
  product: 'Chest', deployment: branding.name,
  purpose: '{deployment}’s approved business records, with accountable review and controlled access.',
  tagline: 'Team file storage you share and search in the browser, and that files what arrives. 100% free, open source alternative to Google Drive, Dropbox and Box.',
  signInPath: '/signin', runSite: 'https://run-chest.com', installedHome: 'lobby',
  accentColor: branding.primaryColor, theme: '/rer-theme.css', fonts: '/fonts/fonts.css', mark: '/brand/mark.svg', band: '/brand/band.svg',
}

export const installedIdentity = { ...identity, theme: brandTheme, lobbyDescription: branding.purpose }
