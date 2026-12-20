type Child = Node | string | null | undefined | false;

/** Crée un élément. Le texte passe toujours par des nœuds texte, jamais par du HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value as EventListener);
    else if (['value', 'checked', 'disabled', 'selected'].includes(name))
      Object.assign(element, { [name]: value });
    else element.setAttribute(name, value === true ? '' : String(value));
  }
  element.append(...children.filter((child): child is Node | string => Boolean(child)));
  return element;
}

export function toggle(
  label: string,
  checked: boolean,
  onchange: (checked: boolean) => void,
  hint?: string,
): HTMLElement {
  const input = h('input', {
    type: 'checkbox',
    role: 'switch',
    checked,
    onchange: () => onchange(input.checked),
  });
  return h(
    'label',
    { class: 'setting' },
    h('span', {}, label, hint && h('small', {}, hint)),
    input,
  );
}

export interface LanguageOption {
  code: string;
  native: string;
}

/** Les deux choix de langue, marqués de la couleur qu'elles auront à l'écran. */
export function languagePair(
  languages: readonly LanguageOption[],
  targets: readonly string[],
  labels: { first: string; second: string; none: string; swap: string },
  onchange: (targets: string[]) => void,
): HTMLElement {
  const pick = (index: 0 | 1): HTMLElement => {
    const options = languages
      .filter(({ code }) => code !== targets[1 - index])
      .map(({ code, native }) =>
        h('option', { value: code, selected: code === targets[index] }, native),
      );
    if (index === 1)
      options.unshift(h('option', { value: '', selected: !targets[1] }, labels.none));
    const select = h(
      'select',
      {
        onchange: () => {
          const next = [...targets];
          if (select.value) next[index] = select.value;
          else next.length = 1;
          onchange(next);
        },
      },
      ...options,
    );
    return h(
      'label',
      { class: `pick c${index + 1}` },
      h('span', {}, index ? labels.second : labels.first),
      select,
    );
  };
  const swap = h(
    'button',
    {
      class: 'swap',
      type: 'button',
      title: labels.swap,
      'aria-label': labels.swap,
      disabled: targets.length < 2,
      onclick: () => onchange([...targets].reverse()),
    },
    '⇅',
  );
  return h('div', { class: 'pair' }, pick(0), swap, pick(1));
}
