// Tells the owner a note is waiting. The inbox on the page is the record; this is only the nudge.
//
// Set NTFY_TOPIC to a long random string and subscribe to it in the ntfy app (https://ntfy.sh).
// Only the visitor's name and the item name are sent; the owner reads the note itself on the page.

export async function notifyOwner({ item, by }, { topic = process.env.NTFY_TOPIC, server = process.env.NTFY_SERVER || 'https://ntfy.sh' } = {}) {
  if (!topic) return false;
  try {
    const res = await fetch(server, {
      method: 'POST',
      signal: AbortSignal.timeout(4000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        topic,
        title: 'Wishlist: someone got you something',
        message: `${by} says they got “${item}”. Open your wishlist to confirm it.`,
        tags: ['gift'],
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
