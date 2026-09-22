/** The numbers a chart draws, as the card's chart element resolves them. */
export type ChartBlock = Readonly<{ kind: "bar" | "line" | "pie"; title?: string; unit?: string; labels: readonly string[]; series: readonly Readonly<{ name: string; values: readonly number[] }>[] }>
import { escapeHtml } from "./html.ts"

/** A chart as the client draws it from the numbers alone: one SVG document, no script, no library, the same on the
 * web (inline) and on the phone (in the network-free document frame). Inks are the host's, given as colors or as
 * CSS variables where the page defines them; the series take a fixed palette that reads on light and dark. */
export const SERIES_COLORS = ["#1d6ef2", "#2fa36b", "#d9822b", "#c94f3f", "#7c4dff", "#00acc1"] as const
export type ChartInk = Readonly<{ ink: string; muted: string; grid: string }>

const HEIGHT = 240, FONT = 'font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="11"'

/** A number as an axis says it: at most three significant places, thousands as k, millions as M. */
export const compact = (value: number): string => {
  const abs = Math.abs(value)
  const [scaled, suffix] = abs >= 1e9 ? [value / 1e9, "B"] : abs >= 1e6 ? [value / 1e6, "M"] : abs >= 1e3 ? [value / 1e3, "k"] : [value, ""]
  const digits = Math.abs(scaled) >= 100 || Number.isInteger(scaled) ? 0 : Math.abs(scaled) >= 10 ? 1 : 2
  return `${scaled.toFixed(digits).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "")}${suffix}`
}

/** A round step so that four or five of them cover the range. */
const niceStep = (span: number): number => {
  const raw = span / 4, power = 10 ** Math.floor(Math.log10(raw))
  const unit = raw / power
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power
}
const cut = (label: string, at: number): string => label.length > at ? `${label.slice(0, at - 1)}…` : label
/** The attributes a bar, point or slice carries, so a document script can show its value and tell a tap. */
const mark = (chart: ChartBlock, index: number, value: number): string => `class="mark" data-i="${index}" data-label="${escapeHtml(chart.labels[index] ?? "")}" data-value="${escapeHtml(`${compact(value)}${chart.unit === undefined ? "" : ` ${chart.unit}`}`)}"`

const legend = (chart: ChartBlock, y: number, width: number): string => chart.series.length < 2 && chart.kind !== "pie" ? "" : chart.series.map((series, at) =>
  `<g transform="translate(${12 + at * Math.min(120, Math.floor((width - 24) / Math.max(1, chart.series.length)))},${y})"><rect width="10" height="10" rx="2" fill="${SERIES_COLORS[at % SERIES_COLORS.length]}"/><text x="14" y="9" ${FONT} fill="currentColor">${escapeHtml(cut(series.name || `Series ${at + 1}`, 16))}</text></g>`).join("")

const axes = (chart: ChartBlock, ink: ChartInk, width: number): string => {
  const values = chart.series.flatMap(series => series.values)
  const top = Math.max(0, ...values), bottom = Math.min(0, ...values)
  const step = niceStep(Math.max(top - bottom, 1e-9)), high = Math.ceil(top / step) * step || step, low = Math.floor(bottom / step) * step
  const left = 48, right = width - 12, above = chart.title === undefined ? 14 : 30, below = HEIGHT - (chart.series.length > 1 ? 44 : 28)
  const y = (value: number): number => below - (value - low) / (high - low) * (below - above)
  const x = (index: number, within = 0.5): number => left + (index + within) / chart.labels.length * (right - left)
  let svg = chart.title === undefined ? "" : `<text x="${left}" y="16" ${FONT} font-weight="600" fill="currentColor">${escapeHtml(chart.title)}</text>`
  for (let tick = low; tick <= high + step / 2; tick += step) {
    svg += `<line x1="${left}" x2="${right}" y1="${y(tick).toFixed(1)}" y2="${y(tick).toFixed(1)}" stroke="${ink.grid}" stroke-width="1"/><text x="${left - 6}" y="${(y(tick) + 4).toFixed(1)}" text-anchor="end" ${FONT} fill="${ink.muted}">${compact(tick)}${chart.unit === undefined || tick !== high ? "" : ` ${escapeHtml(chart.unit)}`}</text>`
  }
  const every = Math.ceil(chart.labels.length / Math.max(4, Math.floor(width / 44)))
  chart.labels.forEach((label, index) => { if (index % every === 0) svg += `<text x="${x(index).toFixed(1)}" y="${below + 16}" text-anchor="middle" ${FONT} fill="${ink.muted}">${escapeHtml(cut(label, 10))}</text>` })
  if (chart.kind === "bar") {
    const group = (right - left) / chart.labels.length, bar = group * 0.7 / chart.series.length
    chart.series.forEach((series, at) => series.values.forEach((value, index) => {
      const x0 = left + index * group + group * 0.15 + at * bar, y0 = Math.min(y(value), y(0)), height = Math.abs(y(value) - y(0))
      svg += `<rect ${mark(chart, index, value)} x="${x0.toFixed(1)}" y="${y0.toFixed(1)}" width="${Math.max(bar - 1, 1).toFixed(1)}" height="${Math.max(height, 0.5).toFixed(1)}" rx="2" fill="${SERIES_COLORS[at % SERIES_COLORS.length]}"><title>${escapeHtml(`${chart.labels[index] ?? ""}: ${compact(value)}${chart.unit === undefined ? "" : ` ${chart.unit}`}`)}</title></rect>`
    }))
  } else {
    chart.series.forEach((series, at) => {
      const color = SERIES_COLORS[at % SERIES_COLORS.length]
      const points = series.values.map((value, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`)
      svg += `<polyline points="${points.join(" ")}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/>`
      series.values.forEach((value, index) => { svg += `<circle ${mark(chart, index, value)} cx="${x(index).toFixed(1)}" cy="${y(value).toFixed(1)}" r="4" fill="${color}"><title>${escapeHtml(`${chart.labels[index] ?? ""}: ${compact(value)}${chart.unit === undefined ? "" : ` ${chart.unit}`}`)}</title></circle>` })
    })
  }
  return svg + legend(chart, HEIGHT - 12, width)
}

const pie = (chart: ChartBlock, width: number): string => {
  const values = chart.series[0]?.values ?? [], total = values.reduce((sum, value) => sum + value, 0)
  const radius = Math.min(80, Math.floor(width / 4)), hole = Math.floor(radius * 0.55), cx = radius + 24, cy = HEIGHT / 2 + (chart.title === undefined ? 0 : 8)
  const legendAt = cx + radius + 24, legendChars = Math.max(8, Math.floor((width - legendAt - 40) / 6.6))
  let svg = chart.title === undefined ? "" : `<text x="12" y="16" ${FONT} font-weight="600" fill="currentColor">${escapeHtml(chart.title)}</text>`
  let angle = -Math.PI / 2
  values.forEach((value, index) => {
    const share = total > 0 ? value / total : 0, sweep = share * 2 * Math.PI, color = SERIES_COLORS[index % SERIES_COLORS.length]
    const arc = (r: number, a: number): string => `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`
    const end = angle + sweep, large = sweep > Math.PI ? 1 : 0
    if (share >= 0.9999) svg += `<circle cx="${cx}" cy="${cy}" r="${(radius + hole) / 2}" fill="none" stroke="${color}" stroke-width="${radius - hole}"/>`
    else if (share > 0) svg += `<path ${mark(chart, index, value)} d="M${arc(radius, angle)} A${radius},${radius} 0 ${large} 1 ${arc(radius, end)} L${arc(hole, end)} A${hole},${hole} 0 ${large} 0 ${arc(hole, angle)} Z" fill="${color}"><title>${escapeHtml(`${chart.labels[index] ?? ""}: ${compact(value)} (${Math.round(share * 100)}%)`)}</title></path>`
    angle = end
  })
  const shown = Math.min(values.length, 8)
  for (let index = 0; index < shown; index++) {
    const share = total > 0 ? (values[index] ?? 0) / total : 0
    svg += `<g transform="translate(${legendAt},${cy - shown * 9 + index * 18})"><rect width="10" height="10" rx="2" fill="${SERIES_COLORS[index % SERIES_COLORS.length]}"/><text x="14" y="9" ${FONT} fill="currentColor">${escapeHtml(cut(chart.labels[index] ?? "", legendChars))} · ${Math.round(share * 100)}%</text></g>`
  }
  if (values.length > shown) svg += `<text x="${legendAt + 14}" y="${cy - shown * 9 + shown * 18 + 9}" ${FONT} fill="currentColor">+${values.length - shown} more</text>`
  return svg
}

/** The chart's SVG, drawn for the width it is given (in the page's units, so its letters keep their size on a
 * phone) and the chart's fixed height. */
export const chartSvg = (chart: ChartBlock, ink: ChartInk, width = 520): string => {
  const box = Math.max(240, Math.round(width))
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${box} ${HEIGHT}" width="100%" role="img" aria-label="${escapeHtml(chart.title ?? `${chart.kind} chart`)}" style="color:${ink.ink};display:block">${chart.kind === "pie" ? pie(chart, box) : axes(chart, ink, box)}</svg>`
}
export const CHART_HEIGHT = HEIGHT
