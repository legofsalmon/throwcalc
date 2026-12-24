/** Choosing a venue from a company's own library, by a private link pasted in once. */
import { feedLabel, fetchFeedVenue, listFeed, readFeedLink, saveFeed, savedFeed, type VenueFeed } from '../venue/feed';
import type { ImportedVenue } from '../venue/importVenue';
import { h, toast } from './dom';

/** Resolves with the venue chosen, or null when the dialog was closed without one. */
export function chooseFromLibrary(): Promise<ImportedVenue | null> {
  return new Promise((resolve) => {
    let picked: ImportedVenue | null = null;
    const body = h('div', {});
    const dlg = h('dialog', { class: 'ask', 'aria-label': 'Venue from a library' }, h('h3', {}, 'Venue from a library'), body);
    dlg.addEventListener('close', () => { dlg.remove(); resolve(picked); });
    const cancel = () => h('button', { type: 'button', onclick: () => dlg.close() }, 'Cancel');
    const status = () => h('p', { class: 'hint', role: 'status' });
    const said = (e: unknown) => (e instanceof Error && e.message ? e.message : 'The venue library could not be read.');

    const askLink = () => {
      const input = h('input', { type: 'url', class: 'ask-input', autocomplete: 'off', spellcheck: false });
      const note = status();
      const go = h('button', { type: 'submit', class: 'primary' }, 'Connect');
      note.textContent = 'A private link from Session Hire, made under Admin, Connections. It is kept in this browser only, not in your layouts.';
      body.replaceChildren(h('form', {
        onsubmit: async (e: Event) => {
          e.preventDefault();
          go.disabled = true;
          try {
            const link = readFeedLink(input.value);
            note.textContent = 'Connecting…';
            const feed = await listFeed(link);
            if (!saveFeed(link)) toast('This browser would not remember the link, so it will need pasting again next time.', 'error');
            choose(link, feed);
          } catch (err) {
            note.textContent = said(err);
            go.disabled = false;
          }
        },
      }, h('label', {}, 'Venue library link', input), note, h('div', { class: 'ask-buttons' }, cancel(), go)));
      input.focus();
    };

    const disconnect = () => h('button', { type: 'button', onclick: () => { saveFeed(null); askLink(); } }, 'Disconnect');

    const choose = (link: string, { from, venues }: VenueFeed) => {
      const list = h('select', {}, venues.map((v) => h('option', { value: v.id }, feedLabel(v, venues))));
      const note = status();
      const go = h('button', { type: 'submit', class: 'primary', disabled: !venues.length }, 'Add venue');
      if (!venues.length) note.textContent = `There are no 3D plans in ${from} yet. Add one on a venue's page there.`;
      body.replaceChildren(h('form', {
        onsubmit: async (e: Event) => {
          e.preventDefault();
          go.disabled = true;
          note.textContent = 'Fetching it…';
          try {
            const venue = await fetchFeedVenue(link, list.value, venues.find((v) => v.id === list.value)?.updated);
            // Closed while it was on its way: they changed their mind.
            if (!dlg.open) return;
            picked = venue;
            dlg.close();
          } catch (err) {
            note.textContent = said(err);
            go.disabled = false;
          }
        },
      }, venues.length ? h('label', {}, `From ${from}`, list) : null, note, h('div', { class: 'ask-buttons' }, disconnect(), cancel(), go)));
      if (venues.length) list.focus();
    };

    const open = async (link: string) => {
      const note = status();
      note.textContent = 'Reading the venue library…';
      body.replaceChildren(note, h('div', { class: 'ask-buttons' }, cancel()));
      try {
        choose(link, await listFeed(link));
      } catch (err) {
        note.textContent = said(err);
        body.replaceChildren(note, h('div', { class: 'ask-buttons' }, disconnect(), cancel(),
          h('button', { type: 'button', class: 'primary', onclick: () => void open(link) }, 'Try again')));
      }
    };

    document.body.append(dlg);
    dlg.showModal();
    const kept = savedFeed();
    if (kept) void open(kept);
    else askLink();
  });
}
