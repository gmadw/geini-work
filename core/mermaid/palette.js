// 图配色：跟随页面亮色主题；导出 SVG 时直接写进属性，脱离 CSS 也能打开。
export const LIGHT = {
  paper: '#ffffff',
  ink: '#131a19',
  ink2: '#3a4644',
  line: '#cbd2d2',
  lineStrong: '#a9b3b2',
  accent: '#0f7a5f',
  accentSoft: '#e4f2ec',
  warn: '#b4690e',
  font: 'ui-sans-serif, system-ui, sans-serif',
  mono: 'ui-monospace, SFMono-Regular, Consolas, monospace',
  series: ['#0f7a5f', '#4a7fb5', '#b4690e', '#7d5ba6', '#4f9d8a', '#c2603f', '#8b7d3f', '#6b7f8c'],
}

export function seriesColor(palette, index) {
  const list = palette.series?.length ? palette.series : LIGHT.series
  return list[index % list.length]
}