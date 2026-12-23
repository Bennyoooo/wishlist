// Tells an owner a note is waiting, as a push through ntfy (https://ntfy.sh). The inbox on the page is the
// record; this is only the nudge. The topic is a long random string the owner subscribes to in the ntfy app.
// Only the visitor's name and the item name are sent; the owner reads the note itself on the page.

const SITE = process.env.SITE_URL || 'https://wishlist.im';

async function push(topic, message, { server = process.env.NTFY_SERVER || 'https://ntfy.sh' } = {}) {
  if (!topic) return false;
  try {
    const res = await fetch(server, {
      method: 'POST',
      signal: AbortSignal.timeout(4000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ topic, tags: ['gift'], ...message }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export const notifyOwner = ({ topic, list, item, by }) =>
  push(topic, {
    title: 'Wishlist: someone got you something',
    message: `${by} says they got “${item}”. Open your wishlist to confirm it.`,
    click: `${SITE}/${list}`,
  });

/** Lets whoever runs the site see new lists as they appear, since anybody can make one. */
export const notifyNewList = ({ topic, list, name }) =>
  push(topic, { title: 'New wishlist', message: `${name} made ${SITE.replace(/^https?:\/\//, '')}/${list}`, click: `${SITE}/${list}` });
