type Child = Node | string | null | undefined | false;

/** Tiny element builder: h('button', { class: 'x', onclick }, 'Label'). */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, any> = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k in el && k !== 'list') (el as any)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export function toast(text: string, kind: 'ok' | 'error' = 'ok') {
  const host = document.getElementById('toasts')!;
  const t = h('div', { class: `toast ${kind}`, role: 'status' }, text);
  host.append(t);
  setTimeout(() => t.remove(), 4500);
}

export interface MenuEntry {
  label: string;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
}

/** Pop-up menu at a point on screen, kept inside the window. Closes on choice, outside press, Escape or scroll. */
export function contextMenu(x: number, y: number, entries: (MenuEntry | 'sep')[]) {
  document.querySelector('.context-menu')?.remove();
  const pop = h('div', { class: 'menu-pop context-menu', role: 'menu' });
  const close = () => {
    pop.remove();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', close);
    window.removeEventListener('blur', close);
  };
  const outside = (e: Event) => { if (!pop.contains(e.target as Node)) close(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  for (const entry of entries) {
    if (entry === 'sep') { pop.append(h('hr', {})); continue; }
    pop.append(h('button', {
      role: 'menuitem', class: entry.danger ? 'danger' : '', disabled: !!entry.disabled,
      onclick: () => { close(); entry.run(); },
    }, h('span', {}, entry.label), entry.hint ? h('kbd', {}, entry.hint) : null));
  }
  pop.addEventListener('contextmenu', (e) => e.preventDefault());
  document.body.append(pop);
  const m = 8;
  pop.style.left = `${Math.max(m, Math.min(x, window.innerWidth - pop.offsetWidth - m))}px`;
  pop.style.top = `${Math.max(m, Math.min(y, window.innerHeight - pop.offsetHeight - m))}px`;
  // Wait a tick so the press that opened the menu does not also close it.
  setTimeout(() => {
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
  }, 0);
}

/** A notice that stays until its button is pressed or it is dismissed. */
export function notice(text: string, action: string, onAction: () => void) {
  const host = document.getElementById('toasts')!;
  if (host.querySelector('.toast.notice')) return;
  const t = h('div', { class: 'toast notice', role: 'status' },
    h('span', {}, text),
    h('button', { class: 'primary', onclick: () => { t.remove(); onAction(); } }, action),
    h('button', { 'aria-label': 'Dismiss', onclick: () => t.remove() }, '✕'),
  );
  host.append(t);
}

/** Modal with one numeric / text field. Resolves null when cancelled. */
export function ask(title: string, label: string, initial = '', hint = ''): Promise<string | null> {
  return new Promise((resolve) => {
    const input = h('input', { type: 'text', inputMode: 'decimal', value: initial, class: 'ask-input' });
    const dlg = h('dialog', { class: 'ask' },
      h('form', { method: 'dialog', onsubmit: (e: Event) => { e.preventDefault(); dlg.close('ok'); } },
        h('h3', {}, title),
        h('label', {}, label, input),
        hint ? h('p', { class: 'hint' }, hint) : null,
        h('div', { class: 'ask-buttons' },
          h('button', { type: 'button', onclick: () => dlg.close('cancel') }, 'Cancel'),
          h('button', { type: 'submit', class: 'primary' }, 'OK'),
        ),
      ),
    );
    dlg.addEventListener('close', () => { resolve(dlg.returnValue === 'ok' ? input.value : null); dlg.remove(); });
    document.body.append(dlg);
    dlg.showModal();
    input.select();
  });
}
