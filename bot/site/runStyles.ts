const runStyles = `
:root {
  color-scheme: light dark;
  --bg: #f5f7fb;
  --surface: #fff;
  --line: #dfe5ee;
  --text: #19253a;
  --muted: #58677d;
  --accent: #3457cc;
  --tint: #edf2ff;
  --positive: #08734e;
  --negative: #bb3545;
  --shadow: 0 2px 5px #19253a06;
  font: 100%/1.5 system-ui, "Segoe UI", Arial, sans-serif;
  font-variant-numeric: tabular-nums;
  background: var(--bg);
  color: var(--text);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #101620;
    --surface: #192230;
    --line: #303d51;
    --text: #edf2fb;
    --muted: #afbdd2;
    --accent: #a4baff;
    --tint: #253554;
    --positive: #66dbad;
    --negative: #ff939d;
  }
}
* { box-sizing: border-box }
body, h1, h2, p, ul { margin: 0 }
ul { list-style: none; padding: 0 }
a { color: var(--accent); text-decoration: none; text-underline-offset: .2em }
a:hover { text-decoration: underline }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; border-radius: 4px }
.wrap { width: min(64rem, 100% - 3rem); margin-inline: auto }
header { background: var(--surface); border-block-end: 1px solid var(--line) }
header .wrap, .brand, nav, .sections a { display: flex; align-items: center }
header .wrap { min-height: 4.5rem; gap: 3rem }
.brand { gap: .65rem; font-size: 1.18rem; letter-spacing: -.035em; font-weight: 750; color: var(--text) }
.brand svg { color: #3b5bdb }
header a:hover, main nav a:hover { text-decoration: none }
.sections { gap: 1.6rem; align-self: stretch }
.sections a { height: 100%; border-block-end: 3px solid transparent; padding-block-start: 3px }
header nav a { color: var(--muted); font-weight: 600; font-size: .95rem }
header nav a:hover, .sections [aria-current] { color: var(--accent); border-color: currentColor }
.language-selector { margin-inline-start: auto; background: var(--bg); padding: 3px; border-radius: .7rem }
.language-selector a { padding: .35rem .8rem; font-size: .85rem; border-radius: .5rem }
.language-selector [aria-current] { background: var(--surface); box-shadow: 0 1px 4px #15254a24; color: var(--accent) }
main { overflow-wrap: anywhere; padding-block: 2.5rem 4rem }
.heading { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 1rem; margin-block-end: 1.5rem }
h1 { font-size: clamp(1.6rem, 4vw, 2rem); line-height: 1.25; letter-spacing: -.025em }
h2 { font-size: 1.14rem; margin-block: 1.75rem .85rem }
.run-id, small, time, .invocations p, .run-summary p { font-size: .875rem; color: var(--muted) }
.run-id { margin-top: .3rem; user-select: all }
main nav { gap: .75rem; flex-wrap: wrap; justify-content: center }
main nav a { font-size: .9rem; font-weight: 600; padding: .55rem 1rem; border-radius: .65rem;
  background: var(--surface); border: 1px solid var(--line); box-shadow: var(--shadow) }
main nav a:hover { border-color: var(--accent) }
main > nav, #scroll-status:not(:empty) { margin-top: 1rem; text-align: center }
[data-scroll-results]:not(:empty), #bot-list li, .run-summary, .invocations, main > p:not(:empty) {
  border: 1px solid var(--line); background: var(--surface); border-radius: 1rem; box-shadow: var(--shadow)
}
main > p:not(:empty) { color: var(--muted); padding: 1.25rem; margin-bottom: 1rem }
[data-scroll-empty] { text-align: center }
li { position: relative }
li + li { border-block-start: 1px solid var(--line) }
li:first-child { border-start-start-radius: inherit; border-start-end-radius: inherit }
li:last-child { border-end-start-radius: inherit; border-end-end-radius: inherit }
.columns, #run-list li {
  display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr) 14rem 1rem;
  align-items: center; gap: 1.25rem; padding: 1.12rem 1.5rem
}
.columns { color: var(--muted); font-size: .85rem; font-weight: 600; padding-block: 0 .65rem }
.columns:has(+ ul:empty) { display: none }
#run-list a, #bot-list a { color: var(--text); font-weight: 600; unicode-bidi: plaintext }
#run-list a::after, #bot-list a::after { content: ""; position: absolute; inset: 0 }
#run-list li::after, #bot-list li::after {
  content: ""; width: .42rem; height: .42rem; border: solid var(--muted);
  border-width: 2px 2px 0 0; transform: rotate(45deg); justify-self: center; pointer-events: none
}
[dir=rtl] #run-list li::after, [dir=rtl] #bot-list li::after { transform: rotate(-135deg) }
:is(#run-list, #bot-list) li:is(:hover,:focus-within) { background: var(--tint) }
:is(#run-list, #bot-list) li:is(:hover,:focus-within) a { color: var(--accent); text-decoration: none }
.index-stats { color: var(--text) }
.sections svg { width: 1.15rem; height: 1.15rem; margin-inline-end: .45rem }
#bot-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(18rem,100%),1fr)); gap: .85rem }
#bot-list li { display: grid; grid-template-columns: 1fr 1rem; gap: 1rem; padding: 1.25rem; align-items: center }
.run-summary { padding: 1.4rem 1.6rem }
.run-summary h2 { margin: 0 }
.metrics { display: flex; flex-wrap: wrap; gap: .8rem 2rem; padding-block: 1rem .2rem }
.metrics:empty { display: none }
.metrics strong { color: var(--accent); font-size: 1.75rem; margin-inline-end: .45rem; line-height: 1.2 }
.metrics span { font-size: .95rem; font-weight: 500 }
.run-summary p:first-of-type { border-block-start: 1px solid var(--line); padding-block-start: .85rem; margin-top: 1rem }
.run-summary p + p { margin-top: .3rem }
.positive, .completed { color: var(--positive) }
.negative, .failed { color: var(--negative) }
.invocations { margin-top: .85rem; padding-inline: 1.6rem }
.invocations summary { cursor: pointer; padding-block: 1rem; font-weight: 600; font-size: .95rem }
.invocations summary::marker { color: var(--accent) }
.invocations p { margin-block-end: 1rem }
.invocations li, #action-list li { display: grid; grid-template-columns: 8rem 1fr; gap: .25rem 1rem; padding-block: 1rem }
.invocations li { border-block-start: 1px solid var(--line); font-size: .95rem }
li small:not(.index-stats), .action-detail { grid-column: 2 }
.invocations li > span, #action-list li > span {
  place-self: start; font-size: .8rem; padding: .22rem .65rem; border-radius: .5rem; font-weight: 600;
  background: color-mix(in srgb, currentColor 9%, var(--surface))
}
#action-list li { padding: 1.25rem 1.6rem }
#action-list li > span { color: var(--accent) }
.action-main { display: flex; align-items: baseline; justify-content: space-between; gap: .5rem }
.action-title { font-weight: 650 }
.action-detail { font-size: .95rem; text-align: match-parent }
.action-detail a { text-decoration: underline }
.delta { font-size: .9rem; white-space: nowrap; font-weight: 600 }
@media (max-width: 48rem) {
  .wrap { width: calc(100% - 2rem) }
  header .wrap { display: grid; grid-template-columns: 1fr auto; gap: .5rem; padding-top: .75rem }
  .brand { font-size: 1rem; gap: .45rem; justify-self: start }
  .brand svg { width: 30px; height: 30px }
  .language-selector a { padding: .4rem .55rem }
  .sections { grid-area: 2 / 1 / 3 / -1; gap: 1.5rem; height: 2.9rem }
  main { padding-block-start: 1.5rem }
  .heading { margin-block-end: 1.15rem }
  .columns { display: none }
  #run-list li { grid-template-columns: 1fr 1rem; gap: .25rem .5rem; padding: 1rem }
  #run-list li::after { grid-area: 1 / 2 / 4 / 3 }
  #run-list time { grid-column: 1; font-size: .82rem }
  .invocations, .run-summary { padding-inline: 1rem }
  .metrics { gap: .65rem 1rem }
  .invocations li, #action-list li { grid-template-columns: 1fr; gap: .5rem }
  #action-list li { padding: 1rem }
  li small:not(.index-stats), .action-detail { grid-column: 1 }
}
@media (max-width: 22rem) {
  .brand svg { display: none }
  .language-selector a { padding-inline: .4rem }
}
`;

export default runStyles;
