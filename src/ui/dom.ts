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
