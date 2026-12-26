// Regenerates the README screenshots:
//   TV_VIEWPORT=1180x840x2 node test/shot.mjs examples/demo.tex docs test/readme.scenario.mjs
export default async function (t) {
  await t.shot('rendered');
  await t.page.focus('.cm-content');
  await t.goto('\\BR(Q_{-i}) = \\max', 31, 'center');
  await t.scrollTo('\\begin{definition}', 'start');
  await t.shot('editing');
}
