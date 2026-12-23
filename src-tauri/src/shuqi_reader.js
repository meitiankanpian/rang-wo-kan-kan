// Read only the visible chapter rendered by Shuqi's own web reader.
(() => {
  if (location.origin !== 'https://t.shuqi.com') return null
  for (const frame of document.querySelectorAll('iframe')) {
    const page = frame.contentDocument
    const heading = page?.querySelector('h1')
    if (!heading || !heading.getClientRects().length) continue
    const title = heading.innerText.trim()
    const body = page.body.innerText.trim()
    if (title && body.startsWith(title)) {
      return { heading: title, text: body.slice(title.length).trim() }
    }
  }
  return null
})()
