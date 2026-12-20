// The kp design tokens as OpenUI theme values. Every colour is a CSS variable of the app, so light and dark follow the app
// (prefers-color-scheme and [data-theme]) with no second set. Pure neutral: the accent is the ink, shadows are off, radii are the kp ones.
// Chart colours are plain greys because SVG fills cannot take var() in an attribute: one palette per mode.
import type { Theme } from '@openuidev/react-components/theme'

const mix = (c: string, pct: number) => `color-mix(in srgb, ${c} ${pct}%, transparent)`
const ink = 'var(--kp-fg)'
const bg = 'var(--kp-bg)'

// OpenUI's text tokens are whole `font:` shorthands ("400 16px/1.5 Inter, sans-serif") with their own size, weight and tracking:
// setting only the family left the page in another size, weight and tracking than the app. Every style is rebuilt from the kp
// tokens: weight 500 body (--kp-weight-regular), 600 for "heavy", sizes from the kp scale, no negative tracking except headings.
// The text colour is the app's body colour (--kp-fg-1, not the pure ink), so a drawn page reads like the chat text around it.
const SANS = 'var(--kp-font-sans)'
const MONO = 'var(--kp-font-mono)'
const REG = 'var(--kp-weight-regular)'
const HEAVY = 'var(--kp-weight-semi)'
const style = (weight: string, size: string, leading: string, family = SANS) => `${weight} ${size}/${leading} ${family}`
const SIZE = { xs: 'var(--kp-text-2xs)', sm: 'var(--kp-text-ui)', default: 'var(--kp-text-sm)', lg: 'var(--kp-text-base)' }

function textScale(prefix: 'textBody' | 'textLabel' | 'textNumbers', leading: string): Theme {
  const out: Record<string, string> = {}
  for (const [k, size] of Object.entries(SIZE)) {
    const K = k[0].toUpperCase() + k.slice(1)
    out[`${prefix}${K}`] = style(REG, size, leading)
    out[`${prefix}${K}LetterSpacing`] = 'var(--kp-tracking-normal)'
    out[`${prefix}${K}Heavy`] = style(HEAVY, size, leading)
    out[`${prefix}${K}HeavyLetterSpacing`] = 'var(--kp-tracking-normal)'
  }
  return out as Theme
}

const HEADINGS = { Xs: 'var(--kp-text-sm)', Sm: 'var(--kp-text-base)', Md: 'var(--kp-text-md)', Lg: 'var(--kp-text-lg)', Xl: 'var(--kp-text-xl)' }
function headings(prefix: 'textHeading' | 'textNumbersHeading'): Theme {
  const out: Record<string, string> = {}
  for (const [k, size] of Object.entries(HEADINGS)) {
    if (prefix === 'textNumbersHeading' && k === 'Xs') continue
    out[`${prefix}${k}`] = style(HEAVY, size, 'var(--kp-leading-snug)')
    out[`${prefix}${k}LetterSpacing`] = 'var(--kp-tracking-snug)'
  }
  return out as Theme
}

const TYPE: Theme = {
  ...textScale('textBody', 'var(--kp-leading-normal)'),
  ...textScale('textLabel', 'var(--kp-leading-snug)'),
  ...textScale('textNumbers', 'var(--kp-leading-normal)'),
  ...headings('textHeading'),
  ...headings('textNumbersHeading'),
  textCodeSm: style(REG, 'var(--kp-text-2xs)', 'var(--kp-leading-normal)', MONO), textCodeSmLetterSpacing: 'var(--kp-tracking-mono)',
  textCodeSmHeavy: style(HEAVY, 'var(--kp-text-2xs)', 'var(--kp-leading-normal)', MONO), textCodeSmHeavyLetterSpacing: 'var(--kp-tracking-mono)',
  textCodeDefault: style(REG, 'var(--kp-text-ui)', 'var(--kp-leading-normal)', MONO), textCodeDefaultLetterSpacing: 'var(--kp-tracking-mono)',
  textCodeDefaultHeavy: style(HEAVY, 'var(--kp-text-ui)', 'var(--kp-leading-normal)', MONO), textCodeDefaultHeavyLetterSpacing: 'var(--kp-tracking-mono)',
  fontSize2xs: 'var(--kp-text-2xs)', fontSizeXs: 'var(--kp-text-xs)', fontSizeSm: 'var(--kp-text-ui)', fontSizeMd: 'var(--kp-text-sm)',
  fontSizeLg: 'var(--kp-text-base)', fontSizeXl: 'var(--kp-text-md)', fontSize2xl: 'var(--kp-text-lg)', fontSize3xl: 'var(--kp-text-xl)',
  fontWeightRegular: REG, fontWeightMedium: 'var(--kp-weight-medium)', fontWeightBold: 'var(--kp-weight-bold)', fontWeightHeavy: HEAVY,
  letterSpacingNormal: 'var(--kp-tracking-normal)', letterSpacingTight: 'var(--kp-tracking-snug)', letterSpacingTighter: 'var(--kp-tracking-tight)',
}

const COMMON: Theme = {
  background: 'var(--kp-bg-subtle)',
  foreground: 'var(--kp-surface)',
  popoverBackground: 'var(--kp-surface)',
  sunkLight: mix(ink, 3), sunk: mix(ink, 5), sunkDeep: mix(ink, 8),
  elevatedLight: mix(ink, 5), elevated: mix(ink, 8), elevatedStrong: mix(ink, 14), elevatedIntense: mix(ink, 30),
  highlightSubtle: mix(ink, 3), highlight: mix(ink, 5), highlightStrong: mix(ink, 8), highlightIntense: mix(ink, 30),
  overlay: 'rgba(10, 10, 10, 0.4)',
  invertedBackground: ink,
  infoBackground: mix('var(--kp-info)', 10), successBackground: mix('var(--kp-success)', 10), alertBackground: mix('var(--kp-warning)', 12),
  dangerBackground: mix('var(--kp-danger)', 10), purpleBackground: mix(ink, 5), pinkBackground: mix(ink, 5),

  textNeutralPrimary: 'var(--kp-fg-1)', textNeutralSecondary: 'var(--kp-fg-2)', textNeutralTertiary: 'var(--kp-fg-3)', textNeutralLink: ink,
  textBrand: ink, textWhite: bg, textBlack: ink,
  textAccentPrimary: bg, textAccentSecondary: mix(bg, 70), textAccentTertiary: mix(bg, 50),
  textSuccessPrimary: 'var(--kp-success)', textSuccessInverted: bg,
  textAlertPrimary: 'var(--kp-warning)', textAlertInverted: bg,
  textDangerPrimary: 'var(--kp-danger)', textDangerSecondary: 'var(--kp-danger)', textDangerTertiary: 'var(--kp-danger)',
  textDangerInvertedPrimary: bg, textDangerInvertedSecondary: mix(bg, 70), textDangerInvertedTertiary: mix(bg, 50),
  textInfoPrimary: 'var(--kp-info)', textInfoInverted: bg,
  textPinkPrimary: 'var(--kp-fg-2)', textPinkInverted: bg, textPurplePrimary: 'var(--kp-fg-2)', textPurpleInverted: bg,

  interactiveAccentDefault: ink,
  interactiveAccentHover: `color-mix(in srgb, ${ink} 82%, ${bg})`,
  interactiveAccentPressed: `color-mix(in srgb, ${ink} 68%, ${bg})`,
  interactiveAccentDisabled: 'var(--kp-fg-4)',
  interactiveDestructiveDefault: mix('var(--kp-danger)', 10), interactiveDestructiveHover: mix('var(--kp-danger)', 16),
  interactiveDestructivePressed: mix('var(--kp-danger)', 22), interactiveDestructiveDisabled: mix('var(--kp-danger)', 5),
  interactiveDestructiveAccentDefault: 'var(--kp-danger)', interactiveDestructiveAccentHover: `color-mix(in srgb, var(--kp-danger) 85%, ${ink})`,
  interactiveDestructiveAccentPressed: `color-mix(in srgb, var(--kp-danger) 70%, ${ink})`, interactiveDestructiveAccentDisabled: mix('var(--kp-danger)', 40),

  borderDefault: 'var(--kp-border)', borderInteractive: 'var(--kp-border-strong)', borderInteractiveEmphasis: 'var(--kp-fg-3)', borderInteractiveSelected: ink,
  borderAccent: 'var(--kp-border-strong)', borderAccentEmphasis: 'var(--kp-fg-3)', borderAccentSelected: ink,
  borderInfo: mix('var(--kp-info)', 30), borderInfoEmphasis: 'var(--kp-info)',
  borderAlert: mix('var(--kp-warning)', 30), borderAlertEmphasis: 'var(--kp-warning)',
  borderSuccess: mix('var(--kp-success)', 30), borderSuccessEmphasis: 'var(--kp-success)',
  borderDanger: mix('var(--kp-danger)', 30), borderDangerEmphasis: 'var(--kp-danger)',

  radius3xs: '2px', radius2xs: '2px', radiusXs: '2px', radiusS: 'var(--kp-radius-sm)', radiusM: 'var(--kp-radius-md)', radiusL: 'var(--kp-radius-md)',
  radiusXl: 'var(--kp-radius-lg)', radius2xl: 'var(--kp-radius-lg)', radius3xl: 'var(--kp-radius-lg)', radiusFull: '9999px',

  fontBody: 'var(--kp-font-sans)', fontHeading: 'var(--kp-font-sans)', fontLabel: 'var(--kp-font-sans)', fontNumbers: 'var(--kp-font-sans)', fontCode: 'var(--kp-font-mono)',

  shadow0: 'none', shadowS: 'none', shadowM: 'none', shadowL: 'none',
  shadowXl: 'var(--kp-shadow-md)', shadow2xl: 'var(--kp-shadow-lg)', shadow3xl: 'var(--kp-shadow-lg)',
}

const palette = (p: string[]): Theme => ({
  defaultChartPalette: p, barChartPalette: p, lineChartPalette: p, areaChartPalette: p, pieChartPalette: p,
  radarChartPalette: p, radialChartPalette: p, horizontalBarChartPalette: p,
})

// The charts pick from the middle of a palette (one series: the middle entry; two: its neighbours; more: a window around it),
// so the ink sits in the middle and the shades fan out on both sides, darker towards the ink.
export const LIGHT_THEME: Theme = { ...COMMON, ...TYPE, ...palette(['#d9d9d9', '#7a7a7a', '#505050', '#303030', '#0a0a0a', '#6e6e6e', '#9a9a9a', '#c4c4c4', '#e0e0e0']) }
export const DARK_THEME: Theme = { ...COMMON, ...TYPE, ...palette(['#262626', '#8a8a8a', '#b0b0b0', '#d0d0d0', '#f5f5f5', '#9a9a9a', '#707070', '#505050', '#383838']) }
