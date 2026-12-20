// The component library the Task assistant's model may draw with (show_ui). It is OpenUI's own library minus what must not
// reach the owner's screen from model output: remote images (a URL can carry data out), markdown and code renderers (heavy),
// editable tables, modals and the card blocks that are made of images. Icon stays: other components take it as a prop.
// No Query or Mutation either: a drawn page only shows what the model passes in and talks back through @ToAssistant.
// The operator validates show_ui calls against the spec generated from this file (`node scripts/openui-spec.mjs`): change the two together.
import { createLibrary } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui/genui-lib'
import { openuiComponentGroups } from '@openuidev/react-ui/genui-lib'

export const REMOVED = [
  'MarkDownRenderer', 'Image', 'ImageBlock', 'ImageGallery', 'CodeBlock', 'EditableTable',
  'RadarChart', 'RadialChart', 'ScatterChart', 'ScatterSeries', 'Point', 'Slider', 'SwitchGroup', 'SwitchItem',
  'Carousel', 'IconButton', 'EntityList', 'ImageText', 'ImageTextLarge', 'MetricIndicatorWithStrikethrough',
  'SnippetCardItem', 'SnippetCardBlock', 'OverviewCardItem', 'OverviewCardBlock', 'ContextCardItem', 'ContextCardBlock',
  'CompositeCardItem', 'CompositeCardBlock', 'VisualCardItem', 'VisualCardBlock', 'Modal',
]

const base = openuiLibrary.extend({ components: { remove: REMOVED } })

// The group notes of the stock library mention removed components and Query: drop those lines, and groups left empty.
const stale = new RegExp(`\\b(${[...REMOVED, 'Query', 'Mutation', 'EditableTable'].join('|')})\\b|\\$\\w+`)
const groups = openuiComponentGroups
  .map(g => ({
    ...g,
    components: g.components.filter(n => n in base.components),
    notes: g.notes?.filter(n => !stale.test(n)),
  }))
  .filter(g => g.components.length > 0)

export const kpLibrary = createLibrary({ root: 'Stack', components: Object.values(base.components), componentGroups: groups })
